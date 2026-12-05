import { batch, signal } from "nsh";
import { errorText } from "./format";
import { isGitRefreshFresh, resolveGitCommitScope, resolveGitRefreshSettlement } from "./header-model";
import {
  gatewayListFiles,
  gatewayReadFile,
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
  connectionState,
  isPtyThread,
  lastError,
  refreshSession,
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
export const gitDiffError = signal<string | undefined>();
export const gitCommitsData = signal<readonly GitCommitEntry[]>([]);
export const selectedCommitHash = signal<string | undefined>();
export const selectedCommitPatch = signal<string>("");
export const prStatusData = signal<PullRequestStatus | undefined>();
export const stashEntries = signal<readonly string[]>([]);
export const projectScriptsData = signal<readonly ProjectScript[]>([]);
export const gitThreadSummaries = signal<Record<string, GitThreadSummary>>({});
export const gitLoading = signal(false);
export const gitActionBusy = signal(false);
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
export const fileExpandedDirs = signal<readonly string[]>([]);
export const selectedFilePath = signal<string | undefined>();
export const filePreview = signal<WorkspaceFilePreviewDto | undefined>();
export const filesLoading = signal(false);

export const usageStats = signal<UsageStatsDto | undefined>();
export const usageLoading = signal(false);
export const projectContextData = signal<ProjectContextDto | undefined>();
export const diagnosticsData = signal<SessionDiagnosticsDto | undefined>();

function activeCheckoutPath(): string | undefined {
  const meta = activeThreadMeta();
  if (meta?.isolation === "scratch") return undefined;
  return activeSnapshot()?.workspace || meta?.worktreePath || meta?.workspace;
}

let gitRefreshSeq = 0;
let summaryBatchSeq = 0;
let filesListSeq = 0;
let filePreviewSeq = 0;
let checkpointDiffSeq = 0;

const prStatusCache = new Map<string, { value: PullRequestStatus; fetchedAt: number }>();
const scriptsCache = new Map<string, { value: readonly ProjectScript[]; fetchedAt: number }>();
const PR_CACHE_TTL_MS = 45_000;
const SCRIPTS_CACHE_TTL_MS = 60_000;

export async function refreshGitForActive(options?: { forceNetwork?: boolean }): Promise<void> {
  const path = activeCheckoutPath();
  const sessionId = activeSessionId();
  const seq = ++gitRefreshSeq;
  if (!path || !sessionId || (!isPtyThread(sessionId) && connectionState() !== "online")) {
    batch(() => {
      gitStatusData.set(undefined);
      gitRepoData.set(undefined);
      gitDiffData.set(undefined);
      gitDiffError.set(undefined);
      gitLoading.set(false);
    });
    return;
  }
  gitLoading.set(true);
  try {
    const mode = changesSourceMode() === "branch" ? "branch" : "working";
    const baseRef = activeThreadMeta()?.baseRevision || activeSnapshot()?.agentWorktree?.baseRevision;
    const now = Date.now();
    const cachedPr = !options?.forceNetwork ? prStatusCache.get(path) : undefined;
    const cachedScripts = !options?.forceNetwork ? scriptsCache.get(path) : undefined;
    const prPromise = cachedPr && now - cachedPr.fetchedAt < PR_CACHE_TTL_MS
      ? Promise.resolve(cachedPr.value)
      : gitPrStatus(path)
          .then((res) => {
            prStatusCache.set(path, { value: res, fetchedAt: Date.now() });
            return res;
          })
          .catch(() => ({ hasPr: false }) as PullRequestStatus);
    const scriptsPromise = cachedScripts && now - cachedScripts.fetchedAt < SCRIPTS_CACHE_TTL_MS
      ? Promise.resolve(cachedScripts.value)
      : gitDiscoverScripts(path)
          .then((res) => {
            scriptsCache.set(path, { value: res.scripts, fetchedAt: Date.now() });
            return res.scripts;
          })
          .catch(() => [] as readonly ProjectScript[]);

    const [statusRes, repoRes, diffRes, logRes, prRes, stashRes, scriptsRes] = await Promise.allSettled([
      gitStatus(path),
      gitRepoInfo(path),
      gitDiff({ path, mode, ...(mode === "branch" && baseRef ? { baseRef } : {}) }),
      gitLog(path, 15),
      prPromise,
      gitStash({ path, action: "list" }),
      scriptsPromise,
    ]);
    if (
      !isGitRefreshFresh({
        seq,
        currentSeq: gitRefreshSeq,
        sessionId,
        currentSessionId: activeSessionId(),
        checkoutPath: path,
        currentCheckoutPath: activeCheckoutPath(),
      })
    ) {
      return;
    }
    const resolved = resolveGitRefreshSettlement({
      status: statusRes,
      repo: repoRes,
      diff: diffRes,
      log: logRes,
      pr: prRes,
      stash: stashRes,
      scripts: scriptsRes,
      currentStatus: gitStatusData(),
      currentSelectedPaths: selectedStagePaths(),
      mode,
    });
    batch(() => {
      if (resolved.gitStatus !== undefined) gitStatusData.set(resolved.gitStatus);
      if (resolved.gitRepo !== undefined) gitRepoData.set(resolved.gitRepo);
      gitDiffData.set(resolved.gitDiff);
      gitDiffError.set(resolved.gitDiffError);
      gitCommitsData.set(resolved.gitCommits);
      if (resolved.prStatus !== undefined) prStatusData.set(resolved.prStatus);
      if (resolved.stashEntries !== undefined) stashEntries.set(resolved.stashEntries);
      if (resolved.projectScripts !== undefined) projectScriptsData.set(resolved.projectScripts);
      selectedStagePaths.set(resolved.selectedStagePaths);
    });
  } catch {
    // Non-Git directories or transient errors leave Git UI hidden cleanly.
  } finally {
    if (seq === gitRefreshSeq) gitLoading.set(false);
  }
}

export async function checkoutGitBranch(branch: string): Promise<boolean> {
  const path = activeCheckoutPath();
  if (!path || gitActionBusy()) return false;
  gitActionBusy.set(true);
  gitActionError.set(undefined);
  gitActionMessage.set(undefined);
  try {
    const statusInfo = await gitCheckout({
      path,
      branch,
      activeSessionIds: activeWorkingSessionIds(),
    });
    gitStatusData.set(statusInfo);
    gitActionMessage.set(`Switched to ${statusInfo.branch ?? branch}`);
    await refreshGitForActive();
    return true;
  } catch (error) {
    const message = errorText(error);
    gitActionError.set(message);
    lastError.set(message);
    return false;
  } finally {
    gitActionBusy.set(false);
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
    return;
  }
  gitLoading.set(true);
  try {
    const res = await gitCommitDiff(path, hash);
    if (selectedCommitHash() === hash) {
      selectedCommitPatch.set(res.patch);
    }
  } catch (error) {
    selectedCommitPatch.set("");
    gitActionError.set(errorText(error));
  } finally {
    gitLoading.set(false);
  }
}

export async function removeRepoWorktree(worktreePath: string): Promise<boolean> {
  const repoRoot = gitRepoData()?.repoRoot;
  if (!worktreePath || gitActionBusy()) return false;
  gitActionBusy.set(true);
  gitActionError.set(undefined);
  try {
    await gitRemoveWorktree({ worktreePath, repoRoot });
    gitActionMessage.set(`Removed worktree ${worktreePath.split("/").pop() ?? worktreePath}`);
    await refreshGitForActive();
    return true;
  } catch (error) {
    gitActionError.set(errorText(error));
    return false;
  } finally {
    gitActionBusy.set(false);
  }
}

export async function createActiveGitBranch(branch: string): Promise<boolean> {
  const path = activeCheckoutPath();
  if (!path || !branch.trim() || gitActionBusy()) return false;
  gitActionBusy.set(true);
  gitActionError.set(undefined);
  gitActionMessage.set(undefined);
  try {
    const statusInfo = await gitCreateBranch({
      path,
      branch: branch.trim(),
      activeSessionIds: activeWorkingSessionIds(),
    });
    gitStatusData.set(statusInfo);
    const msg = `Created & switched to ${statusInfo.branch ?? branch.trim()}`;
    gitActionMessage.set(msg);
    showToast(msg, { tone: "primary" });
    await refreshGitForActive();
    return true;
  } catch (error) {
    const message = errorText(error);
    gitActionError.set(message);
    showToast(message, { tone: "danger" });
    return false;
  } finally {
    gitActionBusy.set(false);
  }
}

export async function pullActiveGit(): Promise<boolean> {
  const path = activeCheckoutPath();
  if (!path || gitActionBusy()) return false;
  gitActionBusy.set(true);
  gitActionError.set(undefined);
  gitActionMessage.set(undefined);
  try {
    const res = await gitPull(path);
    const msg = res.output.split("\n")[0] || "已拉取最新代码";
    gitActionMessage.set(msg);
    showToast(msg, { tone: "primary" });
    await refreshGitForActive();
    return true;
  } catch (error) {
    const message = errorText(error);
    gitActionError.set(message);
    showToast(message, { tone: "danger" });
    return false;
  } finally {
    gitActionBusy.set(false);
  }
}

export async function stashActiveGit(action: "push" | "pop", message?: string): Promise<boolean> {
  const path = activeCheckoutPath();
  if (!path || gitActionBusy()) return false;
  gitActionBusy.set(true);
  gitActionError.set(undefined);
  gitActionMessage.set(undefined);
  try {
    const res = await gitStash({ path, action, message });
    const msg = res.output?.split("\n")[0] || (action === "push" ? "已暂存工作区变更" : "已恢复最近暂存");
    gitActionMessage.set(msg);
    showToast(msg, { tone: "primary" });
    await refreshGitForActive();
    return true;
  } catch (error) {
    const err = errorText(error);
    gitActionError.set(err);
    showToast(err, { tone: "danger" });
    return false;
  } finally {
    gitActionBusy.set(false);
  }
}

export async function commitAndPushActiveGit(message: string): Promise<boolean> {
  const committed = await commitActiveGit(message);
  if (!committed) return false;
  return await pushActiveGit();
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
  const rootPath = fileRootPath() || activeCheckoutPath();
  const normalizedPath = normalizeWorkspaceFilePath(filePath, rootPath);
  if (!rootPath || !normalizedPath) return false;
  filesLoading.set(true);
  try {
    await gatewayWriteFile({ rootPath, filePath: normalizedPath, content });
    const current = filePreview();
    if (current && (current.path === filePath || normalizeWorkspaceFilePath(current.path, rootPath) === normalizedPath)) {
      filePreview.set({ ...current, path: normalizedPath, content, sizeBytes: content.length });
    }
    showToast(`已保存 ${normalizedPath.split("/").pop() ?? normalizedPath}`, { tone: "primary" });
    void refreshGitForActive();
    return true;
  } catch (error) {
    const msg = errorText(error);
    lastError.set(msg);
    showToast(msg, { tone: "danger" });
    return false;
  } finally {
    filesLoading.set(false);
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
  gitActionBusy.set(true);
  gitActionError.set(undefined);
  gitActionMessage.set(undefined);
  try {
    const result = await gitCommit({
      path,
      message: message.trim(),
      stageAll: scope.stageAll,
      ...(scope.paths ? { paths: scope.paths } : {}),
    });
    selectedStagePaths.set([]);
    gitActionMessage.set(`Committed ${result.commitHash}`);
    showToast(`Committed ${result.commitHash}`, { tone: "primary" });
    await refreshGitForActive();
    return true;
  } catch (error) {
    const msg = errorText(error);
    gitActionError.set(msg);
    showToast(msg, { tone: "danger" });
    return false;
  } finally {
    gitActionBusy.set(false);
  }
}

export async function pushActiveGit(): Promise<boolean> {
  const path = activeCheckoutPath();
  if (!path || gitActionBusy()) return false;
  gitActionBusy.set(true);
  gitActionError.set(undefined);
  gitActionMessage.set(undefined);
  try {
    const result = await gitPush({ path });
    gitActionMessage.set(`Pushed ${result.branch} → ${result.remote}`);
    await refreshGitForActive({ forceNetwork: true });
    return true;
  } catch (error) {
    gitActionError.set(errorText(error));
    return false;
  } finally {
    gitActionBusy.set(false);
  }
}

export async function createActiveGitPr(input: { title: string; body?: string; base?: string; draft?: boolean }): Promise<string | undefined> {
  const path = activeCheckoutPath();
  if (!path || !input.title.trim() || gitActionBusy()) return undefined;
  gitActionBusy.set(true);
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
    gitActionMessage.set(`PR created: ${result.url}`);
    void refreshGitForActive({ forceNetwork: true });
    return result.url;
  } catch (error) {
    gitActionError.set(errorText(error));
    return undefined;
  } finally {
    gitActionBusy.set(false);
  }
}

export async function discardActiveGitFile(filePath: string): Promise<boolean> {
  const path = activeCheckoutPath();
  if (!path || !filePath.trim() || gitActionBusy()) return false;
  gitActionBusy.set(true);
  gitActionError.set(undefined);
  gitActionMessage.set(undefined);
  try {
    await gitDiscardFile({ path, filePath: filePath.trim() });
    gitActionMessage.set(`已丢弃更改：${filePath}`);
    if (selectedDiffPath() === filePath) selectedDiffPath.set(undefined);
    await refreshGitForActive();
    return true;
  } catch (error) {
    const message = errorText(error);
    gitActionError.set(message);
    showToast(message, { tone: "danger" });
    return false;
  } finally {
    gitActionBusy.set(false);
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
  const id = sessionId ?? activeSessionId();
  if (!id || isPtyThread(id) || connectionState() !== "online") return;
  checkpointsLoading.set(true);
  try {
    const list = await client.rpc<readonly CheckpointDto[]>("listCheckpoints", { sessionId: id });
    if (activeSessionId() !== id) return;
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
    await refreshGitForActive();
  } catch (error) {
    lastError.set(errorText(error));
  } finally {
    checkpointBusy.set(false);
  }
}

export async function loadWorkspaceDirectory(dirPath?: string, asRoot = false): Promise<void> {
  const id = activeSessionId();
  if (!id) return;
  const fallbackRoot = activeSnapshot()?.workspace || activeThreadMeta()?.worktreePath || activeThreadMeta()?.workspace;
  const useGateway = isPtyThread(id) || connectionState() !== "online";
  if (useGateway && !fallbackRoot) return;
  const seq = ++filesListSeq;
  filesLoading.set(true);
  try {
    const listing: WorkspaceDirectoryListingDto = useGateway
      ? await gatewayListFiles({ rootPath: fallbackRoot!, ...(dirPath ? { dirPath } : {}) })
      : await client.rpc<WorkspaceDirectoryListingDto>("listWorkspaceEntries", {
          sessionId: id,
          ...(dirPath ? { path: dirPath } : {}),
        });
    if (seq !== filesListSeq || activeSessionId() !== id) return;
    batch(() => {
      if (!dirPath || asRoot) {
        fileRootPath.set(listing.path);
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
  } catch (error) {
    if (seq === filesListSeq) lastError.set(errorText(error));
  } finally {
    if (seq === filesListSeq) filesLoading.set(false);
  }
}

export async function openWorkspaceFile(path: string): Promise<void> {
  const id = activeSessionId();
  if (!id) return;
  const fallbackRoot = fileRootPath() || activeSnapshot()?.workspace || activeThreadMeta()?.worktreePath || activeThreadMeta()?.workspace;
  const normalizedPath = normalizeWorkspaceFilePath(path, fallbackRoot);
  const useGateway = isPtyThread(id) || connectionState() !== "online";
  if (useGateway && !fallbackRoot) return;
  const seq = ++filePreviewSeq;
  selectedFilePath.set(normalizedPath);
  filesLoading.set(true);
  try {
    const preview: WorkspaceFilePreviewDto = useGateway
      ? await gatewayReadFile({ rootPath: fallbackRoot!, filePath: normalizedPath })
      : await client.rpc<WorkspaceFilePreviewDto>("readWorkspaceFile", {
          sessionId: id,
          path: normalizedPath,
        });
    if (seq === filePreviewSeq && selectedFilePath() === normalizedPath) {
      const displayPath = normalizeWorkspaceFilePath(preview.path || normalizedPath, fallbackRoot);
      filePreview.set({ ...preview, path: displayPath });
    }
  } catch (error) {
    if (seq === filePreviewSeq) lastError.set(errorText(error));
  } finally {
    if (seq === filePreviewSeq) filesLoading.set(false);
  }
}

export function resetFilesForSession(): void {
  batch(() => {
    fileEntriesByDir.set({});
    fileRootPath.set("");
    fileExpandedDirs.set([]);
    selectedFilePath.set(undefined);
    filePreview.set(undefined);
    selectedDiffPath.set(undefined);
    selectedStagePaths.set([]);
    selectedCheckpointId.set(undefined);
    checkpointDiffText.set("");
    checkpoints.set([]);
    gitStatusData.set(undefined);
    gitRepoData.set(undefined);
    gitDiffData.set(undefined);
    gitDiffError.set(undefined);
    gitCommitsData.set([]);
    selectedCommitHash.set(undefined);
    selectedCommitPatch.set("");
    gitActionMessage.set(undefined);
    gitActionError.set(undefined);
    lastCreatedPrUrl.set(undefined);
    projectContextData.set(undefined);
    diagnosticsData.set(undefined);
  });
}

export async function refreshContextAndDiagnostics(sessionId?: string): Promise<void> {
  const id = sessionId ?? activeSessionId();
  if (!id || isPtyThread(id) || connectionState() !== "online") return;
  try {
    const [ctx, diag] = await Promise.all([
      client.rpc<ProjectContextDto>("getProjectContext", { sessionId: id }).catch(() => undefined),
      client.rpc<SessionDiagnosticsDto>("getDiagnostics", { sessionId: id }).catch(() => undefined),
    ]);
    if (activeSessionId() !== id) return;
    batch(() => {
      projectContextData.set(ctx);
      diagnosticsData.set(diag);
    });
  } catch {
    // Best-effort diagnostics.
  }
}

export function insertFilePathIntoComposer(path: string): void {
  const current = composerText();
  const ref = `@${path}`;
  composerText.set(current.trim().length > 0 ? `${current.trimEnd()} ${ref} ` : `${ref} `);
}

export async function refreshUsageStats(workspacePath?: string): Promise<void> {
  if (connectionState() !== "online") return;
  usageLoading.set(true);
  try {
    const stats = await client.rpc<UsageStatsDto>("getUsageStats", {
      filter: {
        days: 30,
        ...(workspacePath ? { workspace: workspacePath } : {}),
      },
    });
    usageStats.set(stats);
  } catch {
    // Usage stats are optional diagnostics.
  } finally {
    usageLoading.set(false);
  }
}
