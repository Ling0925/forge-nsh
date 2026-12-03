import { randomUUID } from "node:crypto";
import { chmod, unlink } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";

/**
 * Local Unix Domain Socket (0600) for Herdr-style Agent-to-Agent orchestration.
 * Line-delimited JSON RPC:
 *   req -> {"id":"1","method":"panes.spawn","params":{...}}\n
 *   res -> {"id":"1","ok":true,"result":{...}}\n
 */
export function createControlSocket({ runDir, ptyManager, fleetStore, herdrBridge, gitService, log }) {
  const socketPath = join(runDir, "control.sock");
  let server;

  async function waitForPane({ paneId, states = ["done", "blocked"], timeoutMs = 120000 }) {
    const wanted = new Set(Array.isArray(states) && states.length ? states : ["done", "blocked"]);
    const deadline = Date.now() + Math.max(500, Math.min(600000, Number(timeoutMs) || 120000));

    while (Date.now() < deadline) {
      const current = ptyManager.listPanes().find((p) => p.id === paneId);
      if (!current) {
        return { pane: null, matched: true, reason: "removed" };
      }
      if (current.exited || wanted.has(current.state)) {
        return {
          pane: current,
          matched: true,
          tail: ptyManager.readTail(paneId, 60) ?? "",
        };
      }
      await new Promise((done) => setTimeout(done, 250));
    }
    const current = ptyManager.listPanes().find((p) => p.id === paneId) ?? null;
    return {
      pane: current,
      matched: false,
      timedOut: true,
      tail: current ? (ptyManager.readTail(paneId, 60) ?? "") : "",
    };
  }

  async function dispatch(method, params = {}) {
    switch (method) {
      case "ping":
        return { ok: true, pid: process.pid, timestamp: new Date().toISOString() };
      case "panes.list":
        return { panes: ptyManager.listPanes() };
      case "panes.presets":
        return { presets: ptyManager.getPresets() };
      case "panes.spawn": {
        const threadId = params.threadId || `pty-${randomUUID().slice(0, 8)}`;
        const pane = await ptyManager.spawnPane({ ...params, threadId });
        if (!params.threadId && fleetStore) {
          await fleetStore.upsertThread(threadId, {
            engine: "pty",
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
        return await waitForPane(params);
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
    await unlink(socketPath).catch(() => {});
    server = createServer((conn) => {
      let buf = "";
      conn.on("data", (chunk) => {
        buf += chunk.toString("utf8");
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          void (async () => {
            let req;
            try {
              req = JSON.parse(line);
            } catch {
              conn.write(`${JSON.stringify({ id: null, ok: false, error: "Invalid JSON" })}\n`);
              return;
            }
            const id = req?.id ?? null;
            try {
              const result = await dispatch(req.method, req.params ?? {});
              if (!conn.destroyed) {
                conn.write(`${JSON.stringify({ id, ok: true, result })}\n`);
              }
            } catch (error) {
              if (!conn.destroyed) {
                conn.write(`${JSON.stringify({
                  id,
                  ok: false,
                  error: error instanceof Error ? error.message : String(error),
                })}\n`);
              }
            }
          })();
        }
      });
    });

    await new Promise((done, reject) => {
      server.once("error", reject);
      server.listen(socketPath, () => {
        server.off("error", reject);
        done();
      });
    });
    await chmod(socketPath, 0o600);
    log?.(`Control socket ready: ${socketPath}`);
  }

  async function close() {
    if (server) {
      await new Promise((done) => server.close(() => done()));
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
