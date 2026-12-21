export type HeaderStageMode = "chat" | "split" | "terminal";

export interface EffectiveStageModeInput {
  readonly stageMode: HeaderStageMode;
  readonly isRegular: boolean;
  readonly isPtyThread?: boolean;
}

/**
 * Resolves the visible stage mode for the current viewport and thread type.
 * PTY threads always render in full-screen terminal mode, and `"split"` maps to
 * `"terminal"` on compact viewports where split panes are not displayed.
 */
export function resolveEffectiveStageMode(input: EffectiveStageModeInput): HeaderStageMode {
  if (input.isPtyThread) return "terminal";
  if (!input.isRegular && input.stageMode === "split") return "terminal";
  return input.stageMode;
}

export interface MobileDraftSubmissionResult {
  readonly nextDraft: string;
  readonly sent: boolean;
}

/**
 * Preserves the mobile terminal draft whenever `sendRaw` fails to transmit over
 * a disconnected socket, clearing it only after a confirmed send.
 */
export function resolveMobileDraftSubmission(
  draft: string,
  sendSucceeded: boolean,
): MobileDraftSubmissionResult {
  if (sendSucceeded) {
    return { nextDraft: "", sent: true };
  }
  return { nextDraft: draft, sent: false };
}

export interface ScrollIntoViewInput {
  readonly itemTop: number;
  readonly itemHeight: number;
  readonly scrollOffsetY: number;
  readonly viewportHeight: number;
  readonly padding?: number;
}

/**
 * Computes the minimal next vertical scroll offset to keep a keyboard-selected
 * row within the visible scroll viewport, or `undefined` if already visible.
 */
export function computeScrollIntoViewOffset(input: ScrollIntoViewInput): number | undefined {
  const viewportHeight = Number.isFinite(input.viewportHeight) ? input.viewportHeight : 0;
  if (viewportHeight <= 0) return undefined;
  const padding = Math.max(0, Number.isFinite(input.padding) ? (input.padding ?? 0) : 0);
  const scrollOffsetY = Math.max(0, Number.isFinite(input.scrollOffsetY) ? input.scrollOffsetY : 0);
  const itemTop = Math.max(0, Number.isFinite(input.itemTop) ? input.itemTop : 0);
  const itemHeight = Math.max(0, Number.isFinite(input.itemHeight) ? input.itemHeight : 0);
  const itemBottom = itemTop + itemHeight;
  const viewTop = scrollOffsetY + padding;
  const viewBottom = scrollOffsetY + viewportHeight - padding;

  if (itemTop < viewTop) {
    const next = Math.max(0, itemTop - padding);
    return next === scrollOffsetY ? undefined : next;
  }
  if (itemBottom > viewBottom) {
    const next = Math.max(0, Math.min(itemTop - padding, itemBottom - viewportHeight + padding));
    return next === scrollOffsetY ? undefined : next;
  }
  return undefined;
}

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

export function shouldRequestDiffPatch(input: {
  inspectorOpen: boolean;
  reviewTab: string;
  changesSourceMode: string;
  includePatch?: boolean;
}): boolean {
  if (input.includePatch !== undefined) return input.includePatch;
  return input.inspectorOpen && input.reviewTab === "changes" && input.changesSourceMode !== "checkpoints";
}

export function canCoalesceGitRefresh(input: {
  bypassCoalesce: boolean;
  inFlightKey: string | undefined;
  reqKey: string;
  wantPatch: boolean;
  inFlightIncludePatch: boolean;
}): boolean {
  if (input.bypassCoalesce || !input.inFlightKey || input.inFlightKey !== input.reqKey) {
    return false;
  }
  return !input.wantPatch || input.inFlightIncludePatch;
}

export function needsDiffPatchUpgrade(input: {
  isGitRepo?: boolean;
  patchesLoaded: boolean;
}): boolean {
  return input.isGitRepo === true && !input.patchesLoaded;
}

export function formatSettledReason(reason: unknown): string {
  if (reason instanceof Error && reason.message.trim()) return reason.message.trim();
  if (typeof reason === "string" && reason.trim()) return reason.trim();
  return "Git Diff 对比失败";
}

export type SettledOutcome<T> =
  | { status: "fulfilled"; value: T }
  | { status: "rejected"; reason?: unknown };

