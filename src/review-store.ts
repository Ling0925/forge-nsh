import { batch, signal, untracked } from "nsh";
import { computed } from "nsh";
import { AlertDialog } from "nsh/base";
import {
  createFileIndexCache,
  DEFAULT_FILE_INDEX_LIMIT,
  fuzzyFilterFiles,
  getCachedFileIndex,
  invalidateFileIndex,
  isFileIndexFresh,
  setCachedFileIndex,
} from "./file-search";
import { errorText } from "./format";
import {
  canCoalesceGitRefresh,
  type GitActionKind,
  isGitRefreshFresh,
  resolveGitCommitScope,
  resolveGitRefreshSettlement,
  shouldRequestDiffPatch,
} from "./header-model";
import { HttpStatusError, isAbortError } from "./http-client";
import {
  gatewayListFiles,
  gatewayReadFile,
  gatewaySearchFiles,
  gatewayWriteFile,
  gitCheckout,
  gitCommit,
  gitCommitDiff,
  type GitCommitEntry,
  gitCreateBranch,
  gitCreatePr,
  gitDiff,
  type GitDiffResult,
  gitDiscardFile,
  gitDiscoverScripts,
  gitLog,
  gitPrStatus,
  gitPull,
  gitPush,
  gitRemoveWorktree,
  gitRepoInfo,
  type GitRepoInfo,
  gitStash,
  gitStatus,
  type GitStatusInfo,
  gitSummaryBatch,
  type GitThreadSummary,
  type ProjectScript,
  type PullRequestStatus,
} from "./git-client";
import { focusPane, setStageMode, stageMode } from "./pty-store";
import { showToast } from "./toast";
import type {
  CheckpointDto,
  ProjectContextDto,
  SessionDiagnosticsDto,
  UsageStatsDto,
  WorkspaceDirectoryListingDto,
  WorkspaceFileEntryDto,
  WorkspaceFilePreviewDto,
} from "./protocol";
import {
  activeSessionId,
  activeSnapshot,
  activeThreadMeta,
  activeWorkingSessionIds,
  client,
  composerText,
  connectInfo,
  connectionState,
  insertTextIntoComposer,
  inspectorOpen,
  isPtyThread,
  lastError,
  openReview,
  refreshSession,
  reviewTab,
  selectSession,
  workspace,
} from "./store";

export type DiffLayoutMode = "unified" | "split";
export type ChangesSourceMode = "working" | "branch" | "checkpoints" | "history";

export const diffLayoutMode = signal<DiffLayoutMode>("unified");
export const changesSourceMode = signal<ChangesSourceMode>("working");
export const selectedDiffPath = signal<string | undefined>();
export const selectedStagePaths = signal<readonly string[]>([]);

export const gitStatusData = signal<GitStatusInfo | undefined>();
export const gitRepoData = signal<GitRepoInfo | undefined>();
export const gitDiffData = signal<GitDiffResult | undefined>();
export const gitDiffPatchesLoaded = signal<boolean>(false);
export const gitDiffError = signal<string | undefined>();
export const gitCommitsData = signal<readonly GitCommitEntry[]>([]);
export const selectedCommitHash = signal<string | undefined>();
export const selectedCommitPatch = signal<string>("");
export const prStatusData = signal<PullRequestStatus | undefined>();
export const stashEntries = signal<readonly string[]>([]);
export const projectScriptsData = signal<readonly ProjectScript[]>([]);
export const gitThreadSummaries = signal<Record<string, GitThreadSummary>>({});
export const gitLoading = signal(false);
export const commitDiffLoading = signal(false);
export const activeGitAction = signal<GitActionKind | null>(null);
export const gitActionBusy = computed(() => activeGitAction() !== null);
export const gitActionMessage = signal<string | undefined>();
export const gitActionError = signal<string | undefined>();
export const lastCreatedPrUrl = signal<string | undefined>();

export const checkpoints = signal<readonly CheckpointDto[]>([]);
export const checkpointsLoading = signal(false);
export const selectedCheckpointId = signal<string | undefined>();
export const checkpointDiffText = signal<string>("");
export const checkpointBusy = signal(false);

export const fileEntriesByDir = signal<Record<string, readonly WorkspaceFileEntryDto[]>>({});
export const fileRootPath = signal<string>("");
export const fileWorkspaceRoot = signal<string>("");
export const fileExpandedDirs = signal<readonly string[]>([]);
export const selectedFilePath = signal<string | undefined>();
export const filePreview = signal<WorkspaceFilePreviewDto | undefined>();
export const fileEditing = signal(false);
export const fileEditDraft = signal("");
export const fileEditorDirty = computed(() =>
  fileEditing() && filePreview() !== undefined && fileEditDraft() !== (filePreview()?.content ?? "")
);
export const pendingJumpLine = signal<number | undefined>();
export const recentOpenedFiles = signal<readonly string[]>([]);
export const filesLoading = signal(false);

export const usageStats = signal<UsageStatsDto | undefined>();
export const usageLoading = signal(false);
export const projectContextData = signal<ProjectContextDto | undefined>();
export const diagnosticsData = signal<SessionDiagnosticsDto | undefined>();

function activeCheckoutPath(): string | undefined {
  const meta = activeThreadMeta();
  if (meta?.isolation === "scratch") return undefined;
  return (
    activeSnapshot()?.workspace ||
    meta?.worktreePath ||
    meta?.workspace ||
    workspace() ||
    connectInfo()?.workspace ||
    undefined
  );
}

interface WorkspaceGitCacheEntry {
  gitStatus?: GitStatusInfo;
  gitRepo?: GitRepoInfo;
  gitDiff?: GitDiffResult;
  gitDiffMode?: "working" | "branch";
  gitDiffPatchesLoaded?: boolean;
  gitDiffError?: string;
  gitCommits: readonly GitCommitEntry[];
  prStatus?: PullRequestStatus;
  stashEntries: readonly string[];
  projectScripts: readonly ProjectScript[];
}

const MAX_GIT_SWR_WORKSPACES = 8;
const gitSwrCache = new Map<string, WorkspaceGitCacheEntry>();
let fileIndexCache = createFileIndexCache();
const fileIndexInFlight = new Map<string, Promise<void>>();

function readGitSwr(path: string | undefined): WorkspaceGitCacheEntry | undefined {
  if (!path) return undefined;
  return gitSwrCache.get(path);
}

function writeGitSwr(path: string, patch: Partial<WorkspaceGitCacheEntry>): void {
  const existing = gitSwrCache.get(path) ?? {
    gitCommits: [],
    stashEntries: [],
    projectScripts: [],
  };
  gitSwrCache.delete(path);
  gitSwrCache.set(path, { ...existing, ...patch });
  while (gitSwrCache.size > MAX_GIT_SWR_WORKSPACES) {
    const oldest = gitSwrCache.keys().next().value;
    if (oldest === undefined) break;
    gitSwrCache.delete(oldest);
  }
}

export function invalidateWorkspaceFileIndex(rootPath?: string): void {
  fileIndexCache = invalidateFileIndex(fileIndexCache, rootPath);
}

interface InFlightGitRefresh {
  readonly key: string;
  readonly includePatch: boolean;
  wantHeavy: boolean;
  promise: Promise<void>;
}

