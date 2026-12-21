import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { realpathSync } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, realpath, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { StringDecoder } from "node:string_decoder";
import { createAllowedRoots, isInside } from "../fleet-store.mjs";

const execFileAsync = promisify(execFile);

const MAX_DIFF_BYTES = 1024 * 1024 * 2;
const MAX_UNTRACKED_FILE_BYTES = 64 * 1024;
const MAX_UNTRACKED_FILES = 30;
const UNTRACKED_PATCH_CONCURRENCY = 6;
const DEFAULT_GIT_CACHE_TTL_MS = 1500;
const DEFAULT_PR_STATUS_TTL_MS = 15_000;
const MAX_GIT_CACHE_ENTRIES = 96;
const DEFAULT_COMMIT_DIFF_MAX_ENTRIES = 64;
const DEFAULT_COMMIT_DIFF_MAX_BYTES = 16 * 1024 * 1024;
const DEFAULT_FILE_SEARCH_TTL_MS = 30_000;
const MAX_FILE_SEARCH_ROOTS = 32;
const MAX_FILE_SEARCH_LIMIT = 2500;
const MAX_FILE_SEARCH_STDOUT_BYTES = 1024 * 1024 * 32;

export function toSearchEntry(file) {
  const lower = file.toLowerCase();
  const slash = lower.lastIndexOf("/");
  const base = slash === -1 ? lower : lower.slice(slash + 1);
  return { file, lower, base };
}

export function createNulPathDecoder(onPath) {
  let pendingChunks = [];
  return {
    push(chunk) {
      if (!chunk || chunk.length === 0) return;
      let start = 0;
      while (start < chunk.length) {
        const nulIdx = chunk.indexOf(0, start);
        if (nulIdx === -1) {
          pendingChunks.push(start === 0 ? chunk : chunk.subarray(start));
          break;
        }
        let file;
        if (pendingChunks.length === 0) {
          if (nulIdx > start) {
            file = chunk.toString("utf8", start, nulIdx);
          }
        } else {
          if (nulIdx > start) {
            pendingChunks.push(chunk.subarray(start, nulIdx));
          }
          file = Buffer.concat(pendingChunks).toString("utf8");
          pendingChunks = [];
        }
        if (file) onPath(file);
        start = nulIdx + 1;
      }
    },
    flush() {
      if (pendingChunks.length === 0) return;
      const file = Buffer.concat(pendingChunks).toString("utf8");
      pendingChunks = [];
      if (file) onPath(file);
    },
  };
}

function isWorseRankedMatch(a, b) {
  return a.score < b.score || (a.score === b.score && a.file.localeCompare(b.file) > 0);
}

export function selectTopSearchMatches(entries, q, maxItems) {
  const heap = [];
  const qLen = q.length;
  const qChars = new Array(qLen);
  for (let i = 0; i < qLen; i += 1) {
    qChars[i] = q[i];
  }
  let total = 0;

  const siftUp = (idx) => {
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (!isWorseRankedMatch(heap[idx], heap[parent])) break;
      const tmp = heap[parent];
      heap[parent] = heap[idx];
      heap[idx] = tmp;
      idx = parent;
    }
  };

  const siftDown = (idx) => {
    const len = heap.length;
    while (true) {
      const left = (idx << 1) + 1;
      const right = left + 1;
      let worst = idx;
      if (left < len && isWorseRankedMatch(heap[left], heap[worst])) worst = left;
      if (right < len && isWorseRankedMatch(heap[right], heap[worst])) worst = right;
      if (worst === idx) break;
      const tmp = heap[idx];
      heap[idx] = heap[worst];
      heap[worst] = tmp;
      idx = worst;
    }
  };

  for (let idx = 0; idx < entries.length; idx += 1) {
    const { file, lower, base } = entries[idx];
    let score = -1;
    if (base === q) score = 1000;
    else if (base.startsWith(q)) score = 700 - base.length;
    else if (base.includes(q)) score = 500 - base.length;
    else if (lower.includes(q)) score = 300 - lower.length;
    else if (lower.length <= 100 && lower.length >= qLen) {
      // Subsequence fuzzy match (only lengths <= 100 can yield score >= 0)
      let pos = 0;
      let qi = 0;
      for (; qi < qLen; qi += 1) {
        pos = lower.indexOf(qChars[qi], pos);
        if (pos === -1) break;
        pos += 1;
      }
      if (qi === qLen) score = 100 - lower.length;
    }

    if (score < 0) continue;
    total += 1;

    if (heap.length < maxItems) {
      heap.push({ file, score });
      siftUp(heap.length - 1);
    } else {
      const worst = heap[0];
      if (score < worst.score) continue;
      if (score === worst.score && file.localeCompare(worst.file) >= 0) continue;
      worst.file = file;
      worst.score = score;
      siftDown(0);
    }
  }

  heap.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file));
  const files = new Array(heap.length);
  for (let i = 0; i < heap.length; i += 1) {
    files[i] = heap[i].file;
  }
  return {
    files,
    total,
    truncated: total > maxItems,
  };
}

function streamGitLsFiles(cwd, { timeoutMs = 10000, maxBytes = MAX_FILE_SEARCH_STDOUT_BYTES } = {}) {
  return new Promise((resolveResult) => {
    const entries = [];
    const decoder = createNulPathDecoder((file) => {
      entries.push(toSearchEntry(file));
    });
    let settled = false;
    let aborted = false;
    let killed = false;
    let totalBytes = 0;
    let killEscalationTimer = null;

    const child = spawn(
      "git",
      ["-c", "core.quotepath=false", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      {
        cwd,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
        stdio: ["ignore", "pipe", "ignore"],
      },
    );

    const killChild = () => {
      if (killed) return;
      killed = true;
      try {
        child.kill("SIGTERM");
      } catch {
        // Ignore if process already exited.
      }
      killEscalationTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // Ignore if process already exited.
        }
      }, 1000);
      killEscalationTimer.unref?.();
    };

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveResult(result);
    };

    const timer = setTimeout(() => {
      aborted = true;
      child.stdout.destroy();
      killChild();
      finish({ ok: false, entries: [], timedOut: true });
    }, timeoutMs);
    timer.unref?.();

    child.stdout.on("error", () => {});
    child.stdout.on("data", (chunk) => {
      if (aborted) return;
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        aborted = true;
        child.stdout.destroy();
        killChild();
        finish({ ok: false, entries: [], outputLimit: true });
        return;
      }
      decoder.push(chunk);
    });

    child.on("error", () => {
      if (killEscalationTimer) clearTimeout(killEscalationTimer);
      finish({ ok: false, entries: [] });
    });

    child.on("close", (code, signal) => {
      if (killEscalationTimer) clearTimeout(killEscalationTimer);
      if (aborted || code !== 0 || signal) {
        finish({ ok: false, entries: [] });
        return;
      }
      decoder.flush();
      finish({ ok: true, entries });
    });
  });
}

function slugify(value) {
  const cleaned = String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return cleaned || "thread";
}

function shortHash(value) {
  return createHash("sha256").update(value).digest("hex").slice(0, 10);
}

function shortToken() {
  return randomBytes(3).toString("hex");
}

async function runExec(binary, args, cwd, timeoutMs = 30000) {
  try {
    const result = await execFileAsync(binary, args, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: MAX_DIFF_BYTES,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    return {
      ok: true,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
      exitCode: 0,
    };
  } catch (error) {
    const err = error ?? {};
    return {
      ok: false,
      stdout: typeof err.stdout === "string" ? err.stdout : "",
      stderr: typeof err.stderr === "string" ? err.stderr : (err.message ?? String(error)),
      exitCode: typeof err.code === "number" ? err.code : 1,
      outputLimit: err.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
    };
  }
}

async function runGit(args, cwd, timeoutMs = 20000) {
  return runExec("git", ["-c", "core.quotepath=false", ...args], cwd, timeoutMs);
}

function forbidden(message) {
  return Object.assign(new Error(message), { statusCode: 403 });
}

function assertSafeGitRef(value, label) {
  if (typeof value !== "string" || !value || Buffer.byteLength(value) > 255 ||
      value.startsWith("-") || value === "@" || value.includes("..") || value.includes("@{") ||
      /[\s\p{Cc}\\~^:?*\[]/u.test(value) || value.endsWith(".") ||
      value.split("/").some((part) => !part || part.startsWith(".") || part.endsWith(".lock"))) {
    throw new Error(`Invalid ${label}`);
  }
  return value;
}

function assertSafeRemote(value) {
  assertSafeGitRef(value, "Git remote");
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(value)) throw new Error("Invalid Git remote");
  return value;
}

export function parseSafeHttpUrl(rawUrl) {
  if (typeof rawUrl !== "string") return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return undefined;
    }
    return parsed.href;
  } catch {
    return undefined;
  }
}

