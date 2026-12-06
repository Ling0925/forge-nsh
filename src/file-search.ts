export const DEFAULT_FILE_INDEX_TTL_MS = 20_000;
export const DEFAULT_FILE_INDEX_LIMIT = 2_500;
export const MAX_CACHED_FILE_INDEX_WORKSPACES = 8;

export interface FileIndexCacheEntry {
  readonly rootPath: string;
  readonly files: readonly string[];
  readonly total: number;
  readonly truncated: boolean;
  readonly indexVersion?: string | number;
  readonly fetchedAt: number;
}

export interface FileIndexCache {
  readonly entries: ReadonlyMap<string, FileIndexCacheEntry>;
  readonly maxWorkspaces: number;
  readonly ttlMs: number;
}

export function createFileIndexCache(options?: {
  readonly ttlMs?: number;
  readonly maxWorkspaces?: number;
}): FileIndexCache {
  return {
    entries: new Map(),
    maxWorkspaces: Math.max(1, Math.floor(options?.maxWorkspaces ?? MAX_CACHED_FILE_INDEX_WORKSPACES)),
    ttlMs: Math.max(1000, Math.floor(options?.ttlMs ?? DEFAULT_FILE_INDEX_TTL_MS)),
  };
}

export function normalizeIndexRootKey(rootPath: string): string {
  return rootPath.trim().replace(/[\\/]+$/, "");
}

export function getCachedFileIndex(
  cache: FileIndexCache,
  rootPath: string,
): FileIndexCacheEntry | undefined {
  const key = normalizeIndexRootKey(rootPath);
  if (!key) return undefined;
  return cache.entries.get(key);
}

export function isFileIndexFresh(
  entry: FileIndexCacheEntry | undefined,
  nowMs = Date.now(),
  ttlMs = DEFAULT_FILE_INDEX_TTL_MS,
): boolean {
  if (!entry) return false;
  return nowMs - entry.fetchedAt < ttlMs;
}

export function setCachedFileIndex(
  cache: FileIndexCache,
  input: {
    readonly rootPath: string;
    readonly files: readonly string[];
    readonly total?: number;
    readonly truncated?: boolean;
    readonly indexVersion?: string | number;
    readonly fetchedAt?: number;
  },
): FileIndexCache {
  const key = normalizeIndexRootKey(input.rootPath);
  if (!key) return cache;
  const next = new Map(cache.entries);
  next.delete(key);
  next.set(key, {
    rootPath: key,
    files: [...input.files],
    total: input.total ?? input.files.length,
    truncated: input.truncated === true || (input.total !== undefined && input.total > input.files.length),
    ...(input.indexVersion !== undefined ? { indexVersion: input.indexVersion } : {}),
    fetchedAt: input.fetchedAt ?? Date.now(),
  });
  while (next.size > cache.maxWorkspaces) {
    const oldest = next.keys().next().value;
    if (oldest === undefined) break;
    next.delete(oldest);
  }
  return {
    entries: next,
    maxWorkspaces: cache.maxWorkspaces,
    ttlMs: cache.ttlMs,
  };
}

export function invalidateFileIndex(
  cache: FileIndexCache,
  rootPath?: string,
): FileIndexCache {
  if (!rootPath) {
    return cache.entries.size === 0 ? cache : createFileIndexCache({
      ttlMs: cache.ttlMs,
      maxWorkspaces: cache.maxWorkspaces,
    });
  }
  const key = normalizeIndexRootKey(rootPath);
  if (!key || !cache.entries.has(key)) return cache;
  const next = new Map(cache.entries);
  next.delete(key);
  return {
    entries: next,
    maxWorkspaces: cache.maxWorkspaces,
    ttlMs: cache.ttlMs,
  };
}

function isWordBoundary(text: string, index: number): boolean {
  if (index <= 0) return true;
  const prev = text.charCodeAt(index - 1);
  // '/', '\', '.', '_', '-', ' '
  if (prev === 47 || prev === 92 || prev === 46 || prev === 95 || prev === 45 || prev === 32) {
    return true;
  }
  const curr = text.charCodeAt(index);
  // camelCase transition: lower -> upper
  return prev >= 97 && prev <= 122 && curr >= 65 && curr <= 90;
}