let gitRefreshSeq = 0;
let gitRefreshAbort: AbortController | undefined;
let inFlightGitRefresh: InFlightGitRefresh | undefined;
let summaryBatchSeq = 0;
const filesListSeqByDir = new Map<string, number>();
let filesListEpoch = 0;
let filesLoadingCount = 0;
let filePreviewSeq = 0;
let checkpointDiffSeq = 0;

function normalizeRootPath(path: string | undefined): string {
  const trimmed = path?.trim() ?? "";
  if (!trimmed || trimmed === ".") return "";
  if (trimmed === "/") return "/";
  return trimmed.replace(/\/+$/, "");
}

function beginFilesLoading(): void {
  filesLoadingCount += 1;
  if (filesLoadingCount === 1) filesLoading.set(true);
}

function endFilesLoading(): void {
  filesLoadingCount = Math.max(0, filesLoadingCount - 1);
  if (filesLoadingCount === 0) filesLoading.set(false);
}

const prStatusCache = new Map<string, { value: PullRequestStatus; fetchedAt: number }>();
const scriptsCache = new Map<string, { value: readonly ProjectScript[]; fetchedAt: number }>();
const PR_CACHE_TTL_MS = 45_000;
const SCRIPTS_CACHE_TTL_MS = 60_000;

const USAGE_STATS_TTL_MS = 60_000;
const MAX_USAGE_STATS_CACHE_ENTRIES = 8;
const usageStatsCache = new Map<string, { value: UsageStatsDto; fetchedAt: number }>();
let usageStatsSeq = 0;
let usageStatsInFlight: { readonly key: string; readonly seq: number; readonly promise: Promise<void> } | undefined;

const CONTEXT_DIAGNOSTICS_TTL_MS = 30_000;
const MAX_CONTEXT_DIAGNOSTICS_CACHE_ENTRIES = 8;
const contextDiagnosticsCache = new Map<
  string,
  { context: ProjectContextDto | undefined; diagnostics: SessionDiagnosticsDto | undefined; fetchedAt: number }
>();
let contextDiagnosticsSeq = 0;
let contextDiagnosticsInFlight:
  | { readonly sessionId: string; readonly seq: number; readonly promise: Promise<void> }
  | undefined;

function writeUsageStatsCache(key: string, value: UsageStatsDto): void {
  usageStatsCache.delete(key);
  usageStatsCache.set(key, { value, fetchedAt: Date.now() });
  while (usageStatsCache.size > MAX_USAGE_STATS_CACHE_ENTRIES) {
    const oldest = usageStatsCache.keys().next().value;
    if (oldest === undefined) break;
    usageStatsCache.delete(oldest);
  }
}

function writeContextDiagnosticsCache(
  sessionId: string,
  context: ProjectContextDto | undefined,
  diagnostics: SessionDiagnosticsDto | undefined,
): void {
  contextDiagnosticsCache.delete(sessionId);
  contextDiagnosticsCache.set(sessionId, { context, diagnostics, fetchedAt: Date.now() });
  while (contextDiagnosticsCache.size > MAX_CONTEXT_DIAGNOSTICS_CACHE_ENTRIES) {
    const oldest = contextDiagnosticsCache.keys().next().value;
    if (oldest === undefined) break;
    contextDiagnosticsCache.delete(oldest);
  }
}

function handleGitActionError(
  error: unknown,
  onForce?: () => void,
): string {
  const message = errorText(error);
  gitActionError.set(message);
  if (error instanceof HttpStatusError && error.status === 409 && error.conflict) {
    const conflict = error.conflict;
    const conflictTitle = typeof conflict.title === "string" && conflict.title.trim() ? conflict.title.trim() : undefined;
    const summary = conflictTitle ? `${message}（${conflictTitle}）` : message;
    if (typeof conflict.sessionId === "string" && conflict.sessionId) {
      const targetSessionId = conflict.sessionId;
      showToast(summary, {
        tone: "danger",
        durationMs: 7000,
        actionLabel: "跳转冲突会话",
        onAction: () => void selectSession(targetSessionId),
      });
      return message;
    }
    if (typeof conflict.paneId === "string" && conflict.paneId) {
      const targetPaneId = conflict.paneId;
      showToast(summary, {
        tone: "danger",
        durationMs: 7000,
        actionLabel: "跳转冲突会话",
        onAction: () => focusPane(targetPaneId, "terminal"),
      });
      return message;
    }
    if (onForce) {
      showToast(summary, {
        tone: "danger",
        durationMs: 7000,
        actionLabel: "强制执行",
        onAction: onForce,
      });
      return message;
    }
  }
  showToast(message, { tone: "danger" });
  return message;
}

