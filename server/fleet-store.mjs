import { realpathSync } from "node:fs";
import { mkdir, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";

function isAbsoluteDirectoryPath(path) {
  return typeof path === "string" && isAbsolute(path) && !path.includes("\0");
}

export function isInside(child, parent) {
  return child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
}

export function createAllowedRoots({ runDir, launchWorkspace, fleetStore }) {
  const workspace = realpathSync(launchWorkspace);
  const fixedRoots = [workspace, ...(runDir ? [join(runDir, "worktrees"), join(runDir, "scratch")] : [])];
  return () => {
    const legacy = Object.values(fleetStore?.getAll?.() ?? {}).flatMap((meta) =>
      [meta?.workspace, meta?.repoRoot, meta?.worktreePath]);
    // Do not re-resolve saved roots: replacing a registered directory with a symlink must not grant access elsewhere.
    return [...new Set([
      ...fixedRoots,
      ...(fleetStore?.getAllowedWorkspaces?.() ?? []),
      ...legacy.filter(isAbsoluteDirectoryPath).map((path) => resolve(path)),
    ])];
  };
}

/**
 * Durable control-plane metadata for Forge NSH threads:
 * tracks worktree/scratch isolation, base revisions, and checkout locks.
 */
export function createFleetStore(runDir) {
  const filePath = join(runDir, "fleet-meta.json");
  let state = {
    version: 1,
    threads: {},
    allowedWorkspaces: [],
  };
  let writeChain = Promise.resolve();

  async function load() {
    try {
      const raw = await readFile(filePath, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && parsed.threads && typeof parsed.threads === "object") {
        state = {
          version: 1,
          threads: parsed.threads,
          allowedWorkspaces: Array.isArray(parsed.allowedWorkspaces)
            ? [...new Set(parsed.allowedWorkspaces.filter(isAbsoluteDirectoryPath).map((path) => resolve(path)))]
            : [],
        };
      }
    } catch {
      // Fresh state file on first boot.
    }
  }

  async function persist(snapshot) {
    await mkdir(dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp`;
    await writeFile(tmp, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
    await rename(tmp, filePath);
  }

  function enqueueWrite(task) {
    const work = writeChain.then(task);
    writeChain = work.catch(() => {});
    return work;
  }

  function save() {
    // Thread metadata retains its existing best-effort persistence.
    return enqueueWrite(() => persist(state)).catch(() => {});
  }

  async function addAllowedWorkspace(dir) {
    if (!isAbsoluteDirectoryPath(dir)) throw new Error("Expected an absolute workspace directory path");
    const path = await realpath(dir);
    if (!(await stat(path)).isDirectory()) throw new Error("Expected a workspace directory");
    return enqueueWrite(async () => {
      if (state.allowedWorkspaces.includes(path)) return path;
      const allowedWorkspaces = [...state.allowedWorkspaces, path];
      await persist({ ...state, allowedWorkspaces });
      state.allowedWorkspaces = allowedWorkspaces;
      return path;
    });
  }

  function getAllowedWorkspaces() {
    return [...state.allowedWorkspaces];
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
    addAllowedWorkspace,
    getAllowedWorkspaces,
    getThread,
    upsertThread,
    deleteThread,
    findRunningCheckoutLock,
  };
}