async function requireConfiguredRemote(remote, repoRoot) {
  const remotes = await runGit(["remote"], repoRoot);
  if (!remotes.ok || !remotes.stdout.split(/\r?\n/).includes(remote)) {
    throw new Error("Git remote is not configured");
  }
}

function resolveFileCandidate(rootDir, inputPath) {
  const raw = typeof inputPath === "string" ? inputPath : "";
  if (!raw || raw.includes("\0")) throw new Error("File path is required");
  const candidate = resolve(rootDir, raw);
  if (candidate === rootDir || !isInside(candidate, rootDir)) {
    throw forbidden("File outside workspace");
  }
  return candidate;
}

async function resolveFileParent(candidate, rootDir) {
  const parentReal = await realpath(dirname(candidate));
  if (!isInside(parentReal, rootDir)) throw forbidden("Target parent escapes workspace");
  return join(parentReal, basename(candidate));
}

export function hasGitMetadataSegment(targetPath) {
  if (typeof targetPath !== "string" || !targetPath) return false;
  return resolve(targetPath).split(sep).includes(".git");
}

export function assertOutsideGitMetadata(file, root) {
  const inRelative = typeof root === "string" && root
    ? relative(root, file).split(sep).includes(".git")
    : false;
  if (inRelative || hasGitMetadataSegment(file) || hasGitMetadataSegment(root)) {
    throw forbidden("Accessing .git is forbidden");
  }
}

function sliceAfterSpaces(str, spaceCount) {
  let idx = -1;
  for (let n = 0; n < spaceCount; n += 1) {
    idx = str.indexOf(" ", idx + 1);
    if (idx === -1) return "";
  }
  return str.slice(idx + 1);
}

function parsePorcelainV2Status(stdout) {
  const entries = stdout.split("\0");
  let head;
  let branch = "HEAD";
  let upstream;
  let ahead = 0;
  let behind = 0;
  const staged = [];
  const unstaged = [];
  const untracked = [];

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (!entry) continue;
    if (entry.startsWith("# ")) {
      if (entry.startsWith("# branch.oid ")) {
        const oid = entry.slice("# branch.oid ".length).trim();
        head = oid && oid !== "(initial)" ? oid : undefined;
      } else if (entry.startsWith("# branch.head ")) {
        const name = entry.slice("# branch.head ".length).trim();
        branch = !name || name === "(detached)" ? "HEAD" : name;
      } else if (entry.startsWith("# branch.upstream ")) {
        const up = entry.slice("# branch.upstream ".length).trim();
        upstream = up || undefined;
      } else if (entry.startsWith("# branch.ab ")) {
        const match = entry.slice("# branch.ab ".length).trim().match(/^\+(\d+)\s+-(\d+)$/);
        if (match) {
          ahead = Number(match[1]);
          behind = Number(match[2]);
        }
      }
      continue;
    }

    const tag = entry[0];
    if (tag === "?") {
      const filePath = entry.slice(2);
      if (filePath) untracked.push(filePath);
      continue;
    }
    if (tag === "1" || tag === "2" || tag === "u") {
      const x = entry[2] ?? ".";
      const y = entry[3] ?? ".";
      const filePath = sliceAfterSpaces(entry, tag === "1" ? 8 : tag === "2" ? 9 : 10);
      if (tag === "2") i += 1; // Skip the NUL-terminated source path.
      if (!filePath) continue;
      if (x !== ".") staged.push({ path: filePath, status: x });
      if (y !== ".") unstaged.push({ path: filePath, status: y });
    }
  }

  return { head, branch, upstream, ahead, behind, staged, unstaged, untracked };
}

function unquoteGitPath(path) {
  if (!path.startsWith('"') || !path.endsWith('"')) return path;
  const escaped = { a: "\x07", b: "\b", t: "\t", n: "\n", v: "\v", f: "\f", r: "\r", '"': '"', "\\": "\\" };
  const parts = path.slice(1, -1).match(/\\(?:[0-7]{3}|.)|[^\\]+/g) ?? [];
  return Buffer.concat(parts.map((part) => {
    if (part[0] !== "\\") return Buffer.from(part);
    return part.length === 4 ? Buffer.from([parseInt(part.slice(1), 8)]) : Buffer.from(escaped[part[1]] ?? part[1]);
  })).toString("utf8");
}

