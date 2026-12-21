import { randomBytes } from "node:crypto";
import { realpathSync } from "node:fs";
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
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
  let cachedVersion;
  let cachedRoots;

  const compute = () => {
    const legacy = Object.values(fleetStore?.getAll?.() ?? {}).flatMap((meta) =>
      [meta?.workspace, meta?.repoRoot, meta?.worktreePath]);
    // Do not re-resolve saved roots: replacing a registered directory with a symlink must not grant access elsewhere.
    return Object.freeze([...new Set([
      ...fixedRoots,
      ...(fleetStore?.getAllowedWorkspaces?.() ?? []),
      ...legacy.filter(isAbsoluteDirectoryPath).map((path) => resolve(path)),
    ])]);
  };

  return () => {
    if (typeof fleetStore?.getRootsVersion !== "function") {
      return compute();
    }
    const version = fleetStore.getRootsVersion();
    if (cachedRoots !== undefined && cachedVersion === version) {
      return cachedRoots;
    }
    cachedRoots = compute();
    cachedVersion = version;
    return cachedRoots;
  };
}

/**
 * Durable control-plane metadata for Forge NSH threads:
 * tracks worktree/scratch isolation, base revisions, and checkout locks.
 */
export function createFleetStore(runDir, { onChange } = {}) {
  const filePath = join(runDir, "fleet-meta.json");
  let state = {
    version: 1,
    threads: {},
    settled: {},
    snoozed: {},
    allowedWorkspaces: [],
  };
  let writeChain = Promise.resolve();
  let rootsVersion = 0;

  const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  const isStamp = (value) => typeof value === "string";
  const isDeadline = (value) => typeof value === "number" && Number.isFinite(value);
  const loadMap = (value, valid) => isRecord(value)
    ? Object.fromEntries(Object.entries(value).filter(([, entry]) => valid(entry)))
    : {};

  async function load() {
    try {
      const raw = await readFile(filePath, "utf8");
      const parsed = JSON.parse(raw);
      if (isRecord(parsed) && isRecord(parsed.threads)) {
        state = {
          version: 1,
          threads: parsed.threads,
          settled: loadMap(parsed.settled, isStamp),
          snoozed: loadMap(parsed.snoozed, isDeadline),
          allowedWorkspaces: Array.isArray(parsed.allowedWorkspaces)
            ? [...new Set(parsed.allowedWorkspaces.filter(isAbsoluteDirectoryPath).map((path) => resolve(path)))]
            : [],
        };
        rootsVersion += 1;
      }
    } catch {
      // Fresh state file on first boot.
    }
  }

  async function persist(snapshot) {
    await mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${randomBytes(4).toString("hex")}.tmp`;
    await writeFile(tmp, `${JSON.stringify(snapshot, null, 2)}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
    try {
      await rename(tmp, filePath);
    } finally {
      await rm(tmp, { force: true }).catch(() => {});
    }
  }

  function enqueueWrite(task) {
    const work = writeChain.then(task);
    writeChain = work.catch(() => {});
    return work;
  }

  function getSyncState() {
    return {
      settled: { ...state.settled },
      snoozed: { ...state.snoozed },
      allowedWorkspaces: [...state.allowedWorkspaces],
    };
  }

  function getState() {
    return { threads: getAll(), ...getSyncState() };
  }

  function notifyState() {
    onChange?.({ type: "fleet_state_updated", ...getSyncState() });
  }

  async function patchState({ settled = {}, snoozed = {}, removeSettled = [], removeSnoozed = [] } = {}) {
    for (const [name, value, valid] of [["settled", settled, isStamp], ["snoozed", snoozed, isDeadline]]) {
      if (!isRecord(value) || !Object.values(value).every(valid)) {
        throw new Error(`Invalid ${name} map`);
      }
    }
    for (const [name, value] of [["removeSettled", removeSettled], ["removeSnoozed", removeSnoozed]]) {
      if (!Array.isArray(value) || !value.every(isStamp)) {
        throw new Error(`Invalid ${name} list`);
      }
    }
    return enqueueWrite(async () => {
      const nextSettled = { ...state.settled, ...settled };
      const nextSnoozed = { ...state.snoozed, ...snoozed };
      for (const id of removeSettled) delete nextSettled[id];
      for (const id of removeSnoozed) delete nextSnoozed[id];
      const equal = (a, b) => Object.keys(a).length === Object.keys(b).length &&
        Object.entries(a).every(([key, value]) => Object.hasOwn(b, key) && b[key] === value);
      if (!equal(state.settled, nextSettled) || !equal(state.snoozed, nextSnoozed)) {
        const next = { ...state, settled: nextSettled, snoozed: nextSnoozed };
        await persist(next);
        state = next;
        notifyState();
      }
      return getSyncState();
    });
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
      rootsVersion += 1;
      notifyState();
      return path;
    });
  }

  function getAllowedWorkspaces() {
    return [...state.allowedWorkspaces];
  }

  function getRootsVersion() {
    return rootsVersion;
  }

  function getAll() {
    return { ...state.threads };
  }

  function getThread(sessionId) {
    return Object.hasOwn(state.threads, sessionId) ? state.threads[sessionId] : undefined;
  }

  async function upsertThread(sessionId, meta) {
    if (!sessionId || typeof sessionId !== "string") {
      throw new Error("sessionId is required");
    }
    return enqueueWrite(async () => {
      const prev = getThread(sessionId);
      const thread = { ...prev, ...meta, sessionId, updatedAt: new Date().toISOString() };
      const next = { ...state, threads: { ...state.threads, [sessionId]: thread } };
      // Preserve best-effort persistence for existing thread metadata callers.
      await persist(next).catch(() => {});
      state = next;
      if (
        prev?.workspace !== thread.workspace ||
        prev?.repoRoot !== thread.repoRoot ||
        prev?.worktreePath !== thread.worktreePath
      ) {
        rootsVersion += 1;
      }
      onChange?.({ type: "thread_updated", thread });
      return thread;
    });
  }

  async function deleteThread(sessionId) {
    return enqueueWrite(async () => {
      if (typeof sessionId === "string" && Object.hasOwn(state.threads, sessionId)) {
        const prev = state.threads[sessionId];
        const next = { ...state, threads: { ...state.threads } };
        delete next.threads[sessionId];
        await persist(next).catch(() => {});
        state = next;
        if (
          isAbsoluteDirectoryPath(prev?.workspace) ||
          isAbsoluteDirectoryPath(prev?.repoRoot) ||
          isAbsoluteDirectoryPath(prev?.worktreePath)
        ) {
          rootsVersion += 1;
        }
        onChange?.({ type: "thread_deleted", sessionId });
      }
      return { ok: true };
    });
  }

  /**
   * Branch Collision Guardrail helper: finds whether any active session
   * (provided by caller from live Forge Core run state) shares the checkout path.
   */
  function findRunningCheckoutLock(checkoutPath, activeSessionIds = []) {
    if (!Array.isArray(activeSessionIds) || activeSessionIds.length === 0) return undefined;
    let checkoutRoot;
    try { checkoutRoot = realpathSync(checkoutPath); } catch { return undefined; }
    for (const sessionId of activeSessionIds) {
      const meta = getThread(sessionId);
      const target = meta?.worktreePath || meta?.workspace;
      if (!isAbsoluteDirectoryPath(target)) continue;
      let real;
      try { real = realpathSync(target); } catch { continue; }
      if (real === checkoutRoot) return { sessionId, meta };
    }
    return undefined;
  }

  return {
    load,
    getAll,
    getState,
    patchState,
    addAllowedWorkspace,
    getAllowedWorkspaces,
    getRootsVersion,
    getThread,
    upsertThread,
    deleteThread,
    findRunningCheckoutLock,
  };
}
