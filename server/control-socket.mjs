import { randomUUID } from "node:crypto";
import { chmod, mkdir, unlink } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";

const MAX_REQUEST_BYTES = 1024 * 1024;

export function paneWaitTimeoutMs(value) {
  return Math.max(500, Math.min(600000, Number(value) || 120000));
}

/**
 * Local Unix Domain Socket (0600) for Herdr-style Agent-to-Agent orchestration.
 * Line-delimited JSON RPC:
 *   req -> {"id":"1","method":"panes.spawn","params":{...}}\n
 *   res -> {"id":"1","ok":true,"result":{...}}\n
 */
export function createControlSocket({ runDir, ptyManager, fleetStore, herdrBridge, gitService, log }) {
  const socketPath = join(runDir, "control.sock");
  let server;
  const connections = new Set();

  function waitForPane({ paneId, states = ["done", "blocked"], timeoutMs }, signal) {
    const wanted = new Set(Array.isArray(states) && states.length ? states : ["done", "blocked"]);
    const resultFor = (pane) => {
      if (!pane) return { pane: null, matched: true, reason: "removed" };
      if (pane.exited || wanted.has(pane.state)) {
        return { pane, matched: true, tail: ptyManager.readTail(paneId, 60) ?? "" };
      }
    };
    const immediate = resultFor(ptyManager.getPane(paneId));
    if (immediate || signal.aborted) return immediate;

    return new Promise((resolve) => {
      const finish = (result) => {
        clearTimeout(timer);
        unsubscribe();
        signal.removeEventListener("abort", cancel);
        resolve(result);
      };
      const cancel = () => finish(undefined);
      const unsubscribe = ptyManager.subscribePane(paneId, (pane) => {
        const result = resultFor(pane);
        if (result) finish(result);
      });
      const timer = setTimeout(() => {
        const pane = ptyManager.getPane(paneId) ?? null;
        finish({ pane, matched: false, timedOut: true, tail: pane ? ptyManager.readTail(paneId, 60) ?? "" : "" });
      }, paneWaitTimeoutMs(timeoutMs));
      signal.addEventListener("abort", cancel, { once: true });
    });
  }

  async function dispatch(method, params, signal) {
    switch (method) {
      case "ping":
        return { ok: true, pid: process.pid, timestamp: new Date().toISOString() };
      case "panes.list":
        return { panes: ptyManager.listPanes() };
      case "panes.presets":
        return { presets: ptyManager.getPresets() };
      case "panes.spawn": {
        const existingThreadId = typeof params.threadId === "string" ? params.threadId.trim() : "";
        const threadId = existingThreadId || `pty:${randomUUID().slice(0, 8)}`;
        const pane = await ptyManager.spawnPane({ ...params, threadId });
        if (!existingThreadId && fleetStore) {
          await fleetStore.upsertThread(threadId, {
            kind: "pty",
            preset: pane.preset || params.preset || "shell",
            isolation: "shared",
            workspace: pane.cwd || params.cwd || "",
            title: pane.title || params.title || pane.preset || "Terminal",
            createdAt: pane.createdAt || new Date().toISOString(),
          });
        }
        return { pane, threadId };
      }
      case "panes.send": {
        const ok = ptyManager.writeInput(params.paneId, params.data);
        if (!ok) throw new Error(`Pane not active: ${params.paneId}`);
        return { ok: true };
      }
      case "panes.read": {
        const text = ptyManager.readTail(params.paneId, params.lines ?? 80);
        if (text === undefined) throw new Error(`Pane not found: ${params.paneId}`);
        return { text };
      }
      case "panes.settle": {
        const pane = ptyManager.settlePane(params.paneId);
        if (!pane) throw new Error(`Pane not found: ${params.paneId}`);
        return { pane };
      }
      case "panes.wait":
        return await waitForPane(params, signal);
      case "panes.restart": {
        const pane = await ptyManager.restartPane(params.paneId);
        if (!pane) throw new Error(`Pane not found: ${params.paneId}`);
        return { pane };
      }
      case "panes.kill":
        return { ok: ptyManager.killPane(params.paneId) };
      case "git.status":
        if (!gitService) throw new Error("Git service unavailable");
        return await gitService.status(params.path);
      case "threads.list":
        return { threads: fleetStore.getAll() };
      case "herdr.status":
        return await herdrBridge.status();
      case "herdr.list":
        return await herdrBridge.listTerminals();
      case "herdr.machines":
        return await herdrBridge.listMachines();
      case "herdr.run":
        return await herdrBridge.runTerminal(params);
      default:
        throw new Error(`Unknown control method: ${method}`);
    }
  }

  async function start() {
    await mkdir(runDir, { recursive: true, mode: 0o700 });
    if (process.platform !== "win32") await chmod(runDir, 0o700);
    await unlink(socketPath).catch(() => {});
    server = createServer((conn) => {
      const controller = new AbortController();
      connections.add(conn);
      conn.on("error", () => {});
      conn.once("close", () => {
        connections.delete(conn);
        controller.abort();
      });

      let parts = [];
      let size = 0;
      const reply = (msg) => {
        if (!conn.destroyed) conn.write(`${JSON.stringify(msg)}\n`);
      };
      conn.on("data", (chunk) => {
        for (let offset = 0; offset < chunk.length;) {
          const end = chunk.indexOf(0x0a, offset);
          const part = chunk.subarray(offset, end < 0 ? chunk.length : end);
          size += part.length;
          if (size > MAX_REQUEST_BYTES) {
            conn.destroy();
            return;
          }
          parts.push(part);
          if (end < 0) return;
          offset = end + 1;
          const line = Buffer.concat(parts, size).toString("utf8");
          parts = [];
          size = 0;
          if (!line.trim()) continue;
          void (async () => {
            let req;
            try {
              req = JSON.parse(line);
            } catch {
              reply({ id: null, ok: false, error: "Invalid JSON" });
              return;
            }
            const id = req?.id ?? null;
            try {
              const result = await dispatch(req?.method, req?.params ?? {}, controller.signal);
              reply({ id, ok: true, result });
            } catch (error) {
              reply({ id, ok: false, error: error instanceof Error ? error.message : String(error) });
            }
          })();
        }
      });
    });

    await new Promise((done, reject) => {
      server.once("error", reject);
      const previousUmask = process.platform !== "win32" ? process.umask(0o177) : undefined;
      try {
        server.listen(socketPath, () => {
          server.off("error", reject);
          done();
        });
      } finally {
        if (previousUmask !== undefined) process.umask(previousUmask);
      }
    });
    if (process.platform !== "win32") await chmod(socketPath, 0o600);
    log?.(`Control socket ready: ${socketPath}`);
  }

  async function close() {
    if (server) {
      await new Promise((done) => {
        server.close(done);
        for (const conn of connections) conn.destroy();
      });
      server = undefined;
    }
    await unlink(socketPath).catch(() => {});
  }

  return {
    socketPath,
    start,
    close,
  };
}
