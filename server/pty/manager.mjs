import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";
import { createAllowedRoots, isInside } from "../fleet-store.mjs";
import { encodeJsonFrame } from "../ws.mjs";
import { findBinary } from "./find-binary.mjs";
import { createPaneDetector, stripAnsiForTail, stripAnsiForTailWithMeta } from "./detector.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const BRIDGE_SCRIPT = join(__dirname, "pty_bridge.py");
const RING_BUFFER_MAX_BYTES = 256 * 1024;
const READ_TAIL_MAX_CHARS = 32 * 1024;
const OUTPUT_COALESCE_MS = 10;
const OUTPUT_FLUSH_THRESHOLD = 16 * 1024;
const MAX_PANES = 32;
const EXITED_PANE_TTL_MS = 30 * 60 * 1000;
const BRIDGE_STOP_TIMEOUT_MS = 2000; // Give Python's PTY process-group cleanup 1.5 s first.
const BRIDGE_INPUT_HIGH_WATER = 8 * 1024 * 1024;

export function assertSafeArgv(argv) {
  if (!Array.isArray(argv) || argv.length === 0 ||
      Array.from(argv).some((arg) => typeof arg !== "string" || !arg || arg.includes("\0"))) {
    throw new Error("argv must be a non-empty array of non-empty strings without NUL bytes");
  }
}

export async function detectPtyPresets() {
  const defaultShell = process.env.SHELL || await findBinary("zsh") || await findBinary("bash") || "/bin/bash";
  const presets = [
    {
      id: "shell",
      label: "Shell",
      command: defaultShell,
      argv: [defaultShell, "-i"],
      isAgent: false,
      available: true,
    },
  ];

  const candidates = [
    { id: "claude", label: "Claude Code", bin: "claude", argv: ["claude"] },
    { id: "codex", label: "Codex", bin: "codex", argv: ["codex"] },
    { id: "opencode", label: "OpenCode", bin: "opencode", argv: ["opencode"] },
    { id: "forge", label: "Forge CLI", bin: "forge", argv: ["forge"] },
  ];

  const binaries = await Promise.all(candidates.map(({ bin }) => findBinary(bin)));
  for (const [index, item] of candidates.entries()) {
    const resolved = binaries[index];
    if (resolved) {
      presets.push({
        id: item.id,
        label: item.label,
        command: resolved,
        argv: [resolved, ...item.argv.slice(1)],
        isAgent: true,
        available: true,
      });
    }
  }

  return presets;
}

/**
 * Persistent background PTY Daemon for Forge NSH (Herdr runtime layer).
 * Owns POSIX PTY processes, 256 KiB replay RingBuffers, multi-client WebSocket fan-out,
 * and 4-state agent attention detection.
 */
