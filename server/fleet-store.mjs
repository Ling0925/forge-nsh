import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/**
 * Durable control-plane metadata for Forge NSH threads:
 * tracks worktree/scratch isolation, base revisions, and checkout locks.
 */
export function createFleetStore(runDir) {
  const filePath = join(runDir, "fleet-meta.json");
  let state = {
    version: 1,
    threads: {},
  };
  let writeChain = Promise.resolve();

  async function load() {
    try {
      const raw = await readFile(filePath, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && parsed.threads && typeof parsed.threads === "object") {
        state = { version: 1, threads: parsed.threads };
      }
    } catch {
      // Fresh state file on first boot.
    }
  }

  function save() {
    const snapshot = `${JSON.stringify(state, null, 2)}\n`;
    writeChain = writeChain.then(async () => {
      await mkdir(dirname(filePath), { recursive: true });
      const tmp = `${filePath}.tmp`;
      await writeFile(tmp, snapshot, "utf8");
      await rename(tmp, filePath);
    }).catch(() => {
      // Best-effort persistence; never crash the gateway on transient IO errors.
    });
    return writeChain;
  }

  function getAll() {
    return { ...state.threads };
  }

  function getThread(sessionId) {
    return state.threads[sessionId];
  }

  async function upsertThread(sessionId, meta) {
    if (!sessionId || typeof sessionId !== "string") {
      throw new Error("sessionId is required");
    }
    const prev = state.threads[sessionId] ?? {};
    state.threads[sessionId] = {
      ...prev,
      ...meta,
      sessionId,
      updatedAt: new Date().toISOString(),
    };
    await save();
    return state.threads[sessionId];
  }

  async function deleteThread(sessionId) {
    if (sessionId in state.threads) {
      delete state.threads[sessionId];
      await save();
    }
    return { ok: true };
  }

  /**
   * Branch Collision Guardrail helper: finds whether any active session
   * (provided by caller from live Forge Core run state) shares the checkout path.
   */
  function findRunningCheckoutLock(checkoutPath, activeSessionIds = []) {
    const activeSet = new Set(Array.isArray(activeSessionIds) ? activeSessionIds : []);
    for (const [sessionId, meta] of Object.entries(state.threads)) {
      if (!activeSet.has(sessionId)) continue;
      const target = meta.worktreePath || meta.workspace;
      if (target && target === checkoutPath) {
        return { sessionId, meta };
      }
    }
    return undefined;
  }

  return {
    load,
    getAll,
    getThread,
    upsertThread,
    deleteThread,
    findRunningCheckoutLock,
  };
}