function basenameStartIndex(path: string): number {
  const idx = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return idx >= 0 ? idx + 1 : 0;
}

/**
 * Fast, deterministic subsequence + contiguous/boundary/basename fuzzy scorer.
 * Returns null when query does not match candidate; higher score means better match.
 */
export function scoreFuzzyFileMatch(candidate: string, rawQuery: string): number | null {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return 0;
  const lower = candidate.toLowerCase();
  const baseStart = basenameStartIndex(candidate);
  const baseLower = lower.slice(baseStart);

  // Fast exact / prefix / substring bonuses on basename and full path
  if (baseLower === q) return 10_000 - candidate.length;
  if (lower === q) return 9_800 - candidate.length;

  let baseScore = 0;
  const baseIdx = baseLower.indexOf(q);
  if (baseIdx === 0) {
    baseScore = 8_000 - candidate.length;
  } else if (baseIdx > 0) {
    baseScore = (isWordBoundary(candidate, baseStart + baseIdx) ? 6_800 : 6_000) - baseIdx * 8 - candidate.length;
  } else {
    const fullIdx = lower.indexOf(q);
    if (fullIdx >= 0) {
      baseScore = (isWordBoundary(candidate, fullIdx) ? 5_200 : 4_600) - fullIdx * 4 - candidate.length;
    }
  }

  if (baseScore > 0) return baseScore;

  // Subsequence fuzzy match (greedy forward scan with boundary & consecutive bonuses)
  let qi = 0;
  let score = 1_000;
  let consecutive = 0;
  let lastMatch = -2;
  let matchedInBase = 0;

  for (let ci = 0; ci < lower.length && qi < q.length; ci += 1) {
    if (lower.charCodeAt(ci) !== q.charCodeAt(qi)) continue;
    if (ci === lastMatch + 1) {
      consecutive += 1;
      score += 40 + consecutive * 12;
    } else {
      consecutive = 0;
      if (lastMatch >= 0) {
        score -= Math.min(20, ci - lastMatch - 1);
      }
    }
    if (isWordBoundary(candidate, ci)) {
      score += 36;
    }
    if (ci >= baseStart) {
      matchedInBase += 1;
      score += 24;
    }
    lastMatch = ci;
    qi += 1;
  }

  if (qi < q.length) return null;
  if (matchedInBase === q.length) score += 260;
  return score - candidate.length;
}

export interface FuzzyFilterFilesOptions {
  readonly limit?: number;
  readonly modifiedPaths?: ReadonlySet<string> | readonly string[];
  readonly recentPaths?: readonly string[];
}

export interface FuzzyFilterFilesResult {
  readonly files: readonly string[];
  readonly total: number;
}

function toPathSet(input: ReadonlySet<string> | readonly string[] | undefined): ReadonlySet<string> {
  if (!input) return new Set();
  if (input instanceof Set) return input;
  return new Set(input);
}

/**
 * Filters & ranks workspace file paths in <1ms on the client, boosting currently modified
 * Git diff files and recently opened files while keeping deterministic tie-breaking.
 */
export function fuzzyFilterFiles(
  files: readonly string[],
  query: string,
  options: FuzzyFilterFilesOptions = {},
): FuzzyFilterFilesResult {
  const limit = Math.max(1, Math.floor(options.limit ?? 40));
  const modifiedSet = toPathSet(options.modifiedPaths);
  const recentRank = new Map<string, number>();
  const recents = options.recentPaths ?? [];
  for (let i = 0; i < recents.length; i += 1) {
    const p = recents[i];
    if (p && !recentRank.has(p)) recentRank.set(p, recents.length - i);
  }

  const trimmedQuery = query.trim();
  const scored: { path: string; score: number }[] = [];

  for (const file of files) {
    const matchScore = scoreFuzzyFileMatch(file, trimmedQuery);
    if (matchScore === null) continue;
    let boost = 0;
    if (modifiedSet.has(file)) boost += trimmedQuery ? 320 : 2_000;
    const recency = recentRank.get(file);
    if (recency !== undefined) boost += (trimmedQuery ? 180 : 1_000) + recency * 20;
    scored.push({ path: file, score: matchScore + boost });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.path.localeCompare(b.path);
  });

  return {
    files: scored.slice(0, limit).map((item) => item.path),
    total: scored.length,
  };
}
