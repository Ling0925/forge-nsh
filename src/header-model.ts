export type HeaderStageMode = "chat" | "split" | "terminal";

export function nextHeaderStageMode(current: HeaderStageMode, isRegular: boolean): HeaderStageMode {
  if (!isRegular) return current === "chat" ? "terminal" : "chat";
  if (current === "chat") return "split";
  if (current === "split") return "terminal";
  return "chat";
}

export function headerStageActionLabel(current: HeaderStageMode, isRegular: boolean): string {
  if (!isRegular) return current === "chat" ? "切换到终端视图" : "返回对话视图";
  if (current === "chat") return "打开分屏终端（当前：对话视图）";
  if (current === "split") return "切换到终端视图（当前：分屏终端）";
  return "返回对话视图（当前：终端视图）";
}

export function hasUncommittedWorktreeChanges(status: { totalChanged?: number } | undefined): boolean {
  return (status?.totalChanged ?? 0) > 0;
}

export interface GitRefreshGuard {
  seq: number;
  currentSeq: number;
  sessionId: string;
  currentSessionId: string | undefined;
  checkoutPath: string;
  currentCheckoutPath: string | undefined;
}

export function isGitRefreshFresh(guard: GitRefreshGuard): boolean {
  return (
    guard.seq === guard.currentSeq &&
    guard.currentSessionId === guard.sessionId &&
    guard.currentCheckoutPath === guard.checkoutPath
  );
}

export type SettledOutcome<T> =
  | { status: "fulfilled"; value: T }
  | { status: "rejected"; reason?: unknown };

export interface GitRefreshSettlement<TStatus, TRepo, TDiff, TCommit, TPr, TScript> {
  gitStatus?: TStatus;
  gitRepo?: TRepo;
  gitDiff: TDiff;
  gitCommits: readonly TCommit[];
  prStatus?: TPr;
  stashEntries?: readonly string[];
  projectScripts?: readonly TScript[];
  selectedStagePaths: readonly string[];
}

export function resolveGitRefreshSettlement<
  TStatus extends { isGitRepo: boolean },
  TRepo,
  TDiff extends { isGitRepo: boolean; files: readonly { path: string }[]; totalAdded: number; totalRemoved: number },
  TCommit,
  TPr,
  TScript,
>(input: {
  status: SettledOutcome<TStatus>;
  repo: SettledOutcome<TRepo>;
  diff: SettledOutcome<TDiff>;
  log: SettledOutcome<{ commits: readonly TCommit[] }>;
  pr: SettledOutcome<TPr>;
  stash: SettledOutcome<{ entries?: readonly string[] }>;
  scripts: SettledOutcome<readonly TScript[]>;
  currentStatus: TStatus | undefined;
  currentSelectedPaths: readonly string[];
}): GitRefreshSettlement<TStatus, TRepo, TDiff, TCommit, TPr, TScript> {
  const nextStatus = input.status.status === "fulfilled" ? input.status.value : undefined;
  const isGitRepo = nextStatus?.isGitRepo ?? input.currentStatus?.isGitRepo ?? false;
  let nextDiff: TDiff;
  let nextSelectedPaths: readonly string[];
  if (input.diff.status === "fulfilled") {
    nextDiff = input.diff.value;
    const validPaths = new Set(input.diff.value.files.map((file) => file.path));
    nextSelectedPaths = input.currentSelectedPaths.filter((path) => validPaths.has(path));
  } else {
    nextDiff = { isGitRepo, files: [], totalAdded: 0, totalRemoved: 0 } as unknown as TDiff;
    nextSelectedPaths = [];
  }
  return {
    ...(nextStatus !== undefined ? { gitStatus: nextStatus } : {}),
    ...(input.repo.status === "fulfilled" ? { gitRepo: input.repo.value } : {}),
    gitDiff: nextDiff,
    gitCommits: input.log.status === "fulfilled" ? input.log.value.commits : [],
    ...(input.pr.status === "fulfilled" ? { prStatus: input.pr.value } : {}),
    ...(input.stash.status === "fulfilled" ? { stashEntries: input.stash.value.entries ?? [] } : {}),
    ...(input.scripts.status === "fulfilled" ? { projectScripts: input.scripts.value } : {}),
    selectedStagePaths: nextSelectedPaths,
  };
}

export function resolveAdoptedStageMode(input: {
  requestedOpenMode?: HeaderStageMode;
  currentStageMode: HeaderStageMode;
  startStageMode: HeaderStageMode;
  currentStageSeq: number;
  startStageSeq: number;
}): HeaderStageMode | undefined {
  if (input.currentStageSeq !== input.startStageSeq || input.currentStageMode !== input.startStageMode) {
    return undefined;
  }
  if (input.requestedOpenMode) return input.requestedOpenMode;
  return input.currentStageMode === "chat" ? "split" : undefined;
}