export async function refreshGitForActive(options?: {
  forceNetwork?: boolean;
  includeDeferred?: boolean;
  fresh?: boolean;
  includePatch?: boolean;
}): Promise<void> {
  const ctx = untracked(() => {
    const path = activeCheckoutPath();
    const sessionId = activeSessionId() ?? "";
    const online = connectionState() === "online";
    const pty = Boolean(sessionId && isPtyThread(sessionId));
    const sourceMode = changesSourceMode();
    const mode: "working" | "branch" = sourceMode === "branch" ? "branch" : "working";
    const baseRef = activeThreadMeta()?.baseRevision || activeSnapshot()?.agentWorktree?.baseRevision;
    const open = inspectorOpen();
    const wantHeavy = Boolean(open || options?.includeDeferred || options?.forceNetwork);
    const includePatch = shouldRequestDiffPatch({
      inspectorOpen: open,
      reviewTab: reviewTab(),
      changesSourceMode: sourceMode,
      includePatch: options?.includePatch,
    });
    const hasStatus = Boolean(gitStatusData());
    return { path, sessionId, online, pty, mode, baseRef, wantHeavy, includePatch, hasStatus };
  });

  const { path, sessionId, online, pty, mode, baseRef } = ctx;
  const bypassCoalesce = Boolean(options?.forceNetwork || options?.fresh);

  if (!path || (sessionId && !pty && !online)) {
    gitRefreshSeq += 1;
    if (gitRefreshAbort) {
      gitRefreshAbort.abort();
      gitRefreshAbort = undefined;
    }
    inFlightGitRefresh = undefined;
    untracked(() => {
      batch(() => {
        gitStatusData.set(undefined);
        gitRepoData.set(undefined);
        gitDiffData.set(undefined);
        gitDiffPatchesLoaded.set(false);
        gitDiffError.set(undefined);
        gitLoading.set(false);
      });
    });
    return;
  }

  const reqKey = `${sessionId}\0${path}\0${mode}\0${baseRef ?? ""}`;
  if (
    canCoalesceGitRefresh({
      bypassCoalesce,
      inFlightKey: inFlightGitRefresh?.key,
      reqKey,
      wantPatch: ctx.includePatch,
      inFlightIncludePatch: Boolean(inFlightGitRefresh?.includePatch),
    }) &&
    inFlightGitRefresh
  ) {
    if (ctx.wantHeavy) inFlightGitRefresh.wantHeavy = true;
    return inFlightGitRefresh.promise;
  }

  const seq = ++gitRefreshSeq;
  if (gitRefreshAbort) {
    gitRefreshAbort.abort();
    gitRefreshAbort = undefined;
  }

  const controller = new AbortController();
  gitRefreshAbort = controller;
  const reqOpts = { signal: controller.signal };

  const isFresh = () =>
    untracked(() =>
      isGitRefreshFresh({
        seq,
        currentSeq: gitRefreshSeq,
        sessionId,
        currentSessionId: activeSessionId() ?? "",
        checkoutPath: path,
        currentCheckoutPath: activeCheckoutPath(),
      }),
    );

  // Hydrate immediately from workspace SWR cache if current signals are empty.
  const cached = readGitSwr(path);
  if (cached && !ctx.hasStatus) {
    untracked(() => {
      batch(() => {
        if (cached.gitStatus) gitStatusData.set(cached.gitStatus);
        if (cached.gitRepo) gitRepoData.set(cached.gitRepo);
        if (cached.gitDiffMode === mode && cached.gitDiff) {
          gitDiffData.set(cached.gitDiff);
          gitDiffPatchesLoaded.set(Boolean(cached.gitDiffPatchesLoaded));
        }
        if (cached.gitCommits.length > 0) gitCommitsData.set(cached.gitCommits);
        if (cached.prStatus) prStatusData.set(cached.prStatus);
        if (cached.stashEntries.length > 0) stashEntries.set(cached.stashEntries);
        if (cached.projectScripts.length > 0) projectScriptsData.set(cached.projectScripts);
      });
    });
  }

  gitLoading.set(true);

  const inFlightEntry: InFlightGitRefresh = {
    key: reqKey,
    includePatch: ctx.includePatch,
    wantHeavy: ctx.wantHeavy,
    promise: undefined as unknown as Promise<void>,
  };

  const run = (async () => {
    // Tier 1 (fast): status + diff settle and render immediately without waiting for slow PR/log calls.
    try {
      const [statusRes, diffRes] = await Promise.allSettled([
        gitStatus(path, reqOpts),
        gitDiff(
          {
            path,
            mode,
            ...(mode === "branch" && baseRef ? { baseRef } : {}),
            includePatch: ctx.includePatch,
          },
          reqOpts,
        ),
      ]);
      if (!isFresh()) return;

      const fastResolved = untracked(() =>
        resolveGitRefreshSettlement({
          status: statusRes,
          repo: { status: "rejected" },
          diff: diffRes,
          log: { status: "rejected" },
          pr: { status: "rejected" },
          stash: { status: "rejected" },
          scripts: { status: "rejected" },
          currentStatus: gitStatusData(),
          currentSelectedPaths: selectedStagePaths(),
          mode,
        }),
      );
      const patchesLoaded = Boolean(
        fastResolved.gitDiff && ctx.includePatch && fastResolved.gitDiff.includePatch !== false,
      );
      writeGitSwr(path, {
        ...(fastResolved.gitStatus !== undefined ? { gitStatus: fastResolved.gitStatus } : {}),
        gitDiff: fastResolved.gitDiff,
        gitDiffMode: mode,
        gitDiffPatchesLoaded: patchesLoaded,
        gitDiffError: fastResolved.gitDiffError,
      });
      untracked(() => {
        batch(() => {
          if (fastResolved.gitStatus !== undefined) gitStatusData.set(fastResolved.gitStatus);
          gitDiffData.set(fastResolved.gitDiff);
          gitDiffPatchesLoaded.set(patchesLoaded);
          gitDiffError.set(fastResolved.gitDiffError);
          selectedStagePaths.set(fastResolved.selectedStagePaths);
        });
      });
    } catch (error) {
      if (isAbortError(error)) return;
    } finally {
      if (inFlightGitRefresh === inFlightEntry) inFlightGitRefresh = undefined;
      if (seq === gitRefreshSeq) gitLoading.set(false);
    }

    if (!isFresh()) return;

    // Tier 2 (deferred): settle independently so slow gh pr / log never blocks branch or diff UI.
    const wantHeavy = Boolean(inFlightEntry.wantHeavy || untracked(() => inspectorOpen()));
    const wantRepo = wantHeavy || !readGitSwr(path)?.gitRepo;

    if (wantRepo) {
      void gitRepoInfo(path, reqOpts)
        .then((repo) => {
          if (!isFresh()) return;
          writeGitSwr(path, { gitRepo: repo });
          gitRepoData.set(repo);
        })
        .catch(() => {});
    }

    if (!wantHeavy) return;

    const now = Date.now();
    const cachedPr = !options?.forceNetwork ? prStatusCache.get(path) : undefined;
    const cachedScripts = !options?.forceNetwork ? scriptsCache.get(path) : undefined;

    void gitLog(path, 15, reqOpts)
      .then((logRes) => {
        if (!isFresh()) return;
        writeGitSwr(path, { gitCommits: logRes.commits });
        gitCommitsData.set(logRes.commits);
      })
      .catch(() => {});

    void gitStash({ path, action: "list" }, reqOpts)
      .then((stashRes) => {
        if (!isFresh()) return;
        const entries = stashRes.entries ?? [];
        writeGitSwr(path, { stashEntries: entries });
        stashEntries.set(entries);
      })
      .catch(() => {});

    const prPromise = cachedPr && now - cachedPr.fetchedAt < PR_CACHE_TTL_MS
      ? Promise.resolve(cachedPr.value)
      : gitPrStatus(path, reqOpts)
          .then((res) => {
            prStatusCache.set(path, { value: res, fetchedAt: Date.now() });
            return res;
          })
          .catch(() => ({ hasPr: false }) as PullRequestStatus);
    void prPromise.then((pr) => {
      if (!isFresh()) return;
      writeGitSwr(path, { prStatus: pr });
      prStatusData.set(pr);
    });

    const scriptsPromise = cachedScripts && now - cachedScripts.fetchedAt < SCRIPTS_CACHE_TTL_MS
      ? Promise.resolve(cachedScripts.value)
      : gitDiscoverScripts(path, reqOpts)
          .then((res) => {
            scriptsCache.set(path, { value: res.scripts, fetchedAt: Date.now() });
            return res.scripts;
          })
          .catch(() => [] as readonly ProjectScript[]);
    void scriptsPromise.then((scripts) => {
      if (!isFresh()) return;
      writeGitSwr(path, { projectScripts: scripts });
      projectScriptsData.set(scripts);
    });
  })();

  inFlightEntry.promise = run;
  inFlightGitRefresh = inFlightEntry;
  return run;
}

export async function checkoutGitBranch(branch: string, force = false): Promise<boolean> {
  const path = activeCheckoutPath();
  if (!path || gitActionBusy()) return false;
  activeGitAction.set("checkout");
  gitActionError.set(undefined);
  gitActionMessage.set(undefined);
  try {
    const statusInfo = await gitCheckout({
      path,
      branch,
      activeSessionIds: activeWorkingSessionIds(),
      ...(force ? { force: true } : {}),
    });
    invalidateWorkspaceFileIndex(path);
    gitStatusData.set(statusInfo);
    const msg = `已切换到分支 ${statusInfo.branch ?? branch}`;
    gitActionMessage.set(msg);
    showToast(msg, { tone: "primary" });
    await refreshGitForActive({ includeDeferred: true, fresh: true });
    return true;
  } catch (error) {
    const message = handleGitActionError(error, force ? undefined : () => void checkoutGitBranch(branch, true));
    lastError.set(message);
    return false;
  } finally {
    activeGitAction.set(null);
  }
}

export function toggleStagePath(filePath: string): void {
  const current = selectedStagePaths();
  if (current.includes(filePath)) {
    selectedStagePaths.set(current.filter((p) => p !== filePath));
  } else {
    selectedStagePaths.set([...current, filePath]);
  }
}

