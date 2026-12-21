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

interface PreparedFileEntry {
  readonly path: string;
  readonly lower: string;
  readonly baseStart: number;
  readonly baseLower: string;
}

interface ScoredFileMatch {
  readonly path: string;
  readonly score: number;
}

const preparedFileIndexCache = new WeakMap<readonly string[], readonly PreparedFileEntry[]>();

function prepareFileEntry(path: string): PreparedFileEntry {
  const lower = path.toLowerCase();
  const baseStart = basenameStartIndex(path);
  return {
    path,
    lower,
    baseStart,
    baseLower: lower.slice(baseStart),
  };
}

function getPreparedFiles(files: readonly string[]): readonly PreparedFileEntry[] {
  const cached = preparedFileIndexCache.get(files);
  if (cached && cached.length === files.length) {
    return cached;
  }
  const prepared = new Array<PreparedFileEntry>(files.length);
  for (let i = 0; i < files.length; i += 1) {
    prepared[i] = prepareFileEntry(files[i]!);
  }
  preparedFileIndexCache.set(files, prepared);
  return prepared;
}

function scorePreparedFileMatch(entry: PreparedFileEntry, normalizedQuery: string): number | null {
  if (!normalizedQuery) return 0;
  const { path: candidate, lower, baseStart, baseLower } = entry;

  // Fast exact / prefix / substring bonuses on basename and full path
  if (baseLower === normalizedQuery) return 10_000 - candidate.length;
  if (lower === normalizedQuery) return 9_800 - candidate.length;

  let baseScore = 0;
  const baseIdx = baseLower.indexOf(normalizedQuery);
  if (baseIdx === 0) {
    baseScore = 8_000 - candidate.length;
  } else if (baseIdx > 0) {
    baseScore = (isWordBoundary(candidate, baseStart + baseIdx) ? 6_800 : 6_000) - baseIdx * 8 - candidate.length;
  } else {
    const fullIdx = lower.indexOf(normalizedQuery);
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

  for (let ci = 0; ci < lower.length && qi < normalizedQuery.length; ci += 1) {
    if (lower.charCodeAt(ci) !== normalizedQuery.charCodeAt(qi)) continue;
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

  if (qi < normalizedQuery.length) return null;
  if (matchedInBase === normalizedQuery.length) score += 260;
  return score - candidate.length;
}

/**
 * Fast, deterministic subsequence + contiguous/boundary/basename fuzzy scorer.
 * Returns null when query does not match candidate; higher score means better match.
 */
export function scoreFuzzyFileMatch(candidate: string, rawQuery: string): number | null {
  const normalizedQuery = rawQuery.trim().toLowerCase();
  if (!normalizedQuery) return 0;
  return scorePreparedFileMatch(prepareFileEntry(candidate), normalizedQuery);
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

function toPathSet(input: ReadonlySet<string> | readonly string[] | undefined): ReadonlySet<string> | null {
  if (!input) return null;
  if (input instanceof Set) return input.size > 0 ? input : null;
  return input.length > 0 ? new Set(input) : null;
}

function compareScoredFileMatches(a: ScoredFileMatch, b: ScoredFileMatch): number {
  if (b.score !== a.score) return b.score - a.score;
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

function siftUpWorst(heap: ScoredFileMatch[], index: number): void {
  let i = index;
  const item = heap[i]!;
  while (i > 0) {
    const parent = (i - 1) >> 1;
    const parentItem = heap[parent]!;
    if (compareScoredFileMatches(item, parentItem) <= 0) break;
    heap[i] = parentItem;
    i = parent;
  }
  heap[i] = item;
}

function siftDownWorst(heap: ScoredFileMatch[], index: number): void {
  const len = heap.length;
  let i = index;
  const item = heap[i]!;
  while (true) {
    const left = (i << 1) + 1;
    if (left >= len) break;
    const right = left + 1;
    let worstChild = left;
    if (right < len && compareScoredFileMatches(heap[right]!, heap[left]!) > 0) {
      worstChild = right;
    }
    if (compareScoredFileMatches(heap[worstChild]!, item) <= 0) break;
    heap[i] = heap[worstChild]!;
    i = worstChild;
  }
  heap[i] = item;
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
  const recents = options.recentPaths;
  let recentRank: Map<string, number> | null = null;
  if (recents && recents.length > 0) {
    recentRank = new Map<string, number>();
    for (let i = 0; i < recents.length; i += 1) {
      const p = recents[i];
      if (p && !recentRank.has(p)) recentRank.set(p, recents.length - i);
    }
    if (recentRank.size === 0) recentRank = null;
  }

  const normalizedQuery = query.trim().toLowerCase();
  const hasQuery = normalizedQuery.length > 0;
  const modifiedBoost = hasQuery ? 320 : 2_000;
  const recentBaseBoost = hasQuery ? 180 : 1_000;

  const prepared = getPreparedFiles(files);
  const topMatches: ScoredFileMatch[] = [];
  let total = 0;

  for (let i = 0; i < prepared.length; i += 1) {
    const entry = prepared[i]!;
    const matchScore = scorePreparedFileMatch(entry, normalizedQuery);
    if (matchScore === null) continue;
    total += 1;

    let score = matchScore;
    if (modifiedSet !== null && modifiedSet.has(entry.path)) {
      score += modifiedBoost;
    }
    if (recentRank !== null) {
      const recency = recentRank.get(entry.path);
      if (recency !== undefined) {
        score += recentBaseBoost + recency * 20;
      }
    }

    if (topMatches.length < limit) {
      topMatches.push({ path: entry.path, score });
      siftUpWorst(topMatches, topMatches.length - 1);
    } else {
      const worst = topMatches[0]!;
      if (score > worst.score || (score === worst.score && entry.path < worst.path)) {
        topMatches[0] = { path: entry.path, score };
        siftDownWorst(topMatches, 0);
      }
    }
  }

  topMatches.sort(compareScoredFileMatches);

  const resultFiles = new Array<string>(topMatches.length);
  for (let i = 0; i < topMatches.length; i += 1) {
    resultFiles[i] = topMatches[i]!.path;
  }

  return {
    files: resultFiles,
    total,
  };
}