export function createPtyManager({
  launchWorkspace, runDir, fleetStore, onFleetEvent, log,
  getAllowedRoots = createAllowedRoots({ launchWorkspace, runDir, fleetStore }),
}) {
  let presets;
  const ready = detectPtyPresets().then((result) => { presets = result; });
  const panes = new Map();
  const bridges = new Set();
  const paneListeners = new Map();
  let disposed = false;

  function summarizePane(pane) {
    return {
      id: pane.id,
      threadId: pane.threadId,
      workspace: pane.workspace,
      cwd: pane.cwd,
      preset: pane.preset,
      title: pane.title,
      command: pane.commandLabel,
      cols: pane.cols,
      rows: pane.rows,
      state: pane.attention.state,
      reason: pane.attention.reason,
      fgComm: pane.attention.fgComm,
      exited: pane.exited,
      exitCode: pane.exitCode,
      createdAt: pane.createdAt,
      updatedAt: pane.updatedAt,
    };
  }

  function subscribePane(paneId, listener) {
    const listeners = paneListeners.get(paneId) ?? new Set();
    paneListeners.set(paneId, listeners);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0 && paneListeners.get(paneId) === listeners) paneListeners.delete(paneId);
    };
  }

  function publishPaneEvent(event) {
    onFleetEvent?.(event);
    for (const listener of paneListeners.get(event.pane?.id ?? event.paneId) ?? []) {
      listener(event.pane);
    }
  }

  function broadcastPaneJson(pane, payload) {
    if (pane.clients.size === 0) return;
    let frame;
    for (const client of pane.clients) {
      if (typeof client.sendFrame === "function") {
        frame ??= encodeJsonFrame(payload);
        client.sendFrame(frame);
      } else {
        client.sendJson(payload);
      }
    }
  }

  function broadcastPaneState(pane) {
    const summary = summarizePane(pane);
    broadcastPaneJson(pane, { type: "state", pane: summary });
    publishPaneEvent({ type: "pane_updated", pane: summary });
  }

  function reevaluatePane(pane) {
    const next = pane.detector.evaluate();
    if (
      next.state !== pane.attention.state ||
      next.reason !== pane.attention.reason ||
      next.fgComm !== pane.attention.fgComm
    ) {
      pane.attention = next;
      pane.updatedAt = new Date().toISOString();
      broadcastPaneState(pane);
    }
  }

  // Periodic detector sweep for output-silence transitions (working -> blocked / done).
  const sweepTimer = setInterval(() => {
    for (const pane of panes.values()) {
      if (!pane.exited) reevaluatePane(pane);
      else if (pane.clients.size === 0 && Date.now() - pane.exitedAt >= EXITED_PANE_TTL_MS) killPane(pane.id);
    }
  }, 600);
  sweepTimer.unref?.();

  function assertAllowedCwd(real) {
    if (!getAllowedRoots().some((root) => isInside(real, root))) {
      throw Object.assign(new Error("Working directory is outside the allowed workspaces"), { statusCode: 403 });
    }
  }

  async function resolveSafeCwd(cwd) {
    const candidate = typeof cwd === "string" && cwd.trim() ? cwd.trim() : launchWorkspace;
    if (!isAbsolute(candidate) || candidate.includes("\0")) {
      throw new Error("Expected an absolute working directory");
    }
    const real = await realpath(candidate).catch(() => undefined);
    if (!real) throw new Error(`Directory not found: ${candidate}`);
    assertAllowedCwd(real);
    const info = await stat(real).catch(() => undefined);
    if (!info?.isDirectory()) throw new Error(`Not a directory: ${candidate}`);
    return real;
  }

  function appendRingBuffer(pane, buf) {
    if (!buf.length) return;
    const capacity = RING_BUFFER_MAX_BYTES;
    pane.ring ??= Buffer.allocUnsafe(capacity);
    const kept = buf.subarray(Math.max(0, buf.length - capacity));
    const first = Math.min(kept.length, capacity - pane.ringEnd);
    kept.copy(pane.ring, pane.ringEnd, 0, first);
    kept.copy(pane.ring, 0, first);
    pane.ringEnd = (pane.ringEnd + kept.length) % capacity;
    pane.ringBytes = Math.min(capacity, pane.ringBytes + kept.length);
    pane.ringOffset += buf.length;
  }

  function readRingSlice(pane, byteLength) {
    if (!byteLength || !pane.ringBytes || !pane.ring) return "";
    const capacity = RING_BUFFER_MAX_BYTES;
    let length = Math.min(byteLength, pane.ringBytes);
    let start = (pane.ringEnd + capacity - length) % capacity;
    // A full ring or non-aligned offset may start in the middle of a multibyte code point.
    while (length > 0 && (pane.ring[start] & 0xc0) === 0x80) {
      start = (start + 1) % capacity;
      length -= 1;
    }
    if (!length) return "";
    const end = start + length;
    if (end <= capacity) return pane.ring.toString("utf8", start, end);
    const decoder = new StringDecoder("utf8");
    return decoder.write(pane.ring.subarray(start)) + decoder.end(pane.ring.subarray(0, end - capacity));
  }

  function readRingBuffer(pane) {
    return readRingSlice(pane, pane.ringBytes);
  }

  function lastIndexOfRingByte(ring, capacity, ringStart, ringBytes, ringEnd, needle, fromLogical) {
    if (fromLogical < 0) return -1;
    if (ringBytes <= ringEnd) {
      return ring.subarray(ringStart, ringStart + fromLogical + 1).lastIndexOf(needle);
    }
    const olderLen = capacity - ringStart;
    if (fromLogical >= olderLen) {
      const foundNew = ring.subarray(0, fromLogical - olderLen + 1).lastIndexOf(needle);
      if (foundNew >= 0) return olderLen + foundNew;
    }
    const endOld = fromLogical >= olderLen ? capacity : ringStart + fromLogical + 1;
    return ring.subarray(ringStart, endOld).lastIndexOf(needle);
  }

  function findRingTailBytes(pane, clampedLines) {
    const ringBytes = pane.ringBytes;
    if (!ringBytes || !pane.ring) return { tailBytes: 0, stoppedAtClearScreen: false };
    const ring = pane.ring;
    const capacity = RING_BUFFER_MAX_BYTES;
    const ringEnd = pane.ringEnd;
    const ringStart = (ringEnd + capacity - ringBytes) % capacity;

    function byteAt(logicalPos) {
      let phys = ringStart + logicalPos;
      if (phys >= capacity) phys -= capacity;
      return ring[phys];
    }

    let newlineCount = 0;
    for (let pos = ringBytes - 1; pos >= 0; pos -= 1) {
      const b = byteAt(pos);
      if (b === 0x0a) {
        newlineCount += 1;
        if (newlineCount < clampedLines) continue;
        // Verify candidateStart (pos + 1) is not inside an OSC sequence (\x1b]... without \x07 or \x1b\\).
        if (pos > 0) {
          const lastEsc = lastIndexOfRingByte(ring, capacity, ringStart, ringBytes, ringEnd, 0x1b, pos - 1);
          if (
            lastEsc >= 0 &&
            lastEsc + 1 < ringBytes &&
            byteAt(lastEsc + 1) === 0x5d &&
            lastIndexOfRingByte(ring, capacity, ringStart, ringBytes, ringEnd, 0x07, pos - 1) < lastEsc
          ) {
            newlineCount -= 1;
            pos = lastEsc;
            continue;
          }
        }
        return { tailBytes: ringBytes - (pos + 1), stoppedAtClearScreen: false };
      }
      if (b === 0x4a && pos >= 3) {
        const prev = byteAt(pos - 1);
        if (
          (prev === 0x32 || prev === 0x33) &&
          byteAt(pos - 2) === 0x5b &&
          byteAt(pos - 3) === 0x1b &&
          (pos === 3 || byteAt(pos - 4) !== 0x1b)
        ) {
          return { tailBytes: ringBytes - (pos - 3), stoppedAtClearScreen: true };
        }
      }
    }

    return { tailBytes: ringBytes, stoppedAtClearScreen: false };
  }

  function readRingBufferSince(pane, requestedOffset) {
    const ringStart = pane.ringOffset - pane.ringBytes;
    if (
      Number.isSafeInteger(requestedOffset) &&
      requestedOffset >= ringStart &&
      requestedOffset <= pane.ringOffset
    ) {
      const deltaBytes = pane.ringOffset - requestedOffset;
      return {
        type: "delta",
        data: deltaBytes > 0 ? readRingSlice(pane, deltaBytes) : "",
        offset: pane.ringOffset,
      };
    }
    return {
      type: "snapshot",
      data: readRingBuffer(pane),
      offset: pane.ringOffset,
    };
  }

  function flushPaneOutput(pane) {
    if (pane.flushTimer) {
      clearTimeout(pane.flushTimer);
      pane.flushTimer = null;
    }
    if (!pane.pendingOut) return;
    const text = pane.pendingOut;
    pane.pendingOut = "";
    if (pane.clients.size === 0) return;
    broadcastPaneJson(pane, { type: "data", data: text, offset: pane.ringOffset });
  }

  async function spawnPane({
    threadId,
    workspace,
    cwd,
    preset = "shell",
    command,
    argv: requestedArgv,
    title,
    hasInitialCommand,
    cols = 120,
    rows = 34,
  } = {}) {
    const safeCwd = await resolveSafeCwd(cwd || workspace);
    await ready;
    if (disposed) throw Object.assign(new Error("PTY manager is stopping"), { statusCode: 503 });
    // Removed panes with live bridges still occupy a slot until the processes stop.
    const stopping = Array.from(bridges).filter(({ pane }) => !panes.has(pane.id)).length;
    if (panes.size + stopping >= MAX_PANES) {
      throw Object.assign(new Error(`PTY pane limit reached (${MAX_PANES}); close an existing pane`), { statusCode: 429 });
    }
    const matchedPreset = presets.find((p) => p.id === preset) ?? presets[0];

    let argv;
    let commandLabel;
    let isAgent = matchedPreset.isAgent;
    let selectedPreset = matchedPreset.id;
    if (requestedArgv !== undefined) {
      assertSafeArgv(requestedArgv);
      argv = [...requestedArgv];
      commandLabel = argv.join(" ");
      selectedPreset = "custom";
      isAgent = true;
    } else if (typeof command === "string" && command.trim()) {
      const shell = process.env.SHELL || "/bin/bash";
      argv = [shell, "-lc", command.trim()];
      commandLabel = command.trim();
      selectedPreset = "custom";
      isAgent = true;
    } else {
      argv = matchedPreset.argv;
      commandLabel = matchedPreset.label;
    }

    const id = randomUUID();
    const now = new Date().toISOString();
    const initialCommand = hasInitialCommand === true || (hasInitialCommand === undefined && selectedPreset === "custom");
    const detector = createPaneDetector({ isAgentPreset: isAgent, hasInitialCommand: initialCommand });
    const pane = {
      id,
      threadId: typeof threadId === "string" && threadId.trim() ? threadId.trim() : undefined,
      workspace: typeof workspace === "string" && workspace.trim() ? workspace.trim() : safeCwd,
      cwd: safeCwd,
      preset: selectedPreset,
      title: typeof title === "string" && title.trim() ? title.trim() : commandLabel,
      commandLabel,
      argv,
      isAgent,
      hasInitialCommand: initialCommand,
      cols: Math.max(20, Math.min(400, Math.round(Number(cols) || 120))),
      rows: Math.max(8, Math.min(160, Math.round(Number(rows) || 34))),
      createdAt: now,
      updatedAt: now,
      exited: false,
      exitCode: null,
      attention: detector.evaluate(),
      detector,
      ring: null,
      ringEnd: 0,
      ringBytes: 0,
      ringOffset: 0,
      pendingOut: "",
      flushTimer: null,
      clients: new Set(),
      clientSizes: new Map(),
      bridge: null,
      restarting: false,
      sizeOwner: null,
    };

    panes.set(id, pane);
    try {
      await attachBridgeProcess(pane);
    } catch (error) {
      panes.delete(id);
      throw error;
    }
    const summary = summarizePane(pane);
    publishPaneEvent({ type: "pane_created", pane: summary });
    return summary;
  }

  function finishPane(pane, code, error) {
    if (pane.exited) return;
    flushPaneOutput(pane);
    pane.exited = true;
    pane.exitedAt = Date.now();
    pane.exitCode = code;
    pane.detector.onExit({ code });
    pane.attention = error
      ? { state: "blocked", reason: error.message, fgComm: "" }
      : pane.detector.evaluate();
    pane.updatedAt = new Date().toISOString();
    const summary = summarizePane(pane);
    broadcastPaneJson(pane, { type: "exit", code, pane: summary });
    publishPaneEvent({ type: "pane_updated", pane: summary });
  }

  function attachBridgeProcess(pane) {
    const bridgeConfig = JSON.stringify({ argv: pane.argv, cwd: pane.cwd, cols: pane.cols, rows: pane.rows });
    const child = spawn("python3", ["-u", BRIDGE_SCRIPT, bridgeConfig], {
      cwd: pane.cwd,
      env: process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const bridge = { child, pane, pid: null, foreground: null, stopping: false };
    pane.bridge = bridge;
    bridges.add(bridge);
    const current = () => panes.get(pane.id) === pane && pane.bridge === bridge && !bridge.stopping;
    bridge.closed = new Promise((done) => child.once("close", (code) => {
      clearTimeout(bridge.timer);
      bridges.delete(bridge);
      if (current()) {
        publishOutput(decoder.end());
        if (bridge.started) finishPane(pane, code);
      }
      done();
    }));

    const decoder = new StringDecoder("utf8");
    function publishOutput(text) {
      if (!text) return;
      // Replay and live output both consist of complete decoded UTF-8 characters.
      appendRingBuffer(pane, Buffer.from(text, "utf8"));
      pane.detector.onOutput(text);
      if (pane.clients.size > 0) {
        pane.pendingOut += text;
        if (pane.pendingOut.length >= OUTPUT_FLUSH_THRESHOLD) {
          flushPaneOutput(pane);
        } else if (!pane.flushTimer) {
          pane.flushTimer = setTimeout(() => flushPaneOutput(pane), OUTPUT_COALESCE_MS);
          pane.flushTimer.unref?.();
        }
      }
      reevaluatePane(pane);
    }

    let lineBuf = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      lineBuf += chunk;
      const lines = lineBuf.split("\n");
      lineBuf = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.t === "ready") bridge.pid = msg.pid;
        if (msg.t === "fg") bridge.foreground = msg.pgrp;
        if (msg.t === "x") bridge.pid = bridge.foreground = null;
        if (!current()) continue;
        if (msg.t === "o" && typeof msg.d === "string") {
          publishOutput(decoder.write(Buffer.from(msg.d, "base64")));
        } else if (msg.t === "fg") {
          pane.detector.onForeground({ comm: msg.comm, shell: msg.shell });
          reevaluatePane(pane);
        } else if (msg.t === "x") {
          publishOutput(decoder.end());
          finishPane(pane, typeof msg.code === "number" ? msg.code : null);
        }
      }
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      const text = chunk.trim();
      if (text) log?.(`pty[${pane.id.slice(0, 8)}] stderr: ${text}`);
    });
    child.stdin.on("error", (error) => {
      if (current() && error.code !== "EPIPE" && error.code !== "ERR_STREAM_DESTROYED") {
        log?.(`pty[${pane.id.slice(0, 8)}] input: ${error.message}`);
      }
    });

    return new Promise((resolve, reject) => {
      child.once("spawn", () => {
        bridge.started = true;
        resolve();
      });
      child.on("error", (error) => {
        const detail = error.code === "ENOENT" ? "python3 was not found on PATH" : error.message;
        const failure = Object.assign(new Error(`PTY bridge could not start: ${detail}`), { statusCode: 503 });
        log?.(failure.message);
        if (!bridge.started) reject(failure);
      });
    });
  }

  function stopBridge(bridge) {
    if (!bridge || !bridges.has(bridge)) return Promise.resolve();
    if (!bridge.stopping) {
      bridge.stopping = true;
      bridge.child.kill("SIGTERM");
      bridge.timer = setTimeout(() => {
        // If the bridge itself is stuck, also kill the PTY groups it reported.
        for (const group of new Set([bridge.pid, bridge.foreground])) {
          if (!Number.isInteger(group) || group <= 1) continue;
          try { process.kill(-group, "SIGKILL"); } catch (error) {
            if (error.code !== "ESRCH") log?.(`PTY group cleanup: ${error.message}`);
          }
        }
        bridge.child.kill("SIGKILL");
      }, BRIDGE_STOP_TIMEOUT_MS);
    }
    return bridge.closed;
  }

  async function restartPane(paneId) {
    const pane = panes.get(paneId);
    if (!pane) return undefined;
    if (pane.restarting) {
      throw Object.assign(new Error("Pane is already restarting"), { statusCode: 409 });
    }
    pane.restarting = true;
    try {
      // Keep the original process if its cwd is no longer authorized. Revalidate
      // before spawn because the workspace may change while the old process stops.
      await resolveSafeCwd(pane.cwd);
      if (!panes.has(paneId)) return undefined;
      await stopBridge(pane.bridge);
      if (disposed || !panes.has(paneId)) return undefined;
      pane.exited = false;
      pane.exitCode = null;
      pane.detector = createPaneDetector({ isAgentPreset: pane.isAgent, hasInitialCommand: pane.hasInitialCommand });
      pane.attention = pane.detector.evaluate();
      pane.updatedAt = new Date().toISOString();
      try {
        pane.cwd = await resolveSafeCwd(pane.cwd);
        if (disposed || !panes.has(paneId)) return undefined;
        await attachBridgeProcess(pane);
      } catch (error) {
        if (panes.has(paneId)) finishPane(pane, null, error);
        throw error;
      }
      const banner = "\r\n\x1b[90m─── Restarted ───\x1b[0m\r\n";
      flushPaneOutput(pane);
      appendRingBuffer(pane, Buffer.from(banner, "utf8"));
      broadcastPaneJson(pane, { type: "data", data: banner, offset: pane.ringOffset });
      broadcastPaneState(pane);
      return summarizePane(pane);
    } finally {
      pane.restarting = false;
    }
  }

  function writeInput(paneId, data) {
    const pane = panes.get(paneId);
    const stdin = pane?.bridge?.child.stdin;
    if (!pane || pane.exited || pane.bridge?.stopping || !stdin?.writable) return false;
    const text = String(data ?? "");
    if (!text) return true;
    const bytes = Buffer.byteLength(text);
    if (4 * Math.ceil(bytes / 3) + 32 + stdin.writableLength > BRIDGE_INPUT_HIGH_WATER) {
      throw Object.assign(new Error("PTY input queue is full; retry after the command reads input"), { statusCode: 429 });
    }
    pane.detector.onInput();
    const encoded = Buffer.from(text, "utf8").toString("base64");
    stdin.write(`${JSON.stringify({ t: "i", d: encoded })}\n`);
    reevaluatePane(pane);
    return true;
  }

  function resizePane(paneId, cols, rows) {
    const pane = panes.get(paneId);
    const stdin = pane?.bridge?.child.stdin;
    if (!pane || pane.exited || pane.bridge?.stopping || !stdin?.writable) return false;
    const c = Math.max(20, Math.min(400, Math.round(Number(cols) || pane.cols)));
    const r = Math.max(8, Math.min(160, Math.round(Number(rows) || pane.rows)));
    if (c === pane.cols && r === pane.rows) return true;
    pane.cols = c;
    pane.rows = r;
    stdin.write(`${JSON.stringify({ t: "r", c, r })}\n`);
    return true;
  }

  function settlePane(paneId) {
    const pane = panes.get(paneId);
    if (!pane) return undefined;
    pane.detector.settle();
    pane.attention = pane.detector.evaluate();
    pane.updatedAt = new Date().toISOString();
    broadcastPaneState(pane);
    return summarizePane(pane);
  }

  function readTail(paneId, lines = 80) {
    const pane = panes.get(paneId);
    if (!pane) return undefined;
    const clampedLines = Math.max(1, Math.min(500, Number(lines) || 80));
    const { tailBytes, stoppedAtClearScreen } = findRingTailBytes(pane, clampedLines);
    const raw = readRingSlice(pane, tailBytes);
    const result = stripAnsiForTailWithMeta(raw, {
      maxLines: clampedLines,
      maxChars: READ_TAIL_MAX_CHARS,
    });
    if (
      tailBytes < pane.ringBytes &&
      !stoppedAtClearScreen &&
      !result.sawClearScreen &&
      result.lineCount < clampedLines
    ) {
      return stripAnsiForTail(readRingBuffer(pane), {
        maxLines: clampedLines,
        maxChars: READ_TAIL_MAX_CHARS,
      });
    }
    return result.text;
  }

  function killPane(paneId) {
    const pane = panes.get(paneId);
    if (!pane) return false;
    if (pane.flushTimer) {
      clearTimeout(pane.flushTimer);
      pane.flushTimer = null;
    }
    pane.pendingOut = "";
    panes.delete(paneId);
    void stopBridge(pane.bridge);
    for (const client of pane.clients) {
      client.close(1000, "Pane closed");
    }
    pane.clients.clear();
    publishPaneEvent({ type: "pane_removed", paneId });
    return true;
  }

  function applyClientSize(pane) {
    let best;
    let bestPriority = -1;
    let bestArea = 0;
    for (const [client, size] of pane.clientSizes) {
      const priority = size.rows < 16 ? 0 : client === pane.sizeOwner ? 2 : 1;
      const area = size.cols * size.rows;
      if (priority > bestPriority || (priority === bestPriority && area > bestArea)) {
        best = size;
        bestPriority = priority;
        bestArea = area;
      }
    }
    if (best) resizePane(pane.id, best.cols, best.rows);
  }

  function attachClient(paneId, wsClient, options = {}) {
    const pane = panes.get(paneId);
    if (!pane) {
      wsClient.sendJson({ type: "error", error: "Pane not found" });
      wsClient.close(1008, "Pane not found");
      return;
    }
    // Flush any queued coalesced output before snapshotting/subscribing so offsets stay exact.
    flushPaneOutput(pane);
    const replay = readRingBufferSince(pane, options?.offset);
    pane.clients.add(wsClient);
    wsClient.on("close", () => {
      pane.clients.delete(wsClient);
      pane.clientSizes.delete(wsClient);
      if (pane.sizeOwner === wsClient) pane.sizeOwner = null;
      applyClientSize(pane);
    });
    wsClient.on("message", (raw) => {
      if (typeof raw !== "string") return;
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (msg?.type === "input" && typeof msg.data === "string") {
        try {
          if (!writeInput(paneId, msg.data)) return;
          if (msg.data && pane.clientSizes.get(wsClient)?.rows >= 16) {
            pane.sizeOwner = wsClient;
            applyClientSize(pane);
          }
        } catch (error) {
          wsClient.sendJson({ type: "error", error: error.message });
        }
      } else if (msg?.type === "resize") {
        const c = Math.max(20, Math.min(400, Math.round(Number(msg.cols) || pane.cols)));
        const r = Math.max(8, Math.min(160, Math.round(Number(msg.rows) || pane.rows)));
        pane.clientSizes.set(wsClient, { cols: c, rows: r });
        if (msg.force === true && r >= 16) pane.sizeOwner = wsClient;
        applyClientSize(pane);
      } else if (msg?.type === "settle") {
        settlePane(paneId);
      }
    });
    wsClient.sendJson({
      type: replay.type,
      data: replay.data,
      offset: replay.offset,
      pane: summarizePane(pane),
    });
  }

  function listPanes() {
    return Array.from(panes.values()).map(summarizePane);
  }

  async function disposeAll() {
    disposed = true;
    clearInterval(sweepTimer);
    for (const id of Array.from(panes.keys())) {
      killPane(id);
    }
    await Promise.all(Array.from(bridges, stopBridge));
  }

  return {
    ready,
    getPresets: () => presets,
    listPanes,
    getPane: (id) => {
      const pane = panes.get(id);
      return pane && summarizePane(pane);
    },
    subscribePane,
    spawnPane,
    restartPane,
    writeInput,
    resizePane,
    settlePane,
    readTail,
    killPane,
    attachClient,
    disposeAll,
  };
}