export interface GitRefreshSettlement<TStatus, TRepo, TDiff, TCommit, TPr, TScript> {
  gitStatus?: TStatus;
  gitRepo?: TRepo;
  gitDiff: TDiff | undefined;
  gitDiffError?: string;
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
  mode?: "working" | "branch";
}): GitRefreshSettlement<TStatus, TRepo, TDiff, TCommit, TPr, TScript> {
  const nextStatus = input.status.status === "fulfilled" ? input.status.value : undefined;
  let nextDiff: TDiff | undefined;
  let nextDiffError: string | undefined;
  let nextSelectedPaths: readonly string[];
  if (input.diff.status === "fulfilled") {
    nextDiff = input.diff.value;
    nextDiffError = undefined;
    if (input.mode === undefined || input.mode === "working") {
      const validPaths = new Set(input.diff.value.files.map((file) => file.path));
      nextSelectedPaths = input.currentSelectedPaths.filter((path) => validPaths.has(path));
    } else {
      nextSelectedPaths = [...input.currentSelectedPaths];
    }
  } else {
    nextDiff = undefined;
    nextDiffError = formatSettledReason(input.diff.reason);
    nextSelectedPaths = [...input.currentSelectedPaths];
  }
  return {
    ...(nextStatus !== undefined ? { gitStatus: nextStatus } : {}),
    ...(input.repo.status === "fulfilled" ? { gitRepo: input.repo.value } : {}),
    gitDiff: nextDiff,
    ...(nextDiffError !== undefined ? { gitDiffError: nextDiffError } : {}),
    gitCommits: input.log.status === "fulfilled" ? input.log.value.commits : [],
    ...(input.pr.status === "fulfilled" ? { prStatus: input.pr.value } : {}),
    ...(input.stash.status === "fulfilled" ? { stashEntries: input.stash.value.entries ?? [] } : {}),
    ...(input.scripts.status === "fulfilled" ? { projectScripts: input.scripts.value } : {}),
    selectedStagePaths: nextSelectedPaths,
  };
}

export type GitCommitScopeResolution =
  | { ok: true; stageAll: boolean; paths?: readonly string[] }
  | { ok: false; reason: string };

