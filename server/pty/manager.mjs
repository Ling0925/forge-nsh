import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createAllowedRoots, isInside } from "../fleet-store.mjs";
import { createPaneDetector } from "./detector.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const BRIDGE_SCRIPT = join(__dirname, "pty_bridge.py");
const RING_BUFFER_MAX_BYTES = 256 * 1024;

export function assertSafeArgv(argv) {
  if (!Array.isArray(argv) || argv.length === 0 ||
      Array.from(argv).some((arg) => typeof arg !== "string" || !arg || arg.includes("\0"))) {
    throw new Error("argv must be a non-empty array of non-empty strings without NUL bytes");
  }
}

function which(binary) {
  const res = spawnSync("which", [binary], { encoding: "utf8" });
  if (res.status !== 0) return undefined;
  const line = res.stdout.trim().split("\n")[0]?.trim();
  return line || undefined;
}

export function detectPtyPresets() {
  const defaultShell = process.env.SHELL || which("zsh") || which("bash") || "/bin/bash";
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

  for (const item of candidates) {
    const resolved = which(item.bin);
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
  const presets = detectPtyPresets();
  const panes = new Map();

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

  function broadcastPaneState(pane) {
    const summary = summarizePane(pane);
    for (const client of pane.clients) {
      client.sendJson({ type: "state", pane: summary });
    }
    onFleetEvent?.({ type: "pane_updated", pane: summary });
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
    pane.chunks.push(buf);
    pane.ringBytes += buf.length;
    while (pane.ringBytes > RING_BUFFER_MAX_BYTES && pane.chunks.length > 1) {
      const dropped = pane.chunks.shift();
      pane.ringBytes -= dropped.length;
    }
  }

  async function spawnPane({
    threadId,
    workspace,
    cwd,
    preset = "shell",
    command,
    argv: requestedArgv,
    title,
    cols = 120,
    rows = 34,
  } = {}) {
    const safeCwd = await resolveSafeCwd(cwd || workspace);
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
    const detector = createPaneDetector({ isAgentPreset: isAgent });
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
      cols: Math.max(20, Math.min(400, Number(cols) || 120)),
      rows: Math.max(8, Math.min(160, Number(rows) || 34)),
      createdAt: now,
      updatedAt: now,
      exited: false,
      exitCode: null,
      attention: { state: isAgent ? "working" : "idle", reason: isAgent ? "Starting" : "Shell", fgComm: "" },
      detector,
      chunks: [],
      ringBytes: 0,
      clients: new Set(),
      clientSizes: new Map(),
      child: null,
    };

    panes.set(id, pane);
    attachBridgeProcess(pane);

    const summary = summarizePane(pane);
    onFleetEvent?.({ type: "pane_created", pane: summary });
    return summary;
  }

  function attachBridgeProcess(pane) {
    const bridgeConfig = JSON.stringify({
      argv: pane.argv,
      cwd: pane.cwd,
      cols: pane.cols,
      rows: pane.rows,
    });

    const child = spawn("python3", ["-u", BRIDGE_SCRIPT, bridgeConfig], {
      cwd: pane.cwd,
      env: process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    pane.child = child;

    let lineBuf = "";
    child.stdout.on("data", (chunk) => {
      if (pane.child !== child) return;
      lineBuf += chunk.toString("utf8");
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
        if (msg.t === "o" && typeof msg.d === "string") {
          const rawBuf = Buffer.from(msg.d, "base64");
          const utf8 = rawBuf.toString("utf8");
          appendRingBuffer(pane, rawBuf);
          pane.detector.onOutput(utf8);
          for (const client of pane.clients) {
            client.sendJson({ type: "data", data: utf8 });
          }
          reevaluatePane(pane);
        } else if (msg.t === "fg") {
          pane.detector.onForeground({ comm: msg.comm, shell: msg.shell });
          reevaluatePane(pane);
        } else if (msg.t === "x") {
          pane.exited = true;
          pane.exitCode = typeof msg.code === "number" ? msg.code : null;
          pane.detector.onExit({ code: pane.exitCode });
          pane.attention = pane.detector.evaluate();
          pane.updatedAt = new Date().toISOString();
          for (const client of pane.clients) {
            client.sendJson({ type: "exit", code: pane.exitCode, pane: summarizePane(pane) });
          }
          onFleetEvent?.({ type: "pane_updated", pane: summarizePane(pane) });
        }
      }
    });

    child.stderr.on("data", (chunk) => {
      const text = chunk.toString("utf8").trim();
      if (text) log?.(`pty[${pane.id.slice(0, 8)}] stderr: ${text}`);
    });

    child.on("exit", (code) => {
      if (pane.child !== child) return;
      if (!pane.exited) {
        pane.exited = true;
        pane.exitCode = code;
        pane.detector.onExit({ code });
        pane.attention = pane.detector.evaluate();
        pane.updatedAt = new Date().toISOString();
        onFleetEvent?.({ type: "pane_updated", pane: summarizePane(pane) });
      }
    });
  }

  function restartPane(paneId) {
    const pane = panes.get(paneId);
    if (!pane) return undefined;
    // Restart also launches a process; the original path may have moved or lost authorization.
    const cwd = realpathSync(pane.cwd);
    assertAllowedCwd(cwd);
    if (!statSync(cwd).isDirectory()) throw new Error(`Not a directory: ${cwd}`);
    pane.cwd = cwd;
    try {
      if (pane.child && pane.child.exitCode === null) {
        if (pane.child.stdin?.writable) {
          pane.child.stdin.write(`${JSON.stringify({ t: "k" })}\n`);
        }
        pane.child.kill("SIGTERM");
      }
    } catch {}
    pane.exited = false;
    pane.exitCode = null;
    pane.detector = createPaneDetector({ isAgentPreset: pane.isAgent });
    pane.attention = { state: pane.isAgent ? "working" : "idle", reason: pane.isAgent ? "Restarting" : "Shell", fgComm: "" };
    pane.updatedAt = new Date().toISOString();
    const banner = "\r\n\x1b[90m─── Restarted ───\x1b[0m\r\n";
    appendRingBuffer(pane, Buffer.from(banner, "utf8"));
    for (const client of pane.clients) {
      client.sendJson({ type: "data", data: banner });
    }
    attachBridgeProcess(pane);
    broadcastPaneState(pane);
    return summarizePane(pane);
  }

  function writeInput(paneId, data) {
    const pane = panes.get(paneId);
    if (!pane || pane.exited || !pane.child?.stdin?.writable) return false;
    const text = String(data ?? "");
    if (!text) return true;
    pane.detector.onInput();
    const encoded = Buffer.from(text, "utf8").toString("base64");
    pane.child.stdin.write(`${JSON.stringify({ t: "i", d: encoded })}\n`);
    reevaluatePane(pane);
    return true;
  }

  function resizePane(paneId, cols, rows) {
    const pane = panes.get(paneId);
    if (!pane || pane.exited || !pane.child?.stdin?.writable) return false;
    const c = Math.max(20, Math.min(400, Math.round(Number(cols) || pane.cols)));
    const r = Math.max(8, Math.min(160, Math.round(Number(rows) || pane.rows)));
    if (c === pane.cols && r === pane.rows) return true;
    pane.cols = c;
    pane.rows = r;
    pane.child.stdin.write(`${JSON.stringify({ t: "r", c, r })}\n`);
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
    const all = pane.detector.getScreenTail().split("\n");
    return all.slice(-Math.max(1, Math.min(500, lines))).join("\n");
  }

  function killPane(paneId) {
    const pane = panes.get(paneId);
    if (!pane) return false;
    panes.delete(paneId);
    try {
      if (pane.child && pane.child.exitCode === null) {
        if (pane.child.stdin?.writable) {
          pane.child.stdin.write(`${JSON.stringify({ t: "k" })}\n`);
        }
        pane.child.kill("SIGTERM");
      }
    } catch {}
    for (const client of pane.clients) {
      client.close(1000, "Pane closed");
    }
    pane.clients.clear();
    onFleetEvent?.({ type: "pane_removed", paneId });
    return true;
  }

  function attachClient(paneId, wsClient) {
    const pane = panes.get(paneId);
    if (!pane) {
      wsClient.sendJson({ type: "error", error: "Pane not found" });
      wsClient.close(1008, "Pane not found");
      return;
    }
    pane.clients.add(wsClient);
    const snapshotText = Buffer.concat(pane.chunks).toString("utf8");
    wsClient.sendJson({
      type: "snapshot",
      data: snapshotText,
      pane: summarizePane(pane),
    });

    wsClient.on("message", (raw) => {
      if (typeof raw !== "string") return;
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (msg.type === "input" && typeof msg.data === "string") {
        writeInput(paneId, msg.data);
      } else if (msg.type === "resize") {
        const c = Math.max(20, Math.min(400, Math.round(Number(msg.cols) || pane.cols)));
        const r = Math.max(8, Math.min(160, Math.round(Number(msg.rows) || pane.rows)));
        pane.clientSizes.set(wsClient, { cols: c, rows: r });
        if (msg.force === true || pane.clientSizes.size <= 1) {
          resizePane(paneId, c, r);
        } else {
          // Multi-client protection: prefer the widest connected client so mobile inspection never crushes desktop PTY.
          let best = { cols: c, rows: r };
          for (const size of pane.clientSizes.values()) {
            if (size.cols > best.cols) best = size;
          }
          resizePane(paneId, best.cols, best.rows);
        }
      } else if (msg.type === "settle") {
        settlePane(paneId);
      }
    });

    wsClient.on("close", () => {
      pane.clients.delete(wsClient);
      pane.clientSizes.delete(wsClient);
      if (pane.clientSizes.size > 0) {
        let best;
        for (const size of pane.clientSizes.values()) {
          if (!best || size.cols > best.cols) best = size;
        }
        if (best) resizePane(paneId, best.cols, best.rows);
      }
    });
  }

  function listPanes() {
    return Array.from(panes.values()).map(summarizePane);
  }

  function disposeAll() {
    clearInterval(sweepTimer);
    for (const id of Array.from(panes.keys())) {
      killPane(id);
    }
  }

  return {
    getPresets: () => presets,
    listPanes,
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