export async function selectCommitForDiff(hash: string | undefined): Promise<void> {
  const path = activeCheckoutPath();
  selectedCommitHash.set(hash);
  if (!hash || !path) {
    selectedCommitPatch.set("");
    commitDiffLoading.set(false);
    return;
  }
  commitDiffLoading.set(true);
  try {
    const res = await gitCommitDiff(path, hash);
    if (selectedCommitHash() === hash) {
      selectedCommitPatch.set(res.patch);
    }
  } catch (error) {
    selectedCommitPatch.set("");
    gitActionError.set(errorText(error));
  } finally {
    commitDiffLoading.set(false);
  }
}

export async function removeRepoWorktree(worktreePath: string): Promise<boolean> {
  const repoRoot = gitRepoData()?.repoRoot;
  if (!worktreePath || gitActionBusy()) return false;
  activeGitAction.set("remove-worktree");
  gitActionError.set(undefined);
  gitActionMessage.set(undefined);
  try {
    await gitRemoveWorktree({ worktreePath, repoRoot });
    const msg = `已移除工作树 ${worktreePath.split("/").pop() ?? worktreePath}`;
    gitActionMessage.set(msg);
    showToast(msg, { tone: "primary" });
    await refreshGitForActive({ includeDeferred: true, fresh: true });
    return true;
  } catch (error) {
    handleGitActionError(error);
    return false;
  } finally {
    activeGitAction.set(null);
  }
}

export async function createActiveGitBranch(branch: string, force = false): Promise<boolean> {
  const path = activeCheckoutPath();
  if (!path || !branch.trim() || gitActionBusy()) return false;
  activeGitAction.set("create-branch");
  gitActionError.set(undefined);
  gitActionMessage.set(undefined);
  try {
    const statusInfo = await gitCreateBranch({
      path,
      branch: branch.trim(),
      activeSessionIds: activeWorkingSessionIds(),
      ...(force ? { force: true } : {}),
    });
    invalidateWorkspaceFileIndex(path);
    gitStatusData.set(statusInfo);
    const msg = `已创建并切换到分支 ${statusInfo.branch ?? branch.trim()}`;
    gitActionMessage.set(msg);
    showToast(msg, { tone: "primary" });
    await refreshGitForActive({ includeDeferred: true, fresh: true });
    return true;
  } catch (error) {
    handleGitActionError(error, force ? undefined : () => void createActiveGitBranch(branch, true));
    return false;
  } finally {
    activeGitAction.set(null);
  }
}

export async function pullActiveGit(force = false): Promise<boolean> {
  const path = activeCheckoutPath();
  if (!path || gitActionBusy()) return false;
  activeGitAction.set("pull");
  gitActionError.set(undefined);
  gitActionMessage.set(undefined);
  try {
    const res = await gitPull(path, force);
    invalidateWorkspaceFileIndex(path);
    const msg = res.output.split("\n")[0] || "已拉取最新代码";
    gitActionMessage.set(msg);
    showToast(msg, { tone: "primary" });
    await refreshGitForActive({ includeDeferred: true, fresh: true });
    return true;
  } catch (error) {
    handleGitActionError(error, force ? undefined : () => void pullActiveGit(true));
    return false;
  } finally {
    activeGitAction.set(null);
  }
}

export async function stashActiveGit(action: "push" | "pop", message?: string, force = false): Promise<boolean> {
  const path = activeCheckoutPath();
  if (!path || gitActionBusy()) return false;
  activeGitAction.set(action === "push" ? "stash-push" : "stash-pop");
  gitActionError.set(undefined);
  gitActionMessage.set(undefined);
  try {
    const res = await gitStash({ path, action, message, ...(force ? { force: true } : {}) });
    invalidateWorkspaceFileIndex(path);
    const msg = res.output?.split("\n")[0] || (action === "push" ? "已暂存工作区变更" : "已恢复最近暂存");
    gitActionMessage.set(msg);
    showToast(msg, { tone: "primary" });
    await refreshGitForActive({ includeDeferred: true, fresh: true });
    return true;
  } catch (error) {
    handleGitActionError(error, force ? undefined : () => void stashActiveGit(action, message, true));
    return false;
  } finally {
    activeGitAction.set(null);
  }
}

async function performCommitActiveGit(
  path: string,
  message: string,
  scope: { stageAll: boolean; paths?: readonly string[] },
): Promise<boolean> {
  try {
    const result = await gitCommit({
      path,
      message: message.trim(),
      stageAll: scope.stageAll,
      ...(scope.paths ? { paths: scope.paths } : {}),
    });
    selectedStagePaths.set([]);
    invalidateWorkspaceFileIndex(path);
    gitActionMessage.set(`已提交 ${result.commitHash}`);
    showToast(`已提交 ${result.commitHash}`, { tone: "primary" });
    await refreshGitForActive({ includeDeferred: true, fresh: true });
    return true;
  } catch (error) {
    const msg = errorText(error);
    gitActionError.set(msg);
    showToast(msg, { tone: "danger" });
    return false;
  }
}

async function performPushActiveGit(path: string): Promise<boolean> {
  try {
    const result = await gitPush({ path });
    gitActionMessage.set(`已推送 ${result.branch} → ${result.remote}`);
    await refreshGitForActive({ forceNetwork: true });
    return true;
  } catch (error) {
    gitActionError.set(errorText(error));
    return false;
  }
}

export async function commitAndPushActiveGit(message: string): Promise<boolean> {
  const path = activeCheckoutPath();
  if (!path || !message.trim() || gitActionBusy()) return false;
  const scope = resolveGitCommitScope({
    selectedStagePaths: selectedStagePaths(),
    gitDiffAvailable: gitDiffData() !== undefined,
    gitDiffError: gitDiffError(),
  });
  if (!scope.ok) {
    gitActionError.set(scope.reason);
    showToast(scope.reason, { tone: "danger" });
    return false;
  }
  activeGitAction.set("commit-and-push");
  gitActionError.set(undefined);
  gitActionMessage.set(undefined);
  try {
    const committed = await performCommitActiveGit(path, message, scope);
    if (!committed) return false;
    return await performPushActiveGit(path);
  } finally {
    activeGitAction.set(null);
  }
}

export async function refreshGitSummaryBatch(paths: readonly string[]): Promise<void> {
  if (!paths.length) return;
  const seq = ++summaryBatchSeq;
  try {
    const summaries = await gitSummaryBatch(paths);
    if (seq !== summaryBatchSeq) return;
    gitThreadSummaries.set({ ...gitThreadSummaries(), ...summaries });
  } catch {
    // Best-effort sidebar badges.
  }
}

function normalizeWorkspaceFilePath(path: string, rootPath: string | undefined): string {
  const cleaned = path.trim();
  if (!cleaned || !rootPath) return cleaned;
  const normalizedRoot = rootPath.replace(/\/+$/, "");
  if (cleaned === normalizedRoot) return "";
  if (cleaned.startsWith(`${normalizedRoot}/`)) {
    return cleaned.slice(normalizedRoot.length + 1);
  }
  return cleaned;
}