export function resolveGitCommitScope(input: {
  selectedStagePaths: readonly string[];
  gitDiffAvailable: boolean;
  gitDiffError?: string;
}): GitCommitScopeResolution {
  if (!input.gitDiffAvailable || input.gitDiffError !== undefined) {
    return {
      ok: false,
      reason: input.gitDiffError
        ? `无法提交：Diff 对比失败（${input.gitDiffError}），请先刷新或切回工作区`
        : "无法提交：工作区 Diff 尚未就绪，请稍候或刷新后重试",
    };
  }
  if (input.selectedStagePaths.length > 0) {
    return { ok: true, stageAll: false, paths: [...input.selectedStagePaths] };
  }
  return { ok: true, stageAll: true };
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

export type WorkbenchLayoutTier = "compact" | "medium" | "wide";

export interface WorkbenchLayout {
  readonly tier: WorkbenchLayoutTier;
  readonly dockSidebar: boolean;
  readonly dockInspector: boolean;
}

/**
 * Resolves whether Sidebar and Inspector dock inline or slide over as overlays.
 * Prevents NSH `regular` sizeClass on ~700-1199px screens (foldables, tablets,
 * Chrome Desktop Mode) from squeezing CenterStage and clipping Inspector off-screen.
 */
export function resolveWorkbenchLayout(
  viewportWidth: number,
  sizeClass: "compact" | "regular",
): WorkbenchLayout {
  const width = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1440;
  if (sizeClass !== "regular" || width < 900) {
    return { tier: "compact", dockSidebar: false, dockInspector: false };
  }
  if (width < 1200) {
    return { tier: "medium", dockSidebar: true, dockInspector: false };
  }
  return { tier: "wide", dockSidebar: true, dockInspector: true };
}

export type EffectiveDiffLayoutMode = "unified" | "split";

export interface EffectiveDiffLayoutInput {
  readonly requested: EffectiveDiffLayoutMode;
  readonly isRegular: boolean;
  readonly reviewWidth: number;
  readonly compact?: boolean;
}

export interface EffectiveDiffLayout {
  readonly canSplitDiff: boolean;
  readonly layout: EffectiveDiffLayoutMode;
}

/**
 * Gates split diff layout by effective review drawer width so DiffView always
 * falls back to unified mode whenever the split toggle is unavailable.
 */
export function resolveEffectiveDiffLayout(input: EffectiveDiffLayoutInput): EffectiveDiffLayout {
  const width = Number.isFinite(input.reviewWidth) && input.reviewWidth > 0 ? input.reviewWidth : 0;
  const canSplitDiff = !input.compact && input.isRegular && width >= 500;
  return {
    canSplitDiff,
    layout: canSplitDiff ? input.requested : "unified",
  };
}

export interface HeaderDensity {
  readonly showWorkspacePrefix: boolean;
  readonly showTitleMinWidth: boolean;
  readonly showSeparateFilesButtons: boolean;
  readonly showDiffText: boolean;
  readonly showBranchText: boolean;
}

/** Adapts CenterHeader chrome to the measured header container width so left/right groups never collide. */
export function resolveHeaderDensity(headerWidth: number, isRegular: boolean): HeaderDensity {
  const width = Number.isFinite(headerWidth) && headerWidth > 0 ? headerWidth : (isRegular ? 900 : 390);
  if (!isRegular) {
    return {
      showWorkspacePrefix: false,
      showTitleMinWidth: false,
      showSeparateFilesButtons: false,
      showDiffText: false,
      showBranchText: false,
    };
  }
  return {
    showSeparateFilesButtons: width >= 520,
    showTitleMinWidth: width >= 560,
    showDiffText: width >= 620,
    showWorkspacePrefix: width >= 700,
    showBranchText: width >= 760,
  };
}

export interface TerminalHeaderBudgetInput {
  readonly paneWidth: number;
  readonly hasFailedExit?: boolean;
  readonly hasRestartButton?: boolean;
  readonly hasSettleButton?: boolean;
  readonly hasDockControls?: boolean;
}

/**
 * Keeps TerminalPane secondary controls inside the compact overflow menu until
 * the measured pane width fits the inline toolbar, conditional buttons, and a readable title.
 */
export function shouldUseCompactTerminalActions(input: TerminalHeaderBudgetInput): boolean {
  const width = Number.isFinite(input.paneWidth) && input.paneWidth > 0 ? input.paneWidth : 0;
  let requiredWidth = 720;
  if (input.hasFailedExit) requiredWidth += 88;
  if (input.hasRestartButton) requiredWidth += 68;
  if (input.hasSettleButton) requiredWidth += 36;
  if (input.hasDockControls) requiredWidth += 124;
  return width < requiredWidth;
}

export interface ModalLayoutOptions {
  preferredMaxWidth: number;
  preferredTopMargin: number;
  preferredScrollMaxHeight: number;
  chromeHeight: number;
  horizontalMargin?: number;
  minVerticalMargin?: number;
  minScrollHeight?: number;
}

export interface ModalLayout {
  readonly dialogWidth: number;
  readonly marginTop: number;
  readonly marginBottom: number;
  readonly cardMaxHeight: number;
  readonly scrollMaxHeight: number;
  readonly compact: boolean;
}

/**
 * Computes viewport-clamped width, vertical margins, card max-height, and inner
 * scroll max-height so modal headers and footers always stay visible on screen.
 */
export function computeModalLayout(
  viewportWidth: number,
  viewportHeight: number,
  options: ModalLayoutOptions,
): ModalLayout {
  const vw = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1440;
  const vh = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 900;
  const compact = vw < 640 || vh < 760;
  const horizontalMargin = options.horizontalMargin ?? (vw < 640 ? 10 : 16);
  const dialogWidth = Math.max(260, Math.min(options.preferredMaxWidth, Math.floor(vw - horizontalMargin * 2)));
  const minVerticalMargin = options.minVerticalMargin ?? 12;
  const marginTop = vh < 720
    ? minVerticalMargin
    : Math.min(options.preferredTopMargin, Math.max(minVerticalMargin, Math.round((vh - 600) * 0.25)));
  const marginBottom = minVerticalMargin;
  const cardMaxHeight = Math.max(200, Math.floor(vh - marginTop - marginBottom));
  const availableScroll = cardMaxHeight - options.chromeHeight;
  const minScroll = Math.min(options.minScrollHeight ?? 120, Math.max(80, availableScroll));
  const scrollMaxHeight = Math.max(minScroll, Math.min(options.preferredScrollMaxHeight, availableScroll));
  return {
    dialogWidth,
    marginTop,
    marginBottom,
    cardMaxHeight,
    scrollMaxHeight,
    compact,
  };
}
