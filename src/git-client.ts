import { DEFAULT_LONG_TIMEOUT_MS, getJson, type HttpRequestOptions, postJson } from "./http-client";

export type ThreadIsolation = "shared" | "worktree" | "scratch";
export type ThreadKind = "forge" | "pty";

export interface ThreadMeta {
  sessionId: string;
  kind?: ThreadKind;
  title?: string;
  preset?: string;
  machine?: string;
  archived?: boolean;
  pinned?: boolean;
  isolation: ThreadIsolation;
  workspace: string;
  repoRoot?: string;
  worktreePath?: string;
  branch?: string;
  baseRevision?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface GitRepoInfo {
  path: string;
  isGitRepo: boolean;
  repoRoot?: string;
  head?: string;
  branch?: string;
  branches: readonly string[];
  dirtyCount: number;
  worktrees: readonly { path: string; head?: string; branch?: string }[];
}

export interface GitWorktreeCreated {
  worktreePath: string;
  workspacePath: string;
  repoRoot: string;
  branch: string;
  baseRevision: string;
}

export interface GitStatusInfo {
  path: string;
  repoRoot?: string;
  isGitRepo: boolean;
  head?: string;
  branch?: string;
  upstream?: string;
  ahead: number;
  behind: number;
  staged: readonly { path: string; status: string }[];
  unstaged: readonly { path: string; status: string }[];
  untracked: readonly string[];
  totalChanged: number;
}

export interface GitDiffFile {
  path: string;
  kind: "created" | "modified" | "deleted";
  added: number;
  removed: number;
  patch?: string;
  staged?: boolean;
  unstaged?: boolean;
  untracked?: boolean;
}

export interface GitDiffResult {
  isGitRepo: boolean;
  branch?: string;
  includePatch?: boolean;
  files: readonly GitDiffFile[];
  totalAdded: number;
  totalRemoved: number;
}

export interface FleetMetaSnapshot {
  threads: Record<string, ThreadMeta>;
  settled: Record<string, string>;
  snoozed: Record<string, number>;
  allowedWorkspaces: readonly string[];
  cursor?: number;
}

export async function fleetGetMetaFull(): Promise<FleetMetaSnapshot> {
  const data = await getJson<{
    threads?: Record<string, ThreadMeta>;
    settled?: Record<string, string>;
    snoozed?: Record<string, number>;
    allowedWorkspaces?: string[];
    cursor?: number;
  }>("/api/fleet/meta");
  return {
    threads: data.threads ?? {},
    settled: data.settled ?? {},
    snoozed: data.snoozed ?? {},
    allowedWorkspaces: Array.isArray(data.allowedWorkspaces) ? data.allowedWorkspaces : [],
    cursor: typeof data.cursor === "number" ? data.cursor : undefined,
  };
}

export async function fleetGetMeta(): Promise<Record<string, ThreadMeta>> {
  const full = await fleetGetMetaFull();
  return full.threads;
}

export async function fleetPatchState(input: {
  settled?: Record<string, string>;
  snoozed?: Record<string, number>;
  removeSettled?: readonly string[];
  removeSnoozed?: readonly string[];
}): Promise<void> {
  await postJson("/api/fleet/state/patch", input as Record<string, unknown>);
}

export async function fleetUpsertThreadMeta(meta: ThreadMeta): Promise<ThreadMeta> {
  const data = await postJson<{ thread: ThreadMeta }>("/api/fleet/threads/meta", { ...meta });
  return data.thread;
}

export async function fleetDeleteThreadMeta(sessionId: string): Promise<void> {
  await postJson("/api/fleet/threads/delete", { sessionId });
}

export async function gitRepoInfo(path?: string, options?: HttpRequestOptions): Promise<GitRepoInfo> {
  return postJson<GitRepoInfo>("/api/git/repo-info", path ? { path } : {}, options);
}

export async function gitCreateWorktree(
  input: {
    repoPath: string;
    branchName?: string;
    baseRef?: string;
    slug?: string;
  },
  options?: HttpRequestOptions,
): Promise<GitWorktreeCreated> {
  return postJson<GitWorktreeCreated>("/api/git/worktrees/create", input, {
    timeoutMs: DEFAULT_LONG_TIMEOUT_MS,
    ...options,
  });
}

export async function gitRemoveWorktree(
  input: {
    worktreePath: string;
    repoRoot?: string;
  },
  options?: HttpRequestOptions,
): Promise<{ removed: boolean; path: string }> {
  return postJson("/api/git/worktrees/remove", input, {
    timeoutMs: DEFAULT_LONG_TIMEOUT_MS,
    ...options,
  });
}

export async function gitCreateScratch(slug?: string): Promise<{ path: string }> {
  return postJson("/api/git/scratch/create", slug ? { slug } : {});
}

export async function gitStatus(path: string, options?: HttpRequestOptions): Promise<GitStatusInfo> {
  return postJson<GitStatusInfo>("/api/git/status", { path }, options);
}

export async function gitDiff(
  input: {
    path: string;
    mode?: "working" | "staged" | "branch";
    baseRef?: string;
    includePatch?: boolean;
  },
  options?: HttpRequestOptions,
): Promise<GitDiffResult> {
  return postJson<GitDiffResult>("/api/git/diff", input, options);
}

export async function gitCheckout(
  input: {
    path: string;
    branch: string;
    activeSessionIds?: readonly string[];
    force?: boolean;
  },
  options?: HttpRequestOptions,
): Promise<GitStatusInfo> {
  return postJson<GitStatusInfo>("/api/git/checkout", input, options);
}

export interface GitCommitEntry {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  relativeDate: string;
}

export async function gitLog(
  path: string,
  limit = 15,
  options?: HttpRequestOptions,
): Promise<{ isGitRepo: boolean; commits: readonly GitCommitEntry[] }> {
  return postJson("/api/git/log", { path, limit }, options);
}

export async function gitCommitDiff(
  path: string,
  hash: string,
  options?: HttpRequestOptions,
): Promise<{ hash: string; patch: string }> {
  return postJson("/api/git/commit-diff", { path, hash }, options);
}

export async function gitCommit(
  input: {
    path: string;
    message: string;
    stageAll?: boolean;
    paths?: readonly string[];
  },
  options?: HttpRequestOptions,
): Promise<{ commitHash: string; summary: string }> {
  return postJson("/api/git/commit", input, {
    timeoutMs: DEFAULT_LONG_TIMEOUT_MS,
    ...options,
  });
}

export async function gitPush(
  input: {
    path: string;
    remote?: string;
  },
  options?: HttpRequestOptions,
): Promise<{ branch: string; remote: string; output: string }> {
  return postJson("/api/git/push", input, {
    timeoutMs: DEFAULT_LONG_TIMEOUT_MS,
    ...options,
  });
}

export async function gitCreatePr(
  input: {
    path: string;
    title: string;
    body?: string;
    base?: string;
    draft?: boolean;
  },
  options?: HttpRequestOptions,
): Promise<{ url: string; output: string }> {
  return postJson("/api/git/pr", input, {
    timeoutMs: DEFAULT_LONG_TIMEOUT_MS,
    ...options,
  });
}

export async function gitDiscardFile(
  input: {
    path: string;
    filePath: string;
    force?: boolean;
  },
  options?: HttpRequestOptions,
): Promise<GitStatusInfo> {
  return postJson<GitStatusInfo>("/api/git/discard", input, options);
}

export async function gatewayListFiles(input: {
  rootPath: string;
  dirPath?: string;
}): Promise<{
  workspace: string;
  path: string;
  parentPath: string | null;
  entries: readonly { name: string; path: string; kind: "file" | "directory" }[];
  truncated: boolean;
}> {
  return postJson("/api/git/files/list", input);
}

export interface ProjectScript {
  name: string;
  command: string;
  argv?: readonly string[];
  detail?: string;
  source: "package.json" | "Makefile";
}

export interface PullRequestStatus {
  hasPr: boolean;
  number?: number;
  title?: string;
  url?: string;
  state?: string;
  isDraft?: boolean;
  headRefName?: string;
  baseRefName?: string;
  mergeable?: string;
  checks?: { total: number; passed: number; failed: number; pending: number };
}

export interface GitThreadSummary {
  branch?: string;
  ahead: number;
  behind: number;
  changedFiles: number;
  added: number;
  removed: number;
}

export async function gitCreateBranch(
  input: {
    path: string;
    branch: string;
    activeSessionIds?: readonly string[];
    force?: boolean;
  },
  options?: HttpRequestOptions,
): Promise<GitStatusInfo> {
  return postJson<GitStatusInfo>("/api/git/branch/create", input, options);
}

export async function gitPull(
  path: string,
  force?: boolean,
  options?: HttpRequestOptions,
): Promise<{ output: string; status: GitStatusInfo }> {
  return postJson("/api/git/pull", force ? { path, force: true } : { path }, {
    timeoutMs: DEFAULT_LONG_TIMEOUT_MS,
    ...options,
  });
}

export async function gitStash(
  input: {
    path: string;
    action: "push" | "pop" | "list";
    message?: string;
    force?: boolean;
  },
  options?: HttpRequestOptions,
): Promise<{ ok: boolean; output?: string; entries?: readonly string[]; status?: GitStatusInfo }> {
  return postJson("/api/git/stash", input, options);
}

export async function gitPrStatus(path: string, options?: HttpRequestOptions): Promise<PullRequestStatus> {
  return postJson<PullRequestStatus>("/api/git/pr/status", { path }, {
    timeoutMs: DEFAULT_LONG_TIMEOUT_MS,
    ...options,
  });
}

export async function gatewaySearchFiles(
  input: {
    rootPath: string;
    query?: string;
    limit?: number;
  },
  options?: HttpRequestOptions,
): Promise<{
  rootPath: string;
  files: readonly string[];
  total: number;
  indexVersion?: string | number;
  truncated?: boolean;
}> {
  return postJson("/api/git/files/search", input, options);
}

export async function gatewayWriteFile(
  input: {
    rootPath: string;
    filePath: string;
    content: string;
  },
  options?: HttpRequestOptions,
): Promise<{ path: string; sizeBytes: number }> {
  return postJson("/api/git/files/write", input, options);
}

export async function gitDiscoverScripts(
  path: string,
  options?: HttpRequestOptions,
): Promise<{
  path: string;
  runner: string;
  scripts: readonly ProjectScript[];
}> {
  return postJson("/api/git/scripts", { path }, options);
}

export async function gitSummaryBatch(
  paths: readonly string[],
  options?: HttpRequestOptions,
): Promise<Record<string, GitThreadSummary>> {
  const res = await postJson<{ summaries?: Record<string, GitThreadSummary> }>(
    "/api/git/summary-batch",
    { paths },
    options,
  );
  return res.summaries ?? {};
}

export async function gatewayReadFile(
  input: {
    rootPath: string;
    filePath: string;
  },
  options?: HttpRequestOptions,
): Promise<{ path: string; content: string; binary: boolean; truncated: boolean; sizeBytes: number }> {
  return postJson("/api/git/files/read", input, options);
}

export async function fleetAllowWorkspace(path: string): Promise<{ ok: boolean; path?: string }> {
  return postJson("/api/fleet/workspaces/allow", { path });
}