export async function saveEditedWorkspaceFile(filePath: string, content: string): Promise<boolean> {
  const rootPath = untracked(() => {
    const root = fileRootPath();
    return (root && root !== "." ? root : "") || fileWorkspaceRoot() || activeCheckoutPath();
  });
  const normalizedPath = normalizeWorkspaceFilePath(filePath, rootPath);
  if (!rootPath || !normalizedPath) return false;
  beginFilesLoading();
  try {
    const res = await gatewayWriteFile({ rootPath, filePath: normalizedPath, content });
    invalidateWorkspaceFileIndex(rootPath);
    const current = untracked(() => filePreview());
    if (current && (current.path === filePath || normalizeWorkspaceFilePath(current.path, rootPath) === normalizedPath)) {
      batch(() => {
        filePreview.set({ ...current, path: normalizedPath, content, sizeBytes: res.sizeBytes });
        fileEditing.set(false);
        fileEditDraft.set(content);
      });
    }
    showToast(`已保存 ${normalizedPath.split("/").pop() ?? normalizedPath}`, { tone: "primary" });
    void refreshGitForActive({ fresh: true });
    return true;
  } catch (error) {
    const msg = errorText(error);
    lastError.set(msg);
    showToast(msg, { tone: "danger" });
    return false;
  } finally {
    endFilesLoading();
  }
}

export async function commitActiveGit(message: string): Promise<boolean> {
  const path = activeCheckoutPath();
  if (!path || !message.trim() || gitActionBusy()) return false;
  const scope = resolveGitCommitScope({
    selectedStagePaths: selectedStagePaths(),
    gitDiffAvailable: gitDiffData() !== undefined,
    gitDiffError: gitDiffError(),
  });
  if (!scope.ok) {
    gitActionError.set(scope.reason);
    showToast(scope.reason, { tone: "danger" });
    return false;
  }
  activeGitAction.set("commit");
  gitActionError.set(undefined);
  gitActionMessage.set(undefined);
  try {
    return await performCommitActiveGit(path, message, scope);
  } finally {
    activeGitAction.set(null);
  }
}

export async function pushActiveGit(): Promise<boolean> {
  const path = activeCheckoutPath();
  if (!path || gitActionBusy()) return false;
  activeGitAction.set("push");
  gitActionError.set(undefined);
  gitActionMessage.set(undefined);
  try {
    return await performPushActiveGit(path);
  } finally {
    activeGitAction.set(null);
  }
}

export async function createActiveGitPr(input: { title: string; body?: string; base?: string; draft?: boolean }): Promise<string | undefined> {
  const path = activeCheckoutPath();
  if (!path || !input.title.trim() || gitActionBusy()) return undefined;
  activeGitAction.set("create-pr");
  gitActionError.set(undefined);
  gitActionMessage.set(undefined);
  try {
    const result = await gitCreatePr({
      path,
      title: input.title.trim(),
      body: input.body ?? "",
      ...(input.base?.trim() ? { base: input.base.trim() } : {}),
      draft: input.draft === true,
    });
    lastCreatedPrUrl.set(result.url);
    gitActionMessage.set(`已创建 PR：${result.url}`);
    void refreshGitForActive({ forceNetwork: true });
    return result.url;
  } catch (error) {
    gitActionError.set(errorText(error));
    return undefined;
  } finally {
    activeGitAction.set(null);
  }
}

export async function discardActiveGitFile(filePath: string, force = false): Promise<boolean> {
  const path = activeCheckoutPath();
  if (!path || !filePath.trim() || gitActionBusy()) return false;
  activeGitAction.set("discard");
  gitActionError.set(undefined);
  gitActionMessage.set(undefined);
  try {
    await gitDiscardFile({ path, filePath: filePath.trim(), ...(force ? { force: true } : {}) });
    invalidateWorkspaceFileIndex(path);
    gitActionMessage.set(`已丢弃更改：${filePath}`);
    if (selectedDiffPath() === filePath) selectedDiffPath.set(undefined);
    await refreshGitForActive({ includeDeferred: true, fresh: true });
    return true;
  } catch (error) {
    handleGitActionError(error, force ? undefined : () => void discardActiveGitFile(filePath, true));
    return false;
  } finally {
    activeGitAction.set(null);
  }
}

export function suggestCommitMessage(): string {
  const files = gitDiffData()?.files ?? [];
  const branch = gitStatusData()?.branch ?? "";
  const title = activeSnapshot()?.title?.trim() ?? "";

  const isFix = /\b(fix|bug|hotfix|repair|patch)\b/i.test(`${branch} ${title}`);
  const isDocs = files.length > 0 && files.every((f) => /\.(md|mdx|txt)$/i.test(f.path));
  const isTest = files.length > 0 && files.every((f) => /(test|spec|smoke)/i.test(f.path));
  const prefix = isDocs ? "docs" : isTest ? "test" : isFix ? "fix" : "feat";

  if (files.length === 1) {
    const file = files[0]!;
    const base = file.path.split("/").pop() ?? file.path;
    const verb = file.kind === "created" ? "add" : file.kind === "deleted" ? "remove" : "update";
    return `${prefix}: ${verb} ${base}`;
  }

  const dirs = new Set(
    files
      .map((f) => f.path.split("/")[0])
      .filter((d): d is string => Boolean(d && d.length > 0 && !d.includes("."))),
  );
  const scope = dirs.size === 1 ? `(${Array.from(dirs)[0]})` : "";
  if (title && title.length <= 56 && !/^(new thread|untitled|shell|claude|codex)/i.test(title)) {
    const cleaned = title.replace(/^[a-z]+(\([^)]+\))?:\s*/i, "").trim();
    if (cleaned) return `${prefix}${scope}: ${cleaned.charAt(0).toLowerCase()}${cleaned.slice(1)}`;
  }
  return `${prefix}${scope}: update ${files.length || 1} ${files.length === 1 ? "file" : "files"}`;
}

export async function refreshCheckpoints(sessionId?: string): Promise<void> {
  const ctx = untracked(() => {
    const id = sessionId ?? activeSessionId();
    const skip = !id || isPtyThread(id) || connectionState() !== "online";
    return { id, skip };
  });
  if (ctx.skip || !ctx.id) return;
  const id = ctx.id;
  checkpointsLoading.set(true);
  try {
    const list = await client.rpc<readonly CheckpointDto[]>("listCheckpoints", { sessionId: id });
    if (untracked(() => activeSessionId()) !== id) return;
    checkpoints.set(list);
  } catch (error) {
    lastError.set(errorText(error));
  } finally {
    checkpointsLoading.set(false);
  }
}

export async function selectCheckpoint(checkpointId: string | undefined): Promise<void> {
  const id = activeSessionId();
  const seq = ++checkpointDiffSeq;
  selectedCheckpointId.set(checkpointId);
  if (!checkpointId || !id || connectionState() !== "online") {
    checkpointDiffText.set("");
    checkpointBusy.set(false);
    return;
  }
  checkpointBusy.set(true);
  try {
    const diff = await client.rpc<string>("getCheckpointDiff", { sessionId: id, checkpointId });
    if (seq === checkpointDiffSeq && selectedCheckpointId() === checkpointId) {
      checkpointDiffText.set(diff);
    }
  } catch (error) {
    if (seq === checkpointDiffSeq) {
      checkpointDiffText.set("");
      lastError.set(errorText(error));
    }
  } finally {
    if (seq === checkpointDiffSeq) checkpointBusy.set(false);
  }
}