function splitPatchByFile(combinedPatch) {
  const byPath = new Map();
  const sections = combinedPatch.split(/(?=^diff --git )/m).filter((part) => part.trim().length > 0);
  for (const section of sections) {
    const lines = section.split("\n");
    let oldPath;
    let newPath;
    let added = 0;
    let removed = 0;
    let inHunk = false;
    let kind = "modified";
    for (const line of lines.slice(1)) {
      if (line.startsWith("@@")) inHunk = true;
      if (inHunk) {
        if (line.startsWith("+")) added += 1;
        else if (line.startsWith("-")) removed += 1;
      } else if (line.startsWith("+++ b/") || line.startsWith('+++ "b/')) {
        newPath = unquoteGitPath(line.slice(4).replace(/\t$/, "")).slice(2);
      } else if (line.startsWith("--- a/") || line.startsWith('--- "a/')) {
        oldPath = unquoteGitPath(line.slice(4).replace(/\t$/, "")).slice(2);
      } else if (line.startsWith("rename to ") || line.startsWith("copy to ")) {
        newPath = unquoteGitPath(line.slice(line.indexOf(" to ") + 4));
      } else if (line.startsWith("new file mode ")) {
        kind = "created";
      } else if (line.startsWith("deleted file mode ")) {
        kind = "deleted";
      }
    }

    // Binary or mode-only changes may have no +++/--- lines. A rename has its
    // own path metadata; otherwise find the header split with identical paths.
    let filePath = newPath ?? oldPath;
    if (!filePath) {
      const header = lines[0].slice("diff --git ".length);
      for (const candidate of header.matchAll(/ (?="?b\/)/g)) {
        const from = unquoteGitPath(header.slice(0, candidate.index));
        const to = unquoteGitPath(header.slice(candidate.index + 1));
        if (from.slice(2) === to.slice(2)) {
          filePath = to.slice(2);
          break;
        }
      }
    }
    if (filePath) byPath.set(filePath, { patch: section, added, removed, kind });
  }
  return byPath;
}

function parseNumstat(output) {
  const entries = output.split("\0");
  const files = [];
  for (let i = 0; i < entries.length; i += 1) {
    const match = entries[i].match(/^(\d+|-)\t(\d+|-)\t([\s\S]*)$/);
    if (!match) continue;
    // With -z, rename/copy writes: counts TAB NUL oldPath NUL newPath NUL.
    const path = match[3] || entries[i += 2];
    if (path) files.push({ path, added: Number(match[1]) || 0, removed: Number(match[2]) || 0 });
  }
  return files;
}

function parseNameStatus(output) {
  const entries = output.split("\0");
  const byPath = new Map();
  for (let i = 0; i + 1 < entries.length; i += 1) {
    const code = entries[i][0];
    const path = entries[i += code === "R" || code === "C" ? 2 : 1];
    if (path) byPath.set(path, code);
  }
  return byPath;
}

function countBufferLines(buf) {
  if (buf.length === 0) return 0;
  let newlines = 0;
  let idx = -1;
  while ((idx = buf.indexOf(0x0a, idx + 1)) !== -1) {
    newlines += 1;
  }
  return buf[buf.length - 1] === 0x0a ? newlines : newlines + 1;
}

async function readUntrackedBuffer(cwd, filePath, realCwd) {
  const baseReal = realCwd ?? await realpath(cwd).catch(() => cwd);
  const full = resolve(cwd, filePath);
  const realFull = await realpath(full).catch(() => undefined);
  if (!realFull || !isInside(realFull, baseReal)) return { valid: false };
  const info = await stat(realFull).catch(() => undefined);
  if (!info?.isFile() || info.size > MAX_UNTRACKED_FILE_BYTES) {
    return { valid: true, oversized: true, binary: false };
  }
  const buf = await readFile(realFull);
  if (buf.includes(0)) {
    return { valid: true, oversized: false, binary: true };
  }
  return { valid: true, oversized: false, binary: false, buf };
}

async function readUntrackedTextLines(cwd, filePath, realCwd) {
  const res = await readUntrackedBuffer(cwd, filePath, realCwd);
  if (!res.valid || res.oversized || res.binary) {
    return { valid: res.valid, oversized: Boolean(res.oversized), binary: Boolean(res.binary), lines: [] };
  }
  const text = res.buf.toString("utf8");
  const lines = text.length === 0 ? [] : text.replace(/\r\n/g, "\n").split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return { valid: true, oversized: false, binary: false, lines };
}

async function countUntrackedTextLines(cwd, filePath, realCwd) {
  const res = await readUntrackedBuffer(cwd, filePath, realCwd);
  if (!res.valid || res.oversized || res.binary) return 0;
  return countBufferLines(res.buf);
}

async function untrackedMetadata(cwd, filePath, realCwd) {
  const res = await readUntrackedBuffer(cwd, filePath, realCwd);
  if (!res.valid) return undefined;
  if (res.oversized || res.binary) return { added: 0 };
  return { added: countBufferLines(res.buf) };
}

async function syntheticPatchForUntracked(cwd, filePath) {
  const res = await readUntrackedTextLines(cwd, filePath);
  if (!res.valid) return undefined;
  if (res.oversized) {
    return {
      added: 0,
      removed: 0,
      patch: `diff --git a/${filePath} b/${filePath}\nnew file\n--- /dev/null\n+++ b/${filePath}\n`,
    };
  }
  if (res.binary) {
    return {
      added: 0,
      removed: 0,
      patch: `diff --git a/${filePath} b/${filePath}\nBinary file\n`,
    };
  }
  const body = res.lines.map((line) => `+${line}`).join("\n");
  const count = res.lines.length;
  const patch = [
    `diff --git a/${filePath} b/${filePath}`,
    "--- /dev/null",
    `+++ b/${filePath}`,
    `@@ -0,0 +1,${count} @@`,
    body,
  ].join("\n");
  return { added: count, removed: 0, patch };
}

async function mapBounded(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIndex < items.length) {
      const idx = nextIndex;
      nextIndex += 1;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return results;
}

export function createGitService({
  runDir, launchWorkspace, fleetStore, ptyManager, getActiveSessionIds,
  getAllowedRoots = createAllowedRoots({ runDir, launchWorkspace, fleetStore }),
  cacheTtlMs = DEFAULT_GIT_CACHE_TTL_MS,
  prStatusTtlMs = DEFAULT_PR_STATUS_TTL_MS,
  fileSearchTtlMs = DEFAULT_FILE_SEARCH_TTL_MS,
  commitDiffMaxEntries = DEFAULT_COMMIT_DIFF_MAX_ENTRIES,
  commitDiffMaxBytes = DEFAULT_COMMIT_DIFF_MAX_BYTES,
  runGit: gitExec = runGit,
  runExec: execCommand = runExec,
}) {
  const worktreesRoot = join(runDir, "worktrees");
  const scratchRoot = join(runDir, "scratch");
  const fileSearchCache = new Map();
  const gitReadCache = new Map();
  const commitDiffCache = new Map();
  const commitDiffInFlight = new Map();
  const maxCommitDiffEntries = Math.max(0, Math.floor(Number(commitDiffMaxEntries) || 0));
  const maxCommitDiffBytes = Math.max(0, Math.floor(Number(commitDiffMaxBytes) || 0));
  let commitDiffCacheBytes = 0;
  const summaryQueue = [];
  let summaryProcesses = 0;
  let fileSearchVersion = 0;

  async function runSummaryGit(...args) {
    if (summaryProcesses >= 4) {
      // A finishing process hands its slot directly to the oldest waiter.
      await new Promise((done) => summaryQueue.push(done));
    } else {
      summaryProcesses += 1;
    }
    try {
      return await gitExec(...args);
    } finally {
      const next = summaryQueue.shift();
      if (next) next();
      else summaryProcesses -= 1;
    }
  }

  function invalidateFileSearch(path) {
    let invalidated = false;
    for (const root of fileSearchCache.keys()) {
      if (!path || isInside(path, root) || isInside(root, path)) {
        fileSearchCache.delete(root);
        invalidated = true;
      }
    }
    if (invalidated) fileSearchVersion += 1;
  }

  function invalidateGitCache(path) {
    for (const [key, entry] of gitReadCache.entries()) {
      if (
        !path ||
        isInside(path, entry.dir) ||
        isInside(entry.dir, path) ||
        (entry.repoRoot && (isInside(path, entry.repoRoot) || isInside(entry.repoRoot, path)))
      ) {
        gitReadCache.delete(key);
      }
    }
    invalidateFileSearch(path);
  }

  function getOrComputeCached(cacheKey, dir, loader, { bypass = false, ttlMs = cacheTtlMs, repoRoot } = {}) {
    const effectiveTtlMs = Math.max(0, Number(ttlMs) || 0);
    const now = Date.now();
    if (!bypass && effectiveTtlMs > 0) {
      const existing = gitReadCache.get(cacheKey);
      if (existing && existing.expiresAt > now) {
        return existing.promise;
      }
    }
    gitReadCache.delete(cacheKey);
    if (gitReadCache.size >= MAX_GIT_CACHE_ENTRIES) {
      gitReadCache.delete(gitReadCache.keys().next().value);
    }
    const entry = { dir, repoRoot, expiresAt: Infinity, promise: undefined };
    entry.promise = Promise.resolve().then(loader).then((value) => {
      if (!entry.repoRoot && value && typeof value === "object" && typeof value.repoRoot === "string") {
        entry.repoRoot = value.repoRoot;
      }
      if (effectiveTtlMs > 0) {
        entry.expiresAt = Date.now() + effectiveTtlMs;
      } else if (gitReadCache.get(cacheKey) === entry) {
        gitReadCache.delete(cacheKey);
      }
      return value;
    }, (error) => {
      if (gitReadCache.get(cacheKey) === entry) gitReadCache.delete(cacheKey);
      throw error;
    });
    gitReadCache.set(cacheKey, entry);
    return entry.promise;
  }

  async function resolveSafeDirectory(inputPath, allowedRoots) {
    const raw = typeof inputPath === "string" && inputPath.trim() ? inputPath.trim() : launchWorkspace;
    if (!isAbsolute(raw) || raw.includes("\0")) {
      throw new Error("Expected an absolute directory path");
    }
    const real = await realpath(raw).catch(() => undefined);
    if (!real) throw new Error(`Directory not found: ${raw}`);
    assertAllowed(real, allowedRoots);
    const info = await stat(real).catch(() => undefined);
    if (!info?.isDirectory()) throw new Error(`Not a directory: ${raw}`);
    return real;
  }

  async function resolveSafeFileDirectory(inputPath, allowedRoots) {
    const rootDir = await resolveSafeDirectory(inputPath, allowedRoots);
    if (typeof inputPath === "string" && inputPath.trim()) {
      assertOutsideGitMetadata(resolve(inputPath.trim()));
    }
    assertOutsideGitMetadata(rootDir);
    return rootDir;
  }

  function assertAllowed(real, allowedRoots = getAllowedRoots()) {
    if (!allowedRoots.some((root) => isInside(real, root))) {
      throw forbidden("Directory is outside the allowed workspaces");
    }
  }

  async function detectFastRepoRoot(dirPath) {
    if (process.env.GIT_DIR || process.env.GIT_WORK_TREE) return undefined;
    const dotGit = join(dirPath, ".git");
    const info = await lstat(dotGit).catch(() => undefined);
    if (!info || info.isSymbolicLink()) return undefined;
    if (info.isDirectory()) {
      const head = await stat(join(dotGit, "HEAD")).catch(() => undefined);
      return head?.isFile() ? dirPath : undefined;
    }
    if (info.isFile()) {
      const content = await readFile(dotGit, "utf8").catch(() => "");
      return /^gitdir:\s*\S+/m.test(content) ? dirPath : undefined;
    }
    return undefined;
  }

  async function detectRepoRoot(dirPath, { fileSearch = false, git = gitExec, allowedRoots } = {}) {
    const cached = await getOrComputeCached(`repoRoot:${dirPath}`, dirPath, async () => {
      const fastRoot = await detectFastRepoRoot(dirPath);
      if (fastRoot) {
        const root = await realpath(fastRoot);
        return { repoRoot: root };
      }
      const res = await git(["rev-parse", "--show-toplevel"], dirPath);
      if (!res.ok) return { repoRoot: undefined };
      const root = await realpath(res.stdout.replace(/\r?\n$/, ""));
      return { repoRoot: root };
    });
    const root = cached.repoRoot;
    if (!root) return undefined;
    const roots = allowedRoots ?? getAllowedRoots();
    // Git can discover and operate on a parent checkout even when its cwd is allowed.
    if (fileSearch && !roots.some((allowed) => isInside(root, allowed))) return undefined;
    assertAllowed(root, roots);
    return root;
  }

  async function assertCheckoutUnlocked(checkoutRoot, { activeSessionIds = [], force } = {}) {
    if (force === true) return;
    const ids = getActiveSessionIds ? await getActiveSessionIds() : activeSessionIds;
    const forge = fleetStore?.findRunningCheckoutLock(checkoutRoot, ids);
    if (forge) {
      const { sessionId, meta } = forge;
      throw Object.assign(new Error(
        `当前检出目录正由 Forge 线程${meta.title ? `「${meta.title}」` : ""}（${sessionId}）使用。请等待线程结束，或改用独立工作树。`,
      ), { statusCode: 409, conflict: { kind: "forge", sessionId, title: meta.title, checkoutRoot } });
    }
    for (const pane of ptyManager?.listPanes() ?? []) {
      if (pane.state !== "working" || pane.exited || !pane.cwd) continue;
      let cwd;
      try { cwd = realpathSync(pane.cwd); } catch { continue; }
      if (!isInside(cwd, checkoutRoot)) continue;
      const { id: paneId, threadId, title } = pane;
      throw Object.assign(new Error(
        `终端${title ? `「${title}」` : ""}（${paneId}）正在 ${cwd} 中运行。请等待终端完成，或改用独立工作树。`,
      ), { statusCode: 409, conflict: { kind: "pty", paneId, threadId, title, cwd, checkoutRoot } });
    }
  }

  async function ensureManagedDirectory(path) {
    await mkdir(path).catch((error) => {
      if (error.code !== "EEXIST") throw error;
    });
    if (await realpath(path) !== path) throw forbidden("Managed directory resolves outside its expected path");
    if (!(await stat(path)).isDirectory()) throw new Error("Managed path is not a directory");
  }

  async function repoInfo(inputPath, options = {}) {
    const dir = await resolveSafeDirectory(inputPath);
    return getOrComputeCached(`repoInfo:${dir}`, dir, async () => {
      const statusInfo = await status(dir, runGit, options);
      if (!statusInfo.isGitRepo || !statusInfo.repoRoot) {
        return {
          path: dir,
          isGitRepo: false,
          branches: [],
          worktrees: [],
          dirtyCount: 0,
        };
      }

      const [branchesRes, wtRes] = await Promise.all([
        runGit(["for-each-ref", "--format=%(refname:short)", "--sort=-committerdate", "refs/heads"], dir),
        runGit(["worktree", "list", "--porcelain"], dir),
      ]);

      const branches = branchesRes.ok
        ? branchesRes.stdout.split("\n").map((s) => s.trim()).filter(Boolean).slice(0, 50)
        : [];
      const dirtyCount = statusInfo.totalChanged;

      const worktrees = [];
      if (wtRes.ok) {
        let current = {};
        for (const line of wtRes.stdout.split("\n")) {
          if (!line.trim()) {
            if (current.path) worktrees.push(current);
            current = {};
            continue;
          }
          if (line.startsWith("worktree ")) current.path = line.slice("worktree ".length).trim();
          else if (line.startsWith("HEAD ")) current.head = line.slice("HEAD ".length).trim();
          else if (line.startsWith("branch ")) current.branch = line.slice("branch ".length).replace(/^refs\/heads\//, "").trim();
        }
        if (current.path) worktrees.push(current);
      }

      return {
        path: dir,
        isGitRepo: true,
        repoRoot: statusInfo.repoRoot,
        head: statusInfo.head,
        branch: statusInfo.branch,
        branches,
        dirtyCount,
        worktrees,
      };
    }, { bypass: options?.fresh === true });
  }

  async function createWorktree({ repoPath, branchName, baseRef, slug }) {
    const base = assertSafeGitRef(baseRef === undefined ? "HEAD" : baseRef, "base ref");
    if (branchName !== undefined) assertSafeGitRef(branchName, "branch name");
    const dir = await resolveSafeDirectory(repoPath);
    const repoRoot = await detectRepoRoot(dir);
    if (!repoRoot) throw new Error("Selected workspace is not a Git repository");

    const baseRevRes = await runGit(["rev-parse", "--verify", "--end-of-options", `${base}^{commit}`], repoRoot);
    if (!baseRevRes.ok) throw new Error(`Base ref not found: ${base}`);
    const baseRevision = baseRevRes.stdout.trim();

    const token = shortToken();
    const safeBranch = branchName ?? `forge/${slugify(slug)}-${token}`;

    const repoBucket = join(worktreesRoot, shortHash(repoRoot));
    await ensureManagedDirectory(worktreesRoot);
    await ensureManagedDirectory(repoBucket);
    const targetDir = join(repoBucket, `${slugify(slug)}-${token}`);

    const addRes = await runGit(["worktree", "add", "-b", safeBranch, "--", targetDir, baseRevision], repoRoot);
    if (!addRes.ok) {
      throw new Error(addRes.stderr.trim() || `git worktree add failed (${addRes.exitCode})`);
    }

    const realWorktree = await realpath(targetDir);
    if (!isInside(realWorktree, worktreesRoot)) throw forbidden("Worktree outside managed worktrees");
    const workspaceDir = isInside(dir, repoRoot) ? join(realWorktree, relative(repoRoot, dir)) : realWorktree;
    const realWorkspace = await realpath(workspaceDir).catch(() => realWorktree);
    invalidateGitCache(repoRoot);

    return {
      worktreePath: realWorktree,
      // The selected subdirectory may be a symlink on the base ref, or absent there.
      workspacePath: isInside(realWorkspace, realWorktree) ? realWorkspace : realWorktree,
      repoRoot,
      branch: safeBranch,
      baseRevision,
    };
  }

  function isLeafWorktreePath(targetPath, rootPath) {
    if (!isInside(targetPath, rootPath) || targetPath === rootPath) return false;
    const rel = relative(rootPath, targetPath);
    const segments = rel.split(sep);
    return segments.length === 2 && segments.every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
  }

  async function removeWorktree({ worktreePath, repoRoot }) {
    if (typeof worktreePath !== "string" || !isAbsolute(worktreePath) || worktreePath.includes("\0")) {
      throw new Error("Expected absolute worktreePath");
    }
    const managedRoot = resolve(worktreesRoot);
    const candidate = resolve(worktreePath);
    if (!isLeafWorktreePath(candidate, managedRoot)) {
      throw forbidden("Refusing to remove a directory outside managed worktrees");
    }
    const realWorktreesRoot = await realpath(managedRoot).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (realWorktreesRoot && realWorktreesRoot !== managedRoot) {
      throw forbidden("Refusing to remove a directory outside managed worktrees");
    }
    const repoBucket = dirname(candidate);
    const realBucket = await realpath(repoBucket).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (realBucket && realBucket !== repoBucket) {
      throw forbidden("Refusing to remove a directory outside managed worktrees");
    }
    const realTarget = await realpath(candidate).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (realTarget && (realTarget !== candidate || !realWorktreesRoot || !isLeafWorktreePath(realTarget, realWorktreesRoot))) {
      throw forbidden("Refusing to remove a directory outside managed worktrees");
    }
    if (!realTarget) return { removed: true, path: candidate };
    const gitCwd = repoRoot ? await resolveSafeDirectory(repoRoot) : undefined;
    if (gitCwd) {
      if (await detectRepoRoot(gitCwd)) await runGit(["worktree", "remove", "--force", "--", realTarget], gitCwd);
    }
    await rm(realTarget, { recursive: true, force: true });
    invalidateGitCache(realTarget);
    if (gitCwd) invalidateGitCache(gitCwd);
    return { removed: true, path: realTarget };
  }

  async function createScratch({ slug } = {}) {
    await ensureManagedDirectory(scratchRoot);
    const dir = join(scratchRoot, `${slugify(slug)}-${shortToken()}`);
    await mkdir(dir);
    return { path: dir };
  }

  async function status(inputPath, git = gitExec, options = {}) {
    const allowedRoots = options.allowedRoots ?? getAllowedRoots();
    const dir = await resolveSafeDirectory(inputPath, allowedRoots);
    return getOrComputeCached(`status:${dir}`, dir, async () => {
      const repoRoot = options.repoRoot ?? await detectRepoRoot(dir, { git, allowedRoots });
      if (!repoRoot) {
        return {
          path: dir,
          isGitRepo: false,
          branch: undefined,
          upstream: undefined,
          ahead: 0,
          behind: 0,
          staged: [],
          unstaged: [],
          untracked: [],
          totalChanged: 0,
        };
      }

      const statusRes = await git(["status", "--porcelain=v2", "--branch", "-z", "-uall"], dir);
      if (!statusRes.ok) {
        if (/not a git repository/i.test(statusRes.stderr)) {
          return {
            path: dir,
            isGitRepo: false,
            branch: undefined,
            upstream: undefined,
            ahead: 0,
            behind: 0,
            staged: [],
            unstaged: [],
            untracked: [],
            totalChanged: 0,
          };
        }
        throw new Error(statusRes.stderr.trim() || "git status failed");
      }

      const parsed = parsePorcelainV2Status(statusRes.stdout);
      const unique = new Set([
        ...parsed.staged.map((item) => item.path),
        ...parsed.unstaged.map((item) => item.path),
        ...parsed.untracked,
      ]);

      return {
        path: dir,
        repoRoot,
        isGitRepo: true,
        head: parsed.head,
        branch: parsed.branch,
        upstream: parsed.upstream,
        ahead: parsed.ahead,
        behind: parsed.behind,
        staged: parsed.staged,
        unstaged: parsed.unstaged,
        untracked: parsed.untracked,
        totalChanged: unique.size,
      };
    }, { bypass: options?.fresh === true });
  }

  async function diff({ path: inputPath, mode = "working", baseRef, fresh = false, includePatch = true }) {
    if (baseRef !== undefined) assertSafeGitRef(baseRef, "base ref");
    const withPatch = includePatch !== false;
    const dir = await resolveSafeDirectory(inputPath);
    const cacheKey = `diff:${dir}\0${mode}\0${baseRef ?? ""}\0${withPatch ? "1" : "0"}`;
    return getOrComputeCached(cacheKey, dir, async () => {
      const statusInfo = await status(dir, runGit, { fresh });
      if (!statusInfo.isGitRepo || !statusInfo.repoRoot) {
        return { isGitRepo: false, includePatch: withPatch, files: [], totalAdded: 0, totalRemoved: 0 };
      }
      const repoRoot = statusInfo.repoRoot;
      const stagedSet = new Set(statusInfo.staged.map((item) => item.path));
      const unstagedSet = new Set(statusInfo.unstaged.map((item) => item.path));
      const untrackedSet = new Set(statusInfo.untracked);

      const revisionArgs = mode === "staged"
        ? ["--cached"]
        : mode === "branch" && baseRef !== undefined
          ? [baseRef]
          : statusInfo.head ? ["HEAD"] : [];

      let truncated = false;
      let files;
      if (!withPatch) {
        const [numstat, nameStatus] = await Promise.all([
          runGit(["diff", "--numstat", "-z", ...revisionArgs, "--"], repoRoot),
          runGit(["diff", "--name-status", "-z", ...revisionArgs, "--"], repoRoot),
        ]);
        if (!numstat.ok || !nameStatus.ok) {
          throw new Error(numstat.stderr.trim() || nameStatus.stderr.trim() || "git diff failed");
        }
        const kinds = parseNameStatus(nameStatus.stdout);
        files = parseNumstat(numstat.stdout).map((file) => ({
          ...file,
          kind: kinds.get(file.path) === "A" ? "created" : kinds.get(file.path) === "D" ? "deleted" : "modified",
          staged: mode === "staged" ? true : stagedSet.has(file.path),
          unstaged: unstagedSet.has(file.path),
          untracked: untrackedSet.has(file.path),
        }));
      } else {
        const patchResult = await runGit([
          "diff", "--no-color", "--src-prefix=a/", "--dst-prefix=b/", "--unified=3", ...revisionArgs, "--",
        ], repoRoot);
        truncated = Boolean(patchResult.outputLimit);
        if (truncated) {
          const [numstat, nameStatus] = await Promise.all([
            runGit(["diff", "--numstat", "-z", ...revisionArgs, "--"], repoRoot),
            runGit(["diff", "--name-status", "-z", ...revisionArgs, "--"], repoRoot),
          ]);
          if (!numstat.ok || !nameStatus.ok) {
            throw new Error(numstat.stderr.trim() || nameStatus.stderr.trim() || "Git diff file list exceeds the output limit");
          }
          const kinds = parseNameStatus(nameStatus.stdout);
          files = parseNumstat(numstat.stdout).map((file) => ({
            ...file,
            kind: kinds.get(file.path) === "A" ? "created" : kinds.get(file.path) === "D" ? "deleted" : "modified",
            staged: mode === "staged" ? true : stagedSet.has(file.path),
            unstaged: unstagedSet.has(file.path),
            untracked: untrackedSet.has(file.path),
            truncated: true,
            patch: "差异超过 2 MiB，已省略补丁内容。",
          }));
        } else {
          if (!patchResult.ok) throw new Error(patchResult.stderr.trim() || "git diff failed");
          files = Array.from(splitPatchByFile(patchResult.stdout), ([path, info]) => ({
            path,
            ...info,
            staged: mode === "staged" ? true : stagedSet.has(path),
            unstaged: unstagedSet.has(path),
            untracked: untrackedSet.has(path),
          }));
        }
      }

      if (mode !== "staged") {
        const existingPaths = new Set(files.map((file) => file.path));
        const untrackedCandidates = statusInfo.untracked
          .slice(0, MAX_UNTRACKED_FILES)
          .filter((untrackedPath) => !existingPaths.has(untrackedPath));
        if (withPatch) {
          const syntheticResults = await mapBounded(
            untrackedCandidates,
            UNTRACKED_PATCH_CONCURRENCY,
            async (untrackedPath) => ({
              path: untrackedPath,
              synth: await syntheticPatchForUntracked(repoRoot, untrackedPath),
            }),
          );
          for (const { path: untrackedPath, synth } of syntheticResults) {
            if (!synth) continue;
            files.push({
              path: untrackedPath,
              kind: "created",
              added: synth.added,
              removed: synth.removed,
              patch: synth.patch,
              staged: false,
              unstaged: false,
              untracked: true,
            });
          }
        } else if (untrackedCandidates.length > 0) {
          const realRepoRoot = await realpath(repoRoot).catch(() => repoRoot);
          const metadataResults = await mapBounded(
            untrackedCandidates,
            UNTRACKED_PATCH_CONCURRENCY,
            async (untrackedPath) => ({
              path: untrackedPath,
              meta: await untrackedMetadata(repoRoot, untrackedPath, realRepoRoot),
            }),
          );
          for (const { path: untrackedPath, meta } of metadataResults) {
            if (!meta) continue;
            files.push({
              path: untrackedPath,
              kind: "created",
              added: meta.added,
              removed: 0,
              staged: false,
              unstaged: false,
              untracked: true,
            });
          }
        }
      }

      let totalAdded = 0;
      let totalRemoved = 0;
      for (const file of files) {
        totalAdded += file.added;
        totalRemoved += file.removed;
      }

      return {
        isGitRepo: true,
        repoRoot,
        branch: statusInfo.branch,
        includePatch: withPatch,
        ...(truncated ? { truncated } : {}),
        files,
        totalAdded,
        totalRemoved,
      };
    }, { bypass: fresh === true });
  }

  async function checkout({ path: inputPath, branch, activeSessionIds, force }) {
    assertSafeGitRef(branch, "branch name");
    const dir = await resolveSafeDirectory(inputPath);
    const repoRoot = await detectRepoRoot(dir);
    if (!repoRoot) throw new Error("Not a Git repository");

    await assertCheckoutUnlocked(repoRoot, { activeSessionIds, force });

    const res = await runGit(["checkout", branch, "--"], dir);
    if (!res.ok) throw new Error(res.stderr.trim() || `git checkout failed (${res.exitCode})`);
    invalidateGitCache(repoRoot);
    return await status(dir, runGit, { fresh: true });
  }

  async function commit({ path: inputPath, message, stageAll = true, paths }) {
    const dir = await resolveSafeDirectory(inputPath);
    const repoRoot = await detectRepoRoot(dir);
    if (!repoRoot) throw new Error("Not a Git repository");
    const trimmed = typeof message === "string" ? message.trim() : "";
    if (!trimmed) throw new Error("Commit message is required");

    if (Array.isArray(paths) && paths.length > 0) {
      const addRes = await runGit(["add", "--", ...paths.map(String)], repoRoot);
      if (!addRes.ok) throw new Error(addRes.stderr.trim() || "git add failed");
    } else if (stageAll) {
      const addRes = await runGit(["add", "-A"], repoRoot);
      if (!addRes.ok) throw new Error(addRes.stderr.trim() || "git add -A failed");
    }

    const commitRes = await runGit(["commit", "-m", trimmed], repoRoot);
    invalidateGitCache(repoRoot);
    if (!commitRes.ok) {
      throw new Error((commitRes.stderr || commitRes.stdout).trim() || "git commit failed");
    }
    const headRes = await runGit(["rev-parse", "--short", "HEAD"], repoRoot);
    return {
      commitHash: headRes.ok ? headRes.stdout.trim() : "",
      summary: commitRes.stdout.trim().split("\n")[0] ?? "Committed",
    };
  }

  async function push({ path: inputPath, remote = "origin", branch }) {
    assertSafeRemote(remote);
    if (branch !== undefined) assertSafeGitRef(branch, "branch name");
    const dir = await resolveSafeDirectory(inputPath);
    const repoRoot = await detectRepoRoot(dir);
    if (!repoRoot) throw new Error("Not a Git repository");
    const targetBranch = branch ?? (await status(dir)).branch;
    if (!targetBranch || targetBranch === "HEAD") {
      throw new Error("Cannot push detached HEAD; create or switch to a branch first");
    }
    assertSafeGitRef(targetBranch, "branch name");
    await requireConfiguredRemote(remote, repoRoot);
    const pushRes = await runGit(["push", "-u", "--", remote, targetBranch], repoRoot, 60000);
    if (!pushRes.ok) {
      throw new Error((pushRes.stderr || pushRes.stdout).trim() || "git push failed");
    }
    invalidateGitCache(repoRoot);
    return {
      branch: targetBranch,
      remote,
      output: (pushRes.stdout || pushRes.stderr).trim(),
    };
  }

  async function createPr({ path: inputPath, title, body = "", base, head, draft = false }) {
    if (base !== undefined) assertSafeGitRef(base, "PR base ref");
    if (head !== undefined) assertSafeGitRef(head, "PR head ref");
    const dir = await resolveSafeDirectory(inputPath);
    const repoRoot = await detectRepoRoot(dir);
    if (!repoRoot) throw new Error("Not a Git repository");
    const trimmedTitle = typeof title === "string" ? title.trim() : "";
    if (!trimmedTitle) throw new Error("PR title is required");

    const args = ["pr", "create", "--title", trimmedTitle, "--body", String(body ?? "")];
    if (base !== undefined) args.push("--base", base);
    if (head !== undefined) args.push("--head", head);
    if (draft) args.push("--draft");

    const prRes = await execCommand("gh", args, repoRoot, 60000);
    if (!prRes.ok) {
      throw new Error((prRes.stderr || prRes.stdout).trim() || "gh pr create failed (ensure GitHub CLI is installed and authenticated)");
    }
    invalidateGitCache(repoRoot);
    const output = prRes.stdout.trim();
    const urlMatch = output.match(/https?:\/\/\S+/);
    return {
      url: urlMatch ? urlMatch[0] : output,
      output,
    };
  }

  async function discardFile({ path: inputPath, filePath, activeSessionIds, force }) {
    const dir = await resolveSafeDirectory(inputPath);
    const repoRoot = await detectRepoRoot(dir);
    if (!repoRoot) throw new Error("Not a Git repository");
    if (typeof filePath !== "string" || isAbsolute(filePath)) {
      throw new Error("Invalid relative file path");
    }
    const candidate = resolveFileCandidate(repoRoot, filePath);
    assertOutsideGitMetadata(candidate, repoRoot);
    const rel = relative(repoRoot, candidate);
    const statusInfo = await status(repoRoot, runGit, { fresh: true });
    await assertCheckoutUnlocked(repoRoot, { activeSessionIds, force });
    const target = await resolveFileParent(candidate, repoRoot);
    assertOutsideGitMetadata(target, repoRoot);
    invalidateGitCache(repoRoot);
    const isUntrackedExact = statusInfo.untracked.includes(rel) || statusInfo.untracked.includes(`${rel}/`);
    let isUntrackedDir = false;
    if (!isUntrackedExact && statusInfo.untracked.some((entry) => entry.startsWith(`${rel}/`))) {
      const trackedUnder = await runGit(["--literal-pathspecs", "ls-files", "-z", "--", rel], repoRoot);
      isUntrackedDir = trackedUnder.ok && trackedUnder.stdout.length === 0;
    }
    if (isUntrackedExact || isUntrackedDir) {
      const info = await lstat(target).catch((error) => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      });
      if (info?.isSymbolicLink()) await unlink(target);
      else if (info) await rm(target, { recursive: info.isDirectory(), force: true });
    } else {
      await runGit(["--literal-pathspecs", "reset", "HEAD", "--", rel], repoRoot);
      const checkoutRes = await runGit(["--literal-pathspecs", "checkout", "--", rel], repoRoot);
      if (!checkoutRes.ok) {
        throw new Error((checkoutRes.stderr || checkoutRes.stdout).trim() || "git checkout failed");
      }
    }
    invalidateGitCache(repoRoot);
    return await status(repoRoot, runGit, { fresh: true });
  }

  async function listFiles({ rootPath, dirPath }) {
    const rootDir = await resolveSafeFileDirectory(rootPath);
    const targetRaw = typeof dirPath === "string" && dirPath.trim()
      ? (isAbsolute(dirPath.trim()) ? dirPath.trim() : resolve(rootDir, dirPath.trim()))
      : rootDir;
    const resolvedTarget = resolve(targetRaw);
    if (!isInside(resolvedTarget, rootDir)) throw forbidden("Directory outside workspace");
    assertOutsideGitMetadata(resolvedTarget, rootDir);
    const realTarget = await realpath(targetRaw);
    if (!isInside(realTarget, rootDir)) throw forbidden("Directory outside workspace");
    assertOutsideGitMetadata(realTarget, rootDir);
    const entries = await readdir(realTarget, { withFileTypes: true });
    const items = [];
    for (const entry of entries) {
      if (entry.name === ".git") continue;
      const fullPath = join(realTarget, entry.name);
      if (entry.isDirectory()) {
        items.push({ name: entry.name, path: fullPath, kind: "directory" });
      } else if (entry.isFile()) {
        items.push({ name: entry.name, path: fullPath, kind: "file" });
      }
    }
    items.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "directory" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    const truncated = items.length > 400;
    const parent = realTarget === rootDir ? null : resolve(realTarget, "..");
    return {
      workspace: rootDir,
      path: realTarget,
      parentPath: parent && isInside(parent, rootDir) ? parent : null,
      entries: items.slice(0, 400),
      truncated,
    };
  }

  async function readFilePreview({ rootPath, filePath }) {
    const rootDir = await resolveSafeFileDirectory(rootPath);
    const candidate = resolveFileCandidate(rootDir, filePath);
    assertOutsideGitMetadata(candidate, rootDir);
    const realTarget = await realpath(candidate);
    if (realTarget === rootDir || !isInside(realTarget, rootDir)) throw forbidden("File outside workspace");
    assertOutsideGitMetadata(realTarget, rootDir);
    const info = await stat(realTarget);
    if (!info.isFile()) throw new Error("Not a regular file");
    const maxBytes = 256 * 1024;
    const file = await open(realTarget, "r");
    try {
      const buf = Buffer.allocUnsafe(maxBytes + 1);
      let size = 0;
      while (size < buf.length) {
        const { bytesRead } = await file.read(buf, size, buf.length - size, size);
        if (!bytesRead) break;
        size += bytesRead;
      }
      const slice = buf.subarray(0, Math.min(size, maxBytes));
      const binary = slice.includes(0);
      const truncated = size > maxBytes;
      return {
        path: relative(rootDir, realTarget) || realTarget,
        content: binary ? "" : truncated ? new StringDecoder("utf8").write(slice) : slice.toString("utf8"),
        binary,
        truncated,
        sizeBytes: info.size,
      };
    } finally {
      await file.close();
    }
  }

  async function log({ path: inputPath, limit = 15, fresh = false }) {
    const dir = await resolveSafeDirectory(inputPath);
    const repoRoot = await detectRepoRoot(dir);
    if (!repoRoot) return { isGitRepo: false, commits: [] };
    const n = Math.max(1, Math.min(50, Number(limit) || 15));
    return getOrComputeCached(`log:${repoRoot}:${n}`, dir, async () => {
      const res = await gitExec(
        ["log", `-n`, String(n), "--format=%H%x1f%h%x1f%s%x1f%an%x1f%ar"],
        repoRoot,
      );
      if (!res.ok) return { isGitRepo: true, commits: [] };
      const commits = res.stdout
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const [hash, shortHash, subject, author, relativeDate] = line.split("\x1f");
          return { hash, shortHash, subject, author, relativeDate };
        })
        .filter((item) => Boolean(item.hash));
      return { isGitRepo: true, commits };
    }, { bypass: fresh === true, repoRoot });
  }

  async function commitDiff({ path: inputPath, hash }) {
    const cleanHash = assertSafeGitRef(hash, "commit hash");
    if (!/^[0-9a-f]{4,64}$/i.test(cleanHash)) throw new Error("Invalid commit hash");
    const dir = await resolveSafeDirectory(inputPath);
    const repoRoot = await detectRepoRoot(dir);
    if (!repoRoot) throw new Error("Not a Git repository");
    const cacheKey = `${repoRoot}:${cleanHash.toLowerCase()}`;
    const cached = commitDiffCache.get(cacheKey);
    if (cached) {
      commitDiffCache.delete(cacheKey);
      commitDiffCache.set(cacheKey, cached);
      return { hash: cleanHash, patch: cached.patch };
    }
    const inFlight = commitDiffInFlight.get(cacheKey);
    if (inFlight) {
      return inFlight.then((result) => ({ hash: cleanHash, patch: result.patch }));
    }
    const pending = (async () => {
      const res = await gitExec(["show", "--format=", "--unified=3", cleanHash, "--"], repoRoot);
      if (!res.ok) throw new Error(res.stderr.trim() || "git show failed");
      const patch = res.stdout;
      const bytes = Buffer.byteLength(patch, "utf8");
      if (maxCommitDiffEntries > 0 && maxCommitDiffBytes > 0 && bytes <= maxCommitDiffBytes) {
        const prev = commitDiffCache.get(cacheKey);
        if (prev) {
          commitDiffCache.delete(cacheKey);
          commitDiffCacheBytes -= prev.bytes;
        }
        while (
          commitDiffCache.size >= maxCommitDiffEntries ||
          (commitDiffCache.size > 0 && commitDiffCacheBytes + bytes > maxCommitDiffBytes)
        ) {
          const oldestKey = commitDiffCache.keys().next().value;
          const oldest = commitDiffCache.get(oldestKey);
          commitDiffCache.delete(oldestKey);
          commitDiffCacheBytes -= oldest.bytes;
        }
        commitDiffCache.set(cacheKey, { patch, bytes });
        commitDiffCacheBytes += bytes;
      }
      return { hash: cleanHash, patch };
    })().finally(() => {
      if (commitDiffInFlight.get(cacheKey) === pending) {
        commitDiffInFlight.delete(cacheKey);
      }
    });
    commitDiffInFlight.set(cacheKey, pending);
    return pending;
  }

  async function loadSearchFiles(rootDir, allowedRoots) {
    const repoRoot = await detectRepoRoot(rootDir, { fileSearch: true, allowedRoots });
    let allFiles = [];
    let loadedFromGit = false;

    if (repoRoot) {
      const res = await streamGitLsFiles(rootDir, {
        timeoutMs: 10000,
        maxBytes: MAX_FILE_SEARCH_STDOUT_BYTES,
      });
      if (res.ok) {
        allFiles = res.entries;
        loadedFromGit = true;
      }
    }
    if (!loadedFromGit) {
      const skip = new Set([".git", "node_modules", "dist", ".nsh", ".forge-nsh", "target", ".next"]);
      const walk = async (dir, depth = 0) => {
        if (depth > 6 || allFiles.length > MAX_FILE_SEARCH_LIMIT) return;
        const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
        for (const entry of entries) {
          if (allFiles.length > MAX_FILE_SEARCH_LIMIT) break;
          if (skip.has(entry.name)) continue;
          const full = join(dir, entry.name);
          if (entry.isDirectory()) {
            await walk(full, depth + 1);
          } else if (entry.isFile()) {
            allFiles.push(toSearchEntry(relative(rootDir, full)));
          }
        }
      };
      await walk(rootDir);
    }

    return allFiles;
  }

  async function searchFiles({ rootPath, query = "", limit = 60 }) {
    const allowedRoots = getAllowedRoots();
    const rootDir = await resolveSafeFileDirectory(rootPath, allowedRoots);
    const now = Date.now();
    let cached = fileSearchCache.get(rootDir);
    if (!cached || cached.expiresAt <= now) {
      fileSearchCache.delete(rootDir);
      if (fileSearchCache.size >= MAX_FILE_SEARCH_ROOTS) {
        fileSearchCache.delete(fileSearchCache.keys().next().value);
      }
      const version = ++fileSearchVersion;
      const entry = { expiresAt: Infinity, version, files: undefined };
      entry.files = loadSearchFiles(rootDir, allowedRoots).then((files) => {
        entry.expiresAt = Date.now() + fileSearchTtlMs;
        return files;
      }, (error) => {
        if (fileSearchCache.get(rootDir) === entry) fileSearchCache.delete(rootDir);
        throw error;
      });
      fileSearchCache.set(rootDir, entry);
      cached = entry;
    }
    const allFiles = await cached.files;
    const q = String(query ?? "").trim().toLowerCase();
    const maxItems = Math.max(1, Math.min(MAX_FILE_SEARCH_LIMIT, Number(limit) || 60));
    if (!q) {
      const count = Math.min(allFiles.length, maxItems);
      const files = new Array(count);
      for (let i = 0; i < count; i += 1) {
        files[i] = allFiles[i].file;
      }
      return {
        rootPath: rootDir,
        files,
        total: allFiles.length,
        truncated: allFiles.length > maxItems,
        indexVersion: cached.version,
      };
    }

    const { files, total, truncated } = selectTopSearchMatches(allFiles, q, maxItems);
    return {
      rootPath: rootDir,
      files,
      total,
      truncated,
      indexVersion: cached.version,
    };
  }

  async function writeFileContent({ rootPath, filePath, content }) {
    const rootDir = await resolveSafeFileDirectory(rootPath);
    const candidate = resolveFileCandidate(rootDir, filePath);
    assertOutsideGitMetadata(candidate, rootDir);
    const target = await resolveFileParent(candidate, rootDir);
    assertOutsideGitMetadata(target, rootDir);
    const rel = relative(rootDir, candidate);
    const entry = await lstat(target).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (entry) {
      const realTarget = await realpath(target).catch((error) => {
        if (entry.isSymbolicLink()) throw forbidden("Cannot resolve file symlink safely");
        throw error;
      });
      if (realTarget === rootDir || !isInside(realTarget, rootDir)) throw forbidden("File outside workspace");
      assertOutsideGitMetadata(realTarget, rootDir);
    }
    const text = String(content ?? "");
    if (Buffer.byteLength(text, "utf8") > 1024 * 1024) {
      throw new Error("File exceeds 1 MiB editor save limit");
    }
    const tmp = `${target}.forge-tmp-${shortToken()}`;
    await writeFile(tmp, text, { encoding: "utf8", flag: "wx" });
    try {
      await rename(tmp, target);
      invalidateGitCache(target);
      if (target !== candidate) invalidateGitCache(candidate);
    } finally {
      await rm(tmp, { force: true }).catch(() => {});
    }
    return { path: rel, sizeBytes: Buffer.byteLength(text, "utf8") };
  }

  async function discoverScripts({ path: inputPath }) {
    const dir = await resolveSafeDirectory(inputPath);
    const readWorkspaceFile = async (name) => {
      const file = await realpath(join(dir, name));
      if (!isInside(file, dir)) throw forbidden("File outside workspace");
      return readFile(file, "utf8");
    };
    const scripts = [];
    let runner = "npm";
    const lockChecks = [
      ["pnpm-lock.yaml", "pnpm"],
      ["yarn.lock", "yarn"],
      ["bun.lockb", "bun"],
      ["bun.lock", "bun"],
    ];
    for (const [lockFile, candidate] of lockChecks) {
      const exists = await stat(join(dir, lockFile)).then((s) => s.isFile(), () => false);
      if (exists) {
        runner = candidate;
        break;
      }
    }

    const SAFE_PACKAGE_SCRIPT_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._:@/-]{0,79}$/;

    try {
      const rawPkg = await readWorkspaceFile("package.json");
      const pkg = JSON.parse(rawPkg);
      if (pkg?.scripts && typeof pkg.scripts === "object" && !Array.isArray(pkg.scripts)) {
        for (const [name, cmd] of Object.entries(pkg.scripts)) {
          if (typeof cmd !== "string" || !SAFE_PACKAGE_SCRIPT_NAME.test(name)) continue;
          const invoke = runner === "npm" ? `npm run ${name}` : `${runner} ${name}`;
          const argv = runner === "yarn" ? ["yarn", "run", name] : [runner, "run", "--", name];
          scripts.push({ name, command: invoke, argv, detail: cmd.slice(0, 120), source: "package.json" });
        }
      }
    } catch {
      // No package.json
    }

    try {
      const rawMake = await readWorkspaceFile("Makefile");
      const seen = new Set(scripts.map((s) => s.name));
      for (const line of rawMake.split("\n")) {
        const match = line.match(/^([a-zA-Z0-9][a-zA-Z0-9._-]{0,39})\s*:(?!=)/);
        if (!match) continue;
        const target = match[1];
        if (target.startsWith(".") || seen.has(target)) continue;
        seen.add(target);
        scripts.push({
          name: `make ${target}`,
          command: `make ${target}`,
          argv: ["make", "--", target],
          detail: "Makefile target",
          source: "Makefile",
        });
      }
    } catch {
      // No Makefile
    }

    return { path: dir, runner, scripts: scripts.slice(0, 40) };
  }

  async function createBranch({ path: inputPath, branch, baseRef, activeSessionIds, force }) {
    assertSafeGitRef(branch, "branch name");
    if (baseRef !== undefined) assertSafeGitRef(baseRef, "base ref");
    const dir = await resolveSafeDirectory(inputPath);
    const repoRoot = await detectRepoRoot(dir);
    if (!repoRoot) throw new Error("Not a Git repository");
    await assertCheckoutUnlocked(repoRoot, { activeSessionIds, force });
    const res = await runGit(["checkout", "-b", branch, ...(baseRef === undefined ? [] : [baseRef]), "--"], dir);
    if (!res.ok) throw new Error((res.stderr || res.stdout).trim() || "git checkout -b failed");
    invalidateGitCache(repoRoot);
    return await status(dir, runGit, { fresh: true });
  }

  async function pull({ path: inputPath, remote, branch, activeSessionIds, force }) {
    if (remote !== undefined) assertSafeRemote(remote);
    if (branch !== undefined) assertSafeGitRef(branch, "branch name");
    const targetRemote = remote ?? (branch === undefined ? undefined : "origin");
    const dir = await resolveSafeDirectory(inputPath);
    const repoRoot = await detectRepoRoot(dir);
    if (!repoRoot) throw new Error("Not a Git repository");
    if (targetRemote !== undefined) await requireConfiguredRemote(targetRemote, repoRoot);
    await assertCheckoutUnlocked(repoRoot, { activeSessionIds, force });
    const res = await runGit(["pull", "--ff-only", "--", ...[targetRemote, branch].filter((value) => value !== undefined)], repoRoot, 60000);
    if (!res.ok) throw new Error((res.stderr || res.stdout).trim() || "git pull failed");
    invalidateGitCache(repoRoot);
    return {
      output: (res.stdout || res.stderr).trim() || "Already up to date.",
      status: await status(repoRoot, runGit, { fresh: true }),
    };
  }

  async function stash({ path: inputPath, action = "list", message, activeSessionIds, force, fresh = false }) {
    const dir = await resolveSafeDirectory(inputPath);
    const repoRoot = await detectRepoRoot(dir);
    if (!repoRoot) throw new Error("Not a Git repository");
    if (action === "push" || action === "pop") await assertCheckoutUnlocked(repoRoot, { activeSessionIds, force });
    if (action === "push") {
      const args = ["stash", "push", "-u"];
      if (typeof message === "string" && message.trim()) args.push("-m", message.trim());
      const res = await gitExec(args, repoRoot);
      if (!res.ok) throw new Error((res.stderr || res.stdout).trim() || "git stash push failed");
      invalidateGitCache(repoRoot);
      return { ok: true, output: (res.stdout || res.stderr).trim(), status: await status(repoRoot, gitExec, { fresh: true }) };
    }
    if (action === "pop") {
      const res = await gitExec(["stash", "pop"], repoRoot);
      if (!res.ok) throw new Error((res.stderr || res.stdout).trim() || "git stash pop failed");
      invalidateGitCache(repoRoot);
      return { ok: true, output: (res.stdout || res.stderr).trim(), status: await status(repoRoot, gitExec, { fresh: true }) };
    }
    return getOrComputeCached(`stash:${repoRoot}`, dir, async () => {
      const listRes = await gitExec(["stash", "list", "-n", "15"], repoRoot);
      const entries = listRes.ok ? listRes.stdout.split("\n").map((l) => l.trim()).filter(Boolean) : [];
      return { ok: true, entries };
    }, { bypass: fresh === true, repoRoot });
  }

  async function prStatus({ path: inputPath, fresh = false }) {
    const dir = await resolveSafeDirectory(inputPath);
    const repoRoot = await detectRepoRoot(dir);
    if (!repoRoot) return { hasPr: false };
    return getOrComputeCached(`prStatus:${repoRoot}`, dir, async () => {
      const res = await execCommand(
        "gh",
        ["pr", "view", "--json", "number,title,url,state,isDraft,headRefName,baseRefName,mergeable,statusCheckRollup"],
        repoRoot,
        10000,
      );
      if (!res.ok) return { hasPr: false };
      try {
        const data = JSON.parse(res.stdout);
        const checks = Array.isArray(data.statusCheckRollup) ? data.statusCheckRollup : [];
        let passed = 0;
        let failed = 0;
        let pending = 0;
        for (const c of checks) {
          const conclusion = String(c?.conclusion ?? "").toUpperCase();
          const state = String(c?.state ?? c?.status ?? "").toUpperCase();
          if (conclusion === "SUCCESS" || conclusion === "NEUTRAL" || conclusion === "SKIPPED" || state === "SUCCESS") passed += 1;
          else if (conclusion === "FAILURE" || conclusion === "ERROR" || conclusion === "TIMED_OUT" || state === "FAILURE") failed += 1;
          else pending += 1;
        }
        const safeUrl = parseSafeHttpUrl(data.url);
        return {
          hasPr: true,
          number: data.number,
          title: data.title,
          ...(safeUrl ? { url: safeUrl } : {}),
          state: data.state,
          isDraft: Boolean(data.isDraft),
          headRefName: data.headRefName,
          baseRefName: data.baseRefName,
          mergeable: data.mergeable,
          checks: { total: checks.length, passed, failed, pending },
        };
      } catch {
        return { hasPr: false };
      }
    }, { bypass: fresh === true, ttlMs: prStatusTtlMs, repoRoot });
  }

  async function summaryBatch({ paths = [] }) {
    const allowedRoots = getAllowedRoots();
    const unique = Array.from(new Set(
      (Array.isArray(paths) ? paths : []).filter((p) => typeof p === "string" && p.trim().length > 0),
    )).slice(0, 16);
    const summaries = {};
    const byRepoRoot = new Map();
    const resolved = await Promise.all(unique.map(async (p) => {
      try {
        const dir = await resolveSafeDirectory(p, allowedRoots);
        const repoRoot = await detectRepoRoot(dir, { git: runSummaryGit, allowedRoots });
        return repoRoot ? { input: p, repoRoot } : undefined;
      } catch {
        return undefined;
      }
    }));
    for (const item of resolved) {
      if (!item) continue;
      const list = byRepoRoot.get(item.repoRoot) ?? [];
      list.push(item.input);
      byRepoRoot.set(item.repoRoot, list);
    }
    await Promise.all(Array.from(byRepoRoot.entries(), async ([repoRoot, inputs]) => {
      try {
        const summary = await getOrComputeCached(`summary:${repoRoot}`, repoRoot, async () => {
          const st = await status(repoRoot, runSummaryGit, { repoRoot, allowedRoots });
          if (!st.isGitRepo) return undefined;
          let added = 0;
          let removed = 0;
          const existingPaths = new Set();
          if (st.staged.length > 0 || st.unstaged.length > 0) {
            const revisionArgs = st.head ? ["HEAD"] : [];
            const numstat = await runSummaryGit(["diff", "--numstat", "-z", ...revisionArgs, "--"], repoRoot, 6000);
            if (numstat.ok) {
              for (const file of parseNumstat(numstat.stdout)) {
                existingPaths.add(file.path);
                added += file.added;
                removed += file.removed;
              }
            }
          }
          const untrackedCandidates = st.untracked
            .slice(0, MAX_UNTRACKED_FILES)
            .filter((untrackedPath) => !existingPaths.has(untrackedPath));
          if (untrackedCandidates.length > 0) {
            const realRepoRoot = await realpath(repoRoot).catch(() => repoRoot);
            const untrackedCounts = await mapBounded(
              untrackedCandidates,
              UNTRACKED_PATCH_CONCURRENCY,
              (untrackedPath) => countUntrackedTextLines(repoRoot, untrackedPath, realRepoRoot),
            );
            for (const count of untrackedCounts) added += count;
          }
          return {
            branch: st.branch,
            ahead: st.ahead,
            behind: st.behind,
            changedFiles: st.totalChanged,
            added,
            removed,
          };
        });
        if (!summary) return;
        for (const input of inputs) summaries[input] = summary;
      } catch {
        // Ignore unreadable or non-git paths.
      }
    }));
    return { summaries };
  }

  return {
    repoInfo,
    createWorktree,
    removeWorktree,
    createScratch,
    status,
    diff,
    log,
    commitDiff,
    checkout,
    createBranch,
    pull,
    stash,
    commit,
    push,
    createPr,
    prStatus,
    discardFile,
    listFiles,
    readFilePreview,
    searchFiles,
    writeFileContent,
    discoverScripts,
    summaryBatch,
    invalidateCache: invalidateGitCache,
  };
}
