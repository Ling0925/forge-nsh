import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { lstatSync, promises as fsPromises, statSync } from "node:fs";
import { chmod, copyFile, lstat, mkdir, mkdtemp, open, readFile, readdir, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import { register, registerHooks } from "node:module";
import { createConnection, createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { brotliCompressSync, brotliDecompressSync, gunzipSync, gzipSync } from "node:zlib";
import { precompressDirectory } from "./build.mjs";
import { createFleetEventBroadcaster, serveStatic } from "./forge-nsh.mjs";
import { acceptWebSocket, encodeJsonFrame, encodeTextFrame } from "../server/ws.mjs";
import { createAuthManager } from "../server/auth.mjs";
import { createControlPlaneHandler } from "../server/control-routes.mjs";
import { createControlSocket } from "../server/control-socket.mjs";
import { createAllowedRoots, createFleetStore } from "../server/fleet-store.mjs";
import {
  assertOutsideGitMetadata,
  createGitService,
  createNulPathDecoder,
  hasGitMetadataSegment,
  parseSafeHttpUrl,
  selectTopSearchMatches,
  toSearchEntry,
} from "../server/git/service.mjs";
import { createPaneDetector, stripAnsiForTail } from "../server/pty/detector.mjs";
import { createHerdrBridge } from "../server/pty/herdr-bridge.mjs";
import { createPtyManager } from "../server/pty/manager.mjs";
import {
  applyDocumentLanguage,
  buildInputClass,
  buildResizeHandleClass,
  buildResizeHandleThumbClass,
  buildSearchInputContainerClass,
  buildSearchInputFieldClass,
  buildSelectSearchClass,
  buildSplitResizeActionButtonClass,
  buildSplitResizePopoverClass,
  buildSplitResizeTriggerClass,
  captureFocusReturn,
  claimFocusGeneration,
  clearFocusRegistryForTests,
  createFocusReturnController,
  createOverlayController,
  createOverlayId,
  FOCUS_INSET_RING_CLASS,
  FOCUS_RING_CLASS,
  FOCUS_WITHIN_INSET_RING_CLASS,
  FOCUS_WITHIN_RING_CLASS,
  focusLandmarkTarget,
  getFocusGeneration,
  getTopOverlayId,
  hasOpenOverlay,
  isImeComposingEvent,
  isTopOverlay,
  pushOverlay,
  registerFocusTarget,
  removeOverlay,
  requestPendingFocusReturn,
  resetFocusGenerationForTests,
  resetOverlayStackForTests,
  resolveFocusReturnTarget,
  restoreFocus,
  restoreScopedFocus,
  scheduleFocus,
} from "../src/ui/focus.ts";
import {
  clampSplitSize,
  computeSplitActionState,
  computeSplitHandlePosition,
  computeSplitPopoverPlacement,
  formatSplitActionLabel,
  formatSplitHandleLabel,
  formatSplitResizeAnnouncement,
  formatSplitSizeValue,
  resolveActiveHandles,
  SPLIT_PANEL_COPY,
} from "../src/ui/split-panel-model.ts";
import {
  buildHistoryMetadataIndex,
  findTranscriptMatches,
  groupTranscriptEntries,
  mergeGroupedTranscriptTail,
  stepSearchIndex,
} from "../src/transcript-actions.ts";
import { createControlClient } from "./ctl.mjs";

async function tempDirectory(t, label) {
  const dir = await mkdtemp(join(tmpdir(), `forge-${label}-`));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function cookieRequest(pairing) {
  return { headers: { cookie: pairing.cookie.split(";")[0] } };
}

async function callControl(handler, path, body, remoteAddress, headers = {}) {
  const request = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {
    method: body === undefined ? "GET" : "POST", headers, socket: { remoteAddress },
  });
  const response = {
    writeHead(status, resHeaders) { Object.assign(this, { status, headers: resHeaders }); },
    end(raw) {
      this.raw = raw;
      if (this.headers?.["Content-Encoding"] === "gzip") {
        this.body = JSON.parse(gunzipSync(raw).toString("utf8"));
      } else {
        this.body = JSON.parse(typeof raw === "string" ? raw : raw.toString("utf8"));
      }
    },
  };
  assert.equal(await handler(request, response, path), true);
  return response;
}

class TestSocket extends EventEmitter {
  writable = true;
  writableLength = 0;
  destroyed = false;
  writes = [];

  write(data) { this.writes.push(data); }
  end(done) { done?.(); }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit("close");
  }
}

function websocketFixture(t) {
  const socket = new TestSocket();
  const ws = acceptWebSocket({ headers: { "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==" } }, socket);
  t.after(() => ws.close());
  return { ws, socket };
}

function clientFrame(opcode, data, { fin = true, mask = true } = {}) {
  const payload = Buffer.from(data);
  const extended = payload.length < 126 ? 0 : payload.length < 65536 ? 2 : 8;
  const frame = Buffer.alloc(2 + extended + (mask ? 4 : 0) + payload.length);
  frame[0] = (fin ? 0x80 : 0) | opcode;
  frame[1] = (mask ? 0x80 : 0) | (extended === 8 ? 127 : extended === 2 ? 126 : payload.length);
  if (extended === 2) frame.writeUInt16BE(payload.length, 2);
  if (extended === 8) frame.writeBigUInt64BE(BigInt(payload.length), 2);
  const key = Buffer.from([0x12, 0x34, 0x56, 0x78]);
  if (mask) key.copy(frame, 2 + extended);
  for (let i = 0; i < payload.length; i += 1) {
    frame[frame.length - payload.length + i] = payload[i] ^ (mask ? key[i % 4] : 0);
  }
  return frame;
}

describe("Gateway WebSocket", () => {
  it("resets heartbeat misses on Pong and cleans up after two unanswered rounds", (t) => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    const { ws, socket } = websocketFixture(t);
    let closed = 0;
    ws.on("close", () => { closed += 1; });
    t.mock.timers.tick(15000);
    assert.equal(socket.writes.at(-1)[0], 0x89);
    t.mock.timers.tick(15000);
    socket.emit("data", clientFrame(0xa, ""));
    for (let i = 0; i < 2; i += 1) t.mock.timers.tick(15000);
    assert.equal(ws.isOpen(), true);
    t.mock.timers.tick(15000);
    assert.equal(socket.destroyed, true);
    assert.equal(closed, 1);
  });

  it("assembles fragmented UTF-8 across transport chunks and interleaved Ping", (t) => {
    const { ws, socket } = websocketFixture(t);
    const messages = [];
    ws.on("message", (msg) => messages.push(msg));
    const bytes = Buffer.from("你好🙂");
    const first = clientFrame(1, bytes.subarray(0, 2), { fin: false });
    socket.emit("data", first.subarray(0, 3));
    socket.emit("data", Buffer.concat([first.subarray(3), clientFrame(9, "ping"), clientFrame(0, bytes.subarray(2))]));
    assert.deepEqual(messages, ["你好🙂"]);
    assert.deepEqual(socket.writes.at(-1), Buffer.from("\x8a\x04ping", "latin1"));
  });

  it("rejects an entire fragmented message over 2 MiB with 1009", (t) => {
    const { socket } = websocketFixture(t);
    const fragment = Buffer.alloc(1024 * 1024);
    socket.emit("data", clientFrame(2, fragment, { fin: false }));
    socket.emit("data", clientFrame(0, fragment, { fin: false }));
    assert.equal(socket.destroyed, false);
    socket.emit("data", clientFrame(0, "a"));
    assert.equal(socket.writes.at(-1).readUInt16BE(2), 1009);
    assert.equal(socket.destroyed, true);
  });

  for (const [label, frame] of [
    ["unmasked text", clientFrame(1, "hello", { mask: false })],
    ["fragmented Ping", clientFrame(9, "", { fin: false })],
    ["oversized Pong", clientFrame(0xa, Buffer.alloc(126))],
    ["unexpected continuation", clientFrame(0, "x")],
  ]) {
    it(`rejects ${label} with 1002`, (t) => {
      const { socket } = websocketFixture(t);
      socket.emit("data", frame);
      assert.equal(socket.writes.at(-1).readUInt16BE(2), 1002);
      assert.equal(socket.destroyed, true);
    });
  }

  it("drops slow consumers instead of buffering writes past 4 MiB", (t) => {
    const { ws, socket } = websocketFixture(t);
    socket.writableLength = 4 * 1024 * 1024;
    assert.equal(ws.sendText("output"), false);
    assert.equal(socket.writes.length, 1); // Only the upgrade response.
    assert.equal(socket.destroyed, true);
  });
});

describe("PTY 4-state detector", () => {
  it("transitions shell from idle -> working -> done -> idle on settle", () => {
    const det = createPaneDetector({ isAgentPreset: false });
    const t0 = Date.now();
    assert.equal(det.evaluate(t0).state, "idle");

    det.onForeground({ comm: "npm", shell: false });
    det.onOutput("Running tests...\n");
    assert.equal(det.evaluate(Date.now() + 100).state, "working");

    det.onForeground({ comm: "bash", shell: true });
    assert.equal(det.evaluate(Date.now() + 1500).state, "done");

    det.settle();
    assert.equal(det.evaluate(Date.now() + 2000).state, "idle");
  });

  it("detects Claude Code / Codex approval prompts as blocked", () => {
    const det = createPaneDetector({ isAgentPreset: true });
    det.onForeground({ comm: "claude", shell: false });
    det.onOutput("Do you want to make this edit to App.tsx?\n  1. Yes\n  2. No\nEsc to cancel");
    const res = det.evaluate(Date.now() + 800);
    assert.equal(res.state, "blocked");
    assert.equal(res.reason, "Approve");
  });

  it("keeps Braille spinner output classified as working instead of done", () => {
    const det = createPaneDetector({ isAgentPreset: true });
    det.onForeground({ comm: "claude", shell: false });
    det.onOutput("⠋ Thinking...\n❯ ");
    const res = det.evaluate(Date.now() + 2100);
    assert.equal(res.state, "working");
  });

  it("classifies idle CLI agent prompt after silence as done, then idle on settle", () => {
    const det = createPaneDetector({ isAgentPreset: true });
    det.onForeground({ comm: "claude", shell: false });
    det.onInput();
    det.onOutput("Finished refactoring.\n❯ ");
    const res = det.evaluate(Date.now() + 2200);
    assert.equal(res.state, "done");
    det.settle();
    assert.equal(det.evaluate(Date.now() + 2600).state, "idle");
  });

  it("detects OSC 9 notification as blocked and clears on user input", () => {
    const det = createPaneDetector({ isAgentPreset: true });
    det.onOutput("Working\x1b]9;Needs approval\x07");
    const blocked = det.evaluate(Date.now() + 100);
    assert.equal(blocked.state, "blocked");
    assert.equal(blocked.reason, "Needs approval");
    det.onInput();
    assert.notEqual(det.evaluate(Date.now() + 200).state, "blocked");
  });

  it("classifies non-zero exit as blocked and clears on settle", () => {
    const det = createPaneDetector({ isAgentPreset: false });
    det.onOutput("Error: build failed\n");
    det.onExit({ code: 2 });
    const res = det.evaluate(Date.now() + 100);
    assert.equal(res.state, "blocked");
    assert.equal(res.reason, "Exit 2");
    det.settle();
    assert.equal(det.evaluate(Date.now() + 200).state, "idle");
  });

  it("ignores ordinary rejection/permission logs and approvals outside the last five nonblank lines", () => {
    const det = createPaneDetector({ isAgentPreset: false });
    det.onOutput("Continue? [y/N]\nlog 1\nlog 2\nPromise rejected\npermission denied\nrejectUpgrade\n");
    assert.equal(det.evaluate(Date.now() + 800).state, "idle");
    det.onOutput("Password: \n\n\n\n\n\n");
    assert.equal(det.evaluate(Date.now() + 800).reason, "Password");
  });

  it("clears obsolete approval text on split CSI clear, scrollback clear, and carriage-return overwrite", () => {
    const det = createPaneDetector({ isAgentPreset: true, hasInitialCommand: true });
    det.onOutput("Continue? [y/N]");
    assert.equal(det.evaluate(Date.now() + 800).state, "blocked");
    det.onOutput("\x1b[");
    det.onOutput("2JWelcome\r");
    det.onOutput("\nAllow always");
    assert.equal(det.evaluate(Date.now() + 800).state, "blocked");
    det.onOutput("\r");
    det.onOutput("\x1b[32mReady\x1b[0m");
    assert.equal(det.getScreenTail(), "Welcome\nReady");
    assert.notEqual(det.evaluate(Date.now() + 800).state, "blocked");
    det.onOutput("\x1b[3J❯ ");
    assert.equal(det.getScreenTail(), "❯ ");
  });

  it("detects a silent nonzero exit even in the same millisecond as input", (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 100 });
    const det = createPaneDetector({ isAgentPreset: true });
    det.onInput();
    det.onExit({ code: 127 });
    assert.equal(det.evaluate().reason, "Exit 127");
    det.settle();
    assert.equal(det.evaluate().state, "idle");
  });

  it("keeps a freshly launched interactive agent out of the inbox until it receives work", () => {
    const idle = createPaneDetector({ isAgentPreset: true });
    assert.equal(idle.evaluate().state, "idle");
    idle.onForeground({ comm: "codex", shell: false });
    idle.onOutput("Welcome to Codex\r\n❯ ");
    assert.equal(idle.evaluate(Date.now() + 2400).state, "idle");
    const initialCommand = createPaneDetector({ isAgentPreset: true, hasInitialCommand: true });
    initialCommand.onOutput("Task finished\n❯ ");
    assert.equal(initialCommand.evaluate(Date.now() + 2400).state, "done");
  });

  it("ignores persistent Claude Code status footers and detects prompts above status bars", () => {
    const det = createPaneDetector({ isAgentPreset: true, hasInitialCommand: true });
    det.onForeground({ comm: "claude", shell: false });
    det.onOutput(
      "Done! Refactored cache layer.\n" +
      "──────────────────────────────\n" +
      "❯ \n" +
      "──────────────────────────────\n" +
      "⏵⏵ accept edits on (shift+tab to cycle) · esc to cancel · 42%\n",
    );
    // Must not false-trigger blocked on persistent footer text after 650ms silence.
    assert.notEqual(det.evaluate(Date.now() + 900).state, "blocked");
    // Must recognize the idle prompt above the divider + status bar after 1800ms silence.
    assert.equal(det.evaluate(Date.now() + 2200).state, "done");

    // Active spinner with esc-to-interrupt hint must remain working, never blocked.
    const working = createPaneDetector({ isAgentPreset: true, hasInitialCommand: true });
    working.onForeground({ comm: "claude", shell: false });
    working.onOutput("⠋ Running tests…\nEsc to interrupt\naccept edits on (shift+tab to cycle)");
    assert.equal(working.evaluate(Date.now() + 1000).state, "working");

    // Normal output lines after an earlier prompt must not trigger done.
    const midOutput = createPaneDetector({ isAgentPreset: true, hasInitialCommand: true });
    midOutput.onForeground({ comm: "claude", shell: false });
    midOutput.onOutput("❯ fix tests\nChecking server/git/service.mjs\nRunning unit suite");
    assert.equal(midOutput.evaluate(Date.now() + 2500).state, "working");

    // Real approval question with Accept edits? or OSC 777 still triggers blocked.
    const realApprove = createPaneDetector({ isAgentPreset: true, hasInitialCommand: true });
    realApprove.onForeground({ comm: "claude", shell: false });
    realApprove.onOutput("Accept edits? [y/n]");
    assert.equal(realApprove.evaluate(Date.now() + 900).state, "blocked");

    const osc777 = createPaneDetector({ isAgentPreset: true, hasInitialCommand: true });
    osc777.onOutput("Paused\x1b]777;notify;Waiting for input\x1b\\");
    assert.equal(osc777.evaluate(Date.now() + 100).state, "blocked");
  });

  it("strips ANSI and preserves >4 KiB tail up to 32 KiB", () => {
    const lines = Array.from({ length: 140 }, (_, i) => `\x1b[32mline-${String(i).padStart(3, "0")}\x1b[0m: ${"x".repeat(60)}`);
    const tail = stripAnsiForTail(lines.join("\r\n"), { maxLines: 140 });
    assert.ok(tail.length > 4096);
    assert.ok(tail.includes("line-000:"));
    assert.ok(tail.includes("line-139:"));
    assert.ok(!tail.includes("\x1b["));

    const huge = Array.from({ length: 450 }, (_, i) => `row-${i}: ${"a".repeat(120)}`).join("\n");
    const capped = stripAnsiForTail(huge, { maxLines: 500 });
    assert.ok(capped.length <= 32 * 1024);
    assert.ok(capped.includes("row-449:"));
  });

  it("stripAnsiForTail matches full-buffer stripping across clear-screen, OSC newlines, overwrites, and clamping", () => {
    const FULL_TOKEN_RE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|(\x1b(?:\[[0-?]*[ -/]*|\][^\x07\x1b]*\x1b?)?$)|\x1b[^\r\n]|\r|\n|[^\x1b\r\n]+/g;
    function referenceStripAnsiForTail(rawText, { maxLines = 500, maxChars = 32 * 1024 } = {}) {
      if (!rawText) return "";
      const lines = [""];
      let carriageReturn = false;
      for (const [token, incomplete] of rawText.matchAll(FULL_TOKEN_RE)) {
        if (incomplete) continue;
        if (token === "\x1b[2J" || token === "\x1b[3J") {
          lines.length = 1;
          lines[0] = "";
          carriageReturn = false;
        } else if (token === "\x1b[2K" || (carriageReturn && /^\x1b\[0?K$/.test(token))) {
          lines[lines.length - 1] = "";
          carriageReturn = false;
        } else if (token.startsWith("\x1b")) {
          continue;
        } else if (token === "\r") {
          carriageReturn = true;
        } else if (token === "\n") {
          carriageReturn = false;
          lines.push("");
        } else {
          if (carriageReturn) {
            lines[lines.length - 1] = "";
            carriageReturn = false;
          }
          lines[lines.length - 1] += token;
        }
      }
      const clampedLines = Math.max(1, Math.min(500, Number(maxLines) || 80));
      let joined = lines.slice(-clampedLines).join("\n");
      if (joined.length > maxChars) {
        joined = joined.slice(-maxChars);
        const firstNewline = joined.indexOf("\n");
        if (firstNewline >= 0 && firstNewline < joined.length - 1) {
          joined = joined.slice(firstNewline + 1);
        }
      }
      return joined;
    }

    const cases = [
      // Clear-screen resets (\x1b[2J and \x1b[3J)
      "old-1\nold-2\nold-3\x1b[2Jafter-2J-1\nafter-2J-2",
      "old-1\nold-2\nold-3\x1b[3Jafter-3J-1\nafter-3J-2\nafter-3J-3",
      "\x1b[2Jonly-after-leading-clear",
      // Escaped \x1b\x1b[2J must stay intact; triple \x1b\x1b\x1b[2J clears
      "before-1\nbefore-2\n\x1b\x1b[2Jkept-line\nlast-line",
      "before-1\nbefore-2\n\x1b\x1b\x1b[2Jcleared-to-here\nlast-line",
      // OSC payloads with embedded newlines (BEL, ST, mid-line, and incomplete trailing)
      "L0\nL1\nL2\x1b]0;title-a\ntitle-b\ntitle-c\x07L3\nL4",
      "L0\nL1\nL2\x1b]777;notify;part1\npart2\npart3\x1b\\L3\nL4\nL5",
      "L0\nL1\nL2\nL3\x1b]0;unterminated\nwith\nnewlines",
      "L0\n\x1b]0;a\nb\x07\nL1\n\x1b]0;c\nd\x1b\\\nL2\nL3",
      // Heavy >32 KiB raw \r and \x1b[2K overwrites collapsing to short clean output
      "header-1\nheader-2\n" + Array.from({ length: 1200 }, (_, i) => `\x1b[33mprogress-${String(i).padStart(4, "0")}-${"=".repeat(24)}\x1b[0m\r\x1b[0K`).join("") + "done-line\nfinal-line",
      "a\nb\nc\ntemp-line\x1b[2Kreplaced-line\nnext-line",
      // Trailing newlines and edge inputs
      "\n\n\n\n",
      "\nleading-newline",
      "single-line-without-newline",
    ];

    for (const sample of cases) {
      for (const maxLines of [1, 2, 3, 5, 80, 500, 0, -5, 999]) {
        assert.equal(
          stripAnsiForTail(sample, { maxLines }),
          referenceStripAnsiForTail(sample, { maxLines }),
          `mismatch for maxLines=${maxLines} on sample=${JSON.stringify(sample.slice(0, 60))}`,
        );
      }
      for (const maxChars of [16, 64, 32 * 1024]) {
        assert.equal(
          stripAnsiForTail(sample, { maxLines: 5, maxChars }),
          referenceStripAnsiForTail(sample, { maxLines: 5, maxChars }),
          `mismatch for maxChars=${maxChars}`,
        );
      }
    }
  });

  it("matches exact 4096-char screenTail semantics across chunked ANSI, overwrites, >4096-char lines, split escapes, and OSC notices", () => {
    // 1. Chunked ANSI output and intra-chunk / cross-chunk carriage-return + eraseLine overwrites.
    const det = createPaneDetector({ isAgentPreset: true, hasInitialCommand: true });
    det.onOutput("\x1b[32mStep 1\x1b[0m\r\n\x1b[33mLoading 10%\x1b[0m\r\x1b[33mLoading 50%\x1b[0m\r");
    det.onOutput("\x1b[K\x1b[32mDone!\x1b[0m\n\x1b[31mTemp line\x1b[2KReplaced");
    assert.equal(det.getScreenTail(), "Step 1\nDone!\nReplaced");

    // 2. Single line >4096 chars before CR or \x1b[2K evicts earlier newlines before erasing.
    const longSingle = createPaneDetector({ isAgentPreset: true });
    longSingle.onOutput("prefix\n" + "a".repeat(5000) + "\rfinal");
    assert.equal(longSingle.getScreenTail(), "final");

    const longEraseK = createPaneDetector({ isAgentPreset: true });
    longEraseK.onOutput("header\n" + "b".repeat(4090));
    // Adding 10 more chars evicts "header\n" (7 chars) before \x1b[2K runs.
    longEraseK.onOutput("c".repeat(10) + "\x1b[2Kafter");
    assert.equal(longEraseK.getScreenTail(), "after");

    // 3. Partial eviction before eraseLine preserves the exact surviving prefix.
    const partialEvict = createPaneDetector({ isAgentPreset: true });
    partialEvict.onOutput("A".repeat(4096));
    partialEvict.onOutput("\n" + "B".repeat(3000) + "\rX");
    assert.equal(partialEvict.getScreenTail(), "A".repeat(1095) + "\nX");

    // Partial eviction entirely inside a single chunk with multiple lines before eraseLine.
    const intraChunkEvict = createPaneDetector({ isAgentPreset: true });
    intraChunkEvict.onOutput("A".repeat(100));
    intraChunkEvict.onOutput("B".repeat(3000) + "\n" + "C".repeat(2000) + "\n" + "D".repeat(1000) + "\rX");
    assert.equal(intraChunkEvict.getScreenTail(), "B".repeat(1094) + "\n" + "C".repeat(2000) + "\nX");

    // 4. Split CSI and OSC 9 / 777 escapes across chunk boundaries interleaved with CSI colors.
    const oscDet = createPaneDetector({ isAgentPreset: true, hasInitialCommand: true });
    oscDet.onOutput("\x1b[36mWorking\x1b[0m\x1b]9;Need ");
    assert.notEqual(oscDet.evaluate(Date.now() + 100).state, "blocked");
    oscDet.onOutput("approval\x07\x1b[32m...\x1b[0m");
    const osc9 = oscDet.evaluate(Date.now() + 100);
    assert.equal(osc9.state, "blocked");
    assert.equal(osc9.reason, "Need approval");
    assert.equal(oscDet.getScreenTail(), "Working...");

    // Clear screen resets both pending buffer and oscNotice; split OSC 777 with ST terminator works.
    oscDet.onOutput("buffered-before-clear\x1b[2JFresh\x1b]777;notify;Paused\x1b");
    assert.equal(oscDet.getScreenTail(), "Fresh");
    assert.notEqual(oscDet.evaluate(Date.now() + 100).state, "blocked");
    oscDet.onOutput("\\");
    const osc777 = oscDet.evaluate(Date.now() + 100);
    assert.equal(osc777.state, "blocked");
    assert.equal(osc777.reason, "notify;Paused");
  });

  it("handles malformed CSI/OSC escapes and lone ESC before CR/LF identically to regex fallback", () => {
    // Malformed CSI (\x1b[\r) consumes \x1b[ and lets \r overwrite the current line.
    const malCsi = createPaneDetector({ isAgentPreset: true });
    malCsi.onOutput("old\x1b[\rnew");
    assert.equal(malCsi.getScreenTail(), "new");
    assert.equal(stripAnsiForTail("old\x1b[\rnew"), "new");

    // Malformed CSI with params before LF consumes \x1b[, keeps params, and preserves LF.
    const malCsiParam = createPaneDetector({ isAgentPreset: true });
    malCsiParam.onOutput("foo\x1b[12\nbar");
    assert.equal(malCsiParam.getScreenTail(), "foo12\nbar");
    assert.equal(stripAnsiForTail("foo\x1b[12\nbar"), "foo12\nbar");

    // Malformed OSC with unescaped ESC not followed by '\\' consumes \x1b] and resumes scanning.
    const malOsc = createPaneDetector({ isAgentPreset: true });
    malOsc.onOutput("pre\x1b]bad\x1b[32mok\x1b[0m");
    assert.equal(malOsc.getScreenTail(), "prebadok");
    assert.equal(stripAnsiForTail("pre\x1b]bad\x1b[32mok\x1b[0m"), "prebadok");

    // Lone ESC before CR or LF skips only ESC so CR/LF still executes.
    const loneEsc = createPaneDetector({ isAgentPreset: true });
    loneEsc.onOutput("first\x1b\rsecond\x1b\nthird");
    assert.equal(loneEsc.getScreenTail(), "second\nthird");
    assert.equal(stripAnsiForTail("first\x1b\rsecond\x1b\nthird"), "second\nthird");

    // Two-byte non-CSI/OSC escape is consumed; oversized incomplete escape (>4096) is dropped.
    const twoByte = createPaneDetector({ isAgentPreset: true });
    twoByte.onOutput("a\x1bMb");
    assert.equal(twoByte.getScreenTail(), "ab");
    twoByte.onOutput("\x1b]9;" + "x".repeat(4100));
    twoByte.onOutput("\x07tail");
    assert.equal(twoByte.evaluate(Date.now() + 100).state, "idle");
    assert.ok(twoByte.getScreenTail().endsWith("tail"));
  });

  it("preserves OSC 9/777 notices inside >16 KiB ANSI chunks and clears prior notices on \\x1b[2J", () => {
    const ansiBlock = Array.from(
      { length: 240 },
      (_, i) => `\x1b[38;5;${(i % 200) + 16}m[line-${String(i).padStart(3, "0")}]\x1b[0m \x1b[1;32mINFO\x1b[0m payload-${"x".repeat(48)}\r\n`,
    ).join("");
    assert.ok(ansiBlock.length > 16 * 1024);

    // OSC 9 near the start of a >16 KiB ANSI chunk must still trigger blocked.
    const osc9Det = createPaneDetector({ isAgentPreset: true, hasInitialCommand: true });
    osc9Det.onOutput("\x1b]9;Early approval needed\x07" + ansiBlock);
    const r9 = osc9Det.evaluate(Date.now() + 100);
    assert.equal(r9.state, "blocked");
    assert.equal(r9.reason, "Early approval needed");
    assert.equal(osc9Det.getScreenTail().length, 4096);
    assert.ok(!osc9Det.getScreenTail().includes("\x1b["));

    // OSC 777 near the start of a >16 KiB ANSI chunk must still trigger blocked.
    const osc777Det = createPaneDetector({ isAgentPreset: true, hasInitialCommand: true });
    osc777Det.onOutput("\x1b]777;notify;Long chunk pause\x1b\\" + ansiBlock);
    const r777 = osc777Det.evaluate(Date.now() + 100);
    assert.equal(r777.state, "blocked");
    assert.equal(r777.reason, "notify;Long chunk pause");

    // \x1b[2J inside a >16 KiB chunk clears prior OSC notice and buffered screenTail.
    const clearedDet = createPaneDetector({ isAgentPreset: true, hasInitialCommand: true });
    clearedDet.onOutput("\x1b]9;Stale notice\x07" + ansiBlock + "\x1b[2J\x1b[32mAfter clear\x1b[0m");
    assert.equal(clearedDet.getScreenTail(), "After clear");
    assert.notEqual(clearedDet.evaluate(Date.now() + 100).state, "blocked");

    // Empty OSC 9 / 777 payloads must not trigger blocked.
    const emptyOsc = createPaneDetector({ isAgentPreset: true, hasInitialCommand: true });
    emptyOsc.onOutput("ok\x1b]9;\x07\x1b]777;\x1b\\");
    assert.notEqual(emptyOsc.evaluate(Date.now() + 100).state, "blocked");
  });

  it("evaluates multi-line tails accurately with backward newline scans", () => {
    // Active spinner in last 4 lines keeps working <4000ms, but yields to idle prompt at >=4000ms.
    const spinnerDet = createPaneDetector({ isAgentPreset: true, hasInitialCommand: true });
    spinnerDet.onForeground({ comm: "claude", shell: false });
    const padding = Array.from({ length: 100 }, (_, i) => `log line ${i}: ${"a".repeat(35)}`).join("\n");
    spinnerDet.onOutput(`${padding}\n⠋ Working\nline 2\nline 3\n❯ `);
    const now = Date.now();
    assert.equal(spinnerDet.evaluate(now + 2200).state, "working");
    assert.equal(spinnerDet.evaluate(now + 4500).state, "done");

    // Spinner older than the last 4 lines does not block idle prompt detection at 2200ms.
    const oldSpinnerDet = createPaneDetector({ isAgentPreset: true, hasInitialCommand: true });
    oldSpinnerDet.onForeground({ comm: "claude", shell: false });
    oldSpinnerDet.onOutput(`${padding}\n⠋ Old spinner\nline 1\nline 2\nline 3\n❯ `);
    assert.equal(oldSpinnerDet.evaluate(Date.now() + 2200).state, "done");

    // Full >4 KiB buffer with TUI dividers and status footer still detects approval and idle prompt.
    const footerDet = createPaneDetector({ isAgentPreset: true, hasInitialCommand: true });
    footerDet.onForeground({ comm: "claude", shell: false });
    footerDet.onOutput(
      `${padding}\nAllow once\n────────────────────\n⏵⏵ accept edits on (shift+tab to cycle) · 55%\n\n\n`,
    );
    assert.equal(footerDet.evaluate(Date.now() + 900).state, "blocked");
    assert.equal(footerDet.evaluate(Date.now() + 900).reason, "Approve");
  });
});

describe("AuthManager pairing, rotation, HTTPS cookie & device revocation", () => {
  it("exempts loopback hosts", async () => {
    const dir = await mkdtemp(join(tmpdir(), "forge-auth-"));
    try {
      const auth = createAuthManager({ runDir: dir, host: "127.0.0.1", enabled: true });
      await auth.load();
      assert.equal(auth.required, false);
      assert.equal(auth.isAuthenticated({ headers: {} }), true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("pairs devices, sets Secure on HTTPS proxy, rotates without logout, and revokes single device", async () => {
    const dir = await mkdtemp(join(tmpdir(), "forge-auth-"));
    try {
      const notifications = [];
      const auth = createAuthManager({
        runDir: dir, host: "192.168.8.108", enabled: true, trustProxyTls: true,
        onTokensRevoked: (tokens) => notifications.push(tokens),
      });
      await auth.load();
      assert.equal(auth.required, true);
      assert.equal(auth.isAuthenticated({ headers: {} }), false);

      await assert.rejects(() => auth.pair({ code: "000000" }), /Invalid pairing/);

      const creds = auth.getPairingCredentials();
      const first = await auth.pair(
        { code: creds.code },
        { headers: { "x-forwarded-proto": "https", "user-agent": "Mozilla/5.0 (iPhone)" } },
      );
      assert.match(first.cookie, /HttpOnly/);
      assert.match(first.cookie, /SameSite=Strict/);
      assert.match(first.cookie, /Secure/);
      assert.equal(first.device.label, "Mobile Browser");

      await assert.rejects(() => auth.pair({ code: creds.code }), { statusCode: 401 });
      await assert.rejects(() => auth.pair({ token: creds.token }), { statusCode: 401 });
      const second = await auth.pair(
        { token: auth.getPairingCredentials().token },
        { headers: { "user-agent": "Mozilla/5.0 (Macintosh)" } },
      );
      assert.ok(!second.cookie.includes("; Secure"));
      assert.equal(second.device.label, "macOS Browser");

      const status = auth.statusFor({ headers: { cookie: first.cookie } });
      assert.equal(status.authenticated, true);
      assert.equal(status.deviceCount, 2);
      assert.equal(status.devices.length, 2);
      assert.equal(status.devices.find((d) => d.id === first.device.id)?.current, true);
      assert.notEqual(status.pairingToken, creds.token);

      // Rotate pairing code without invalidating existing sessions
      const rotated = auth.rotatePairing();
      assert.notEqual(rotated.token, creds.token);
      assert.equal(auth.isAuthenticated({ headers: { cookie: first.cookie } }), true);
      assert.equal(auth.isAuthenticated({ headers: { cookie: second.cookie } }), true);

      // Revoke only second device
      await auth.revokeDevice(second.device.id);
      assert.deepEqual(notifications.shift(), new Set([auth.sessionTokenFromRequest(cookieRequest(second))]));
      assert.equal(auth.isAuthenticated({ headers: { cookie: first.cookie } }), true);
      assert.equal(auth.isAuthenticated({ headers: { cookie: second.cookie } }), false);

      // Revoke all
      await auth.revokeAll();
      assert.deepEqual(notifications.shift(), new Set([auth.sessionTokenFromRequest(cookieRequest(first))]));
      assert.equal(auth.isAuthenticated({ headers: { cookie: first.cookie } }), false);
      const third = await auth.pair({ code: auth.getPairingCredentials().code });
      await auth.logout(cookieRequest(third));
      assert.deepEqual(notifications.shift(), new Set([auth.sessionTokenFromRequest(cookieRequest(third))]));
      assert.equal(auth.isAuthenticated(cookieRequest(third)), false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("FleetStore persistence and notifications", () => {
  it("reads the legacy file, serializes concurrent mutations and broadcasts each committed view", async (t) => {
    const dir = await tempDirectory(t, "fleet");
    const file = join(dir, "fleet-meta.json");
    await writeFile(file, '{"version":1,"threads":{"old":{"pinned":true}}}');
    const events = [];
    const store = createFleetStore(dir, { onChange: (event) => events.push(event) });
    await store.load();
    assert.deepEqual(store.getState(), {
      threads: { old: { pinned: true } }, settled: {}, snoozed: {}, allowedWorkspaces: [],
    });
    const alias = join(dir, "alias");
    await symlink(dir, alias);
    const handler = createControlPlaneHandler({
      fleetStore: store, ptyManager: { listPanes: () => [], getPresets: () => ["shell"] },
      getFleetCursor: () => events.length, securityHeaders: () => ({}),
    });
    const patch = (body) => callControl(handler, "/api/fleet/state/patch", body);
    const stamp = "2026-12-04T08:00:00.000Z";
    const [first, thread] = await Promise.all([
      store.patchState({ settled: { old: stamp }, snoozed: { old: 123, kept: 456 } }),
      store.upsertThread("sess-1", { kind: "forge", isolation: "shared", workspace: alias, pinned: true }),
    ]);
    assert.deepEqual(first.settled, { old: stamp });
    const second = await patch({ settled: { "sess-1": stamp }, removeSettled: ["old"], removeSnoozed: ["old"] });
    assert.equal(second.status, 200);
    assert.deepEqual(second.body.snoozed, { kept: 456 });
    assert.equal((await patch({ snoozed: { bad: "not a number" } })).status, 400);
    assert.equal(store.findRunningCheckoutLock(dir, ["sess-1"])?.sessionId, "sess-1");
    assert.equal(store.findRunningCheckoutLock(dir, ["other"]), undefined);
    const allowed = await store.addAllowedWorkspace(alias);
    await store.addAllowedWorkspace(dir);
    await store.deleteThread("old");
    await store.deleteThread("missing");
    const synced = { settled: { "sess-1": stamp }, snoozed: { kept: 456 }, allowedWorkspaces: [allowed] };
    assert.deepEqual(events, [
      { type: "fleet_state_updated", settled: { old: stamp }, snoozed: { old: 123, kept: 456 }, allowedWorkspaces: [] },
      { type: "thread_updated", thread },
      { type: "fleet_state_updated", ...synced, allowedWorkspaces: [] },
      { type: "fleet_state_updated", ...synced },
      { type: "thread_deleted", sessionId: "old" },
    ]);
    const state = { threads: { "sess-1": thread }, ...synced };
    assert.deepEqual((await callControl(handler, "/api/fleet/meta")).body, { ...state, cursor: 5, panes: [], presets: ["shell"] });
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { version: 1, ...state });
    const reloaded = createFleetStore(dir);
    await reloaded.load();
    assert.deepEqual(reloaded.getState(), state);
  });

  it("persists fleet-meta.json with 0o600 permissions and ignores pre-existing .tmp symlinks", async (t) => {
    const baseDir = await tempDirectory(t, "fleet-secure-persist");
    const runDir = join(baseDir, "run");
    const canaryPath = join(baseDir, "canary.txt");
    await writeFile(canaryPath, "canary-intact\n", "utf8");

    const store = createFleetStore(runDir);
    const handler = createControlPlaneHandler({
      fleetStore: store, ptyManager: { listPanes: () => [], getPresets: () => ["shell"] },
      getFleetCursor: () => 0, securityHeaders: () => ({}),
    });

    const first = await callControl(handler, "/api/fleet/threads/meta", {
      sessionId: "verify-perms-1",
      label: "mode-check",
    });
    assert.equal(first.status, 200);
    assert.equal((await stat(runDir)).mode & 0o777, 0o700);
    const metaPath = join(runDir, "fleet-meta.json");
    assert.equal((await stat(metaPath)).mode & 0o777, 0o600);

    const legacyTmp = join(runDir, "fleet-meta.json.tmp");
    await symlink(canaryPath, legacyTmp);

    const second = await callControl(handler, "/api/fleet/threads/meta", {
      sessionId: "verify-symlink-1",
      label: "inert-symlink-check",
    });
    assert.equal(second.status, 200);
    assert.equal(await readFile(canaryPath, "utf8"), "canary-intact\n");
    assert.equal((await stat(metaPath)).mode & 0o777, 0o600);
    const persisted = JSON.parse(await readFile(metaPath, "utf8"));
    assert.equal(persisted.threads["verify-symlink-1"]?.label, "inert-symlink-check");
    assert.deepEqual((await readdir(runDir)).sort(), ["fleet-meta.json", "fleet-meta.json.tmp"]);
  });
});

describe("LAN pairing security", () => {
  it("ignores malformed cookies and trusts forwarded TLS only when enabled", async (t) => {
    const runDir = await tempDirectory(t, "tls");
    const auth = createAuthManager({ runDir, host: "127.0.0.1", publicOrigin: "https://forge.example.test", enabled: true });
    assert.equal(auth.required, true);
    assert.equal(auth.isAuthenticated({ headers: { cookie: "forge_nsh_session=%ZZ" } }), false);
    const forwarded = { headers: { "x-forwarded-proto": "https" } };
    const first = await auth.pair({ code: auth.getPairingCredentials().code }, forwarded);
    assert.doesNotMatch(first.cookie, /; Secure/);
    assert.equal(auth.statusFor({ headers: { cookie: `a=%; ${cookieRequest(first).headers.cookie}; b=%F0` } }).authenticated, true);

    const nativeTls = { ...forwarded, socket: { encrypted: true } };
    const second = await auth.pair({ token: auth.getPairingCredentials().token }, nativeTls);
    assert.match(second.cookie, /; Secure/);
    assert.match((await auth.logout({ ...cookieRequest(second), socket: nativeTls.socket })).cookie, /; Secure/);
  });

  it("applies a sliding per-IP limit and returns HTTP Retry-After", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 1_000 });
    const runDir = await tempDirectory(t, "limit");
    const authManager = createAuthManager({ runDir, host: "192.168.8.108", enabled: true });
    const handler = createControlPlaneHandler({ authManager, securityHeaders: () => ({}) });
    const ip = "192.168.8.10";
    const pair = (body, address = ip) => callControl(handler, "/api/auth/pair", body, address);
    assert.equal((await pair({ code: "wrong" })).status, 401);
    t.mock.timers.tick(30_000);
    for (let i = 0; i < 3; i++) assert.equal((await pair({ code: "wrong" })).status, 401);
    const limited = await pair({ token: "wrong" });
    assert.equal(limited.status, 429);
    assert.equal(limited.headers["Retry-After"], "30");
    assert.match(limited.body.error, /Too many pairing attempts/);
    const { code } = authManager.getPairingCredentials();
    assert.equal((await pair({ code })).status, 429);
    assert.equal((await pair({ code: "wrong" }, "192.168.8.11")).status, 401);
    t.mock.timers.tick(30_000);
    assert.equal((await pair({ code })).status, 200);
  });

  it("rotates both credentials after global failures, clears counters, and ignores forwarded IPs", async (t) => {
    const runDir = await tempDirectory(t, "global-limit");
    const auth = createAuthManager({ runDir, host: "192.168.8.108", enabled: true });
    const initial = auth.getPairingCredentials();
    const request = (ip, ix) => ({ socket: { remoteAddress: ip }, headers: { "x-forwarded-for": `192.0.2.${ix}` } });
    for (const [ip, count] of [["192.168.8.10", 5], ["192.168.8.11", 4], ["192.168.8.12", 1]]) {
      for (let i = 0; i < count; i++) {
        await assert.rejects(() => auth.pair({ code: "wrong" }, request(ip, i)), { statusCode: i === 4 ? 429 : 401 });
      }
    }
    const rotated = auth.getPairingCredentials();
    assert.notEqual(rotated.token, initial.token);
    assert.notEqual(rotated.code, initial.code);
    await assert.rejects(() => auth.pair({ token: initial.token }, request("192.168.8.10", 15)), { statusCode: 401 });
    await auth.pair({ code: rotated.code }, request("192.168.8.10", 16));
  });

  it("rejects expired pairing credentials and redeems a fresh code/link at most once under concurrency", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 1_000 });
    const runDir = await tempDirectory(t, "expiry");
    const auth = createAuthManager({ runDir, host: "192.168.8.108", enabled: true, pairingTtlMs: 1000 });
    const initial = auth.getPairingCredentials();
    t.mock.timers.tick(1000);
    await assert.rejects(() => auth.pair({ token: initial.token }), { statusCode: 401, message: /expired/ });
    await assert.rejects(() => auth.pair({ code: initial.code }), { statusCode: 401 });
    const next = auth.getPairingCredentials();
    const results = await Promise.allSettled([auth.pair({ code: next.code }), auth.pair({ token: next.token })]);
    assert.equal(results[0].status, "fulfilled");
    assert.equal(results[1].reason.statusCode, 401);
    assert.notEqual(auth.getPairingCredentials().code, next.code);
    assert.notEqual(auth.getPairingCredentials().token, next.token);
  });

  it("persists concurrent pairing and revocation without losing the final session set", async (t) => {
    const runDir = await tempDirectory(t, "auth-writes");
    const config = { runDir, host: "192.168.8.108", enabled: true };
    const auth = createAuthManager(config);
    const p1 = auth.pair({ code: auth.getPairingCredentials().code });
    const p2 = auth.pair({ token: auth.getPairingCredentials().token });
    const [first, second] = await Promise.all([p1, p2]);
    const [, third] = await Promise.all([
      auth.revokeDevice(first.device.id),
      auth.pair({ token: auth.getPairingCredentials().token }),
      auth.logout(cookieRequest(second)),
    ]);
    const loaded = createAuthManager(config);
    await loaded.load();
    assert.equal(loaded.isAuthenticated(cookieRequest(first)), false);
    assert.equal(loaded.isAuthenticated(cookieRequest(second)), false);
    assert.equal(loaded.isAuthenticated(cookieRequest(third)), true);
    assert.deepEqual(await readdir(runDir), ["auth-sessions.json"]);
  });

  it("prunes expired and malformed sessions on load and rejects them on status and rotate", async (t) => {
    const runDir = await tempDirectory(t, "session-load-expiry");
    const storePath = join(runDir, "auth-sessions.json");
    const expiredToken = "inert-expired-session-token-marker";
    const missingCreatedAtToken = "missing-created-at-token";
    const invalidCreatedAtToken = "invalid-created-at-token";
    const validToken = "valid-recent-session-token";
    await writeFile(storePath, JSON.stringify({
      version: 1,
      sessions: {
        [expiredToken]: { id: "dead0001", label: "Old Browser", createdAt: "2020-01-01T00:00:00.000Z" },
        [missingCreatedAtToken]: { id: "dead0002", label: "No Timestamp" },
        [invalidCreatedAtToken]: { id: "dead0003", label: "Bad Timestamp", createdAt: "not-a-timestamp" },
        [validToken]: { id: "live0001", label: "Current Browser", createdAt: new Date().toISOString() },
      },
    }));

    const revokedBatches = [];
    const authManager = createAuthManager({
      runDir, host: "10.0.0.1", enabled: true,
      onTokensRevoked: (tokens) => revokedBatches.push(tokens),
    });
    await authManager.load();

    assert.equal(revokedBatches.length, 1);
    assert.deepEqual(revokedBatches[0], new Set([expiredToken, missingCreatedAtToken, invalidCreatedAtToken]));

    const persisted = JSON.parse(await readFile(storePath, "utf8"));
    assert.deepEqual(Object.keys(persisted.sessions), [validToken]);

    const expiredReq = { headers: { cookie: `forge_nsh_session=${expiredToken}` } };
    const validReq = { headers: { cookie: `forge_nsh_session=${validToken}` } };
    assert.equal(authManager.isAuthenticated(expiredReq), false);
    assert.equal(authManager.isAuthenticated({ headers: { cookie: `forge_nsh_session=${missingCreatedAtToken}` } }), false);
    assert.equal(authManager.isAuthenticated({ headers: { cookie: `forge_nsh_session=${invalidCreatedAtToken}` } }), false);
    assert.equal(authManager.isAuthenticated(validReq), true);

    const handler = createControlPlaneHandler({ authManager, securityHeaders: () => ({}) });
    const expiredStatus = await callControl(handler, "/api/auth/status", undefined, "10.0.0.2", expiredReq.headers);
    assert.equal(expiredStatus.status, 200);
    assert.equal(expiredStatus.body.authenticated, false);
    assert.equal(expiredStatus.body.deviceCount, 1);
    assert.equal(expiredStatus.body.pairingCode, undefined);
    assert.equal(expiredStatus.body.pairingToken, undefined);
    assert.equal(expiredStatus.body.devices, undefined);

    const rotateRes = await callControl(handler, "/api/auth/rotate", {}, "10.0.0.2", expiredReq.headers);
    assert.equal(rotateRes.status, 401);

    const validStatus = await callControl(handler, "/api/auth/status", undefined, "10.0.0.2", validReq.headers);
    assert.equal(validStatus.status, 200);
    assert.equal(validStatus.body.authenticated, true);
    assert.equal(validStatus.body.deviceCount, 1);
    assert.deepEqual(validStatus.body.devices.map((d) => d.id), ["live0001"]);
  });

  it("evicts sessions once sessionTtlMs elapses across isAuthenticated, statusFor, and /api/auth/rotate", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 1_700_000_000_000 });
    const runDir = await tempDirectory(t, "session-ttl");
    const revokedBatches = [];
    const authManager = createAuthManager({
      runDir, host: "192.168.8.108", enabled: true, sessionTtlMs: 60_000,
      onTokensRevoked: (tokens) => revokedBatches.push(tokens),
    });
    const handler = createControlPlaneHandler({ authManager, securityHeaders: () => ({}) });

    const first = await authManager.pair({ code: authManager.getPairingCredentials().code });
    assert.match(first.cookie, /Max-Age=60(?:;|$)/);
    const second = await authManager.pair({ token: authManager.getPairingCredentials().token });

    t.mock.timers.tick(59_999);
    assert.equal(authManager.isAuthenticated(cookieRequest(first)), true);
    assert.equal(authManager.isAuthenticated(cookieRequest(second)), true);
    assert.equal(authManager.statusFor(cookieRequest(first)).deviceCount, 2);

    t.mock.timers.tick(1);
    const firstToken = authManager.sessionTokenFromRequest(cookieRequest(first));
    const secondToken = authManager.sessionTokenFromRequest(cookieRequest(second));
    assert.equal(authManager.isAuthenticated(cookieRequest(first)), false);
    assert.deepEqual(revokedBatches.shift(), new Set([firstToken]));

    const rotateExpired = await callControl(handler, "/api/auth/rotate", {}, "192.168.8.10", cookieRequest(first).headers);
    assert.equal(rotateExpired.status, 401);

    const statusExpired = await callControl(handler, "/api/auth/status", undefined, "192.168.8.10", cookieRequest(second).headers);
    assert.equal(statusExpired.status, 200);
    assert.equal(statusExpired.body.authenticated, false);
    assert.equal(statusExpired.body.deviceCount, 0);
    assert.equal(statusExpired.body.pairingCode, undefined);
    assert.deepEqual(revokedBatches.shift(), new Set([secondToken]));

    // Loopback-exempt manager remains authenticated while still pruning expired sessions from status.
    const loopback = createAuthManager({ runDir, host: "127.0.0.1", enabled: true, sessionTtlMs: 60_000 });
    await loopback.load();
    assert.equal(loopback.required, false);
    assert.equal(loopback.isAuthenticated({ headers: {} }), true);
    const loopbackStatus = loopback.statusFor({ headers: {} });
    assert.equal(loopbackStatus.authenticated, true);
    assert.equal(loopbackStatus.deviceCount, 0);
    assert.deepEqual(loopbackStatus.devices, []);
  });
});

function git(cwd, ...args) {
  return execFileSync("git", args, {
    cwd, encoding: "utf8",
    env: {
      ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Forge Test", GIT_AUTHOR_EMAIL: "test@example.test",
      GIT_COMMITTER_NAME: "Forge Test", GIT_COMMITTER_EMAIL: "test@example.test",
    },
  }).trim();
}

async function workspaceFixture(t, { repo = false } = {}) {
  const dir = await tempDirectory(t, "workspaces");
  const launchWorkspace = join(dir, "launch");
  const runDir = join(dir, "run");
  const outside = join(dir, "launch-sibling");
  await Promise.all([launchWorkspace, runDir, outside].map((path) => mkdir(path)));
  const fleetStore = createFleetStore(runDir);
  const config = { runDir, launchWorkspace, fleetStore };
  const getAllowedRoots = createAllowedRoots(config);
  const gitService = createGitService({ ...config, getAllowedRoots });
  let head;
  if (repo) {
    git(launchWorkspace, "init", "-q", "-b", "main");
    await writeFile(join(launchWorkspace, "tracked.txt"), "initial\n");
    git(launchWorkspace, "add", "--", "tracked.txt");
    head = git(launchWorkspace, "commit-tree", git(launchWorkspace, "write-tree"), "-m", "fixture");
    git(launchWorkspace, "update-ref", "refs/heads/main", head);
  }
  return { ...config, getAllowedRoots, gitService, outside, head };
}

describe("Branch collision guardrail", () => {
  it("blocks all destructive operations from a nested path until the real PTY stops working or force is explicit", { timeout: 8000 }, async (t) => {
    const config = await workspaceFixture(t, { repo: true });
    const { launchWorkspace: path, outside, fleetStore } = config;
    const nested = join(path, "nested");
    await mkdir(nested);
    git(path, "branch", "other");
    await writeFile(join(path, "tracked.txt"), "local changes\n");
    await symlink(nested, join(path, "alias"));
    const events = new EventEmitter();
    const ptyManager = createPtyManager({
      ...config,
      onFleetEvent: ({ pane }) => {
        if (pane?.state === "working") events.emit("working");
        if (pane?.exited) events.emit("exited");
      },
    });
    t.after(() => ptyManager.disposeAll());
    const working = once(events, "working");
    const pane = await ptyManager.spawnPane({
      cwd: join(path, "alias"), argv: ["python3", "-c", "input()"], title: "Long-running agent",
    });
    await working;

    let active = [];
    const gitService = createGitService({
      ...config, ptyManager, getActiveSessionIds: async () => active,
    });
    const handler = createControlPlaneHandler({ gitService, securityHeaders: () => ({}) });
    const post = (operation, input) => callControl(handler, `/api/git/${operation}`, { path: nested, ...input });
    for (const [name, input] of [
      ["checkout", { branch: "other" }],
      ["branch/create", { branch: "new" }],
      ["pull", {}],
      ["stash", { action: "push" }],
      ["stash", { action: "pop" }],
      ["discard", { filePath: "tracked.txt", force: "true" }],
    ]) {
      const response = await post(name, input);
      assert.equal(response.status, 409, name);
      assert.match(response.body.error, /Long-running agent/);
      assert.deepEqual(response.body.conflict, { kind: "pty", paneId: pane.id, title: pane.title, cwd: nested, checkoutRoot: path });
    }
    assert.equal((await post("stash", { action: "list" })).status, 200);
    assert.equal(git(path, "branch", "--show-current"), "main");
    assert.equal(await readFile(join(path, "tracked.txt"), "utf8"), "local changes\n");
    assert.equal((await post("discard", { filePath: "tracked.txt", force: true })).status, 200);
    assert.equal(await readFile(join(path, "tracked.txt"), "utf8"), "initial\n");

    // A different worktree of the same repository is independent.
    const worktree = await gitService.createWorktree({ repoPath: path, baseRef: "main", branchName: "isolated" });
    assert.equal((await post("branch/create", { path: worktree.workspacePath, branch: "isolated-next" })).status, 200);
    const exit = once(events, "exited");
    ptyManager.writeInput(pane.id, "\n");
    await exit;
    assert.equal((await post("checkout", { branch: "other" })).status, 200);

    // Gateway-supplied live Forge state is authoritative over IDs in the HTTP body.
    await fleetStore.upsertThread("live-forge", { kind: "forge", workspace: path });
    await fleetStore.upsertThread("other-forge", { kind: "forge", workspace: outside });
    active = ["live-forge", "other-forge"];
    const locked = await post("checkout", { branch: "main", activeSessionIds: [] });
    assert.equal(locked.status, 409);
    assert.equal(locked.body.conflict.sessionId, "live-forge");
    active = ["other-forge"];
    assert.equal((await post("checkout", { branch: "main", activeSessionIds: ["live-forge"] })).status, 200);
  });
});

async function controlConnection(t, path) {
  const conn = createConnection(path);
  t.after(() => conn.destroy());
  const responses = new EventEmitter();
  const reader = createInterface({ input: conn });
  reader.on("line", (line) => {
    const response = JSON.parse(line);
    responses.emit(String(response.id), response);
  });
  await once(conn, "connect");
  let seq = 0;
  const call = async (method, params) => {
    const id = String(++seq);
    const response = once(responses, id);
    conn.write(`${JSON.stringify({ id, method, params })}\n`);
    const [message] = await response;
    assert.equal(message.ok, true, message.error);
    return message.result;
  };
  return { conn, call };
}

describe("Local orchestration via control.sock, ctl and MCP", () => {
  it("creates a PTY thread and waits on real pane events, removing subscriptions on timeout and disconnect", { timeout: 7000 }, async (t) => {
    const { runDir, launchWorkspace } = await workspaceFixture(t);
    const fleetEvents = [];
    const fleetStore = createFleetStore(runDir, { onChange: (event) => fleetEvents.push(event) });
    const ptyManager = createPtyManager({ launchWorkspace });
    t.after(() => ptyManager.disposeAll());
    const listeners = new Set();
    const unsubscribed = new EventEmitter();
    const control = createControlSocket({
      runDir, fleetStore,
      ptyManager: {
        ...ptyManager,
        subscribePane(id, listener) {
          listeners.add(listener);
          const unsubscribe = ptyManager.subscribePane(id, listener);
          return () => {
            unsubscribe();
            listeners.delete(listener);
            unsubscribed.emit("removed");
          };
        },
      },
    });
    await control.start();
    t.after(() => control.close());
    assert.equal((await lstat(control.socketPath)).mode & 0o777, 0o600);
    const client = await controlConnection(t, control.socketPath);
    const spawn = () => client.call("panes.spawn", {
      cwd: launchWorkspace, title: "独立终端",
      argv: ["python3", "-c", "print('result=' + input(), flush=True)"],
    });
    const { pane, threadId } = await spawn();
    assert.match(threadId, /^pty:[0-9a-f]{8}$/);
    assert.equal(pane.threadId, threadId);
    const thread = fleetStore.getThread(threadId);
    assert.deepEqual(thread, {
      sessionId: threadId, kind: "pty", preset: "custom", isolation: "shared",
      workspace: pane.cwd, title: pane.title, createdAt: pane.createdAt, updatedAt: thread.updatedAt,
    });
    assert.deepEqual(fleetEvents, [{ type: "thread_updated", thread }]);

    const waiting = client.call("panes.wait", { paneId: pane.id, states: ["done"], timeoutMs: 3000 });
    await client.call("ping"); // Same socket, so the wait is registered by this reply.
    assert.equal(listeners.size, 1);
    await client.call("panes.send", { paneId: pane.id, data: "完成🙂\n" });
    const result = await waiting;
    assert.equal(result.matched, true);
    assert.equal(result.pane.exited, true);
    assert.match(result.tail, /result=完成🙂/);
    assert.equal(listeners.size, 0);
    assert.equal((await client.call("panes.wait", { paneId: pane.id })).pane.exited, true);
    assert.equal(listeners.size, 0);

    const { pane: running } = await spawn();
    const timeout = await client.call("panes.wait", { paneId: running.id, states: ["blocked"], timeoutMs: 500 });
    assert.equal(timeout.timedOut, true);
    assert.equal(timeout.matched, false);
    assert.equal(listeners.size, 0);

    const gone = await controlConnection(t, control.socketPath);
    gone.conn.write(`${JSON.stringify({ id: "gone", method: "panes.wait", params: { paneId: running.id } })}\n`);
    await gone.call("ping");
    assert.equal(listeners.size, 1);
    const cleanup = once(unsubscribed, "removed");
    gone.conn.destroy();
    await cleanup;
    assert.equal(listeners.size, 0);

    const removing = client.call("panes.wait", { paneId: running.id });
    await client.call("ping");
    await client.call("panes.kill", { paneId: running.id });
    assert.deepEqual(await removing, { pane: null, matched: true, reason: "removed" });
    assert.equal(listeners.size, 0);
  });

  it("tightens a pre-existing 0755 runDir to 0700 and binds control.sock as 0600 without a group/world window", { timeout: 5000 }, async (t) => {
    const parent = await tempDirectory(t, "control-perms");
    const originalUmask = process.umask();
    t.after(() => process.umask(originalUmask));

    for (const mask of [0o022, 0o002]) {
      const runDir = join(parent, `run-${mask.toString(8)}`);
      await mkdir(runDir, { recursive: true });
      await chmod(runDir, 0o755);
      assert.equal((await stat(runDir)).mode & 0o777, 0o755);

      process.umask(mask);
      const control = createControlSocket({ runDir, ptyManager: {} });
      t.after(() => control.close());

      const observed = [];
      let polling = true;
      const poll = () => {
        if (!polling) return;
        try {
          const sockMode = lstatSync(control.socketPath).mode & 0o777;
          const dirMode = statSync(runDir).mode & 0o777;
          observed.push({ sockMode, dirMode });
        } catch {
          // Socket not yet created.
        }
        setImmediate(poll);
      };
      setImmediate(poll);

      try {
        await control.start();
      } finally {
        polling = false;
      }

      assert.equal(process.umask(), mask, "start() must restore the caller umask");
      assert.equal((await stat(runDir)).mode & 0o777, 0o700);
      assert.equal((await lstat(control.socketPath)).mode & 0o777, 0o600);
      for (const sample of observed) {
        assert.equal(sample.dirMode, 0o700, `runDir mode during start() under umask ${mask.toString(8)}`);
        assert.equal(sample.sockMode & 0o077, 0, `control.sock exposed group/world bits (${sample.sockMode.toString(8)}) under umask ${mask.toString(8)}`);
        assert.equal(sample.sockMode, 0o600, `control.sock mode during start() under umask ${mask.toString(8)}`);
      }

      const client = await controlConnection(t, control.socketPath);
      assert.equal((await client.call("ping")).ok, true);
      await control.close();
    }

    process.umask(0o022);
    const nestedRunDir = join(parent, "missing", "run");
    const nestedControl = createControlSocket({ runDir: nestedRunDir, ptyManager: {} });
    t.after(() => nestedControl.close());
    await nestedControl.start();
    assert.equal((await stat(nestedRunDir)).mode & 0o777, 0o700);
    assert.equal((await lstat(nestedControl.socketPath)).mode & 0o777, 0o600);
  });

  it("enforces the request byte cap and preserves UTF-8 when a character spans socket chunks", { timeout: 5000 }, async (t) => {
    const runDir = await tempDirectory(t, "control-bytes");
    const controls = [];
    const control = createControlSocket({
      runDir, ptyManager: { writeInput: (...args) => { controls.push(args); return true; } },
    });
    await control.start();
    t.after(() => control.close());
    const client = await controlConnection(t, control.socketPath);
    const raw = Buffer.from('{"id":"send","method":"panes.send","params":{"paneId":"p","data":"中"}}\n');
    const split = raw.indexOf(Buffer.from("中")) + 1;
    client.conn.write(raw.subarray(0, split));
    await new Promise((done) => setImmediate(done));
    client.conn.write(raw.subarray(split));
    await client.call("ping");
    assert.deepEqual(controls, [["p", "中"]]);
    for (const newline of ["", "\n"]) {
      const oversized = await controlConnection(t, control.socketPath);
      const closed = once(oversized.conn, "close");
      oversized.conn.write("中".repeat(349526) + newline); // 1 MiB + 2 bytes before the delimiter.
      await closed;
    }
    assert.equal((await client.call("ping")).ok, true);
  });

  it("strips the global socket flag from pane input and separates JSON-RPC errors from tool errors", { timeout: 5000 }, async (t) => {
    const runDir = await tempDirectory(t, "control-cli");
    const input = [];
    const control = createControlSocket({
      runDir, ptyManager: {
        listPanes: () => [{ id: "pane" }],
        writeInput: (id, data) => { input.push({ id, data }); return true; },
      },
    });
    await control.start();
    t.after(() => control.close());
    const run = (args) => promisify(execFile)(process.execPath, [
      fileURLToPath(new URL("./ctl.mjs", import.meta.url)), ...args,
    ]);
    await run(["pane", "send", "pane", "hello", "--socket", control.socketPath, "中文"]);
    await run(["--socket", control.socketPath, "pane", "send", "pane", "--", "--socket", "literal"]);
    assert.deepEqual(input, [{ id: "pane", data: "hello 中文\n" }, { id: "pane", data: "--socket literal\n" }]);

    const lines = [
      "{",
      "null",
      { jsonrpc: "1.0", id: 1, method: "ping" },
      { jsonrpc: "2.0", id: false, method: "ping" },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: "unknown", method: "unknown" },
      { jsonrpc: "2.0", id: "params", method: "tools/call", params: { name: "constructor" } },
      { jsonrpc: "2.0", id: "business", method: "tools/call", params: { name: "forge_pane_read", arguments: { paneId: "missing" } } },
      { jsonrpc: "2.0", id: "success", method: "tools/call", params: { name: "forge_pane_list" } },
    ];
    const mcp = run(["mcp", "--socket", control.socketPath]);
    mcp.child.stdin.end(lines.map((line) => typeof line === "string" ? line : JSON.stringify(line)).join("\n") + "\n");
    const replies = (await mcp).stdout.trim().split("\n").map(JSON.parse);
    assert.deepEqual(replies.slice(0, 6).map(({ jsonrpc, id, error, result }) => [jsonrpc, id, error.code, result]), [
      ["2.0", null, -32700, undefined], ["2.0", null, -32600, undefined],
      ["2.0", null, -32600, undefined], ["2.0", null, -32600, undefined],
      ["2.0", "unknown", -32601, undefined], ["2.0", "params", -32602, undefined],
    ]);
    assert.equal(replies.length, 8);
    const toolReplies = new Map(replies.slice(6).map((reply) => [reply.id, reply]));
    assert.equal(toolReplies.get("business")?.result.isError, true);
    assert.equal(toolReplies.get("business")?.error, undefined);
    assert.deepEqual(JSON.parse(toolReplies.get("success")?.result.content[0].text), { panes: [{ id: "pane" }] });
  });

  it("dispatches MCP ping and tool calls concurrently while forge_pane_wait is active", { timeout: 5000 }, async (t) => {
    const runDir = await tempDirectory(t, "mcp-concurrent");
    let pane = { id: "slow-pane", state: "working", exited: false };
    const listeners = new Set();
    const subscribed = new EventEmitter();
    const control = createControlSocket({
      runDir,
      ptyManager: {
        getPane: (id) => (id === pane.id ? pane : undefined),
        listPanes: () => [pane],
        readTail: () => "done output",
        subscribePane(id, listener) {
          if (id === pane.id) {
            listeners.add(listener);
            subscribed.emit("added");
          }
          return () => listeners.delete(listener);
        },
      },
    });
    await control.start();
    t.after(() => control.close());

    const child = spawn(process.execPath, [
      fileURLToPath(new URL("./ctl.mjs", import.meta.url)),
      "mcp", "--socket", control.socketPath,
    ], { stdio: ["pipe", "pipe", "pipe"] });
    t.after(() => { if (child.exitCode === null) child.kill(); });

    const rl = createInterface({ input: child.stdout });
    const pending = new Map();
    const order = [];
    rl.on("line", (line) => {
      const msg = JSON.parse(line);
      order.push(msg.id);
      const resolveReply = pending.get(msg.id);
      if (resolveReply) {
        pending.delete(msg.id);
        resolveReply(msg);
      }
    });
    const send = (id, method, params) => new Promise((resolveReply) => {
      pending.set(id, resolveReply);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });

    let waitSettled = false;
    const waitSubscribed = once(subscribed, "added");
    const waitPromise = send("wait", "tools/call", {
      name: "forge_pane_wait",
      arguments: { paneId: pane.id, states: ["done"], timeoutMs: 2500 },
    }).then((reply) => {
      waitSettled = true;
      return reply;
    });
    await waitSubscribed;

    const [pingReply, listReply] = await Promise.all([
      send("ping", "ping", {}),
      send("list", "tools/call", { name: "forge_pane_list" }),
    ]);
    assert.equal(waitSettled, false);
    assert.deepEqual(pingReply, { jsonrpc: "2.0", id: "ping", result: {} });
    assert.deepEqual(JSON.parse(listReply.result.content[0].text), { panes: [pane] });

    pane = { ...pane, state: "done" };
    for (const listener of [...listeners]) listener(pane);
    const waitReply = await waitPromise;
    assert.equal(waitReply.result.isError, undefined);
    assert.equal(JSON.parse(waitReply.result.content[0].text).matched, true);
    assert.equal(order[2], "wait");

    child.stdin.end();
    const [code] = await once(child, "exit");
    assert.equal(code, 0);
  });

  it("reuses one persistent control socket across sequential and concurrent MCP calls and reconnects after drops", { timeout: 5000 }, async (t) => {
    const runDir = await tempDirectory(t, "mcp-reuse");
    const socketPath = join(runDir, "control.sock");
    let connectionCount = 0;
    const activeSockets = new Set();
    const heldEvents = new EventEmitter();
    let holdNextRead = false;

    const server = createNetServer((conn) => {
      connectionCount += 1;
      activeSockets.add(conn);
      conn.once("close", () => activeSockets.delete(conn));
      let buf = "";
      conn.setEncoding("utf8");
      conn.on("data", (chunk) => {
        buf += chunk;
        let idx;
        while ((idx = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, idx);
          buf = buf.slice(idx + 1);
          if (!line.trim()) continue;
          const req = JSON.parse(line);
          if (req.method === "panes.read" && holdNextRead) {
            holdNextRead = false;
            heldEvents.emit("held", conn);
            continue;
          }
          if (req.method === "panes.list") {
            conn.write(`${JSON.stringify({ id: req.id, ok: true, result: { panes: [{ id: "p1" }] } })}\n`);
          } else {
            conn.write(`${JSON.stringify({ id: req.id, ok: true, result: { text: "ok" } })}\n`);
          }
        }
      });
    });
    await new Promise((done, reject) => {
      server.once("error", reject);
      server.listen(socketPath, done);
    });
    t.after(() => new Promise((done) => {
      server.close(done);
      for (const s of activeSockets) s.destroy();
    }));

    const child = spawn(process.execPath, [
      fileURLToPath(new URL("./ctl.mjs", import.meta.url)),
      "mcp", "--socket", socketPath,
    ], { stdio: ["pipe", "pipe", "pipe"] });
    t.after(() => { if (child.exitCode === null) child.kill(); });

    const rl = createInterface({ input: child.stdout });
    const pending = new Map();
    rl.on("line", (line) => {
      const msg = JSON.parse(line);
      const resolveReply = pending.get(msg.id);
      if (resolveReply) {
        pending.delete(msg.id);
        resolveReply(msg);
      }
    });
    const send = (id, method, params) => new Promise((resolveReply) => {
      pending.set(id, resolveReply);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });

    // Sequential calls reuse a single socket connection.
    await send("seq-1", "tools/call", { name: "forge_pane_list" });
    await send("seq-2", "tools/call", { name: "forge_pane_list" });
    assert.equal(connectionCount, 1);

    // Concurrent burst reuses the same single socket connection.
    const burst = await Promise.all([
      send("c-1", "tools/call", { name: "forge_pane_list" }),
      send("c-2", "tools/call", { name: "forge_pane_read", arguments: { paneId: "p1" } }),
      send("c-3", "tools/call", { name: "forge_pane_list" }),
    ]);
    assert.equal(burst.every((reply) => !reply.result.isError), true);
    assert.equal(connectionCount, 1);

    // Drop the socket while a call is in-flight: rejects only the dropped call, then reconnects cleanly.
    holdNextRead = true;
    const held = once(heldEvents, "held");
    const droppedCall = send("drop-1", "tools/call", { name: "forge_pane_read", arguments: { paneId: "p1" } });
    const [heldConn] = await held;
    heldConn.destroy();
    const droppedReply = await droppedCall;
    assert.equal(droppedReply.result.isError, true);
    assert.match(droppedReply.result.content[0].text, /Control socket closed unexpectedly|Cannot connect/);

    const recovered = await send("rec-1", "tools/call", { name: "forge_pane_list" });
    assert.equal(recovered.result.isError, undefined);
    assert.deepEqual(JSON.parse(recovered.result.content[0].text), { panes: [{ id: "p1" }] });
    assert.equal(connectionCount, 2);

    // Drop the idle socket and verify the next call transparently reconnects.
    for (const s of [...activeSockets]) s.destroy();
    await new Promise((r) => setTimeout(r, 30));
    const afterIdleDrop = await send("rec-2", "tools/call", { name: "forge_pane_list" });
    assert.equal(afterIdleDrop.result.isError, undefined);
    assert.equal(connectionCount, 3);

    child.stdin.end();
    const [code] = await once(child, "exit");
    assert.equal(code, 0);
  });

  it("isolates per-call RPC timeouts without closing the shared control socket", { timeout: 5000 }, async (t) => {
    const runDir = await tempDirectory(t, "mcp-timeout");
    const socketPath = join(runDir, "control.sock");
    let connectionCount = 0;
    const activeSockets = new Set();

    const server = createNetServer((conn) => {
      connectionCount += 1;
      activeSockets.add(conn);
      conn.once("close", () => activeSockets.delete(conn));
      let buf = "";
      conn.setEncoding("utf8");
      conn.on("data", (chunk) => {
        buf += chunk;
        let idx;
        while ((idx = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, idx);
          buf = buf.slice(idx + 1);
          if (!line.trim()) continue;
          const req = JSON.parse(line);
          const delay = req.method === "panes.read" ? 140 : req.method === "panes.list" ? 90 : 0;
          setTimeout(() => {
            if (!conn.destroyed) {
              conn.write(`${JSON.stringify({ id: req.id, ok: true, result: { method: req.method } })}\n`);
            }
          }, delay);
        }
      });
    });
    await new Promise((done, reject) => {
      server.once("error", reject);
      server.listen(socketPath, done);
    });
    t.after(() => new Promise((done) => {
      server.close(done);
      for (const s of activeSockets) s.destroy();
    }));

    const client = createControlClient(socketPath, {
      resolveTimeoutMs: (method) => (method === "panes.read" ? 40 : 2000),
    });
    t.after(() => client.close());

    const timedOut = client.call("panes.read", { paneId: "p1" });
    const sibling = client.call("panes.list", {});
    await assert.rejects(timedOut, /Control RPC panes\.read timed out after 40ms/);
    assert.deepEqual(await sibling, { method: "panes.list" });
    assert.equal(connectionCount, 1);

    // Wait past the late reply for the timed-out call and verify the shared socket stays usable.
    await new Promise((r) => setTimeout(r, 80));
    assert.deepEqual(await client.call("ping", {}), { method: "ping" });
    assert.equal(connectionCount, 1);
  });
});

describe("Git/file and PTY workspace boundary", () => {
  it("uses live persisted registration, managed roots, and legacy fleet metadata", async (t) => {
    const { runDir, launchWorkspace, fleetStore, gitService, outside } = await workspaceFixture(t);
    const pty = createPtyManager({ runDir, launchWorkspace, fleetStore });
    t.after(() => pty.disposeAll());
    const unregistered = join(outside, "child");
    await mkdir(unregistered);
    const alias = join(launchWorkspace, "alias");
    await symlink(outside, alias);
    for (const cwd of [outside, alias]) {
      await assert.rejects(gitService.repoInfo(cwd), { statusCode: 403 });
      await assert.rejects(pty.spawnPane({ cwd }), { statusCode: 403 });
    }
    const handler = createControlPlaneHandler({ fleetStore, securityHeaders: () => ({}) });
    const allow = (path) => callControl(handler, "/api/fleet/workspaces/allow", { path });
    await writeFile(join(outside, "file"), "fixture");
    for (const path of [null, "relative-path", join(outside, "missing"), join(outside, "file")]) {
      assert.equal((await allow(path)).status, 400);
    }
    assert.deepEqual((await allow(alias)).body, { ok: true, path: outside });
    assert.equal((await allow(outside)).status, 200);
    assert.equal((await gitService.repoInfo(unregistered)).path, unregistered);
    const pane = await pty.spawnPane({ cwd: alias, argv: ["/bin/true"] });
    assert.equal(pane.cwd, outside);
    const scratch = await gitService.createScratch({ slug: "fixture" });
    assert.equal((await gitService.repoInfo(scratch.path)).path, scratch.path);
    const managedWorktrees = join(runDir, "worktrees");
    await mkdir(managedWorktrees);
    assert.equal((await gitService.repoInfo(managedWorktrees)).path, managedWorktrees);
    const reloaded = createFleetStore(runDir);
    await reloaded.load();
    assert.deepEqual(reloaded.getAllowedWorkspaces(), [outside]);

    for (const key of ["workspace", "repoRoot", "worktreePath"]) {
      const legacy = join(runDir, key);
      await mkdir(legacy);
      await fleetStore.upsertThread(key, { [key]: legacy });
      assert.equal((await gitService.repoInfo(legacy)).path, legacy);
      await fleetStore.deleteThread(key);
      await assert.rejects(gitService.repoInfo(legacy), { statusCode: 403 });
    }
  });

  it("does not trust a symlink replacing a managed or registered root", async (t) => {
    const { runDir, launchWorkspace, fleetStore, gitService, outside } = await workspaceFixture(t);
    const pty = createPtyManager({ runDir, launchWorkspace, fleetStore });
    t.after(() => pty.disposeAll());
    const registered = join(runDir, "registered");
    await mkdir(registered);
    await fleetStore.addAllowedWorkspace(registered);
    const pane = await pty.spawnPane({ cwd: registered, argv: ["/bin/true"] });
    await rename(registered, join(runDir, "relocated"));
    await symlink(outside, registered);
    await symlink(outside, join(runDir, "scratch"));
    await symlink(outside, join(runDir, "worktrees"));
    await assert.rejects(gitService.repoInfo(registered), { statusCode: 403 });
    await assert.rejects(pty.restartPane(pane.id), { statusCode: 403 });
    await assert.rejects(gitService.createScratch(), { statusCode: 403 });
    await assert.rejects(gitService.removeWorktree({ worktreePath: join(runDir, "worktrees") }), { statusCode: 403 });
    await assert.rejects(gitService.removeWorktree({ worktreePath: join(runDir, "worktrees", "bucket", "leaf") }), { statusCode: 403 });
    assert.deepEqual(await readdir(outside), []);
  });

  it("enforces depth-2 leaf worktree paths and rejects bucket, nested, and symlinked targets in removeWorktree", async (t) => {
    const { runDir, launchWorkspace, gitService, outside } = await workspaceFixture(t, { repo: true });
    const handler = createControlPlaneHandler({ gitService, securityHeaders: () => ({}) });

    const wtA = await callControl(handler, "/api/git/worktrees/create", { repoPath: launchWorkspace, slug: "canary-a" });
    const wtB = await callControl(handler, "/api/git/worktrees/create", { repoPath: launchWorkspace, slug: "canary-b" });
    assert.equal(wtA.status, 200);
    assert.equal(wtB.status, 200);

    const repoBucket = dirname(wtA.body.worktreePath);
    const subdir = join(wtA.body.worktreePath, "subdir");
    await mkdir(subdir);
    await writeFile(join(subdir, "keep.txt"), "safe");

    // Depth-1 repository bucket (with and without trailing slash) must be rejected with HTTP 403.
    const bucketRes = await callControl(handler, "/api/git/worktrees/remove", { worktreePath: repoBucket });
    assert.equal(bucketRes.status, 403);
    await assert.rejects(gitService.removeWorktree({ worktreePath: `${repoBucket}/` }), { statusCode: 403 });

    // Depth-3 nested subdirectory must be rejected with HTTP 403.
    await assert.rejects(gitService.removeWorktree({ worktreePath: subdir }), { statusCode: 403 });

    // Both sibling worktrees and nested subdirectory remain intact.
    assert.equal((await stat(wtA.body.worktreePath)).isDirectory(), true);
    assert.equal((await stat(wtB.body.worktreePath)).isDirectory(), true);
    assert.equal(await readFile(join(subdir, "keep.txt"), "utf8"), "safe");

    // Symlinked <repoHash> bucket and symlinked leaf must be rejected without touching outside targets.
    const externalLeaf = join(outside, "external-leaf");
    await mkdir(externalLeaf);
    await writeFile(join(externalLeaf, "protected.txt"), "keep");
    await symlink(outside, join(runDir, "worktrees", "symlink-bucket"));
    await assert.rejects(
      gitService.removeWorktree({ worktreePath: join(runDir, "worktrees", "symlink-bucket", "external-leaf") }),
      { statusCode: 403 },
    );
    await symlink(externalLeaf, join(repoBucket, "symlink-leaf"));
    await assert.rejects(
      gitService.removeWorktree({ worktreePath: join(repoBucket, "symlink-leaf") }),
      { statusCode: 403 },
    );
    assert.equal(await readFile(join(externalLeaf, "protected.txt"), "utf8"), "keep");

    // Valid depth-2 leaf worktrees (including trailing slash) can still be removed, and removal is idempotent on ENOENT.
    const removedA = await gitService.removeWorktree({ worktreePath: `${wtA.body.worktreePath}/`, repoRoot: launchWorkspace });
    assert.deepEqual(removedA, { removed: true, path: wtA.body.worktreePath });
    await assert.rejects(lstat(wtA.body.worktreePath), { code: "ENOENT" });
    assert.equal((await stat(wtB.body.worktreePath)).isDirectory(), true);

    const missingLeaf = join(repoBucket, "already-deleted-worktree");
    assert.deepEqual(await gitService.removeWorktree({ worktreePath: missingLeaf }), { removed: true, path: missingLeaf });
  });

  it("keeps absolute and relative reads/writes inside the selected root and rejects symlink escapes", async (t) => {
    const { launchWorkspace: rootPath, gitService, outside } = await workspaceFixture(t, { repo: true });
    const file = join(rootPath, "edited.txt");
    const external = join(outside, "protected.txt");
    await writeFile(external, "unchanged");
    await gitService.writeFileContent({ rootPath, filePath: file, content: "first" });
    assert.equal((await gitService.readFilePreview({ rootPath, filePath: "edited.txt" })).content, "first");
    await gitService.writeFileContent({ rootPath, filePath: "edited.txt", content: "second" });
    assert.equal((await gitService.readFilePreview({ rootPath, filePath: file })).content, "second");
    await symlink(file, join(rootPath, "internal-link"));
    assert.equal((await gitService.readFilePreview({ rootPath, filePath: "internal-link" })).content, "second");
    await symlink(outside, join(rootPath, "external-dir"));
    await symlink(external, join(rootPath, "external-link"));
    await symlink(join(outside, "missing"), join(rootPath, "dangling-link"));
    await symlink(join(rootPath, ".git"), join(rootPath, "git-alias"));
    for (const filePath of [external, "../launch-sibling/protected.txt", "external-dir/protected.txt", "external-link"]) {
      await assert.rejects(gitService.readFilePreview({ rootPath, filePath }), { statusCode: 403 });
      await assert.rejects(gitService.writeFileContent({ rootPath, filePath, content: "no" }), { statusCode: 403 });
    }
    for (const filePath of ["dangling-link", ".git/config", "git-alias/config"]) {
      await assert.rejects(gitService.writeFileContent({ rootPath, filePath, content: "no" }), { statusCode: 403 });
    }
    for (const filePath of [".git/config", "git-alias/config"]) {
      await assert.rejects(gitService.readFilePreview({ rootPath, filePath }), { statusCode: 403 });
    }
    for (const dirPath of ["external-dir", ".git", "git-alias"]) {
      await assert.rejects(gitService.listFiles({ rootPath, dirPath }), { statusCode: 403 });
    }
    assert.equal((await gitService.readFilePreview({ rootPath, filePath: "tracked.txt" })).content, "initial\n");
    await writeFile(join(rootPath, ".gitignore"), "node_modules/\n");
    assert.equal((await gitService.readFilePreview({ rootPath, filePath: ".gitignore" })).content, "node_modules/\n");
    const rootListing = await gitService.listFiles({ rootPath });
    assert.equal(rootListing.entries.some((entry) => entry.name === ".git"), false);
    assert.equal(rootListing.entries.some((entry) => entry.name === "tracked.txt"), true);
    assert.equal(rootListing.entries.some((entry) => entry.name === ".gitignore"), true);
    await assert.rejects(gitService.discardFile({ path: rootPath, filePath: "external-dir/protected.txt" }), { statusCode: 403 });
    await gitService.discardFile({ path: rootPath, filePath: "external-link" });
    await assert.rejects(lstat(join(rootPath, "external-link")), { code: "ENOENT" });
    assert.equal(await readFile(external, "utf8"), "unchanged");
  });

  it("rejects .git metadata directories, nested .git subdirectories, and symlinks to .git as file API rootPath", async (t) => {
    const { launchWorkspace: rootPath, gitService } = await workspaceFixture(t, { repo: true });
    const dotGitDir = join(rootPath, ".git");
    const hooksDir = join(dotGitDir, "hooks");
    await mkdir(hooksDir, { recursive: true });
    const gitAlias = join(rootPath, "git-root-alias");
    await symlink(dotGitDir, gitAlias);
    const hooksAlias = join(rootPath, "git-hooks-alias");
    await symlink(hooksDir, hooksAlias);
    await writeFile(join(rootPath, ".gitignore"), "dist/\n");
    await writeFile(join(rootPath, ".gitattributes"), "* text=auto\n");
    await writeFile(join(rootPath, ".gitmodules"), "");

    // Direct helper verification: rejects .git segments even when root itself is inside .git.
    assert.equal(hasGitMetadataSegment(dotGitDir), true);
    assert.equal(hasGitMetadataSegment(hooksDir), true);
    assert.equal(hasGitMetadataSegment(join(rootPath, ".gitignore")), false);
    assert.equal(hasGitMetadataSegment(join(rootPath, ".gitattributes")), false);
    assert.equal(hasGitMetadataSegment(join(rootPath, ".gitmodules")), false);
    assert.throws(
      () => assertOutsideGitMetadata(join(dotGitDir, "HEAD"), dotGitDir),
      { statusCode: 403, message: /Accessing \.git is forbidden/ },
    );
    assert.throws(
      () => assertOutsideGitMetadata(join(hooksDir, "pre-commit"), hooksDir),
      { statusCode: 403, message: /Accessing \.git is forbidden/ },
    );
    assert.doesNotThrow(() => assertOutsideGitMetadata(join(rootPath, ".gitignore"), rootPath));

    // Service-level verification across all four file methods.
    for (const badRoot of [dotGitDir, hooksDir, gitAlias, hooksAlias]) {
      await assert.rejects(
        gitService.listFiles({ rootPath: badRoot }),
        { statusCode: 403, message: /Accessing \.git is forbidden/ },
      );
      await assert.rejects(
        gitService.searchFiles({ rootPath: badRoot, query: "HEAD" }),
        { statusCode: 403, message: /Accessing \.git is forbidden/ },
      );
      await assert.rejects(
        gitService.readFilePreview({ rootPath: badRoot, filePath: "HEAD" }),
        { statusCode: 403, message: /Accessing \.git is forbidden/ },
      );
      await assert.rejects(
        gitService.writeFileContent({
          rootPath: badRoot,
          filePath: "forge-security-probe.txt",
          content: "security-test-marker",
        }),
        { statusCode: 403, message: /Accessing \.git is forbidden/ },
      );
    }

    // Control-plane HTTP verification across all five /api/git/files/* routes.
    const handler = createControlPlaneHandler({ gitService, securityHeaders: () => ({}) });
    for (const badRoot of [dotGitDir, hooksDir, gitAlias]) {
      const listRes = await callControl(handler, "/api/git/files/list", { rootPath: badRoot });
      assert.equal(listRes.status, 403);
      assert.match(listRes.body.error, /Accessing \.git is forbidden/);

      const searchRes = await callControl(handler, "/api/git/files/search", { rootPath: badRoot, query: "HEAD" });
      assert.equal(searchRes.status, 403);
      assert.match(searchRes.body.error, /Accessing \.git is forbidden/);

      const indexRes = await callControl(handler, "/api/git/files/index", { rootPath: badRoot });
      assert.equal(indexRes.status, 403);
      assert.match(indexRes.body.error, /Accessing \.git is forbidden/);

      const readRes = await callControl(handler, "/api/git/files/read", { rootPath: badRoot, filePath: "HEAD" });
      assert.equal(readRes.status, 403);
      assert.match(readRes.body.error, /Accessing \.git is forbidden/);

      const writeRes = await callControl(handler, "/api/git/files/write", {
        rootPath: badRoot,
        filePath: "forge-security-probe.txt",
        content: "security-test-marker",
      });
      assert.equal(writeRes.status, 403);
      assert.match(writeRes.body.error, /Accessing \.git is forbidden/);
    }

    // Probe file must never have been created inside .git or .git/hooks.
    await assert.rejects(lstat(join(dotGitDir, "forge-security-probe.txt")), { code: "ENOENT" });
    await assert.rejects(lstat(join(hooksDir, "forge-security-probe.txt")), { code: "ENOENT" });

    // Legitimate dotfiles starting with .git remain accessible.
    assert.equal((await gitService.readFilePreview({ rootPath, filePath: ".gitignore" })).content, "dist/\n");
    assert.equal((await gitService.readFilePreview({ rootPath, filePath: ".gitattributes" })).content, "* text=auto\n");
    assert.equal((await gitService.readFilePreview({ rootPath, filePath: ".gitmodules" })).content, "");
    const searchDotfiles = await gitService.searchFiles({ rootPath, query: ".git" });
    assert.equal(searchDotfiles.files.includes(".gitignore"), true);
    assert.equal(searchDotfiles.files.some((f) => f === ".git" || f.startsWith(".git/")), false);
  });

  it("does not let Git discover an unauthorized parent checkout", async (t) => {
    const { runDir, launchWorkspace, fleetStore, outside } = await workspaceFixture(t);
    const child = join(outside, "allowed-child");
    await mkdir(child);
    await writeFile(join(child, "inside.txt"), "workspace");
    git(outside, "init", "-q", "-b", "main");
    await fleetStore.addAllowedWorkspace(child);
    const service = createGitService({ runDir, launchWorkspace, fleetStore });
    await assert.rejects(service.status(child), { statusCode: 403 });
    assert.deepEqual((await service.searchFiles({ rootPath: child, query: "inside" })).files, ["inside.txt"]);
  });

  it("returns an in-worktree workspace when the base ref replaces the selected subdirectory with a symlink", async (t) => {
    const { launchWorkspace, gitService, outside, head } = await workspaceFixture(t, { repo: true });
    const selected = join(launchWorkspace, "selected");
    await symlink(outside, selected);
    git(launchWorkspace, "add", "--", "selected");
    const baseRef = git(launchWorkspace, "commit-tree", git(launchWorkspace, "write-tree"), "-p", head, "-m", "base fixture");
    git(launchWorkspace, "rm", "-q", "--cached", "--", "selected");
    await rm(selected);
    await mkdir(selected);
    const worktree = await gitService.createWorktree({ repoPath: selected, baseRef });
    assert.equal(worktree.workspacePath, worktree.worktreePath);
    assert.deepEqual(await readdir(outside), []);
  });
});

describe("Git and PTY argument handling", () => {
  it("rejects option-shaped and malformed Git ref/remote inputs before command execution", async (t) => {
    const { launchWorkspace: path, gitService: service } = await workspaceFixture(t, { repo: true });
    const invalid = "--output=/tmp/pwn";
    for (const action of [
      () => service.createWorktree({ repoPath: path, baseRef: invalid }),
      () => service.createWorktree({ repoPath: path, branchName: invalid }),
      () => service.diff({ path, mode: "branch", baseRef: invalid }),
      () => service.checkout({ path, branch: invalid }),
      () => service.createBranch({ path, branch: "valid", baseRef: invalid }),
      () => service.createBranch({ path, branch: invalid }),
      () => service.commitDiff({ path, hash: invalid }),
      () => service.push({ path, remote: invalid }),
      () => service.push({ path, branch: invalid }),
      () => service.pull({ path, remote: invalid }),
      () => service.pull({ path, branch: invalid }),
      () => service.createPr({ path, title: "Test", base: invalid }),
      () => service.createPr({ path, title: "Test", head: invalid }),
    ]) {
      await assert.rejects(action, /Invalid/);
    }
    for (const branch of ["", "a..b", "a@{1}", "a b", "a\tb", "a\0b", "a\\b", "a~1", "a^1", "a:b", "a?b", "a*b", "a[b", "a".repeat(256)]) {
      await assert.rejects(service.checkout({ path, branch }), /Invalid branch/);
    }
    await assert.rejects(service.push({ path, remote: "https://example.test/repo" }), /Invalid Git remote/);
    await assert.rejects(service.pull({ path, remote: "not-configured" }), /not configured/);
  });

  it("validates PR URLs with a strict http/https allowlist", () => {
    assert.equal(
      parseSafeHttpUrl("  https://github.com/org/repo/pull/42  "),
      "https://github.com/org/repo/pull/42",
    );
    assert.equal(
      parseSafeHttpUrl("http://localhost:8080/org/repo/pull/7"),
      "http://localhost:8080/org/repo/pull/7",
    );
    for (const bad of [
      undefined,
      null,
      "",
      "   ",
      "not-a-url",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
      "custom://repo/pull/1",
    ]) {
      assert.equal(parseSafeHttpUrl(bad), undefined, `Expected ${JSON.stringify(bad)} to be rejected`);
    }
  });

  it("preserves valid branch, worktree, diff, and configured push/pull behavior", async (t) => {
    const { launchWorkspace: path, gitService: service, outside, head } = await workspaceFixture(t, { repo: true });
    const worktree = await service.createWorktree({ repoPath: path, branchName: "test/worktree", baseRef: "main" });
    assert.equal(worktree.baseRevision, head);
    assert.equal((await service.createBranch({ path, branch: "test/branch", baseRef: "main" })).branch, "test/branch");
    assert.equal((await service.checkout({ path, branch: "main" })).branch, "main");
    await writeFile(join(path, "tracked.txt"), "updated\n");
    assert.equal((await service.diff({ path, mode: "branch", baseRef: "main" })).files[0].path, "tracked.txt");
    assert.match((await service.commitDiff({ path, hash: head })).patch, /\+initial/);
    git(outside, "init", "-q", "--bare");
    git(path, "remote", "add", "origin", outside);
    assert.equal((await service.push({ path, remote: "origin", branch: "main" })).branch, "main");
    assert.equal((await service.pull({ path, remote: "origin", branch: "main" })).status.branch, "main");
    assert.equal((await service.pull({ path })).status.branch, "main");
    assert.equal((await service.removeWorktree({ worktreePath: worktree.worktreePath, repoRoot: path })).removed, true);
    await assert.rejects(lstat(worktree.worktreePath), { code: "ENOENT" });
  });

  it("spawns direct argv and passes shell-looking argument text literally", { timeout: 5000 }, async (t) => {
    const { launchWorkspace } = await workspaceFixture(t);
    let resolveExit;
    const exited = new Promise((resolve) => { resolveExit = resolve; });
    const pty = createPtyManager({
      launchWorkspace,
      onFleetEvent: ({ pane }) => { if (pane?.exited) resolveExit(pane); },
    });
    t.after(() => pty.disposeAll());
    for (const argv of [[], [""], [42], ["foo\0bar"], "not-an-array", ["/bin/true", ""]]) {
      await assert.rejects(pty.spawnPane({ argv }), /argv must be/);
    }
    assert.deepEqual(pty.listPanes(), []);
    const literal = "hello $HOME ; two words";
    const pane = await pty.spawnPane({
      argv: [process.execPath, "-e", "console.log(process.argv[1])", literal],
      command: "printf WRONG",
    });
    assert.equal((await exited).exitCode, 0);
    assert.equal(pty.readTail(pane.id).trim(), literal);
  });

  it("passes Herdr terminal and program arguments as argv rather than shell syntax", async (t) => {
    const bin = await tempDirectory(t, "hc");
    const fakeHc = join(bin, "hc");
    await writeFile(fakeHc, `#!${process.execPath}\nconsole.log(JSON.stringify(process.argv.slice(2)));\n`);
    await chmod(fakeHc, 0o700);
    const originalPath = process.env.PATH;
    process.env.PATH = `${bin}:${originalPath ?? ""}`;
    t.after(() => { if (originalPath === undefined) delete process.env.PATH; else process.env.PATH = originalPath; });
    const bridge = await createHerdrBridge({ ptyManager: { spawnPane: (options) => options } });
    const attach = await bridge.attachTerminal({ target: "machine/t7" });
    assert.deepEqual(attach.argv, [fakeHc, "attach", "machine/t7"]);
    assert.equal(attach.command, undefined);
    await assert.rejects(bridge.attachTerminal({ target: "--observe" }), /Invalid Herdr/);
    await assert.rejects(bridge.runTerminal({ argv: null }), /argv must be/);
    assert.deepEqual(await bridge.runTerminal({ machine: "remote", argv: ["echo", "$HOME ; two words"] }),
      ["run", "--bg", "--json", "--on", "remote", "--", "echo", "$HOME ; two words"]);
  });
});

describe("Git large output and literal paths", () => {
  it("uses literal Chinese, quoted, and renamed paths in status, patch, and search", async (t) => {
    const { launchWorkspace: path, gitService: service } = await workspaceFixture(t, { repo: true });
    const quoted = '目录 "报告"\t终稿.txt';
    const renamed = "重命名 -> 新版本.txt";
    await writeFile(join(path, quoted), "original\n");
    git(path, "add", "--", quoted);
    const head = git(path, "rev-parse", "HEAD");
    const updated = git(path, "commit-tree", git(path, "write-tree"), "-p", head, "-m", "quoted file");
    git(path, "update-ref", "refs/heads/main", updated);
    await writeFile(join(path, quoted), "+++ a line\n");
    git(path, "mv", "--", "tracked.txt", renamed);
    const status = await service.status(path);
    assert.deepEqual(status.staged, [{ path: renamed, status: "R" }]);
    assert.deepEqual(status.unstaged, [{ path: quoted, status: "M" }]);
    const diff = await service.diff({ path });
    assert.deepEqual(diff.files.map((file) => file.path).sort(), [quoted, renamed].sort());
    assert.equal(diff.files.find((file) => file.path === quoted).added, 1);
    assert.deepEqual((await service.searchFiles({ rootPath: path, query: "报告" })).files, [quoted]);
  });

  it("retains real paths and numstat when a staged patch exceeds 2 MiB", async (t) => {
    const { launchWorkspace: path, gitService: service } = await workspaceFixture(t, { repo: true });
    const filePath = "大补丁\t中文.txt";
    const rename = "改名.txt";
    const lines = 12000;
    await writeFile(join(path, filePath), `${"x".repeat(200)}\n`.repeat(lines));
    git(path, "add", "--", filePath);
    git(path, "mv", "--", "tracked.txt", rename);
    const result = await service.diff({ path, mode: "staged" });
    assert.equal(result.truncated, true);
    assert.deepEqual(new Map(result.files.map(({ path, kind, added, removed, truncated }) => [path, { kind, added, removed, truncated }])), new Map([
      [filePath, { kind: "created", added: lines, removed: 0, truncated: true }],
      [rename, { kind: "modified", added: 0, removed: 0, truncated: true }],
    ]));
    assert.equal(result.totalAdded, lines);
    assert.equal(result.totalRemoved, 0);
    assert.ok(result.files.every((file) => file.patch.includes("2 MiB")));
  });

  it("limits a sparse 512 MiB file preview to 256 KiB and keeps UTF-8 intact", async (t) => {
    const { launchWorkspace: rootPath, gitService: service } = await workspaceFixture(t);
    const filePath = "预览.txt";
    const max = 256 * 1024;
    const file = await open(join(rootPath, filePath), "w");
    const prefix = "a".repeat(max - 1);
    try {
      await file.writeFile(prefix + "🙂");
      await file.truncate(512 * 1024 * 1024);
    } finally {
      await file.close();
    }
    const preview = await service.readFilePreview({ rootPath, filePath });
    assert.equal(preview.sizeBytes, 512 * 1024 * 1024);
    assert.equal(preview.truncated, true);
    assert.equal(preview.binary, false);
    assert.equal(preview.content, prefix);
    await writeFile(join(rootPath, filePath), prefix + "b");
    assert.equal((await service.readFilePreview({ rootPath, filePath })).truncated, false);
  });

  it("reuses search results for thirty seconds, exposes indexVersion/truncated, and invalidates on writes and discard", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 10000 });
    const { launchWorkspace: rootPath, gitService: service } = await workspaceFixture(t, { repo: true });
    const child = join(rootPath, "nested");
    await mkdir(child);
    await writeFile(join(child, "existing.txt"), "");
    const search = (path, extra = {}) => service.searchFiles({ rootPath: path, ...extra });
    const first = await search(child);
    assert.deepEqual(first.files, ["existing.txt"]);
    assert.equal(first.truncated, false);
    assert.equal(typeof first.indexVersion, "number");
    await search(rootPath);
    await writeFile(join(child, "external.txt"), "");
    // Still cached within the 30s TTL window (including past the old 5s window).
    t.mock.timers.tick(15000);
    assert.deepEqual((await search(child)).files, ["existing.txt"]);
    t.mock.timers.tick(15001);
    const refreshed = await search(child);
    assert.ok(refreshed.files.includes("external.txt"));
    assert.ok(refreshed.indexVersion > first.indexVersion);
    await search(rootPath);
    await service.writeFileContent({ rootPath, filePath: "nested/new.txt", content: "" });
    assert.ok((await search(child)).files.includes("new.txt"));
    assert.ok((await search(rootPath)).files.includes("nested/new.txt"));
    const limited = await search(rootPath, { limit: 1 });
    assert.equal(limited.files.length, 1);
    assert.equal(limited.truncated, true);
    await service.discardFile({ path: rootPath, filePath: "nested/" });
    assert.ok(!(await search(rootPath)).files.includes("nested/new.txt"));
  });

  it("expands untracked directories, sets staged/unstaged/untracked flags, coalesces reads, and deduplicates summaryBatch", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 50000 });
    const { launchWorkspace: path, gitService: service } = await workspaceFixture(t, { repo: true });
    const utilsDir = join(path, "src", "utils");
    await mkdir(utilsDir, { recursive: true });
    await writeFile(join(utilsDir, "debounce.ts"), "export const d = 1;\nexport const e = 2;\n");
    await writeFile(join(utilsDir, "format.ts"), "export const f = 3;\n");
    await writeFile(join(path, "staged-only.txt"), "staged\n");
    git(path, "add", "--", "staged-only.txt");
    await writeFile(join(path, "tracked.txt"), "staged edit\n");
    git(path, "add", "--", "tracked.txt");
    await writeFile(join(path, "tracked.txt"), "staged + unstaged edit\n");

    const [st, repo, df] = await Promise.all([
      service.status(path),
      service.repoInfo(path),
      service.diff({ path }),
    ]);
    assert.ok(st.untracked.includes("src/utils/debounce.ts"));
    assert.ok(st.untracked.includes("src/utils/format.ts"));
    assert.ok(!st.untracked.includes("src/utils/"));
    assert.equal(repo.dirtyCount, st.totalChanged);

    const byPath = new Map(df.files.map((f) => [f.path, f]));
    assert.equal(byPath.get("src/utils/debounce.ts").added, 2);
    assert.equal(byPath.get("src/utils/debounce.ts").untracked, true);
    assert.equal(byPath.get("src/utils/debounce.ts").staged, false);
    assert.equal(byPath.get("src/utils/debounce.ts").unstaged, false);
    assert.equal(byPath.get("staged-only.txt").staged, true);
    assert.equal(byPath.get("staged-only.txt").unstaged, false);
    assert.equal(byPath.get("tracked.txt").staged, true);
    assert.equal(byPath.get("tracked.txt").unstaged, true);

    // 1.5s TTL cache serves cached status until invalidated or expired.
    await writeFile(join(utilsDir, "extra.ts"), "export const x = 1;\n");
    assert.ok(!(await service.status(path)).untracked.includes("src/utils/extra.ts"));
    service.invalidateCache(path);
    assert.ok((await service.status(path)).untracked.includes("src/utils/extra.ts"));

    // Cache also expires naturally after 1.5s.
    await writeFile(join(utilsDir, "later.ts"), "export const y = 2;\n");
    assert.ok(!(await service.status(path)).untracked.includes("src/utils/later.ts"));
    t.mock.timers.tick(1501);
    assert.ok((await service.status(path)).untracked.includes("src/utils/later.ts"));

    // summaryBatch deduplicates multiple subdirectories in the same repoRoot.
    const batchRes = await service.summaryBatch({ paths: [path, utilsDir] });
    assert.deepEqual(batchRes.summaries[path], batchRes.summaries[utilsDir]);
    assert.equal(batchRes.summaries[path].changedFiles, (await service.status(path)).totalChanged);
  });

  it("aligns summaryBatch added/removed line counts with diff() including untracked files", async (t) => {
    const { launchWorkspace: path, gitService: service } = await workspaceFixture(t, { repo: true });
    // Modify tracked file (remove 1 line, add 3 lines), add staged file (+2), and add untracked files (text + CRLF + binary + oversized).
    await writeFile(join(path, "tracked.txt"), "line1\nline2\nline3\n");
    await writeFile(join(path, "staged-new.txt"), "s1\ns2\n");
    git(path, "add", "--", "staged-new.txt");

    const nested = join(path, "src", "api");
    await mkdir(nested, { recursive: true });
    await writeFile(join(nested, "client.ts"), "export const a = 1;\nexport const b = 2;\nexport const c = 3;\n");
    await writeFile(join(nested, "crlf.txt"), "x\r\ny"); // 2 lines without trailing newline
    await writeFile(join(nested, "empty.txt"), ""); // 0 lines
    await writeFile(join(nested, "bin.dat"), Buffer.from([0x89, 0x50, 0x00, 0x47])); // binary -> 0 lines
    await writeFile(join(nested, "huge.txt"), "a\n".repeat(40_000)); // >64 KiB -> 0 lines (matches diff())

    const [df, batchRes] = await Promise.all([
      service.diff({ path }),
      service.summaryBatch({ paths: [path, nested] }),
    ]);

    const summary = batchRes.summaries[path];
    assert.ok(summary, "Expected summaryBatch entry for workspace");
    assert.deepEqual(summary, batchRes.summaries[nested]);
    // Tracked: tracked.txt (+3 -1) + staged-new.txt (+2 -0) = +5 -1
    // Untracked: client.ts (+3) + crlf.txt (+2) + empty (+0) + bin (+0) + huge (+0) = +5
    // Total: +10 -1
    assert.equal(df.totalAdded, 10);
    assert.equal(df.totalRemoved, 1);
    assert.equal(summary.added, df.totalAdded);
    assert.equal(summary.removed, df.totalRemoved);
    assert.equal(summary.changedFiles, df.files.length);

    // Unborn repository (no commits yet) with only untracked files should also match diff() cleanly.
    const { launchWorkspace: unbornPath, gitService: unbornService } = await workspaceFixture(t, { repo: false });
    git(unbornPath, "init", "-q", "-b", "main");
    await writeFile(join(unbornPath, "hello.ts"), "const x = 1;\nconst y = 2;\n");
    const [unbornDiff, unbornBatch] = await Promise.all([
      unbornService.diff({ path: unbornPath }),
      unbornService.summaryBatch({ paths: [unbornPath] }),
    ]);
    assert.equal(unbornDiff.totalAdded, 2);
    assert.equal(unbornDiff.totalRemoved, 0);
    assert.equal(unbornBatch.summaries[unbornPath].added, unbornDiff.totalAdded);
    assert.equal(unbornBatch.summaries[unbornPath].removed, unbornDiff.totalRemoved);
  });

  it("supports includePatch: false with exact metadata equivalence, isolated cache keys, and >95% smaller JSON on large diffs", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 75000 });
    const { launchWorkspace: path, gitService: service } = await workspaceFixture(t, { repo: true });

    // Prepare diverse tracked and untracked changes: modified, deleted, renamed, staged new, unicode/tab, binary, oversized, empty, CRLF.
    const toDelete = "delete-me.txt";
    const toRename = "rename-src.txt";
    const renamedDest = "重命名\t文件.txt";
    await writeFile(join(path, toDelete), "gone1\ngone2\n");
    await writeFile(join(path, toRename), "stay\n");
    git(path, "add", "--", toDelete, toRename);
    git(path, "commit", "-q", "-m", "add fixture files");
    const baseCommit = git(path, "rev-parse", "HEAD");

    await writeFile(join(path, "tracked.txt"), "line1\nline2\nline3\n");
    await rm(join(path, toDelete));
    git(path, "mv", "--", toRename, renamedDest);
    await writeFile(join(path, "staged-new.txt"), "s1\ns2\n");
    git(path, "add", "--", "staged-new.txt");

    const untrackedDir = join(path, "untracked");
    await mkdir(untrackedDir, { recursive: true });
    await writeFile(join(untrackedDir, "normal.ts"), "export const a = 1;\nexport const b = 2;\n");
    await writeFile(join(untrackedDir, "crlf.txt"), "x\r\ny");
    await writeFile(join(untrackedDir, "empty.txt"), "");
    await writeFile(join(untrackedDir, "bin.dat"), Buffer.from([0x89, 0x50, 0x00, 0x47]));
    await writeFile(join(untrackedDir, "huge.txt"), "a\n".repeat(40_000));

    // Metadata-only call first within the cache TTL, then default (includePatch: true) call must NOT be served from the metadata-only cache entry.
    const metaDiff = await service.diff({ path, includePatch: false });
    const fullDiff = await service.diff({ path });

    assert.equal(metaDiff.includePatch, false);
    assert.equal(fullDiff.includePatch, true);
    assert.equal(metaDiff.totalAdded, fullDiff.totalAdded);
    assert.equal(metaDiff.totalRemoved, fullDiff.totalRemoved);
    assert.ok(metaDiff.files.every((f) => f.patch === undefined), "metadata-only files must omit patch");
    assert.ok(fullDiff.files.every((f) => typeof f.patch === "string" && f.patch.length > 0), "full diff must include non-empty patches");

    const stripPatch = (files) =>
      files
        .map(({ path: p, kind, added, removed, staged, unstaged, untracked }) => ({
          path: p, kind, added, removed, staged, unstaged, untracked,
        }))
        .sort((a, b) => a.path.localeCompare(b.path));
    assert.deepEqual(stripPatch(metaDiff.files), stripPatch(fullDiff.files));

    // Staged and branch modes also preserve exact metadata equivalence.
    const [stagedMeta, stagedFull, branchMeta, branchFull] = await Promise.all([
      service.diff({ path, mode: "staged", includePatch: false }),
      service.diff({ path, mode: "staged" }),
      service.diff({ path, mode: "branch", baseRef: baseCommit, includePatch: false }),
      service.diff({ path, mode: "branch", baseRef: baseCommit }),
    ]);
    assert.deepEqual(stripPatch(stagedMeta.files), stripPatch(stagedFull.files));
    assert.equal(stagedMeta.totalAdded, stagedFull.totalAdded);
    assert.equal(stagedMeta.totalRemoved, stagedFull.totalRemoved);
    assert.deepEqual(stripPatch(branchMeta.files), stripPatch(branchFull.files));
    assert.equal(branchMeta.totalAdded, branchFull.totalAdded);
    assert.equal(branchMeta.totalRemoved, branchFull.totalRemoved);

    // /api/git/diff forwards includePatch: false and defaults to includePatch: true.
    const handler = createControlPlaneHandler({ gitService: service, securityHeaders: () => ({}) });
    const httpMeta = await callControl(handler, "/api/git/diff", { path, includePatch: false });
    assert.equal(httpMeta.status, 200);
    assert.equal(httpMeta.body.includePatch, false);
    assert.ok(httpMeta.body.files.every((f) => f.patch === undefined));
    const httpFull = await callControl(handler, "/api/git/diff", { path });
    assert.equal(httpFull.status, 200);
    assert.equal(httpFull.body.includePatch, true);
    assert.ok(httpFull.body.files.every((f) => typeof f.patch === "string" && f.patch.length > 0));

    // Large fixture benchmark: 1+ MiB tracked diff + 20 untracked files -> >95% smaller serialized JSON.
    const { launchWorkspace: benchPath, gitService: benchService } = await workspaceFixture(t, { repo: true });
    await writeFile(join(benchPath, "tracked.txt"), `${"a".repeat(120)}\n`.repeat(9000));
    const benchUntracked = join(benchPath, "gen");
    await mkdir(benchUntracked, { recursive: true });
    for (let i = 0; i < 20; i += 1) {
      await writeFile(join(benchUntracked, `file-${i}.ts`), `export const v${i} = "${"x".repeat(80)}";\n`.repeat(200));
    }
    const benchMeta = await benchService.diff({ path: benchPath, includePatch: false });
    const benchFull = await benchService.diff({ path: benchPath, includePatch: true });
    assert.deepEqual(stripPatch(benchMeta.files), stripPatch(benchFull.files));
    assert.equal(benchMeta.totalAdded, benchFull.totalAdded);
    assert.equal(benchMeta.totalRemoved, benchFull.totalRemoved);
    const metaBytes = Buffer.byteLength(JSON.stringify(benchMeta));
    const fullBytes = Buffer.byteLength(JSON.stringify(benchFull));
    assert.ok(fullBytes > 1024 * 1024, `expected full diff > 1 MiB, got ${fullBytes}`);
    assert.ok(metaBytes < fullBytes * 0.05, `expected >95% JSON size reduction (${metaBytes} vs ${fullBytes})`);
  });

  it("gzips large control-plane JSON responses >= 4 KiB only when Accept-Encoding includes gzip", async (t) => {
    const { launchWorkspace: rootPath, gitService } = await workspaceFixture(t, { repo: true });
    await writeFile(join(rootPath, "large.txt"), "hello world line\n".repeat(400));
    await writeFile(join(rootPath, "small.txt"), "tiny\n");
    const handler = createControlPlaneHandler({ gitService, securityHeaders: () => ({}) });

    const largeGzip = await callControl(
      handler,
      "/api/git/files/read",
      { rootPath, filePath: "large.txt" },
      undefined,
      { "accept-encoding": "gzip, deflate, br" },
    );
    assert.equal(largeGzip.status, 200);
    assert.equal(largeGzip.headers["Content-Encoding"], "gzip");
    assert.match(largeGzip.headers.Vary, /Accept-Encoding/);
    assert.ok(Buffer.isBuffer(largeGzip.raw));
    assert.ok(largeGzip.raw.length < 1000);
    assert.ok(largeGzip.body.content.startsWith("hello world line\n"));

    const largePlain = await callControl(handler, "/api/git/files/read", { rootPath, filePath: "large.txt" });
    assert.equal(largePlain.headers["Content-Encoding"], undefined);

    const smallGzip = await callControl(
      handler,
      "/api/git/files/read",
      { rootPath, filePath: "small.txt" },
      undefined,
      { "accept-encoding": "gzip" },
    );
    assert.equal(smallGzip.headers["Content-Encoding"], undefined);
    assert.equal(smallGzip.body.content, "tiny\n");

    const indexRes = await callControl(handler, "/api/git/files/index", { rootPath });
    assert.equal(indexRes.status, 200);
    assert.ok(indexRes.body.files.includes("large.txt"));
    assert.equal(typeof indexRes.body.indexVersion, "number");
  });

  it("parses porcelain v2 headers, skips diff --numstat on clean repos, and caches summaryBatch in gitReadCache", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 100000 });
    const execFileAsync = promisify(execFile);
    const gitCalls = [];
    const spyRunGit = async (args, cwd, timeoutMs = 20000) => {
      gitCalls.push({ args: [...args], cwd });
      try {
        const result = await execFileAsync("git", ["-c", "core.quotepath=false", ...args], {
          cwd,
          timeout: timeoutMs,
          maxBuffer: 2 * 1024 * 1024,
          env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
        });
        return { ok: true, stdout: result.stdout ?? "", stderr: result.stderr ?? "", exitCode: 0 };
      } catch (error) {
        const err = error ?? {};
        return {
          ok: false,
          stdout: typeof err.stdout === "string" ? err.stdout : "",
          stderr: typeof err.stderr === "string" ? err.stderr : (err.message ?? String(error)),
          exitCode: typeof err.code === "number" ? err.code : 1,
        };
      }
    };

    const root = await tempDirectory(t, "git-summary-cache");
    const runDir = join(root, "run");
    const remoteRepo = join(root, "remote.git");
    const mainRepo = join(root, "main");
    const unbornRepo = join(root, "unborn");
    await mkdir(runDir, { recursive: true });
    await mkdir(remoteRepo, { recursive: true });
    await mkdir(mainRepo, { recursive: true });
    await mkdir(unbornRepo, { recursive: true });

    git(remoteRepo, "init", "--bare", "-q", "-b", "main");
    git(mainRepo, "init", "-q", "-b", "main");
    git(mainRepo, "config", "user.name", "Test");
    git(mainRepo, "config", "user.email", "test@example.com");
    await writeFile(join(mainRepo, "tracked.txt"), "line1\nline2\nline3\n");
    git(mainRepo, "add", ".");
    git(mainRepo, "commit", "-q", "-m", "initial");
    git(mainRepo, "remote", "add", "origin", remoteRepo);
    git(mainRepo, "push", "-q", "-u", "origin", "main");

    // Advance mainRepo by 1 commit so ahead=1, behind=0 against origin/main.
    await writeFile(join(mainRepo, "ahead.txt"), "a\n");
    git(mainRepo, "add", "ahead.txt");
    git(mainRepo, "commit", "-q", "-m", "ahead commit");

    // Create unborn repo (no commits yet) with an untracked file.
    git(unbornRepo, "init", "-q", "-b", "main");
    await writeFile(join(unbornRepo, "hello.txt"), "one\ntwo\n");

    const service = createGitService({
      runDir,
      launchWorkspace: root,
      getAllowedRoots: () => [root],
      cacheTtlMs: 1500,
      runGit: spyRunGit,
    });

    // 1. Verify porcelain v2 parsing: upstream + ahead/behind, unborn, detached HEAD, and rename.
    const mainSt = await service.status(mainRepo);
    assert.equal(mainSt.isGitRepo, true);
    assert.equal(mainSt.branch, "main");
    assert.equal(mainSt.upstream, "origin/main");
    assert.equal(mainSt.ahead, 1);
    assert.equal(mainSt.behind, 0);
    assert.match(mainSt.head, /^[0-9a-f]{40}$/);

    const unbornSt = await service.status(unbornRepo);
    assert.equal(unbornSt.isGitRepo, true);
    assert.equal(unbornSt.branch, "main");
    assert.equal(unbornSt.head, undefined);
    assert.equal(unbornSt.upstream, undefined);
    assert.equal(unbornSt.ahead, 0);
    assert.equal(unbornSt.behind, 0);
    assert.deepEqual(unbornSt.untracked, ["hello.txt"]);

    const renameWt = join(root, "wt-rename");
    git(mainRepo, "worktree", "add", "-q", "--detach", renameWt, "HEAD");
    git(renameWt, "mv", "tracked.txt", "renamed file.txt");
    await writeFile(join(renameWt, "renamed file.txt"), "line1\nchanged\nline3\n");
    const detachedSt = await service.status(renameWt);
    assert.equal(detachedSt.branch, "HEAD");
    assert.equal(detachedSt.head, mainSt.head);
    assert.deepEqual(detachedSt.staged, [{ path: "renamed file.txt", status: "R" }]);
    assert.deepEqual(detachedSt.unstaged, [{ path: "renamed file.txt", status: "M" }]);

    // 2. Build 16-worktree fixture: 10 clean, 4 modified, 2 with 20 untracked 50-line files each.
    const worktreesDir = join(root, "wts");
    await mkdir(worktreesDir, { recursive: true });
    const wtPaths = [];
    for (let i = 0; i < 16; i += 1) {
      const wtPath = join(worktreesDir, `wt-${String(i).padStart(2, "0")}`);
      git(mainRepo, "worktree", "add", "-q", "-b", `wt-${i}`, wtPath, "HEAD");
      if (i >= 10 && i < 14) {
        await writeFile(join(wtPath, "tracked.txt"), `line1\nmod-${i}-a\nmod-${i}-b\nline3\n`);
      } else if (i >= 14) {
        const body = Array.from({ length: 50 }, (_, n) => `line ${n + 1}`).join("\n") + "\n";
        for (let f = 0; f < 20; f += 1) {
          await writeFile(join(wtPath, `untracked-${f}.txt`), body);
        }
      }
      wtPaths.push(wtPath);
    }

    gitCalls.length = 0;
    const cold = await service.summaryBatch({ paths: wtPaths });
    assert.equal(Object.keys(cold.summaries).length, 16);
    assert.deepEqual(cold.summaries[wtPaths[0]], {
      branch: "wt-0", ahead: 0, behind: 0, changedFiles: 0, added: 0, removed: 0,
    });
    assert.deepEqual(cold.summaries[wtPaths[10]], {
      branch: "wt-10", ahead: 0, behind: 0, changedFiles: 1, added: 2, removed: 1,
    });
    assert.deepEqual(cold.summaries[wtPaths[14]], {
      branch: "wt-14", ahead: 0, behind: 0, changedFiles: 20, added: 1000, removed: 0,
    });

    // Clean (10) + untracked-only (2) run 1 status call each and skip diff --numstat;
    // Modified (4) run 1 status + 1 diff --numstat each -> 20 total subprocesses (no rev-parse).
    const statusCalls = gitCalls.filter((c) => c.args[0] === "status");
    const diffCalls = gitCalls.filter((c) => c.args[0] === "diff");
    const revParseCalls = gitCalls.filter((c) => c.args[0] === "rev-parse");
    assert.equal(statusCalls.length, 16);
    assert.equal(diffCalls.length, 4);
    assert.equal(revParseCalls.length, 0);
    assert.equal(gitCalls.length, 20);
    for (let i = 0; i < 10; i += 1) {
      assert.equal(diffCalls.some((c) => c.cwd === wtPaths[i]), false);
    }
    for (let i = 14; i < 16; i += 1) {
      assert.equal(diffCalls.some((c) => c.cwd === wtPaths[i]), false);
    }

    // 3. Repeated summaryBatch within cacheTtlMs hits gitReadCache with 0 git subprocesses.
    await writeFile(join(wtPaths[0], "new-untracked.txt"), "cached-out\n");
    gitCalls.length = 0;
    const warm = await service.summaryBatch({ paths: wtPaths });
    assert.equal(gitCalls.length, 0);
    assert.deepEqual(warm.summaries[wtPaths[0]], cold.summaries[wtPaths[0]]);

    // 4. invalidateCache(wtPaths[0]) evicts only that repo's cached summary.
    service.invalidateCache(wtPaths[0]);
    gitCalls.length = 0;
    const afterInvalidate = await service.summaryBatch({ paths: wtPaths });
    assert.equal(gitCalls.length, 1);
    assert.equal(afterInvalidate.summaries[wtPaths[0]].changedFiles, 1);
    assert.equal(afterInvalidate.summaries[wtPaths[0]].added, 1);

    // 5. Cache expires naturally after cacheTtlMs.
    t.mock.timers.tick(1501);
    gitCalls.length = 0;
    await service.summaryBatch({ paths: [wtPaths[0]] });
    assert.equal(gitCalls.length, 1);
  });
});

class TestPtyClient extends EventEmitter {
  messages = [];
  sendJson(msg) {
    this.messages.push(msg);
    this.emit(msg.type, msg);
  }
  close() { this.emit("close"); }
  send(msg) { this.emit("message", JSON.stringify(msg)); }
}

describe("PTY bridge lifecycle and terminal bytes", () => {
  it("reports missing python3 without crashing or retaining a dead pane", async (t) => {
    const { launchWorkspace } = await workspaceFixture(t);
    const path = process.env.PATH;
    process.env.PATH = launchWorkspace;
    t.after(() => { process.env.PATH = path; });
    const pty = createPtyManager({ launchWorkspace });
    t.after(() => pty.disposeAll());
    await assert.rejects(pty.spawnPane({ argv: ["/bin/true"] }), { message: /python3 was not found/, statusCode: 503 });
    assert.deepEqual(pty.listPanes(), []);
  });

  it("replays complete UTF-8 and drains a large paste through short nonblocking writes", { timeout: 6000 }, async (t) => {
    const { launchWorkspace } = await workspaceFixture(t);
    const pty = createPtyManager({ launchWorkspace });
    t.after(() => pty.disposeAll());
    const data = "中🙂".repeat(40000);
    const program = [
      "import os, time, tty, sys",
      "tty.setraw(0)",
      "raw = '终🙂'.encode()",
      "os.write(1, raw[:2])",
      "time.sleep(0.08)",
      "os.write(1, raw[2:] + b'\\nREADY\\n')",
      "time.sleep(0.10)",
      "size = int(sys.argv[1])",
      "chunks = []",
      "while size:",
      "    part = os.read(0, min(4096, size))",
      "    chunks.append(part)",
      "    size -= len(part)",
      "assert b''.join(chunks).decode() == '中🙂' * 40000",
      "os.write(1, ('🙂' * 70000 + '尾').encode())",
    ].join("\n");
    const pane = await pty.spawnPane({ argv: ["python3", "-c", program, String(Buffer.byteLength(data))] });
    const client = new TestPtyClient();
    pty.attachClient(pane.id, client);
    let seen = "";
    const ready = new Promise((resolve) => {
      client.on("data", ({ data }) => {
        if (seen.includes("READY")) return;
        seen += data;
        if (seen.includes("READY")) resolve();
      });
    });
    await ready;
    assert.equal(client.messages[0].data + seen, "终🙂\nREADY\n");
    const exit = once(client, "exit");
    assert.equal(pty.writeInput(pane.id, data), true);
    assert.equal((await exit)[0].code, 0);
    const replay = new TestPtyClient();
    pty.attachClient(pane.id, replay);
    assert.equal(replay.messages[0].data, "🙂".repeat(65535) + "尾");
  });

  it("reaps a TERM-resistant process before starting its replacement", { timeout: 5000 }, async (t) => {
    const { launchWorkspace } = await workspaceFixture(t);
    const pty = createPtyManager({ launchWorkspace });
    t.after(() => pty.disposeAll());
    const program = "import os, signal, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); print(os.getpid(), flush=True); time.sleep(60)";
    const pane = await pty.spawnPane({ argv: ["python3", "-c", program] });
    const client = new TestPtyClient();
    const data = once(client, "data");
    pty.attachClient(pane.id, client);
    const oldPid = Number((await data)[0].data.trim());
    assert.ok(oldPid > 1);
    const restart = await pty.restartPane(pane.id);
    assert.equal(restart.exited, false);
    assert.throws(() => process.kill(oldPid, 0), { code: "ESRCH" });
  });

  it("uses two-dimensional client sizes and renegotiates on close", async (t) => {
    const { launchWorkspace } = await workspaceFixture(t);
    const pty = createPtyManager({ launchWorkspace });
    t.after(() => pty.disposeAll());
    const pane = await pty.spawnPane({ argv: ["/bin/sleep", "60"] });
    const desktop = new TestPtyClient();
    const compact = new TestPtyClient();
    pty.attachClient(pane.id, desktop);
    pty.attachClient(pane.id, compact);
    desktop.send({ type: "resize", cols: 120, rows: 40 });
    compact.send({ type: "resize", cols: 200, rows: 8, force: true });
    assert.deepEqual(pty.listPanes().map(({ cols, rows }) => [cols, rows]), [[120, 40]]);
    desktop.close();
    assert.deepEqual(pty.listPanes().map(({ cols, rows }) => [cols, rows]), [[200, 8]]);
  });

  it("bounds retained panes and collects only expired exits without clients", { timeout: 6000 }, async (t) => {
    t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 10000 });
    const { launchWorkspace } = await workspaceFixture(t);
    const events = new EventEmitter();
    const removed = [];
    const pty = createPtyManager({
      launchWorkspace, onFleetEvent: (event) => {
        if (event.pane?.exited) events.emit("exit");
        if (event.type === "pane_removed") removed.push(event.paneId);
      },
    });
    t.after(() => pty.disposeAll());
    const panes = await Promise.all(Array.from({ length: 32 }, () => pty.spawnPane({ argv: ["/bin/true"] })));
    await assert.rejects(pty.spawnPane({ argv: ["/bin/true"] }), { statusCode: 429 });
    while (pty.listPanes().some(({ exited }) => !exited)) await once(events, "exit");
    const client = new TestPtyClient();
    pty.attachClient(panes[0].id, client);
    t.mock.timers.tick(30 * 60 * 1000);
    assert.deepEqual(pty.listPanes().map(({ id }) => id), [panes[0].id]);
    assert.equal(removed.length, 31);
    client.close();
    t.mock.timers.tick(600);
    assert.deepEqual(pty.listPanes(), []);
  });

  it("supports zero-flicker delta offset replay, evicted fallback to snapshot, and >4 KiB clean readTail", { timeout: 6000 }, async (t) => {
    const { launchWorkspace } = await workspaceFixture(t);
    const pty = createPtyManager({ launchWorkspace });
    t.after(() => pty.disposeAll());
    const program = [
      "import sys",
      "for i in range(120):",
      "    print(f'\\x1b[36mchunkA-{i:03d}: ' + 'a'*50 + '\\x1b[0m', flush=True)",
      "print('CHECKPOINT_1', flush=True)",
      "sys.stdin.readline()",
      "print('DELTA_LINE_ONLY', flush=True)",
      "sys.stdin.readline()",
      "print('X' * (270 * 1024), flush=True)",
    ].join("\n");
    const pane = await pty.spawnPane({ argv: ["python3", "-c", program] });

    const firstClient = new TestPtyClient();
    pty.attachClient(pane.id, firstClient);
    assert.equal(firstClient.messages[0].type, "snapshot");
    assert.equal(typeof firstClient.messages[0].offset, "number");

    let seen = firstClient.messages[0].data;
    let lastOffset = firstClient.messages[0].offset;
    await new Promise((resolve) => {
      if (seen.includes("CHECKPOINT_1")) return resolve();
      firstClient.on("data", (msg) => {
        seen += msg.data;
        lastOffset = msg.offset;
        if (seen.includes("CHECKPOINT_1")) resolve();
      });
    });

    // readTail returns clean ANSI-stripped output > 4 KiB from the 256 KiB ring buffer.
    const cleanTail = pty.readTail(pane.id, 130);
    assert.ok(cleanTail.length > 4096);
    assert.ok(cleanTail.includes("chunkA-000:"));
    assert.ok(cleanTail.includes("CHECKPOINT_1"));
    assert.ok(!cleanTail.includes("\x1b["));

    // Disconnect and emit new output while disconnected.
    firstClient.close();
    const waitDelta = new TestPtyClient();
    pty.attachClient(pane.id, waitDelta, { offset: lastOffset });
    // Reconnecting at exact current offset sends an empty delta (no snapshot reset).
    assert.equal(waitDelta.messages[0].type, "delta");
    assert.equal(waitDelta.messages[0].data, "");
    assert.equal(waitDelta.messages[0].offset, lastOffset);
    waitDelta.close();

    // Advance output while disconnected, then reconnect with saved offset.
    const watcher = new TestPtyClient();
    pty.attachClient(pane.id, watcher, { offset: lastOffset });
    const gotDeltaLine = new Promise((resolve) => {
      let acc = "";
      watcher.on("data", (msg) => {
        acc += msg.data;
        if (acc.includes("DELTA_LINE_ONLY")) resolve(msg.offset);
      });
    });
    pty.writeInput(pane.id, "\n");
    const afterDeltaOffset = await gotDeltaLine;
    watcher.close();

    const reconnected = new TestPtyClient();
    pty.attachClient(pane.id, reconnected, { offset: lastOffset });
    assert.equal(reconnected.messages[0].type, "delta");
    assert.equal(reconnected.messages[0].offset, afterDeltaOffset);
    assert.ok(reconnected.messages[0].data.includes("DELTA_LINE_ONLY"));
    assert.ok(!reconnected.messages[0].data.includes("chunkA-000"));
    reconnected.close();

    // Overflow the 256 KiB ring buffer so lastOffset is evicted -> falls back to snapshot.
    const exitClient = new TestPtyClient();
    pty.attachClient(pane.id, exitClient, { offset: afterDeltaOffset });
    const exited = once(exitClient, "exit");
    pty.writeInput(pane.id, "\n");
    await exited;
    exitClient.close();

    const staleClient = new TestPtyClient();
    pty.attachClient(pane.id, staleClient, { offset: lastOffset });
    assert.equal(staleClient.messages[0].type, "snapshot");
    assert.ok(staleClient.messages[0].offset > afterDeltaOffset + 256 * 1024);
  });

  it("readTail matches full-ring stripping on 256 KiB wrapped ring buffers, split UTF-8, clear-screen, and OSC newlines", { timeout: 10000 }, async (t) => {
    const FULL_TOKEN_RE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|(\x1b(?:\[[0-?]*[ -/]*|\][^\x07\x1b]*\x1b?)?$)|\x1b[^\r\n]|\r|\n|[^\x1b\r\n]+/g;
    function referenceStripAnsiForTail(rawText, { maxLines = 80, maxChars = 32 * 1024 } = {}) {
      if (!rawText) return "";
      const lines = [""];
      let carriageReturn = false;
      for (const [token, incomplete] of rawText.matchAll(FULL_TOKEN_RE)) {
        if (incomplete) continue;
        if (token === "\x1b[2J" || token === "\x1b[3J") {
          lines.length = 1;
          lines[0] = "";
          carriageReturn = false;
        } else if (token === "\x1b[2K" || (carriageReturn && /^\x1b\[0?K$/.test(token))) {
          lines[lines.length - 1] = "";
          carriageReturn = false;
        } else if (token.startsWith("\x1b")) {
          continue;
        } else if (token === "\r") {
          carriageReturn = true;
        } else if (token === "\n") {
          carriageReturn = false;
          lines.push("");
        } else {
          if (carriageReturn) {
            lines[lines.length - 1] = "";
            carriageReturn = false;
          }
          lines[lines.length - 1] += token;
        }
      }
      const clampedLines = Math.max(1, Math.min(500, Number(maxLines) || 80));
      let joined = lines.slice(-clampedLines).join("\n");
      if (joined.length > maxChars) {
        joined = joined.slice(-maxChars);
        const firstNewline = joined.indexOf("\n");
        if (firstNewline >= 0 && firstNewline < joined.length - 1) {
          joined = joined.slice(firstNewline + 1);
        }
      }
      return joined;
    }

    const { launchWorkspace } = await workspaceFixture(t);
    const pty = createPtyManager({ launchWorkspace });
    t.after(() => pty.disposeAll());

    const program = [
      "import sys",
      // Phase 1: Overflow 256 KiB ring buffer with ANSI + multi-byte UTF-8 (wrapping boundary)
      "for i in range(2800):",
      "    sys.stdout.write(f'\\x1b[32mwrap-{i:04d}\\x1b[0m 🚀日本語 ' + 'x'*70 + '\\n')",
      "sys.stdout.write('PHASE_1_DONE\\n')",
      "sys.stdout.flush()",
      "sys.stdin.readline()",
      // Phase 2: Escaped \x1b\x1b[2J must stay intact (not clear earlier lines)
      "sys.stdout.write('BEFORE_ESC_ESC\\n\\x1b\\x1b[2JAFTER_ESC_ESC\\nPHASE_2_DONE\\n')",
      "sys.stdout.flush()",
      "sys.stdin.readline()",
      // Phase 3: Real \x1b[2J and \x1b[3J clear-screen resets
      "sys.stdout.write('\\x1b[2JPOST_2J_1\\nPOST_2J_2\\nPHASE_3A_DONE\\n')",
      "sys.stdout.flush()",
      "sys.stdin.readline()",
      "sys.stdout.write('\\x1b[3JPOST_3J_1\\nPOST_3J_2\\nPHASE_3B_DONE\\n')",
      "sys.stdout.flush()",
      "sys.stdin.readline()",
      // Phase 4: Re-fill >256 KiB + OSC payloads with embedded newlines (BEL and ST)
      "for i in range(2700):",
      "    sys.stdout.write(f'\\x1b[36mosc-bg-{i:04d}\\x1b[0m ' + 'y'*80 + '\\n')",
      "sys.stdout.write('KEEP_A\\nKEEP_B\\x1b]0;osc-line1\\nosc-line2\\nosc-line3\\x07_CONT\\nKEEP_C\\x1b]777;notify;n1\\nn2\\x1b\\\\_END\\nPHASE_4_DONE\\n')",
      "sys.stdout.flush()",
      "sys.stdin.readline()",
      // Phase 5: >40 KiB raw \r / \x1b[2K overwrites on a single line
      "sys.stdout.write('BEFORE_PROGRESS\\n')",
      "for i in range(1000):",
      "    sys.stdout.write(f'\\x1b[33mstep-{i:04d}-' + '='*30 + '\\x1b[0m\\r\\x1b[2K')",
      "sys.stdout.write('FINAL_PROGRESS\\nPHASE_5_DONE\\n')",
      "sys.stdout.flush()",
    ].join("\n");

    const pane = await pty.spawnPane({ argv: ["python3", "-c", program] });

    function getSnapshot() {
      const client = new TestPtyClient();
      pty.attachClient(pane.id, client);
      const snap = client.messages[0].data;
      client.close();
      return snap;
    }

    async function waitForMarker(marker) {
      for (let i = 0; i < 400; i += 1) {
        if ((pty.readTail(pane.id, 20) || "").includes(marker)) return;
        await new Promise((r) => setTimeout(r, 15));
      }
      throw new Error(`Timed out waiting for marker ${marker}`);
    }

    function assertMatchesFullRing(lineCounts, label) {
      const snap = getSnapshot();
      for (const n of lineCounts) {
        assert.equal(
          pty.readTail(pane.id, n),
          referenceStripAnsiForTail(snap, { maxLines: n, maxChars: 32 * 1024 }),
          `${label}: readTail(${n}) mismatch`,
        );
      }
      return snap;
    }

    // Phase 1: full 256 KiB wrapped ANSI + UTF-8 ring
    await waitForMarker("PHASE_1_DONE");
    const snap1 = assertMatchesFullRing([1, 20, 60, 80, 200, 500], "phase1-wrapped-utf8");
    assert.ok(Buffer.byteLength(snap1) >= 250 * 1024);
    assert.ok(pty.readTail(pane.id, 10).includes("🚀日本語"));

    // Phase 2: \x1b\x1b[2J
    pty.writeInput(pane.id, "\n");
    await waitForMarker("PHASE_2_DONE");
    assertMatchesFullRing([2, 5, 80], "phase2-double-esc-2J");
    const tail2 = pty.readTail(pane.id, 10);
    assert.ok(tail2.includes("BEFORE_ESC_ESC"));
    assert.ok(tail2.includes("[2JAFTER_ESC_ESC"));

    // Phase 3A: \x1b[2J
    pty.writeInput(pane.id, "\n");
    await waitForMarker("PHASE_3A_DONE");
    assertMatchesFullRing([1, 5, 80], "phase3a-clear-2J");
    const tail3a = pty.readTail(pane.id, 80);
    assert.ok(!tail3a.includes("PHASE_2_DONE"));
    assert.ok(tail3a.includes("POST_2J_1"));

    // Phase 3B: \x1b[3J
    pty.writeInput(pane.id, "\n");
    await waitForMarker("PHASE_3B_DONE");
    assertMatchesFullRing([1, 5, 80], "phase3b-clear-3J");
    const tail3b = pty.readTail(pane.id, 80);
    assert.ok(!tail3b.includes("POST_2J_1"));
    assert.ok(tail3b.includes("POST_3J_1"));

    // Phase 4: OSC payloads with embedded newlines on a wrapped 256 KiB ring
    pty.writeInput(pane.id, "\n");
    await waitForMarker("PHASE_4_DONE");
    assertMatchesFullRing([2, 3, 4, 5, 60, 80], "phase4-osc-newlines");
    const tail4 = pty.readTail(pane.id, 5);
    assert.ok(tail4.includes("KEEP_A"));
    assert.ok(tail4.includes("KEEP_B_CONT"));
    assert.ok(tail4.includes("KEEP_C_END"));

    // Phase 5: >40 KiB raw \r / \x1b[2K overwrites
    pty.writeInput(pane.id, "\n");
    await waitForMarker("PHASE_5_DONE");
    assertMatchesFullRing([2, 5, 80], "phase5-heavy-overwrites");
    const tail5 = pty.readTail(pane.id, 5);
    assert.ok(tail5.includes("BEFORE_PROGRESS"));
    assert.ok(tail5.includes("FINAL_PROGRESS"));
  });

  async function spawnNonProcBridge(t, { argv, psDelaySeconds = 0, trackStarted = false }) {
    const dir = await tempDirectory(t, "pty-nonproc");
    const psLog = join(dir, "ps.log");
    const psStarted = join(dir, "ps.started");
    const fakePs = join(dir, "ps");
    await writeFile(fakePs, [
      "#!/usr/bin/env python3",
      "import os, sys, time",
      'with open(os.environ["PS_LOG"], "a", encoding="utf-8") as f:',
      '    f.write(f"{os.getpid()} " + " ".join(sys.argv[1:]) + "\\n")',
      'if os.environ.get("PS_STARTED"):',
      '    with open(os.environ["PS_STARTED"], "w", encoding="utf-8") as f:',
      '        f.write("1")',
      'delay = float(os.environ.get("PS_DELAY_S", "0"))',
      "if delay > 0:",
      "    time.sleep(delay)",
      "args = sys.argv[1:]",
      'pids = [int(x) for x in args[args.index("-p") + 1].split(",") if x]',
      'fmt = args[args.index("-o") + 1]',
      "for pid in pids:",
      "    try:",
      '        comm = open(f"/proc/{pid}/comm", encoding="utf-8").read().strip()',
      "    except OSError:",
      "        continue",
      '    print(f"{pid} {comm}" if "pid=" in fmt else comm)',
    ].join("\n"), "utf8");
    await chmod(fakePs, 0o755);

    const ptyDir = join(dirname(fileURLToPath(import.meta.url)), "..", "server", "pty");
    const wrapper = [
      "import sys",
      `sys.path.insert(0, ${JSON.stringify(ptyDir)})`,
      "import pty_bridge",
      "pty_bridge.has_proc_fs = lambda: False",
      "pty_bridge.main()",
    ].join("\n");
    const cfg = JSON.stringify({ argv, cwd: dir, cols: 80, rows: 24 });
    const env = {
      ...process.env,
      PATH: `${dir}:${process.env.PATH ?? ""}`,
      PS_LOG: psLog,
      PS_DELAY_S: String(psDelaySeconds),
      ...(trackStarted ? { PS_STARTED: psStarted } : {}),
    };
    const child = spawn("python3", ["-B", "-u", "-c", wrapper, cfg], { env, stdio: ["pipe", "pipe", "pipe"] });
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        try { child.stdin.write('{"t":"k"}\n'); } catch {}
        child.kill("SIGKILL");
        await once(child, "exit").catch(() => {});
      }
    });

    const frames = [];
    const waiters = [];
    let buf = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buf += chunk;
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        frames.push(msg);
        for (let i = waiters.length - 1; i >= 0; i -= 1) {
          if (waiters[i].pred(msg)) {
            const [w] = waiters.splice(i, 1);
            clearTimeout(w.timer);
            w.resolve(msg);
          }
        }
      }
    });

    function waitForFrame(pred, timeoutMs = 4000) {
      const existing = frames.find(pred);
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        const entry = {
          pred,
          resolve,
          timer: setTimeout(() => {
            const idx = waiters.indexOf(entry);
            if (idx >= 0) waiters.splice(idx, 1);
            reject(new Error(`Timed out waiting for bridge frame after ${timeoutMs}ms`));
          }, timeoutMs),
        };
        waiters.push(entry);
      });
    }

    async function readPsInvocations() {
      try {
        const text = await readFile(psLog, "utf8");
        return text.trim().split("\n").filter(Boolean);
      } catch {
        return [];
      }
    }

    function sendInput(text) {
      child.stdin.write(`${JSON.stringify({ t: "i", d: Buffer.from(text, "utf8").toString("base64") })}\n`);
    }

    async function stop() {
      child.stdin.write('{"t":"k"}\n');
      await once(child, "exit");
    }

    return { child, frames, waitForFrame, readPsInvocations, sendInput, stop, psStarted };
  }

  it("skips redundant ps forks on idle ticks on non-/proc hosts", { timeout: 6000 }, async (t) => {
    const bridge = await spawnNonProcBridge(t, { argv: ["/bin/sleep", "30"] });
    const ready = await bridge.waitForFrame((m) => m.t === "ready");
    const firstFg = await bridge.waitForFrame((m) => m.t === "fg");
    assert.equal(firstFg.pgrp, ready.pid);
    assert.equal(firstFg.comm, "sleep");
    assert.equal(firstFg.shell, false);

    const initialCalls = await bridge.readPsInvocations();
    assert.equal(initialCalls.length, 1);
    assert.match(initialCalls[0], new RegExp(`-o pid=,comm= -p ${ready.pid}$`));

    // Wait across >2 probe intervals (0.45s each) on an idle pane and confirm zero extra ps forks.
    await new Promise((r) => setTimeout(r, 1100));
    const afterIdleCalls = await bridge.readPsInvocations();
    assert.equal(afterIdleCalls.length, 1);

    await bridge.stop();
  });

  it("emits accurate fg frames on pgrp changes and reaps timed-out ps probes on non-/proc hosts", { timeout: 8000 }, async (t) => {
    const syncDir = await tempDirectory(t, "pty-pgrp-sync");
    const reclaimFlag = join(syncDir, "reclaim");
    const controller = [
      "import os, signal, sys, time",
      "signal.signal(signal.SIGTTOU, signal.SIG_IGN)",
      "print('READY', flush=True)",
      "sys.stdin.readline()",
      "child = os.fork()",
      "if child == 0:",
      "    os.setpgid(0, 0)",
      "    os.execv('/bin/sleep', ['/bin/sleep', '30'])",
      "try:",
      "    os.setpgid(child, child)",
      "except OSError:",
      "    pass",
      "os.tcsetpgrp(0, child)",
      "print(f'CHILD={child}', flush=True)",
      `while not os.path.exists(${JSON.stringify(reclaimFlag)}):`,
      "    time.sleep(0.01)",
      "os.kill(child, signal.SIGKILL)",
      "os.waitpid(child, 0)",
      "os.tcsetpgrp(0, os.getpgrp())",
      "print('RECLAIMED', flush=True)",
      "time.sleep(30)",
    ].join("\n");

    const bridge = await spawnNonProcBridge(t, { argv: ["python3", "-c", controller] });
    const ready = await bridge.waitForFrame((m) => m.t === "ready");
    const initialFg = await bridge.waitForFrame((m) => m.t === "fg" && m.pgrp === ready.pid);
    assert.match(initialFg.comm, /^python/);
    assert.equal(initialFg.shell, false);

    let out = "";
    await bridge.waitForFrame((m) => {
      if (m.t === "o") out += Buffer.from(m.d, "base64").toString("utf8");
      return out.includes("READY");
    });

    bridge.sendInput("\n");
    await bridge.waitForFrame((m) => {
      if (m.t === "o") out += Buffer.from(m.d, "base64").toString("utf8");
      return /CHILD=\d+/.test(out);
    });
    const childPid = Number(out.match(/CHILD=(\d+)/)[1]);
    assert.ok(childPid > 1 && childPid !== ready.pid);

    const childFg = await bridge.waitForFrame((m) => m.t === "fg" && m.pgrp === childPid);
    assert.equal(childFg.comm, "sleep");
    assert.equal(childFg.shell, false);

    const calls = await bridge.readPsInvocations();
    assert.ok(calls.some((line) => line.includes(`-p ${childPid},${ready.pid}`)));

    await writeFile(reclaimFlag, "1", "utf8");
    const reclaimedFg = await bridge.waitForFrame(
      (m) => m.t === "fg" && m.pgrp === ready.pid && bridge.frames.indexOf(m) > bridge.frames.indexOf(childFg),
    );
    assert.match(reclaimedFg.comm, /^python/);
    await bridge.stop();

    // Verify a hung ps probe (>0.15s timeout) is killed and reaped without hanging bridge shutdown.
    const slowBridge = await spawnNonProcBridge(t, { argv: ["/bin/sleep", "30"], psDelaySeconds: 2.0, trackStarted: true });
    while (true) {
      try { await readFile(slowBridge.psStarted, "utf8"); break; } catch { await new Promise((r) => setTimeout(r, 10)); }
    }
    const slowCalls = await slowBridge.readPsInvocations();
    const psPid = Number(slowCalls[0].split(" ")[0]);
    assert.ok(psPid > 1);
    await new Promise((r) => setTimeout(r, 260));
    assert.throws(() => process.kill(psPid, 0), { code: "ESRCH" });
    await slowBridge.stop();
  });

  it("keeps master_fd I/O non-blocking during a slow 120ms ps probe on non-/proc hosts", { timeout: 6000 }, async (t) => {
    const echoProgram = [
      "import os, tty",
      "tty.setraw(0)",
      "os.write(1, b'ECHO_READY\\n')",
      "while True:",
      "    b = os.read(0, 64)",
      "    if not b: break",
      "    os.write(1, b)",
    ].join("\n");

    const bridge = await spawnNonProcBridge(t, {
      argv: ["python3", "-c", echoProgram],
      psDelaySeconds: 0.12,
      trackStarted: true,
    });

    // Wait until the 120ms ps subprocess has actually started.
    while (true) {
      try { await readFile(bridge.psStarted, "utf8"); break; } catch { await new Promise((r) => setTimeout(r, 5)); }
    }

    const t0 = performance.now();
    let echoed = "";
    const echoReceived = bridge.waitForFrame((m) => {
      if (m.t === "o") echoed += Buffer.from(m.d, "base64").toString("utf8");
      return echoed.includes("PING_NONBLOCK");
    });
    bridge.sendInput("PING_NONBLOCK");
    await echoReceived;
    const echoLatencyMs = performance.now() - t0;

    // Must be serviced immediately without waiting for the 120ms ps call to complete.
    assert.ok(echoLatencyMs < 80, `expected non-blocking echo latency < 80ms during 120ms ps, got ${echoLatencyMs.toFixed(1)}ms`);

    const fg = await bridge.waitForFrame((m) => m.t === "fg");
    assert.match(fg.comm, /^python/);
    await bridge.stop();
  });
});

function createFocusSpy(label) {
  let count = 0;
  return {
    label,
    get count() { return count; },
    focus() { count += 1; },
  };
}

function flushMicrotasks() {
  return new Promise((resolve) => queueMicrotask(resolve));
}

describe("Dialog, drawer, inline confirm, and focus primitives", () => {
  it("detects IME composition events accurately", () => {
    assert.equal(isImeComposingEvent({ isComposing: true }), true);
    assert.equal(isImeComposingEvent({ keyCode: 229 }), true);
    assert.equal(isImeComposingEvent({ isComposing: false, keyCode: 13 }), false);
    assert.equal(isImeComposingEvent(null), false);
    assert.equal(isImeComposingEvent(undefined), false);
  });

  it("schedules and restores focus in microtasks with fallback and guard support", async () => {
    const primary = createFocusSpy("primary");
    const fallback = createFocusSpy("fallback");

    scheduleFocus(() => primary, { fallback });
    assert.equal(primary.count, 0);
    await flushMicrotasks();
    assert.equal(primary.count, 1);
    assert.equal(fallback.count, 0);

    // Falls back when primary target is missing or throws.
    scheduleFocus(() => undefined, { fallback });
    await flushMicrotasks();
    assert.equal(fallback.count, 1);

    scheduleFocus(() => ({ focus() { throw new Error("unmounted"); } }), { fallback });
    await flushMicrotasks();
    assert.equal(fallback.count, 2);

    // Guard suppresses stale focus restoration.
    let stillValid = false;
    restoreFocus(primary, fallback, { shouldRestore: () => stillValid });
    await flushMicrotasks();
    assert.equal(primary.count, 1);
    assert.equal(fallback.count, 2);

    // Local focus-return controller captures once and clears after restore.
    const trigger = createFocusSpy("trigger");
    const controller = createFocusReturnController({ fallback });
    controller.capture(trigger);
    assert.equal(controller.peek(), trigger);
    controller.restore();
    assert.equal(controller.peek(), undefined);
    await flushMicrotasks();
    assert.equal(trigger.count, 1);

    // Subsequent restore without recapture falls back cleanly.
    controller.restore();
    await flushMicrotasks();
    assert.equal(fallback.count, 3);
  });

  it("enforces overlay stack Escape precedence, initial focus, and trigger focus return for ModalDialog", async (t) => {
    t.after(() => {
      resetOverlayStackForTests();
      clearFocusRegistryForTests();
    });
    resetOverlayStackForTests();
    clearFocusRegistryForTests();

    const escapeHandlers = [];
    const bindEscape = (handler) => {
      escapeHandlers.push(handler);
      return () => {
        const idx = escapeHandlers.indexOf(handler);
        if (idx !== -1) escapeHandlers.splice(idx, 1);
      };
    };
    const pressEscape = () => {
      for (const handler of [...escapeHandlers]) handler();
    };

    const triggerBtn = createFocusSpy("new-thread-trigger");
    const inputRef = createFocusSpy("new-thread-input");
    const composerFallback = createFocusSpy("composer");

    captureFocusReturn("new-thread", triggerBtn);
    assert.equal(resolveFocusReturnTarget("new-thread"), triggerBtn);

    let open = true;
    let cleanup;
    const dialog = createOverlayController({
      prefix: "modal-dialog",
      isOpen: () => open,
      onClose: () => {
        open = false;
        cleanup?.();
        cleanup = dialog.sync(false);
      },
      getInitialFocus: () => inputRef,
      getFocusScope: () => "new-thread",
      getFallbackFocus: () => composerFallback,
      bindEscape,
    });

    cleanup = dialog.sync(true);
    assert.equal(hasOpenOverlay(), true);
    assert.equal(isTopOverlay(dialog.overlayId), true);
    await flushMicrotasks();
    assert.equal(inputRef.count, 1);

    // Pressing Escape dismisses the dialog and restores focus to the captured trigger.
    pressEscape();
    assert.equal(open, false);
    assert.equal(hasOpenOverlay(), false);
    assert.equal(escapeHandlers.length, 0);
    await flushMicrotasks();
    assert.equal(triggerBtn.count, 1);
    assert.equal(composerFallback.count, 0);
  });

  it("handles nested Escape precedence (ProjectDialog sub-view and stacked overlays) without stealing focus", async (t) => {
    t.after(() => {
      resetOverlayStackForTests();
      clearFocusRegistryForTests();
    });
    resetOverlayStackForTests();
    clearFocusRegistryForTests();

    const escapeHandlers = [];
    const bindEscape = (handler) => {
      escapeHandlers.push(handler);
      return () => {
        const idx = escapeHandlers.indexOf(handler);
        if (idx !== -1) escapeHandlers.splice(idx, 1);
      };
    };
    const pressEscape = () => {
      for (const handler of [...escapeHandlers]) handler();
    };

    const projectTrigger = createFocusSpy("project-trigger");
    const browseBtn = createFocusSpy("browse-button");
    const nameInput = createFocusSpy("project-name-input");
    let dialogOpen = true;
    let inlineBrowserOpen = true;
    let dialogCleanup;

    const projectDialog = createOverlayController({
      prefix: "modal-dialog",
      isOpen: () => dialogOpen,
      onEscape: () => {
        if (inlineBrowserOpen) {
          inlineBrowserOpen = false;
          scheduleFocus(() => browseBtn);
          return true;
        }
        return false;
      },
      onClose: () => {
        dialogOpen = false;
        dialogCleanup?.();
        dialogCleanup = projectDialog.sync(false);
      },
      getInitialFocus: () => nameInput,
      getReturnFocus: () => projectTrigger,
      bindEscape,
    });

    dialogCleanup = projectDialog.sync(true);
    await flushMicrotasks();
    assert.equal(nameInput.count, 1);

    // Push a child overlay (e.g. CascadeMenu or InlineConfirm) above the dialog.
    const menuId = createOverlayId("cascade-menu");
    let menuClosed = false;
    pushOverlay(menuId);
    const unbindMenu = bindEscape(() => {
      if (!isTopOverlay(menuId)) return;
      menuClosed = true;
      unbindMenu();
      removeOverlay(menuId);
    });
    assert.equal(getTopOverlayId(), menuId);

    // 1st Escape closes only the topmost child overlay.
    pressEscape();
    assert.equal(menuClosed, true);
    assert.equal(inlineBrowserOpen, true);
    assert.equal(dialogOpen, true);

    // 2nd Escape closes the inline directory browser and returns focus to the browse button.
    pressEscape();
    assert.equal(inlineBrowserOpen, false);
    assert.equal(dialogOpen, true);
    await flushMicrotasks();
    assert.equal(browseBtn.count, 1);
    assert.equal(projectTrigger.count, 0);

    // 3rd Escape dismisses the ProjectDialog and returns focus to the original trigger.
    pressEscape();
    assert.equal(dialogOpen, false);
    await flushMicrotasks();
    assert.equal(projectTrigger.count, 1);
  });

  it("prevents closing overlay A from stealing focus when overlay B opens in the same transition", async (t) => {
    t.after(() => {
      resetOverlayStackForTests();
      clearFocusRegistryForTests();
    });
    resetOverlayStackForTests();
    clearFocusRegistryForTests();

    const triggerA = createFocusSpy("trigger-a");
    const inputB = createFocusSpy("input-b");
    let openA = true;
    let openB = false;
    let cleanupA;
    let cleanupB;

    const overlayA = createOverlayController({
      prefix: "modal-dialog",
      isOpen: () => openA,
      onClose: () => {},
      getReturnFocus: () => triggerA,
      bindEscape: () => () => {},
    });
    const overlayB = createOverlayController({
      prefix: "modal-dialog",
      isOpen: () => openB,
      onClose: () => {},
      getInitialFocus: () => inputB,
      bindEscape: () => () => {},
    });

    cleanupA = overlayA.sync(true);
    // Transition from A -> B synchronously (e.g. CommandPalette launching NewThreadDialog).
    openA = false;
    cleanupA?.();
    cleanupA = overlayA.sync(false);
    openB = true;
    cleanupB = overlayB.sync(true);

    await flushMicrotasks();
    assert.equal(triggerA.count, 0);
    assert.equal(inputB.count, 1);

    cleanupB?.();
  });

  it("restores ModalDrawer focus to header toggle button and falls back when unmounted", async (t) => {
    t.after(() => {
      resetOverlayStackForTests();
      clearFocusRegistryForTests();
    });
    resetOverlayStackForTests();
    clearFocusRegistryForTests();

    const sidebarToggle = createFocusSpy("sidebar-toggle");
    const drawerCloseBtn = createFocusSpy("drawer-close");
    const composer = createFocusSpy("composer");
    registerFocusTarget("sidebar-drawer", sidebarToggle);

    let drawerOpen = true;
    let cleanup;
    const drawer = createOverlayController({
      prefix: "modal-drawer",
      isOpen: () => drawerOpen,
      onClose: () => {
        drawerOpen = false;
        cleanup?.();
        cleanup = drawer.sync(false);
      },
      getInitialFocus: () => drawerCloseBtn,
      getFocusScope: () => "sidebar-drawer",
      getFallbackFocus: () => composer,
      bindEscape: () => () => {},
    });

    cleanup = drawer.sync(true);
    await flushMicrotasks();
    assert.equal(drawerCloseBtn.count, 1);

    drawer.handleEscape();
    await flushMicrotasks();
    assert.equal(sidebarToggle.count, 1);
    assert.equal(composer.count, 0);

    // If toggle unmounts before drawer closes, fallback receives focus.
    drawerOpen = true;
    cleanup = drawer.sync(true);
    registerFocusTarget("sidebar-drawer", undefined);
    drawer.handleEscape();
    await flushMicrotasks();
    assert.equal(composer.count, 1);
  });

  it("restores SettingsScreen focus to remounted Workbench trigger via requestPendingFocusReturn", async (t) => {
    t.after(() => {
      resetOverlayStackForTests();
      clearFocusRegistryForTests();
    });
    resetOverlayStackForTests();
    clearFocusRegistryForTests();

    const remountedSettingsBtn = createFocusSpy("remounted-settings-btn");
    const composerFallback = createFocusSpy("composer-fallback");

    // Settings closes before Workbench has remounted its trigger.
    requestPendingFocusReturn("settings", composerFallback);
    // Workbench mounts and registers the newly mounted Settings trigger synchronously.
    registerFocusTarget("settings", remountedSettingsBtn);
    await flushMicrotasks();
    assert.equal(remountedSettingsBtn.count, 1);
    assert.equal(composerFallback.count, 0);

    // When no trigger remounts, pending return falls back to composer.
    registerFocusTarget("settings", undefined);
    requestPendingFocusReturn("settings", composerFallback);
    await flushMicrotasks();
    assert.equal(composerFallback.count, 1);
  });

  it("enforces structural adoption of ModalDialog, ModalDrawer, and InlineConfirm across components", async () => {
    const repoRoot = fileURLToPath(new URL("..", import.meta.url));
    const readSrc = (rel) => readFile(join(repoRoot, rel), "utf8");

    // 1. Zero direct nsh/base Dialog imports in src/components/ or App.tsx.
    const dialogFiles = [
      "App.tsx",
      "src/components/Dialogs.tsx",
      "src/components/NewThreadDialog.tsx",
      "src/components/PendingBoardDialog.tsx",
      "src/components/ProjectDialog.tsx",
      "src/components/ShortcutsDialog.tsx",
      "src/components/CommandPalette.tsx",
      "src/components/QuickOpenDialog.tsx",
    ];
    for (const file of dialogFiles) {
      const content = await readSrc(file);
      assert.doesNotMatch(content, /import\s*\{[^}]*\bDialog\b[^}]*\}\s*from\s*["']nsh\/base["']/, `${file} must not import Dialog directly from nsh/base`);
    }

    // 2. All 8 modal dialogs use ModalDialog.
    for (const file of dialogFiles.slice(1)) {
      const content = await readSrc(file);
      assert.match(content, /<ModalDialog\b/, `${file} must render ModalDialog`);
    }

    // 3. Compact Sidebar and Inspector overlays in App.tsx use ModalDrawer.
    const appSource = await readSrc("App.tsx");
    assert.match(appSource, /<ModalDrawer[\s\S]*side="left"/);
    assert.match(appSource, /<ModalDrawer[\s\S]*side="right"/);

    // 4. All 3 inline destructive confirmations use InlineConfirm.
    for (const file of [
      "src/components/settings/SuperAgentSettings.tsx",
      "src/components/settings/IntegrationsSettings.tsx",
      "src/components/settings/SecuritySettings.tsx",
    ]) {
      const content = await readSrc(file);
      assert.match(content, /<InlineConfirm\b/, `${file} must use InlineConfirm`);
    }

    // 5. Shared PopoverSurface primitive is exported and adopted by ComposerConfigTrigger,
    //    and CascadeMenu uses createOverlayController + focus-generation guard.
    const [uiIndexSrc, popoverSrc, composerSrc, menuSrc] = await Promise.all([
      readSrc("src/ui/index.ts"),
      readSrc("src/ui/popover.tsx"),
      readSrc("src/components/Composer.tsx"),
      readSrc("src/ui/menu.tsx"),
    ]);
    assert.match(uiIndexSrc, /export\s*\{[\s\S]*\bPopoverSurface\b[\s\S]*\}\s*from\s*"\.\/popover"/);
    assert.match(popoverSrc, /createOverlayController\(/);
    assert.match(popoverSrc, /keymap\.bind\("escape",\s*handler,\s*\{\s*when:\s*"always",\s*overFocused:\s*true\s*\}\)/);
    assert.match(popoverSrc, /role="dialog"/);
    assert.match(composerSrc, /<PopoverSurface\b/);
    assert.doesNotMatch(composerSrc, /<Overlay\b/, "Composer.tsx must use PopoverSurface instead of raw Overlay");
    assert.doesNotMatch(composerSrc, /queueMicrotask\(\(\)\s*=>\s*triggerRef\?\.focus\(\)\)/, "Composer.tsx must not unconditionally restore triggerRef focus");
    assert.match(composerSrc, /initialFocusRef=\{\(\)\s*=>\s*primaryModelActionRef\}/);
    assert.match(composerSrc, /close\(\{\s*skipFocusReturn:\s*true\s*\}\);\s*openSettings\("provider"\)/);
    assert.match(composerSrc, /close\(\{\s*skipFocusReturn:\s*true\s*\}\);\s*openReview\("info"\)/);
    assert.match(composerSrc, /close\(\{\s*skipFocusReturn:\s*true\s*\}\);\s*void backgroundSubmitAndNew\(\)/);
    assert.match(menuSrc, /createOverlayController\(/);
    assert.match(menuSrc, /getFocusGeneration\(\)/);
    assert.doesNotMatch(menuSrc, /queueMicrotask\(\(\)\s*=>\s*triggerRef\?\.focus\(\)\)/, "CascadeMenu must not unconditionally restore triggerRef focus");
  });

  it("suppresses stale restoreFocus when focus generation advances via scheduleFocus or claimFocusGeneration", async (t) => {
    t.after(() => {
      resetOverlayStackForTests();
      clearFocusRegistryForTests();
      resetFocusGenerationForTests();
    });
    resetOverlayStackForTests();
    clearFocusRegistryForTests();
    resetFocusGenerationForTests();

    assert.equal(getFocusGeneration(), 0);
    const trigger = createFocusSpy("trigger");
    const destination = createFocusSpy("destination");
    const fallback = createFocusSpy("fallback");

    // Unchanged generation allows restoreFocus to run.
    restoreFocus(trigger, fallback);
    await flushMicrotasks();
    assert.equal(trigger.count, 1);
    assert.equal(fallback.count, 0);

    // Calling scheduleFocus before microtask flushes increments generation and cancels restoreFocus.
    const genBefore = getFocusGeneration();
    restoreFocus(trigger, fallback, { expectedGeneration: genBefore });
    scheduleFocus(() => destination);
    assert.equal(getFocusGeneration(), genBefore + 1);
    await flushMicrotasks();
    assert.equal(trigger.count, 1);
    assert.equal(fallback.count, 0);
    assert.equal(destination.count, 1);

    // Explicit claimFocusGeneration also cancels a pending restoreFocus.
    const genBeforeClaim = getFocusGeneration();
    restoreFocus(trigger, fallback, { expectedGeneration: genBeforeClaim });
    assert.equal(claimFocusGeneration(), genBeforeClaim + 1);
    await flushMicrotasks();
    assert.equal(trigger.count, 1);
    assert.equal(fallback.count, 0);
  });

  it("handles CascadeMenu close-vs-handoff for Escape, in-place toggles, dialogs, and Settings", async (t) => {
    t.after(() => {
      resetOverlayStackForTests();
      clearFocusRegistryForTests();
      resetFocusGenerationForTests();
    });
    resetOverlayStackForTests();
    clearFocusRegistryForTests();
    resetFocusGenerationForTests();

    const escapeHandlers = [];
    const bindEscape = (handler) => {
      escapeHandlers.push(handler);
      return () => {
        const idx = escapeHandlers.indexOf(handler);
        if (idx !== -1) escapeHandlers.splice(idx, 1);
      };
    };
    const pressEscape = () => {
      for (const handler of [...escapeHandlers]) handler();
    };

    const menuTrigger = createFocusSpy("menu-trigger");
    const dialogInput = createFocusSpy("dialog-input");
    const settingsBackBtn = createFocusSpy("settings-back-btn");

    let menuOpen = false;
    let menuCleanup;
    const menu = createOverlayController({
      prefix: "cascade-menu",
      isOpen: () => menuOpen,
      onClose: () => {
        menuOpen = false;
        menuCleanup?.();
        menuCleanup = menu.sync(false);
      },
      getReturnFocus: () => menuTrigger,
      bindEscape,
    });

    const openMenu = () => {
      menuOpen = true;
      menuCleanup = menu.sync(true);
    };

    const selectMenuItem = (onSelect) => {
      const expectedGeneration = getFocusGeneration();
      menu.close({ expectedGeneration });
      onSelect?.();
    };

    // 1. Pressing Escape dismisses menu and restores focus to trigger.
    openMenu();
    assert.equal(isTopOverlay(menu.overlayId), true);
    pressEscape();
    assert.equal(menuOpen, false);
    await flushMicrotasks();
    assert.equal(menuTrigger.count, 1);

    // 2. Selecting an in-place toggle (e.g. theme or permission mode) restores focus to trigger.
    let theme = "light";
    openMenu();
    selectMenuItem(() => {
      theme = "dark";
    });
    assert.equal(theme, "dark");
    assert.equal(menuOpen, false);
    await flushMicrotasks();
    assert.equal(menuTrigger.count, 2);

    // 3. Selecting a dialog-opening item hands off focus to the dialog without returning to trigger.
    let dialogOpen = false;
    let dialogCleanup;
    const dialog = createOverlayController({
      prefix: "modal-dialog",
      isOpen: () => dialogOpen,
      onClose: () => {
        dialogOpen = false;
        dialogCleanup?.();
        dialogCleanup = dialog.sync(false);
      },
      getInitialFocus: () => dialogInput,
      getReturnFocus: () => menuTrigger,
      bindEscape,
    });

    openMenu();
    selectMenuItem(() => {
      dialogOpen = true;
      dialogCleanup = dialog.sync(true);
    });
    assert.equal(menuOpen, false);
    assert.equal(isTopOverlay(dialog.overlayId), true);
    await flushMicrotasks();
    assert.equal(dialogInput.count, 1);
    assert.equal(menuTrigger.count, 2);
    dialogCleanup?.();
    dialogOpen = false;
    dialog.sync(false);
    await flushMicrotasks();
    assert.equal(menuTrigger.count, 3);

    // 4. Selecting a Settings item (scheduleFocus on mount without overlayStack) keeps focus on Settings back button.
    openMenu();
    selectMenuItem(() => {
      scheduleFocus(() => settingsBackBtn);
    });
    assert.equal(menuOpen, false);
    assert.equal(hasOpenOverlay(), false);
    await flushMicrotasks();
    assert.equal(settingsBackBtn.count, 1);
    assert.equal(menuTrigger.count, 3);
  });

  it("enforces PopoverSurface initial focus, fallback container focus, Escape precedence, and skipFocusReturn", async (t) => {
    t.after(() => {
      resetOverlayStackForTests();
      clearFocusRegistryForTests();
      resetFocusGenerationForTests();
    });
    resetOverlayStackForTests();
    clearFocusRegistryForTests();
    resetFocusGenerationForTests();

    const escapeHandlers = [];
    const bindEscape = (handler) => {
      escapeHandlers.push(handler);
      return () => {
        const idx = escapeHandlers.indexOf(handler);
        if (idx !== -1) escapeHandlers.splice(idx, 1);
      };
    };
    const pressEscape = () => {
      for (const handler of [...escapeHandlers]) handler();
    };

    const configTrigger = createFocusSpy("config-trigger");
    const primaryModelBtn = createFocusSpy("primary-model-btn");
    const dialogContainer = createFocusSpy("popover-dialog-container");

    let primaryRef = primaryModelBtn;
    let popoverOpen = false;
    let popoverCleanup;
    const popover = createOverlayController({
      prefix: "popover-surface",
      isOpen: () => popoverOpen,
      onClose: () => {
        popoverOpen = false;
        popoverCleanup?.();
        popoverCleanup = popover.sync(false);
      },
      getInitialFocus: () => primaryRef ?? dialogContainer,
      getReturnFocus: () => configTrigger,
      bindEscape,
    });

    // 1. Opening moves initial focus to primaryModelBtn and registers on overlayStack.
    popoverOpen = true;
    popoverCleanup = popover.sync(true);
    assert.equal(hasOpenOverlay(), true);
    assert.equal(isTopOverlay(popover.overlayId), true);
    await flushMicrotasks();
    assert.equal(primaryModelBtn.count, 1);
    assert.equal(dialogContainer.count, 0);

    // 2. When a child overlay is stacked above PopoverSurface, Escape closes only the topmost overlay first.
    const nestedMenuId = createOverlayId("cascade-menu");
    let nestedClosed = false;
    pushOverlay(nestedMenuId);
    const unbindNested = bindEscape(() => {
      if (!isTopOverlay(nestedMenuId)) return;
      nestedClosed = true;
      unbindNested();
      removeOverlay(nestedMenuId);
    });

    pressEscape();
    assert.equal(nestedClosed, true);
    assert.equal(popoverOpen, true);
    assert.equal(isTopOverlay(popover.overlayId), true);

    // Next Escape closes PopoverSurface and returns focus to configTrigger.
    pressEscape();
    assert.equal(popoverOpen, false);
    assert.equal(hasOpenOverlay(), false);
    await flushMicrotasks();
    assert.equal(configTrigger.count, 1);

    // 3. When primaryModelBtn is absent, initial focus falls back to the role="dialog" container.
    primaryRef = undefined;
    popoverOpen = true;
    popoverCleanup = popover.sync(true);
    await flushMicrotasks();
    assert.equal(dialogContainer.count, 1);

    // 4. Closing with skipFocusReturn suppresses trigger focus restoration (e.g. openReview / backgroundSubmitAndNew).
    popover.close({ skipFocusReturn: true });
    assert.equal(popoverOpen, false);
    await flushMicrotasks();
    assert.equal(configTrigger.count, 1);
  });

  it("applies zh-CN document language across reachable documents and safely no-ops without DOM", () => {
    const childDoc = { documentElement: { lang: "" } };
    const parentDoc = { documentElement: { lang: "" } };
    assert.equal(
      applyDocumentLanguage("zh-CN", {
        window: { document: childDoc, parent: { document: parentDoc } },
        document: childDoc,
      }),
      true,
    );
    assert.equal(childDoc.documentElement.lang, "zh-CN");
    assert.equal(parentDoc.documentElement.lang, "zh-CN");

    // Gracefully ignores cross-origin parent access errors and still updates own document.
    const directDoc = { documentElement: { lang: "" } };
    const restrictedParent = {
      get document() {
        throw new Error("SecurityError");
      },
    };
    assert.equal(
      applyDocumentLanguage("zh-CN", {
        window: { document: directDoc, parent: restrictedParent },
      }),
      true,
    );
    assert.equal(directDoc.documentElement.lang, "zh-CN");

    // Non-DOM/native runtime safely returns false.
    assert.equal(applyDocumentLanguage("zh-CN", {}), false);
    assert.equal(applyDocumentLanguage("zh-CN", undefined), false);
  });

  it("focuses main landmark with tabindex=-1 on web DOM and falls back to ViewRef", () => {
    const attrs = new Map();
    let domFocused = 0;
    const mainEl = {
      getAttribute(name) {
        return attrs.has(name) ? attrs.get(name) : null;
      },
      setAttribute(name, value) {
        attrs.set(name, value);
      },
      focus() {
        domFocused += 1;
      },
    };
    const mockDoc = {
      querySelector(selector) {
        return selector === '[data-testid="workbench-main"]' ? mainEl : null;
      },
    };
    const fallbackRef = createFocusSpy("main-ref");

    assert.equal(focusLandmarkTarget(fallbackRef, "workbench-main", { document: mockDoc }), true);
    assert.equal(attrs.get("tabindex"), "-1");
    assert.equal(domFocused, 1);
    assert.equal(fallbackRef.count, 0);

    // Falls back to ViewRef when DOM element is unavailable.
    assert.equal(focusLandmarkTarget(fallbackRef, "workbench-main", {}), true);
    assert.equal(fallbackRef.count, 1);
  });

  it("enforces page language, non-nested landmarks, skip link, and Heading primitive adoption (WCAG 3.1.1 / 1.3.1 / 2.4.1)", async () => {
    const repoRoot = fileURLToPath(new URL("..", import.meta.url));
    const readSrc = (rel) => readFile(join(repoRoot, rel), "utf8");

    // 1. Heading primitive wraps NSH Text with role="header" and accessibilityLevel, exported from src/ui/index.ts.
    const headingSrc = await readSrc("src/ui/heading.tsx");
    assert.match(headingSrc, /role="header"/);
    assert.match(headingSrc, /accessibilityLevel=\{level\(\)\}/);
    assert.match(headingSrc, /textClasses\.heading/);
    assert.match(headingSrc, /textClasses\.subheading/);
    assert.match(headingSrc, /textClasses\.title/);

    const uiIndexSrc = await readSrc("src/ui/index.ts");
    assert.match(uiIndexSrc, /export\s*\{[\s\S]*\bHeading\b[\s\S]*\}\s*from\s*"\.\/heading"/);

    // 2. App.tsx initializes zh-CN document language, renders skip-to-main control, and keeps CenterHeader outside role="main".
    const appSrc = await readSrc("App.tsx");
    assert.match(appSrc, /applyDocumentLanguage\("zh-CN"\)/);
    assert.match(appSrc, /跳转到主内容/);
    assert.match(appSrc, /sr-only\s+focus:not-sr-only/);
    assert.match(appSrc, /focusLandmarkTarget\(/);
    assert.match(appSrc, /<CenterHeader\s*\/>\s*<View[\s\S]*?role="main"/);

    // 3. Top-level views expose main, banner, and navigation landmarks.
    const centerHeaderSrc = await readSrc("src/components/CenterHeader.tsx");
    assert.match(centerHeaderSrc, /role="banner"/);

    const pairingSrc = await readSrc("src/components/PairingScreen.tsx");
    assert.match(pairingSrc, /role="main"/);

    const settingsSrc = await readSrc("src/components/Settings.tsx");
    assert.match(settingsSrc, /role="navigation"/);
    assert.match(settingsSrc, /role="banner"/);
    assert.match(settingsSrc, /role="main"/);

    const sidebarSrc = await readSrc("src/components/Sidebar.tsx");
    assert.match(sidebarSrc, /role="navigation"/);

    // 4. Shared primitives, screens, settings panels, and modal dialogs adopt Heading and omit plain heading Text.
    const headingAdopters = [
      "src/ui/card.tsx",
      "src/ui/empty-state.tsx",
      "src/components/settings/SettingsControls.tsx",
      "src/components/PairingScreen.tsx",
      "src/components/Settings.tsx",
      "src/components/CenterHeader.tsx",
      "src/components/Inspector.tsx",
      "src/components/Transcript.tsx",
      "src/components/settings/SecuritySettings.tsx",
      "src/components/settings/SuperAgentSettings.tsx",
      "src/components/settings/ProviderSettings.tsx",
      "src/components/settings/IntegrationsSettings.tsx",
      "src/components/Dialogs.tsx",
      "src/components/NewThreadDialog.tsx",
      "src/components/ProjectDialog.tsx",
      "src/components/PendingBoardDialog.tsx",
      "src/components/ShortcutsDialog.tsx",
    ];
    for (const file of headingAdopters) {
      const content = await readSrc(file);
      assert.match(content, /<Heading\b/, `${file} must adopt shared Heading primitive`);
      assert.doesNotMatch(
        content,
        /<Text[^>]*textClasses\.(heading|subheading|title)\b/,
        `${file} must not render visual headings as plain Text`,
      );
    }
  });

  it("builds focus-visible, focus-within, and splitter focus classes with reduced-motion guards (WCAG 2.4.7)", () => {
    const hasTokens = (cls, expected) => {
      const tokens = new Set(cls.split(/\s+/).filter(Boolean));
      for (const token of expected) {
        assert.ok(tokens.has(token), `expected token "${token}" in "${cls}"`);
      }
      return tokens;
    };

    // 1. Default and inset Input class builders.
    const defaultInput = buildInputClass({ extraClass: "min-w-0 flex-1" });
    hasTokens(defaultInput, [
      "focus-visible:outline-2",
      "focus-visible:outline-ring",
      "focus-visible:outline-offset-2",
      "motion-reduce:transition-none",
      "border-input",
      "bg-background",
      "min-w-0",
      "flex-1",
    ]);
    assert.ok(defaultInput.includes(FOCUS_RING_CLASS));

    const insetInvalidInput = buildInputClass({ invalid: true, insetFocus: true });
    const insetTokens = hasTokens(insetInvalidInput, [
      "focus-visible:outline-2",
      "focus-visible:outline-ring",
      "focus-visible:-outline-offset-2",
      "border-danger",
      "motion-reduce:transition-none",
    ]);
    assert.ok(!insetTokens.has("focus-visible:outline-offset-2"), "inset focus ring must not emit conflicting positive outline-offset-2");
    assert.ok(insetInvalidInput.includes(FOCUS_INSET_RING_CLASS));

    const readonlyInput = buildInputClass({ readonly: true });
    hasTokens(readonlyInput, [
      "border-border-subtle",
      "bg-control-disabled",
      "text-control-disabled-foreground",
      "focus-visible:outline-2",
      "focus-visible:outline-ring",
    ]);

    // 2. Composite SearchInput outer container and inner field builders.
    const defaultSearch = buildSearchInputContainerClass({ extraClass: "px-3" });
    hasTokens(defaultSearch, [
      "flex-row",
      "items-center",
      "focus-within:outline-2",
      "focus-within:outline-ring",
      "focus-within:outline-offset-2",
      "motion-reduce:transition-none",
      "px-3",
    ]);
    assert.ok(defaultSearch.includes(FOCUS_WITHIN_RING_CLASS));

    const insetSearch = buildSearchInputContainerClass({ insetFocus: true });
    const insetSearchTokens = hasTokens(insetSearch, [
      "focus-within:outline-2",
      "focus-within:outline-ring",
      "focus-within:-outline-offset-2",
      "motion-reduce:transition-none",
    ]);
    assert.ok(!insetSearchTokens.has("focus-within:outline-offset-2"), "inset search ring must not emit conflicting positive outline-offset-2");
    assert.ok(insetSearch.includes(FOCUS_WITHIN_INSET_RING_CLASS));

    const borderedSearch = buildSearchInputContainerClass({ bordered: true, extraClass: "px-2.5" });
    hasTokens(borderedSearch, ["flex-row", "items-center", "border", "border-input", "px-2.5"]);

    const implicitBorderedSearch = buildSearchInputContainerClass({ extraClass: "border px-2.5" });
    hasTokens(implicitBorderedSearch, ["border", "border-input", "px-2.5"]);

    const dividerSearch = buildSearchInputContainerClass({ extraClass: "border-b border-border-subtle px-4" });
    const dividerSearchTokens = hasTokens(dividerSearch, ["border-b", "border-border-subtle", "px-4"]);
    assert.ok(!dividerSearchTokens.has("border-input"), "bottom-divider SearchInput must not add border-input");

    const searchField = buildSearchInputFieldClass("font-mono text-[12px]");
    hasTokens(searchField, ["min-w-0", "flex-1", "bg-transparent", "font-mono", "text-[12px]"]);

    // 3. OptionSelect search field builder uses inset focus-visible ring.
    const selectSearch = buildSelectSearchClass();
    const selectSearchTokens = hasTokens(selectSearch, [
      "focus-visible:outline-2",
      "focus-visible:outline-ring",
      "focus-visible:-outline-offset-2",
      "motion-reduce:transition-none",
    ]);
    assert.ok(!selectSearchTokens.has("focus-visible:outline-offset-2"));

    // 4. ResizablePanelGroup / SplitPanelGroup splitter handle and thumb builders.
    const handle = buildResizeHandleClass();
    hasTokens(handle, [
      "bg-border-subtle",
      "group-hover:bg-border-strong",
      "group-active:bg-primary",
      "focus-visible:bg-ring",
      "focus-visible:outline-2",
      "focus-visible:outline-ring",
      "focus-visible:outline-offset-2",
      "motion-reduce:transition-none",
    ]);

    const terminalHandle = buildResizeHandleClass({ tone: "terminal", extraClass: "z-10" });
    hasTokens(terminalHandle, [
      "bg-terminal-border",
      "group-hover:bg-terminal-muted",
      "group-active:bg-primary",
      "focus-visible:bg-ring",
      "focus-visible:outline-2",
      "focus-visible:outline-ring",
      "focus-visible:outline-offset-2",
      "motion-reduce:transition-none",
      "z-10",
    ]);

    const thumb = buildResizeHandleThumbClass();
    const horizontalThumbTokens = hasTokens(thumb, [
      "h-6",
      "w-[3px]",
      "rounded-full",
      "bg-muted-foreground",
      "opacity-0",
      "group-hover:opacity-40",
      "group-focus-visible:opacity-100",
      "motion-reduce:transition-none",
    ]);
    assert.ok(!horizontalThumbTokens.has("w-6"), "horizontal thumb must not emit vertical width token w-6");

    const verticalThumb = buildResizeHandleThumbClass({ axis: "vertical" });
    const verticalThumbTokens = hasTokens(verticalThumb, [
      "w-6",
      "h-[3px]",
      "rounded-full",
      "bg-muted-foreground",
      "opacity-0",
      "group-hover:opacity-40",
      "group-focus-visible:opacity-100",
      "motion-reduce:transition-none",
    ]);
    assert.ok(!verticalThumbTokens.has("h-6"), "vertical thumb must not emit horizontal height token h-6");

    const terminalVerticalThumb = buildResizeHandleThumbClass({ axis: "vertical", tone: "terminal" });
    hasTokens(terminalVerticalThumb, [
      "w-6",
      "h-[3px]",
      "bg-terminal-muted",
      "group-focus-visible:opacity-100",
      "motion-reduce:transition-none",
    ]);

    // Backwards-compatible string extraClass argument still works.
    hasTokens(buildResizeHandleClass("custom-track"), ["bg-border-subtle", "custom-track"]);
    hasTokens(buildResizeHandleThumbClass("custom-thumb"), ["h-6", "w-[3px]", "custom-thumb"]);
  });

  it("enforces adoption of shared Input, SearchInput, OptionSelect search focus, and splitter focus tokens", async () => {
    const repoRoot = fileURLToPath(new URL("..", import.meta.url));
    const readSrc = (rel) => readFile(join(repoRoot, rel), "utf8");

    // 1. src/ui/input.tsx exports Input & SearchInput and src/ui/index.ts re-exports them.
    const inputPrimitiveSrc = await readSrc("src/ui/input.tsx");
    assert.match(inputPrimitiveSrc, /export function Input\b/);
    assert.match(inputPrimitiveSrc, /export function SearchInput\b/);
    assert.match(inputPrimitiveSrc, /buildInputClass/);
    assert.match(inputPrimitiveSrc, /buildSearchInputContainerClass/);

    const uiIndexSrc = await readSrc("src/ui/index.ts");
    assert.match(uiIndexSrc, /export\s*\{[^}]*\bInput\b[^}]*\bSearchInput\b[^}]*\}\s*from\s*"\.\/input"/);

    // 2. Theme exports shared focus-within and resize handle tokens.
    const themeSrc = await readSrc("src/theme.ts");
    assert.match(themeSrc, /export const focusWithinRingClass\b/);
    assert.match(themeSrc, /export const focusWithinInsetRingClass\b/);
    assert.match(themeSrc, /export const resizeHandleClass\s*=\s*buildResizeHandleClass\(\)/);
    assert.match(themeSrc, /export const resizeHandleThumbClass\s*=\s*buildResizeHandleThumbClass\(\)/);

    // 3. OptionSelect searchClass uses inset focus-visible ring builder.
    const selectSrc = await readSrc("src/ui/select.tsx");
    assert.match(selectSrc, /searchClass=\{buildSelectSearchClass\(\)\}/);

    // 4. All five composite search bars adopt SearchInput from src/ui/index.ts.
    const searchAdopters = [
      { file: "src/components/Sidebar.tsx", inset: false },
      { file: "src/components/CommandPalette.tsx", inset: true },
      { file: "src/components/QuickOpenDialog.tsx", inset: true },
      { file: "src/components/Transcript.tsx", inset: false },
      { file: "src/components/review/FilesTab.tsx", inset: true },
    ];
    for (const { file, inset } of searchAdopters) {
      const content = await readSrc(file);
      assert.doesNotMatch(
        content,
        /import\s*\{[^}]*\bInput\b[^}]*\}\s*from\s*["']nsh\/base["']/,
        `${file} must not import Input directly from nsh/base`,
      );
      assert.match(content, /import\s*\{[^}]*\bSearchInput\b[^}]*\}\s*from\s*["']\.\.\/(?:\.\.\/)?ui["']/, `${file} must import SearchInput from src/ui`);
      assert.match(content, /<SearchInput\b/, `${file} must render SearchInput`);
      if (inset) {
        assert.match(content, /<SearchInput[\s\S]*?\binsetFocus\b/, `${file} must pass insetFocus inside overflow-hidden ancestor`);
      }
    }

    // 5. Review form inputs adopt shared Input / FormInput primitives from src/ui/index.ts.
    const changesTabSrc = await readSrc("src/components/review/ChangesTab.tsx");
    assert.doesNotMatch(
      changesTabSrc,
      /import\s*\{[^}]*\bInput\b[^}]*\}\s*from\s*["']nsh\/base["']/,
      "src/components/review/ChangesTab.tsx must not import Input directly from nsh/base",
    );
    assert.match(
      changesTabSrc,
      /import\s*\{[^}]*\bFormInput\b[^}]*\}\s*from\s*["']\.\.\/\.\.\/ui["']/,
      "src/components/review/ChangesTab.tsx must import FormInput from src/ui",
    );
    assert.match(changesTabSrc, /<FormInput\b/, "src/components/review/ChangesTab.tsx must render shared FormInput");

    const agentsTabSrc = await readSrc("src/components/review/AgentsTab.tsx");
    assert.doesNotMatch(
      agentsTabSrc,
      /import\s*\{[^}]*\bInput\b[^}]*\}\s*from\s*["']nsh\/base["']/,
      "src/components/review/AgentsTab.tsx must not import Input directly from nsh/base",
    );
    assert.match(
      agentsTabSrc,
      /import\s*\{[^}]*\bInput\b[^}]*\}\s*from\s*["']\.\.\/\.\.\/ui["']/,
      "src/components/review/AgentsTab.tsx must import Input from src/ui",
    );
    assert.match(agentsTabSrc, /<Input\b/, "src/components/review/AgentsTab.tsx must render shared Input");

    // 6. SplitPanelGroup primitive exists, is re-exported from src/ui/index.ts, and is adopted by all 5 splitter sites.
    const splitPrimitiveSrc = await readSrc("src/ui/split-panel-group.tsx");
    assert.match(splitPrimitiveSrc, /export function SplitPanelGroup\b/);
    assert.match(splitPrimitiveSrc, /buildResizeHandleClass/);
    assert.match(splitPrimitiveSrc, /buildResizeHandleThumbClass/);
    assert.match(uiIndexSrc, /export\s*\{[^}]*\bSplitPanelGroup\b[^}]*\}\s*from\s*"\.\/split-panel-group"/);

    const formFieldSrc = await readSrc("src/ui/form-field.tsx");
    assert.match(formFieldSrc, /\bheaderAction\?:/, "FormFieldProps must support optional headerAction slot");

    const appSrc = await readSrc("App.tsx");
    assert.equal(
      (appSrc.match(/<SplitPanelGroup\b/g) ?? []).length,
      3,
      "App.tsx must render all 3 split-pane groups via SplitPanelGroup",
    );

    const filesTabSrc = await readSrc("src/components/review/FilesTab.tsx");
    assert.equal(
      (filesTabSrc.match(/<SplitPanelGroup\b/g) ?? []).length,
      1,
      "FilesTab.tsx must render its vertical splitter via SplitPanelGroup",
    );

    const terminalDockSrc = await readSrc("src/components/terminal/TerminalDock.tsx");
    assert.equal(
      (terminalDockSrc.match(/<SplitPanelGroup\b/g) ?? []).length,
      1,
      "TerminalDock.tsx must render its terminal splitter via SplitPanelGroup",
    );
    assert.match(
      terminalDockSrc,
      /<SplitPanelGroup[\s\S]*?axis=\{paneSplitAxis\(\)\}[\s\S]*?tone="terminal"/,
      "TerminalDock.tsx SplitPanelGroup must pass dynamic paneSplitAxis() and tone='terminal'",
    );

    // 7. Dialog and terminal inputs adopt FormField / FormInput / shared Input with per-field ARIA wiring.
    const projectDialogSrc = await readSrc("src/components/ProjectDialog.tsx");
    assert.equal(
      (projectDialogSrc.match(/<FormField\b/g) ?? []).length,
      5,
      "ProjectDialog.tsx must wrap all 5 inputs in FormField",
    );
    assert.equal(
      (projectDialogSrc.match(/<FormInput\b/g) ?? []).length,
      5,
      "ProjectDialog.tsx must render all 5 inputs via FormInput",
    );
    assert.match(projectDialogSrc, /error=\{fieldErrors\(\)\.name\}/);
    assert.match(projectDialogSrc, /error=\{fieldErrors\(\)\.projectId\}/);
    assert.match(projectDialogSrc, /error=\{fieldErrors\(\)\.primaryWorkspace\}/);
    assert.match(projectDialogSrc, /error=\{fieldErrors\(\)\.additionalFolder\}/);
    assert.match(projectDialogSrc, /invalid=\{field\.invalid\(\)\}/);
    assert.match(projectDialogSrc, /labelledBy=\{field\.labelId\}/);
    assert.match(projectDialogSrc, /describedBy=\{field\.describedBy\(\)\}/);
    assert.match(projectDialogSrc, /headerAction=\{/);

    const newThreadDialogSrc = await readSrc("src/components/NewThreadDialog.tsx");
    assert.equal(
      (newThreadDialogSrc.match(/<FormField\b/g) ?? []).length,
      4,
      "NewThreadDialog.tsx must wrap all 4 inputs in FormField",
    );
    assert.equal(
      (newThreadDialogSrc.match(/<FormInput\b/g) ?? []).length,
      4,
      "NewThreadDialog.tsx must render all 4 inputs via FormInput",
    );
    assert.match(
      newThreadDialogSrc,
      /<FormField[^>]*label="远程执行命令"[\s\S]*?value=\{remoteCommand\(\)\}/,
      "NewThreadDialog.tsx must render a persistent visible label for remoteCommand",
    );
    assert.match(
      newThreadDialogSrc,
      /<FormInput[\s\S]*?\bmultiline\b[\s\S]*?value=\{initialPrompt\(\)\}/,
      "NewThreadDialog.tsx must preserve multiline FormInput for initialPrompt",
    );

    const dialogsSrc = await readSrc("src/components/Dialogs.tsx");
    assert.match(
      dialogsSrc,
      /<FormField[\s\S]*?label="线程名称"[\s\S]*?error=\{localError\(\)\}/,
      "RenameThreadDialog must wrap its input in FormField with visible label and error linking",
    );
    assert.match(
      dialogsSrc,
      /<FormInput[\s\S]*?invalid=\{field\.invalid\(\)\}[\s\S]*?labelledBy=\{field\.labelId\}[\s\S]*?describedBy=\{field\.describedBy\(\)\}/,
      "RenameThreadDialog FormInput must wire invalid, labelledBy, and describedBy",
    );

    const terminalPaneSrc = await readSrc("src/components/terminal/TerminalPane.tsx");
    assert.match(
      terminalPaneSrc,
      /import\s*\{[^}]*\bInput\b[^}]*\}\s*from\s*["']\.\.\/\.\.\/ui(?:\/input)?["']/,
      "TerminalPane.tsx must import shared Input from src/ui/input.tsx",
    );
    assert.match(
      terminalPaneSrc,
      /<Input[\s\S]*?border-terminal-muted[\s\S]*?bg-terminal-bg[\s\S]*?text-terminal-fg/,
      "TerminalPane.tsx must preserve AA-contrast terminal surface colors on shared Input",
    );

    // 8. AgentsTab terminal pane selector BaseButton includes focus ring, motion guard, hover state, and responsive min-height.
    assert.match(
      agentsTabSrc,
      /<BaseButton[\s\S]*?onPress=\{\(\) => focusPane\(pane\(\)\.id, "split"\)\}[\s\S]*?rounded-\(--radius\)[\s\S]*?min-h-8[\s\S]*?min-h-9[\s\S]*?hover:bg-surface-hover[\s\S]*?\$\{motionClasses\.color\}[\s\S]*?\$\{focusRingClass\}/,
      "AgentsTab.tsx terminal pane selector must include rounded corners, responsive min-height, hover feedback, motionClasses.color, and focusRingClass",
    );

    // 9. Repo-wide import guards: reject direct nsh/base Input (except allowlisted borderless Composer.tsx)
    // and reject direct nsh/base ResizablePanelGroup anywhere outside src/ui/.
    async function collectSourceFiles(dirRel) {
      const entries = await readdir(join(repoRoot, dirRel), { withFileTypes: true });
      const files = [];
      for (const entry of entries) {
        const rel = dirRel === "." ? entry.name : `${dirRel}/${entry.name}`;
        if (entry.isDirectory()) {
          files.push(...await collectSourceFiles(rel));
        } else if (entry.isFile() && /\.(?:ts|tsx)$/.test(entry.name)) {
          files.push(rel);
        }
      }
      return files;
    }

    const guardedFiles = ["App.tsx", ...(await collectSourceFiles("src"))].filter(
      (rel) => !rel.startsWith("src/ui/"),
    );
    const ALLOWLISTED_RAW_INPUT_FILES = new Set(["src/components/Composer.tsx"]);
    const rawNshBaseImportRe = /import\s*\{([\s\S]*?)\}\s*from\s*["']nsh\/base["']/g;

    for (const rel of guardedFiles) {
      const content = await readSrc(rel);
      for (const match of content.matchAll(rawNshBaseImportRe)) {
        const importedSpecifiers = match[1];
        if (!ALLOWLISTED_RAW_INPUT_FILES.has(rel)) {
          assert.doesNotMatch(
            importedSpecifiers,
            /\bInput\b/,
            `${rel} must not import Input directly from "nsh/base"; use FormField/FormInput or src/ui/input.tsx`,
          );
        }
        assert.doesNotMatch(
          importedSpecifiers,
          /\bResizablePanelGroup\b/,
          `${rel} must not import ResizablePanelGroup directly from "nsh/base"; use SplitPanelGroup from src/ui`,
        );
      }
    }
  });
});

describe("SplitPanelGroup single-pointer resize popover model, accessibility, and adoption", () => {
  it("clamps step sizes, disables boundary buttons, and computes bounded presets and activePreset", () => {
    assert.equal(clampSplitSize(180, 220, 340), 220);
    assert.equal(clampSplitSize(500, 220, 340), 340);
    assert.equal(clampSplitSize(252.6, 220, 340), 253);
    assert.equal(clampSplitSize(Number.NaN, 220, 340), 220);
    assert.equal(clampSplitSize(300, 340, 220), 340);

    const [midHandle] = resolveActiveHandles([
      { index: 0, fixed: true, visible: true, size: 252, minSize: 220, maxSize: 340, controlled: true },
      { index: 1, fixed: false, visible: true, minSize: 360 },
    ]);
    assert.ok(midHandle);
    const midState = computeSplitActionState(midHandle);
    assert.equal(midState.canShrink, true);
    assert.equal(midState.canExpand, true);
    assert.equal(midState.canReset, false);
    assert.equal(midState.shrinkSize, 220);
    assert.equal(midState.expandSize, 284);
    assert.equal(midState.presets.length, 3);
    assert.deepEqual(midState.presets.map((p) => p.label), [
      SPLIT_PANEL_COPY.presets.compact,
      SPLIT_PANEL_COPY.presets.balanced,
      SPLIT_PANEL_COPY.presets.wide,
    ]);
    for (const preset of midState.presets) {
      assert.ok(preset.size >= 220 && preset.size <= 340, `preset ${preset.key} must stay within [220, 340]`);
    }
    assert.ok(midState.presets[0].size <= midState.presets[1].size && midState.presets[1].size <= midState.presets[2].size);

    // At minSize: Shrink is disabled, Expand is enabled, Reset is enabled when default differs.
    const minState = computeSplitActionState({ ...midHandle, currentSize: 220, defaultSize: 252 });
    assert.equal(minState.canShrink, false);
    assert.equal(minState.canExpand, true);
    assert.equal(minState.canReset, true);
    assert.equal(minState.shrinkSize, 220);

    // At maxSize: Expand is disabled, Shrink is enabled.
    const maxState = computeSplitActionState({ ...midHandle, currentSize: 340, defaultSize: 252 });
    assert.equal(maxState.canShrink, true);
    assert.equal(maxState.canExpand, false);
    assert.equal(maxState.expandSize, 340);

    // Selecting a preset marks activePreset.
    const balancedSize = midState.presets[1].size;
    const balancedState = computeSplitActionState({ ...midHandle, currentSize: balancedSize });
    assert.equal(balancedState.activePreset, "balanced");
  });

  it("resolves active handles across all five SplitPanelGroup topologies (controlled, uncontrolled fixed, flexible)", () => {
    // 1. App.tsx vertical split: [flex(180), fixed controlled terminalDockSize(260, 150..560)]
    const appVertical = resolveActiveHandles([
      { index: 0, fixed: false, visible: true, minSize: 180 },
      { index: 1, fixed: true, visible: true, size: 260, minSize: 150, maxSize: 560, controlled: true },
    ]);
    assert.equal(appVertical.length, 1);
    assert.equal(appVertical[0].targetPanelIndex, 1);
    assert.equal(appVertical[0].targetSide, "trailing");
    assert.equal(appVertical[0].unit, "px");
    assert.equal(appVertical[0].controlled, true);
    assert.equal(appVertical[0].currentSize, 260);

    // 2. App.tsx 3-pane horizontal split with sidebar + inspector visibility toggling
    const threePanePanels = [
      { index: 0, fixed: true, visible: true, size: 252, minSize: 220, maxSize: 340, controlled: true },
      { index: 1, fixed: false, visible: true, minSize: 360 },
      { index: 2, fixed: true, visible: true, size: 400, minSize: 360, maxSize: 640, controlled: true },
    ];
    const bothOpen = resolveActiveHandles(threePanePanels);
    assert.equal(bothOpen.length, 2);
    assert.equal(bothOpen[0].targetPanelIndex, 0);
    assert.equal(bothOpen[0].targetSide, "leading");
    assert.equal(bothOpen[1].targetPanelIndex, 2);
    assert.equal(bothOpen[1].targetSide, "trailing");

    const sidebarCollapsed = resolveActiveHandles([
      { ...threePanePanels[0], visible: false },
      threePanePanels[1],
      threePanePanels[2],
    ]);
    assert.equal(sidebarCollapsed.length, 1);
    assert.equal(sidebarCollapsed[0].targetPanelIndex, 2);

    const bothClosed = resolveActiveHandles([
      { ...threePanePanels[0], visible: false },
      threePanePanels[1],
      { ...threePanePanels[2], visible: false },
    ]);
    assert.equal(bothClosed.length, 0);

    // 3. FilesTab.tsx uncontrolled fixed vertical split: size=172, min=100, max=280
    const filesTabPanels = [
      { index: 0, fixed: true, visible: true, size: 172, minSize: 100, maxSize: 280, controlled: false },
      { index: 1, fixed: false, visible: true, minSize: 200 },
    ];
    const filesInitial = resolveActiveHandles(filesTabPanels, { defaultSizes: { 0: 172 } });
    assert.equal(filesInitial.length, 1);
    assert.equal(filesInitial[0].controlled, false);
    assert.equal(filesInitial[0].currentSize, 172);
    assert.equal(filesInitial[0].defaultSize, 172);

    const filesResized = resolveActiveHandles(filesTabPanels, {
      localSizes: { 0: 220 },
      defaultSizes: { 0: 172 },
    });
    assert.equal(filesResized[0].currentSize, 220);
    assert.equal(filesResized[0].defaultSize, 172);
    assert.equal(computeSplitActionState(filesResized[0]).canReset, true);

    // 4. TerminalDock.tsx uncontrolled flexible split: two flex panels with minSize=180
    const terminalPanels = [
      { index: 0, fixed: false, visible: true, minSize: 180, controlled: false },
      { index: 1, fixed: false, visible: true, minSize: 180, controlled: false },
    ];
    const terminalInitial = resolveActiveHandles(terminalPanels, { containerSize: 900 });
    assert.equal(terminalInitial.length, 1);
    assert.equal(terminalInitial[0].unit, "percent");
    assert.equal(terminalInitial[0].currentSize, 50);
    assert.equal(terminalInitial[0].minSize, 20);
    assert.equal(terminalInitial[0].maxSize, 80);

    const terminalAction = computeSplitActionState(terminalInitial[0]);
    assert.equal(terminalAction.shrinkSize, 40);
    assert.equal(terminalAction.expandSize, 60);
    assert.deepEqual(terminalAction.presets.map((p) => p.size), [30, 50, 70]);
    assert.equal(terminalAction.activePreset, "balanced");
  });

  it("computes axis-aware positions, popover placement, and localized zh-CN labels and announcements", () => {
    const [leadingH, trailingH] = resolveActiveHandles([
      { index: 0, fixed: true, visible: true, size: 252, minSize: 220, maxSize: 340, controlled: true },
      { index: 1, fixed: false, visible: true, minSize: 360 },
      { index: 2, fixed: true, visible: true, size: 400, minSize: 360, maxSize: 640, controlled: true },
    ]);
    assert.deepEqual(computeSplitHandlePosition(leadingH, "horizontal"), { edge: "left", offset: 252, unit: "px" });
    assert.deepEqual(computeSplitHandlePosition(trailingH, "horizontal"), { edge: "right", offset: 400, unit: "px" });
    assert.equal(computeSplitPopoverPlacement(leadingH, "horizontal"), "right");
    assert.equal(computeSplitPopoverPlacement(trailingH, "horizontal"), "left");
    assert.equal(formatSplitHandleLabel(leadingH, "horizontal", 2), "调整左侧面板宽度");
    assert.equal(formatSplitHandleLabel(trailingH, "horizontal", 2), "调整右侧面板宽度");
    assert.equal(formatSplitResizeAnnouncement(trailingH, 432, "horizontal", 2), "右侧面板宽度已调整为 432px");

    const [verticalTrailing] = resolveActiveHandles([
      { index: 0, fixed: false, visible: true, minSize: 180 },
      { index: 1, fixed: true, visible: true, size: 260, minSize: 150, maxSize: 560, controlled: true },
    ]);
    assert.deepEqual(computeSplitHandlePosition(verticalTrailing, "vertical"), { edge: "bottom", offset: 260, unit: "px" });
    assert.equal(computeSplitPopoverPlacement(verticalTrailing, "vertical"), "top");
    assert.equal(formatSplitHandleLabel(verticalTrailing, "vertical", 1), "调整分栏高度");
    assert.equal(formatSplitActionLabel("shrink", "vertical", "px"), "缩小面板高度");
    assert.equal(formatSplitActionLabel("expand", "vertical", "px"), "扩大面板高度");
    assert.equal(formatSplitActionLabel("reset", "vertical", "px"), "重置面板高度");
    assert.equal(formatSplitResizeAnnouncement(verticalTrailing, 292, "vertical", 1), "分栏高度已调整为 292px");

    const [flexHandle] = resolveActiveHandles([
      { index: 0, fixed: false, visible: true, minSize: 180 },
      { index: 1, fixed: false, visible: true, minSize: 180 },
    ]);
    assert.equal(formatSplitSizeValue(60, "percent"), "60% / 40%");
    assert.equal(formatSplitHandleLabel(flexHandle, "horizontal", 1), "调整分栏比例");
    assert.equal(formatSplitResizeAnnouncement(flexHandle, 60, "horizontal", 1), "分栏比例已调整为 60% / 40%");
  });

  it("emits WCAG 2.2 SC 2.5.8 target size (>=24px), FOCUS_RING_CLASS, and axis/tone classes for trigger and popover buttons", () => {
    const tokenSet = (cls) => new Set(cls.split(/\s+/).filter(Boolean));

    const defaultTrigger = tokenSet(buildSplitResizeTriggerClass({ axis: "horizontal", tone: "default", open: false }));
    for (const token of ["size-6", "min-h-6", "min-w-6", "pointer-events-auto", "flex-col", "bg-surface-overlay", "border-border", "focus-visible:outline-2", "focus-visible:outline-ring", "focus-visible:outline-offset-2", "motion-reduce:transition-none"]) {
      assert.ok(defaultTrigger.has(token), `default trigger missing ${token}`);
    }

    const terminalVerticalTrigger = tokenSet(buildSplitResizeTriggerClass({ axis: "vertical", tone: "terminal", open: true }));
    for (const token of ["size-6", "min-h-6", "min-w-6", "flex-row", "border-ring", "bg-terminal-border", "text-terminal-fg", "focus-visible:outline-2"]) {
      assert.ok(terminalVerticalTrigger.has(token), `terminal vertical trigger missing ${token}`);
    }

    const defaultPopover = tokenSet(buildSplitResizePopoverClass({ tone: "default" }));
    assert.ok(defaultPopover.has("bg-surface-overlay"));
    assert.ok(defaultPopover.has("border-border"));

    const terminalPopover = tokenSet(buildSplitResizePopoverClass({ tone: "terminal" }));
    assert.ok(terminalPopover.has("bg-terminal-bg"));
    assert.ok(terminalPopover.has("border-terminal-border"));

    const actionBtn = tokenSet(buildSplitResizeActionButtonClass({ tone: "default", active: false }));
    for (const token of ["min-h-7", "min-w-7", "focus-visible:outline-2", "focus-visible:outline-ring", "focus-visible:outline-offset-2", "motion-reduce:transition-none"]) {
      assert.ok(actionBtn.has(token), `action button missing ${token}`);
    }

    const activePresetBtn = tokenSet(buildSplitResizeActionButtonClass({ tone: "terminal", active: true }));
    assert.ok(activePresetBtn.has("bg-primary"));
    assert.ok(activePresetBtn.has("text-primary-foreground"));
  });

  it("closes only the topmost resize popover on Escape without dismissing an underlying drawer and restores trigger focus", async () => {
    resetOverlayStackForTests();
    let drawerOpen = true;
    let popoverOpen = true;
    let triggerFocusCount = 0;
    const escapeHandlers = [];
    const bindEscape = (handler) => {
      escapeHandlers.push(handler);
      return () => {
        const idx = escapeHandlers.indexOf(handler);
        if (idx !== -1) escapeHandlers.splice(idx, 1);
      };
    };

    const drawerCtrl = createOverlayController({
      prefix: "modal-drawer",
      isOpen: () => drawerOpen,
      onClose: () => { drawerOpen = false; },
      bindEscape,
    });
    const popoverCtrl = createOverlayController({
      prefix: "split-resize-popover",
      isOpen: () => popoverOpen,
      onClose: () => { popoverOpen = false; },
      getReturnFocus: () => ({ focus() { triggerFocusCount += 1; } }),
      bindEscape,
    });

    const cleanupDrawer = drawerCtrl.sync(true);
    const cleanupPopover = popoverCtrl.sync(true);

    // Escape closes ONLY the topmost resize popover, not the underlying drawer.
    for (const handler of [...escapeHandlers]) handler();
    assert.equal(popoverOpen, false);
    assert.equal(drawerOpen, true);

    cleanupPopover?.();
    popoverCtrl.sync(false);
    await Promise.resolve();
    assert.equal(triggerFocusCount, 0);

    // When top-level (no drawer underneath), closing the popover restores focus to the trigger.
    cleanupDrawer?.();
    drawerOpen = false;
    drawerCtrl.sync(false);

    popoverOpen = true;
    const cleanupTopPopover = popoverCtrl.sync(true);
    for (const handler of [...escapeHandlers]) handler();
    assert.equal(popoverOpen, false);
    cleanupTopPopover?.();
    popoverCtrl.sync(false);
    await Promise.resolve();
    assert.equal(triggerFocusCount, 1);

    resetOverlayStackForTests();
  });

  it("wires SplitPanelGroup with split-panel-model, createOverlayController, StatusMessage, Overlay, and adoption across all five sites", async () => {
    const repoRoot = fileURLToPath(new URL("..", import.meta.url));
    const readSrc = (rel) => readFile(join(repoRoot, rel), "utf8");

    const splitGroupSrc = await readSrc("src/ui/split-panel-group.tsx");
    assert.match(splitGroupSrc, /from "\.\/split-panel-model"/);
    assert.match(splitGroupSrc, /createOverlayController/);
    assert.match(splitGroupSrc, /<Overlay\b/);
    assert.match(splitGroupSrc, /<StatusMessage\b[\s\S]*?politeness="polite"/);
    assert.match(splitGroupSrc, /buildSplitResizeTriggerClass/);
    assert.match(splitGroupSrc, /buildSplitResizePopoverClass/);
    assert.match(splitGroupSrc, /buildSplitResizeActionButtonClass/);
    assert.match(splitGroupSrc, /SPLIT_PANEL_COPY\.shrink/);
    assert.match(splitGroupSrc, /SPLIT_PANEL_COPY\.expand/);
    assert.match(splitGroupSrc, /SPLIT_PANEL_COPY\.reset/);
    assert.match(splitGroupSrc, /syncAriaAttributes/);
    assert.doesNotMatch(splitGroupSrc, /(?<![-\w])text-primary(?!-)/, "split-panel-group.tsx must not use bare text-primary");
    assert.doesNotMatch(splitGroupSrc, /\bbg-gradient-/, "split-panel-group.tsx must not use gradients");

    const uiIndexSrc = await readSrc("src/ui/index.ts");
    assert.match(uiIndexSrc, /from "\.\/split-panel-model"/);
    assert.match(uiIndexSrc, /\bbuildSplitResizeTriggerClass\b/);

    // Verify zero duplicated resize popover UI leaked into the 5 call sites.
    for (const site of ["App.tsx", "src/components/review/FilesTab.tsx", "src/components/terminal/TerminalDock.tsx"]) {
      const content = await readSrc(site);
      assert.match(content, /<SplitPanelGroup\b/, `${site} must render SplitPanelGroup`);
      assert.doesNotMatch(content, /split-panel-model/, `${site} must not duplicate split-panel-model logic`);
    }
  });
});

async function allocateFreePort() {
  const srv = createNetServer();
  await new Promise((resolve, reject) => {
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", resolve);
  });
  const { port } = srv.address();
  await new Promise((resolve) => srv.close(resolve));
  return port;
}

async function createStartupFixture(t) {
  const repoRoot = fileURLToPath(new URL("..", import.meta.url));
  const root = await tempDirectory(t, "startup-perms");
  await mkdir(join(root, "scripts"), { recursive: true });
  await mkdir(join(root, ".nsh", "out", "Forge NSH"), { recursive: true });
  await mkdir(join(root, "vendor", "forge-core", "dist", "web"), { recursive: true });
  await symlink(join(repoRoot, "server"), join(root, "server"));
  await Promise.all(["start.mjs", "forge-nsh.mjs", "ctl.mjs"].map((name) =>
    copyFile(join(repoRoot, "scripts", name), join(root, "scripts", name)),
  ));
  await writeFile(join(root, ".nsh", "out", "Forge NSH", "index.html"), "<!doctype html><html></html>\n");
  const stubCore = [
    'import { createServer } from "node:http";',
    'const args = process.argv.slice(2);',
    'const port = Number(args[args.indexOf("--port") + 1]);',
    'const server = createServer((req, res) => {',
    '  let body = "";',
    '  req.on("data", (c) => { body += c; });',
    '  req.on("end", () => {',
    '    res.writeHead(200, { "Content-Type": "application/json" });',
    '    if (req.url === "/api/version") return res.end(JSON.stringify({ version: "stub" }));',
    '    if (req.url === "/api/connect") return res.end(JSON.stringify({ clientId: "stub-client", cursor: 0 }));',
    '    if (req.url === "/api/rpc") {',
    '      const parsed = JSON.parse(body || "{}");',
    '      const result = parsed.method === "listMcpServers" ? [] : { ok: true };',
    '      return res.end(JSON.stringify({ ok: true, result }));',
    '    }',
    '    res.end("{}");',
    '  });',
    '});',
    'server.listen(port, "127.0.0.1");',
    'process.on("SIGTERM", () => server.close(() => process.exit(0)));',
  ].join("\n");
  await writeFile(join(root, "vendor", "forge-core", "dist", "web", "serve.js"), stubCore);
  return root;
}

async function stopPid(pid) {
  if (!pid) return;
  try { process.kill(pid, "SIGTERM"); } catch { return; }
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    try { process.kill(pid, 0); } catch { return; }
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  try { process.kill(pid, "SIGKILL"); } catch {}
}

describe("Runtime log permissions and pairing secret redaction", { skip: process.platform === "win32" }, () => {
  const leakPattern = /LAN pairing enabled[^\n]*code:\s*\d{6}\s*\|\s*one-click URL:\s*\S+\/\?pair=([A-Za-z0-9_-]+)/;

  it("tightens pre-existing runDir/service.log via start.mjs under umask 0022 and omits pairing secrets from service.log", { timeout: 15000 }, async (t) => {
    const fixtureRoot = await createStartupFixture(t);
    const runDir = join(fixtureRoot, "run");
    const workspace = join(fixtureRoot, "workspace");
    const logPath = join(runDir, "service.log");
    const pidPath = join(runDir, "service.pid");
    await mkdir(runDir, { recursive: true });
    await chmod(runDir, 0o755);
    await writeFile(logPath, "pre-existing log\n", { mode: 0o644 });
    await chmod(logPath, 0o644);
    await mkdir(workspace, { recursive: true });

    const port = await allocateFreePort();
    let pidInfo;
    t.after(async () => {
      await stopPid(pidInfo?.servicePid);
      await stopPid(pidInfo?.corePid);
    });

    const { stdout } = await promisify(execFile)(
      "/bin/sh",
      [
        "-c",
        'umask 0022 && exec "$@"',
        "sh",
        process.execPath,
        join(fixtureRoot, "scripts", "start.mjs"),
        "--host", "127.0.0.1",
        "--port", String(port),
        "--workspace", workspace,
        "--public-origin", "https://forge.example.test",
      ],
      {
        cwd: fixtureRoot,
        env: { ...process.env, FORGE_NSH_RUN_DIR: runDir },
      },
    );

    pidInfo = JSON.parse(await readFile(pidPath, "utf8"));
    const runDirMode = (await stat(runDir)).mode & 0o777;
    const logMode = (await stat(logPath)).mode & 0o777;
    const pidMode = (await stat(pidPath)).mode & 0o777;
    const logText = await readFile(logPath, "utf8");

    assert.equal(runDirMode, 0o700);
    assert.equal(runDirMode & 0o077, 0);
    assert.equal(logMode, 0o600);
    assert.equal(logMode & 0o077, 0);
    assert.equal(pidMode, 0o600);

    assert.ok(pidInfo.pairingCode && pidInfo.pairingUrl);
    assert.ok(stdout.includes(`Pairing code: ${pidInfo.pairingCode}`));
    assert.ok(stdout.includes(`Pairing URL:  ${pidInfo.pairingUrl}`));

    assert.match(logText, /LAN pairing enabled/);
    assert.equal(logText.includes("?pair="), false);
    assert.equal(logText.includes(pidInfo.pairingCode), false);
    assert.equal(logText.includes(pidInfo.pairingUrl), false);
    assert.equal(leakPattern.test(logText), false);
  });

  it("enforces 0700 runDir and 0600 service.log when forge-nsh.mjs is launched directly under umask 0022", { timeout: 15000 }, async (t) => {
    const fixtureRoot = await createStartupFixture(t);
    const runDir = join(fixtureRoot, "run-direct");
    const workspace = join(fixtureRoot, "workspace");
    const logPath = join(runDir, "service.log");
    const pidPath = join(runDir, "service.pid");
    await mkdir(runDir, { recursive: true });
    await chmod(runDir, 0o755);
    await mkdir(workspace, { recursive: true });

    const port = await allocateFreePort();
    const child = spawn(
      "/bin/sh",
      [
        "-c",
        'umask 0022 && exec "$@"',
        "sh",
        process.execPath,
        join(fixtureRoot, "scripts", "forge-nsh.mjs"),
        "--host", "127.0.0.1",
        "--port", String(port),
        "--workspace", workspace,
        "--run-dir", runDir,
        "--public-origin", "https://forge.example.test",
      ],
      { cwd: fixtureRoot, stdio: ["ignore", "pipe", "pipe"] },
    );
    let pidInfo;
    t.after(async () => {
      if (child.exitCode === null) await stopPid(child.pid);
      await stopPid(pidInfo?.corePid);
    });

    let stdout = "";
    const ready = new Promise((resolve, reject) => {
      child.stdout.on("data", (chunk) => {
        stdout += chunk.toString("utf8");
        if (stdout.includes("LAN pairing enabled")) resolve();
      });
      child.once("exit", (code) => reject(new Error(`forge-nsh exited early (${code}): ${stdout}`)));
    });
    await ready;

    pidInfo = JSON.parse(await readFile(pidPath, "utf8"));
    const runDirMode = (await stat(runDir)).mode & 0o777;
    const logMode = (await stat(logPath)).mode & 0o777;
    const logText = await readFile(logPath, "utf8");

    assert.equal(runDirMode, 0o700);
    assert.equal(runDirMode & 0o077, 0);
    assert.equal(logMode, 0o600);
    assert.equal(logMode & 0o077, 0);

    assert.match(logText, /LAN pairing enabled/);
    assert.equal(logText.includes("?pair="), false);
    assert.equal(logText.includes(pidInfo.pairingCode), false);
    assert.equal(logText.includes(pidInfo.pairingUrl), false);
    assert.equal(leakPattern.test(logText), false);
    assert.equal(stdout.includes("?pair="), false);
    assert.equal(stdout.includes(pidInfo.pairingCode), false);
  });
});

async function startStaticServer(t, appRoot) {
  const server = createServer((req, res) => {
    void serveStatic(req, res, req.url ?? "/", appRoot, "default-src 'self'");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address();
  const send = (method, path, headers = {}) => new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, method, headers }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const raw = Buffer.concat(chunks);
        resolve({ status: res.statusCode, headers: res.headers, raw, body: raw.toString("utf8") });
      });
    });
    req.on("error", reject);
    req.end();
  });
  const get = (path, headers = {}) => send("GET", path, headers);
  return { get, send };
}

describe("Static asset precompressed sidecar containment", () => {
  it("refuses symlinked .gz and .br sidecars escaping appRoot and falls back to the base file", async (t) => {
    const base = await tempDirectory(t, "static-sidecar");
    const appRoot = join(base, "app");
    const outsideDir = join(base, "app-outside");
    await Promise.all([mkdir(appRoot), mkdir(outsideDir)]);

    const canary = "CANARY_OUTSIDE_APP_ROOT_9f8e7d6c";
    const canaryPath = join(outsideDir, "outside-canary.txt");
    await writeFile(canaryPath, canary);

    const plainContent = "hello-plain-content";
    await writeFile(join(appRoot, "hello.txt"), plainContent);
    await symlink(canaryPath, join(appRoot, "hello.txt.gz"));
    await symlink(canaryPath, join(appRoot, "hello.txt.br"));

    await writeFile(join(appRoot, "dangling.txt"), "dangling-base");
    await symlink(join(outsideDir, "missing.gz"), join(appRoot, "dangling.txt.gz"));

    const { get } = await startStaticServer(t, appRoot);

    assert.equal((await get("/hello.txt.gz")).status, 404);
    assert.equal((await get("/hello.txt.br")).status, 404);

    for (const acceptEncoding of ["gzip", "br", "br, gzip"]) {
      const res = await get("/hello.txt", { "Accept-Encoding": acceptEncoding });
      assert.equal(res.status, 200, acceptEncoding);
      assert.equal(res.headers["content-encoding"], undefined, acceptEncoding);
      assert.equal(res.body, plainContent, acceptEncoding);
      assert.ok(!res.body.includes(canary), acceptEncoding);
      assert.equal(res.headers["content-length"], String(Buffer.byteLength(plainContent)), acceptEncoding);
    }

    const dangling = await get("/dangling.txt", { "Accept-Encoding": "gzip" });
    assert.equal(dangling.status, 200);
    assert.equal(dangling.headers["content-encoding"], undefined);
    assert.equal(dangling.body, "dangling-base");
  });

  it("falls through from an escaping .br sidecar to a valid in-root .gz sidecar and serves valid in-root sidecars", async (t) => {
    const base = await tempDirectory(t, "static-sidecar-valid");
    const appRoot = join(base, "app");
    const outsideDir = join(base, "outside");
    await Promise.all([mkdir(appRoot), mkdir(outsideDir)]);

    const canaryPath = join(outsideDir, "secret.txt");
    await writeFile(canaryPath, "OUTSIDE_SECRET");

    // Case 1: .br escapes appRoot, .gz is valid inside appRoot
    const fallbackText = "fallback-to-gzip-content";
    const fallbackGz = gzipSync(Buffer.from(fallbackText));
    await writeFile(join(appRoot, "mixed.txt"), fallbackText);
    await symlink(canaryPath, join(appRoot, "mixed.txt.br"));
    await writeFile(join(appRoot, "mixed.txt.gz"), fallbackGz);

    // Case 2: Both .br and .gz are valid inside appRoot
    const validText = "valid-compressed-asset";
    const validBr = brotliCompressSync(Buffer.from(validText));
    const validGz = gzipSync(Buffer.from(validText));
    await writeFile(join(appRoot, "valid.txt"), validText);
    await writeFile(join(appRoot, "valid.txt.br"), validBr);
    await writeFile(join(appRoot, "valid.txt.gz"), validGz);

    const { get } = await startStaticServer(t, appRoot);

    const mixed = await get("/mixed.txt", { "Accept-Encoding": "br, gzip" });
    assert.equal(mixed.status, 200);
    assert.equal(mixed.headers["content-encoding"], "gzip");
    assert.equal(mixed.headers["content-length"], String(fallbackGz.length));
    assert.equal(gunzipSync(mixed.raw).toString("utf8"), fallbackText);

    const brRes = await get("/valid.txt", { "Accept-Encoding": "br, gzip" });
    assert.equal(brRes.status, 200);
    assert.equal(brRes.headers["content-encoding"], "br");
    assert.equal(brRes.headers["content-length"], String(validBr.length));
    assert.equal(brotliDecompressSync(brRes.raw).toString("utf8"), validText);

    const gzRes = await get("/valid.txt", { "Accept-Encoding": "gzip" });
    assert.equal(gzRes.status, 200);
    assert.equal(gzRes.headers["content-encoding"], "gzip");
    assert.equal(gzRes.headers["content-length"], String(validGz.length));
    assert.equal(gunzipSync(gzRes.raw).toString("utf8"), validText);
  });

  it("emits weak ETags, handles If-None-Match 304 (weak comparison, *, comma lists), and uses encoding-specific ETags", async (t) => {
    const appRoot = await tempDirectory(t, "static-etag");
    const htmlContent = "<!doctype html><html><body>hello-etag</body></html>";
    const jsContent = "export const value = 'hello-js-etag';\n".repeat(40);
    const jsBr = brotliCompressSync(Buffer.from(jsContent));
    const jsGz = gzipSync(Buffer.from(jsContent));

    await writeFile(join(appRoot, "index.html"), htmlContent);
    await writeFile(join(appRoot, "app.js"), jsContent);
    await writeFile(join(appRoot, "app.js.br"), jsBr);
    await writeFile(join(appRoot, "app.js.gz"), jsGz);

    const { get, send } = await startStaticServer(t, appRoot);

    // HTML 200 emits weak ETag, no-cache, CSP, and security headers
    const html200 = await get("/");
    assert.equal(html200.status, 200);
    assert.match(html200.headers.etag ?? "", /^W\/"\d+-\d+"$/);
    assert.equal(html200.headers["cache-control"], "no-cache");
    assert.equal(html200.headers.vary, "Accept-Encoding");
    assert.equal(html200.headers["content-security-policy"], "default-src 'self'");
    assert.equal(html200.headers["x-content-type-options"], "nosniff");
    assert.equal(html200.headers["x-frame-options"], "DENY");
    assert.equal(html200.headers["referrer-policy"], "no-referrer");
    assert.equal(html200.body, htmlContent);

    // Exact weak ETag match -> 304 with no body, preserving CSP and security headers
    const html304 = await get("/", { "If-None-Match": html200.headers.etag });
    assert.equal(html304.status, 304);
    assert.equal(html304.raw.length, 0);
    assert.equal(html304.headers.etag, html200.headers.etag);
    assert.equal(html304.headers["cache-control"], "no-cache");
    assert.equal(html304.headers.vary, "Accept-Encoding");
    assert.equal(html304.headers["content-security-policy"], "default-src 'self'");
    assert.equal(html304.headers["x-content-type-options"], "nosniff");
    assert.equal(html304.headers["x-frame-options"], "DENY");
    assert.equal(html304.headers["referrer-policy"], "no-referrer");

    // RFC 9110 weak comparison: strong-form ETag matches weak ETag
    const strongForm = html200.headers.etag.slice(2);
    const html304Strong = await get("/index.html", { "If-None-Match": strongForm });
    assert.equal(html304Strong.status, 304);
    assert.equal(html304Strong.raw.length, 0);

    // Wildcard '*' and comma-separated ETag lists
    const html304Star = await get("/index.html", { "If-None-Match": "*" });
    assert.equal(html304Star.status, 304);
    const html304List = await get("/index.html", { "If-None-Match": `W/"1-2", ${html200.headers.etag}, "3-4"` });
    assert.equal(html304List.status, 304);

    // Non-matching ETag returns 200 with full body
    const htmlMiss = await get("/index.html", { "If-None-Match": 'W/"999999-1"' });
    assert.equal(htmlMiss.status, 200);
    assert.equal(htmlMiss.body, htmlContent);

    // HEAD request returns 200 with ETag and no body, and 304 on matching If-None-Match
    const head200 = await send("HEAD", "/index.html");
    assert.equal(head200.status, 200);
    assert.equal(head200.raw.length, 0);
    assert.equal(head200.headers.etag, html200.headers.etag);
    assert.equal(head200.headers["content-length"], String(Buffer.byteLength(htmlContent)));
    const head304 = await send("HEAD", "/index.html", { "If-None-Match": html200.headers.etag });
    assert.equal(head304.status, 304);
    assert.equal(head304.raw.length, 0);

    // Encoding-specific ETags for identity, gzip, and br
    const jsIdentity = await get("/app.js");
    const jsGzip = await get("/app.js", { "Accept-Encoding": "gzip" });
    const jsBrotli = await get("/app.js", { "Accept-Encoding": "gzip, deflate, br" });
    assert.equal(jsIdentity.status, 200);
    assert.equal(jsIdentity.headers["content-encoding"], undefined);
    assert.equal(jsGzip.status, 200);
    assert.equal(jsGzip.headers["content-encoding"], "gzip");
    assert.equal(jsBrotli.status, 200);
    assert.equal(jsBrotli.headers["content-encoding"], "br");
    assert.notEqual(jsIdentity.headers.etag, jsGzip.headers.etag);
    assert.notEqual(jsIdentity.headers.etag, jsBrotli.headers.etag);
    assert.notEqual(jsGzip.headers.etag, jsBrotli.headers.etag);
    assert.match(jsBrotli.headers.etag ?? "", /^W\/"\d+-\d+-br"$/);
    assert.match(jsGzip.headers.etag ?? "", /^W\/"\d+-\d+-gzip"$/);

    // Matching br ETag -> 304 without CSP (non-HTML)
    const jsBr304 = await get("/app.js", {
      "Accept-Encoding": "gzip, deflate, br",
      "If-None-Match": jsBrotli.headers.etag,
    });
    assert.equal(jsBr304.status, 304);
    assert.equal(jsBr304.raw.length, 0);
    assert.equal(jsBr304.headers.etag, jsBrotli.headers.etag);
    assert.equal(jsBr304.headers["cache-control"], "public, max-age=31536000, immutable");
    assert.equal(jsBr304.headers["content-security-policy"], undefined);

    // Stale gzip ETag sent with Accept-Encoding: br, gzip must NOT falsely 304
    const jsCrossEncoding = await get("/app.js", {
      "Accept-Encoding": "br, gzip",
      "If-None-Match": jsGzip.headers.etag,
    });
    assert.equal(jsCrossEncoding.status, 200);
    assert.equal(jsCrossEncoding.headers["content-encoding"], "br");
    assert.equal(jsCrossEncoding.headers.etag, jsBrotli.headers.etag);
    assert.equal(brotliDecompressSync(jsCrossEncoding.raw).toString("utf8"), jsContent);
  });

  it("avoids per-request realpath calls after indexing, rejects escaping symlinks, and preserves error/missing-file handling", async (t) => {
    const base = await tempDirectory(t, "static-index-regression");
    const appRoot = join(base, "app");
    const outsideDir = join(base, "outside");
    await Promise.all([mkdir(appRoot), mkdir(outsideDir)]);

    const secretPath = join(outsideDir, "secret.txt");
    await writeFile(secretPath, "SECRET_OUTSIDE");
    await writeFile(join(appRoot, "index.html"), "<html>ok</html>");
    await writeFile(join(appRoot, "vanishing.txt"), "here-today-gone-tomorrow");
    await symlink(secretPath, join(appRoot, "escape.txt"));
    await symlink(secretPath, join(appRoot, "index.html.br"));

    const realpathSpy = t.mock.method(fsPromises, "realpath");
    const { get, send } = await startStaticServer(t, appRoot);

    // First request triggers one-time indexing
    const first = await get("/", { "Accept-Encoding": "br, gzip" });
    assert.equal(first.status, 200);
    assert.equal(first.headers["content-encoding"], undefined);
    assert.equal(first.body, "<html>ok</html>");
    const callsAfterIndex = realpathSpy.mock.callCount();
    assert.ok(callsAfterIndex > 0, "expected realpath calls during initial indexing");

    // Subsequent requests must not invoke realpath at all
    for (let i = 0; i < 15; i += 1) {
      const res = await get("/", { "Accept-Encoding": "br, gzip" });
      assert.equal(res.status, 200);
      const res304 = await get("/", { "Accept-Encoding": "br, gzip", "If-None-Match": first.headers.etag });
      assert.equal(res304.status, 304);
    }
    assert.equal((await get("/escape.txt")).status, 404);
    assert.equal((await get("/missing.js")).status, 404);
    assert.equal((await get("/../outside/secret.txt")).status, 403);
    assert.equal((await get("/%E0%A4%A")).status, 400);
    assert.equal((await send("POST", "/")).status, 405);
    assert.equal(
      realpathSpy.mock.callCount(),
      callsAfterIndex,
      "serveStatic should not call realpath on requests after indexing",
    );

    // If a cached file disappears from disk before streaming, return 404 cleanly without crashing
    await rm(join(appRoot, "vanishing.txt"));
    const vanished = await get("/vanishing.txt");
    assert.equal(vanished.status, 404);
    const stillAlive = await get("/");
    assert.equal(stillAlive.status, 200);
  });
});

describe("Build-time static asset precompression", () => {
  it("generates .br and .gz sidecars for compressible files >= 1024B and skips small, excluded, or incompressible files", async (t) => {
    const outDir = await tempDirectory(t, "build-precompress");
    const nested = join(outDir, "assets");
    await mkdir(nested, { recursive: true });

    const htmlBody = "<!doctype html><html><body>" + "<p>forge-nsh</p>".repeat(120) + "</body></html>";
    const jsBody = "export const msg = 'compressible-javascript-payload';\n".repeat(40);
    const cssBody = ".panel { display: flex; gap: 8px; }\n".repeat(50);
    const smallJs = "console.log('small');";
    const fakePng = Buffer.alloc(4096, 0x41);
    const incompressibleWasm = randomBytes(4096);

    await Promise.all([
      writeFile(join(outDir, "index.html"), htmlBody),
      writeFile(join(nested, "app.js"), jsBody),
      writeFile(join(nested, "styles.css"), cssBody),
      writeFile(join(nested, "tiny.js"), smallJs),
      writeFile(join(nested, "logo.png"), fakePng),
      writeFile(join(nested, "random.wasm"), incompressibleWasm),
    ]);

    const summary = await precompressDirectory(outDir);
    assert.equal(summary.brotli, 3);
    assert.equal(summary.gzip, 3);

    for (const [relPath, original] of [
      ["index.html", htmlBody],
      ["assets/app.js", jsBody],
      ["assets/styles.css", cssBody],
    ]) {
      const brBuf = await readFile(join(outDir, `${relPath}.br`));
      const gzBuf = await readFile(join(outDir, `${relPath}.gz`));
      assert.ok(brBuf.length < Buffer.byteLength(original), `${relPath}.br should be smaller than original`);
      assert.ok(gzBuf.length < Buffer.byteLength(original), `${relPath}.gz should be smaller than original`);
      assert.equal(brotliDecompressSync(brBuf).toString("utf8"), original);
      assert.equal(gunzipSync(gzBuf).toString("utf8"), original);
    }

    // Small, excluded, and incompressible files must not produce sidecars
    for (const absent of [
      "assets/tiny.js.br",
      "assets/tiny.js.gz",
      "assets/logo.png.br",
      "assets/logo.png.gz",
      "assets/random.wasm.br",
      "assets/random.wasm.gz",
    ]) {
      await assert.rejects(() => stat(join(outDir, absent)), { code: "ENOENT" });
    }
  });
});

describe("Project script discovery and argv execution", () => {
  it("filters unsafe package.json script keys and returns validated argv arrays across runners and Makefile", async (t) => {
    const runners = [
      { lockFile: null, expectedRunner: "npm", expectedArgv: (name) => ["npm", "run", "--", name] },
      { lockFile: "pnpm-lock.yaml", expectedRunner: "pnpm", expectedArgv: (name) => ["pnpm", "run", "--", name] },
      { lockFile: "yarn.lock", expectedRunner: "yarn", expectedArgv: (name) => ["yarn", "run", name] },
      { lockFile: "bun.lock", expectedRunner: "bun", expectedArgv: (name) => ["bun", "run", "--", name] },
    ];

    for (const { lockFile, expectedRunner, expectedArgv } of runners) {
      const { launchWorkspace, gitService } = await workspaceFixture(t);
      if (lockFile) await writeFile(join(launchWorkspace, lockFile), "");
      await writeFile(join(launchWorkspace, "package.json"), JSON.stringify({
        name: "script-discovery-fixture",
        scripts: {
          dev: "echo dev",
          "build:web": "echo build-web",
          "test:unit": "echo test-unit",
          "lint/check": "echo lint-check",
          "v1.0_release": "echo release",
          "pkg@1": "echo pkg",
          "-bad-flag": "true",
          "--evil": "true",
          "check; touch /tmp/pwn #": "true",
          "cmd$(whoami)": "true",
          "back`tick`": "true",
          "has space": "true",
          "pipe|cat": "true",
          "ctrl\nline": "true",
          "nul\0byte": "true",
          "   ": "true",
          "": "true",
        },
      }));
      await writeFile(join(launchWorkspace, "Makefile"), [
        ".PHONY: test",
        "build-all: deps",
        "\t@echo build",
        "check_1.0:",
        "\t@echo check",
        "bad;target:",
        "\t@echo bad",
      ].join("\n"));

      const result = await gitService.discoverScripts({ path: launchWorkspace });
      assert.equal(result.runner, expectedRunner);
      const pkgScripts = result.scripts.filter((s) => s.source === "package.json");
      assert.deepEqual(
        pkgScripts.map((s) => s.name),
        ["dev", "build:web", "test:unit", "lint/check", "v1.0_release", "pkg@1"],
      );
      for (const script of pkgScripts) {
        assert.deepEqual(script.argv, expectedArgv(script.name));
      }

      const makeScripts = result.scripts.filter((s) => s.source === "Makefile");
      assert.deepEqual(makeScripts.map((s) => s.name), ["make build-all", "make check_1.0"]);
      assert.deepEqual(makeScripts.map((s) => s.argv), [
        ["make", "--", "build-all"],
        ["make", "--", "check_1.0"],
      ]);
    }
  });

  it("blocks shell metacharacter script keys from creating a canary file and runs valid scripts via argv", { timeout: 10000 }, async (t) => {
    const config = await workspaceFixture(t);
    const { launchWorkspace, gitService } = config;
    const canaryFile = join(launchWorkspace, "canary-pwned");
    const payloadKey = `check; touch ${canaryFile} #`;

    await writeFile(join(launchWorkspace, "package.json"), JSON.stringify({
      name: "canary-fixture",
      scripts: {
        [payloadKey]: "true",
        "build:web": "echo BUILD_WEB_OK",
      },
    }));

    const events = new EventEmitter();
    const ptyManager = createPtyManager({
      ...config,
      onFleetEvent: ({ pane }) => {
        if (pane?.exited) events.emit(`exit:${pane.id}`, pane);
      },
    });
    t.after(() => ptyManager.disposeAll());

    const handler = createControlPlaneHandler({ gitService, ptyManager, securityHeaders: () => ({}) });
    const scriptsRes = await callControl(handler, "/api/git/scripts", { path: launchWorkspace });
    assert.equal(scriptsRes.status, 200);
    assert.equal(scriptsRes.body.scripts.some((s) => s.name === payloadKey), false);

    const validScript = scriptsRes.body.scripts.find((s) => s.name === "build:web");
    assert.ok(validScript);
    assert.deepEqual(validScript.argv, ["npm", "run", "--", "build:web"]);

    for (const script of scriptsRes.body.scripts) {
      const spawnRes = await callControl(handler, "/api/pty/panes/spawn", {
        cwd: launchWorkspace,
        workspace: launchWorkspace,
        argv: script.argv,
        title: script.name,
      });
      assert.equal(spawnRes.status, 200);
      const paneId = spawnRes.body.pane.id;
      const pane = ptyManager.listPanes().find((p) => p.id === paneId);
      if (!pane?.exited) {
        await once(events, `exit:${paneId}`);
      }
      const exitedPane = ptyManager.listPanes().find((p) => p.id === paneId);
      assert.equal(exitedPane?.exitCode, 0);
      if (script.name === "build:web") {
        assert.match(ptyManager.readTail(paneId, 50), /BUILD_WEB_OK/);
      }
    }

    await assert.rejects(lstat(canaryFile), { code: "ENOENT" });
  });
});

describe("Theme token WCAG 2.2 AA contrast", () => {
  const repoRoot = fileURLToPath(new URL("..", import.meta.url));

  function parseHexRgb(hex) {
    assert.match(hex, /^#[0-9a-fA-F]{6}$/, `Expected opaque 6-digit hex color, got ${hex}`);
    return [
      Number.parseInt(hex.slice(1, 3), 16),
      Number.parseInt(hex.slice(3, 5), 16),
      Number.parseInt(hex.slice(5, 7), 16),
    ];
  }

  function relativeLuminance(hex) {
    const [r, g, b] = parseHexRgb(hex).map((channel) => {
      const s = channel / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  function contrastRatio(fgHex, bgHex) {
    const l1 = relativeLuminance(fgHex);
    const l2 = relativeLuminance(bgHex);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }

  function parseClaudePalette(tsSource, scheme) {
    const match = tsSource.match(new RegExp(`CLAUDE_THEME[\\s\\S]*?\\b${scheme}:\\s*\\{([\\s\\S]*?)\\n\\s*\\},`));
    assert.ok(match, `Could not parse CLAUDE_THEME.${scheme} from src/theme-presets.ts`);
    const tokens = {};
    for (const line of match[1].split("\n")) {
      const pair = line.match(/"([^"]+)":\s*"([^"]+)"/);
      if (pair) tokens[pair[1]] = pair[2];
    }
    return tokens;
  }

  async function loadPalettes() {
    const nsh = JSON.parse(await readFile(join(repoRoot, "nsh.json"), "utf8"));
    const presetsSource = await readFile(join(repoRoot, "src/theme-presets.ts"), "utf8");
    return [
      ["default-light", nsh.theme.cssVars.light],
      ["default-dark", nsh.theme.cssVars.dark],
      ["claude-light", parseClaudePalette(presetsSource, "light")],
      ["claude-dark", parseClaudePalette(presetsSource, "dark")],
    ];
  }

  it("passes all 60 non-text UI contrast checks (>= 3.0:1) across all four themes (WCAG 2.2 SC 1.4.11)", async () => {
    const palettes = await loadPalettes();
    const nonTextPairs = [
      ["border", "background"],
      ["border", "card"],
      ["border", "surface-inset"],
      ["border-strong", "background"],
      ["border-strong", "card"],
      ["border-strong", "surface-inset"],
      ["input", "background"],
      ["input", "card"],
      ["input", "surface-inset"],
      ["ring", "background"],
      ["ring", "card"],
      ["ring", "surface-hover"],
      ["ring", "surface-pressed"],
      ["primary", "card"],
      ["danger", "card"],
    ];

    assert.equal(palettes.length * nonTextPairs.length, 60);
    const failures = [];
    for (const [themeName, tokens] of palettes) {
      for (const [fg, bg] of nonTextPairs) {
        const ratio = contrastRatio(tokens[fg], tokens[bg]);
        if (ratio < 3.0) {
          failures.push(`${themeName}: ${fg} (${tokens[fg]}) on ${bg} (${tokens[bg]}) = ${ratio.toFixed(2)}:1 (< 3.0:1)`);
        }
      }
    }
    assert.deepEqual(failures, [], `Non-text contrast failures:\n${failures.join("\n")}`);
  });

  it("passes all 36 interactive text contrast checks (>= 4.5:1) across all four themes (WCAG 2.2 SC 1.4.3)", async () => {
    const palettes = await loadPalettes();
    const textPairs = [
      ["foreground", "background"],
      ["foreground", "card"],
      ["muted-foreground", "background"],
      ["muted-foreground", "card"],
      ["muted-foreground", "surface-pressed"],
      ["accent-text", "surface-hover"],
      ["accent-text", "primary-soft"],
      ["primary-foreground", "primary"],
      ["destructive-foreground", "danger"],
    ];

    assert.equal(palettes.length * textPairs.length, 36);
    const failures = [];
    for (const [themeName, tokens] of palettes) {
      for (const [fg, bg] of textPairs) {
        const ratio = contrastRatio(tokens[fg], tokens[bg]);
        if (ratio < 4.5) {
          failures.push(`${themeName}: ${fg} (${tokens[fg]}) on ${bg} (${tokens[bg]}) = ${ratio.toFixed(2)}:1 (< 4.5:1)`);
        }
      }
    }
    assert.deepEqual(failures, [], `Text contrast failures:\n${failures.join("\n")}`);
  });

  it("maintains AA contrast for Switch, OtpCodeInput, SegmentedControl, ProgressBar, and Button primitives", async () => {
    const palettes = await loadPalettes();
    for (const [themeName, tokens] of palettes) {
      // Switch thumb (bg-primary-foreground) against unchecked (bg-input) and checked (bg-primary) tracks.
      assert.ok(
        contrastRatio(tokens["primary-foreground"], tokens.input) >= 3.0,
        `${themeName}: Switch thumb on unchecked track < 3.0:1`,
      );
      assert.ok(
        contrastRatio(tokens["primary-foreground"], tokens.primary) >= 4.5,
        `${themeName}: Switch thumb on checked track < 4.5:1`,
      );
      // SegmentedControl track border on sidebar, active pill border (border-strong / border-ring), and OtpCodeInput focus ring on surface-inset.
      assert.ok(
        contrastRatio(tokens.border, tokens.sidebar) >= 3.0,
        `${themeName}: border on sidebar < 3.0:1`,
      );
      assert.ok(
        contrastRatio(tokens["border-strong"], tokens["surface-raised"]) >= 3.0,
        `${themeName}: border-strong on surface-raised < 3.0:1`,
      );
      assert.ok(
        contrastRatio(tokens.ring, tokens["surface-inset"]) >= 3.0,
        `${themeName}: ring on surface-inset < 3.0:1`,
      );
      assert.ok(
        contrastRatio(tokens.ring, tokens["primary-soft"]) >= 3.0,
        `${themeName}: ring on primary-soft < 3.0:1`,
      );
      // Additional interactive text states (hover/active buttons, danger buttons, popovers, segmented filter counts).
      for (const [fg, bg] of [
        ["foreground", "surface-hover"],
        ["foreground", "surface-pressed"],
        ["foreground", "surface-raised"],
        ["muted-foreground", "surface-inset"],
        ["muted-foreground", "surface-raised"],
        ["popover-foreground", "popover"],
        ["primary-foreground", "primary-hover"],
        ["primary-foreground", "primary-active"],
        ["danger-foreground", "danger-soft"],
        ["danger-foreground", "danger-hover"],
      ]) {
        assert.ok(
          contrastRatio(tokens[fg], tokens[bg]) >= 4.5,
          `${themeName}: ${fg} on ${bg} < 4.5:1`,
        );
      }
    }

    const [switchSrc, otpSrc, segmentedSrc, progressSrc, buttonSrc, sidebarSrc, newThreadSrc] = await Promise.all([
      readFile(join(repoRoot, "src/ui/switch.tsx"), "utf8"),
      readFile(join(repoRoot, "src/ui/otp-input.tsx"), "utf8"),
      readFile(join(repoRoot, "src/ui/segmented-control.tsx"), "utf8"),
      readFile(join(repoRoot, "src/ui/progress.tsx"), "utf8"),
      readFile(join(repoRoot, "src/ui/button.tsx"), "utf8"),
      readFile(join(repoRoot, "src/components/Sidebar.tsx"), "utf8"),
      readFile(join(repoRoot, "src/components/NewThreadDialog.tsx"), "utf8"),
    ]);

    assert.ok(switchSrc.includes("bg-primary-foreground"), "Switch thumb should use bg-primary-foreground");
    assert.ok(!otpSrc.includes("outline-ring/40"), "OtpCodeInput must not use translucent focus:outline-ring/40");
    assert.ok(otpSrc.includes("focusRingClass"), "OtpCodeInput must use shared opaque focusRingClass");
    assert.ok(!segmentedSrc.includes("border-border-subtle"), "SegmentedControl must not use border-border-subtle on track/active pill");
    assert.ok(segmentedSrc.includes("fullWidth?: boolean"), "SegmentedControl should support fullWidth");
    assert.ok(segmentedSrc.includes("compact?: boolean"), "SegmentedControl should support compact");
    assert.ok(segmentedSrc.includes("iconBadgeClass?: string"), "SegmentedControl should support iconBadgeClass");
    assert.ok(segmentedSrc.includes("option.disabled"), "SegmentedControl should support per-option disabled");
    assert.ok(!progressSrc.includes("border-border-subtle"), "ProgressBar track must not use border-border-subtle");
    assert.ok(buttonSrc.includes("enabled:active:text-foreground"), "Ghost Button pressed state should enforce foreground text");

    // Source regression guards: Sidebar and NewThreadDialog must use shared SegmentedControl instead of hand-rolled tracks.
    assert.ok((sidebarSrc.match(/<SegmentedControl\b/g) ?? []).length >= 2, "Sidebar.tsx must render both mode and filter switchers via SegmentedControl");
    assert.ok(!sidebarSrc.includes("activeSegmentClass"), "Sidebar.tsx must not retain hand-rolled activeSegmentClass helper");
    assert.ok(!sidebarSrc.includes("border-border-subtle/70"), "Sidebar.tsx must not use hand-rolled border-border-subtle/70 segmented tracks");
    assert.doesNotMatch(
      sidebarSrc,
      /text-dim-foreground[\s\S]{0,120}(?:pendingCount|draftCount)/,
      "Sidebar.tsx must not render active filter counts with text-dim-foreground",
    );
    assert.ok((newThreadSrc.match(/<SegmentedControl\b/g) ?? []).length >= 2, "NewThreadDialog.tsx must render both engine and isolation selectors via SegmentedControl");
    assert.ok(!newThreadSrc.includes("border-border-subtle/70"), "NewThreadDialog.tsx must not use hand-rolled border-border-subtle/70 segmented tracks");
  });

  it("enforces >= 3.0:1 contrast for all rendered control borders and StatusIndicator surfaces across all four themes and forbids attentionDotClass in src/", async () => {
    const palettes = await loadPalettes();
    const renderedComponentPairs = [
      // Button danger variant border on background and card
      ["Button danger border (background)", "danger", "background"],
      ["Button danger border (card)", "danger", "card"],
      // Bordered SearchInput (Sidebar) on sidebar, surface-inset, and background
      ["SearchInput border (sidebar)", "input", "sidebar"],
      ["SearchInput border (surface-inset)", "input", "surface-inset"],
      ["SearchInput border (background)", "input", "background"],
      // GeneralSettings unselected permission Radio cards on background
      ["GeneralSettings unselected Radio border (background)", "border", "background"],
      // TerminalPane mobile Input border on terminal-bg
      ["TerminalPane mobile Input border (terminal-bg)", "terminal-muted", "terminal-bg"],
      // StatusIndicator default surface: pending/idle (muted-foreground) across all four standard surfaces
      ["StatusIndicator pending/idle (background)", "muted-foreground", "background"],
      ["StatusIndicator pending/idle (card)", "muted-foreground", "card"],
      ["StatusIndicator pending/idle (sidebar)", "muted-foreground", "sidebar"],
      ["StatusIndicator pending/idle (surface-soft)", "muted-foreground", "surface-soft"],
      // StatusIndicator default surface: done (foreground) across all four standard surfaces
      ["StatusIndicator done (background)", "foreground", "background"],
      ["StatusIndicator done (card)", "foreground", "card"],
      ["StatusIndicator done (sidebar)", "foreground", "sidebar"],
      ["StatusIndicator done (surface-soft)", "foreground", "surface-soft"],
      // StatusIndicator default surface: blocked (danger) across sidebar and surface-soft
      ["StatusIndicator blocked (sidebar)", "danger", "sidebar"],
      ["StatusIndicator blocked (surface-soft)", "danger", "surface-soft"],
      // StatusIndicator default surface: working/dirty (primary) across all four standard surfaces
      ["StatusIndicator working/dirty (background)", "primary", "background"],
      ["StatusIndicator working/dirty (card)", "primary", "card"],
      ["StatusIndicator working/dirty (sidebar)", "primary", "sidebar"],
      ["StatusIndicator working/dirty (surface-soft)", "primary", "surface-soft"],
      // StatusIndicator terminal surface: done, pending/idle, blocked, working/dirty on terminal-bg
      ["StatusIndicator terminal done (terminal-bg)", "terminal-fg", "terminal-bg"],
      ["StatusIndicator terminal pending/idle (terminal-bg)", "terminal-muted", "terminal-bg"],
      ["StatusIndicator terminal blocked (terminal-bg)", "danger", "terminal-bg"],
      ["StatusIndicator terminal working/dirty (terminal-bg)", "primary", "terminal-bg"],
    ];

    assert.ok(
      palettes.length * renderedComponentPairs.length >= 68,
      "Rendered component non-text contrast suite must cover at least 68 pairings across all four themes",
    );

    const failures = [];
    for (const [themeName, tokens] of palettes) {
      for (const [label, fg, bg] of renderedComponentPairs) {
        const ratio = contrastRatio(tokens[fg], tokens[bg]);
        if (ratio < 3.0) {
          failures.push(`${themeName} [${label}]: ${fg} (${tokens[fg]}) on ${bg} (${tokens[bg]}) = ${ratio.toFixed(2)}:1 (< 3.0:1)`);
        }
      }
    }
    assert.deepEqual(failures, [], `Rendered non-text component contrast failures:\n${failures.join("\n")}`);

    const [
      statusIndicatorSrc,
      buttonSrc,
      inputSrc,
      focusSrc,
      sidebarSrc,
      generalSettingsSrc,
      terminalPaneSrc,
      terminalDockSrc,
      agentsTabSrc,
      botCardsSrc,
      pendingBoardSrc,
      fleetSrc,
    ] = await Promise.all([
      readFile(join(repoRoot, "src/ui/status-indicator.tsx"), "utf8"),
      readFile(join(repoRoot, "src/ui/button.tsx"), "utf8"),
      readFile(join(repoRoot, "src/ui/input.tsx"), "utf8"),
      readFile(join(repoRoot, "src/ui/focus.ts"), "utf8"),
      readFile(join(repoRoot, "src/components/Sidebar.tsx"), "utf8"),
      readFile(join(repoRoot, "src/components/settings/GeneralSettings.tsx"), "utf8"),
      readFile(join(repoRoot, "src/components/terminal/TerminalPane.tsx"), "utf8"),
      readFile(join(repoRoot, "src/components/terminal/TerminalDock.tsx"), "utf8"),
      readFile(join(repoRoot, "src/components/review/AgentsTab.tsx"), "utf8"),
      readFile(join(repoRoot, "src/components/transcript/BotCards.tsx"), "utf8"),
      readFile(join(repoRoot, "src/components/PendingBoardDialog.tsx"), "utf8"),
      readFile(join(repoRoot, "src/fleet.ts"), "utf8"),
    ]);

    // StatusIndicator surface support and opaque tokens
    assert.match(statusIndicatorSrc, /export type StatusIndicatorSurface = "default" \| "terminal"/);
    assert.match(statusIndicatorSrc, /surface\?:\s*StatusIndicatorSurface/);
    assert.ok(!statusIndicatorSrc.includes("border-muted-foreground/65"), "StatusIndicator must not use translucent border-muted-foreground/65");
    assert.ok(!statusIndicatorSrc.includes("bg-muted-foreground/50"), "StatusIndicator must not use translucent bg-muted-foreground/50");
    assert.ok(statusIndicatorSrc.includes("border-muted-foreground"), "StatusIndicator pending must use opaque border-muted-foreground");
    assert.ok(statusIndicatorSrc.includes("bg-muted-foreground"), "StatusIndicator idle must use opaque bg-muted-foreground");
    assert.ok(statusIndicatorSrc.includes("bg-terminal-fg"), "StatusIndicator terminal done must use bg-terminal-fg");
    assert.ok(statusIndicatorSrc.includes("border-terminal-muted"), "StatusIndicator terminal pending must use border-terminal-muted");
    assert.ok(statusIndicatorSrc.includes("bg-terminal-muted"), "StatusIndicator terminal idle must use bg-terminal-muted");

    // Control borders
    assert.match(buttonSrc, /danger:\s*"border border-danger\b/, "Button danger variant must use border-danger");
    assert.ok(!buttonSrc.includes("border-danger-border"), "Button danger variant must not use border-danger-border");
    assert.match(inputSrc, /bordered\?:\s*boolean/);
    assert.match(focusSrc, /border-input/);
    assert.match(sidebarSrc, /<SearchInput[\s\S]*?\bbordered\b/);
    assert.doesNotMatch(sidebarSrc, /<SearchInput[\s\S]*?border-border-subtle/);
    assert.match(generalSettingsSrc, /:\s*"border-border bg-transparent hover:bg-surface-soft"/);
    assert.match(terminalPaneSrc, /<Input[\s\S]*?border-terminal-muted\b/);
    assert.doesNotMatch(terminalPaneSrc, /<Input[\s\S]*?border-terminal-border\b/);

    // StatusIndicator adoption on terminal and default surfaces
    assert.equal((terminalPaneSrc.match(/<StatusIndicator[\s\S]*?surface="terminal"/g) ?? []).length, 2, "TerminalPane must render two surface=\"terminal\" StatusIndicators");
    assert.match(terminalDockSrc, /<StatusIndicator[\s\S]*?surface="terminal"/, "TerminalDock must pass surface=\"terminal\" to StatusIndicator");
    assert.equal((agentsTabSrc.match(/<StatusIndicator\b/g) ?? []).length, 2, "AgentsTab must render two StatusIndicators");
    assert.equal((botCardsSrc.match(/<StatusIndicator\b/g) ?? []).length, 2, "BotCards must render two StatusIndicators");
    assert.equal((pendingBoardSrc.match(/<StatusIndicator\b/g) ?? []).length, 3, "PendingBoardDialog must render three StatusIndicators");
    assert.ok(!fleetSrc.includes("attentionDotClass"), "src/fleet.ts must remove attentionDotClass");

    // Repo-wide src/ regression guard: attentionDotClass must never reappear.
    async function collectSrcFiles(dirRel) {
      const entries = await readdir(join(repoRoot, dirRel), { withFileTypes: true });
      const out = [];
      for (const entry of entries) {
        const rel = `${dirRel}/${entry.name}`;
        if (entry.isDirectory()) {
          out.push(...await collectSrcFiles(rel));
        } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
          out.push(rel);
        }
      }
      return out;
    }

    const srcFiles = await collectSrcFiles("src");
    const offenders = [];
    for (const rel of srcFiles) {
      const content = await readFile(join(repoRoot, rel), "utf8");
      if (/\battentionDotClass\b/.test(content)) {
        offenders.push(rel);
      }
    }
    assert.deepEqual(offenders, [], `attentionDotClass must not appear anywhere in src/: ${offenders.join(", ")}`);
  });
});

describe("standardized tab, disclosure, radio, and toggle primitives (WCAG 2.2 SC 4.1.2 / 1.3.1 / 2.1.1)", () => {
  it("resolves horizontal/vertical arrow keys, Home/End, wrap-around, disabled skipping, and IME guards in src/ui/aria.ts", async () => {
    const aria = await import(new URL("../src/ui/aria.ts", import.meta.url));
    const items = [
      { id: "first" },
      { id: "second", disabled: true },
      { id: "third" },
      { id: "fourth" },
    ];

    // Horizontal navigation
    assert.equal(
      aria.resolveTabKeyIndex({ key: "ArrowRight", orientation: "horizontal", currentIndex: 0, items }),
      2,
      "skips disabled tab when moving right",
    );
    assert.equal(
      aria.resolveTabKeyIndex({ key: "ArrowLeft", orientation: "horizontal", currentIndex: 0, items }),
      3,
      "wraps from first tab to last enabled tab",
    );
    assert.equal(
      aria.resolveTabKeyIndex({ key: "ArrowRight", orientation: "horizontal", currentIndex: 3, items }),
      0,
      "wraps from last tab to first enabled tab",
    );
    assert.equal(
      aria.resolveTabKeyIndex({ key: "ArrowDown", orientation: "horizontal", currentIndex: 0, items }),
      null,
      "ignores vertical arrows in horizontal orientation",
    );

    // Vertical navigation
    assert.equal(
      aria.resolveTabKeyIndex({ key: "ArrowDown", orientation: "vertical", currentIndex: 0, items }),
      2,
      "skips disabled tab when moving down",
    );
    assert.equal(
      aria.resolveTabKeyIndex({ key: "ArrowUp", orientation: "vertical", currentIndex: 2, items }),
      0,
      "skips disabled tab when moving up",
    );
    assert.equal(
      aria.resolveTabKeyIndex({ key: "ArrowRight", orientation: "vertical", currentIndex: 0, items }),
      null,
      "ignores horizontal arrows in vertical orientation",
    );

    // Home and End in both orientations
    assert.equal(
      aria.resolveTabKeyIndex({ key: "Home", orientation: "horizontal", currentIndex: 3, items }),
      0,
    );
    assert.equal(
      aria.resolveTabKeyIndex({ key: "End", orientation: "vertical", currentIndex: 0, items }),
      3,
    );

    // All disabled returns null
    assert.equal(
      aria.resolveTabKeyIndex({
        key: "ArrowRight",
        orientation: "horizontal",
        currentIndex: 0,
        items: [{ id: "a", disabled: true }, { id: "b", disabled: true }],
      }),
      null,
    );

    // IME composition guard
    assert.equal(
      aria.resolveTabKeyIndex({
        key: "ArrowRight",
        orientation: "horizontal",
        currentIndex: 0,
        items,
        isComposing: true,
      }),
      null,
    );
    assert.equal(
      aria.resolveTabKeyIndex({
        key: "ArrowRight",
        orientation: "horizontal",
        currentIndex: 0,
        items,
        keyCode: 229,
      }),
      null,
    );

    // Split pane focus cycling
    assert.equal(aria.resolveSplitPaneFocusSide("primary", "toggle"), "secondary");
    assert.equal(aria.resolveSplitPaneFocusSide("secondary", "toggle"), "primary");
    assert.equal(aria.resolveSplitPaneFocusSide("primary", "secondary"), "secondary");
    assert.equal(aria.resolveSplitPaneFocusSide("secondary", "primary"), "primary");
  });

  it("synchronizes DOM ARIA attributes safely via syncAriaAttributes", async () => {
    const aria = await import(new URL("../src/ui/aria.ts", import.meta.url));
    aria.resetAriaIdCounterForTests();
    assert.equal(aria.createAriaId("tab"), "nsh-tab-1");
    assert.equal(aria.createAriaId("tab"), "nsh-tab-2");

    const attrs = new Map();
    const mockDoc = {
      querySelector(selector) {
        if (selector !== '[data-testid="test-trigger"]') return null;
        return {
          setAttribute(name, value) {
            attrs.set(name, value);
          },
          removeAttribute(name) {
            attrs.delete(name);
          },
        };
      },
    };

    assert.equal(
      aria.syncAriaAttributes(
        "test-trigger",
        {
          id: "settings-tab-general",
          "aria-expanded": true,
          "aria-pressed": false,
          "aria-controls": "settings-panel-general",
          "aria-labelledby": "settings-heading",
        },
        mockDoc,
      ),
      true,
    );
    assert.equal(attrs.get("id"), "settings-tab-general");
    assert.equal(attrs.get("aria-expanded"), "true");
    assert.equal(attrs.get("aria-pressed"), "false");
    assert.equal(attrs.get("aria-controls"), "settings-panel-general");
    assert.equal(attrs.get("aria-labelledby"), "settings-heading");

    // Gracefully no-ops when element or document is missing
    assert.equal(aria.syncAriaAttributes("missing-id", { "aria-expanded": false }, mockDoc), false);
    assert.equal(aria.syncAriaAttributes("test-trigger", { "aria-expanded": false }, null), false);
    assert.equal(aria.syncAriaAttributes(undefined, { "aria-expanded": false }, mockDoc), false);
  });

  it("verifies shared primitives and all migrated components expose required ARIA roles and states", async () => {
    const repoRoot = fileURLToPath(new URL("..", import.meta.url));
    const read = (rel) => readFile(join(repoRoot, rel), "utf8");
    const [
      tabsSrc,
      disclosureSrc,
      checkboxSrc,
      segmentedSrc,
      buttonSrc,
      uiIndexSrc,
      settingsSrc,
      inspectorSrc,
      sidebarSrc,
      appSrc,
      terminalDockSrc,
      terminalPaneSrc,
      transcriptSrc,
      messageRowsSrc,
      toolActivitySrc,
      botCardsSrc,
      composerSrc,
      changesTabSrc,
      filesTabSrc,
      integrationsSettingsSrc,
      superAgentSettingsSrc,
      centerHeaderSrc,
      newThreadSrc,
      projectDialogSrc,
      generalSettingsSrc,
    ] = await Promise.all([
      read("src/ui/tabs.tsx"),
      read("src/ui/disclosure.tsx"),
      read("src/ui/checkbox.tsx"),
      read("src/ui/segmented-control.tsx"),
      read("src/ui/button.tsx"),
      read("src/ui/index.ts"),
      read("src/components/Settings.tsx"),
      read("src/components/Inspector.tsx"),
      read("src/components/Sidebar.tsx"),
      read("App.tsx"),
      read("src/components/terminal/TerminalDock.tsx"),
      read("src/components/terminal/TerminalPane.tsx"),
      read("src/components/Transcript.tsx"),
      read("src/components/transcript/MessageRows.tsx"),
      read("src/components/transcript/ToolActivity.tsx"),
      read("src/components/transcript/BotCards.tsx"),
      read("src/components/Composer.tsx"),
      read("src/components/review/ChangesTab.tsx"),
      read("src/components/review/FilesTab.tsx"),
      read("src/components/settings/IntegrationsSettings.tsx"),
      read("src/components/settings/SuperAgentSettings.tsx"),
      read("src/components/CenterHeader.tsx"),
      read("src/components/NewThreadDialog.tsx"),
      read("src/components/ProjectDialog.tsx"),
      read("src/components/settings/GeneralSettings.tsx"),
    ]);

    // Shared primitives
    assert.match(tabsSrc, /Tab as BaseTab, Tabs as BaseTabs/);
    assert.match(tabsSrc, /resolveTabKeyIndex/);
    assert.match(tabsSrc, /role="tabpanel"/);
    assert.match(tabsSrc, /"aria-controls"/);
    assert.match(tabsSrc, /"aria-labelledby"/);

    assert.match(disclosureSrc, /Collapsible/);
    assert.match(disclosureSrc, /"aria-expanded"/);
    assert.match(disclosureSrc, /"aria-controls"/);
    assert.match(disclosureSrc, /middleAction\?: JSX\.Element/);
    assert.match(disclosureSrc, /trailingTrigger\?: JSX\.Element/);
    assert.match(disclosureSrc, /trailingTriggerTestId/);

    // Icon-only Checkbox omits empty label wrapper and horizontal gap
    assert.match(checkboxSrc, /hasLabel/);
    assert.match(checkboxSrc, /hasContent\(\) \? "gap-2" : "justify-center"/);
    assert.match(checkboxSrc, /hasLabel\(\) \? \(/);

    assert.match(segmentedSrc, /<ToggleGroup[\s\S]{0,120}accessibilityLabel=\{props\.accessibilityLabel\}/);

    assert.match(buttonSrc, /expanded\?: boolean/);
    assert.match(buttonSrc, /pressed\?: boolean/);
    assert.match(buttonSrc, /"aria-expanded": own\.expanded/);
    assert.match(buttonSrc, /"aria-pressed": own\.pressed/);

    assert.match(uiIndexSrc, /export \{ Disclosure, type DisclosureProps \} from "\.\/disclosure"/);
    assert.match(uiIndexSrc, /export \{ Tab, TabPanel, type TabPanelProps, type TabProps, Tabs, type TabsProps \} from "\.\/tabs"/);

    // Settings.tsx: direct Tabs -> Tab ownership in regular & compact views + TabPanel
    assert.doesNotMatch(settingsSrc, /role="tablist"/);
    assert.doesNotMatch(settingsSrc, /role="tab"/);
    assert.match(settingsSrc, /<Tabs[\s\S]{0,200}orientation="vertical"/);
    assert.match(settingsSrc, /<Tabs[\s\S]{0,200}orientation="horizontal"/);
    assert.match(settingsSrc, /<TabPanel/);

    // Inspector.tsx: shared Tabs/Tab/TabPanel
    assert.match(inspectorSrc, /from "\.\.\/ui\/tabs"/);
    assert.match(inspectorSrc, /<TabPanel/);

    // Sidebar.tsx + App.tsx: shared SegmentedControl (ToggleGroup/Toggle) for stage & filter, older Disclosure, main TabPanel
    assert.doesNotMatch(sidebarSrc, /role="tablist"/);
    assert.doesNotMatch(sidebarSrc, /role="tab"/);
    assert.match(sidebarSrc, /<SegmentedControl[\s\S]{0,160}accessibilityLabel="主舞台模式切换"/);
    assert.match(sidebarSrc, /<SegmentedControl[\s\S]{0,160}accessibilityLabel="线程快速筛选"/);
    assert.match(sidebarSrc, /<Disclosure[\s\S]{0,200}切换以往的对话/);
    assert.match(appSrc, /<TabPanel[\s\S]{0,160}panelId="main-stage-panel"/);

    // TerminalDock.tsx + TerminalPane.tsx: Tabs/Tab/TabPanel + keyboard split pane focus, zero View onPress, input bar expanded & zoom pressed
    assert.match(terminalDockSrc, /<Tabs[\s\S]{0,240}accessibilityLabel="终端标签页"/);
    assert.match(terminalDockSrc, /<TabPanel/);
    assert.doesNotMatch(terminalDockSrc, /<View[^>]*onPress=/);
    assert.match(terminalDockSrc, /keymap\.bind\("mod\+alt\+\["/);
    assert.match(terminalDockSrc, /keymap\.bind\("mod\+alt\+\]"/);
    assert.match(terminalDockSrc, /<ToggleGroup accessibilityLabel="分屏窗格焦点"/);
    assert.match(terminalPaneSrc, /<Toggle[\s\S]{0,180}pressed=\{props\.isFocusedSide === true\}/);
    assert.match(terminalPaneSrc, /<Button[\s\S]{0,220}expanded=\{showInputBar\(\)\}[\s\S]{0,220}accessibilityLabel="输入框"/);
    assert.match(terminalPaneSrc, /<Toggle[\s\S]{0,180}pressed=\{isZoomed\(\)\}[\s\S]{0,180}accessibilityLabel="放大或还原窗格"/);

    // Disclosures in Transcript.tsx, MessageRows.tsx, ToolActivity.tsx, and BotCards.tsx
    assert.match(transcriptSrc, /<Disclosure[\s\S]{0,180}展开或收起任务计划/);
    assert.doesNotMatch(messageRowsSrc, /<Collapsible\b/);
    assert.match(messageRowsSrc, /<Disclosure[\s\S]{0,240}展开或收起思考过程/);
    assert.doesNotMatch(toolActivitySrc, /<Collapsible\b/);
    assert.match(toolActivitySrc, /<Disclosure[\s\S]{0,240}展开或收起 \$\{props\.call\.label\} 详情/);
    assert.match(toolActivitySrc, /middleAction=/);
    assert.match(toolActivitySrc, /trailingTrigger=/);
    assert.match(toolActivitySrc, /<Disclosure[\s\S]{0,240}展开或收起 \$\{props\.item\.calls\.length\} 个工具步骤/);
    assert.match(botCardsSrc, /<Disclosure[\s\S]{0,180}ARIA_LABELS\.toggleManagedSessions/);
    assert.match(botCardsSrc, /<Button[\s\S]{0,200}expanded=\{commandExpanded\(\)\}[\s\S]{0,120}展开完整命令/);

    // Composer.tsx: ComposerConfigTrigger + nested model picker ARIA sync, ApprovalCard command expanded
    assert.match(composerSrc, /syncAriaAttributes\(configTriggerTestId,\s*\{\s*"aria-expanded": open,\s*"aria-controls": configPanelId/);
    assert.match(composerSrc, /syncAriaAttributes\(modelTriggerTestId,\s*\{\s*"aria-expanded": modelOpen,\s*"aria-controls": modelPanelId/);
    assert.match(composerSrc, /<Button[\s\S]{0,200}expanded=\{commandExpanded\(\)\}[\s\S]{0,120}展开完整命令/);

    // ChangesTab.tsx: Checkbox for staging, pressed on split/wrap/draft, conditional expanded on PR button
    assert.match(changesTabSrc, /<Checkbox[\s\S]{0,220}checked=\{staged\(\)\}[\s\S]{0,320}ariaToggleStagePath/);
    assert.match(changesTabSrc, /pressed=\{diffLayoutMode\(\) === "split"\}/);
    assert.match(changesTabSrc, /pressed=\{diffSoftWrap\(\)\}/);
    assert.match(changesTabSrc, /pressed=\{prDraft\(\)\}/);
    assert.match(changesTabSrc, /expanded=\{prStatusData\(\)\?\.hasPr && prStatusData\(\)\?\.url \? undefined : prFormOpen\(\)\}/);

    // FilesTab.tsx: expanded on tree drawer & in-file search, pressed on soft wrap
    assert.match(filesTabSrc, /<Button[\s\S]{0,180}expanded=\{treeDrawerOpen\(\)\}/);
    assert.match(filesTabSrc, /<Button[\s\S]{0,180}expanded=\{findOpen\(\)\}/);
    assert.match(filesTabSrc, /<Button[\s\S]{0,180}pressed=\{editorSoftWrap\(\)\}/);

    // IntegrationsSettings.tsx & SuperAgentSettings.tsx: expanded on form drawers, ToggleGroup/Toggle for Herdr hosts
    assert.match(integrationsSettingsSrc, /<Button[\s\S]{0,180}expanded=\{addingMcp\(\)\}/);
    assert.match(integrationsSettingsSrc, /<ToggleGroup accessibilityLabel="远程主机"/);
    assert.match(integrationsSettingsSrc, /<Toggle[\s\S]{0,160}pressed=\{herdrMachine\(\) === "local"\}/);
    assert.match(superAgentSettingsSrc, /<Button[\s\S]{0,180}expanded=\{agentProfileDraft\(\)\.open\}/);

    // CenterHeader.tsx drawer expanded & terminal pressed states
    assert.match(centerHeaderSrc, /expanded=\{dockSidebar\(\) \? !sidebarCollapsed\(\) : sidebarOpen\(\)\}/);
    assert.match(centerHeaderSrc, /expanded=\{inspectorOpen\(\) && reviewTab\(\) === "changes"\}/);
    assert.match(centerHeaderSrc, /pressed=\{terminalActive\(\)\}/);
    assert.match(centerHeaderSrc, /expanded=\{inspectorOpen\(\) && reviewTab\(\) === "files"\}/);
    assert.match(centerHeaderSrc, /expanded=\{inspectorOpen\(\)\}/);

    // NewThreadDialog.tsx & ProjectDialog.tsx ToggleGroup / Toggle for presets, machines, models, projects, workspaces, branches
    assert.match(newThreadSrc, /<ToggleGroup accessibilityLabel="终端预设"/);
    assert.match(newThreadSrc, /<ToggleGroup accessibilityLabel="目标主机"/);
    assert.match(newThreadSrc, /<ToggleGroup accessibilityLabel="选择参与模型"/);
    assert.match(newThreadSrc, /<ToggleGroup accessibilityLabel="所属项目"/);
    assert.match(newThreadSrc, /<ToggleGroup accessibilityLabel="工作区目录"/);
    assert.match(newThreadSrc, /<ToggleGroup accessibilityLabel="基线分支"/);
    assert.match(projectDialogSrc, /<ToggleGroup accessibilityLabel="主工作区目录"/);

    // GeneralSettings.tsx RadioGroup / Radio for theme presets
    assert.doesNotMatch(generalSettingsSrc, /role="radiogroup"/);
    assert.doesNotMatch(generalSettingsSrc, /role="radio"/);
    assert.match(generalSettingsSrc, /<RadioGroup class="flex-row flex-wrap gap-2\.5" accessibilityLabel="配色方案">/);

    // Monochrome guardrail across new UI modules
    for (const [name, src] of [
      ["src/ui/aria.ts", await read("src/ui/aria.ts")],
      ["src/ui/tabs.tsx", tabsSrc],
      ["src/ui/disclosure.tsx", disclosureSrc],
      ["src/ui/checkbox.tsx", checkboxSrc],
    ]) {
      assert.equal(/\btext-primary(?!-foreground)\b/.test(src), false, `${name} must not use bare text-primary`);
    }
  });
});

describe("Transcript grouping, history metadata index, search memoization, and benchmark", () => {
  function createReactiveRuntime() {
    let activeComputed = null;
    function signal(initial) {
      let value = initial;
      const subs = new Set();
      function read() {
        if (activeComputed) {
          subs.add(activeComputed);
          activeComputed.deps.add(subs);
        }
        return value;
      }
      read.set = (next) => {
        if (Object.is(value, next)) return;
        value = next;
        for (const sub of Array.from(subs)) sub.markDirty();
      };
      return read;
    }
    function computed(fn) {
      let value;
      let dirty = true;
      const subs = new Set();
      const node = {
        deps: new Set(),
        markDirty() {
          if (dirty) return;
          dirty = true;
          for (const sub of Array.from(subs)) sub.markDirty();
        },
      };
      return function read() {
        if (activeComputed) {
          subs.add(activeComputed);
          activeComputed.deps.add(subs);
        }
        if (dirty) {
          for (const depSet of node.deps) depSet.delete(node);
          node.deps.clear();
          const prev = activeComputed;
          activeComputed = node;
          try {
            value = fn();
            dirty = false;
          } finally {
            activeComputed = prev;
          }
        }
        return value;
      };
    }
    return { signal, computed };
  }

  function makeSyntheticTranscript(count) {
    const items = [];
    for (let i = 0; i < count; i += 1) {
      const mod = i % 4;
      if (mod === 0) {
        items.push({
          id: `s1:user-${i}`,
          kind: "user",
          text: `Turn ${i}: investigate RetryPolicy latency spike in src/store.ts`,
        });
      } else if (mod === 1) {
        items.push({
          id: `s1:reasoning-${i}`,
          kind: "reasoning",
          text: `Analyzing trace step ${i} for RetryPolicy and grouping cache behavior`,
          charCount: 70,
        });
      } else if (mod === 2) {
        items.push({
          id: `s1:tool-${i}`,
          kind: "tool_group",
          calls: [
            {
              id: `call-${i}-a`,
              name: "read_file",
              label: "读取文件",
              icon: "file",
              category: "read",
              summary: `src/module-${i % 17}.ts`,
              output: `export function handler${i}() { return "RetryPolicy-${i}"; }`,
              status: "done",
              changes: [{ path: `src/module-${i % 17}.ts`, kind: "modified", added: 4, removed: 1 }],
            },
            {
              id: `call-${i}-b`,
              name: "run_command",
              label: "执行命令",
              icon: "terminal",
              category: "command",
              summary: "npm test",
              command: "npm test",
              commandResult: { stdout: `pass ${i} RetryPolicy ok`, stderr: "", exitCode: 0, signal: null },
              status: "done",
            },
          ],
        });
      } else {
        items.push({
          id: `s1:assistant-${i}`,
          kind: "assistant",
          text: `Completed turn ${i}: updated RetryPolicy memoization and verified output.`,
        });
      }
    }
    return items;
  }

  it("matches groupTranscriptEntries identically across empty, history-only, trailing-trace, and live-streaming transcripts", () => {
    const u0 = { id: "s1:user-0", kind: "user", text: "Hello" };
    const r1 = { id: "s1:reasoning-1", kind: "reasoning", text: "Thinking 1", charCount: 10 };
    const t1 = {
      id: "s1:tool-1",
      kind: "tool_group",
      calls: [{ id: "c1", name: "read_file", label: "读取", icon: "file", category: "read", summary: "a.ts", status: "done" }],
    };
    const a1 = { id: "s1:assistant-1", kind: "assistant", text: "Done 1" };
    const optUser = { id: "s1:user-2", kind: "user", text: "Follow up", optimistic: true };
    const liveReasoning = { id: "s1:reasoning-gen:g2", kind: "reasoning", text: "Live thinking", charCount: 13, live: true };
    const liveAssistant = { id: "s1:assistant-gen:g2", kind: "assistant", text: "Live reply", live: true };

    const cases = [
      { name: "empty", history: [], liveTail: [] },
      { name: "empty + live reasoning & assistant", history: [], liveTail: [liveReasoning, liveAssistant] },
      { name: "history-only", history: [u0, r1, t1, a1], liveTail: [] },
      { name: "trailing-trace + live reasoning", history: [u0, r1, t1], liveTail: [liveReasoning] },
      { name: "trailing-trace + live reasoning + live assistant", history: [u0, r1, t1], liveTail: [liveReasoning, liveAssistant] },
      { name: "trailing-trace + optimistic user + live reasoning + live assistant", history: [u0, r1, t1], liveTail: [optUser, liveReasoning, liveAssistant] },
      { name: "trailing-single + live reasoning + live assistant", history: [u0, a1], liveTail: [liveReasoning, liveAssistant] },
    ];

    for (const tc of cases) {
      const groupedHistory = groupTranscriptEntries(tc.history);
      const merged = mergeGroupedTranscriptTail(groupedHistory, tc.liveTail);
      const expected = groupTranscriptEntries([...tc.history, ...tc.liveTail]);
      assert.deepEqual(merged, expected, `Mismatch for case: ${tc.name}`);
      if (tc.liveTail.length === 0) {
        assert.equal(merged, groupedHistory, `Expected zero-copy identity for ${tc.name}`);
      }
    }

    // Verify trace:<firstId> stability and object identity preservation for earlier entries.
    const trailingTraceHistory = groupTranscriptEntries([u0, r1, t1]);
    const withLiveReasoning = mergeGroupedTranscriptTail(trailingTraceHistory, [liveReasoning]);
    assert.equal(withLiveReasoning.length, 2);
    assert.equal(withLiveReasoning[0], trailingTraceHistory[0], "Preceding history entry reference must be preserved");
    assert.equal(withLiveReasoning[1].id, `trace:${r1.id}`, "Trailing trace must preserve exact trace:<firstId> key");
    assert.equal(withLiveReasoning[1].steps.length, 3);
  });

  it("builds O(1) history metadata index and caches extracted searchable text in WeakMap", () => {
    const history = makeSyntheticTranscript(20);
    const index = buildHistoryMetadataIndex(history);
    assert.equal(index.itemIds.size, 20);
    assert.equal(index.itemIds.has("s1:assistant-19"), true);
    assert.equal(index.itemIds.has("s1:missing"), false);
    assert.equal(index.lastUserText, history[16].text);
    assert.equal(index.lastReasoning, history[17]);
    assert.equal(index.lastAssistant, history[19]);

    const emptyIndex = buildHistoryMetadataIndex([]);
    assert.equal(emptyIndex.itemIds.size, 0);
    assert.equal(emptyIndex.lastAssistant, undefined);
    assert.equal(emptyIndex.lastReasoning, undefined);
    assert.equal(emptyIndex.lastUserText, undefined);

    // Verify WeakMap avoids re-reading entry text across repeated search keystrokes.
    let textReads = 0;
    const trackedEntry = {
      id: "tracked:0",
      kind: "single",
      item: {
        id: "tracked:0",
        kind: "assistant",
        get text() {
          textReads += 1;
          return "Memoized RetryPolicy Search Target";
        },
      },
    };
    const m1 = findTranscriptMatches([trackedEntry], "retry");
    const m2 = findTranscriptMatches([trackedEntry], "retrypolicy");
    const m3 = findTranscriptMatches([trackedEntry], "target");
    assert.equal(m1.length, 1);
    assert.equal(m2.length, 1);
    assert.equal(m3.length, 1);
    assert.equal(textReads, 1, "WeakMap cache should extract searchable text only once per entry reference");
  });

  it("memoizes groupedEntries, searchMatches, and activeSearchEntryId on a 500-entry transcript", async () => {
    const { signal, computed } = createReactiveRuntime();
    const history = makeSyntheticTranscript(500);
    const historySig = signal(history);
    const liveAssistantSig = signal(undefined);
    const searchOpenSig = signal(true);
    const searchQuerySig = signal("");
    const searchMatchIndexSig = signal(0);

    let groupHistoryCalls = 0;
    let mergeTailCalls = 0;
    let findMatchesCalls = 0;
    let activeIdCalls = 0;

    const groupedHistoryEntries = computed(() => {
      groupHistoryCalls += 1;
      return groupTranscriptEntries(historySig());
    });
    const groupedEntries = computed(() => {
      const assistant = liveAssistantSig();
      if (!assistant) return groupedHistoryEntries();
      mergeTailCalls += 1;
      return mergeGroupedTranscriptTail(groupedHistoryEntries(), [assistant]);
    });
    const searchMatches = computed(() => {
      if (!searchOpenSig()) return [];
      findMatchesCalls += 1;
      return findTranscriptMatches(groupedEntries(), searchQuerySig());
    });
    const activeSearchEntryId = computed(() => {
      activeIdCalls += 1;
      const matches = searchMatches();
      if (matches.length === 0) return undefined;
      const idx = Math.max(0, Math.min(searchMatchIndexSig(), matches.length - 1));
      return matches[idx]?.entryId;
    });

    // Simulate typing a query with 5 search bar bindings + N row closures reading activeSearchEntryId().
    searchQuerySig.set("retrypolicy");
    const entries = groupedEntries();
    for (let i = 0; i < 5; i += 1) searchMatches();
    for (let i = 0; i < entries.length; i += 1) activeSearchEntryId();

    assert.equal(groupHistoryCalls, 1, "History should be grouped once");
    assert.equal(findMatchesCalls, 1, "findTranscriptMatches must run once per keystroke, not N + 5 times");
    assert.equal(activeIdCalls, 1, "activeSearchEntryId must run once per keystroke, not once per row");

    // Stepping searchMatchIndex recomputes only activeSearchEntryId, not grouping or matching.
    const matches = searchMatches();
    assert.ok(matches.length > 100);
    const nextIdx = stepSearchIndex(searchMatchIndexSig(), matches.length, 1);
    searchMatchIndexSig.set(nextIdx);
    for (let i = 0; i < 5; i += 1) searchMatches();
    for (let i = 0; i < entries.length; i += 1) activeSearchEntryId();

    assert.equal(groupHistoryCalls, 1, "Stepping search index must not re-group history");
    assert.equal(findMatchesCalls, 1, "Stepping search index must not re-run findTranscriptMatches");
    assert.equal(activeIdCalls, 2, "Stepping search index must recompute only activeSearchEntryId once");
    assert.equal(activeSearchEntryId(), matches[nextIdx].entryId);

    // Streaming updates merge only the live tail without re-grouping committed history.
    liveAssistantSig.set({ id: "s1:assistant-gen:live", kind: "assistant", text: "chunk 1", live: true });
    groupedEntries();
    liveAssistantSig.set({ id: "s1:assistant-gen:live", kind: "assistant", text: "chunk 1 chunk 2", live: true });
    groupedEntries();
    assert.equal(groupHistoryCalls, 1, "Live streaming chunks must not re-group committed history");
    assert.equal(mergeTailCalls, 2, "Live streaming chunks should only merge the trailing live item");

    // Source-level regression guards: fail if memoization in Transcript.tsx or store.ts is reverted.
    const repoRoot = fileURLToPath(new URL("..", import.meta.url));
    const [transcriptSrc, storeSrc] = await Promise.all([
      readFile(join(repoRoot, "src/components/Transcript.tsx"), "utf8"),
      readFile(join(repoRoot, "src/store.ts"), "utf8"),
    ]);
    assert.match(transcriptSrc, /const\s+groupedHistoryEntries\s*=\s*computed\(/);
    assert.match(transcriptSrc, /const\s+groupedEntries\s*=\s*computed\(/);
    assert.match(transcriptSrc, /const\s+searchMatches\s*=\s*computed\(/);
    assert.match(transcriptSrc, /const\s+activeSearchEntryId\s*=\s*computed\(/);
    assert.doesNotMatch(transcriptSrc, /const\s+groupedEntries\s*=\s*\(\)\s*=>/);
    assert.doesNotMatch(transcriptSrc, /const\s+searchMatches\s*=\s*\(\)\s*=>/);
    assert.doesNotMatch(transcriptSrc, /const\s+activeSearchEntryId\s*=\s*\(\)\s*=>/);
    assert.match(storeSrc, /export\s+const\s+historyMetadataIndex\s*=\s*computed</);
    assert.match(storeSrc, /export\s+const\s+optimisticUserItem\s*=\s*computed</);
    assert.match(storeSrc, /const\s*\{\s*itemIds,\s*lastReasoning\s*\}\s*=\s*historyMetadataIndex\(\)/);
    assert.match(storeSrc, /const\s*\{\s*itemIds,\s*lastAssistant\s*\}\s*=\s*historyMetadataIndex\(\)/);
  });

  it("benchmark: 100 streaming flushes and 20 search keystrokes on a 500-item transcript", (t) => {
    const { signal, computed } = createReactiveRuntime();
    const history = makeSyntheticTranscript(500);
    const liveId = "s1:assistant-gen:bench";
    const queries = [
      "r", "re", "ret", "retr", "retry", "retryp", "retrypo", "retrypol", "retrypoli", "retrypolic",
      "retrypolicy", "src", "src/", "src/m", "src/mo", "src/mod", "npm", "npm ", "npm t", "npm test",
    ];

    // --- 1. Streaming flush benchmark (100 flushes on 500-item history) ---
    let baselineScanOps = 0;
    const t0StreamBase = performance.now();
    for (let f = 0; f < 100; f += 1) {
      let found = false;
      for (let i = history.length - 1; i >= 0; i -= 1) {
        baselineScanOps += 1;
        if (history[i].id === liveId) {
          found = true;
          break;
        }
      }
      const liveItem = found ? undefined : { id: liveId, kind: "assistant", text: `Streaming token ${f}`, live: true };
      const all = liveItem ? [...history, liveItem] : history;
      groupTranscriptEntries(all);
    }
    const streamBaselineMs = performance.now() - t0StreamBase;

    const historySig = signal(history);
    const historyIndex = computed(() => buildHistoryMetadataIndex(historySig()));
    const groupedHistory = computed(() => groupTranscriptEntries(historySig()));
    // Prime committed history caches once (prior to streaming).
    historyIndex();
    groupedHistory();

    let optimizedScanOps = 0;
    const t0StreamOpt = performance.now();
    for (let f = 0; f < 100; f += 1) {
      optimizedScanOps += 1;
      const found = historyIndex().itemIds.has(liveId);
      const liveItem = found ? undefined : { id: liveId, kind: "assistant", text: `Streaming token ${f}`, live: true };
      mergeGroupedTranscriptTail(groupedHistory(), liveItem ? [liveItem] : []);
    }
    const streamOptimizedMs = performance.now() - t0StreamOpt;

    // --- 2. Search keystroke benchmark (20 keystrokes on 500-item transcript) ---
    // Baseline: unmemoized groupedEntries/searchMatches/activeSearchEntryId evaluated across 5 search bar bindings + N rows.
    const rawGroupedCount = groupTranscriptEntries(history).length;
    let baselineSearchCalls = 0;
    const t0SearchBase = performance.now();
    for (const q of queries) {
      const unmemoGrouped = () => groupTranscriptEntries(history);
      const unmemoMatches = () => {
        baselineSearchCalls += 1;
        return findTranscriptMatches(unmemoGrouped(), q);
      };
      const unmemoActiveId = () => {
        const m = unmemoMatches();
        return m.length > 0 ? m[0].entryId : undefined;
      };
      for (let b = 0; b < 5; b += 1) unmemoMatches();
      for (let r = 0; r < rawGroupedCount; r += 1) unmemoActiveId();
    }
    const searchBaselineMs = performance.now() - t0SearchBase;

    const searchQuerySig = signal("");
    const searchMatchIndexSig = signal(0);
    let optimizedSearchCalls = 0;
    const memoMatches = computed(() => {
      optimizedSearchCalls += 1;
      return findTranscriptMatches(groupedHistory(), searchQuerySig());
    });
    const memoActiveId = computed(() => {
      const m = memoMatches();
      if (m.length === 0) return undefined;
      const idx = Math.max(0, Math.min(searchMatchIndexSig(), m.length - 1));
      return m[idx]?.entryId;
    });

    const t0SearchOpt = performance.now();
    for (const q of queries) {
      searchMatchIndexSig.set(0);
      searchQuerySig.set(q);
      for (let b = 0; b < 5; b += 1) memoMatches();
      for (let r = 0; r < rawGroupedCount; r += 1) memoActiveId();
    }
    const searchOptimizedMs = performance.now() - t0SearchOpt;

    t.diagnostic(
      `[benchmark 500 items] streaming(100 flushes): baseline=${streamBaselineMs.toFixed(2)}ms (${baselineScanOps} history scans) vs optimized=${streamOptimizedMs.toFixed(2)}ms (${optimizedScanOps} O(1) lookups)`,
    );
    t.diagnostic(
      `[benchmark 500 items] search(20 keystrokes, ${rawGroupedCount} rows): baseline=${searchBaselineMs.toFixed(2)}ms (${baselineSearchCalls} findTranscriptMatches calls) vs optimized=${searchOptimizedMs.toFixed(2)}ms (${optimizedSearchCalls} findTranscriptMatches calls)`,
    );

    assert.equal(baselineScanOps, 500 * 100);
    assert.equal(optimizedScanOps, 100);
    assert.equal(baselineSearchCalls, 20 * (rawGroupedCount + 5));
    assert.equal(optimizedSearchCalls, 20);
    assert.ok(
      baselineSearchCalls / optimizedSearchCalls >= 100,
      `Expected >=100x reduction in search calls, got ${baselineSearchCalls} vs ${optimizedSearchCalls}`,
    );
    assert.ok(
      searchOptimizedMs < searchBaselineMs / 10,
      `Expected >=10x faster search keystrokes: baseline=${searchBaselineMs.toFixed(2)}ms, optimized=${searchOptimizedMs.toFixed(2)}ms`,
    );
    assert.ok(
      streamOptimizedMs < streamBaselineMs,
      `Expected faster streaming flushes: baseline=${streamBaselineMs.toFixed(2)}ms, optimized=${streamOptimizedMs.toFixed(2)}ms`,
    );
  });
});

describe("herdr-bridge: version caching & in-flight list coalescing", () => {
  async function withFakeHc(t) {
    const dir = await tempDirectory(t, "fake-hc");
    const logPath = join(dir, "invocations.log");
    const hcPath = join(dir, "hc");
    const script = [
      `#!${process.execPath}`,
      `import { appendFileSync } from "node:fs";`,
      `const args = process.argv.slice(2);`,
      `appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(args) + "\\n");`,
      `const sleep = (ms) => new Promise((r) => setTimeout(r, ms));`,
      `if (args[0] === "--version") {`,
      `  await sleep(30);`,
      `  process.stdout.write("hc 0.9.42\\n");`,
      `} else if (args[0] === "ls") {`,
      `  await sleep(60);`,
      `  process.stdout.write(JSON.stringify([{ id: "t1", name: "dev", machine: "local", state: "idle", command: "bash" }]));`,
      `} else if (args[0] === "machine" && args[1] === "ls") {`,
      `  await sleep(60);`,
      `  process.stdout.write(JSON.stringify([{ name: "m1", target: "ssh://box", status: "ready" }]));`,
      `} else {`,
      `  process.stdout.write("{}");`,
      `}`,
    ].join("\n");
    await writeFile(hcPath, script, { mode: 0o755 });
    await chmod(hcPath, 0o755);

    const prevPath = process.env.PATH ?? "";
    process.env.PATH = `${dir}:${prevPath}`;
    t.after(() => {
      process.env.PATH = prevPath;
    });

    const readLog = async () => {
      const raw = await readFile(logPath, "utf8").catch(() => "");
      return raw
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    };
    return { dir, hcPath, readLog };
  }

  it("caches hc --version across concurrent and repeated status() calls", async (t) => {
    const { hcPath, readLog } = await withFakeHc(t);
    const bridge = await createHerdrBridge({ ptyManager: {} });
    assert.equal(bridge.available, true);
    assert.equal(bridge.binary, hcPath);

    // Concurrent initial probes share one hc --version subprocess
    const [s1, s2, s3] = await Promise.all([bridge.status(), bridge.status(), bridge.status()]);
    assert.equal(s1.available, true);
    assert.equal(s1.version, "hc 0.9.42");
    assert.deepEqual(s2, s1);
    assert.deepEqual(s3, s1);

    // Mutating returned object must not corrupt cached status
    s1.version = "mutated";

    // Subsequent sequential probes reuse cache without spawning hc --version again
    const s4 = await bridge.status();
    const s5 = await bridge.status();
    assert.equal(s4.version, "hc 0.9.42");
    assert.deepEqual(s5, s4);

    const calls = await readLog();
    const versionCalls = calls.filter((argv) => argv[0] === "--version");
    assert.equal(versionCalls.length, 1, `Expected hc --version to run once, got ${versionCalls.length}`);
  });

  it("coalesces concurrent listTerminals() and listMachines() across HTTP and control-socket callers", async (t) => {
    const { dir, readLog } = await withFakeHc(t);
    const bridge = await createHerdrBridge({ ptyManager: {} });
    const fleetStore = createFleetStore(dir);
    const authManager = createAuthManager({ runDir: dir, host: "127.0.0.1", enabled: false });
    const ptyManager = {
      listPanes: () => [],
      getPresets: () => [],
    };
    const controlHandler = createControlPlaneHandler({
      authManager,
      fleetStore,
      ptyManager,
      herdrBridge: bridge,
      runtimeMeta: { workspace: dir },
      getFleetCursor: () => 0,
      securityHeaders: () => ({}),
    });
    const runDir = join(dir, "run");
    const socketPath = join(runDir, "control.sock");
    const controlSocket = createControlSocket({
      runDir,
      socketPath,
      ptyManager,
      fleetStore,
      herdrBridge: bridge,
    });
    await controlSocket.start();
    t.after(() => controlSocket.close());
    const ctlClient = createControlClient(socketPath);

    // Fire concurrent listTerminals via direct bridge, HTTP route, and control socket
    const [tDirect, tHttp, tSock] = await Promise.all([
      bridge.listTerminals(),
      callControl(controlHandler, "/api/herdr/list", undefined, "127.0.0.1"),
      ctlClient.call("herdr.list"),
    ]);
    assert.equal(tDirect.terminals.length, 1);
    assert.equal(tHttp.body.terminals.length, 1);
    assert.equal(tSock.terminals.length, 1);

    // Fire concurrent listMachines via direct bridge, HTTP route, and control socket
    const [mDirect, mHttp, mSock] = await Promise.all([
      bridge.listMachines(),
      callControl(controlHandler, "/api/herdr/machines", undefined, "127.0.0.1"),
      ctlClient.call("herdr.machines"),
    ]);
    assert.equal(mDirect.machines.length, 1);
    assert.equal(mHttp.body.machines.length, 1);
    assert.equal(mSock.machines.length, 1);

    const callsAfterConcurrent = await readLog();
    assert.equal(
      callsAfterConcurrent.filter((argv) => argv[0] === "ls").length,
      1,
      "Concurrent listTerminals() calls must share a single hc ls subprocess",
    );
    assert.equal(
      callsAfterConcurrent.filter((argv) => argv[0] === "machine").length,
      1,
      "Concurrent listMachines() calls must share a single hc machine ls subprocess",
    );

    // A subsequent call after settlement must execute a fresh subprocess
    await Promise.all([bridge.listTerminals(), bridge.listMachines()]);
    const callsAfterFollowup = await readLog();
    assert.equal(callsAfterFollowup.filter((argv) => argv[0] === "ls").length, 2);
    assert.equal(callsAfterFollowup.filter((argv) => argv[0] === "machine").length, 2);
  });
});

describe("Sidebar diff counts, draft set stability, selector memoization, and benchmark", () => {
  let hooksRegistered = false;
  let fleetModPromise;
  let sidebarModelModPromise;
  let triageModelModPromise;

  function loadSidebarModules() {
    if (!hooksRegistered) {
      hooksRegistered = true;
      registerHooks({
        resolve(specifier, context, nextResolve) {
          if (
            context.parentURL?.includes("/src/") &&
            specifier.startsWith(".") &&
            !specifier.endsWith(".ts") &&
            !specifier.endsWith(".tsx") &&
            !specifier.endsWith(".js") &&
            !specifier.endsWith(".mjs")
          ) {
            return nextResolve(`${specifier}.ts`, context);
          }
          return nextResolve(specifier, context);
        },
      });
    }
    fleetModPromise ??= import("../src/fleet.ts");
    sidebarModelModPromise ??= import("../src/sidebar-model.ts");
    triageModelModPromise ??= import("../src/triage-model.ts");
    return Promise.all([fleetModPromise, sidebarModelModPromise, triageModelModPromise]);
  }

  // Faithful push-pull reactive runtime where computed only bumps its version
  // when !Object.is(prev, next), matching NSH signal/computed invalidation.
  function createVersionedReactiveRuntime() {
    let activeComputed = null;

    function signal(initial) {
      let value = initial;
      const node = {
        version: 0,
        refresh() {},
      };
      function read() {
        if (activeComputed) {
          activeComputed.deps.set(node, node.version);
        }
        return value;
      }
      read.set = (next) => {
        if (Object.is(value, next)) return;
        value = next;
        node.version += 1;
      };
      read.update = (updater) => read.set(updater(value));
      return read;
    }

    function computed(fn) {
      let value;
      let initialized = false;
      const node = {
        version: 0,
        deps: new Map(),
        refresh() {
          if (initialized) {
            let changed = false;
            for (const [dep, seenVersion] of node.deps.entries()) {
              dep.refresh();
              if (dep.version !== seenVersion) {
                changed = true;
                break;
              }
            }
            if (!changed) return;
          }
          node.deps.clear();
          const prev = activeComputed;
          activeComputed = node;
          try {
            const next = fn();
            if (!initialized || !Object.is(value, next)) {
              value = next;
              node.version += 1;
            }
            initialized = true;
          } finally {
            activeComputed = prev;
          }
        },
      };
      return function read() {
        node.refresh();
        if (activeComputed) {
          activeComputed.deps.set(node, node.version);
        }
        return value;
      };
    }

    return { signal, computed };
  }

  function makeSyntheticChange(index, hunkLines = 6) {
    const lines = [];
    for (let l = 0; l < hunkLines; l += 1) {
      lines.push({
        op: l % 3 === 0 ? "insert" : l % 3 === 1 ? "delete" : "context",
        text: `const line_${index}_${l} = "payload-${index}-${l}";\n`,
      });
    }
    return {
      path: `src/module-${index}.ts`,
      kind: index % 5 === 0 ? "created" : "modified",
      patch: {
        added: (index % 7) + 2,
        removed: (index % 4) + 1,
        hunks: [{ oldStart: 1, oldLines: hunkLines, newStart: 1, newLines: hunkLines, lines }],
      },
    };
  }

  function makeSyntheticSnapshot(sessionId, changeCount, seed = 0, hunkLines = 6) {
    const changes = [];
    for (let i = 0; i < changeCount; i += 1) {
      changes.push(makeSyntheticChange(i + seed, hunkLines));
    }
    return {
      id: sessionId,
      title: `Session ${sessionId}`,
      workspace: "/repo/app",
      model: "claude-sonnet",
      status: "completed",
      updatedAt: "2026-12-20T12:00:00.000Z",
      messages: [],
      events: [],
      changes,
    };
  }

  function makeSidebarGroupsFixture(sessionCount) {
    const active = [];
    const recent = [];
    const older = [];
    const attentionById = {};
    for (let i = 0; i < sessionCount; i += 1) {
      const id = `s-${i}`;
      const session = {
        id,
        title: `Thread ${i}: optimize sidebar diff memoization`,
        workspace: "/repo/app",
        updatedAt: `2026-12-${String(10 + (i % 10)).padStart(2, "0")}T12:00:00.000Z`,
        status: i < 10 ? "running" : "completed",
      };
      if (i < 15) {
        active.push(session);
        attentionById[id] = i % 2 === 0 ? "blocked" : "working";
      } else if (i < 60) {
        recent.push(session);
        attentionById[id] = i % 3 === 0 ? "done" : "idle";
      } else {
        older.push(session);
        attentionById[id] = "idle";
      }
    }
    return { groups: { active, recent, older }, attentionById };
  }

  it("matches aggregateSessionChanges counts identically, caches in WeakMap, and never formats unified patches", async () => {
    const [fleet] = await loadSidebarModules();
    const { summarizeSessionDiffCounts, aggregateSessionChanges } = fleet;

    // 1. Undefined and empty snapshots.
    assert.deepEqual(summarizeSessionDiffCounts(undefined), { fileCount: 0, added: 0, removed: 0 });
    const emptySnap = { id: "s-empty", events: [], changes: [] };
    assert.deepEqual(summarizeSessionDiffCounts(emptySnap), { fileCount: 0, added: 0, removed: 0 });

    // 2. Duplicate file paths in snapshot.changes + missing patch fields.
    const directSnap = {
      id: "s-direct",
      events: [
        {
          type: "tool_finished",
          result: { changes: [{ path: "ignored-because-changes-present.ts", kind: "modified", patch: { added: 99, removed: 99, hunks: [] } }] },
        },
      ],
      changes: [
        makeSyntheticChange(1),
        {
          path: "src/module-1.ts",
          kind: "modified",
          patch: { added: 10, removed: 3, hunks: [] },
        },
        { path: "src/no-patch.ts", kind: "created" },
        makeSyntheticChange(2),
      ],
    };
    const directAgg = aggregateSessionChanges(directSnap);
    const directCounts = summarizeSessionDiffCounts(directSnap);
    assert.deepEqual(directCounts, {
      fileCount: directAgg.files.length,
      added: directAgg.added,
      removed: directAgg.removed,
    });
    assert.equal(directCounts.fileCount, 3);

    // 3. Fallback to snapshot.events when snapshot.changes is empty/absent.
    const eventsSnap = {
      id: "s-events",
      events: [
        { type: "assistant_delta", text: "ignored" },
        {
          type: "tool_finished",
          result: {
            changes: [
              makeSyntheticChange(3),
              { path: "src/module-3.ts", kind: "modified", patch: { added: 5, removed: 2, hunks: [] } },
            ],
          },
        },
        {
          type: "tool_finished",
          result: { changes: [makeSyntheticChange(4)] },
        },
      ],
    };
    const eventsAgg = aggregateSessionChanges(eventsSnap);
    const eventsCounts = summarizeSessionDiffCounts(eventsSnap);
    assert.deepEqual(eventsCounts, {
      fileCount: eventsAgg.files.length,
      added: eventsAgg.added,
      removed: eventsAgg.removed,
    });

    // 4. WeakMap caching: repeated calls on same snapshot reference return cached object in O(1)
    //    and never access change.patch.hunks (proving formatUnifiedPatch is never invoked).
    let changesGetterReads = 0;
    let hunksGetterReads = 0;
    const trackedChange = {
      path: "src/tracked.ts",
      kind: "modified",
      patch: {
        added: 12,
        removed: 4,
        get hunks() {
          hunksGetterReads += 1;
          return [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: [{ op: "insert", text: "x" }] }];
        },
      },
    };
    const trackedSnap = {
      id: "s-tracked",
      events: [],
      get changes() {
        changesGetterReads += 1;
        return [trackedChange];
      },
    };

    const first = summarizeSessionDiffCounts(trackedSnap);
    const second = summarizeSessionDiffCounts(trackedSnap);
    const third = summarizeSessionDiffCounts(trackedSnap);
    assert.equal(first, second, "WeakMap must return identical cached object reference");
    assert.equal(second, third, "WeakMap must return identical cached object reference");
    assert.deepEqual(first, { fileCount: 1, added: 12, removed: 4 });
    assert.equal(changesGetterReads, 2, "snapshot.changes should only be read during the initial uncached pass (length check + iteration)");
    assert.equal(hunksGetterReads, 0, "summarizeSessionDiffCounts must never access patch.hunks / formatUnifiedPatch");

    // Confirm aggregateSessionChanges DOES read hunks (validating our trap works).
    const fullAgg = aggregateSessionChanges(trackedSnap);
    assert.ok(hunksGetterReads > 0, "aggregateSessionChanges should still format unified patches for activeDiff");
    assert.equal(fullAgg.added, first.added);
    assert.equal(fullAgg.removed, first.removed);
    assert.equal(fullAgg.files.length, first.fileCount);
  });

  it("stabilizes draftSessionIds on composer typing and memoizes filteredGroups and diffLabels", async () => {
    const [fleet, sidebarModel, triageModel] = await loadSidebarModules();
    const { summarizeSessionDiffCounts } = fleet;
    const { createSessionDraftStore, getDraftSessionIds } = sidebarModel;
    const { filterSidebarThreadGroups, formatCompactDiffStat, resolveThreadRowDiffStat } = triageModel;
    const { signal, computed } = createVersionedReactiveRuntime();

    // --- Part A: draftSessionIds stability + filteredGroups memoization ---
    const sessionDrafts = createSessionDraftStore();
    sessionDrafts.textBySession.set("s-2", "saved background draft");
    const draftStoreVersion = signal(0);
    const activeSessionId = signal("s-0");
    const composerText = signal("");
    const composerImages = signal([]);
    const filterQuery = signal("");
    const filterMode = signal("all");

    let draftSetAllocations = 0;
    let filterGroupCalls = 0;

    const hasActiveComposerDraft = computed(
      () => composerText().trim().length > 0 || composerImages().length > 0,
    );
    const draftSessionIds = computed(() => {
      draftStoreVersion();
      draftSetAllocations += 1;
      return getDraftSessionIds(
        sessionDrafts,
        activeSessionId(),
        hasActiveComposerDraft() ? "1" : "",
        0,
      );
    });

    const { groups, attentionById } = makeSidebarGroupsFixture(100);
    const filteredGroups = computed(() => {
      filterGroupCalls += 1;
      return filterSidebarThreadGroups({
        groups,
        query: filterQuery(),
        filterMode: filterMode(),
        attentionById,
        draftSessionIds: draftSessionIds(),
      });
    });

    // Initial render across 19 Sidebar JSX bindings.
    const initialSet = draftSessionIds();
    assert.equal(initialSet.has("s-0"), false);
    assert.equal(initialSet.has("s-2"), true);
    for (let b = 0; b < 19; b += 1) filteredGroups();
    assert.equal(draftSetAllocations, 1);
    assert.equal(filterGroupCalls, 1);
    assert.equal(filteredGroups().draftCount, 1);

    // Whitespace-only typing does not toggle draft presence.
    composerText.set("   ");
    const afterWhitespace = draftSessionIds();
    assert.equal(afterWhitespace, initialSet, "Whitespace-only text must not allocate a new draftSessionIds Set");
    for (let b = 0; b < 19; b += 1) filteredGroups();
    assert.equal(draftSetAllocations, 1);
    assert.equal(filterGroupCalls, 1);

    // First non-whitespace character transitions false -> true: 1 allocation, 1 filter recomputation.
    composerText.set("H");
    const afterFirstChar = draftSessionIds();
    assert.notEqual(afterFirstChar, initialSet);
    assert.equal(afterFirstChar.has("s-0"), true);
    for (let b = 0; b < 19; b += 1) filteredGroups();
    assert.equal(draftSetAllocations, 2);
    assert.equal(filterGroupCalls, 2);
    assert.equal(filteredGroups().draftCount, 2);

    // Typing 50 additional characters into non-empty composer: 0 allocations, 0 filter recomputations.
    for (let c = 1; c <= 50; c += 1) {
      composerText.set(`Hello ${"x".repeat(c)}`);
      assert.equal(draftSessionIds(), afterFirstChar, "Keystrokes in non-empty draft must preserve draftSessionIds object identity");
      for (let b = 0; b < 19; b += 1) filteredGroups();
    }
    assert.equal(draftSetAllocations, 2, "Additional keystrokes must trigger zero draftSessionIds Set allocations");
    assert.equal(filterGroupCalls, 2, "Additional keystrokes must trigger zero filteredGroups recomputations");

    // Clearing text back to empty transitions true -> false: 1 allocation, 1 filter recomputation.
    composerText.set("");
    const afterClear = draftSessionIds();
    assert.equal(afterClear.has("s-0"), false);
    for (let b = 0; b < 19; b += 1) filteredGroups();
    assert.equal(draftSetAllocations, 3);
    assert.equal(filterGroupCalls, 3);
    assert.equal(filteredGroups().draftCount, 1);

    // Attaching images toggles false -> true once, adding a 2nd image keeps Set identity.
    composerImages.set([{ id: "img-1" }]);
    const afterImg1 = draftSessionIds();
    assert.equal(afterImg1.has("s-0"), true);
    composerImages.set([{ id: "img-1" }, { id: "img-2" }]);
    assert.equal(draftSessionIds(), afterImg1);
    assert.equal(draftSetAllocations, 4);

    // Switching activeSessionId or incrementing draftStoreVersion updates the set.
    activeSessionId.set("s-1");
    assert.equal(draftSessionIds().has("s-1"), true);
    assert.equal(draftSetAllocations, 5);
    draftStoreVersion.update((v) => v + 1);
    draftSessionIds();
    assert.equal(draftSetAllocations, 6);

    // --- Part B: diffLabels memoization & single-session snapshot update ---
    const initialSnapshots = {};
    const snapshotScanCounts = new Map();
    for (let i = 0; i < 20; i += 1) {
      const id = `s-${i}`;
      const rawChanges = [makeSyntheticChange(i)];
      snapshotScanCounts.set(id, 0);
      initialSnapshots[id] = {
        id,
        events: [],
        get changes() {
          snapshotScanCounts.set(id, snapshotScanCounts.get(id) + 1);
          return rawChanges;
        },
      };
    }
    const snapshotsSig = signal(initialSnapshots);
    const rowDiffEvalCounts = new Map();
    const rowDiffSignals = [];
    for (let i = 0; i < 20; i += 1) {
      const id = `s-${i}`;
      rowDiffEvalCounts.set(id, 0);
      const diffLabels = computed(() => {
        rowDiffEvalCounts.set(id, rowDiffEvalCounts.get(id) + 1);
        const snap = snapshotsSig()[id];
        const ownDiff = snap ? summarizeSessionDiffCounts(snap) : undefined;
        const stat = resolveThreadRowDiffStat({
          threadWorkspace: "/repo/app",
          cardWorkspacePath: "/repo/app",
          threadOwnChanges:
            ownDiff && ownDiff.fileCount > 0
              ? { added: ownDiff.added, removed: ownDiff.removed }
              : undefined,
        });
        return formatCompactDiffStat(stat);
      });
      rowDiffSignals.push({ id, diffLabels });
    }

    // Initial render: 5 JSX bindings per row -> 1 diffLabels evaluation per row.
    for (const row of rowDiffSignals) {
      for (let b = 0; b < 5; b += 1) row.diffLabels();
      assert.equal(rowDiffEvalCounts.get(row.id), 1, `Row ${row.id} should evaluate diffLabels once across 5 JSX bindings`);
    }

    // Update snapshots with 1 modified session (s-5).
    const updatedChanges = [makeSyntheticChange(5), makeSyntheticChange(6)];
    let updatedSnapScans = 0;
    const nextSnap = {
      id: "s-5",
      events: [],
      get changes() {
        updatedSnapScans += 1;
        return updatedChanges;
      },
    };
    snapshotsSig.set({ ...snapshotsSig(), "s-5": nextSnap });

    for (const row of rowDiffSignals) {
      for (let b = 0; b < 5; b += 1) row.diffLabels();
      assert.equal(rowDiffEvalCounts.get(row.id), 2, `Row ${row.id} should evaluate diffLabels at most once per snapshot signal update`);
    }
    // Unchanged rows hit WeakMap cache (0 additional snapshot.changes reads); only s-5 scanned.
    for (let i = 0; i < 20; i += 1) {
      const id = `s-${i}`;
      assert.equal(snapshotScanCounts.get(id), 2, `Unchanged snapshot ${id} must hit WeakMap cache without re-scanning changes`);
    }
    assert.equal(updatedSnapScans, 2, "Only the newly replaced snapshot s-5 should be scanned once");

    // --- Part C: Source-level regression guards ---
    const repoRoot = fileURLToPath(new URL("..", import.meta.url));
    const [fleetSrc, storeSrc, sidebarSrc] = await Promise.all([
      readFile(join(repoRoot, "src/fleet.ts"), "utf8"),
      readFile(join(repoRoot, "src/store.ts"), "utf8"),
      readFile(join(repoRoot, "src/components/Sidebar.tsx"), "utf8"),
    ]);

    assert.match(fleetSrc, /new\s+WeakMap<SessionSnapshot,\s*SessionDiffCounts>/);
    assert.match(fleetSrc, /export\s+function\s+summarizeSessionDiffCounts\(/);
    const summarizeBodyMatch = fleetSrc.match(/export\s+function\s+summarizeSessionDiffCounts\([\s\S]*?\n\}/);
    assert.ok(summarizeBodyMatch, "summarizeSessionDiffCounts definition must exist in src/fleet.ts");
    assert.doesNotMatch(summarizeBodyMatch[0], /formatUnifiedPatch/, "summarizeSessionDiffCounts must not call formatUnifiedPatch");

    assert.match(storeSrc, /const\s+hasActiveComposerDraft\s*=\s*computed<boolean>/);
    assert.match(storeSrc, /export\s+const\s+draftSessionIds\s*=\s*computed<ReadonlySet<string>>/);
    const draftIdsBlock = storeSrc.match(/export\s+const\s+draftSessionIds\s*=\s*computed<ReadonlySet<string>>\([\s\S]*?\n\}\);/);
    assert.ok(draftIdsBlock, "draftSessionIds computed definition must exist in src/store.ts");
    assert.match(draftIdsBlock[0], /hasActiveComposerDraft\(\)/);
    assert.doesNotMatch(draftIdsBlock[0], /composerText\(\)/, "draftSessionIds must not subscribe directly to composerText()");
    assert.doesNotMatch(draftIdsBlock[0], /composerImages\(\)/, "draftSessionIds must not subscribe directly to composerImages()");

    assert.match(sidebarSrc, /import\s*\{[^}]*\bcomputed\b[^}]*\}\s*from\s*["']nsh["']/);
    assert.match(sidebarSrc, /summarizeSessionDiffCounts/);
    assert.doesNotMatch(sidebarSrc, /\baggregateSessionChanges\b/, "Sidebar.tsx must use summarizeSessionDiffCounts instead of aggregateSessionChanges");
    assert.match(sidebarSrc, /const\s+diffLabels\s*=\s*computed\(/);
    assert.match(sidebarSrc, /const\s+filteredGroups\s*=\s*computed\(/);
    assert.doesNotMatch(sidebarSrc, /const\s+diffLabels\s*=\s*\(\)\s*=>/);
    assert.doesNotMatch(sidebarSrc, /const\s+filteredGroups\s*=\s*\(\)\s*=>/);
  });

  it("benchmark: 100 composer keystrokes and 50 snapshot updates across 100 sessions (50 file changes each)", async (t) => {
    const [fleet, sidebarModel, triageModel] = await loadSidebarModules();
    const { summarizeSessionDiffCounts, aggregateSessionChanges } = fleet;
    const { createSessionDraftStore, getDraftSessionIds } = sidebarModel;
    const { filterSidebarThreadGroups, formatCompactDiffStat, resolveThreadRowDiffStat } = triageModel;
    const { signal, computed } = createVersionedReactiveRuntime();

    const SESSION_COUNT = 100;
    const CHANGES_PER_SNAPSHOT = 50;
    const KEYSTROKE_COUNT = 100;
    const SNAPSHOT_UPDATE_COUNT = 50;

    const { groups, attentionById } = makeSidebarGroupsFixture(SESSION_COUNT);
    const sessionDrafts = createSessionDraftStore();
    sessionDrafts.textBySession.set("s-3", "existing draft");
    sessionDrafts.textBySession.set("s-17", "another draft");

    // --- 1. Composer keystroke benchmark (100 keystrokes across 100 sessions, 19 sidebar bindings) ---
    let baselineDraftSetAllocs = 0;
    let baselineFilterCalls = 0;
    let baselineLastFiltered;
    const t0KeyBase = performance.now();
    for (let k = 0; k < KEYSTROKE_COUNT; k += 1) {
      const text = `Prompt text ${"a".repeat(k + 1)}`;
      baselineDraftSetAllocs += 1;
      const drafts = getDraftSessionIds(sessionDrafts, "s-0", text, 0);
      for (let b = 0; b < 19; b += 1) {
        baselineFilterCalls += 1;
        baselineLastFiltered = filterSidebarThreadGroups({
          groups,
          query: "",
          filterMode: "all",
          attentionById,
          draftSessionIds: drafts,
        });
      }
    }
    const keystrokeBaselineMs = performance.now() - t0KeyBase;

    const activeIdSig = signal("s-0");
    const composerTextSig = signal("");
    const composerImagesSig = signal([]);
    const draftVersionSig = signal(0);
    let optimizedDraftSetAllocs = 0;
    let optimizedFilterCalls = 0;
    const hasDraftSig = computed(
      () => composerTextSig().trim().length > 0 || composerImagesSig().length > 0,
    );
    const draftIdsSig = computed(() => {
      draftVersionSig();
      optimizedDraftSetAllocs += 1;
      return getDraftSessionIds(sessionDrafts, activeIdSig(), hasDraftSig() ? "1" : "", 0);
    });
    const filteredGroupsSig = computed(() => {
      optimizedFilterCalls += 1;
      return filterSidebarThreadGroups({
        groups,
        query: "",
        filterMode: "all",
        attentionById,
        draftSessionIds: draftIdsSig(),
      });
    });

    let optimizedLastFiltered;
    const t0KeyOpt = performance.now();
    for (let k = 0; k < KEYSTROKE_COUNT; k += 1) {
      composerTextSig.set(`Prompt text ${"a".repeat(k + 1)}`);
      for (let b = 0; b < 19; b += 1) {
        optimizedLastFiltered = filteredGroupsSig();
      }
    }
    const keystrokeOptimizedMs = performance.now() - t0KeyOpt;

    assert.deepEqual(optimizedLastFiltered, baselineLastFiltered, "Rendered filteredGroups must be identical");
    assert.equal(baselineDraftSetAllocs, KEYSTROKE_COUNT);
    assert.equal(optimizedDraftSetAllocs, 1);
    assert.equal(baselineFilterCalls, KEYSTROKE_COUNT * 19);
    assert.equal(optimizedFilterCalls, 1);

    // --- 2. Snapshot update benchmark (50 updates across 100 sessions, 50 file changes/snapshot, 5 row bindings) ---
    const baseSnapshots = {};
    for (let i = 0; i < SESSION_COUNT; i += 1) {
      baseSnapshots[`s-${i}`] = makeSyntheticSnapshot(`s-${i}`, CHANGES_PER_SNAPSHOT, i % 3, 4);
    }
    const replacementSnapshots = [];
    for (let u = 0; u < SNAPSHOT_UPDATE_COUNT; u += 1) {
      const targetId = `s-${u % SESSION_COUNT}`;
      replacementSnapshots.push({
        targetId,
        snapshot: makeSyntheticSnapshot(targetId, CHANGES_PER_SNAPSHOT, u + 10, 4),
      });
    }

    // Baseline: every snapshot update runs unmemoized diffLabels() 5x per row calling aggregateSessionChanges().
    let baselineSnapMap = { ...baseSnapshots };
    let baselineDiffLabelCalls = 0;
    const baselineFinalLabels = new Map();
    const t0SnapBase = performance.now();
    for (const update of replacementSnapshots) {
      baselineSnapMap = { ...baselineSnapMap, [update.targetId]: update.snapshot };
      for (let i = 0; i < SESSION_COUNT; i += 1) {
        const id = `s-${i}`;
        const unmemoDiffLabels = () => {
          baselineDiffLabelCalls += 1;
          const snap = baselineSnapMap[id];
          const ownDiff = snap ? aggregateSessionChanges(snap) : undefined;
          const stat = resolveThreadRowDiffStat({
            threadWorkspace: "/repo/app",
            cardWorkspacePath: "/repo/app",
            threadOwnChanges:
              ownDiff && ownDiff.files.length > 0
                ? { added: ownDiff.added, removed: ownDiff.removed }
                : undefined,
          });
          return formatCompactDiffStat(stat);
        };
        let rendered;
        for (let b = 0; b < 5; b += 1) rendered = unmemoDiffLabels();
        baselineFinalLabels.set(id, rendered);
      }
    }
    const snapshotBaselineMs = performance.now() - t0SnapBase;

    // Optimized: WeakMap-cached summarizeSessionDiffCounts + computed diffLabels per row.
    const snapshotsSig = signal({ ...baseSnapshots });
    let optimizedDiffLabelCalls = 0;
    const rowComputeds = [];
    for (let i = 0; i < SESSION_COUNT; i += 1) {
      const id = `s-${i}`;
      const diffLabels = computed(() => {
        optimizedDiffLabelCalls += 1;
        const snap = snapshotsSig()[id];
        const ownDiff = snap ? summarizeSessionDiffCounts(snap) : undefined;
        const stat = resolveThreadRowDiffStat({
          threadWorkspace: "/repo/app",
          cardWorkspacePath: "/repo/app",
          threadOwnChanges:
            ownDiff && ownDiff.fileCount > 0
              ? { added: ownDiff.added, removed: ownDiff.removed }
              : undefined,
        });
        return formatCompactDiffStat(stat);
      });
      rowComputeds.push({ id, diffLabels });
    }

    const optimizedFinalLabels = new Map();
    const t0SnapOpt = performance.now();
    for (const update of replacementSnapshots) {
      snapshotsSig.set({ ...snapshotsSig(), [update.targetId]: update.snapshot });
      for (const row of rowComputeds) {
        let rendered;
        for (let b = 0; b < 5; b += 1) rendered = row.diffLabels();
        optimizedFinalLabels.set(row.id, rendered);
      }
    }
    const snapshotOptimizedMs = performance.now() - t0SnapOpt;

    for (let i = 0; i < SESSION_COUNT; i += 1) {
      const id = `s-${i}`;
      assert.deepEqual(
        optimizedFinalLabels.get(id),
        baselineFinalLabels.get(id),
        `Rendered diffLabels mismatch for ${id}`,
      );
    }

    t.diagnostic(
      `[benchmark sidebar 100 sessions] keystrokes(${KEYSTROKE_COUNT}): baseline=${keystrokeBaselineMs.toFixed(2)}ms (${baselineDraftSetAllocs} Set allocs, ${baselineFilterCalls} filter calls) vs optimized=${keystrokeOptimizedMs.toFixed(2)}ms (${optimizedDraftSetAllocs} Set alloc, ${optimizedFilterCalls} filter call)`,
    );
    t.diagnostic(
      `[benchmark sidebar 100 sessions, 50 changes/snap] snapshots(${SNAPSHOT_UPDATE_COUNT} updates): baseline=${snapshotBaselineMs.toFixed(2)}ms (${baselineDiffLabelCalls} diffLabels/aggregateSessionChanges calls) vs optimized=${snapshotOptimizedMs.toFixed(2)}ms (${optimizedDiffLabelCalls} diffLabels calls, WeakMap cached)`,
    );

    assert.equal(baselineDiffLabelCalls, SNAPSHOT_UPDATE_COUNT * SESSION_COUNT * 5);
    assert.equal(optimizedDiffLabelCalls, SNAPSHOT_UPDATE_COUNT * SESSION_COUNT);
    assert.ok(
      keystrokeOptimizedMs < keystrokeBaselineMs,
      `Expected faster composer keystrokes: baseline=${keystrokeBaselineMs.toFixed(2)}ms, optimized=${keystrokeOptimizedMs.toFixed(2)}ms`,
    );
    assert.ok(
      snapshotOptimizedMs < snapshotBaselineMs / 10,
      `Expected >=10x faster snapshot updates: baseline=${snapshotBaselineMs.toFixed(2)}ms, optimized=${snapshotOptimizedMs.toFixed(2)}ms`,
    );
  });
});

function referenceEncodeTextFrame(text) {
  const payload = Buffer.from(String(text), "utf8");
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x81;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function decodeServerTextFrame(frame) {
  assert.ok(Buffer.isBuffer(frame), "Expected a Buffer frame");
  assert.equal(frame[0], 0x81, "Expected FIN=1 text opcode 0x1");
  assert.equal(frame[1] & 0x80, 0, "Expected unmasked server frame");
  let len = frame[1] & 0x7f;
  let offset = 2;
  if (len === 126) {
    len = frame.readUInt16BE(2);
    offset = 4;
  } else if (len === 127) {
    len = Number(frame.readBigUInt64BE(2));
    offset = 10;
  }
  assert.equal(frame.length, offset + len, "Frame length must match header + payload");
  return frame.subarray(offset).toString("utf8");
}

describe("Pre-encoded shared WebSocket frames & broadcast", () => {
  it("encodes RFC 6455 text/JSON frames identically to reference across all length tiers without Buffer.concat", (t) => {
    const cases = [
      "",
      "hello",
      "你好🙂",
      "a".repeat(125),
      "a".repeat(126),
      "中".repeat(5461), // ~16 KiB UTF-8
      "x".repeat(65535),
      "x".repeat(65536),
      JSON.stringify({ type: "snapshot", data: "R".repeat(256 * 1024), offset: 262144 }),
    ];

    const expectedFrames = cases.map((text) => referenceEncodeTextFrame(text));

    let concatCalls = 0;
    const origConcat = Buffer.concat;
    Buffer.concat = (...args) => {
      concatCalls += 1;
      return origConcat(...args);
    };
    t.after(() => { Buffer.concat = origConcat; });

    for (let i = 0; i < cases.length; i += 1) {
      const actual = encodeTextFrame(cases[i]);
      assert.equal(Buffer.compare(actual, expectedFrames[i]), 0, `Wire mismatch for case ${i}`);
      assert.equal(decodeServerTextFrame(actual), cases[i]);
    }

    // Verify encodeJsonFrame and single-client sendJson (including 256 KiB replay) avoid Buffer.concat.
    const replayPayload = { type: "snapshot", data: "Z".repeat(256 * 1024), offset: 262144 };
    const preEncodedReplay = encodeJsonFrame(replayPayload);
    const { ws, socket } = websocketFixture(t);
    assert.equal(ws.sendJson(replayPayload), true);
    assert.equal(Buffer.compare(socket.writes.at(-1), preEncodedReplay), 0);
    assert.deepEqual(JSON.parse(decodeServerTextFrame(socket.writes.at(-1))), replayPayload);
    assert.equal(ws.sendText("ping-text"), true);
    assert.equal(decodeServerTextFrame(socket.writes.at(-1)), "ping-text");
    ws.close(1000, "done");

    assert.equal(concatCalls, 0, "Expected zero Buffer.concat calls across frame encoding and sends");
  });

  it("enforces MAX_WRITE_QUEUE, closed-socket checks, and write-error termination in sendFrame", (t) => {
    const frame = encodeJsonFrame({ type: "data", data: "hello", offset: 5 });

    // Normal send writes the exact shared Buffer reference.
    const { ws, socket } = websocketFixture(t);
    assert.equal(ws.sendFrame(frame), true);
    assert.strictEqual(socket.writes.at(-1), frame);

    // Slow consumer past 4 MiB is terminated without writing.
    socket.writableLength = 4 * 1024 * 1024;
    const writesBefore = socket.writes.length;
    assert.equal(ws.sendFrame(frame), false);
    assert.equal(socket.writes.length, writesBefore);
    assert.equal(socket.destroyed, true);
    assert.equal(ws.isOpen(), false);

    // Closed socket returns false without throwing.
    assert.equal(ws.sendFrame(frame), false);

    // Throwing socket.write terminates cleanly and returns false.
    const { ws: throwingWs, socket: throwingSocket } = websocketFixture(t);
    throwingSocket.write = () => { throw new Error("EPIPE"); };
    assert.equal(throwingWs.sendFrame(frame), false);
    assert.equal(throwingSocket.destroyed, true);
    assert.equal(throwingWs.isOpen(), false);
  });

  it("serializes and encodes once per PTY broadcast across K clients and skips encoding when 0 clients are attached", { timeout: 8000 }, async (t) => {
    const { launchWorkspace } = await workspaceFixture(t);
    const pty = createPtyManager({ launchWorkspace });
    t.after(() => pty.disposeAll());

    const program = [
      "import sys",
      "sys.stdout.write('HELLO-BROADCAST\\n')",
      "sys.stdout.flush()",
      "sys.stdin.readline()",
    ].join("\n");
    const pane = await pty.spawnPane({ argv: ["python3", "-u", "-c", program] });

    const K = 5;
    const clients = Array.from({ length: K }, () => websocketFixture(t));
    for (const { ws } of clients) pty.attachClient(pane.id, ws);

    // Spy on JSON.stringify for pane broadcast messages and Buffer.concat.
    const broadcastTypes = new Set(["data", "state", "exit"]);
    let broadcastStringifyCount = 0;
    const origStringify = JSON.stringify;
    JSON.stringify = (value, ...rest) => {
      if (value && typeof value === "object" && broadcastTypes.has(value.type)) {
        broadcastStringifyCount += 1;
      }
      return origStringify(value, ...rest);
    };
    let concatCalls = 0;
    const origConcat = Buffer.concat;
    Buffer.concat = (...args) => {
      concatCalls += 1;
      return origConcat(...args);
    };
    t.after(() => {
      JSON.stringify = origStringify;
      Buffer.concat = origConcat;
    });

    const waitForMsg = (clientIdx, predicate) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out waiting for WS frame")), 4000);
      const poll = setInterval(() => {
        const frames = clients[clientIdx].socket.writes.slice(1); // skip HTTP 101
        for (const f of frames) {
          const parsed = JSON.parse(decodeServerTextFrame(f));
          if (predicate(parsed)) {
            clearTimeout(timer);
            clearInterval(poll);
            resolve(parsed);
            return;
          }
        }
      }, 10);
    });

    // 1. Live output broadcast (flushPaneOutput)
    await waitForMsg(0, (m) => (m.type === "data" || m.type === "snapshot") && m.data.includes("HELLO-BROADCAST"));

    // 2. State broadcast (broadcastPaneState via settlePane)
    const countBeforeSettle = broadcastStringifyCount;
    const writesBeforeSettle = clients.map((c) => c.socket.writes.length);
    pty.settlePane(pane.id);
    assert.equal(broadcastStringifyCount - countBeforeSettle, 1, "broadcastPaneState must serialize once for K clients");
    const stateFrames = clients.map((c, i) => c.socket.writes[writesBeforeSettle[i]]);
    for (let i = 1; i < K; i += 1) {
      assert.strictEqual(stateFrames[i], stateFrames[0], "All clients must receive the exact shared state frame Buffer");
    }
    assert.equal(JSON.parse(decodeServerTextFrame(stateFrames[0])).type, "state");

    // 3. Restart broadcast (restartPane banner + state)
    const countBeforeRestart = broadcastStringifyCount;
    const writesBeforeRestart = clients.map((c) => c.socket.writes.length);
    await pty.restartPane(pane.id);
    // Restart emits at least banner ("data") + state ("state"), each serialized once (not K times).
    const restartDelta = clients[0].socket.writes.length - writesBeforeRestart[0];
    assert.ok(restartDelta >= 2, "Expected restart banner and state frames");
    for (let offset = 0; offset < restartDelta; offset += 1) {
      const ref = clients[0].socket.writes[writesBeforeRestart[0] + offset];
      for (let i = 1; i < K; i += 1) {
        assert.strictEqual(
          clients[i].socket.writes[writesBeforeRestart[i] + offset],
          ref,
          "All clients must share the exact same Buffer on restart broadcasts",
        );
      }
    }
    assert.equal(
      broadcastStringifyCount - countBeforeRestart,
      restartDelta,
      "Each broadcast during restartPane must serialize exactly once",
    );

    // 4. Exit broadcast (finishPane)
    const countBeforeExit = broadcastStringifyCount;
    const writesBeforeExit = clients.map((c) => c.socket.writes.length);
    pty.writeInput(pane.id, "\n");
    await waitForMsg(0, (m) => m.type === "exit");
    const exitDelta = clients[0].socket.writes.length - writesBeforeExit[0];
    assert.ok(exitDelta >= 1);
    for (let offset = 0; offset < exitDelta; offset += 1) {
      const ref = clients[0].socket.writes[writesBeforeExit[0] + offset];
      for (let i = 1; i < K; i += 1) {
        assert.strictEqual(
          clients[i].socket.writes[writesBeforeExit[i] + offset],
          ref,
          "All clients must share the exact same Buffer on exit/output broadcasts",
        );
      }
    }
    assert.equal(
      broadcastStringifyCount - countBeforeExit,
      exitDelta,
      "Each broadcast through finishPane must serialize exactly once",
    );

    // 5. Zero clients attached: skip frame encoding completely.
    const unattached = await pty.spawnPane({ argv: ["python3", "-u", "-c", "print('NO-CLIENTS', flush=True)"] });
    const countBeforeZero = broadcastStringifyCount;
    pty.settlePane(unattached.id);
    await pty.restartPane(unattached.id);
    // Wait briefly for the short-lived process to exit with 0 clients attached.
    for (let i = 0; i < 40 && !pty.getPane(unattached.id)?.exited; i += 1) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(
      broadcastStringifyCount - countBeforeZero,
      0,
      "Expected zero pane broadcast serializations when pane.clients.size === 0",
    );
    assert.equal(concatCalls, 0, "Expected zero Buffer.concat calls during PTY broadcasts");
  });

  it("encodes sendFleetEvent once for K clients, prunes closed clients, and replays pre-encoded fleetHistory frames", (t) => {
    const broadcaster = createFleetEventBroadcaster({ historySize: 128, initialCursor: 1000 });
    const K = 5;
    const openClients = Array.from({ length: K }, () => websocketFixture(t));
    const deadClient = websocketFixture(t);
    for (const { ws } of openClients) broadcaster.addClient(ws);
    broadcaster.addClient(deadClient.ws);
    deadClient.ws.close();
    assert.equal(deadClient.ws.isOpen(), false);

    let stringifyCalls = 0;
    const origStringify = JSON.stringify;
    JSON.stringify = (...args) => {
      stringifyCalls += 1;
      return origStringify(...args);
    };
    let concatCalls = 0;
    const origConcat = Buffer.concat;
    Buffer.concat = (...args) => {
      concatCalls += 1;
      return origConcat(...args);
    };
    t.after(() => {
      JSON.stringify = origStringify;
      Buffer.concat = origConcat;
    });

    broadcaster.sendFleetEvent({ type: "pane_updated", pane: { id: "p-1", state: "working" } });
    broadcaster.sendFleetEvent({ type: "pane_updated", pane: { id: "p-1", state: "done" } });
    broadcaster.sendFleetEvent({ type: "git_pulse", workspace: "/tmp/ws" });

    assert.equal(broadcaster.clients.has(deadClient.ws), false, "Dead client must be pruned from fleetWsClients");
    assert.equal(broadcaster.clients.size, K);
    assert.equal(stringifyCalls, 3, "Expected JSON.stringify once per sendFleetEvent regardless of client count");
    assert.equal(concatCalls, 0, "Expected zero Buffer.concat calls in sendFleetEvent");

    const liveFrames = [1, 2, 3].map((idx) => openClients[0].socket.writes[idx]);
    for (let c = 1; c < K; c += 1) {
      for (let i = 0; i < 3; i += 1) {
        assert.strictEqual(
          openClients[c].socket.writes[i + 1],
          liveFrames[i],
          `Client ${c} event ${i} must share the exact pre-encoded Buffer`,
        );
      }
    }
    assert.equal(JSON.parse(decodeServerTextFrame(liveFrames[0])).cursor, 1001);
    assert.equal(JSON.parse(decodeServerTextFrame(liveFrames[2])).cursor, 1003);

    // Cursor replay delivers stored pre-encoded Buffers without re-encoding them.
    const reconnected = websocketFixture(t);
    const stringifyBeforeReplay = stringifyCalls;
    const resumed = broadcaster.replayCursor(reconnected.ws, 1001);
    assert.equal(resumed, true);
    assert.equal(
      stringifyCalls - stringifyBeforeReplay,
      1,
      "Cursor replay must only serialize the final 'resumed' envelope, not replayed history frames",
    );
    assert.strictEqual(reconnected.socket.writes[1], liveFrames[1]);
    assert.strictEqual(reconnected.socket.writes[2], liveFrames[2]);
    assert.deepEqual(JSON.parse(decodeServerTextFrame(reconnected.socket.writes[3])), {
      type: "resumed",
      cursor: 1003,
      replayed: 2,
    });
    assert.equal(concatCalls, 0);
  });

  it("benchmark: 1,000 broadcasts of 16 KiB PTY chunks and fleet events across K = 1, 5, 20 mock sockets", (t) => {
    const BROADCASTS = 1000;
    const chunk16k = "0123456789abcdef".repeat(1024); // 16 KiB
    const clientCounts = [1, 5, 20];

    class SinkSocket extends EventEmitter {
      writable = true;
      writableLength = 0;
      destroyed = false;
      bytesWritten = 0;
      lastFrame = null;
      write(data) {
        this.bytesWritten += typeof data === "string" ? Buffer.byteLength(data) : data.length;
        this.lastFrame = data;
      }
      end(done) { done?.(); }
      destroy() {
        if (this.destroyed) return;
        this.destroyed = true;
        this.emit("close");
      }
    }

    function makeClients(k) {
      const list = [];
      for (let i = 0; i < k; i += 1) {
        const socket = new SinkSocket();
        const ws = acceptWebSocket({ headers: { "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==" } }, socket);
        t.after(() => ws.close());
        list.push({ ws, socket });
      }
      return list;
    }

    // Baseline helper reproducing pre-optimization per-client JSON.stringify + Buffer.from + Buffer.concat.
    function baselineSendJson(socket, value) {
      const frame = referenceEncodeTextFrame(JSON.stringify(value));
      socket.write(frame);
    }

    const ptyResults = [];
    for (const k of clientCounts) {
      const baseClients = makeClients(k);
      const optClients = makeClients(k);

      const heapBeforeBase = process.memoryUsage().heapUsed + process.memoryUsage().arrayBuffers;
      const t0Base = performance.now();
      for (let i = 0; i < BROADCASTS; i += 1) {
        const msg = { type: "data", data: chunk16k, offset: i * 16384 };
        for (let c = 0; c < k; c += 1) {
          baselineSendJson(baseClients[c].socket, msg);
        }
      }
      const baseMs = performance.now() - t0Base;
      const heapAfterBase = process.memoryUsage().heapUsed + process.memoryUsage().arrayBuffers;

      const heapBeforeOpt = process.memoryUsage().heapUsed + process.memoryUsage().arrayBuffers;
      const t0Opt = performance.now();
      for (let i = 0; i < BROADCASTS; i += 1) {
        const frame = encodeJsonFrame({ type: "data", data: chunk16k, offset: i * 16384 });
        for (let c = 0; c < k; c += 1) {
          optClients[c].ws.sendFrame(frame);
        }
      }
      const optMs = performance.now() - t0Opt;
      const heapAfterOpt = process.memoryUsage().heapUsed + process.memoryUsage().arrayBuffers;

      // Exact wire-frame equivalence check on the last frame.
      for (let c = 0; c < k; c += 1) {
        assert.equal(Buffer.compare(optClients[c].socket.lastFrame, baseClients[c].socket.lastFrame), 0);
        assert.equal(optClients[c].socket.bytesWritten, baseClients[c].socket.bytesWritten);
      }

      const speedup = baseMs / Math.max(optMs, 0.001);
      ptyResults.push({ k, baseMs, optMs, speedup });
      t.diagnostic(
        `[benchmark flushPaneOutput 1000x16KiB K=${k}] baseline=${baseMs.toFixed(2)}ms (memDelta=${heapAfterBase - heapBeforeBase}B) vs optimized=${optMs.toFixed(2)}ms (memDelta=${heapAfterOpt - heapBeforeOpt}B) speedup=${speedup.toFixed(2)}x`,
      );
    }

    // Fleet event broadcast benchmark across K = 1, 5, 20.
    const fleetPayload = { type: "pane_updated", pane: { id: "pane-1", state: "working", data: "x".repeat(1024) } };
    for (const k of clientCounts) {
      const baseClients = makeClients(k);
      const broadcaster = createFleetEventBroadcaster({ historySize: 128, initialCursor: 1 });
      const optClients = makeClients(k);
      for (const { ws } of optClients) broadcaster.addClient(ws);

      const t0Base = performance.now();
      for (let i = 0; i < BROADCASTS; i += 1) {
        const text = JSON.stringify({ ...fleetPayload, cursor: i + 2, timestamp: "2026-01-01T00:00:00.000Z" });
        for (let c = 0; c < k; c += 1) {
          baseClients[c].socket.write(referenceEncodeTextFrame(text));
        }
      }
      const baseMs = performance.now() - t0Base;

      const t0Opt = performance.now();
      for (let i = 0; i < BROADCASTS; i += 1) {
        broadcaster.sendFleetEvent(fleetPayload);
      }
      const optMs = performance.now() - t0Opt;

      const speedup = baseMs / Math.max(optMs, 0.001);
      t.diagnostic(
        `[benchmark sendFleetEvent 1000x K=${k}] baseline=${baseMs.toFixed(2)}ms vs optimized=${optMs.toFixed(2)}ms speedup=${speedup.toFixed(2)}x`,
      );
      if (k >= 5) {
        assert.ok(
          optMs < baseMs,
          `Expected sendFleetEvent speedup at K=${k}: baseline=${baseMs.toFixed(2)}ms, optimized=${optMs.toFixed(2)}ms`,
        );
      }
    }

    // Verify clear speedup for K = 5 and K = 20 on 16 KiB PTY broadcasts.
    const k5 = ptyResults.find((r) => r.k === 5);
    const k20 = ptyResults.find((r) => r.k === 20);
    assert.ok(k5.speedup > 2, `Expected >2x speedup at K=5, got ${k5.speedup.toFixed(2)}x`);
    assert.ok(k20.speedup > 5, `Expected >5x speedup at K=20, got ${k20.speedup.toFixed(2)}x`);
  });
});

describe("File search index precomputation, top-K selection, streaming git ls-files, and benchmark", () => {
  function baselineSearchFiles(rawFiles, query, maxItems) {
    const q = String(query ?? "").trim().toLowerCase();
    const scored = [];
    for (const file of rawFiles) {
      const lower = file.toLowerCase();
      const base = lower.split("/").pop() ?? lower;
      let score = -1;
      if (base === q) score = 1000;
      else if (base.startsWith(q)) score = 700 - base.length;
      else if (base.includes(q)) score = 500 - base.length;
      else if (lower.includes(q)) score = 300 - lower.length;
      else {
        let qi = 0;
        for (let i = 0; i < lower.length && qi < q.length; i += 1) {
          if (lower[i] === q[qi]) qi += 1;
        }
        if (qi === q.length) score = 100 - lower.length;
      }
      if (score >= 0) scored.push({ file, score });
    }
    scored.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file));
    return {
      files: scored.slice(0, maxItems).map((s) => s.file),
      total: scored.length,
      truncated: scored.length > maxItems,
    };
  }

  it("matches original full-sort ranking identically on mixed-case, Unicode, tie-broken, and edge-case paths", () => {
    const rawFiles = [
      "service",
      "Service",
      "src/Service.ts",
      "src/service.ts",
      "server/git/service.mjs",
      "server/api/Service.mjs",
      "server/beta/service.mjs",
      "server/alpha/service.mjs",
      "src/components/ServiceCard.tsx",
      "src/components/MyService.tsx",
      "src/services/index.ts",
      "docs/报告.md",
      "docs/季度报告/汇总.md",
      "docs/报告/Index.md",
      "src/café/Index.tsx",
      "src/cafe/index.tsx",
      "src/Äpfel/Service.ts",
      "src/apfel/service.ts",
      "a/b/c/s_r_v_c.txt",
      "very/long/" + "nested/".repeat(16) + "s_e_r_v_i_c_e.txt",
      "very/long/" + "nested/".repeat(16) + "service-match.txt",
      "README.md",
      "package.json",
    ];
    const entries = rawFiles.map(toSearchEntry);
    const queries = ["service", "s", "sr", "报告", "index", "cafe", "café", "apf", "svc", "nonexistent"];
    const limits = [1, 2, 5, 10, 60];

    for (const query of queries) {
      for (const limit of limits) {
        const expected = baselineSearchFiles(rawFiles, query, limit);
        const actual = selectTopSearchMatches(entries, query.trim().toLowerCase(), limit);
        assert.deepEqual(
          actual,
          expected,
          `Parity mismatch for query=${JSON.stringify(query)} limit=${limit}`,
        );
      }
    }
  });

  it("decodes NUL-delimited UTF-8 paths across arbitrary chunk boundaries", () => {
    const expected = [
      "src/service.mjs",
      "docs/季度报告/汇总.md",
      "src/🚀/launch.ts",
      "packages/café/über.tsx",
      "trailing-without-nul.txt",
    ];
    const payload = Buffer.from(
      `${expected[0]}\0${expected[1]}\0${expected[2]}\0\0${expected[3]}\0${expected[4]}`,
      "utf8",
    );

    for (const chunkSize of [1, 2, 3, 5, 7, 16, payload.length]) {
      const decoded = [];
      const decoder = createNulPathDecoder((file) => decoded.push(file));
      for (let offset = 0; offset < payload.length; offset += chunkSize) {
        decoder.push(payload.subarray(offset, offset + chunkSize));
      }
      decoder.flush();
      assert.deepEqual(decoded, expected, `Chunk size ${chunkSize} failed`);
    }
  });

  it("streams git ls-files output past 2 MiB (40,000 files) without falling back to 2,500-file walk", async (t) => {
    const { launchWorkspace: rootPath, gitService: service } = await workspaceFixture(t, { repo: true });
    const emptyBlob = execFileSync("git", ["hash-object", "-w", "--stdin"], {
      cwd: rootPath,
      input: "",
      encoding: "utf8",
    }).trim();

    const FILE_COUNT = 40_000;
    const lines = new Array(FILE_COUNT);
    let expectedStdoutBytes = 0;
    for (let i = 0; i < FILE_COUNT; i += 1) {
      const pkg = String(i % 100).padStart(3, "0");
      const feat = String(Math.floor(i / 100) % 50).padStart(2, "0");
      const rel = `packages/pkg-${pkg}/src/components/feature-${feat}/service-${String(i).padStart(5, "0")}.ts`;
      lines[i] = `100644 ${emptyBlob}\t${rel}`;
      expectedStdoutBytes += Buffer.byteLength(rel, "utf8") + 1;
    }
    assert.ok(
      expectedStdoutBytes > 2 * 1024 * 1024,
      `Expected >2 MiB git ls-files stdout, got ${expectedStdoutBytes} bytes`,
    );

    execFileSync("git", ["update-index", "--index-info"], {
      cwd: rootPath,
      input: `${lines.join("\n")}\n`,
    });

    const emptyQueryRes = await service.searchFiles({ rootPath, query: "", limit: 60 });
    assert.equal(emptyQueryRes.total, FILE_COUNT + 1);
    assert.equal(emptyQueryRes.files.length, 60);
    assert.equal(emptyQueryRes.truncated, true);
    assert.equal(typeof emptyQueryRes.indexVersion, "number");

    const exactRes = await service.searchFiles({ rootPath, query: "service-39999.ts", limit: 10 });
    assert.equal(exactRes.total, 1);
    assert.equal(exactRes.truncated, false);
    assert.equal(exactRes.files.length, 1);
    assert.ok(exactRes.files[0].endsWith("/service-39999.ts"));

    const broadRes = await service.searchFiles({ rootPath, query: "service", limit: 60 });
    assert.equal(broadRes.total, FILE_COUNT);
    assert.equal(broadRes.files.length, 60);
    assert.equal(broadRes.truncated, true);
  });

  it("preserves readdir fallback for non-Git roots and avoids fallback on empty Git repos", async (t) => {
    const nonGit = await workspaceFixture(t, { repo: false });
    await mkdir(join(nonGit.launchWorkspace, "nested"), { recursive: true });
    await writeFile(join(nonGit.launchWorkspace, "nested", "plain.txt"), "hi");
    const nonGitRes = await nonGit.gitService.searchFiles({ rootPath: nonGit.launchWorkspace, query: "plain" });
    assert.deepEqual(nonGitRes.files, ["nested/plain.txt"]);
    assert.equal(nonGitRes.total, 1);

    const emptyGit = await workspaceFixture(t, { repo: true });
    execFileSync("git", ["rm", "-f", "tracked.txt"], { cwd: emptyGit.launchWorkspace });
    await writeFile(join(emptyGit.launchWorkspace, ".gitignore"), "ignored.txt\n.gitignore\n");
    await writeFile(join(emptyGit.launchWorkspace, "ignored.txt"), "secret");
    const emptyGitRes = await emptyGit.gitService.searchFiles({ rootPath: emptyGit.launchWorkspace, query: "" });
    assert.deepEqual(emptyGitRes.files, []);
    assert.equal(emptyGitRes.total, 0);
  });

  it("benchmark: 30,000-file top-K search latency vs baseline full sort", (t) => {
    const FILE_COUNT = 30_000;
    const dirs = [
      "src/components",
      "src/hooks",
      "src/utils",
      "src/pages",
      "server/git",
      "server/pty",
      "server/routes",
      "packages/core/src",
      "packages/ui/components",
      "scripts/tools",
    ];
    const stems = [
      "service",
      "component",
      "search",
      "store",
      "controller",
      "renderer",
      "adapter",
      "helper",
      "dialog",
      "panel",
    ];
    const exts = [".ts", ".tsx", ".mjs", ".css", ".json"];
    const rawFiles = new Array(FILE_COUNT);
    for (let i = 0; i < FILE_COUNT; i += 1) {
      const dir = dirs[i % dirs.length];
      const mod = String(Math.floor(i / 100)).padStart(3, "0");
      const stem = stems[(i * 7) % stems.length];
      const ext = exts[i % exts.length];
      rawFiles[i] = `${dir}/mod-${mod}/${stem}-${i}${ext}`;
    }
    const entries = rawFiles.map(toSearchEntry);
    const queries = ["s", "sr", "comp", "service"];
    const LIMIT = 60;
    const RUNS = 9;

    const median = (values) => {
      const sorted = [...values].sort((a, b) => a - b);
      return sorted[Math.floor(sorted.length / 2)];
    };

    // Warm up JIT for both implementations
    for (const q of queries) {
      baselineSearchFiles(rawFiles, q, LIMIT);
      selectTopSearchMatches(entries, q, LIMIT);
    }

    for (const q of queries) {
      const baselineTimes = [];
      const optimizedTimes = [];
      let baselineOut;
      let optimizedOut;
      for (let r = 0; r < RUNS; r += 1) {
        const t0 = performance.now();
        baselineOut = baselineSearchFiles(rawFiles, q, LIMIT);
        baselineTimes.push(performance.now() - t0);

        const t1 = performance.now();
        optimizedOut = selectTopSearchMatches(entries, q, LIMIT);
        optimizedTimes.push(performance.now() - t1);
      }
      assert.deepEqual(optimizedOut, baselineOut, `Benchmark parity mismatch for query=${q}`);
      const baseMed = median(baselineTimes);
      const optMed = median(optimizedTimes);
      t.diagnostic(
        `[benchmark file-search 30k] query=${JSON.stringify(q)} total=${optimizedOut.total}: baseline=${baseMed.toFixed(2)}ms vs optimized=${optMed.toFixed(2)}ms (${(baseMed / Math.max(optMed, 0.01)).toFixed(1)}x)`,
      );
      assert.ok(
        optMed < 10,
        `Expected single-digit ms median for query=${JSON.stringify(q)}, got ${optMed.toFixed(2)}ms`,
      );
      assert.ok(
        optMed < baseMed,
        `Expected optimized (${optMed.toFixed(2)}ms) faster than baseline (${baseMed.toFixed(2)}ms) for query=${JSON.stringify(q)}`,
      );
    }
  });
});

describe("Settings dirty state, refresh feedback, and close guards", () => {
  let modulesPromise;

  function loadSettingsModules() {
    if (!modulesPromise) {
      const QUERY = "settings-dirty-unit=1";
      const NSH_URL = "nsh-settings-dirty-test:nsh";
      const NSH_SOURCE = `
        export function signal(initial) {
          let value = initial;
          const fn = () => value;
          fn.set = (next) => { value = next; };
          fn.update = (updater) => { value = updater(value); };
          fn.peek = () => value;
          return fn;
        }
        export function computed(getter) {
          const fn = () => getter();
          fn.peek = () => getter();
          return fn;
        }
        export function batch(fn) { return fn(); }
        export function untracked(fn) { return fn(); }
        export function effect() { return () => {}; }
        let alertDialogHandler = async () => ({ action: "discard" });
        export function __setAlertDialogHandler(fn) { alertDialogHandler = fn; }
        export const AlertDialog = {
          async show(options) { return await alertDialogHandler(options); },
        };
        const storageMap = new Map();
        export const Storage = {
          async getItem(key) { return storageMap.has(key) ? storageMap.get(key) : null; },
          async setItem(key, value) { storageMap.set(key, String(value)); },
          async removeItem(key) { storageMap.delete(key); },
          _reset() { storageMap.clear(); },
        };
        export const UrlScheme = { url: () => "" };
        export const Clipboard = { writeText: async () => "copied" };
        export const colorScheme = signal("light");
        export function setColorScheme(mode) { colorScheme.set(mode); }
        export function setTheme() {}
        export function token(name) { return name; }
        export const platform = "web";
        export const horizontalSizeClass = signal("regular");
      `;
      const hooks = registerHooks({
        resolve(specifier, context, nextResolve) {
          if (specifier === NSH_URL) {
            return { url: NSH_URL, shortCircuit: true };
          }
          if (!context.parentURL?.includes(QUERY)) {
            return nextResolve(specifier, context);
          }
          if (specifier === "nsh" || specifier === "nsh/base") {
            return { url: NSH_URL, shortCircuit: true };
          }
          if (specifier.startsWith(".")) {
            const parentBase = context.parentURL.split("?")[0];
            let resolved;
            if (/\.[a-z]+$/i.test(specifier)) {
              resolved = nextResolve(specifier, { ...context, parentURL: parentBase });
            } else {
              for (const suffix of [".ts", ".tsx", ".mjs", ".js", "/index.ts"]) {
                try {
                  resolved = nextResolve(`${specifier}${suffix}`, { ...context, parentURL: parentBase });
                  break;
                } catch {}
              }
            }
            if (resolved?.url) {
              if (resolved.url.endsWith("/src/ui/focus.ts")) {
                return resolved;
              }
              return { ...resolved, url: `${resolved.url}?${QUERY}` };
            }
          }
          return nextResolve(specifier, context);
        },
        load(url, context, nextLoad) {
          if (url === NSH_URL) {
            return { format: "module", source: NSH_SOURCE, shortCircuit: true };
          }
          return nextLoad(url, context);
        },
      });
      modulesPromise = Promise.all([
        import(NSH_URL),
        import(`../src/copy.ts?${QUERY}`),
        import(`../src/store.ts?${QUERY}`),
        import(`../src/toast.ts?${QUERY}`),
        import(`../src/settings/index.ts?${QUERY}`),
      ]).finally(() => {
        hooks.deregister();
      });
    }
    return modulesPromise;
  }

  function makeSettingsSnapshot(overrides = {}) {
    return {
      baseUrl: "https://api.example.com/v1",
      model: "gpt-test",
      theme: "light",
      defaultPermission: "workspace",
      reasoningEffort: "default",
      requestTimeoutMs: 60000,
      contextBudgetTokens: null,
      contextBudgetChars: 100000,
      hasApiKey: true,
      isConfigured: true,
      activeSourceId: "src-primary",
      providerSources: [
        {
          id: "src-primary",
          label: "Primary API",
          baseUrl: "https://api.example.com/v1",
          model: "gpt-test",
          apiMode: "chat-completions",
          endpoints: { "chat-completions": "https://api.example.com/v1" },
          hasApiKey: true,
          revision: 1,
        },
      ],
      agentProfiles: [],
      superAgent: {
        enabled: false,
        workspace: "/tmp/repo-settings-test",
        routerProfileId: "router-1",
        workerProfileId: "worker-1",
        maxWorkers: 2,
        workItems: { backend: "local" },
        github: { login: "octocat", repos: ["org/repo"], webhook: { port: 8787 }, hasWebhookSecret: true },
        board: { url: "", projectId: "", accountable: "", hasToken: false },
      },
      ...overrides,
    };
  }

  it("reports dirty sections across provider, general, and superagent and updates aria labels", async () => {
    const [, copy, store, toast, settings] = await loadSettingsModules();
    const base = makeSettingsSnapshot();

    store.connectionState.set("online");
    store.coreSettings.set(base);
    toast.clearAllToasts();
    settings.seedSettingsFormsFromCache();
    settings.resetGeneralDraft();
    settings.resetProviderDraft();
    settings.resetSuperAgentDraft();

    assert.deepEqual(settings.dirtySettingsSections(), []);
    assert.equal(settings.isSettingsSectionDirty("provider"), false);
    assert.equal(settings.isSettingsSectionDirty("general"), false);
    assert.equal(settings.isSettingsSectionDirty("superagent"), false);
    assert.equal(settings.isSettingsSectionDirty("integrations"), false);
    assert.equal(settings.isSettingsSectionDirty("security"), false);
    assert.equal(copy.ariaOpenSettingsSection("通用设置", false), "打开通用设置");
    assert.equal(copy.ariaOpenSettingsSection("通用设置", true), "打开通用设置（有未保存修改）");
    assert.equal(copy.ariaOpenSettingsSection("模型与来源", true), "打开模型与来源设置（有未保存修改）");

    settings.updateProviderDraft({ label: "Edited API" });
    settings.updateGeneralDraft({ requestTimeoutMs: "90000" });
    settings.updateSuperAgentDraft({ githubLogin: "edited-bot" });

    assert.deepEqual(settings.dirtySettingsSections(), [
      { id: "provider", title: "模型与来源" },
      { id: "general", title: "通用设置" },
      { id: "superagent", title: "超级代理" },
    ]);
    assert.equal(settings.isSettingsSectionDirty("provider"), true);
    assert.equal(settings.isSettingsSectionDirty("general"), true);
    assert.equal(settings.isSettingsSectionDirty("superagent"), true);

    settings.resetProviderDraft();
    assert.equal(settings.isSettingsSectionDirty("provider"), false);
    assert.deepEqual(settings.dirtySettingsSections(), [
      { id: "general", title: "通用设置" },
      { id: "superagent", title: "超级代理" },
    ]);

    settings.resetGeneralDraft();
    settings.resetSuperAgentDraft();
    assert.deepEqual(settings.dirtySettingsSections(), []);
  });

  it("returns boolean from adoptProviderSettings and handles manual vs automatic and forced refresh", async () => {
    const [nsh, , store, toast, settings] = await loadSettingsModules();
    const prevRpc = store.client.rpc;
    const base = makeSettingsSnapshot();
    const serverSnapshot = makeSettingsSnapshot({
      theme: "light",
      requestTimeoutMs: 75000,
      providerSources: [
        {
          ...base.providerSources[0],
          label: "Server Updated API",
          revision: 2,
        },
      ],
      superAgent: {
        ...base.superAgent,
        maxWorkers: 5,
      },
    });

    try {
      store.connectionState.set("online");
      store.coreSettings.set(base);
      nsh.setColorScheme("light");
      toast.clearAllToasts();
      settings.seedSettingsFormsFromCache();

      // Clean adoption returns true
      assert.equal(settings.adoptProviderSettings(base), true);

      // Dirty provider edit causes adoptProviderSettings to skip and return false
      settings.updateProviderDraft({ label: "Local Dirty API" });
      assert.equal(settings.adoptProviderSettings(serverSnapshot, false), false);
      assert.equal(settings.providerDraft().label, "Local Dirty API");

      // New-source draft is skipped when force = false, and overwritten when force = true
      await settings.selectProviderSource(null, false);
      settings.updateProviderDraft({ label: "Unsaved New Source" });
      assert.equal(settings.adoptProviderSettings(serverSnapshot, false), false);
      assert.equal(settings.providerDraft().isNew, true);
      assert.equal(settings.adoptProviderSettings(serverSnapshot, true), true);
      assert.equal(settings.providerDraft().isNew, false);
      assert.equal(settings.providerDraft().label, "Server Updated API");

      // Reset to base and dirty general (with theme preview) + superagent, leaving provider clean
      store.coreSettings.set(base);
      settings.adoptProviderSettings(base, true);
      settings.adoptGeneralSettings(base, true);
      settings.adoptSuperAgentSettings(base, true);
      settings.updateGeneralDraft({ theme: "dark", requestTimeoutMs: "99999" });
      nsh.setColorScheme("dark");
      settings.updateSuperAgentDraft({ githubLogin: "local-bot", webhookSecret: "sec-123" });

      store.client.rpc = async (method) => {
        if (method === "getSettings") return serverSnapshot;
        if (method === "listModels") return [];
        if (method === "listProviderPresets") return [];
        throw new Error(`Unexpected RPC: ${method}`);
      };

      // Automatic refresh must stay quiet and still reload clean provider section
      await settings.prepareSettingsPage();
      assert.equal(toast.toasts().length, 0);
      assert.equal(settings.providerDraft().label, "Server Updated API");
      assert.equal(settings.generalDraft().requestTimeoutMs, "99999");
      assert.equal(settings.superAgentDraft().githubLogin, "local-bot");

      // Manual refresh reloads clean sections, preserves dirty sections, and shows actionable toast
      await settings.prepareSettingsPage({ manual: true });
      assert.equal(toast.toasts().length, 1);
      const notice = toast.toasts()[0];
      assert.match(notice.message, /通用设置/);
      assert.match(notice.message, /超级代理/);
      assert.doesNotMatch(notice.message, /模型与来源/);
      assert.equal(notice.actionLabel, "强制刷新");
      assert.equal(typeof notice.onAction, "function");

      // Invoking the toast force-refresh action overwrites dirty drafts and rolls back theme preview
      toast.clearAllToasts();
      await notice.onAction();
      assert.equal(toast.toasts().length, 0);
      assert.equal(settings.generalDirty(), false);
      assert.equal(settings.superAgentDirty(), false);
      assert.equal(settings.generalDraft().requestTimeoutMs, "75000");
      assert.equal(settings.superAgentDraft().maxWorkers, "5");
      assert.equal(settings.superAgentDraft().webhookSecret, "");
      assert.equal(nsh.colorScheme(), "light");
    } finally {
      store.client.rpc = prevRpc;
      toast.clearAllToasts();
    }
  });

  it("names dirty sections in requestCloseSettings, rolls back theme & focus, and supports confirmLeaveSettingsIfOpen & forceCloseSettings", async () => {
    const [nsh, , store, toast, settings] = await loadSettingsModules();
    const base = makeSettingsSnapshot({ theme: "light" });
    const dialogs = [];
    let nextAction = "stay";

    try {
      clearFocusRegistryForTests();
      toast.clearAllToasts();
      nsh.__setAlertDialogHandler(async (options) => {
        dialogs.push(options);
        return { action: nextAction };
      });

      let focusCount = 0;
      registerFocusTarget("settings", { focus: () => { focusCount += 1; } });

      store.coreSettings.set(base);
      store.settingsOpen.set(true);
      settings.adoptProviderSettings(base, true);
      settings.adoptGeneralSettings(base, true);
      settings.adoptSuperAgentSettings(base, true);

      // Dirty provider + general (theme preview) + superagent (including write-only secrets)
      settings.updateProviderDraft({ label: "Dirty Provider" });
      settings.updateGeneralDraft({ theme: "dark" });
      nsh.setColorScheme("dark");
      settings.updateSuperAgentDraft({
        githubLogin: "dirty-bot",
        webhookSecret: "secret-webhook",
        boardToken: "secret-board",
      });

      // 1. Cancel close guard: dialog names all dirty sections; settings remain open and unchanged
      nextAction = "stay";
      assert.equal(await settings.requestCloseSettings(), false);
      assert.equal(dialogs.length, 1);
      assert.match(dialogs[0].description, /模型与来源/);
      assert.match(dialogs[0].description, /通用设置/);
      assert.match(dialogs[0].description, /超级代理/);
      assert.equal(store.settingsOpen(), true);
      assert.equal(nsh.colorScheme(), "dark");
      assert.equal(settings.superAgentDraft().webhookSecret, "secret-webhook");
      assert.equal(settings.superAgentDraft().boardToken, "secret-board");

      // 2. Confirm close guard via confirmLeaveSettingsIfOpen (toast navigation path): full cleanup runs
      nextAction = "discard";
      assert.equal(await store.confirmLeaveSettingsIfOpen(), true);
      assert.equal(dialogs.length, 2);
      assert.equal(store.settingsOpen(), false);
      assert.equal(settings.providerDirty(), false);
      assert.equal(settings.generalDirty(), false);
      assert.equal(settings.superAgentDirty(), false);
      assert.equal(settings.superAgentDraft().webhookSecret, "");
      assert.equal(settings.superAgentDraft().boardToken, "");
      assert.equal(nsh.colorScheme(), "light");
      await Promise.resolve();
      assert.equal(focusCount, 1);

      // 3. forceCloseSettings closes immediately without prompting while running full cleanup
      store.settingsOpen.set(true);
      settings.updateProviderDraft({ label: "Force Dirty Provider" });
      settings.updateGeneralDraft({ theme: "dark" });
      nsh.setColorScheme("dark");
      settings.updateSuperAgentDraft({
        githubLogin: "force-bot",
        webhookSecret: "force-webhook-secret",
        boardToken: "force-board-token",
      });

      settings.forceCloseSettings();
      assert.equal(dialogs.length, 2, "forceCloseSettings must never open a confirmation dialog");
      assert.equal(store.settingsOpen(), false);
      assert.equal(settings.providerDirty(), false);
      assert.equal(settings.generalDirty(), false);
      assert.equal(settings.superAgentDirty(), false);
      assert.equal(settings.superAgentDraft().webhookSecret, "");
      assert.equal(settings.superAgentDraft().boardToken, "");
      assert.equal(nsh.colorScheme(), "light");
      await Promise.resolve();
      assert.equal(focusCount, 2);
    } finally {
      nsh.__setAlertDialogHandler(async () => ({ action: "discard" }));
      clearFocusRegistryForTests();
      toast.clearAllToasts();
    }
  });

  it("wires tab dirty indicators, manual refresh, guarded Herdr attach, and forced security exits in UI components", async () => {
    const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
    const [settingsSrc, integrationsSrc, securitySrc] = await Promise.all([
      readFile(join(repoRoot, "src/components/Settings.tsx"), "utf8"),
      readFile(join(repoRoot, "src/components/settings/IntegrationsSettings.tsx"), "utf8"),
      readFile(join(repoRoot, "src/components/settings/SecuritySettings.tsx"), "utf8"),
    ]);

    // Both SettingsRail and CompactSettingsHeader check isSettingsSectionDirty and pass dirty() to ariaOpenSettingsSection
    const dirtyChecks = settingsSrc.match(/isSettingsSectionDirty\(item\(\)\.id\)/g) ?? [];
    assert.equal(dirtyChecks.length, 2);
    const ariaDirtyCalls = settingsSrc.match(/ariaOpenSettingsSection\(item\(\)\.title, dirty\(\)\)/g) ?? [];
    assert.equal(ariaDirtyCalls.length, 2);
    const dirtyDots = settingsSrc.match(/<If when=\{dirty\(\)\}>[\s\S]*?rounded-full bg-primary/g) ?? [];
    assert.equal(dirtyDots.length, 2);

    // Desktop & compact refresh buttons call prepareSettingsPage({ manual: true })
    const manualRefreshes = settingsSrc.match(/prepareSettingsPage\(\{ manual: true \}\)/g) ?? [];
    assert.equal(manualRefreshes.length, 2);

    // IntegrationsSettings guards Herdr attach with await requestCloseSettings() and never calls raw closeSettings()
    assert.doesNotMatch(integrationsSrc, /\bcloseSettings\(/);
    assert.match(integrationsSrc, /if \(!\(await requestCloseSettings\(\)\)\) return;\s*await attachHerdrTerminal\(term\(\)\.id\);/);

    // SecuritySettings uses forceCloseSettings() in revoke-current, dismissRevokedPairingCode, and logout
    assert.doesNotMatch(securitySrc, /\bcloseSettings\(/);
    const forceCloseCalls = securitySrc.match(/\bforceCloseSettings\(\)/g) ?? [];
    assert.equal(forceCloseCalls.length, 3);
  });
});

describe("ChangesTab bounded git footer, typed busy state, and TerminalPane scoped state", () => {
  it("maps activeGitAction to per-action busy flags and overflow labels without false Commit spinners", async () => {
    const {
      gitOverflowBusyLabel,
      isGitActionBusy,
    } = await import("../src/header-model.ts");

    assert.equal(isGitActionBusy(null), false);
    assert.equal(isGitActionBusy(null, "commit"), false);
    assert.equal(gitOverflowBusyLabel(null), undefined);

    const actions = [
      "commit",
      "commit-and-push",
      "push",
      "create-pr",
      "create-branch",
      "discard",
      "pull",
      "stash-push",
      "stash-pop",
      "checkout",
      "remove-worktree",
    ];
    for (const active of actions) {
      assert.equal(isGitActionBusy(active), true, `${active} should make aggregate gitActionBusy true`);
      assert.equal(isGitActionBusy(active, active), true, `${active} should match its own busy state`);
      if (active !== "commit") {
        assert.equal(isGitActionBusy(active, "commit"), false, `${active} must never spin the Commit button`);
      }
      for (const other of actions) {
        if (other !== active) {
          assert.equal(isGitActionBusy(active, other), false, `${active} must not spin ${other}`);
        }
      }
    }

    assert.equal(gitOverflowBusyLabel("pull"), "正在拉取远端…");
    assert.equal(gitOverflowBusyLabel("stash-push"), "正在暂存改动…");
    assert.equal(gitOverflowBusyLabel("stash-pop"), "正在恢复暂存…");
    assert.equal(gitOverflowBusyLabel("push"), undefined);
    assert.equal(gitOverflowBusyLabel("commit"), undefined);
  });

  it("enforces mutual exclusion between PR and New Branch forms and bounds footer height budget", async () => {
    const {
      computeChangesFooterBudget,
      resolveNextFooterForms,
    } = await import("../src/header-model.ts");

    let forms = { prFormOpen: false, newBranchOpen: false };
    forms = resolveNextFooterForms(forms, "pr");
    assert.deepEqual(forms, { prFormOpen: true, newBranchOpen: false });

    // Opening New Branch while PR form is open closes PR form.
    forms = resolveNextFooterForms(forms, "branch");
    assert.deepEqual(forms, { prFormOpen: false, newBranchOpen: true });

    // Opening PR form while New Branch is open closes New Branch.
    forms = resolveNextFooterForms(forms, "pr");
    assert.deepEqual(forms, { prFormOpen: true, newBranchOpen: false });

    // Toggling the already open form closes it.
    forms = resolveNextFooterForms(forms, "pr");
    assert.deepEqual(forms, { prFormOpen: false, newBranchOpen: false });

    // Compact short viewport preserves usable minimum diff height and caps expandable scroll height.
    const compactShort = computeChangesFooterBudget({ isRegular: false, containerHeight: 480 });
    assert.ok(compactShort.diffMinHeight >= 120, `expected diffMinHeight >= 120, got ${compactShort.diffMinHeight}`);
    assert.ok(compactShort.diffViewMinHeight >= 80, `expected diffViewMinHeight >= 80, got ${compactShort.diffViewMinHeight}`);
    assert.ok(compactShort.expandableMaxHeight <= 168, `expected compact expandableMaxHeight <= 168, got ${compactShort.expandableMaxHeight}`);
    assert.ok(
      compactShort.diffMinHeight + compactShort.expandableMaxHeight < 480,
      "diff floor + expandable cap must leave room for header and footer controls",
    );

    // Unmeasured fallback still returns bounded heights for regular and compact viewports.
    const regularDefault = computeChangesFooterBudget({ isRegular: true });
    assert.equal(regularDefault.diffMinHeight, 180);
    assert.equal(regularDefault.expandableMaxHeight, 220);

    const compactDefault = computeChangesFooterBudget({ isRegular: false, containerHeight: 0 });
    assert.equal(compactDefault.diffMinHeight, 140);
    assert.equal(compactDefault.expandableMaxHeight, 168);
  });

  it("isolates mobileDraft per paneId and prunes closed pane entries without leaking memory", async () => {
    const {
      prunePaneDrafts,
      readPaneDraft,
      writePaneDraft,
    } = await import("../src/header-model.ts");

    let drafts = {};
    assert.equal(readPaneDraft(drafts, "pane-1"), "");

    drafts = writePaneDraft(drafts, "pane-1", "git status");
    assert.equal(readPaneDraft(drafts, "pane-1"), "git status");
    assert.equal(readPaneDraft(drafts, "pane-2"), "");

    drafts = writePaneDraft(drafts, "pane-2", "npm test");
    assert.equal(readPaneDraft(drafts, "pane-1"), "git status");
    assert.equal(readPaneDraft(drafts, "pane-2"), "npm test");

    // Pruning when all panes remain open preserves object identity.
    const unchanged = prunePaneDrafts(drafts, ["pane-1", "pane-2", "pane-3"]);
    assert.equal(unchanged, drafts);

    // Closing pane-1 removes its draft while preserving pane-2.
    drafts = prunePaneDrafts(drafts, ["pane-2"]);
    assert.equal(readPaneDraft(drafts, "pane-1"), "");
    assert.equal(readPaneDraft(drafts, "pane-2"), "npm test");
    assert.deepEqual(Object.keys(drafts), ["pane-2"]);

    // Clearing a pane's draft removes the key instead of storing empty strings.
    drafts = writePaneDraft(drafts, "pane-2", "");
    assert.deepEqual(drafts, {});
  });

  it("computes exponential reconnect backoff up to 15s and resets state on manual reconnect", async () => {
    const {
      computeReconnectBackoff,
      createManualReconnectState,
      TERMINAL_RECONNECT_MAX_DELAY_MS,
    } = await import("../src/header-model.ts");

    assert.equal(TERMINAL_RECONNECT_MAX_DELAY_MS, 15000);

    const b0 = computeReconnectBackoff(0, 0.5);
    assert.equal(b0.attempt, 1);
    assert.equal(b0.delayMs, 1000);

    const b1 = computeReconnectBackoff(b0.attempt, 0.5);
    assert.equal(b1.attempt, 2);
    assert.equal(b1.delayMs, 2000);

    const b4 = computeReconnectBackoff(4, 0.5);
    assert.equal(b4.attempt, 5);
    assert.equal(b4.delayMs, 15000);

    // Higher attempts remain capped at 15s base (jitter 0.85..1.15).
    const b9Min = computeReconnectBackoff(9, 0);
    const b9Max = computeReconnectBackoff(9, 1);
    assert.equal(b9Min.delayMs, Math.round(15000 * 0.85));
    assert.equal(b9Max.delayMs, Math.round(15000 * 1.15));

    // Manual reconnect cancels any backoff timer and resets attempt counter to 0.
    const manual = createManualReconnectState();
    assert.deepEqual(manual, { attempt: 0, clearTimer: true });
    const afterReset = computeReconnectBackoff(manual.attempt, 0.5);
    assert.equal(afterReset.attempt, 1);
    assert.equal(afterReset.delayMs, 1000);
  });

  it("wires activeGitAction, bounded ChangesTab footer, and scoped TerminalPane reconnect controls", async () => {
    const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
    const [reviewStoreSrc, changesTabSrc, terminalPaneSrc, terminalDockSrc] = await Promise.all([
      readFile(join(repoRoot, "src/review-store.ts"), "utf8"),
      readFile(join(repoRoot, "src/components/review/ChangesTab.tsx"), "utf8"),
      readFile(join(repoRoot, "src/components/terminal/TerminalPane.tsx"), "utf8"),
      readFile(join(repoRoot, "src/components/terminal/TerminalDock.tsx"), "utf8"),
    ]);

    // review-store.ts: typed activeGitAction + computed gitActionBusy + atomic commit-and-push
    assert.match(reviewStoreSrc, /export const activeGitAction = signal<GitActionKind \| null>\(null\);/);
    assert.match(reviewStoreSrc, /export const gitActionBusy = computed\(\(\) => activeGitAction\(\) !== null\);/);
    assert.match(reviewStoreSrc, /activeGitAction\.set\("commit-and-push"\)/);
    assert.match(reviewStoreSrc, /activeGitAction\.set\("push"\)/);
    assert.match(reviewStoreSrc, /activeGitAction\.set\("create-branch"\)/);
    assert.match(reviewStoreSrc, /activeGitAction\.set\("discard"\)/);
    assert.match(reviewStoreSrc, /activeGitAction\.set\("pull"\)/);

    // ChangesTab.tsx: Scroll-bounded expandable forms, diff minHeight, per-action busy bindings, overflow busy status
    assert.match(changesTabSrc, /computeChangesFooterBudget\(/);
    assert.match(changesTabSrc, /resolveNextFooterForms\(/);
    assert.match(changesTabSrc, /minHeight:\s*footerBudget\(\)\.diffMinHeight/);
    assert.match(changesTabSrc, /minHeight:\s*footerBudget\(\)\.diffViewMinHeight/);
    assert.match(changesTabSrc, /maxHeight:\s*footerBudget\(\)\.expandableMaxHeight/);
    assert.match(changesTabSrc, /busy=\{isGitActionBusy\(activeGitAction\(\), "commit"\)\}/);
    assert.match(changesTabSrc, /busy=\{isGitActionBusy\(activeGitAction\(\), "commit-and-push"\)\}/);
    assert.match(changesTabSrc, /busy=\{isGitActionBusy\(activeGitAction\(\), "push"\)\}/);
    assert.match(changesTabSrc, /busy=\{isGitActionBusy\(activeGitAction\(\), "create-pr"\)\}/);
    assert.match(changesTabSrc, /busy=\{isGitActionBusy\(activeGitAction\(\), "create-branch"\)\}/);
    assert.match(changesTabSrc, /busy=\{isGitActionBusy\(activeGitAction\(\), "discard"\)\}/);
    assert.match(changesTabSrc, /gitOverflowBusyLabel\(activeGitAction\(\)\)/);

    // TerminalPane.tsx: connected reset, per-pane drafts + pruning, disabled quick keys + toast, manual reconnect in desktop & compact views
    assert.match(terminalPaneSrc, /mobileDraftsByPane = signal<PaneDraftMap>\(\{\}\)/);
    assert.match(terminalPaneSrc, /prunePaneDrafts\(current,\s*openIds\)/);
    assert.match(terminalPaneSrc, /connected\.set\(false\);[\s\S]{0,600}const connect = \(\) =>/);
    assert.match(terminalPaneSrc, /manualReconnect = \(\) =>/);
    assert.match(terminalPaneSrc, /createManualReconnectState\(\)/);
    assert.match(terminalPaneSrc, /MOBILE_QUICK_KEYS\.map[\s\S]{0,120}disabled=\{!connected\(\)\}/);
    assert.match(terminalPaneSrc, /sendQuickKey\(key\.seq\)/);
    assert.match(terminalPaneSrc, /tone:\s*"danger"/);
    assert.equal((terminalPaneSrc.match(/onPress=\{reconnectNow\}/g) ?? []).length, 2, "Reconnect button must render in both desktop header and compact banner");

    // TerminalDock.tsx: single reused TerminalPane instance preserved in single-pane mode
    assert.match(terminalDockSrc, /<TerminalPane\s+paneId=\{zoomedId\(\) \?\? primaryId\(\)!\}/);
  });
});

describe("Git read cache per-endpoint TTLs and commitDiff LRU", () => {
  const execFileAsync = promisify(execFile);

  function createSpyGit(calls) {
    return async (args, cwd, timeoutMs = 20000) => {
      calls.push({ args: [...args], cwd });
      try {
        const result = await execFileAsync("git", ["-c", "core.quotepath=false", ...args], {
          cwd,
          timeout: timeoutMs,
          maxBuffer: 2 * 1024 * 1024,
          env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
        });
        return { ok: true, stdout: result.stdout ?? "", stderr: result.stderr ?? "", exitCode: 0 };
      } catch (error) {
        const err = error ?? {};
        return {
          ok: false,
          stdout: typeof err.stdout === "string" ? err.stdout : "",
          stderr: typeof err.stderr === "string" ? err.stderr : (err.message ?? String(error)),
          exitCode: typeof err.code === "number" ? err.code : 1,
        };
      }
    };
  }

  async function initRepoFixture(t, name) {
    const root = await tempDirectory(t, name);
    const runDir = join(root, "run");
    const remoteRepo = join(root, "remote.git");
    const repo = join(root, "repo");
    const subDir = join(repo, "sub");
    await mkdir(runDir, { recursive: true });
    await mkdir(remoteRepo, { recursive: true });
    await mkdir(subDir, { recursive: true });

    git(remoteRepo, "init", "--bare", "-q", "-b", "main");
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "user.name", "Test");
    git(repo, "config", "user.email", "test@example.com");

    await writeFile(join(repo, "file.txt"), "initial\n");
    await writeFile(join(subDir, "nested.txt"), "nested\n");
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "commit-1");
    git(repo, "remote", "add", "origin", remoteRepo);
    git(repo, "push", "-q", "-u", "origin", "main");

    const head = git(repo, "rev-parse", "HEAD").trim();
    return { root, runDir, remoteRepo, repo, subDir, head };
  }

  it("coalesces 10 concurrent and 10 sequential calls for log, stash list, commitDiff, and prStatus to one subprocess each", async (t) => {
    t.mock.timers.enable({ apis: ["Date"] });
    const { root, runDir, repo, head } = await initRepoFixture(t, "git-cache-burst");
    const gitCalls = [];
    const execCalls = [];
    let prTitle = "Initial PR";
    const service = createGitService({
      runDir,
      launchWorkspace: root,
      getAllowedRoots: () => [root],
      cacheTtlMs: 1500,
      prStatusTtlMs: 15000,
      runGit: createSpyGit(gitCalls),
      runExec: async (binary, args, cwd) => {
        execCalls.push({ binary, args: [...args], cwd });
        await new Promise((resolve) => setTimeout(resolve, 10));
        if (binary === "gh" && args[0] === "pr" && args[1] === "view") {
          return {
            ok: true,
            stdout: JSON.stringify({
              number: 42,
              title: prTitle,
              url: "https://github.com/example/repo/pull/42",
              state: "OPEN",
              isDraft: false,
              headRefName: "main",
              baseRefName: "main",
              mergeable: "MERGEABLE",
              statusCheckRollup: [{ conclusion: "SUCCESS" }],
            }),
            stderr: "",
            exitCode: 0,
          };
        }
        return { ok: false, stdout: "", stderr: "unexpected", exitCode: 1 };
      },
    });

    // Warm detectRepoRoot cache once so we isolate endpoint subprocess counts.
    await service.status(repo);

    // 1. log: 10 concurrent + 10 sequential -> 1 git log subprocess
    gitCalls.length = 0;
    const logConcurrent = await Promise.all(Array.from({ length: 10 }, () => service.log({ path: repo, limit: 15 })));
    const logSequential = [];
    for (let i = 0; i < 10; i += 1) logSequential.push(await service.log({ path: repo, limit: 15 }));
    assert.equal(gitCalls.filter((c) => c.args[0] === "log").length, 1);
    assert.equal(logConcurrent[0].commits[0].hash, head);
    assert.deepEqual(logSequential[9], logConcurrent[0]);

    // 2. stash list: 10 concurrent + 10 sequential -> 1 git stash list subprocess
    gitCalls.length = 0;
    const stashConcurrent = await Promise.all(Array.from({ length: 10 }, () => service.stash({ path: repo, action: "list" })));
    for (let i = 0; i < 10; i += 1) await service.stash({ path: repo, action: "list" });
    assert.equal(gitCalls.filter((c) => c.args[0] === "stash" && c.args[1] === "list").length, 1);
    assert.deepEqual(stashConcurrent[0], { ok: true, entries: [] });

    // 3. commitDiff: 10 concurrent + 10 sequential -> 1 git show subprocess (including case-insensitive hash)
    gitCalls.length = 0;
    const diffConcurrent = await Promise.all(Array.from({ length: 10 }, (_, idx) =>
      service.commitDiff({ path: repo, hash: idx % 2 === 0 ? head : head.toUpperCase() })));
    for (let i = 0; i < 10; i += 1) await service.commitDiff({ path: repo, hash: head });
    assert.equal(gitCalls.filter((c) => c.args[0] === "show").length, 1);
    assert.equal(diffConcurrent[0].hash, head);
    assert.equal(diffConcurrent[1].hash, head.toUpperCase());
    assert.match(diffConcurrent[0].patch, /\+initial/);
    assert.equal(diffConcurrent[1].patch, diffConcurrent[0].patch);

    // 4. prStatus: 10 concurrent + 10 sequential -> 1 gh pr view subprocess
    execCalls.length = 0;
    const prConcurrent = await Promise.all(Array.from({ length: 10 }, () => service.prStatus({ path: repo })));
    for (let i = 0; i < 10; i += 1) await service.prStatus({ path: repo });
    assert.equal(execCalls.filter((c) => c.binary === "gh" && c.args[0] === "pr" && c.args[1] === "view").length, 1);
    assert.equal(prConcurrent[0].hasPr, true);
    assert.equal(prConcurrent[0].number, 42);

    // 5. After 1501ms (past cacheTtlMs=1500), log & stash expire, but prStatus (15000ms) & commitDiff (LRU) remain cached.
    t.mock.timers.tick(1501);
    gitCalls.length = 0;
    execCalls.length = 0;
    await service.log({ path: repo, limit: 15 });
    await service.stash({ path: repo, action: "list" });
    await service.commitDiff({ path: repo, hash: head });
    await service.prStatus({ path: repo });
    assert.equal(gitCalls.filter((c) => c.args[0] === "log").length, 1);
    assert.equal(gitCalls.filter((c) => c.args[0] === "stash" && c.args[1] === "list").length, 1);
    assert.equal(gitCalls.filter((c) => c.args[0] === "show").length, 0);
    assert.equal(execCalls.length, 0);

    // 6. After 15001ms total, prStatus expires and re-fetches.
    prTitle = "Updated PR";
    t.mock.timers.tick(13500);
    const refreshedPr = await service.prStatus({ path: repo });
    assert.equal(execCalls.length, 1);
    assert.equal(refreshedPr.title, "Updated PR");
  });

  it("supports fresh: true bypass for log, stash list, and prStatus", async (t) => {
    const { root, runDir, repo } = await initRepoFixture(t, "git-cache-fresh");
    const gitCalls = [];
    const execCalls = [];
    let prCounter = 0;
    const service = createGitService({
      runDir,
      launchWorkspace: root,
      getAllowedRoots: () => [root],
      cacheTtlMs: 60_000,
      prStatusTtlMs: 60_000,
      runGit: createSpyGit(gitCalls),
      runExec: async (binary, args) => {
        execCalls.push({ binary, args: [...args] });
        prCounter += 1;
        return {
          ok: true,
          stdout: JSON.stringify({
            number: prCounter,
            title: `PR #${prCounter}`,
            url: `https://github.com/example/repo/pull/${prCounter}`,
            state: "OPEN",
            isDraft: false,
            headRefName: "main",
            baseRefName: "main",
            mergeable: "MERGEABLE",
            statusCheckRollup: [],
          }),
          stderr: "",
          exitCode: 0,
        };
      },
    });

    await service.log({ path: repo, limit: 15 });
    await service.stash({ path: repo, action: "list" });
    const firstPr = await service.prStatus({ path: repo });
    assert.equal(firstPr.number, 1);

    gitCalls.length = 0;
    execCalls.length = 0;
    await service.log({ path: repo, limit: 15 });
    await service.stash({ path: repo, action: "list" });
    await service.prStatus({ path: repo });
    assert.equal(gitCalls.filter((c) => c.args[0] === "log" || c.args[0] === "stash").length, 0);
    assert.equal(execCalls.length, 0);

    await service.log({ path: repo, limit: 15, fresh: true });
    await service.stash({ path: repo, action: "list", fresh: true });
    const freshPr = await service.prStatus({ path: repo, fresh: true });
    assert.equal(gitCalls.filter((c) => c.args[0] === "log").length, 1);
    assert.equal(gitCalls.filter((c) => c.args[0] === "stash" && c.args[1] === "list").length, 1);
    assert.equal(execCalls.length, 1);
    assert.equal(freshPr.number, 2);
  });

  it("invalidates mutable caches on commit, stash push/pop, checkout, pull, push, and createPr while keeping commitDiff intact", async (t) => {
    const { root, runDir, remoteRepo, repo, subDir, head } = await initRepoFixture(t, "git-cache-invalidate");
    const gitCalls = [];
    const execCalls = [];
    let hasPr = false;
    const service = createGitService({
      runDir,
      launchWorkspace: root,
      getAllowedRoots: () => [root],
      cacheTtlMs: 60_000,
      prStatusTtlMs: 60_000,
      runGit: createSpyGit(gitCalls),
      runExec: async (binary, args) => {
        execCalls.push({ binary, args: [...args] });
        if (binary === "gh" && args[0] === "pr" && args[1] === "create") {
          hasPr = true;
          return { ok: true, stdout: "https://github.com/example/repo/pull/99\n", stderr: "", exitCode: 0 };
        }
        if (binary === "gh" && args[0] === "pr" && args[1] === "view") {
          if (!hasPr) return { ok: false, stdout: "", stderr: "no pull requests found", exitCode: 1 };
          return {
            ok: true,
            stdout: JSON.stringify({
              number: 99,
              title: "Created PR",
              url: "https://github.com/example/repo/pull/99",
              state: "OPEN",
              isDraft: false,
              headRefName: "main",
              baseRefName: "main",
              mergeable: "MERGEABLE",
              statusCheckRollup: [],
            }),
            stderr: "",
            exitCode: 0,
          };
        }
        return { ok: false, stdout: "", stderr: "unexpected", exitCode: 1 };
      },
    });

    // Populate commitDiff once (should survive every mutation below).
    await service.commitDiff({ path: repo, hash: head });

    const primeMutableCaches = async (targetPath = subDir) => {
      await service.log({ path: targetPath, limit: 15 });
      await service.stash({ path: targetPath, action: "list" });
      await service.prStatus({ path: targetPath });
    };

    const assertMutableInvalidatedAndCommitDiffIntact = async (label, targetPath = subDir) => {
      gitCalls.length = 0;
      execCalls.length = 0;
      await service.log({ path: targetPath, limit: 15 });
      await service.stash({ path: targetPath, action: "list" });
      await service.prStatus({ path: targetPath });
      await service.commitDiff({ path: targetPath, hash: head });
      assert.equal(gitCalls.filter((c) => c.args[0] === "log").length, 1, `${label}: expected log cache miss`);
      assert.equal(gitCalls.filter((c) => c.args[0] === "stash" && c.args[1] === "list").length, 1, `${label}: expected stash cache miss`);
      assert.equal(execCalls.filter((c) => c.args[1] === "view").length, 1, `${label}: expected prStatus cache miss`);
      assert.equal(gitCalls.filter((c) => c.args[0] === "show").length, 0, `${label}: expected commitDiff to remain cached`);
    };

    // 1. commit (testing subdirectory cache entries invalidated by repoRoot mutation)
    await primeMutableCaches(subDir);
    await writeFile(join(repo, "file.txt"), "v2\n");
    await service.commit({ path: repo, message: "commit-2", stageAll: true });
    await assertMutableInvalidatedAndCommitDiffIntact("commit", subDir);

    // 2. stash push
    await primeMutableCaches(repo);
    await writeFile(join(repo, "file.txt"), "stashed-work\n");
    await service.stash({ path: repo, action: "push", message: "wip" });
    await assertMutableInvalidatedAndCommitDiffIntact("stash push", repo);

    // 3. stash pop
    await primeMutableCaches(repo);
    await service.stash({ path: repo, action: "pop" });
    await assertMutableInvalidatedAndCommitDiffIntact("stash pop", repo);
    await writeFile(join(repo, "file.txt"), "v2\n");

    // 4. checkout
    git(repo, "branch", "feature");
    await primeMutableCaches(repo);
    await service.checkout({ path: repo, branch: "feature" });
    await assertMutableInvalidatedAndCommitDiffIntact("checkout", repo);
    await service.checkout({ path: repo, branch: "main" });

    // 5. push
    await primeMutableCaches(repo);
    await service.push({ path: repo, remote: "origin", branch: "main" });
    await assertMutableInvalidatedAndCommitDiffIntact("push", repo);

    // 6. pull
    const otherClone = join(root, "other");
    git(root, "clone", "-q", remoteRepo, otherClone);
    git(otherClone, "config", "user.name", "Other");
    git(otherClone, "config", "user.email", "other@example.com");
    await writeFile(join(otherClone, "remote.txt"), "from-remote\n");
    git(otherClone, "add", ".");
    git(otherClone, "commit", "-q", "-m", "remote-commit");
    git(otherClone, "push", "-q", "origin", "main");
    await primeMutableCaches(repo);
    await service.pull({ path: repo, remote: "origin", branch: "main" });
    await assertMutableInvalidatedAndCommitDiffIntact("pull", repo);

    // 7. createPr invalidates cached prStatus so new PR appears on next read
    await primeMutableCaches(repo);
    const beforePr = await service.prStatus({ path: repo });
    assert.equal(beforePr.hasPr, false);
    await service.createPr({ path: repo, title: "Created PR", body: "body" });
    gitCalls.length = 0;
    execCalls.length = 0;
    const afterPr = await service.prStatus({ path: repo });
    assert.equal(execCalls.filter((c) => c.args[1] === "view").length, 1);
    assert.equal(afterPr.hasPr, true);
    assert.equal(afterPr.number, 99);
    await service.commitDiff({ path: repo, hash: head });
    assert.equal(gitCalls.filter((c) => c.args[0] === "show").length, 0);
  });

  it("enforces commitDiff LRU entry-count and byte-budget eviction, oversized patch bypass with coalescing, and failure eviction", async (t) => {
    const { root, runDir, repo } = await initRepoFixture(t, "git-cache-lru");
    const hashes = [];
    for (let i = 1; i <= 4; i += 1) {
      await writeFile(join(repo, `c${i}.txt`), `payload-${i}-${"x".repeat(40)}\n`);
      git(repo, "add", ".");
      git(repo, "commit", "-q", "-m", `c${i}`);
      hashes.push(git(repo, "rev-parse", "HEAD").trim());
    }
    await writeFile(join(repo, "big.txt"), `${"B".repeat(500)}\n`);
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "big");
    const bigHash = git(repo, "rev-parse", "HEAD").trim();

    // Part A: entry-count LRU eviction (cap = 2)
    const countCalls = [];
    const countService = createGitService({
      runDir,
      launchWorkspace: root,
      getAllowedRoots: () => [root],
      commitDiffMaxEntries: 2,
      commitDiffMaxBytes: 1024 * 1024,
      runGit: createSpyGit(countCalls),
    });
    await countService.commitDiff({ path: repo, hash: hashes[0] });
    await countService.commitDiff({ path: repo, hash: hashes[1] });
    // Touch hashes[0] so hashes[1] becomes least recently used.
    await countService.commitDiff({ path: repo, hash: hashes[0] });
    await countService.commitDiff({ path: repo, hash: hashes[2] });
    countCalls.length = 0;
    await countService.commitDiff({ path: repo, hash: hashes[0] }); // hit
    await countService.commitDiff({ path: repo, hash: hashes[2] }); // hit
    assert.equal(countCalls.filter((c) => c.args[0] === "show").length, 0);
    await countService.commitDiff({ path: repo, hash: hashes[1] }); // evicted -> miss
    assert.equal(countCalls.filter((c) => c.args[0] === "show").length, 1);

    // Part B: byte-budget eviction + oversized single patch skipped from LRU while coalesced in-flight
    const samplePatch = await countService.commitDiff({ path: repo, hash: hashes[0] });
    const smallBytes = Buffer.byteLength(samplePatch.patch, "utf8");
    const byteCalls = [];
    const baseSpy = createSpyGit(byteCalls);
    const byteService = createGitService({
      runDir,
      launchWorkspace: root,
      getAllowedRoots: () => [root],
      commitDiffMaxEntries: 64,
      commitDiffMaxBytes: smallBytes + 40, // fits 1 small patch, not 2, and smaller than bigHash
      runGit: async (args, cwd, timeoutMs) => {
        if (args[0] === "show") await new Promise((resolve) => setTimeout(resolve, 15));
        return baseSpy(args, cwd, timeoutMs);
      },
    });
    await byteService.commitDiff({ path: repo, hash: hashes[0] });
    await byteService.commitDiff({ path: repo, hash: hashes[1] }); // evicts hashes[0] due to byte cap
    byteCalls.length = 0;
    await byteService.commitDiff({ path: repo, hash: hashes[1] }); // hit
    assert.equal(byteCalls.filter((c) => c.args[0] === "show").length, 0);
    await byteService.commitDiff({ path: repo, hash: hashes[0] }); // evicted -> miss
    assert.equal(byteCalls.filter((c) => c.args[0] === "show").length, 1);

    // Oversized patch: concurrent calls coalesce to 1 subprocess, not stored in cache, existing entry preserved.
    byteCalls.length = 0;
    const bigResults = await Promise.all(Array.from({ length: 5 }, () => byteService.commitDiff({ path: repo, hash: bigHash })));
    assert.equal(byteCalls.filter((c) => c.args[0] === "show").length, 1);
    assert.match(bigResults[0].patch, /BBBBBB/);
    // Subsequent call to oversized patch must re-run git show (not cached).
    byteCalls.length = 0;
    await byteService.commitDiff({ path: repo, hash: bigHash });
    assert.equal(byteCalls.filter((c) => c.args[0] === "show").length, 1);
    // Existing smaller entry hashes[0] was NOT evicted by the oversized patch.
    byteCalls.length = 0;
    await byteService.commitDiff({ path: repo, hash: hashes[0] });
    assert.equal(byteCalls.filter((c) => c.args[0] === "show").length, 0);

    // Part C: failed subprocess calls are never cached (commitDiff + getOrComputeCached)
    let failShow = true;
    let failLog = true;
    let showAttempts = 0;
    let logAttempts = 0;
    const realSpy = createSpyGit([]);
    const errorService = createGitService({
      runDir,
      launchWorkspace: root,
      getAllowedRoots: () => [root],
      runGit: async (args, cwd, timeoutMs) => {
        if (args[0] === "show") {
          showAttempts += 1;
          if (failShow) return { ok: false, stdout: "", stderr: "transient git show failure", exitCode: 1 };
        }
        if (args[0] === "log") {
          logAttempts += 1;
          if (failLog) throw new Error("transient git log failure");
        }
        return realSpy(args, cwd, timeoutMs);
      },
    });
    await assert.rejects(() => errorService.commitDiff({ path: repo, hash: hashes[0] }), /transient git show failure/);
    failShow = false;
    const recoveredDiff = await errorService.commitDiff({ path: repo, hash: hashes[0] });
    assert.equal(showAttempts, 2);
    assert.match(recoveredDiff.patch, /payload-1/);

    await assert.rejects(() => errorService.log({ path: repo, limit: 10 }), /transient git log failure/);
    failLog = false;
    const recoveredLog = await errorService.log({ path: repo, limit: 10 });
    assert.equal(logAttempts, 2);
    assert.equal(recoveredLog.isGitRepo, true);
    assert.ok(recoveredLog.commits.length >= 4);
  });
});

describe("Version-cached allowed roots and request-scoped Git validation", () => {
  it("caches frozen roots by rootsVersion without calling getAll on cache hits, and invalidates only on root-affecting mutations", async (t) => {
    const dir = await tempDirectory(t, "allowed-roots-cache");
    const runDir = join(dir, "run");
    const launchWorkspace = join(dir, "launch");
    const extraWs = join(dir, "extra-ws");
    const threadWs1 = join(dir, "thread-ws-1");
    const threadWs2 = join(dir, "thread-ws-2");
    const threadRepo = join(dir, "thread-repo");
    const threadWt = join(dir, "thread-wt");
    await Promise.all([
      mkdir(runDir, { recursive: true }),
      mkdir(launchWorkspace, { recursive: true }),
      mkdir(extraWs, { recursive: true }),
      mkdir(threadWs1, { recursive: true }),
      mkdir(threadWs2, { recursive: true }),
    ]);

    const store = createFleetStore(runDir);
    let getAllCalls = 0;
    const wrappedStore = {
      ...store,
      getAll() {
        getAllCalls += 1;
        return store.getAll();
      },
    };

    const getAllowedRoots = createAllowedRoots({
      runDir,
      launchWorkspace,
      fleetStore: wrappedStore,
    });

    // 1. Initial read computes once and returns a frozen array.
    const v0 = store.getRootsVersion();
    const r0 = getAllowedRoots();
    assert.equal(getAllCalls, 1);
    assert.ok(Object.isFrozen(r0), "Expected cached allowed roots array to be frozen");

    // Repeated calls without mutations return the exact same cached array without calling getAll.
    assert.strictEqual(getAllowedRoots(), r0);
    assert.strictEqual(getAllowedRoots(), r0);
    assert.equal(getAllCalls, 1);

    // 2. patchState does NOT bump rootsVersion or invalidate cache.
    await store.patchState({
      settled: { "sess-a": "2026-12-21T00:00:00.000Z" },
      snoozed: { "sess-a": Date.now() + 60_000 },
    });
    assert.equal(store.getRootsVersion(), v0);
    assert.strictEqual(getAllowedRoots(), r0);
    assert.equal(getAllCalls, 1);

    // 3. addAllowedWorkspace bumps rootsVersion and invalidates cache; duplicate add is a no-op.
    const added = await store.addAllowedWorkspace(extraWs);
    const v1 = store.getRootsVersion();
    assert.ok(v1 > v0);
    const r1 = getAllowedRoots();
    assert.equal(getAllCalls, 2);
    assert.notStrictEqual(r1, r0);
    assert.ok(Object.isFrozen(r1));
    assert.ok(r1.includes(added));

    await store.addAllowedWorkspace(extraWs);
    assert.equal(store.getRootsVersion(), v1);
    assert.strictEqual(getAllowedRoots(), r1);
    assert.equal(getAllCalls, 2);

    // 4. upsertThread with path fields bumps rootsVersion; non-path update does NOT.
    await store.upsertThread("sess-1", { workspace: threadWs1, title: "initial" });
    const v2 = store.getRootsVersion();
    assert.ok(v2 > v1);
    const r2 = getAllowedRoots();
    assert.equal(getAllCalls, 3);
    assert.ok(r2.includes(threadWs1));

    // Unchanged path fields -> no invalidation.
    await store.upsertThread("sess-1", { title: "renamed", workspace: threadWs1 });
    assert.equal(store.getRootsVersion(), v2);
    assert.strictEqual(getAllowedRoots(), r2);
    assert.equal(getAllCalls, 3);

    // New thread without path fields -> no invalidation.
    await store.upsertThread("sess-nopath", { title: "no-paths" });
    assert.equal(store.getRootsVersion(), v2);
    assert.strictEqual(getAllowedRoots(), r2);
    assert.equal(getAllCalls, 3);

    // Changing workspace / repoRoot / worktreePath invalidates cache.
    await store.upsertThread("sess-1", { workspace: threadWs2 });
    const v3 = store.getRootsVersion();
    assert.ok(v3 > v2);
    const r3 = getAllowedRoots();
    assert.equal(getAllCalls, 4);
    assert.ok(r3.includes(threadWs2));
    assert.ok(!r3.includes(threadWs1));

    await store.upsertThread("sess-1", { repoRoot: threadRepo });
    const v4 = store.getRootsVersion();
    assert.ok(v4 > v3);
    const r4 = getAllowedRoots();
    assert.equal(getAllCalls, 5);
    assert.ok(r4.includes(threadRepo));

    await store.upsertThread("sess-1", { worktreePath: threadWt });
    const v5 = store.getRootsVersion();
    assert.ok(v5 > v4);
    const r5 = getAllowedRoots();
    assert.equal(getAllCalls, 6);
    assert.ok(r5.includes(threadWt));

    // 5. deleteThread without path fields or missing sessionId does NOT invalidate; deleting a thread with path fields DOES.
    await store.deleteThread("missing-session");
    assert.equal(store.getRootsVersion(), v5);
    await store.deleteThread("sess-nopath");
    assert.equal(store.getRootsVersion(), v5);
    assert.strictEqual(getAllowedRoots(), r5);
    assert.equal(getAllCalls, 6);

    await store.deleteThread("sess-1");
    const v6 = store.getRootsVersion();
    assert.ok(v6 > v5);
    const r6 = getAllowedRoots();
    assert.equal(getAllCalls, 7);
    assert.ok(!r6.includes(threadWs2));
    assert.ok(!r6.includes(threadRepo));
    assert.ok(!r6.includes(threadWt));

    // 6. load() bumps rootsVersion and invalidates cache.
    const diskWs = join(dir, "from-disk");
    await writeFile(join(runDir, "fleet-meta.json"), JSON.stringify({
      version: 1,
      threads: { "disk-1": { sessionId: "disk-1", workspace: diskWs } },
      settled: {},
      snoozed: {},
      allowedWorkspaces: [added],
    }));
    await store.load();
    const v7 = store.getRootsVersion();
    assert.ok(v7 > v6);
    const r7 = getAllowedRoots();
    assert.equal(getAllCalls, 8);
    assert.ok(r7.includes(diskWs));
  });

  it("falls back to full recomputation when fleetStore lacks getRootsVersion", async (t) => {
    const dir = await tempDirectory(t, "allowed-roots-fallback");
    const launchWorkspace = join(dir, "launch");
    const dynamicWs = join(dir, "dynamic");
    await mkdir(launchWorkspace, { recursive: true });

    let threads = {};
    let getAllCalls = 0;
    const mockStore = {
      getAll() {
        getAllCalls += 1;
        return threads;
      },
      getAllowedWorkspaces() {
        return [];
      },
    };

    const getAllowedRoots = createAllowedRoots({
      runDir: join(dir, "run"),
      launchWorkspace,
      fleetStore: mockStore,
    });

    const first = getAllowedRoots();
    assert.equal(getAllCalls, 1);
    assert.ok(Object.isFrozen(first));
    assert.ok(!first.includes(dynamicWs));

    threads = { t1: { workspace: dynamicWs } };
    const second = getAllowedRoots();
    assert.equal(getAllCalls, 2);
    assert.ok(Object.isFrozen(second));
    assert.ok(second.includes(dynamicWs));
  });

  it("reads getAllowedRoots once per status, searchFiles, and 16-repo summaryBatch request", async (t) => {
    const dir = await tempDirectory(t, "git-request-scoped-roots");
    const runDir = join(dir, "run");
    const root = join(dir, "repos");
    await Promise.all([mkdir(runDir, { recursive: true }), mkdir(root, { recursive: true })]);

    const repoPaths = [];
    for (let i = 0; i < 16; i += 1) {
      const repoDir = join(root, `repo-${i}`);
      await mkdir(repoDir, { recursive: true });
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repoDir });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repoDir });
      await writeFile(join(repoDir, `file-${i}.txt`), `repo ${i}\n`, "utf8");
      execFileSync("git", ["add", "."], { cwd: repoDir });
      execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: repoDir });
      repoPaths.push(repoDir);
    }

    const fleetStore = createFleetStore(runDir);
    const baseGetAllowedRoots = createAllowedRoots({ runDir, launchWorkspace: root, fleetStore });
    let rootCalls = 0;
    const instrumentedGetAllowedRoots = () => {
      rootCalls += 1;
      return baseGetAllowedRoots();
    };

    const service = createGitService({
      runDir,
      launchWorkspace: root,
      fleetStore,
      getAllowedRoots: instrumentedGetAllowedRoots,
      cacheTtlMs: 0,
    });

    // 1. status() -> 1 getAllowedRoots call
    rootCalls = 0;
    const st = await service.status(repoPaths[0]);
    assert.equal(st.isGitRepo, true);
    assert.equal(rootCalls, 1, `Expected 1 getAllowedRoots call for status, got ${rootCalls}`);

    // 2. searchFiles() -> 1 getAllowedRoots call (cold file search index + detectRepoRoot(fileSearch: true))
    rootCalls = 0;
    const searchRes = await service.searchFiles({ rootPath: repoPaths[0], query: "file-0" });
    assert.deepEqual(searchRes.files, ["file-0.txt"]);
    assert.equal(rootCalls, 1, `Expected 1 getAllowedRoots call for searchFiles, got ${rootCalls}`);

    // 3. 16-repo summaryBatch() -> 1 getAllowedRoots call
    rootCalls = 0;
    const batchRes = await service.summaryBatch({ paths: repoPaths });
    assert.equal(Object.keys(batchRes.summaries).length, 16);
    assert.equal(rootCalls, 1, `Expected 1 getAllowedRoots call for 16-repo summaryBatch, got ${rootCalls}`);
  });
});

describe("Super Agent settings validation, draft cleanup, and offline guards", () => {
  let superAgentModPromise;
  let mockStoreState;

  function loadSuperAgentModule() {
    if (!superAgentModPromise) {
      function createSignal(initial) {
        let value = initial;
        const read = () => value;
        read.set = (next) => {
          value = next;
        };
        read.update = (updater) => {
          value = updater(value);
        };
        return read;
      }

      mockStoreState = {
        coreSettings: createSignal(undefined),
        settingsWritable: createSignal(true),
        workspace: createSignal("/repo/workspace"),
        saveCalls: [],
        saveImpl: async (input) => {
          const current = mockStoreState.coreSettings() ?? {
            theme: "system",
            defaultPermission: "workspace",
            requestTimeoutMs: 60000,
            contextBudgetChars: 100000,
            agentProfiles: [],
          };
          if (input?.settings?.superAgent) {
            const sa = input.settings.superAgent;
            const next = {
              ...current,
              superAgent: {
                enabled: sa.enabled,
                workspace: sa.workspace,
                routerProfileId: sa.routerProfileId,
                workerProfileId: sa.workerProfileId,
                maxWorkers: sa.maxWorkers,
                workItems: sa.workItems,
                github: sa.github
                  ? {
                      login: sa.github.login,
                      repos: sa.github.repos,
                      webhook: sa.github.webhook,
                      hasWebhookSecret: Boolean(sa.github.webhookSecret || current.superAgent?.github?.hasWebhookSecret),
                    }
                  : undefined,
                board: sa.board
                  ? {
                      url: sa.board.url,
                      projectId: sa.board.projectId,
                      accountable: sa.board.accountable,
                      hasToken: Boolean(sa.board.token || current.superAgent?.board?.hasToken),
                    }
                  : undefined,
              },
            };
            mockStoreState.coreSettings.set(next);
            return next;
          }
          return current;
        },
      };

      const nshVirtualUrl = "data:text/javascript;base64," + Buffer.from(`
        export function signal(initial) {
          let value = initial;
          const read = () => value;
          read.set = (next) => { value = next; };
          read.update = (fn) => { value = fn(value); };
          return read;
        }
        export function computed(fn) { return () => fn(); }
        export function batch(fn) { return fn(); }
      `).toString("base64");

      globalThis.__superAgentTestStore = mockStoreState;
      const storeVirtualUrl = "data:text/javascript;base64," + Buffer.from(`
        const s = globalThis.__superAgentTestStore;
        export const coreSettings = s.coreSettings;
        export const settingsWritable = s.settingsWritable;
        export const workspace = s.workspace;
        export async function saveSettings(input) {
          s.saveCalls.push(input);
          return s.saveImpl(input);
        }
      `).toString("base64");

      const hooks = registerHooks({
        resolve(specifier, context, nextResolve) {
          if (context.parentURL?.includes("/src/settings/")) {
            if (specifier === "nsh") return { url: nshVirtualUrl, shortCircuit: true };
            if (specifier === "../store") return { url: storeVirtualUrl, shortCircuit: true };
            if (
              specifier.startsWith(".") &&
              !specifier.endsWith(".ts") &&
              !specifier.endsWith(".tsx") &&
              !specifier.endsWith(".js") &&
              !specifier.endsWith(".mjs")
            ) {
              return nextResolve(`${specifier}.ts`, context);
            }
          }
          return nextResolve(specifier, context);
        },
      });

      superAgentModPromise = import("../src/settings/super-agent.ts?superagent-unit=1").finally(() => {
        hooks.deregister();
      });
    }
    return superAgentModPromise;
  }

  function baseSettings(overrides = {}) {
    return {
      theme: "system",
      defaultPermission: "workspace",
      requestTimeoutMs: 60000,
      contextBudgetChars: 100000,
      agentProfiles: [
        {
          id: "sa-router",
          name: "Router",
          description: "Routes events",
          whenToUse: "Always",
          instructions: "Route events",
          enabled: true,
          isolation: "shared",
          permission: "workspace",
          revision: 1,
        },
      ],
      superAgent: {
        enabled: false,
        workspace: "/repo/workspace",
        routerProfileId: "sa-router",
        workerProfileId: "sa-worker",
        maxWorkers: 2,
        workItems: { backend: "local" },
        github: {
          login: "octocat",
          repos: ["owner/repo"],
          webhook: { port: 8787 },
          hasWebhookSecret: true,
        },
        ...overrides,
      },
    };
  }

  it("blocks save on invalid maxWorkers, webhookPort, and role IDs without reverting draft values", async () => {
    const mod = await loadSuperAgentModule();
    try {
      mockStoreState.saveCalls.length = 0;
      mockStoreState.settingsWritable.set(true);
      const initial = baseSettings();
      mockStoreState.coreSettings.set(initial);
      mod.adoptSuperAgentSettings(initial, true);

      const invalidCases = [
        { maxWorkers: "0", webhookPort: "8787" },
        { maxWorkers: "-3", webhookPort: "8787" },
        { maxWorkers: "65", webhookPort: "8787" },
        { maxWorkers: "2.5", webhookPort: "8787" },
        { maxWorkers: "abc", webhookPort: "8787" },
        { maxWorkers: "", webhookPort: "8787" },
        { maxWorkers: "2", webhookPort: "0" },
        { maxWorkers: "2", webhookPort: "-80" },
        { maxWorkers: "2", webhookPort: "65536" },
        { maxWorkers: "2", webhookPort: "80.5" },
        { maxWorkers: "2", webhookPort: "port" },
        { maxWorkers: "2", webhookPort: "" },
      ];

      for (const tc of invalidCases) {
        mod.updateSuperAgentDraft({
          maxWorkers: tc.maxWorkers,
          webhookPort: tc.webhookPort,
          routerProfileId: "sa-router",
          workerProfileId: "sa-worker",
        });
        const ok = await mod.saveSuperAgentConfig();
        assert.equal(ok, false, `Expected save failure for ${JSON.stringify(tc)}`);
        assert.equal(mockStoreState.saveCalls.length, 0, "Invalid values must not call saveSettings");
        assert.equal(mod.superAgentConfigStatus().state, "error");
        assert.ok(mod.superAgentValidation().length >= 1);
        assert.equal(mod.superAgentDraft().maxWorkers, tc.maxWorkers, "Typed maxWorkers must not be reverted");
        assert.equal(mod.superAgentDraft().webhookPort, tc.webhookPort, "Typed webhookPort must not be reverted");
        if (tc.maxWorkers !== "2") {
          assert.ok(mod.superAgentFieldErrors().maxWorkers, `Expected field error for maxWorkers=${tc.maxWorkers}`);
        }
        if (tc.webhookPort !== "8787") {
          assert.ok(mod.superAgentFieldErrors().webhookPort, `Expected field error for webhookPort=${tc.webhookPort}`);
        }
      }

      // Multiple simultaneous errors populate both ValidationList and each field error.
      mod.updateSuperAgentDraft({
        routerProfileId: "9invalid",
        workerProfileId: "bad id!",
        maxWorkers: "99",
        webhookPort: "70000",
      });
      assert.equal(await mod.saveSuperAgentConfig(), false);
      assert.equal(mod.superAgentValidation().length, 4);
      assert.ok(mod.superAgentFieldErrors().routerProfileId);
      assert.ok(mod.superAgentFieldErrors().workerProfileId);
      assert.ok(mod.superAgentFieldErrors().maxWorkers);
      assert.ok(mod.superAgentFieldErrors().webhookPort);
      assert.equal(mockStoreState.saveCalls.length, 0);

      // Editing clears validation errors and resets error status to idle.
      mod.updateSuperAgentDraft({
        routerProfileId: "sa-router",
        workerProfileId: "sa-worker",
        maxWorkers: "4",
        webhookPort: "9090",
      });
      assert.deepEqual(mod.superAgentValidation(), []);
      assert.deepEqual(mod.superAgentFieldErrors(), {});
      assert.equal(mod.superAgentConfigStatus().state, "idle");

      // Valid values save cleanly and preserve wire schema.
      assert.equal(await mod.saveSuperAgentConfig(), true);
      assert.equal(mockStoreState.saveCalls.length, 1);
      assert.equal(mockStoreState.saveCalls[0].settings.superAgent.maxWorkers, 4);
      assert.equal(mockStoreState.saveCalls[0].settings.superAgent.github.webhook.port, 9090);
      assert.equal(mod.superAgentConfigStatus().state, "saved");
      assert.equal(mod.superAgentConfigDirty(), false);
    } finally {
      mod.resetSuperAgentDraft();
    }
  });

  it("resets config draft without wiping an open role draft and clears role dirty state on collapse", async () => {
    const mod = await loadSuperAgentModule();
    try {
      mockStoreState.saveCalls.length = 0;
      mockStoreState.settingsWritable.set(true);
      const initial = baseSettings();
      mockStoreState.coreSettings.set(initial);
      mod.adoptSuperAgentSettings(initial, true);

      // Edit both config (including write-only secrets) and role draft.
      mod.updateSuperAgentDraft({
        maxWorkers: "8",
        webhookSecret: "new-secret",
        boardToken: "new-token",
      });
      mod.toggleAgentProfileDraft();
      mod.updateAgentProfileDraft({
        id: "reviewer",
        name: "Code Reviewer",
        instructions: "Review PRs",
      });
      assert.equal(mod.superAgentConfigDirty(), true);
      assert.equal(mod.agentProfileDirty(), true);
      assert.equal(mod.superAgentDirty(), true);

      // Config footer reset restores config & clears secrets but preserves open role draft.
      mod.resetSuperAgentConfigDraft();
      assert.equal(mod.superAgentConfigDirty(), false);
      assert.equal(mod.superAgentDraft().maxWorkers, "2");
      assert.equal(mod.superAgentDraft().webhookSecret, "");
      assert.equal(mod.superAgentDraft().boardToken, "");
      assert.equal(mod.agentProfileDraft().open, true);
      assert.equal(mod.agentProfileDraft().id, "reviewer");
      assert.equal(mod.agentProfileDirty(), true);
      assert.equal(mod.superAgentDirty(), true);

      // Collapsing the role form clears hidden dirty edits so settings close sees clean state.
      mod.toggleAgentProfileDraft();
      assert.equal(mod.agentProfileDraft().open, false);
      assert.equal(mod.agentProfileDraft().id, "");
      assert.equal(mod.agentProfileDraft().name, "");
      assert.equal(mod.agentProfileDirty(), false);
      assert.equal(mod.superAgentDirty(), false);

      // Reopening starts with a fresh clean draft.
      mod.toggleAgentProfileDraft();
      assert.equal(mod.agentProfileDraft().open, true);
      assert.equal(mod.agentProfileDraft().id, "");
      assert.equal(mod.agentProfileDirty(), false);
    } finally {
      mod.resetSuperAgentDraft();
    }
  });

  it("blocks config and role mutations when offline or busy and separates role status feedback", async () => {
    const mod = await loadSuperAgentModule();
    try {
      mockStoreState.saveCalls.length = 0;
      const initial = baseSettings();
      mockStoreState.coreSettings.set(initial);
      mod.adoptSuperAgentSettings(initial, true);

      // Offline guard blocks saveSuperAgentConfig, saveAgentProfile, removeAgentProfile.
      mockStoreState.settingsWritable.set(false);
      mod.updateSuperAgentDraft({ maxWorkers: "4" });
      assert.equal(await mod.saveSuperAgentConfig(), false);
      assert.equal(
        await mod.saveAgentProfile({
          id: "reviewer",
          name: "Reviewer",
          description: "Desc",
          whenToUse: "Desc",
          instructions: "Check",
          isolation: "worktree",
          permission: "workspace",
        }),
        false,
      );
      assert.equal(await mod.removeAgentProfile("sa-router"), false);
      assert.equal(mockStoreState.saveCalls.length, 0);

      // Invalid role ID sets agentProfileStatus & agentProfileFieldErrors without touching config status.
      mockStoreState.settingsWritable.set(true);
      assert.equal(
        await mod.saveAgentProfile({
          id: "1bad-role",
          name: "Bad",
          description: "Desc",
          whenToUse: "Desc",
          instructions: "Check",
          isolation: "worktree",
          permission: "workspace",
        }),
        false,
      );
      assert.equal(mod.agentProfileStatus().state, "error");
      assert.ok(mod.agentProfileFieldErrors().id);
      assert.equal(mod.superAgentConfigStatus().state, "idle");
    } finally {
      mockStoreState.settingsWritable.set(true);
      mod.resetSuperAgentDraft();
    }
  });

  it("wires SuperAgentSettings.tsx with shared validation, SaveStatusLine, SegmentedControl, numeric keyboardType, and offline guards", async () => {
    const repoRoot = fileURLToPath(new URL("..", import.meta.url));
    const src = await readFile(join(repoRoot, "src/components/settings/SuperAgentSettings.tsx"), "utf8");

    assert.doesNotMatch(src, /controlHeightClass/);
    assert.doesNotMatch(src, /superAgentError/);
    assert.doesNotMatch(src, /superAgentNotice/);
    assert.match(src, /<ValidationList\s+errors=\{superAgentValidation\(\)\}\s*\/>/);
    assert.match(src, /<SaveStatusLine\s+status=\{agentProfileStatus\(\)\}\s*\/>/);
    assert.match(src, /<SaveStatusLine[\s\S]*?status=\{superAgentConfigStatus\(\)\}[\s\S]*?idleText=\{superAgentConfigDirty\(\) \? "有未保存更改" : ""\}/);
    assert.match(src, /onPress=\{\(\) => resetSuperAgentConfigDraft\(\)\}/);
    assert.match(src, /disabled=\{!superAgentConfigDirty\(\) \|\| disabled\(\)\}/);
    assert.match(src, /const disabled = \(\) => !settingsWritable\(\) \|\| superAgentBusy\(\);/);
    assert.match(src, /<Switch[\s\S]*?disabled=\{disabled\(\)\}/);
    assert.equal((src.match(/<SegmentedControl\b/g) ?? []).length, 3, "Expected 3 SegmentedControl usages (isolation, permission, backend)");
    assert.equal((src.match(/keyboardType="numeric"/g) ?? []).length, 2, "Expected numeric keyboardType on maxWorkers and webhookPort");
    assert.match(src, /error=\{superAgentFieldErrors\(\)\.maxWorkers\}/);
    assert.match(src, /error=\{superAgentFieldErrors\(\)\.webhookPort\}/);
    assert.match(src, /error=\{superAgentFieldErrors\(\)\.routerProfileId\}/);
    assert.match(src, /error=\{superAgentFieldErrors\(\)\.workerProfileId\}/);
    assert.match(src, /error=\{agentProfileFieldErrors\(\)\.id\}/);
  });
});

describe("InfoTab workspace memoization and refresh TTL deduplication", () => {
  let nshHooksRegistered = false;
  let modulesPromise;

  function loadInfoRefreshModules() {
    if (!nshHooksRegistered) {
      nshHooksRegistered = true;
      registerHooks({
        resolve(specifier, context, nextResolve) {
          if (specifier === "nsh") {
            return { url: "nsh-info-test:nsh", shortCircuit: true };
          }
          if (specifier === "nsh/base") {
            return { url: "nsh-info-test:nsh-base", shortCircuit: true };
          }
          if (
            context.parentURL?.includes("/src/") &&
            specifier.startsWith(".") &&
            !specifier.endsWith(".ts") &&
            !specifier.endsWith(".tsx") &&
            !specifier.endsWith(".js") &&
            !specifier.endsWith(".mjs")
          ) {
            return nextResolve(`${specifier}.ts`, context);
          }
          return nextResolve(specifier, context);
        },
        load(url, context, nextLoad) {
          if (url === "nsh-info-test:nsh-base") {
            return {
              format: "module",
              shortCircuit: true,
              source: `
export const AlertDialog = {
  async show() {
    return { action: "discard" };
  },
};
`,
            };
          }
          if (url === "nsh-info-test:nsh") {
            return {
              format: "module",
              shortCircuit: true,
              source: `
let activeObserver = null;
let batchDepth = 0;
const pendingEffects = new Set();

function markDownstream(node) {
  for (const sub of Array.from(node.subs)) {
    if (sub.kind === "computed") {
      if (!sub.dirty) {
        sub.dirty = true;
        markDownstream(sub);
      }
    } else if (sub.kind === "effect" && !sub.disposed) {
      pendingEffects.add(sub);
    }
  }
}

function detachDeps(observer) {
  for (const dep of observer.deps.keys()) {
    dep.subs.delete(observer);
  }
  observer.deps.clear();
}

function runEffect(eff, force) {
  if (eff.disposed) return;
  if (!force) {
    let changed = false;
    for (const [dep, seenVersion] of eff.deps.entries()) {
      if (dep.refresh) dep.refresh();
      if (dep.version !== seenVersion) {
        changed = true;
        break;
      }
    }
    if (!changed) return;
  }
  detachDeps(eff);
  const prev = activeObserver;
  activeObserver = eff;
  try {
    if (typeof eff.cleanup === "function") eff.cleanup();
    eff.cleanup = eff.fn();
  } finally {
    activeObserver = prev;
  }
}

function flushEffects() {
  if (batchDepth > 0) return;
  while (pendingEffects.size > 0) {
    const queue = Array.from(pendingEffects);
    pendingEffects.clear();
    for (const eff of queue) {
      if (!eff.disposed) runEffect(eff, false);
    }
  }
}

export function signal(initial, options) {
  let value = initial;
  const equals = options && "equals" in options ? options.equals : Object.is;
  const node = { kind: "signal", version: 0, subs: new Set() };
  function read() {
    if (activeObserver) {
      node.subs.add(activeObserver);
      activeObserver.deps.set(node, node.version);
    }
    return value;
  }
  read.set = (next) => {
    if (equals !== false && (typeof equals === "function" ? equals(value, next) : value === next)) return;
    value = next;
    node.version += 1;
    markDownstream(node);
    flushEffects();
  };
  read.update = (fn) => read.set(fn(value));
  return read;
}

export function computed(fn) {
  let value;
  const node = {
    kind: "computed",
    version: 0,
    initialized: false,
    dirty: true,
    deps: new Map(),
    subs: new Set(),
    refresh() {
      if (node.initialized && !node.dirty) return;
      if (node.initialized) {
        let changed = false;
        for (const [dep, seenVersion] of node.deps.entries()) {
          if (dep.refresh) dep.refresh();
          if (dep.version !== seenVersion) {
            changed = true;
            break;
          }
        }
        node.dirty = false;
        if (!changed) return;
      }
      detachDeps(node);
      const prev = activeObserver;
      activeObserver = node;
      try {
        const next = fn(value);
        if (!node.initialized || !Object.is(value, next)) {
          value = next;
          node.version += 1;
        }
        node.initialized = true;
        node.dirty = false;
      } finally {
        activeObserver = prev;
      }
    },
  };
  function read() {
    node.refresh();
    if (activeObserver) {
      node.subs.add(activeObserver);
      activeObserver.deps.set(node, node.version);
    }
    return value;
  }
  return read;
}

export function effect(fn) {
  const eff = { kind: "effect", fn, deps: new Map(), cleanup: undefined, disposed: false };
  runEffect(eff, true);
  return () => {
    eff.disposed = true;
    detachDeps(eff);
    if (typeof eff.cleanup === "function") eff.cleanup();
  };
}

export function batch(fn) {
  batchDepth += 1;
  try {
    return fn();
  } finally {
    batchDepth -= 1;
    if (batchDepth === 0) flushEffects();
  }
}

export function untracked(fn) {
  const prev = activeObserver;
  activeObserver = null;
  try {
    return fn();
  } finally {
    activeObserver = prev;
  }
}

const memStorage = new Map();
export const Storage = {
  async getItem(k) { return memStorage.has(k) ? memStorage.get(k) : null; },
  async setItem(k, v) { memStorage.set(k, String(v)); },
  async removeItem(k) { memStorage.delete(k); },
};

export const Clipboard = {
  async setString() {},
  async getString() { return ""; },
};
export const UrlScheme = { url: () => "" };
const currentScheme = signal("dark");
export function colorScheme() { return currentScheme(); }
export function setColorScheme(next) { currentScheme.set(next === "light" ? "light" : "dark"); }
export function setTheme() {}
export function token(name) { return name; }
export const horizontalSizeClass = signal("regular");
`,
            };
          }
          return nextLoad(url, context);
        },
      });
    }
    modulesPromise ??= Promise.all([
      import("nsh"),
      import("../src/store.ts"),
      import("../src/review-store.ts"),
    ]);
    return modulesPromise;
  }

  function createDeferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  function makeSnapshot(id, workspacePath, overrides = {}) {
    return {
      version: 1,
      id,
      title: "Session",
      workspace: workspacePath,
      model: "claude-sonnet",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: new Date().toISOString(),
      status: "running",
      ...overrides,
    };
  }

  it("wires memoized workspace computed in Inspector.tsx InfoTab and untracked reads in review-store.ts", async () => {
    const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
    const inspectorSrc = await readFile(join(repoRoot, "src/components/Inspector.tsx"), "utf8");
    const reviewStoreSrc = await readFile(join(repoRoot, "src/review-store.ts"), "utf8");

    assert.match(inspectorSrc, /import\s*\{[^}]*\bcomputed\b[^}]*\}\s*from\s*["']nsh["']/);
    const infoTabMatch = inspectorSrc.match(/function InfoTab\(\)\s*\{([\s\S]*?)const endpointText =/);
    assert.ok(infoTabMatch, "Expected InfoTab function in Inspector.tsx");
    const infoTabHead = infoTabMatch[1];
    assert.match(
      infoTabHead,
      /const\s+\w+\s*=\s*computed\(\(\)\s*=>\s*activeSnapshot\(\)\?\.workspace\s*\|\|\s*workspace\(\)\s*\|\|\s*""\)/,
      "InfoTab must define a computed primitive workspace string",
    );
    const effectMatch = infoTabHead.match(/effect\(\(\)\s*=>\s*\{([\s\S]*?)\}\);/);
    assert.ok(effectMatch, "Expected effect inside InfoTab");
    assert.doesNotMatch(
      effectMatch[1],
      /activeSnapshot\(/,
      "InfoTab effect must not read activeSnapshot() directly",
    );

    assert.match(
      reviewStoreSrc,
      /export async function refreshContextAndDiagnostics\([\s\S]{0,400}untracked\(\(\) =>/,
      "refreshContextAndDiagnostics must wrap reactive reads in untracked",
    );
    assert.match(
      reviewStoreSrc,
      /export async function refreshUsageStats\([\s\S]{0,250}untracked\(\(\) =>/,
      "refreshUsageStats must wrap reactive reads in untracked",
    );
  });

  it("does not re-trigger refresh helpers when activeSnapshot updates keep the same workspace string or threadMetaMap changes", async () => {
    const [nsh, store, review] = await loadInfoRefreshModules();
    const prevRpc = store.client.rpc;
    const realDateNow = Date.now;
    let now = 1_800_000_000_000;
    Date.now = () => now;

    const calls = [];
    try {
      store.client.rpc = async (method, params) => {
        calls.push({ method, params });
        if (method === "getUsageStats") return { totalCostUsd: 1.5, totalInputTokens: 100, totalOutputTokens: 50, sessionCount: 2 };
        if (method === "getProjectContext") return { files: ["README.md"], totalChars: 120 };
        if (method === "getDiagnostics") return { eventCount: 4, turnCount: 1 };
        throw new Error(`Unexpected RPC: ${method}`);
      };

      const sid = "sess-info-memo-1";
      const ws = "/tmp/ws-info-memo-1";
      nsh.batch(() => {
        store.connectionState.set("online");
        store.inspectorOpen.set(true);
        store.reviewTab.set("info");
        store.workspace.set(ws);
        store.activeSessionId.set(sid);
        store.snapshots.set({ [sid]: makeSnapshot(sid, ws, { title: "v0" }) });
      });

      let effectRuns = 0;
      const infoWorkspace = nsh.computed(() => store.activeSnapshot()?.workspace || store.workspace() || "");
      const dispose = nsh.effect(() => {
        effectRuns += 1;
        const id = store.activeSessionId();
        if (store.inspectorOpen() && store.reviewTab() === "info" && store.connectionState() === "online") {
          const resolvedWs = infoWorkspace();
          void review.refreshUsageStats(resolvedWs || undefined);
          if (id) void review.refreshContextAndDiagnostics(id);
        }
      });

      try {
        await Promise.resolve();
        await Promise.resolve();
        assert.equal(effectRuns, 1);
        assert.equal(calls.length, 3);

        // New snapshot object references with the same workspace string must NOT re-run the effect or fire RPCs.
        store.snapshots.set({ [sid]: makeSnapshot(sid, ws, { title: "v1", plan: [{ step: "a", status: "in_progress" }] }) });
        store.snapshots.set({ [sid]: makeSnapshot(sid, ws, { title: "v2", plan: [{ step: "a", status: "completed" }] }) });
        // Updating threadMetaMap must NOT re-run the effect (refreshContextAndDiagnostics reads isPtyThread inside untracked).
        store.threadMetaMap.set({ [sid]: { kind: "agent", workspace: ws, title: "meta-updated" } });

        await Promise.resolve();
        await Promise.resolve();
        assert.equal(effectRuns, 1, "Same-workspace snapshot updates and threadMetaMap updates must not re-trigger InfoTab effect");
        assert.equal(calls.length, 3, "Zero additional RPCs should be fired");
      } finally {
        dispose();
      }
    } finally {
      Date.now = realDateNow;
      store.client.rpc = prevRpc;
    }
  });

  it("deduplicates concurrent and within-TTL refreshUsageStats calls, honors force & TTL expiry, and ignores stale workspace responses", async () => {
    const [, store, review] = await loadInfoRefreshModules();
    const prevRpc = store.client.rpc;
    const realDateNow = Date.now;
    let now = 1_800_100_000_000;
    Date.now = () => now;

    try {
      store.connectionState.set("online");
      const calls = [];
      const deferreds = [];
      store.client.rpc = (method, params) => {
        calls.push({ method, params });
        const d = createDeferred();
        deferreds.push(d);
        return d.promise;
      };

      // 1. Concurrent calls for the same workspace (even with trailing slash) issue exactly 1 RPC and resolve both callers.
      const p1 = review.refreshUsageStats("/tmp/ws-dedupe-a");
      const p2 = review.refreshUsageStats("/tmp/ws-dedupe-a/");
      assert.equal(calls.length, 1);
      assert.equal(calls[0].method, "getUsageStats");
      assert.deepEqual(calls[0].params, { filter: { days: 30, workspace: "/tmp/ws-dedupe-a" } });
      assert.equal(review.usageLoading(), true);

      const statsA1 = { totalCostUsd: 2.25, totalInputTokens: 500, totalOutputTokens: 200, sessionCount: 3 };
      deferreds[0].resolve(statsA1);
      await Promise.all([p1, p2]);
      assert.equal(review.usageLoading(), false);
      assert.deepEqual(review.usageStats(), statsA1);

      // 2. Calling again within 60s TTL issues zero additional RPCs and does not toggle usageLoading.
      now += 30_000;
      await review.refreshUsageStats("/tmp/ws-dedupe-a");
      assert.equal(calls.length, 1);
      assert.equal(review.usageLoading(), false);

      // 3. Calling with { force: true } inside TTL issues one new RPC.
      const pForce = review.refreshUsageStats("/tmp/ws-dedupe-a", { force: true });
      assert.equal(calls.length, 2);
      const statsA2 = { totalCostUsd: 3.0, totalInputTokens: 700, totalOutputTokens: 300, sessionCount: 4 };
      deferreds[1].resolve(statsA2);
      await pForce;
      assert.deepEqual(review.usageStats(), statsA2);

      // 4. Advancing past 60s TTL issues one new RPC.
      now += 61_000;
      const pExpired = review.refreshUsageStats("/tmp/ws-dedupe-a");
      assert.equal(calls.length, 3);
      const statsA3 = { totalCostUsd: 3.5, totalInputTokens: 800, totalOutputTokens: 350, sessionCount: 5 };
      deferreds[2].resolve(statsA3);
      await pExpired;
      assert.deepEqual(review.usageStats(), statsA3);

      // 5. Stale workspace response cannot overwrite newer workspace response.
      const pSlowB = review.refreshUsageStats("/tmp/ws-dedupe-b");
      const pFastC = review.refreshUsageStats("/tmp/ws-dedupe-c");
      assert.equal(calls.length, 5);
      const statsB = { totalCostUsd: 99.0, totalInputTokens: 1, totalOutputTokens: 1, sessionCount: 1 };
      const statsC = { totalCostUsd: 4.2, totalInputTokens: 900, totalOutputTokens: 400, sessionCount: 6 };

      deferreds[4].resolve(statsC);
      await pFastC;
      assert.deepEqual(review.usageStats(), statsC);
      assert.equal(review.usageLoading(), false);

      // Now the older /tmp/ws-dedupe-b resolves late — must be ignored.
      deferreds[3].resolve(statsB);
      await pSlowB;
      assert.deepEqual(review.usageStats(), statsC, "Stale workspace response must not overwrite newer usageStats");
      assert.equal(review.usageLoading(), false);
    } finally {
      Date.now = realDateNow;
      store.client.rpc = prevRpc;
    }
  });

  it("deduplicates refreshContextAndDiagnostics concurrently and within TTL, ignores stale session responses, and refetches after expiry", async () => {
    const [, store, review] = await loadInfoRefreshModules();
    const prevRpc = store.client.rpc;
    const realDateNow = Date.now;
    let now = 1_800_200_000_000;
    Date.now = () => now;

    try {
      store.connectionState.set("online");
      store.activeSessionId.set("sess-ctx-1");

      const calls = [];
      const pendingByKey = new Map();
      store.client.rpc = (method, params) => {
        calls.push({ method, params });
        const d = createDeferred();
        const key = `${method}:${params.sessionId}:${calls.length}`;
        pendingByKey.set(key, d);
        return d.promise;
      };

      // 1. Concurrent calls for the same sessionId share one in-flight pair of RPCs.
      const p1 = review.refreshContextAndDiagnostics("sess-ctx-1");
      const p2 = review.refreshContextAndDiagnostics("sess-ctx-1");
      assert.equal(calls.length, 2);
      assert.deepEqual(calls.map((c) => c.method), ["getProjectContext", "getDiagnostics"]);

      const ctx1 = { files: ["a.ts"], totalChars: 42 };
      const diag1 = { eventCount: 10, turnCount: 2 };
      pendingByKey.get("getProjectContext:sess-ctx-1:1").resolve(ctx1);
      pendingByKey.get("getDiagnostics:sess-ctx-1:2").resolve(diag1);
      await Promise.all([p1, p2]);
      assert.deepEqual(review.projectContextData(), ctx1);
      assert.deepEqual(review.diagnosticsData(), diag1);

      // 2. Repeated call within 30s TTL issues zero additional RPCs.
      now += 15_000;
      await review.refreshContextAndDiagnostics("sess-ctx-1");
      assert.equal(calls.length, 2);

      // 3. { force: true } bypasses TTL and issues fresh RPCs.
      const pForce = review.refreshContextAndDiagnostics("sess-ctx-1", { force: true });
      assert.equal(calls.length, 4);
      const ctx1b = { files: ["a.ts", "b.ts"], totalChars: 84 };
      const diag1b = { eventCount: 12, turnCount: 3 };
      pendingByKey.get("getProjectContext:sess-ctx-1:3").resolve(ctx1b);
      pendingByKey.get("getDiagnostics:sess-ctx-1:4").resolve(diag1b);
      await pForce;
      assert.deepEqual(review.projectContextData(), ctx1b);
      assert.deepEqual(review.diagnosticsData(), diag1b);

      // 4. Switching activeSessionId triggers fresh RPCs and ignores stale responses from the prior session.
      store.activeSessionId.set("sess-ctx-2");
      review.resetFilesForSession();
      assert.equal(review.projectContextData(), undefined);
      assert.equal(review.diagnosticsData(), undefined);

      const pSlow2 = review.refreshContextAndDiagnostics("sess-ctx-2");
      assert.equal(calls.length, 6);

      // Switch to sess-ctx-3 before sess-ctx-2 resolves.
      store.activeSessionId.set("sess-ctx-3");
      review.resetFilesForSession();
      const pFast3 = review.refreshContextAndDiagnostics("sess-ctx-3");
      assert.equal(calls.length, 8);

      const ctx3 = { files: ["c.ts"], totalChars: 30 };
      const diag3 = { eventCount: 3, turnCount: 1 };
      pendingByKey.get("getProjectContext:sess-ctx-3:7").resolve(ctx3);
      pendingByKey.get("getDiagnostics:sess-ctx-3:8").resolve(diag3);
      await pFast3;
      assert.deepEqual(review.projectContextData(), ctx3);
      assert.deepEqual(review.diagnosticsData(), diag3);

      // Stale sess-ctx-2 resolves late — must NOT overwrite sess-ctx-3's signals.
      pendingByKey.get("getProjectContext:sess-ctx-2:5").resolve({ files: ["stale.ts"], totalChars: 999 });
      pendingByKey.get("getDiagnostics:sess-ctx-2:6").resolve({ eventCount: 999, turnCount: 99 });
      await pSlow2;
      assert.deepEqual(review.projectContextData(), ctx3);
      assert.deepEqual(review.diagnosticsData(), diag3);

      // 5. After TTL expires and resetFilesForSession clears state, sess-ctx-3 refetches cleanly.
      now += 31_000;
      review.resetFilesForSession();
      assert.equal(review.projectContextData(), undefined);
      assert.equal(review.diagnosticsData(), undefined);
      const pRefetch = review.refreshContextAndDiagnostics("sess-ctx-3");
      assert.equal(calls.length, 10);
      const ctx3Fresh = { files: ["c.ts", "d.ts"], totalChars: 60 };
      const diag3Fresh = { eventCount: 6, turnCount: 2 };
      pendingByKey.get("getProjectContext:sess-ctx-3:9").resolve(ctx3Fresh);
      pendingByKey.get("getDiagnostics:sess-ctx-3:10").resolve(diag3Fresh);
      await pRefetch;
      assert.deepEqual(review.projectContextData(), ctx3Fresh);
      assert.deepEqual(review.diagnosticsData(), diag3Fresh);
    } finally {
      Date.now = realDateNow;
      store.client.rpc = prevRpc;
    }
  });

  it("cuts RPC volume in a 20-update snapshot burst from 60 (3 * 20) to 3 while Info tab stays open", async (t) => {
    const [nsh, store, review] = await loadInfoRefreshModules();
    const prevRpc = store.client.rpc;
    const realDateNow = Date.now;
    let now = 1_800_300_000_000;
    Date.now = () => now;

    try {
      const BURST_UPDATES = 20;
      const ws = "/tmp/ws-burst-bench";
      const sid = "sess-burst-bench";

      // Measure baseline (unmemoized activeSnapshot() read + uncached RPCs) across 20 snapshot updates.
      let baselineRpcCount = 0;
      store.client.rpc = async (method) => {
        baselineRpcCount += 1;
        if (method === "getUsageStats") return { totalCostUsd: 1, totalInputTokens: 10, totalOutputTokens: 5, sessionCount: 1 };
        if (method === "getProjectContext") return { files: [], totalChars: 0 };
        if (method === "getDiagnostics") return { eventCount: 1, turnCount: 1 };
        throw new Error(`Unexpected RPC: ${method}`);
      };

      nsh.batch(() => {
        store.connectionState.set("online");
        store.inspectorOpen.set(true);
        store.reviewTab.set("info");
        store.workspace.set(ws);
        store.activeSessionId.set(sid);
        store.snapshots.set({ [sid]: makeSnapshot(sid, ws, { title: "init-0" }) });
      });

      const disposeBaseline = nsh.effect(() => {
        const id = store.activeSessionId();
        if (store.inspectorOpen() && store.reviewTab() === "info" && store.connectionState() === "online") {
          const snapshotWs = store.activeSnapshot()?.workspace || store.workspace() || undefined;
          void store.client.rpc("getUsageStats", { filter: { days: 30, workspace: snapshotWs } });
          if (id) {
            void store.client.rpc("getProjectContext", { sessionId: id });
            void store.client.rpc("getDiagnostics", { sessionId: id });
          }
        }
      });
      for (let i = 1; i < BURST_UPDATES; i += 1) {
        store.snapshots.set({ [sid]: makeSnapshot(sid, ws, { title: `update-${i}` }) });
      }
      disposeBaseline();
      await Promise.resolve();
      assert.equal(baselineRpcCount, 3 * BURST_UPDATES, "Baseline unmemoized InfoTab should issue 60 RPCs across 20 snapshots");

      // Measure optimized path (computed workspace key + TTL/in-flight deduplicated helpers) across 20 snapshot updates.
      let optimizedRpcCount = 0;
      const optimizedMethods = [];
      store.client.rpc = async (method) => {
        optimizedRpcCount += 1;
        optimizedMethods.push(method);
        if (method === "getUsageStats") return { totalCostUsd: 1, totalInputTokens: 10, totalOutputTokens: 5, sessionCount: 1 };
        if (method === "getProjectContext") return { files: ["README.md"], totalChars: 10 };
        if (method === "getDiagnostics") return { eventCount: 2, turnCount: 1 };
        throw new Error(`Unexpected RPC: ${method}`);
      };

      const optSid = "sess-burst-opt";
      const optWs = "/tmp/ws-burst-opt";
      nsh.batch(() => {
        store.workspace.set(optWs);
        store.activeSessionId.set(optSid);
        store.snapshots.set({ [optSid]: makeSnapshot(optSid, optWs, { title: "opt-0" }) });
      });

      const infoWorkspace = nsh.computed(() => store.activeSnapshot()?.workspace || store.workspace() || "");
      const disposeOpt = nsh.effect(() => {
        const id = store.activeSessionId();
        if (store.inspectorOpen() && store.reviewTab() === "info" && store.connectionState() === "online") {
          const resolvedWs = infoWorkspace();
          void review.refreshUsageStats(resolvedWs || undefined);
          if (id) void review.refreshContextAndDiagnostics(id);
        }
      });
      for (let i = 1; i < BURST_UPDATES; i += 1) {
        store.snapshots.set({ [optSid]: makeSnapshot(optSid, optWs, { title: `opt-${i}` }) });
      }
      disposeOpt();
      await Promise.resolve();
      await Promise.resolve();

      t.diagnostic(`[benchmark InfoTab 20-update burst] baseline=${baselineRpcCount} RPCs vs optimized=${optimizedRpcCount} RPCs`);
      assert.equal(optimizedRpcCount, 3, "Optimized InfoTab must issue exactly 3 RPCs (1 per endpoint) across 20 snapshots");
      assert.deepEqual(optimizedMethods, ["getUsageStats", "getProjectContext", "getDiagnostics"]);
    } finally {
      Date.now = realDateNow;
      store.client.rpc = prevRpc;
    }
  });
});

describe("Integrations & Security settings hardening", () => {
  let nshHooksRegistered = false;
  let integrationsModPromise;
  let storeModPromise;
  let toastModPromise;

  const NSH_INLINE_STUB = `
export function signal(initial) {
  let value = initial;
  const fn = () => value;
  fn.set = (next) => { value = next; };
  fn.update = (updater) => { value = updater(value); };
  fn.peek = () => value;
  return fn;
}
export function computed(getter) {
  const fn = () => getter();
  fn.peek = () => getter();
  return fn;
}
export function batch(fn) { return fn(); }
export function effect() { return () => {}; }
const storageMap = new Map();
export const Storage = {
  async getItem(key) { return storageMap.has(key) ? storageMap.get(key) : null; },
  async setItem(key, value) { storageMap.set(key, String(value)); },
  async removeItem(key) { storageMap.delete(key); },
};
export const UrlScheme = { url: () => "" };
export const colorScheme = signal("light");
export function setColorScheme(mode) { colorScheme.set(mode); }
export function setTheme() {}
export function token(name) { return name; }
export const platform = "web";
export const horizontalSizeClass = signal("regular");
`;

  function loadIntegrationsModules() {
    if (!nshHooksRegistered) {
      nshHooksRegistered = true;
      const stubUrl = `data:text/javascript;base64,${Buffer.from(NSH_INLINE_STUB, "utf8").toString("base64")}`;
      registerHooks({
        resolve(specifier, context, nextResolve) {
          if (specifier === "nsh" || specifier === "nsh/base") {
            return { url: stubUrl, shortCircuit: true };
          }
          if (
            context.parentURL?.includes("/src/") &&
            specifier.startsWith(".") &&
            !specifier.endsWith(".ts") &&
            !specifier.endsWith(".tsx") &&
            !specifier.endsWith(".js") &&
            !specifier.endsWith(".mjs")
          ) {
            return nextResolve(`${specifier}.ts`, context);
          }
          return nextResolve(specifier, context);
        },
      });
    }
    if (!globalThis.location) {
      globalThis.location = { origin: "http://127.0.0.1:4173", href: "http://127.0.0.1:4173/" };
    }
    if (!globalThis.window) {
      globalThis.window = {
        innerWidth: 1280,
        innerHeight: 800,
        addEventListener() {},
        removeEventListener() {},
      };
    }
    if (!globalThis.document) {
      globalThis.document = {
        visibilityState: "visible",
        addEventListener() {},
        removeEventListener() {},
      };
    }
    storeModPromise ??= import("../src/store.ts");
    integrationsModPromise ??= import("../src/integrations.ts");
    toastModPromise ??= import("../src/toast.ts");
    return Promise.all([storeModPromise, integrationsModPromise, toastModPromise]);
  }

  function mockJsonResponse(data, status = 200) {
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: new Headers({ "content-type": "application/json" }),
      async json() { return data; },
      async text() { return JSON.stringify(data); },
    };
  }

  it("propagates partial failures in refreshIntegrations and refreshHerdr without hiding successful sections", async (t) => {
    const [store, integrations] = await loadIntegrationsModules();
    const prevFetch = globalThis.fetch;
    const prevRpc = store.client.rpc;
    const prevConn = store.connectionState();
    t.after(() => {
      globalThis.fetch = prevFetch;
      store.client.rpc = prevRpc;
      store.connectionState.set(prevConn);
    });

    store.connectionState.set("online");
    integrations.mcpServers.set([]);
    integrations.plugins.set([]);
    integrations.runtimeInfo.set(undefined);

    const samplePlugin = {
      manifest: { id: "plug-1", name: "Plugin One", version: "1.0.0", description: "", builtin: false, capabilities: [] },
      enabled: true,
      status: "running",
      activeSessions: 0,
    };
    const sampleRuntime = {
      controlSocketPath: "/tmp/forge.sock",
      ctlScriptPath: "/app/scripts/ctl.mjs",
      nodePath: "/usr/bin/node",
      workspace: "/repo",
      herdrAvailable: true,
    };

    store.client.rpc = async (method) => {
      if (method === "listMcpServers") {
        throw new Error("MCP registry offline");
      }
      if (method === "listPlugins") {
        return [samplePlugin];
      }
      return null;
    };

    let herdrListDeferred;
    globalThis.fetch = async (url) => {
      const pathname = new URL(String(url), "http://127.0.0.1:4173").pathname;
      if (pathname === "/api/fleet/runtime") {
        return mockJsonResponse(sampleRuntime, 200);
      }
      if (pathname === "/api/herdr/status") {
        return mockJsonResponse({ available: true, version: "hc 1.2.0" }, 200);
      }
      if (pathname === "/api/herdr/list") {
        return await new Promise((resolve) => {
          herdrListDeferred = () => resolve(mockJsonResponse({ error: "herdr list timeout" }, 500));
        });
      }
      if (pathname === "/api/herdr/machines") {
        return mockJsonResponse({ machines: [{ id: "gpu-1", target: "ssh://gpu-1", status: "online" }] }, 200);
      }
      return mockJsonResponse({}, 200);
    };

    const refreshPromise = integrations.refreshIntegrations();
    // Wait until refreshHerdr starts and herdrListDeferred is captured
    while (!herdrListDeferred) {
      await new Promise((r) => setTimeout(r, 5));
    }
    assert.equal(integrations.herdrLoading(), true, "herdrLoading should be true while refreshHerdr is in flight");
    herdrListDeferred();
    await refreshPromise;

    assert.equal(integrations.herdrLoading(), false);
    assert.equal(integrations.integrationsLoading(), false);
    // Partial successes are preserved
    assert.equal(integrations.plugins().length, 1);
    assert.equal(integrations.runtimeInfo()?.ctlScriptPath, "/app/scripts/ctl.mjs");
    assert.equal(integrations.herdrAvailable(), true);
    assert.equal(integrations.herdrMachines().length, 1);
    // Failed sections record explicit errors
    assert.match(integrations.mcpLoadError() ?? "", /MCP registry offline/);
    assert.equal(integrations.pluginsLoadError(), undefined);
    assert.equal(integrations.runtimeLoadError(), undefined);
    assert.match(integrations.herdrLoadError() ?? "", /herdr list timeout/);
    assert.match(integrations.integrationsError() ?? "", /MCP registry offline/);
    assert.match(integrations.integrationsError() ?? "", /herdr list timeout/);
  });

  it("tracks per-item pending state for checkMcpHealth and checkPlugin without blocking unrelated rows", async (t) => {
    const [store, integrations] = await loadIntegrationsModules();
    const prevRpc = store.client.rpc;
    const prevConn = store.connectionState();
    t.after(() => {
      store.client.rpc = prevRpc;
      store.connectionState.set(prevConn);
    });

    store.connectionState.set("online");
    const deferreds = new Map();
    const calls = [];
    store.client.rpc = async (method, fields = {}) => {
      const key = `${method}:${fields.serverId ?? fields.pluginId}`;
      calls.push(key);
      return await new Promise((resolve) => {
        deferreds.set(key, resolve);
      });
    };

    const mcpA = integrations.checkMcpHealth("srv-a");
    // Duplicate call for same serverId must be ignored while in flight
    const mcpADup = integrations.checkMcpHealth("srv-a");
    const mcpB = integrations.checkMcpHealth("srv-b");
    const plugA = integrations.checkPlugin("plug-a");

    assert.equal(integrations.mcpCheckingMap()["srv-a"], true);
    assert.equal(integrations.mcpCheckingMap()["srv-b"], true);
    assert.equal(integrations.pluginCheckingMap()["plug-a"], true);
    assert.equal(integrations.integrationsBusy(), false, "Per-item health checks must not block unrelated rows via integrationsBusy");

    deferreds.get("getMcpHealth:srv-a")({ serverId: "srv-a", status: "ready", message: "3 tools available" });
    await Promise.all([mcpA, mcpADup]);
    assert.equal(Boolean(integrations.mcpCheckingMap()["srv-a"]), false);
    assert.equal(integrations.mcpCheckingMap()["srv-b"], true, "Other row check must remain pending independently");
    assert.equal(integrations.mcpHealthMap()["srv-a"]?.message, "3 tools available");

    deferreds.get("getMcpHealth:srv-b")({ serverId: "srv-b", status: "error", message: "connection refused" });
    deferreds.get("checkPlugin:plug-a")({ pluginId: "plug-a", status: "unavailable", message: "missing binary" });
    await Promise.all([mcpB, plugA]);

    assert.equal(Boolean(integrations.mcpCheckingMap()["srv-b"]), false);
    assert.equal(Boolean(integrations.pluginCheckingMap()["plug-a"]), false);
    assert.equal(integrations.pluginHealthMap()["plug-a"]?.message, "missing binary");
    assert.equal(calls.filter((c) => c === "getMcpHealth:srv-a").length, 1);
  });

  it("returns boolean from runHerdrTerminal and formats health badges semantically in Chinese", async (t) => {
    const [, integrations] = await loadIntegrationsModules();
    const prevFetch = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = prevFetch;
    });

    integrations.runtimeInfo.set({
      controlSocketPath: "/tmp/forge.sock",
      ctlScriptPath: "/app/scripts/ctl.mjs",
      nodePath: "/usr/bin/node",
      workspace: "/repo",
      herdrAvailable: false,
    });

    globalThis.fetch = async (url) => {
      const pathname = new URL(String(url), "http://127.0.0.1:4173").pathname;
      if (pathname === "/api/herdr/run") {
        return mockJsonResponse({ error: "hc spawn failed" }, 500);
      }
      return mockJsonResponse({}, 200);
    };

    const failedOk = await integrations.runHerdrTerminal({ command: "npm test", machine: "local" });
    assert.equal(failedOk, false);
    assert.match(integrations.integrationsError() ?? "", /hc spawn failed/);
    assert.equal(integrations.integrationsBusy(), false);

    globalThis.fetch = async (url) => {
      const pathname = new URL(String(url), "http://127.0.0.1:4173").pathname;
      if (pathname === "/api/herdr/run") {
        return mockJsonResponse({ ok: true }, 200);
      }
      return mockJsonResponse({}, 200);
    };

    const succeededOk = await integrations.runHerdrTerminal({ command: "npm test", machine: "local" });
    assert.equal(succeededOk, true);
    assert.equal(integrations.integrationsError(), undefined);
    assert.match(integrations.integrationsNotice() ?? "", /npm test/);

    assert.deepEqual(integrations.formatHealthBadge("ready"), { tone: "success", label: "就绪" });
    assert.deepEqual(integrations.formatHealthBadge("disabled"), { tone: "neutral", label: "已停用" });
    assert.deepEqual(integrations.formatHealthBadge("degraded"), { tone: "warning", label: "异常" });
    assert.deepEqual(integrations.formatHealthBadge("unavailable"), { tone: "danger", label: "不可用" });
    assert.deepEqual(integrations.formatHealthBadge("error"), { tone: "danger", label: "异常" });
  });

  it("reports clipboard success, failed result, and rejected promises via showToast and enforces settings UI contracts", async () => {
    const [, , toast] = await loadIntegrationsModules();
    toast.clearAllToasts();

    async function runCopyFlow(writeText, text, successMessage, failureMessage) {
      try {
        const result = await writeText(text);
        if (result === "failed") {
          toast.showToast(failureMessage, { tone: "danger" });
          return false;
        }
        toast.showToast(successMessage, { tone: "primary" });
        return true;
      } catch {
        toast.showToast(failureMessage, { tone: "danger" });
        return false;
      }
    }

    assert.equal(await runCopyFlow(async () => "copied", "123456", "已复制 6 位配对码", "复制配对码失败"), true);
    assert.equal(toast.toasts().at(-1)?.message, "已复制 6 位配对码");
    assert.equal(toast.toasts().at(-1)?.tone, "primary");

    assert.equal(await runCopyFlow(async () => "failed", "123456", "已复制 6 位配对码", "复制配对码失败"), false);
    assert.equal(toast.toasts().at(-1)?.message, "复制配对码失败");
    assert.equal(toast.toasts().at(-1)?.tone, "danger");

    assert.equal(
      await runCopyFlow(async () => { throw new Error("clipboard denied"); }, "cmd", "已复制 CLI 命令", "复制命令失败"),
      false,
    );
    assert.equal(toast.toasts().at(-1)?.message, "复制命令失败");
    assert.equal(toast.toasts().at(-1)?.tone, "danger");
    toast.clearAllToasts();

    const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
    const integrationsSrc = await readFile(join(repoRoot, "src/components/settings/IntegrationsSettings.tsx"), "utf8");
    const securitySrc = await readFile(join(repoRoot, "src/components/settings/SecuritySettings.tsx"), "utf8");

    // IntegrationsSettings contracts
    assert.equal((integrationsSrc.match(/<SettingsGroup\b/g) ?? []).length, 3, "All three IntegrationsSettings sections must use SettingsGroup");
    assert.ok(integrationsSrc.includes("pluginsLoadError()"), "Plugins section must handle pluginsLoadError");
    assert.ok(integrationsSrc.includes('integrationsLoading() ? "加载中…" : "未发现已安装插件"'), "Plugins empty state must guard on integrationsLoading");
    assert.ok(integrationsSrc.includes("!orchestratorReady()"), "Orchestrator MCP button must be disabled when runtimeInfo is missing");
    assert.ok(integrationsSrc.includes("if (ok) {\n        herdrCmd.set(\"\");"), "Herdr command input must only clear on successful launch");
    assert.ok(integrationsSrc.includes("formatHealthBadge("), "Health badges must use formatHealthBadge");
    assert.ok(integrationsSrc.includes("health()?.message?.trim()"), "Health diagnostic message must be rendered");
    assert.ok(integrationsSrc.includes("mcpCheckingMap()"), "MCP check button must track per-item pending state");
    assert.ok(integrationsSrc.includes("pluginCheckingMap()"), "Plugin check button must track per-item pending state");
    assert.ok(integrationsSrc.includes("herdrBusy()"), "Herdr refresh button must disable while loading");

    // SecuritySettings contracts
    assert.equal((securitySrc.match(/<SettingsGroup\b/g) ?? []).length, 3, "All three SecuritySettings sections must use SettingsGroup");
    assert.equal((securitySrc.match(/void Clipboard\.writeText\(/g) ?? []).length, 0, "SecuritySettings must never fire-and-forget Clipboard.writeText");
    assert.equal((securitySrc.match(/await Clipboard\.writeText\(/g) ?? []).length, 2, "Every Clipboard.writeText call in SecuritySettings must be awaited");
    assert.ok(securitySrc.includes('result === "failed"'), "Clipboard helper must check for 'failed' return value");
    assert.equal(securitySrc.includes('notice.set("已复制'), false, "Copy actions must report via showToast instead of notice.set");
    assert.ok(securitySrc.includes('label={busy() ? "轮换中…" : "轮换配对码"}'), "Pairing code rotation button must show pending label while busy");
    assert.ok(securitySrc.includes('notifPermission() === "unavailable"'), "Notifications must distinguish unavailable state");
    assert.ok(securitySrc.includes("disabled={!cliScriptPath()}"), "CLI copy button must be disabled when ctlScriptPath is missing");
  });
});

describe("WCAG 2.2 SC 2.5.3 Label in Name helpers and component guards", () => {
  it("composes label-preserving accessible names via buildAccessibleName, ARIA_LABELS, and aria* helpers", async () => {
    const copy = await import(new URL("../src/copy.ts", import.meta.url));

    // buildAccessibleName edge cases (G208 / G211)
    assert.equal(copy.buildAccessibleName("  立即重连  "), "立即重连");
    assert.equal(copy.buildAccessibleName("立即重连", ""), "立即重连");
    assert.equal(copy.buildAccessibleName("立即重连", "   "), "立即重连");
    assert.equal(copy.buildAccessibleName("立即重连", "立即重连"), "立即重连");
    assert.equal(copy.buildAccessibleName("立即重连", "立即重连到服务"), "立即重连到服务");
    assert.equal(copy.buildAccessibleName("A-", "缩小终端字号"), "A-，缩小终端字号");
    assert.equal(copy.buildAccessibleName("  ", "仅说明"), "仅说明");

    // Centralized ARIA_LABELS constants must start with their exact visible labels verbatim
    const expectedPrefixes = [
      ["discardFileChanges", "丢弃变更"],
      ["terminalTapToType", "聚焦输入"],
      ["terminalSendToChat", "发到对话"],
      ["reproCommandInTerminal", "在终端复现"],
      ["approveOnceShortcut", "允许本次"],
      ["reconnectNow", "立即重连"],
      ["configureProviderNow", "先配置模型来源"],
      ["terminalCopyTail", "复制"],
      ["terminalAskFixError", "让代理排查"],
    ];
    for (const [key, visibleLabel] of expectedPrefixes) {
      const value = copy.ARIA_LABELS[key];
      assert.equal(typeof value, "string", `ARIA_LABELS.${key} must be a string`);
      assert.ok(
        value.startsWith(visibleLabel),
        `ARIA_LABELS.${key} ("${value}") must start with visible label "${visibleLabel}"`,
      );
    }

    // Helper functions preserve caller-supplied visible labels at the start
    const subAgentName = copy.ariaOpenSubAgent("审查助手");
    assert.ok(subAgentName.startsWith("审查助手"), `ariaOpenSubAgent("${subAgentName}") must start with visible label`);
    assert.ok(subAgentName.includes("子代理"));

    const citeRangeName = copy.ariaCiteLines("src/store.ts", 12, 20, "@ 引用 L12-L20");
    assert.ok(citeRangeName.startsWith("@ 引用 L12-L20"), `ariaCiteLines("${citeRangeName}") must start with compact label`);
    assert.ok(citeRangeName.includes("src/store.ts:L12-L20"));

    const citeFileName = copy.ariaCiteLines("src/store.ts", undefined, undefined, "@ 引用");
    assert.ok(citeFileName.startsWith("@ 引用"), `ariaCiteLines("${citeFileName}") must start with "@ 引用"`);
    assert.ok(citeFileName.includes("src/store.ts"));

    // Backwards-compatible defaults when visibleLabel is omitted (e.g., icon-only "+" button)
    assert.equal(copy.ariaCiteLines("src/store.ts", 12, 20), "引用 src/store.ts:L12-L20 到输入框");
    assert.equal(copy.ariaCiteLines("src/store.ts", 12), "引用 src/store.ts:L12 到输入框");

    const mentionOpenName = copy.ariaOpenFileAtLine("src/store.ts", 42, "src/store.ts:42");
    assert.ok(mentionOpenName.startsWith("src/store.ts:42"), `ariaOpenFileAtLine("${mentionOpenName}") must start with node.text`);
    assert.ok(mentionOpenName.includes("在文件预览中打开"));

    const openFileBtnName = copy.ariaOpenFileAtLine("src/store.ts", 42, "在文件中打开");
    assert.ok(openFileBtnName.startsWith("在文件中打开"), `ariaOpenFileAtLine("${openFileBtnName}") must start with "在文件中打开"`);
    assert.ok(openFileBtnName.includes("src/store.ts 第 42 行"));

    const openFileNoLineName = copy.ariaOpenFileAtLine("src/store.ts", undefined, "在文件中打开");
    assert.ok(openFileNoLineName.startsWith("在文件中打开"));
    assert.ok(openFileNoLineName.includes("src/store.ts"));

    assert.equal(copy.ariaOpenFileAtLine("src/store.ts", 42), "在文件预览中打开 src/store.ts 第 42 行");
  });

  it("guards all 15 UI components against WCAG 2.2 SC 2.5.3 / F96 Label-in-Name regressions", async () => {
    const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
    const read = (relPath) => readFile(join(repoRoot, relPath), "utf8");

    const [
      appSrc,
      bannerSrc,
      settingsSrc,
      sidebarSrc,
      transcriptSrc,
      messageRowsSrc,
      toolActivitySrc,
      composerSrc,
      agentsTabSrc,
      changesTabSrc,
      filesTabSrc,
      terminalDockSrc,
      terminalPaneSrc,
      pendingBoardSrc,
      quickOpenSrc,
    ] = await Promise.all([
      read("App.tsx"),
      read("src/components/ConnectionBanner.tsx"),
      read("src/components/Settings.tsx"),
      read("src/components/Sidebar.tsx"),
      read("src/components/Transcript.tsx"),
      read("src/components/transcript/MessageRows.tsx"),
      read("src/components/transcript/ToolActivity.tsx"),
      read("src/components/Composer.tsx"),
      read("src/components/review/AgentsTab.tsx"),
      read("src/components/review/ChangesTab.tsx"),
      read("src/components/review/FilesTab.tsx"),
      read("src/components/terminal/TerminalDock.tsx"),
      read("src/components/terminal/TerminalPane.tsx"),
      read("src/components/PendingBoardDialog.tsx"),
      read("src/components/QuickOpenDialog.tsx"),
    ]);

    // 1. App.tsx: blocked count button prefixes "${fleetCounts().blocked} 项待处理"
    assert.match(appSrc, /accessibilityLabel=\{buildAccessibleName\(`\$\{fleetCounts\(\)\.blocked\} 项待处理`,/);
    assert.doesNotMatch(appSrc, /accessibilityLabel="跳转到下一个待处理事项"/);

    // 2. ConnectionBanner.tsx: aligns with model().actionLabel in both idle and reconnecting states
    assert.match(bannerSrc, /accessibilityLabel=\{manualReconnecting\(\) \? model\(\)\.actionLabel : ARIA_LABELS\.reconnectNow\}/);

    // 3. Settings.tsx: omits redundant reconnect accessibilityLabel override (G211)
    assert.doesNotMatch(settingsSrc, /accessibilityLabel=\{action\(\)\.mode === "reconnect" \? ARIA_LABELS\.reconnectNow : undefined\}/);

    // 4. Sidebar.tsx: prefixes connectionSummary() in both online and offline states
    assert.match(sidebarSrc, /buildAccessibleName\(connectionSummary\(\), ARIA_LABELS\.reconnectNow\)/);
    assert.match(sidebarSrc, /buildAccessibleName\(connectionSummary\(\), "连接状态"\)/);
    assert.doesNotMatch(sidebarSrc, /`连接状态：\$\{connectionSummary\(\)\}`/);

    // 5. Transcript.tsx: uses aligned ARIA_LABELS.configureProviderNow ("先配置模型来源")
    assert.match(transcriptSrc, /label="先配置模型来源"[\s\S]*?accessibilityLabel=\{ARIA_LABELS\.configureProviderNow\}/);

    // 6. MessageRows.tsx: file mention passes node.text; code copy button syncs with copied()
    assert.match(messageRowsSrc, /accessibilityLabel=\{ariaOpenFileAtLine\(target\.path, target\.line, node\.text\)\}/);
    assert.match(messageRowsSrc, /accessibilityLabel=\{copied\(\) \? "已复制" : "复制代码"\}/);
    assert.doesNotMatch(messageRowsSrc, /accessibilityLabel="复制代码"/);

    // 7. ToolActivity.tsx: uses aligned ARIA_LABELS.reproCommandInTerminal
    assert.match(toolActivitySrc, /label="在终端复现"[\s\S]*?accessibilityLabel=\{ARIA_LABELS\.reproCommandInTerminal\}/);

    // 8. Composer.tsx: queue mode, background submit, approve once, compact pill, unconfigured CTA
    assert.match(composerSrc, /accessibilityLabel:\s*buildAccessibleName\("排队发送",/);
    assert.doesNotMatch(composerSrc, /accessibilityLabel:\s*"加入队列等待执行"/);
    assert.match(composerSrc, /accessibilityLabel=\{buildAccessibleName\("后台发送并新建 \(⌘↵\)",/);
    assert.doesNotMatch(composerSrc, /accessibilityLabel="后台发送并新建线程 \(⌘↵\)"/);
    assert.match(composerSrc, /accessibilityLabel=\{ARIA_LABELS\.approveOnceShortcut\}/);
    assert.match(composerSrc, /accessibilityLabel=\{buildAccessibleName\(formatContextCompactPillLabel\(ctxPercent\(\) \?\? 80\), ARIA_LABELS\.compactContextNow\)\}/);
    assert.match(composerSrc, /accessibilityLabel=\{buildAccessibleName\("未配置模型 · 去设置", ARIA_LABELS\.configureProviderNow\)\}/);

    // 9. AgentsTab.tsx: passes agentProfileName || title to ariaOpenSubAgent
    assert.match(agentsTabSrc, /accessibilityLabel=\{ariaOpenSubAgent\(child\(\)\.agentProfileName \|\| child\(\)\.title\)\}/);
    assert.doesNotMatch(agentsTabSrc, /accessibilityLabel=\{ariaOpenSubAgent\(child\(\)\.title\)\}/);

    // 10. ChangesTab.tsx: open in file, discard changes, cite diff lines
    assert.match(changesTabSrc, /ariaOpenFileAtLine\(activeTargetFilePath\(\)!, undefined, "在文件中打开"\)/);
    assert.match(changesTabSrc, /label="丢弃变更"[\s\S]*?accessibilityLabel=\{ARIA_LABELS\.discardFileChanges\}/);
    assert.match(changesTabSrc, /ariaCiteLines\(\s*activeTargetFilePath\(\)!,[\s\S]*?`引用到对话 \(\$\{formatCitationLabel\(/);
    assert.match(changesTabSrc, /ariaOpenFileAtLine\(\s*activeTargetFilePath\(\)!,[\s\S]*?"在文件中打开",\s*\)/);

    // 11. FilesTab.tsx: soft-wrap toggle syncs with 折行/滚动; cite button passes compact label
    assert.match(filesTabSrc, /accessibilityLabel=\{buildAccessibleName\(editorSoftWrap\(\) \? "折行" : "滚动",/);
    assert.doesNotMatch(filesTabSrc, /accessibilityLabel="切换代码预览自动换行"/);
    assert.match(filesTabSrc, /ariaCiteLines\(\s*filePreview\(\)!\.path,[\s\S]*?formatCompactCiteButtonLabel\(editorSelectionRange\(\)\),\s*\)/);

    // 12. TerminalDock.tsx: split-pane toggles prefix 主窗格 and 副窗格
    assert.match(terminalDockSrc, /accessibilityLabel=\{buildAccessibleName\("主窗格",/);
    assert.match(terminalDockSrc, /accessibilityLabel=\{buildAccessibleName\("副窗格",/);
    assert.doesNotMatch(terminalDockSrc, /accessibilityLabel="聚焦主分屏窗格"/);
    assert.doesNotMatch(terminalDockSrc, /accessibilityLabel="聚焦副分屏窗格"/);

    // 13. TerminalPane.tsx: A-, A+, send to chat, focus input, copy tail sync
    assert.match(terminalPaneSrc, /accessibilityLabel=\{buildAccessibleName\("A-",/);
    assert.match(terminalPaneSrc, /accessibilityLabel=\{buildAccessibleName\("A\+",/);
    assert.doesNotMatch(terminalPaneSrc, /accessibilityLabel="缩小终端字号"/);
    assert.doesNotMatch(terminalPaneSrc, /accessibilityLabel="放大终端字号"/);
    assert.match(terminalPaneSrc, /accessibilityLabel=\{ARIA_LABELS\.terminalSendToChat\}/);
    assert.match(terminalPaneSrc, /accessibilityLabel=\{ARIA_LABELS\.terminalTapToType\}/);
    assert.match(terminalPaneSrc, /accessibilityLabel=\{copiedTail\(\) \? "已复制" : ARIA_LABELS\.terminalCopyTail\}/);

    // 14. PendingBoardDialog.tsx: 全部忽略 and 全部标为已读
    assert.match(pendingBoardSrc, /accessibilityLabel=\{buildAccessibleName\("全部忽略",/);
    assert.match(pendingBoardSrc, /accessibilityLabel=\{buildAccessibleName\("全部标为已读",/);
    assert.doesNotMatch(pendingBoardSrc, /accessibilityLabel="忽略全部可清除的异常通知"/);
    assert.doesNotMatch(pendingBoardSrc, /accessibilityLabel="将全部待查看事项标记为已读"/);

    // 15. QuickOpenDialog.tsx: @ 引用
    assert.match(quickOpenSrc, /accessibilityLabel=\{buildAccessibleName\("@ 引用", `在输入框引用 \$\{relPath\(\)\}`\)\}/);
    assert.doesNotMatch(quickOpenSrc, /accessibilityLabel=\{`在输入框引用 \$\{relPath\(\)\}`\}/);
  });
});