export async function restoreCheckpoint(checkpointId: string): Promise<void> {
  const id = activeSessionId();
  if (!id || checkpointBusy() || connectionState() !== "online") return;
  checkpointBusy.set(true);
  lastError.set(undefined);
  try {
    await client.rpc<CheckpointDto>("restoreCheckpoint", { sessionId: id, checkpointId });
    await refreshCheckpoints(id);
    await refreshSession(id);
    await refreshGitForActive({ fresh: true });
  } catch (error) {
    lastError.set(errorText(error));
  } finally {
    checkpointBusy.set(false);
  }
}

export async function loadWorkspaceDirectory(dirPath?: string, asRoot = false): Promise<void> {
  const ctx = untracked(() => {
    const id = activeSessionId();
    const fallbackRoot = activeCheckoutPath();
    const useGateway = !id || isPtyThread(id) || connectionState() !== "online";
    return { id, fallbackRoot, useGateway };
  });
  if (ctx.useGateway && !ctx.fallbackRoot) return;
  const trimmedDir = dirPath?.trim() || "";
  if (asRoot) {
    filesListEpoch += 1;
    filesListSeqByDir.clear();
  }
  const epoch = filesListEpoch;
  const dirKey = !trimmedDir || asRoot ? `__root__:${trimmedDir || "."}` : trimmedDir;
  const seq = (filesListSeqByDir.get(dirKey) ?? 0) + 1;
  filesListSeqByDir.set(dirKey, seq);
  beginFilesLoading();
  try {
    const listing: WorkspaceDirectoryListingDto = ctx.useGateway
      ? await gatewayListFiles({ rootPath: ctx.fallbackRoot!, ...(trimmedDir ? { dirPath: trimmedDir } : {}) })
      : await client.rpc<WorkspaceDirectoryListingDto>("listWorkspaceEntries", {
          sessionId: ctx.id!,
          ...(trimmedDir ? { path: trimmedDir } : {}),
        });
    const stillCurrent = untracked(
      () => epoch === filesListEpoch && filesListSeqByDir.get(dirKey) === seq && activeSessionId() === ctx.id,
    );
    if (!stillCurrent) return;
    untracked(() => {
      batch(() => {
        if (!trimmedDir || asRoot) {
          const resolvedWorkspaceRoot = normalizeRootPath(
            listing.path && listing.path !== "."
              ? listing.path
              : listing.workspace || ctx.fallbackRoot,
          );
          fileRootPath.set(listing.path);
          fileWorkspaceRoot.set(resolvedWorkspaceRoot);
          if (asRoot) {
            fileExpandedDirs.set([]);
            fileEntriesByDir.set({ [listing.path]: listing.entries });
            return;
          }
        }
        fileEntriesByDir.set({
          ...fileEntriesByDir(),
          [listing.path]: listing.entries,
        });
      });
    });
  } catch (error) {
    if (epoch === filesListEpoch && filesListSeqByDir.get(dirKey) === seq) {
      lastError.set(errorText(error));
    }
  } finally {
    endFilesLoading();
  }
}

export async function loadWorkspaceDirectories(dirPaths: readonly string[]): Promise<void> {
  const uniqueDirs: string[] = [];
  const seen = new Set<string>();
  for (const raw of dirPaths) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    uniqueDirs.push(trimmed);
  }
  if (uniqueDirs.length === 0) return;

  const ctx = untracked(() => {
    const id = activeSessionId();
    const fallbackRoot = activeCheckoutPath();
    const useGateway = !id || isPtyThread(id) || connectionState() !== "online";
    return { id, fallbackRoot, useGateway };
  });
  if (ctx.useGateway && !ctx.fallbackRoot) return;

  const epoch = filesListEpoch;
  const requests = uniqueDirs.map((dir) => {
    const seq = (filesListSeqByDir.get(dir) ?? 0) + 1;
    filesListSeqByDir.set(dir, seq);
    return { dir, seq };
  });

  beginFilesLoading();
  try {
    const settled = await Promise.allSettled(
      requests.map(({ dir }) =>
        ctx.useGateway
          ? gatewayListFiles({ rootPath: ctx.fallbackRoot!, dirPath: dir })
          : client.rpc<WorkspaceDirectoryListingDto>("listWorkspaceEntries", {
              sessionId: ctx.id!,
              path: dir,
            }),
      ),
    );
    const stillCurrentEpoch = untracked(
      () => epoch === filesListEpoch && activeSessionId() === ctx.id,
    );
    if (!stillCurrentEpoch) return;

    const merged: Record<string, readonly WorkspaceFileEntryDto[]> = {};
    let hasUpdates = false;
    let firstActiveError: unknown;

    for (let i = 0; i < settled.length; i += 1) {
      const outcome = settled[i]!;
      const { dir, seq } = requests[i]!;
      if (filesListSeqByDir.get(dir) !== seq) continue;
      if (outcome.status === "fulfilled") {
        merged[outcome.value.path] = outcome.value.entries;
        hasUpdates = true;
      } else if (firstActiveError === undefined) {
        firstActiveError = outcome.reason;
      }
    }

    if (!hasUpdates && firstActiveError === undefined) return;
    untracked(() => {
      batch(() => {
        if (hasUpdates) {
          fileEntriesByDir.set({
            ...fileEntriesByDir(),
            ...merged,
          });
        }
        if (firstActiveError !== undefined) {
          lastError.set(errorText(firstActiveError));
        }
      });
    });
  } finally {
    endFilesLoading();
  }
}

function recordRecentOpenedFile(relPath: string): void {
  const cleaned = relPath.trim();
  if (!cleaned) return;
  recentOpenedFiles.set([cleaned, ...recentOpenedFiles().filter((p) => p !== cleaned)].slice(0, 24));
}

let confirmingFileDiscard: Promise<boolean> | undefined;

export function startEditingWorkspaceFile(): void {
  const preview = untracked(() => filePreview());
  if (!preview || preview.binary || preview.truncated || !preview.path) return;
  batch(() => {
    fileEditDraft.set(preview.content);
    fileEditing.set(true);
  });
}

export function updateFileEditDraft(content: string): void {
  if (untracked(() => fileEditing())) {
    fileEditDraft.set(content);
  }
}

export function clearFileEditDraft(): void {
  batch(() => {
    fileEditing.set(false);
    fileEditDraft.set(untracked(() => filePreview()?.content ?? ""));
  });
}

export async function confirmDiscardFileEdits(): Promise<boolean> {
  if (!untracked(() => fileEditorDirty())) return true;
  if (confirmingFileDiscard) return false;
  const promise = (async () => {
    const result = await AlertDialog.show({
      title: "放弃未保存的文件修改？",
      description: "当前文件中尚未保存的更改将会丢失。",
      actions: [
        { id: "stay", label: "继续编辑", role: "cancel" },
        { id: "discard", label: "放弃修改", role: "destructive" },
      ],
      closeOnEscape: true,
      closeOnBackdropPress: true,
    });
    return result.action === "discard";
  })();
  confirmingFileDiscard = promise;
  try {
    return await promise;
  } finally {
    if (confirmingFileDiscard === promise) confirmingFileDiscard = undefined;
  }
}

export async function requestCancelFileEdit(): Promise<boolean> {
  if (!(await confirmDiscardFileEdits())) return false;
  clearFileEditDraft();
  return true;
}

export async function requestCloseFilePreview(): Promise<boolean> {
  if (!(await confirmDiscardFileEdits())) return false;
  batch(() => {
    filePreviewSeq += 1;
    fileEditing.set(false);
    fileEditDraft.set("");
    selectedFilePath.set(undefined);
    filePreview.set(undefined);
    pendingJumpLine.set(undefined);
  });
  return true;
}

function resolveFileOpenContext(path: string) {
  const ctx = untracked(() => {
    const id = activeSessionId();
    const root = fileRootPath();
    const fallbackRoot = (root && root !== "." ? root : "") || fileWorkspaceRoot() || activeCheckoutPath();
    const useGateway = !id || isPtyThread(id) || connectionState() !== "online";
    const currentPreview = filePreview();
    const currentPath = currentPreview
      ? normalizeWorkspaceFilePath(currentPreview.path, fallbackRoot)
      : undefined;
    const isEditing = fileEditing();
    return { id, fallbackRoot, useGateway, currentPath, isEditing };
  });
  const normalizedPath = normalizeWorkspaceFilePath(path, ctx.fallbackRoot);
  return { ...ctx, normalizedPath };
}

export async function openWorkspaceFile(path: string, options?: { skipDirtyCheck?: boolean }): Promise<boolean> {
  const ctx = resolveFileOpenContext(path);
  const { normalizedPath } = ctx;
  if (ctx.useGateway && !ctx.fallbackRoot) return false;
  if (ctx.currentPath && normalizedPath === ctx.currentPath && ctx.isEditing) {
    return true;
  }
  if (!options?.skipDirtyCheck) {
    if (!(await confirmDiscardFileEdits())) return false;
  }
  const seq = ++filePreviewSeq;
  batch(() => {
    fileEditing.set(false);
    fileEditDraft.set("");
    selectedFilePath.set(normalizedPath);
  });
  beginFilesLoading();
  try {
    const preview: WorkspaceFilePreviewDto = ctx.useGateway
      ? await gatewayReadFile({ rootPath: ctx.fallbackRoot!, filePath: normalizedPath })
      : await client.rpc<WorkspaceFilePreviewDto>("readWorkspaceFile", {
          sessionId: ctx.id!,
          path: normalizedPath,
        });
    const stillCurrent = untracked(() => seq === filePreviewSeq && selectedFilePath() === normalizedPath);
    if (stillCurrent) {
      const displayPath = normalizeWorkspaceFilePath(preview.path || normalizedPath, ctx.fallbackRoot);
      untracked(() => {
        batch(() => {
          if (!fileWorkspaceRoot() && ctx.fallbackRoot) {
            fileWorkspaceRoot.set(normalizeRootPath(ctx.fallbackRoot));
          }
          filePreview.set({ ...preview, path: displayPath });
          fileEditing.set(false);
          fileEditDraft.set(preview.content);
          recordRecentOpenedFile(displayPath);
        });
      });
    }
    return stillCurrent;
  } catch (error) {
    if (seq === filePreviewSeq) lastError.set(errorText(error));
    return false;
  } finally {
    endFilesLoading();
  }
}

export async function openWorkspaceFileAtLine(path: string, line?: number): Promise<boolean> {
  const normalizedLine = typeof line === "number" && Number.isFinite(line) && line > 0
    ? Math.floor(line)
    : undefined;
  const ctx = resolveFileOpenContext(path);
  if (ctx.useGateway && !ctx.fallbackRoot) return false;
  const sameEditingFile = Boolean(ctx.currentPath && ctx.normalizedPath === ctx.currentPath && ctx.isEditing);
  if (!sameEditingFile) {
    if (!(await confirmDiscardFileEdits())) return false;
  }
  batch(() => {
    openReview("files");
    pendingJumpLine.set(normalizedLine);
  });
  if (sameEditingFile) return true;
  return await openWorkspaceFile(path, { skipDirtyCheck: true });
}

export function resetFilesForSession(): void {
  untracked(() => {
    const nextCheckout = activeCheckoutPath();
    const cachedGit = readGitSwr(nextCheckout);
    const normalizedNextCheckout = normalizeRootPath(nextCheckout);
    const currentWorkspaceRoot = normalizeRootPath(
      fileWorkspaceRoot() || (fileRootPath() && fileRootPath() !== "." ? fileRootPath() : ""),
    );
    const sameFileRoot = Boolean(
      normalizedNextCheckout &&
      currentWorkspaceRoot &&
      currentWorkspaceRoot === normalizedNextCheckout,
    );
    batch(() => {
      if (!sameFileRoot) {
        filesListEpoch += 1;
        filesListSeqByDir.clear();
        filePreviewSeq += 1;
        fileEntriesByDir.set({});
        fileRootPath.set("");
        fileWorkspaceRoot.set("");
        fileExpandedDirs.set([]);
        selectedFilePath.set(undefined);
        filePreview.set(undefined);
        fileEditing.set(false);
        fileEditDraft.set("");
        pendingJumpLine.set(undefined);
      }
      selectedDiffPath.set(undefined);
      selectedStagePaths.set([]);
      selectedCheckpointId.set(undefined);
      checkpointDiffText.set("");
      checkpoints.set([]);
      if (cachedGit) {
        gitStatusData.set(cachedGit.gitStatus);
        gitRepoData.set(cachedGit.gitRepo);
        const mode = changesSourceMode() === "branch" ? "branch" : "working";
        const diffMatches = cachedGit.gitDiffMode === mode;
        gitDiffData.set(diffMatches ? cachedGit.gitDiff : undefined);
        gitDiffPatchesLoaded.set(diffMatches ? Boolean(cachedGit.gitDiff && cachedGit.gitDiffPatchesLoaded) : false);
        gitDiffError.set(diffMatches ? cachedGit.gitDiffError : undefined);
        gitCommitsData.set(cachedGit.gitCommits);
        prStatusData.set(cachedGit.prStatus);
        stashEntries.set(cachedGit.stashEntries);
        projectScriptsData.set(cachedGit.projectScripts);
      } else {
        gitStatusData.set(undefined);
        gitRepoData.set(undefined);
        gitDiffData.set(undefined);
        gitDiffPatchesLoaded.set(false);
        gitDiffError.set(undefined);
        gitCommitsData.set([]);
        prStatusData.set(undefined);
        stashEntries.set([]);
        projectScriptsData.set([]);
      }
      selectedCommitHash.set(undefined);
      selectedCommitPatch.set("");
      gitActionMessage.set(undefined);
      gitActionError.set(undefined);
      lastCreatedPrUrl.set(undefined);
      projectContextData.set(undefined);
      diagnosticsData.set(undefined);
    });
  });
}

export async function refreshContextAndDiagnostics(
  sessionId?: string,
  options?: { readonly force?: boolean },
): Promise<void> {
  const { id, pty, online } = untracked(() => {
    const resolvedId = sessionId ?? activeSessionId();
    return {
      id: resolvedId,
      pty: Boolean(resolvedId && isPtyThread(resolvedId)),
      online: connectionState() === "online",
    };
  });
  if (!id || pty || !online) return;

  const force = Boolean(options?.force);
  if (!force && contextDiagnosticsInFlight?.sessionId === id) {
    return contextDiagnosticsInFlight.promise;
  }

  if (!force) {
    const cached = contextDiagnosticsCache.get(id);
    if (cached && Date.now() - cached.fetchedAt < CONTEXT_DIAGNOSTICS_TTL_MS) {
      contextDiagnosticsSeq += 1;
      if (contextDiagnosticsInFlight?.sessionId !== id) {
        contextDiagnosticsInFlight = undefined;
      }
      if (untracked(() => activeSessionId() === id)) {
        untracked(() => {
          batch(() => {
            projectContextData.set(cached.context);
            diagnosticsData.set(cached.diagnostics);
          });
        });
      }
      return;
    }
  }

  const seq = ++contextDiagnosticsSeq;
  const promise = (async () => {
    try {
      const [ctx, diag] = await Promise.all([
        client.rpc<ProjectContextDto>("getProjectContext", { sessionId: id }).catch(() => undefined),
        client.rpc<SessionDiagnosticsDto>("getDiagnostics", { sessionId: id }).catch(() => undefined),
      ]);
      if (ctx !== undefined || diag !== undefined) {
        writeContextDiagnosticsCache(id, ctx, diag);
      }
      if (seq !== contextDiagnosticsSeq || untracked(() => activeSessionId() !== id)) return;
      batch(() => {
        projectContextData.set(ctx);
        diagnosticsData.set(diag);
      });
    } catch {
      // Best-effort diagnostics.
    } finally {
      if (contextDiagnosticsInFlight?.seq === seq) {
        contextDiagnosticsInFlight = undefined;
      }
    }
  })();
  contextDiagnosticsInFlight = { sessionId: id, seq, promise };
  return promise;
}

export function insertFilePathIntoComposer(path: string): void {
  const current = composerText();
  const ref = `@${path}`;
  composerText.set(current.trim().length > 0 ? `${current.trimEnd()} ${ref} ` : `${ref} `);
}

export function citeFileSelectionIntoComposer(
  path: string,
  range?: { readonly startLine: number; readonly endLine?: number },
  snippet?: string,
): void {
  const cleanPath = path.trim();
  if (!cleanPath) return;
  let ref = `@${cleanPath}`;
  if (range && Number.isFinite(range.startLine) && range.startLine > 0) {
    const start = Math.floor(range.startLine);
    const end = range.endLine && Number.isFinite(range.endLine) && range.endLine > start
      ? Math.floor(range.endLine)
      : undefined;
    ref = end ? `@${cleanPath}:L${start}-L${end}` : `@${cleanPath}:L${start}`;
  }
  const trimmedSnippet = snippet?.trim();
  if (trimmedSnippet) {
    const extMatch = cleanPath.match(/\.([a-z0-9]+)$/i);
    const lang = extMatch ? extMatch[1]!.toLowerCase() : "";
    insertTextIntoComposer(`${ref}\n\`\`\`${lang}\n${trimmedSnippet}\n\`\`\`\n`, {
      focus: true,
      separator: "\n",
    });
  } else {
    insertTextIntoComposer(`${ref} `, { focus: true, separator: " " });
  }
  if (stageMode() === "terminal") {
    setStageMode("split");
  }
}

export async function searchWorkspaceFilesFast(
  rootPath: string,
  query: string,
  options?: {
    readonly limit?: number;
    readonly signal?: AbortSignal;
    readonly modifiedPaths?: readonly string[];
    readonly recentPaths?: readonly string[];
  },
): Promise<{ readonly files: readonly string[]; readonly total: number; readonly fromCache: boolean }> {
  const trimmedRoot = rootPath.trim();
  const limit = options?.limit ?? 40;
  if (!trimmedRoot) return { files: [], total: 0, fromCache: true };

  const modifiedPaths = options?.modifiedPaths ?? (gitDiffData()?.files.map((f) => f.path) ?? []);
  const recentPaths = options?.recentPaths ?? recentOpenedFiles();

  const refreshIndex = (): Promise<void> => {
    const existing = fileIndexInFlight.get(trimmedRoot);
    if (existing) return existing;
    const req = gatewaySearchFiles(
      { rootPath: trimmedRoot, query: "", limit: DEFAULT_FILE_INDEX_LIMIT },
      options?.signal ? { signal: options.signal } : undefined,
    )
      .then((res) => {
        fileIndexCache = setCachedFileIndex(fileIndexCache, {
          rootPath: trimmedRoot,
          files: res.files,
          total: res.total,
          truncated: res.truncated === true || res.total > res.files.length,
          indexVersion: res.indexVersion,
        });
      })
      .finally(() => {
        fileIndexInFlight.delete(trimmedRoot);
      });
    fileIndexInFlight.set(trimmedRoot, req);
    return req;
  };

  let entry = getCachedFileIndex(fileIndexCache, trimmedRoot);
  if (entry) {
    if (!isFileIndexFresh(entry)) {
      // Stale-while-revalidate in background.
      void refreshIndex().catch(() => {});
    }
    if (!entry.truncated || query.trim().length === 0) {
      const filtered = fuzzyFilterFiles(entry.files, query, { limit, modifiedPaths, recentPaths });
      return { files: filtered.files, total: filtered.total, fromCache: true };
    }
    // Truncated huge repo with active query: fall back to cancellable server search.
    const serverRes = await gatewaySearchFiles(
      { rootPath: trimmedRoot, query, limit },
      options?.signal ? { signal: options.signal } : undefined,
    );
    return { files: serverRes.files, total: serverRes.total, fromCache: false };
  }

  // First-time cold index fetch.
  await refreshIndex();
  entry = getCachedFileIndex(fileIndexCache, trimmedRoot);
  if (entry && (!entry.truncated || query.trim().length === 0)) {
    const filtered = fuzzyFilterFiles(entry.files, query, { limit, modifiedPaths, recentPaths });
    return { files: filtered.files, total: filtered.total, fromCache: false };
  }
  const serverRes = await gatewaySearchFiles(
    { rootPath: trimmedRoot, query, limit },
    options?.signal ? { signal: options.signal } : undefined,
  );
  return { files: serverRes.files, total: serverRes.total, fromCache: false };
}

export async function refreshUsageStats(
  workspacePath?: string,
  options?: { readonly force?: boolean },
): Promise<void> {
  const online = untracked(() => connectionState() === "online");
  if (!online) return;

  const key = normalizeRootPath(workspacePath);
  const force = Boolean(options?.force);

  if (!force && usageStatsInFlight?.key === key) {
    return usageStatsInFlight.promise;
  }

  if (!force) {
    const cached = usageStatsCache.get(key);
    if (cached && Date.now() - cached.fetchedAt < USAGE_STATS_TTL_MS) {
      usageStatsSeq += 1;
      if (usageStatsInFlight?.key !== key) {
        usageStatsInFlight = undefined;
      }
      untracked(() => {
        batch(() => {
          usageStats.set(cached.value);
          usageLoading.set(false);
        });
      });
      return;
    }
  }

  const seq = ++usageStatsSeq;
  usageLoading.set(true);
  const promise = (async () => {
    try {
      const stats = await client.rpc<UsageStatsDto>("getUsageStats", {
        filter: {
          days: 30,
          ...(key ? { workspace: key } : {}),
        },
      });
      if (seq !== usageStatsSeq) return;
      writeUsageStatsCache(key, stats);
      usageStats.set(stats);
    } catch {
      // Usage stats are optional diagnostics.
    } finally {
      if (usageStatsInFlight?.seq === seq) {
        usageStatsInFlight = undefined;
      }
      if (seq === usageStatsSeq) {
        usageLoading.set(false);
      }
    }
  })();
  usageStatsInFlight = { key, seq, promise };
  return promise;
}
