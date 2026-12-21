import { batch, Clipboard, computed, effect, horizontalSizeClass, setColorScheme, signal, Storage } from "nsh";
import { describeToolTitleZh, ptyReasonLabelZh } from "./copy";
import {
  type AggregatedFileChange,
  aggregateSessionChanges,
  ATTENTION_PRIORITY,
  type AttentionState,
  computeSessionAttention,
  type ProjectGroup,
  rollupAttention,
  type SessionAttention,
  type SessionDiffAggregate,
  workspaceDisplayName,
  type WorkspaceGroup,
} from "./fleet";
import { clampText, errorText, formatNumber, permissionLabel } from "./format";
import { resolveWorkbenchLayout } from "./header-model";
import {
  fleetAllowWorkspace,
  fleetDeleteThreadMeta,
  fleetGetMetaFull,
  fleetPatchState,
  fleetUpsertThreadMeta,
  gitCreateScratch,
  gitCreateWorktree,
  gitRemoveWorktree,
  type ThreadIsolation,
  type ThreadMeta,
} from "./git-client";
import {
  allAttentionPanes,
  authPhase,
  blockedPaneForThread,
  checkAuthAndAutoPair,
  closePane,
  connectFleetEvents,
  focusPane,
  holdPairingGate,
  onFleetMetaEvent,
  paneAttentionForThread,
  panesForThread,
  ptyAttentionCounts,
  reconnectFleetEventsNow,
  refreshPtyState,
  setStageMode,
  spawnThreadPane,
  stageMode,
} from "./pty-store";
import {
  type AdvisorRequest,
  type AgentEvent,
  type ApprovalRequest,
  type ConfigureInput,
  type ConnectResponse,
  type DispatcherEvent,
  type DispatcherNoticePayload,
  ForgeApiClient,
  type HostEvent,
  type HostState,
  type ImageAttachment,
  type InputQueueSnapshot,
  isAuthFailureError,
  type ModelAccessResult,
  type OutboxItem,
  type PermissionPreference,
  type Project,
  type PublicProviderPreset,
  type PublicSettings,
  type QueuedInput,
  type RemoveProjectInput,
  requestId,
  type RunHandle,
  type SaveProjectInput,
  type SessionPage,
  type SessionPageRequest,
  type SessionSnapshot,
  type SessionStatus,
  type SessionSummary,
  type Suggestion,
  type SuperAgentState,
  type TaskPlan,
  type ThemePreference,
  type WorkItem,
  type WorkspaceDirectoryPage,
} from "./protocol";
import {
  bindHoverCapability,
  type HoverWindowLike,
  readInitialHoverCapability,
} from "./hover-capability";
import {
  createFleetHelloFallback,
  createWorkspaceAllowDeduper,
} from "./refresh-coordinator";
import { syncRuntimeThemePreset, themePreset } from "./theme";
import {
  normalizeThemePreset,
  THEME_PRESET_STORAGE_KEY,
  type ThemePreset,
} from "./theme-presets";

export { themePreset };
export type { ThreadIsolation, ThreadMeta };
import {
  buildWorkspaceCards,
  bumpSelectionSeq,
  canApplyAsyncSelection,
  canNavBack,
  canNavForward,
  clearSessionDraftInStore,
  createNavHistory,
  createSelectionGuardState,
  createSessionDraftStore,
  deserializeDraftStore,
  getDraftSessionIds,
  groupSidebarThreads,
  type GroupSidebarThreadsResult,
  type NavHistoryState,
  pushNavHistory,
  reconcileNavHistory,
  reconcileSessionSelection,
  resolveSessionDefaultWorkspace,
  type SelectionGuardState,
  serializeDraftStore,
  type SessionDraftStore,
  saveSessionDraftToStore,
  shouldReselectAfterRefresh,
  type SidebarAttentionState,
  stepNavHistory,
  transitionSelectSessionWithDraft,
  transitionToEmptyWorkbench,
  type WorkspaceCard,
} from "./sidebar-model";
import {
  beginSessionRequest,
  buildRefreshPageRequest,
  clearSessionStale,
  completeSessionRequest,
  consumeTailReconcileAfterPrepend,
  createEmptySessionPageInfo,
  createSessionPageSyncState,
  createStaleSessionTracker,
  fetchSessionPageWithPolicy,
  isSessionStale,
  markSessionStale,
  mergeEarlierSessionPage,
  mergeSessionMetadata,
  reconcileCommittedPageMetadata,
  recordSessionMetadataMutation,
  shouldCommitSessionResponse,
  shouldSkipSessionRefresh,
} from "./session-pagination";
import {
  type AssistantTranscriptItem,
  buildTranscriptItems,
  extractToolActivity,
  type ReasoningTranscriptItem,
  reconcileRunFinishedState,
  reconcileStartRunAck,
  resolveFailureRetryInput,
  type RunAttemptInputState,
  type TranscriptItem,
  type UserTranscriptItem,
} from "./transcript";
import { buildHistoryMetadataIndex, type HistoryMetadataIndex } from "./transcript-actions";
import { showToast } from "./toast";

export type {
  AggregatedFileChange,
  AttentionState,
  GroupSidebarThreadsResult,
  NavHistoryState,
  ProjectGroup,
  SessionAttention,
  SessionDiffAggregate,
  TranscriptItem,
  WorkspaceCard,
  WorkspaceGroup,
};

export type ConnectionState = "connecting" | "online" | "offline";
export type SocketState = "connecting" | "live" | "offline";
export type BusyAction =
  | "create"
  | "send"
  | "steer"
  | "queue"
  | "queue_pause"
  | "queue_cancel"
  | "cancel"
  | "approval_approve"
  | "approval_reject"
  | "refresh"
  | "permission"
  | "sessionOp";

export type ReviewTab = "changes" | "files" | "agents" | "info";
export type RunningSubmitMode = "steer" | "queue";

export interface SubAgentLiveState {
  childSessionId: string;
  parentSessionId: string;
  status: SessionStatus;
  model?: string;
  summary?: string;
  currentTool?: string;
  progressText?: string;
  updatedAt: string;
}

export interface RunUiState {
  runId?: string;
  status?: SessionStatus;
  streamingText: string;
  streamingReasoning: string;
  streamingGenerationId?: string;
  streamingMessageIndex?: number;
  streamingBaselineMessages?: number;
  streamingSettling?: boolean;
  optimisticUserMessage?: {
    text: string;
    timestamp?: string;
    attachments?: number;
    baselineMessages: number;
  };
  pendingApproval?: ApprovalRequest;
  currentTool?: string;
  currentToolTarget?: string;
  toolPreviewStats?: {
    argsChars?: number;
    linesAdded?: number;
    linesRemoved?: number;
  };
  activity?: string;
  error?: string;
  model?: string;
  permission?: string;
  usageLabel?: string;
  contextLabel?: string;
  contextPercent?: number;
  plan?: TaskPlan;
  lastEventAt?: string;
  lastAttempt?: RunAttemptInputState;
}

const EMPTY_RUN: RunUiState = {
  streamingText: "",
  streamingReasoning: "",
};

const STORAGE_FLEET_KEY = "forge-nsh:fleet-meta:v1";
const STORAGE_COMPOSER_KEY = "forge-nsh:composer-drafts:v1";
const STORAGE_ACTIVE_SESSION_KEY = "forge-nsh:active-session:v1";

interface PersistedFleetMeta {
  settled?: Record<string, string>;
  snoozed?: Record<string, number>;
  workspaces?: string[];
  collapsedWorkspaces?: string[];
  collapsedProjects?: string[];
  sidebarWidth?: number;
  reviewWidth?: number;
}

export const client = new ForgeApiClient();
interface ViewportGlobal {
  window?: {
    innerWidth?: number;
    innerHeight?: number;
    visualViewport?: {
      width?: number;
      height?: number;
      addEventListener?: (type: string, listener: () => void) => void;
    };
    addEventListener?: (type: string, listener: () => void) => void;
  };
  document?: {
    visibilityState?: string;
    addEventListener?: (type: string, listener: () => void) => void;
  };
}

function readViewportWin(): ViewportGlobal["window"] | undefined {
  return typeof globalThis !== "undefined"
    ? (globalThis as unknown as ViewportGlobal).window
    : undefined;
}

function readInitialViewportWidth(): number {
  const win = readViewportWin();
  return typeof win?.innerWidth === "number" && Number.isFinite(win.innerWidth) && win.innerWidth > 0
    ? Math.round(win.innerWidth)
    : 1440;
}

function readInitialViewportHeight(): number {
  const win = readViewportWin();
  const candidates = [win?.innerHeight, win?.visualViewport?.height].filter(
    (v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0,
  );
  return candidates.length > 0 ? Math.round(Math.min(...candidates)) : 900;
}

export const viewportWidth = signal<number>(readInitialViewportWidth());
export const viewportHeight = signal<number>(readInitialViewportHeight());
export const canHover = signal<boolean>(readInitialHoverCapability(readViewportWin() as HoverWindowLike | undefined));

export function setCanHover(next: boolean): void {
  if (canHover() !== next) canHover.set(next);
}

export function setViewportWidth(width: number): void {
  if (Number.isFinite(width) && width > 0) {
    const rounded = Math.round(width);
    if (viewportWidth() !== rounded) viewportWidth.set(rounded);
  }
}

export function setViewportHeight(height: number): void {
  if (Number.isFinite(height) && height > 0) {
    const rounded = Math.round(height);
    if (viewportHeight() !== rounded) viewportHeight.set(rounded);
  }
}

export function setViewportSize(width: number, height: number): void {
  batch(() => {
    setViewportWidth(width);
    setViewportHeight(height);
  });
}

function readLocalStorageItem(key: string): string | undefined {
  try {
    const win = readViewportWin() as { localStorage?: { getItem?: (k: string) => string | null } } | undefined;
    const value = win?.localStorage?.getItem?.(key);
    return typeof value === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}

function writeLocalStorageItem(key: string, value: string): void {
  try {
    const win = readViewportWin() as { localStorage?: { setItem?: (k: string, v: string) => void } } | undefined;
    win?.localStorage?.setItem?.(key, value);
  } catch {
    // Ignore storage access errors in restricted contexts.
  }
}

const initialThemePreset = normalizeThemePreset(readLocalStorageItem(THEME_PRESET_STORAGE_KEY));
let themePresetTouched = false;
syncRuntimeThemePreset(initialThemePreset);
export const connectionState = signal<ConnectionState>("connecting");
export const socketState = signal<SocketState>("connecting");
export const connectInfo = signal<ConnectResponse | undefined>();
export const workspace = signal("");
export const registeredWorkspaces = signal<readonly string[]>([]);
export const collapsedWorkspaces = signal<ReadonlySet<string>>(new Set());
export const collapsedProjects = signal<ReadonlySet<string>>(new Set());
export const showArchivedSessions = signal(false);

export const projects = signal<readonly Project[]>([]);
export const projectsBusy = signal(false);
export const projectDialogOpen = signal(false);
export const editingProjectId = signal<string | undefined>();

export const botSessionId = signal<string | undefined>();
export const botOpening = signal(false);
export const liveDispatcherNotices = signal<
  Record<string, readonly { timestamp: string; notice: DispatcherNoticePayload }[]>
>({});
export const childApprovalBusy = signal<ReadonlyMap<string, "approve" | "reject">>(new Map());

export const sessions = signal<readonly SessionSummary[]>([]);
export const snapshots = signal<Record<string, SessionSnapshot>>({});
export const activeSessionId = signal<string | undefined>();
export const runStates = signal<Record<string, RunUiState>>({});

// Fine-grained per-session streaming buffers: isolate high-frequency token deltas from global runStates
// so sidebar/inbox/workspace computeds never recompute on every LLM token.
function createStringSignal() {
  return signal("");
}
type StringSignal = ReturnType<typeof createStringSignal>;

const streamTextSignals = new Map<string, StringSignal>();
const streamReasoningSignals = new Map<string, StringSignal>();
const pendingTextDeltas = new Map<string, { text: string; reset: boolean }>();
const pendingReasoningDeltas = new Map<string, { text: string; reset: boolean }>();
let streamFlushTimer: ReturnType<typeof setTimeout> | undefined;

function getStreamTextSignal(sessionId: string): StringSignal {
  let sig = streamTextSignals.get(sessionId);
  if (!sig) {
    sig = createStringSignal();
    streamTextSignals.set(sessionId, sig);
  }
  return sig;
}

function getStreamReasoningSignal(sessionId: string): StringSignal {
  let sig = streamReasoningSignals.get(sessionId);
  if (!sig) {
    sig = createStringSignal();
    streamReasoningSignals.set(sessionId, sig);
  }
  return sig;
}

function readStreamText(sessionId: string): string {
  return getStreamTextSignal(sessionId)();
}

function readStreamReasoning(sessionId: string): string {
  return getStreamReasoningSignal(sessionId)();
}

function peekStreamText(sessionId: string): string {
  const base = streamTextSignals.get(sessionId)?.() ?? "";
  const pending = pendingTextDeltas.get(sessionId);
  if (!pending) return base;
  return pending.reset ? pending.text : appendLimited(base, pending.text, 131072);
}

function peekStreamReasoning(sessionId: string): string {
  const base = streamReasoningSignals.get(sessionId)?.() ?? "";
  const pending = pendingReasoningDeltas.get(sessionId);
  if (!pending) return base;
  return pending.reset ? pending.text : appendLimited(base, pending.text, 32768);
}

function setStreamBuffersImmediate(sessionId: string, nextText?: string, nextReasoning?: string): void {
  if (nextText !== undefined) {
    pendingTextDeltas.delete(sessionId);
    const sig = streamTextSignals.get(sessionId);
    if (sig || nextText.length > 0) getStreamTextSignal(sessionId).set(nextText);
  }
  if (nextReasoning !== undefined) {
    pendingReasoningDeltas.delete(sessionId);
    const sig = streamReasoningSignals.get(sessionId);
    if (sig || nextReasoning.length > 0) getStreamReasoningSignal(sessionId).set(nextReasoning);
  }
}

function flushStreamBuffers(): void {
  if (streamFlushTimer !== undefined) {
    clearTimeout(streamFlushTimer);
    streamFlushTimer = undefined;
  }
  if (pendingTextDeltas.size === 0 && pendingReasoningDeltas.size === 0) return;
  const textEntries = Array.from(pendingTextDeltas.entries());
  const reasoningEntries = Array.from(pendingReasoningDeltas.entries());
  pendingTextDeltas.clear();
  pendingReasoningDeltas.clear();
  batch(() => {
    for (const [sid, delta] of textEntries) {
      const sig = getStreamTextSignal(sid);
      sig.set(delta.reset ? delta.text : appendLimited(sig(), delta.text, 131072));
    }
    for (const [sid, delta] of reasoningEntries) {
      const sig = getStreamReasoningSignal(sid);
      sig.set(delta.reset ? delta.text : appendLimited(sig(), delta.text, 32768));
    }
  });
}

function scheduleStreamFlush(): void {
  if (streamFlushTimer !== undefined) return;
  streamFlushTimer = setTimeout(flushStreamBuffers, 24);
}

function queueStreamDelta(kind: "text" | "reasoning", sessionId: string, chunk: string, reset: boolean): void {
  const map = kind === "text" ? pendingTextDeltas : pendingReasoningDeltas;
  const maxLen = kind === "text" ? 131072 : 32768;
  const prev = map.get(sessionId);
  if (!prev || reset) {
    map.set(sessionId, { text: chunk.slice(0, maxLen), reset });
  } else {
    map.set(sessionId, { text: appendLimited(prev.text, chunk, maxLen), reset: prev.reset });
  }
  scheduleStreamFlush();
}

const MAX_CACHED_SNAPSHOTS = 24;
const snapshotLruOrder: string[] = [];
export const inputQueues = signal<Record<string, InputQueueSnapshot>>({});
export const subAgentStates = signal<Record<string, SubAgentLiveState>>({});
export const settledMap = signal<Record<string, string>>({});
export const snoozedMap = signal<Record<string, number>>({});

export const composerText = signal("");
export const composerRunMode = signal<"build" | "plan">("build");
export const composerModelOverride = signal<string | undefined>();
export const composerImages = signal<readonly ImageAttachment[]>([]);
export const recentPrompts = signal<readonly string[]>([]);
export const runningSubmitMode = signal<RunningSubmitMode>("steer");
export const composerFocusTick = signal(0);
export const transcriptSearchOpen = signal(false);
export const transcriptSearchQuery = signal("");
const busyActions = signal<ReadonlySet<BusyAction>>(new Set());
export const sidebarOpen = signal(false);
export const sidebarCollapsed = signal(false);
export const inspectorOpen = signal(false);
export const reviewTab = signal<ReviewTab>("changes");
export const sidebarWidth = signal(252);
export const reviewWidth = signal(400);
export const navHistory = signal<NavHistoryState>(createNavHistory());
export const explicitEmptyWorkbench = signal(false);
export const activeCarouselCardKey = signal<string | undefined>(undefined);

export const commandPaletteOpen = signal(false);
export const quickOpenDialogOpen = signal(false);
export const shortcutsDialogOpen = signal(false);
export const workspaceBrowserOpen = signal(false);
export const pendingBoardOpen = signal(false);
export const renameTargetSessionId = signal<string | undefined>();
export const removeWorktreeTargetSessionId = signal<string | undefined>();
export const newThreadDialogOpen = signal(false);
export const newThreadDefaultWorkspace = signal<string | undefined>();
export const newThreadDefaultProjectId = signal<string | undefined>();

export const threadMetaMap = signal<Record<string, ThreadMeta>>({});
export const superAgentState = signal<SuperAgentState | undefined>();
export const workItems = signal<readonly WorkItem[]>([]);
export const suggestions = signal<readonly Suggestion[]>([]);
export const outboxItems = signal<readonly OutboxItem[]>([]);
export const superAgentBusy = signal(false);

export const permissionMode = signal<PermissionPreference>("workspace");
export const scrollToBottomTick = signal(0);
export const lastError = signal<string | undefined>();
export const lastCursor = signal(0);

export function isBusy(action: BusyAction): boolean {
  return busyActions().has(action);
}

function setBusy(action: BusyAction, active: boolean): void {
  const next = new Set(busyActions());
  if (active) next.add(action);
  else next.delete(action);
  busyActions.set(next);
}

export function isWorkingStatus(status: string | undefined): boolean {
  return status === "running" || status === "awaiting_approval";
}

function persistFleetMeta(): void {
  const payload: PersistedFleetMeta = {
    settled: settledMap(),
    snoozed: snoozedMap(),
    workspaces: [...registeredWorkspaces()],
    collapsedWorkspaces: Array.from(collapsedWorkspaces()),
    collapsedProjects: Array.from(collapsedProjects()),
    sidebarWidth: sidebarWidth(),
    reviewWidth: reviewWidth(),
  };
  void Storage.setItem(STORAGE_FLEET_KEY, JSON.stringify(payload)).catch(() => {
    // Storage quota or private browsing errors should not interrupt the workbench.
  });
}

async function hydrateFleetMeta(): Promise<void> {
  try {
    if (!themePresetTouched) {
      const storedPreset = await Storage.getItem(THEME_PRESET_STORAGE_KEY);
      if (storedPreset !== null && storedPreset !== undefined && !themePresetTouched) {
        const nextPreset = normalizeThemePreset(storedPreset);
        const changed = nextPreset !== themePreset();
        syncRuntimeThemePreset(nextPreset);
        if (changed) {
          writeLocalStorageItem(THEME_PRESET_STORAGE_KEY, nextPreset);
        }
      }
    }
    const raw = await Storage.getItem(STORAGE_FLEET_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as PersistedFleetMeta;
    batch(() => {
      if (parsed.settled && typeof parsed.settled === "object") settledMap.set(parsed.settled);
      if (parsed.snoozed && typeof parsed.snoozed === "object") snoozedMap.set(parsed.snoozed);
      if (Array.isArray(parsed.workspaces)) {
        registeredWorkspaces.set(parsed.workspaces.filter((item): item is string => typeof item === "string" && item.trim().length > 0));
      }
      if (Array.isArray(parsed.collapsedWorkspaces)) {
        collapsedWorkspaces.set(new Set(parsed.collapsedWorkspaces.filter((item): item is string => typeof item === "string")));
      }
      if (Array.isArray(parsed.collapsedProjects)) {
        collapsedProjects.set(new Set(parsed.collapsedProjects.filter((item): item is string => typeof item === "string")));
      }
      if (typeof parsed.sidebarWidth === "number" && Number.isFinite(parsed.sidebarWidth)) {
        sidebarWidth.set(Math.max(220, Math.min(340, Math.round(parsed.sidebarWidth))));
      }
      if (typeof parsed.reviewWidth === "number" && Number.isFinite(parsed.reviewWidth)) {
        const normalizedReviewWidth = parsed.reviewWidth < 360
          ? 400
          : Math.min(640, Math.round(parsed.reviewWidth));
        reviewWidth.set(normalizedReviewWidth);
      }
    });
  } catch {
    // Ignore malformed persisted metadata.
  }
}

export function setSidebarWidth(size: number): void {
  const clamped = Math.max(220, Math.min(340, Math.round(size)));
  sidebarWidth.set(clamped);
  persistFleetMeta();
}

export function setReviewWidth(size: number): void {
  const clamped = Math.max(360, Math.min(640, Math.round(size)));
  reviewWidth.set(clamped);
  persistFleetMeta();
}

export type GlobalModalId =
  | "commandPalette"
  | "quickOpen"
  | "shortcuts"
  | "workspaceBrowser"
  | "pendingBoard"
  | "rename"
  | "removeWorktree"
  | "newThread"
  | "project";

function currentWorkbenchLayout() {
  return resolveWorkbenchLayout(viewportWidth(), horizontalSizeClass());
}

export function closeAllModals(except?: GlobalModalId): void {
  batch(() => {
    if (except !== "commandPalette") commandPaletteOpen.set(false);
    if (except !== "quickOpen") quickOpenDialogOpen.set(false);
    if (except !== "shortcuts") shortcutsDialogOpen.set(false);
    if (except !== "workspaceBrowser") workspaceBrowserOpen.set(false);
    if (except !== "pendingBoard") pendingBoardOpen.set(false);
    if (except !== "rename") renameTargetSessionId.set(undefined);
    if (except !== "removeWorktree") removeWorktreeTargetSessionId.set(undefined);
    if (except !== "newThread") newThreadDialogOpen.set(false);
    if (except !== "project") projectDialogOpen.set(false);
    sidebarOpen.set(false);
    if (!currentWorkbenchLayout().dockInspector) {
      inspectorOpen.set(false);
    }
  });
}

export function openSidebarDrawer(): void {
  batch(() => {
    if (currentWorkbenchLayout().dockSidebar) {
      sidebarCollapsed.set(false);
      sidebarOpen.set(false);
      return;
    }
    inspectorOpen.set(false);
    sidebarOpen.set(true);
  });
}

export function toggleSidebarDrawer(): void {
  batch(() => {
    if (currentWorkbenchLayout().dockSidebar) {
      sidebarCollapsed.update((v) => !v);
      return;
    }
    const next = !sidebarOpen();
    if (next) inspectorOpen.set(false);
    sidebarOpen.set(next);
  });
}

export function toggleInspectorDrawer(): void {
  batch(() => {
    const next = !inspectorOpen();
    if (next && !currentWorkbenchLayout().dockSidebar) {
      sidebarOpen.set(false);
    }
    inspectorOpen.set(next);
  });
}

export function openPendingBoard(): void {
  batch(() => {
    closeAllModals("pendingBoard");
    sidebarOpen.set(false);
    pendingBoardOpen.set(true);
  });
}

export function focusComposer(): void {
  composerFocusTick.update((n) => n + 1);
}

export function insertTextIntoComposer(
  snippet: string,
  options?: { readonly focus?: boolean; readonly separator?: string },
): void {
  const cleaned = snippet;
  if (!cleaned) return;
  const current = composerText();
  const sep = options?.separator ?? (current.endsWith("\n") ? "" : "\n");
  const next = current.trim().length > 0
    ? `${current.trimEnd()}${sep}${cleaned}`
    : cleaned;
  composerText.set(next);
  if (options?.focus !== false) {
    focusComposer();
  }
}

export function openReview(tab?: ReviewTab): void {
  batch(() => {
    if (tab) reviewTab.set(tab);
    if (!currentWorkbenchLayout().dockSidebar) {
      sidebarOpen.set(false);
    }
    inspectorOpen.set(true);
  });
}

export type SettingsLoadState = "idle" | "loading" | "ready" | "error";

export const coreSettings = signal<PublicSettings | undefined>();
export const availableModels = signal<readonly string[]>([]);
export const settingsOpen = signal(false);
export type SettingsSection = "provider" | "general" | "superagent" | "integrations" | "security";
export const settingsSection = signal<SettingsSection>("provider");
export const settingsLoadState = signal<SettingsLoadState>("idle");
export const settingsLoadError = signal<string | undefined>();

/** Settings writes require both a live Core and a fresh authoritative read. */
export const settingsWritable = computed(() =>
  connectionState() === "online" &&
  settingsLoadState() === "ready" &&
  coreSettings() !== undefined
);

export function isPtyThread(sessionId: string | undefined): boolean {
  if (!sessionId) return false;
  return sessionId.startsWith("pty:") || threadMetaMap()[sessionId]?.kind === "pty";
}

export const activeSnapshot = computed<SessionSnapshot | undefined>(() => {
  const id = activeSessionId();
  if (!id) return undefined;
  const real = snapshots()[id];
  if (real) return real;
  const meta = threadMetaMap()[id];
  if (meta?.kind === "pty") {
    return {
      version: 1,
      id,
      title: meta.title || meta.preset || "终端",
      workspace: meta.worktreePath || meta.workspace,
      originWorkspace: meta.repoRoot || meta.workspace,
      model: meta.machine ? `hc:${meta.machine}` : (meta.preset || "terminal"),
      createdAt: meta.createdAt || meta.updatedAt || new Date().toISOString(),
      updatedAt: meta.updatedAt || new Date().toISOString(),
      status: "idle",
      archived: meta.archived,
      messages: [],
      events: [],
    };
  }
  return undefined;
});

export const activeThreadMeta = computed<ThreadMeta | undefined>(() => {
  const id = activeSessionId();
  return id ? threadMetaMap()[id] : undefined;
});

export function projectById(projectId: string | undefined): Project | undefined {
  if (!projectId) return undefined;
  return projects().find((p) => p.id === projectId);
}

export const activeProject = computed<Project | undefined>(() => {
  const pid = activeSnapshot()?.projectId;
  return projectById(pid);
});

export function openProjectDialog(projectId?: string): void {
  batch(() => {
    editingProjectId.set(projectId);
    projectDialogOpen.set(true);
  });
}

export const selectableModels = computed<readonly string[]>(() => {
  const seen = new Set<string>();
  const list: string[] = [];
  const push = (value: string | undefined) => {
    const trimmed = value?.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    list.push(trimmed);
  };
  push(composerModelOverride());
  push(activeSnapshot()?.model);
  push(coreSettings()?.model);
  for (const source of coreSettings()?.providerSources ?? []) {
    push(source.model);
  }
  for (const model of availableModels()) {
    push(model);
  }
  return list;
});

export function threadMetaFor(sessionId: string | undefined): ThreadMeta | undefined {
  return sessionId ? threadMetaMap()[sessionId] : undefined;
}

export const activeWorkingSessionIds = computed<readonly string[]>(() => {
  const ids: string[] = [];
  for (const session of sessions()) {
    const status = runStates()[session.id]?.status ?? session.status;
    if (isWorkingStatus(status)) ids.push(session.id);
  }
  return ids;
});

export const pendingOutbox = computed<readonly OutboxItem[]>(() =>
  outboxItems().filter((item) => item.state === "pending"),
);

export const pendingSuggestions = computed<readonly Suggestion[]>(() =>
  suggestions().filter((item) => item.state === "pending"),
);

export function openNewThreadDialog(targetWorkspace?: string, targetProjectId?: string): void {
  batch(() => {
    const proj = projectById(targetProjectId);
    newThreadDefaultProjectId.set(proj?.id);
    newThreadDefaultWorkspace.set(proj?.primaryWorkspace || targetWorkspace || workspace() || connectInfo()?.workspace);
    newThreadDialogOpen.set(true);
  });
}

export const activeRun = computed<RunUiState>(() => {
  const id = activeSessionId();
  return (id ? runStates()[id] : undefined) ?? EMPTY_RUN;
});

export const activeStatus = computed<SessionStatus | undefined>(() =>
  activeRun().status ?? activeSnapshot()?.status
);

export const activeWorking = computed(() => isWorkingStatus(activeStatus()));

export const activeQueue = computed<InputQueueSnapshot | undefined>(() => {
  const id = activeSessionId();
  return id ? inputQueues()[id] : undefined;
});

export const activeQueuedItems = computed<readonly QueuedInput[]>(() =>
  (activeQueue()?.items ?? []).filter((item) => item.state === "queued" || item.state === "bound" || item.state === "blocked")
);

export const activePlan = computed<TaskPlan | undefined>(() =>
  activeRun().plan ?? activeSnapshot()?.plan
);

export const activeDiff = computed<SessionDiffAggregate>(() =>
  aggregateSessionChanges(activeSnapshot())
);

export const activeAdvisorRequests = computed<readonly AdvisorRequest[]>(() =>
  (activeSnapshot()?.advisorRequests ?? []).filter((req) => req.status === "pending")
);

export const effectivePermission = computed<PermissionPreference>(() =>
  (activeRun().permission as PermissionPreference | undefined) ?? permissionMode(),
);

export const sortedSessions = computed<readonly SessionSummary[]>(() => {
  const forgeList = sessions();
  const existingIds = new Set(forgeList.map((s) => s.id));
  const syntheticPty: SessionSummary[] = [];
  for (const meta of Object.values(threadMetaMap())) {
    if (meta.kind !== "pty" || existingIds.has(meta.sessionId)) continue;
    const panes = panesForThread(meta.sessionId);
    const latestPaneTime = panes.reduce((max, p) => (p.updatedAt > max ? p.updatedAt : max), meta.updatedAt || meta.createdAt || "");
    syntheticPty.push({
      version: 1,
      id: meta.sessionId,
      title: meta.title || meta.preset || "终端",
      workspace: meta.worktreePath || meta.workspace,
      originWorkspace: meta.repoRoot || meta.workspace,
      model: meta.machine ? `hc:${meta.machine}` : (meta.preset || "terminal"),
      createdAt: meta.createdAt || latestPaneTime || new Date().toISOString(),
      updatedAt: latestPaneTime || new Date().toISOString(),
      status: "idle",
      archived: meta.archived,
    });
  }
  return [...forgeList, ...syntheticPty].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
});

/** Top-level user threads only: child sub-agents live inside their parent's Agents drawer. */
export const topLevelSessions = computed<readonly SessionSummary[]>(() =>
  sortedSessions().filter((session) => !session.parentSessionId),
);

export const visibleSessions = computed<readonly SessionSummary[]>(() =>
  showArchivedSessions()
    ? topLevelSessions()
    : topLevelSessions().filter((session) => !session.archived),
);

export const sessionCount = computed(() => visibleSessions().length);

const navigableSessionIdSet = computed<ReadonlySet<string>>(() => {
  const showArchived = showArchivedSessions();
  const ids = new Set<string>();
  for (const session of sortedSessions()) {
    if (!showArchived && session.archived) continue;
    ids.add(session.id);
  }
  return ids;
});

export const canNavigateBack = computed(() =>
  canNavBack(navHistory(), navigableSessionIdSet(), activeSessionId()),
);

export const canNavigateForward = computed(() =>
  canNavForward(navHistory(), navigableSessionIdSet(), activeSessionId()),
);

export function runFor(sessionId: string | undefined): RunUiState {
  return (sessionId ? runStates()[sessionId] : undefined) ?? EMPTY_RUN;
}

const childrenByParentId = computed<ReadonlyMap<string, readonly SessionSummary[]>>(() => {
  const map = new Map<string, SessionSummary[]>();
  for (const session of sessions()) {
    if (!session.parentSessionId) continue;
    const list = map.get(session.parentSessionId);
    if (list) list.push(session);
    else map.set(session.parentSessionId, [session]);
  }
  return map;
});

export function attentionFor(session: SessionSummary): SessionAttention {
  const run = runStates()[session.id];
  let result = computeSessionAttention({
    session,
    runStatus: run?.status,
    hasPendingApproval: run?.pendingApproval !== undefined,
    hasError: Boolean(run?.error),
    snapshot: snapshots()[session.id],
    queue: inputQueues()[session.id],
    settledAt: settledMap()[session.id],
    snoozedUntil: snoozedMap()[session.id],
  });

  // Roll up live child sub-agent urgency (awaiting approval or running) onto the parent thread in O(1).
  if (!session.parentSessionId) {
    const children = childrenByParentId().get(session.id) ?? [];
    for (const child of children) {
      const childRun = runStates()[child.id];
      const childStatus = childRun?.status ?? child.status;
      if (childRun?.pendingApproval || childStatus === "awaiting_approval") {
        if (ATTENTION_PRIORITY.blocked < ATTENTION_PRIORITY[result.state]) {
          result = { state: "blocked", reason: "子代理待审批", needsInbox: true, dismissable: false };
        }
      } else if (childStatus === "running" && ATTENTION_PRIORITY.working < ATTENTION_PRIORITY[result.state]) {
        result = { state: "working", reason: "子代理执行中", needsInbox: true, dismissable: false };
      }
    }
  }

  const ptyState = paneAttentionForThread(session.id);
  if (ATTENTION_PRIORITY[ptyState] < ATTENTION_PRIORITY[result.state]) {
    const blockedPane = blockedPaneForThread(session.id);
    const activePane = blockedPane ?? panesForThread(session.id).find((p) => p.state === ptyState);
    return {
      state: ptyState,
      reason: ptyReasonLabelZh(activePane?.reason) || (ptyState === "blocked" ? "终端" : ptyState === "working" ? "运行中" : "已就绪"),
      needsInbox: true,
      dismissable: ptyState === "done" || Boolean(activePane?.exited),
    };
  }
  return result;
}

export const activeAttention = computed<SessionAttention | undefined>(() => {
  const id = activeSessionId();
  if (!id) return undefined;
  const summary = sortedSessions().find((s) => s.id === id);
  if (!summary) return undefined;
  return attentionFor(summary);
});

export interface InboxSessionEntry {
  session: SessionSummary;
  attention: SessionAttention;
}

export function isDispatcherSession(session: SessionSummary | undefined): boolean {
  return session?.agentRole?.kind === "dispatcher";
}

export const botSummary = computed<SessionSummary | undefined>(() =>
  sessions().find((session) => session.agentRole?.kind === "dispatcher" && !session.archived),
);

export const isBotSessionActive = computed(() => {
  const snap = activeSnapshot();
  if (snap?.agentRole?.kind === "dispatcher") return true;
  const id = activeSessionId();
  if (!id) return false;
  return id === botSessionId() || id === botSummary()?.id;
});

export const botManagedSessions = computed<readonly SessionSummary[]>(() => {
  const id = botSummary()?.id ?? botSessionId();
  if (!id) return [];
  return topLevelSessions().filter((session) => !session.archived && session.dispatchedBySessionId === id);
});

export const botCounts = computed(() => {
  let blocked = 0;
  let working = 0;
  let done = 0;
  const list = botManagedSessions();
  for (const session of list) {
    const state = attentionFor(session).state;
    if (state === "blocked") blocked += 1;
    else if (state === "working") working += 1;
    else if (state === "done") done += 1;
  }
  return { total: list.length, blocked, working, done };
});

export const inboxEntries = computed<readonly InboxSessionEntry[]>(() => {
  const entries: InboxSessionEntry[] = [];
  for (const session of topLevelSessions()) {
    if (session.archived || isDispatcherSession(session)) continue;
    const attention = attentionFor(session);
    if (!attention.needsInbox) continue;
    entries.push({ session, attention });
  }
  entries.sort((a, b) => {
    const prio = ATTENTION_PRIORITY[a.attention.state] - ATTENTION_PRIORITY[b.attention.state];
    if (prio !== 0) return prio;
    return b.session.updatedAt.localeCompare(a.session.updatedAt);
  });
  return entries;
});

export const fleetCounts = computed(() => {
  const standalonePanes = allAttentionPanes().filter((p) => !p.threadId);
  let blocked = pendingOutbox().length + pendingSuggestions().length + standalonePanes.filter((p) => p.state === "blocked").length;
  let working = standalonePanes.filter((p) => p.state === "working").length;
  let done = standalonePanes.filter((p) => p.state === "done").length;
  for (const entry of inboxEntries()) {
    if (entry.attention.state === "blocked") blocked += 1;
    else if (entry.attention.state === "working") working += 1;
    else if (entry.attention.state === "done") done += 1;
  }
  return {
    blocked,
    working,
    done,
    panes: ptyAttentionCounts().total,
    total: inboxEntries().length + pendingOutbox().length + pendingSuggestions().length + standalonePanes.length,
  };
});

export const scratchSessions = computed<readonly SessionSummary[]>(() =>
  visibleSessions().filter((session) => !isDispatcherSession(session) && threadMetaMap()[session.id]?.isolation === "scratch"),
);

export const pinnedSessions = computed<readonly SessionSummary[]>(() =>
  visibleSessions().filter((session) => !isDispatcherSession(session) && threadMetaMap()[session.id]?.pinned === true),
);

export function isSessionPinned(sessionId: string): boolean {
  return threadMetaMap()[sessionId]?.pinned === true;
}

export async function togglePinSession(sessionId: string): Promise<void> {
  const existing = threadMetaMap()[sessionId];
  const session = sessions().find((s) => s.id === sessionId);
  const nextPinned = !(existing?.pinned === true);
  const updated: ThreadMeta = {
    ...(existing ?? {}),
    sessionId,
    isolation: existing?.isolation ?? "shared",
    workspace: existing?.workspace || session?.originWorkspace || session?.workspace || workspace(),
    pinned: nextPinned,
    updatedAt: new Date().toISOString(),
  };
  threadMetaMap.set({ ...threadMetaMap(), [sessionId]: updated });
  try {
    await fleetUpsertThreadMeta(updated);
  } catch {
    // Local pin state already updated optimistically.
  }
}

export const allWorkspaces = computed<readonly string[]>(() => {
  const seen = new Set<string>();
  const ordered: string[] = [];
  const add = (path: string | undefined) => {
    const trimmed = path?.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    ordered.push(trimmed);
  };
  add(workspace());
  add(connectInfo()?.workspace);
  for (const ws of registeredWorkspaces()) add(ws);
  for (const session of visibleSessions()) {
    const meta = threadMetaMap()[session.id];
    if (meta?.isolation === "scratch") continue;
    add(meta?.repoRoot || meta?.workspace || session.originWorkspace || session.workspace);
  }
  return ordered;
});

function summarizeGroupSessions(
  items: SessionSummary[],
  metaMap: Record<string, ThreadMeta>,
): {
  sessions: readonly SessionSummary[];
  attention: AttentionState;
  blockedCount: number;
  workingCount: number;
  doneCount: number;
} {
  items.sort((a, b) => {
    const ap = metaMap[a.id]?.pinned ? 1 : 0;
    const bp = metaMap[b.id]?.pinned ? 1 : 0;
    if (ap !== bp) return bp - ap;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
  const states: AttentionState[] = [];
  let blockedCount = 0;
  let workingCount = 0;
  let doneCount = 0;
  for (const item of items) {
    const att = attentionFor(item).state;
    states.push(att);
    if (att === "blocked") blockedCount += 1;
    else if (att === "working") workingCount += 1;
    else if (att === "done") doneCount += 1;
  }
  return {
    sessions: items,
    attention: rollupAttention(states),
    blockedCount,
    workingCount,
    doneCount,
  };
}

export const projectGroups = computed<readonly ProjectGroup[]>(() => {
  const list = projects();
  if (list.length === 0) return [];
  const metaMap = threadMetaMap();
  const byProject = new Map<string, SessionSummary[]>();
  for (const project of list) {
    byProject.set(project.id, []);
  }
  for (const session of visibleSessions()) {
    if (isDispatcherSession(session) || !session.projectId) continue;
    const bucket = byProject.get(session.projectId);
    if (bucket) bucket.push(session);
  }
  const groups: ProjectGroup[] = list.map((project) => ({
    project,
    ...summarizeGroupSessions(byProject.get(project.id) ?? [], metaMap),
  }));
  groups.sort((a, b) => {
    const prio = ATTENTION_PRIORITY[a.attention] - ATTENTION_PRIORITY[b.attention];
    if (prio !== 0) return prio;
    const aUpdated = a.sessions[0]?.updatedAt ?? a.project.updatedAt;
    const bUpdated = b.sessions[0]?.updatedAt ?? b.project.updatedAt;
    if (aUpdated !== bUpdated) return bUpdated.localeCompare(aUpdated);
    return a.project.name.localeCompare(b.project.name);
  });
  return groups;
});

export const workspaceGroups = computed<readonly WorkspaceGroup[]>(() => {
  const metaMap = threadMetaMap();
  const knownProjectIds = new Set(projects().map((p) => p.id));
  const byWorkspace = new Map<string, SessionSummary[]>();
  for (const ws of allWorkspaces()) {
    byWorkspace.set(ws, []);
  }
  for (const session of visibleSessions()) {
    if (isDispatcherSession(session)) continue;
    const meta = metaMap[session.id];
    if (meta?.isolation === "scratch") continue;
    if (session.projectId && knownProjectIds.has(session.projectId)) continue;
    const key = meta?.repoRoot || meta?.workspace || session.originWorkspace || session.workspace;
    const bucket = byWorkspace.get(key) ?? [];
    bucket.push(session);
    byWorkspace.set(key, bucket);
  }
  const groups: WorkspaceGroup[] = [];
  for (const [path, list] of byWorkspace.entries()) {
    groups.push({
      path,
      name: workspaceDisplayName(path),
      ...summarizeGroupSessions(list, metaMap),
    });
  }
  groups.sort((a, b) => {
    const prio = ATTENTION_PRIORITY[a.attention] - ATTENTION_PRIORITY[b.attention];
    if (prio !== 0) return prio;
    const aUpdated = a.sessions[0]?.updatedAt ?? "";
    const bUpdated = b.sessions[0]?.updatedAt ?? "";
    if (aUpdated !== bUpdated) return bUpdated.localeCompare(aUpdated);
    return a.name.localeCompare(b.name);
  });
  return groups;
});

export const workspaceCards = computed<readonly WorkspaceCard[]>(() => {
  const list = visibleSessions();
  const metaMap = threadMetaMap();
  const projectList = projects();
  const knownProjectIds = new Set(projectList.map((p) => p.id));
  const projectPrimaryPaths = new Set(projectList.map((p) => p.primaryWorkspace.trim()).filter(Boolean));
  const standaloneSessionWorkspaces = new Set<string>();
  const attentionBySessionId: Record<string, SidebarAttentionState> = {};
  for (const session of list) {
    if (isDispatcherSession(session)) continue;
    attentionBySessionId[session.id] = attentionFor(session).state;
    const meta = metaMap[session.id];
    if (meta?.isolation !== "scratch" && !(session.projectId && knownProjectIds.has(session.projectId))) {
      const ws = (meta?.repoRoot || meta?.workspace || session.originWorkspace || session.workspace || "").trim();
      if (ws) standaloneSessionWorkspaces.add(ws);
    }
  }
  const filteredWorkspaces = allWorkspaces().filter(
    (ws) => !projectPrimaryPaths.has(ws.trim()) || standaloneSessionWorkspaces.has(ws.trim()),
  );
  return buildWorkspaceCards({
    projects: projectList,
    workspaces: filteredWorkspaces,
    sessions: list,
    threadMetaMap: metaMap,
    attentionBySessionId,
    activeWorkspace: workspace() || connectInfo()?.workspace,
  });
});

export const activeCarouselCard = computed<WorkspaceCard | undefined>(() => {
  const cards = workspaceCards();
  if (cards.length === 0) return undefined;
  const key = activeCarouselCardKey();
  if (key) {
    const matched = cards.find((card) => card.key === key);
    if (matched) return matched;
  }
  return cards[0];
});

export function setActiveCarouselCardKey(key: string | undefined): void {
  activeCarouselCardKey.set(key);
}

export function stepCarouselCard(delta: -1 | 1): void {
  const cards = workspaceCards();
  if (cards.length <= 1) return;
  const currentKey = activeCarouselCard()?.key;
  const idx = currentKey ? cards.findIndex((c) => c.key === currentKey) : 0;
  const nextIdx = (idx < 0 ? 0 : idx + delta + cards.length) % cards.length;
  const target = cards[nextIdx];
  if (target) activeCarouselCardKey.set(target.key);
}

function syncCarouselCardForSession(sessionId: string): void {
  const summary = sortedSessions().find((item) => item.id === sessionId);
  if (!summary || isDispatcherSession(summary) || summary.parentSessionId) return;
  const meta = threadMetaMap()[sessionId];
  const knownProjectIds = new Set(projects().map((p) => p.id));
  const targetCard = workspaceCards().find((card) => {
    if (card.kind === "scratch") return meta?.isolation === "scratch";
    if (card.kind === "project") return summary.projectId === card.projectId;
    if (card.kind === "workspace") {
      if (meta?.isolation === "scratch") return false;
      if (summary.projectId && knownProjectIds.has(summary.projectId)) return false;
      const wsKey = (meta?.repoRoot || meta?.workspace || summary.originWorkspace || summary.workspace || "").trim();
      return wsKey === card.workspacePath;
    }
    return false;
  });
  if (targetCard) activeCarouselCardKey.set(targetCard.key);
}

export const sidebarThreadGroups = computed<GroupSidebarThreadsResult<SessionSummary>>(() => {
  const list = visibleSessions();
  const metaMap = threadMetaMap();
  const attentionMap: Record<string, SidebarAttentionState> = {};
  const pinnedIds: string[] = [];
  for (const session of list) {
    if (isDispatcherSession(session)) continue;
    attentionMap[session.id] = attentionFor(session).state;
    if (metaMap[session.id]?.pinned === true) {
      pinnedIds.push(session.id);
    }
  }
  const filterKey = activeCarouselCard()?.key ?? null;
  const knownProjectIds = projects().map((p) => p.id);
  return groupSidebarThreads(list, Date.now(), {
    filterCardKey: filterKey,
    attentionMap,
    pinnedIds,
    threadMetaMap: metaMap,
    knownProjectIds,
    includeArchived: showArchivedSessions(),
  });
});

export const childSessionsForActive = computed<readonly SessionSummary[]>(() => {
  const id = activeSessionId();
  if (!id) return [];
  return sortedSessions().filter((session) => session.parentSessionId === id);
});

export const liveSubAgentsForActive = computed<readonly SubAgentLiveState[]>(() => {
  const id = activeSessionId();
  if (!id) return [];
  return Object.values(subAgentStates())
    .filter((item) => item.parentSessionId === id)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
});

export function isWorkspaceCollapsed(path: string): boolean {
  return collapsedWorkspaces().has(path);
}

export function toggleWorkspaceCollapsed(path: string): void {
  const next = new Set(collapsedWorkspaces());
  if (next.has(path)) next.delete(path);
  else next.add(path);
  collapsedWorkspaces.set(next);
  persistFleetMeta();
}

export function isProjectCollapsed(projectId: string): boolean {
  return collapsedProjects().has(projectId);
}

export function toggleProjectCollapsed(projectId: string): void {
  const next = new Set(collapsedProjects());
  if (next.has(projectId)) next.delete(projectId);
  else next.add(projectId);
  collapsedProjects.set(next);
  persistFleetMeta();
}

const workspaceAllowDeduper = createWorkspaceAllowDeduper((path) => fleetAllowWorkspace(path));

function allowWorkspaceOnce(path: string): Promise<void> {
  return workspaceAllowDeduper.allow(path);
}

const fleetHelloFallback = createFleetHelloFallback({
  timeoutMs: 1200,
  onFallback: () => {
    void Promise.all([refreshThreadMeta(), refreshPtyState()]);
  },
});

export function registerWorkspace(path: string): void {
  const trimmed = path.trim();
  if (!trimmed) return;
  const current = registeredWorkspaces();
  if (!current.includes(trimmed)) {
    registeredWorkspaces.set([...current, trimmed]);
  }
  workspace.set(trimmed);
  persistFleetMeta();
  void allowWorkspaceOnce(trimmed).catch(() => {});
}

export function removeWorkspace(path: string): void {
  const prevWorkspaces = registeredWorkspaces();
  const prevActive = workspace();
  const next = prevWorkspaces.filter((item) => item !== path);
  registeredWorkspaces.set(next);
  if (prevActive === path) {
    workspace.set(connectInfo()?.workspace ?? next[0] ?? "");
  }
  persistFleetMeta();
  showToast(`已移除工作区「${workspaceDisplayName(path)}」`, {
    durationMs: 6000,
    actionLabel: "撤销",
    onAction: () => {
      batch(() => {
        if (!registeredWorkspaces().includes(path)) {
          registeredWorkspaces.set(prevWorkspaces);
        }
        if (prevActive === path) workspace.set(path);
      });
      persistFleetMeta();
      void allowWorkspaceOnce(path).catch(() => {});
    },
  });
}

export function settleSession(sessionId: string): void {
  const summary = sortedSessions().find((item) => item.id === sessionId);
  const prevSettled = settledMap()[sessionId];
  const prevSnoozed = snoozedMap()[sessionId];
  const nowIso = new Date().toISOString();
  const stamp = summary?.updatedAt && summary.updatedAt > nowIso
    ? summary.updatedAt
    : nowIso;
  batch(() => {
    settledMap.set({ ...settledMap(), [sessionId]: stamp });
    const nextSnoozed = { ...snoozedMap() };
    delete nextSnoozed[sessionId];
    snoozedMap.set(nextSnoozed);
    if (runStates()[sessionId]?.error) {
      updateRun(sessionId, { error: undefined });
    }
  });
  persistFleetMeta();
  void fleetPatchState({ settled: { [sessionId]: stamp }, removeSnoozed: [sessionId] }).catch(() => {});
  showToast(summary?.title ? `已标记「${summary.title}」已处理` : "已标记为已处理", {
    durationMs: 6000,
    actionLabel: "撤销",
    onAction: () => {
      batch(() => {
        const restoredSettled = { ...settledMap() };
        if (prevSettled !== undefined) restoredSettled[sessionId] = prevSettled;
        else delete restoredSettled[sessionId];
        settledMap.set(restoredSettled);
        const restoredSnoozed = { ...snoozedMap() };
        if (prevSnoozed !== undefined) restoredSnoozed[sessionId] = prevSnoozed;
        else delete restoredSnoozed[sessionId];
        snoozedMap.set(restoredSnoozed);
      });
      persistFleetMeta();
      void fleetPatchState({
        ...(prevSettled !== undefined ? { settled: { [sessionId]: prevSettled } } : { removeSettled: [sessionId] }),
        ...(prevSnoozed !== undefined ? { snoozed: { [sessionId]: prevSnoozed } } : {}),
      }).catch(() => {});
    },
  });
}

export function dismissAllBlockedNotices(): void {
  const blocked = inboxEntries().filter(
    (entry) => entry.attention.state === "blocked" && entry.attention.dismissable,
  );
  if (!blocked.length) return;
  const prevSettledSnapshot = { ...settledMap() };
  const affectedIds = blocked.map((entry) => entry.session.id);
  const nextSettled = { ...prevSettledSnapshot };
  const patchSettled: Record<string, string> = {};
  const nowIso = new Date().toISOString();
  batch(() => {
    for (const entry of blocked) {
      const id = entry.session.id;
      const stamp = entry.session.updatedAt > nowIso ? entry.session.updatedAt : nowIso;
      nextSettled[id] = stamp;
      patchSettled[id] = stamp;
      if (runStates()[id]?.error) updateRun(id, { error: undefined });
    }
    settledMap.set(nextSettled);
  });
  persistFleetMeta();
  void fleetPatchState({ settled: patchSettled }).catch(() => {});
  showToast(`已忽略 ${blocked.length} 项待处理通知`, {
    durationMs: 6000,
    actionLabel: "撤销",
    onAction: () => {
      const restoreSettled: Record<string, string> = {};
      const removeSettled: string[] = [];
      for (const id of affectedIds) {
        const prev = prevSettledSnapshot[id];
        if (prev !== undefined) restoreSettled[id] = prev;
        else removeSettled.push(id);
      }
      settledMap.set(prevSettledSnapshot);
      persistFleetMeta();
      void fleetPatchState({
        ...(Object.keys(restoreSettled).length > 0 ? { settled: restoreSettled } : {}),
        ...(removeSettled.length > 0 ? { removeSettled } : {}),
      }).catch(() => {});
    },
  });
}

export function settleAllDone(): number {
  const doneEntries = inboxEntries().filter((entry) => entry.attention.state === "done");
  if (doneEntries.length === 0) return 0;
  const prevSettledSnapshot = { ...settledMap() };
  const prevSnoozedSnapshot = { ...snoozedMap() };
  const affectedIds = doneEntries.map((entry) => entry.session.id);
  const nextSettled = { ...prevSettledSnapshot };
  const nextSnoozed = { ...prevSnoozedSnapshot };
  const patchSettled: Record<string, string> = {};
  const removeSnoozed: string[] = [];
  const nowIso = new Date().toISOString();
  batch(() => {
    for (const entry of doneEntries) {
      const id = entry.session.id;
      const stamp = entry.session.updatedAt > nowIso ? entry.session.updatedAt : nowIso;
      nextSettled[id] = stamp;
      patchSettled[id] = stamp;
      delete nextSnoozed[id];
      removeSnoozed.push(id);
      if (runStates()[id]?.error) updateRun(id, { error: undefined });
    }
    settledMap.set(nextSettled);
    snoozedMap.set(nextSnoozed);
  });
  persistFleetMeta();
  void fleetPatchState({ settled: patchSettled, removeSnoozed }).catch(() => {});
  showToast(`已标记 ${doneEntries.length} 个已完成线程为已处理`, {
    durationMs: 6000,
    actionLabel: "撤销",
    onAction: () => {
      const restoreSettled: Record<string, string> = {};
      const removeSettled: string[] = [];
      const restoreSnoozed: Record<string, number> = {};
      for (const id of affectedIds) {
        const prevS = prevSettledSnapshot[id];
        if (prevS !== undefined) restoreSettled[id] = prevS;
        else removeSettled.push(id);
        const prevZ = prevSnoozedSnapshot[id];
        if (prevZ !== undefined) restoreSnoozed[id] = prevZ;
      }
      batch(() => {
        settledMap.set(prevSettledSnapshot);
        snoozedMap.set(prevSnoozedSnapshot);
      });
      persistFleetMeta();
      void fleetPatchState({
        ...(Object.keys(restoreSettled).length > 0 ? { settled: restoreSettled } : {}),
        ...(removeSettled.length > 0 ? { removeSettled } : {}),
        ...(Object.keys(restoreSnoozed).length > 0 ? { snoozed: restoreSnoozed } : {}),
      }).catch(() => {});
    },
  });
  return doneEntries.length;
}

export function stepAdjacentThread(delta: 1 | -1): void {
  const list = visibleSessions();
  if (list.length <= 1) return;
  const currentId = activeSessionId();
  const idx = currentId ? list.findIndex((s) => s.id === currentId) : -1;
  const nextIdx = idx < 0 ? 0 : (idx + delta + list.length) % list.length;
  const target = list[nextIdx];
  if (target) void selectSession(target.id);
}

export function snoozeSession(sessionId: string, durationMs = 30 * 60 * 1000): void {
  const until = Date.now() + durationMs;
  snoozedMap.set({ ...snoozedMap(), [sessionId]: until });
  persistFleetMeta();
  void fleetPatchState({ snoozed: { [sessionId]: until } }).catch(() => {});
}

export function jumpToNextBlocked(): boolean {
  const blocked = inboxEntries().filter((entry) => entry.attention.state === "blocked");
  if (blocked.length > 0) {
    const current = activeSessionId();
    const currentIndex = blocked.findIndex((entry) => entry.session.id === current);
    // If the user is already viewing a dismissable failed/interrupted thread and taps Next,
    // acknowledge it so the counter advances and clears cleanly instead of looping forever.
    if (currentIndex >= 0 && blocked[currentIndex]!.attention.dismissable) {
      settleSession(blocked[currentIndex]!.session.id);
      const remaining = blocked.filter((_, i) => i !== currentIndex);
      if (remaining.length > 0) {
        const nextItem = remaining[currentIndex % remaining.length]!;
        void selectSession(nextItem.session.id);
        const bp = blockedPaneForThread(nextItem.session.id);
        if (bp) focusPane(bp.id, "terminal");
        return true;
      }
      return true;
    }
    const next = blocked[(currentIndex + 1) % blocked.length];
    if (next) {
      void selectSession(next.session.id);
      const blockedPane = blockedPaneForThread(next.session.id);
      if (blockedPane) focusPane(blockedPane.id, "terminal");
      return true;
    }
  }
  const blockedStandalone = allAttentionPanes().find((p) => !p.threadId && p.state === "blocked");
  if (blockedStandalone) {
    focusPane(blockedStandalone.id, "terminal");
    return true;
  }
  if (pendingOutbox().length > 0) {
    openReview("changes");
    return true;
  }
  if (pendingSuggestions().length > 0) {
    sidebarOpen.set(false);
    pendingBoardOpen.set(true);
    return true;
  }
  return false;
}

function updateRun(sessionId: string, patch: Partial<RunUiState>): void {
  const current = runStates();
  runStates.set({
    ...current,
    [sessionId]: { ...(current[sessionId] ?? EMPTY_RUN), ...patch },
  });
}

const SUMMARY_TIMESTAMP_COALESCE_MS = 1500;
const pendingSummaryUpdatedAt = new Map<string, string>();
let summaryUpdatedAtTimer: ReturnType<typeof setTimeout> | undefined;

function clearSummaryUpdatedAtTimerIfEmpty(): void {
  if (pendingSummaryUpdatedAt.size === 0 && summaryUpdatedAtTimer !== undefined) {
    clearTimeout(summaryUpdatedAtTimer);
    summaryUpdatedAtTimer = undefined;
  }
}

function hasSessionSummaryDiff(
  existing: SessionSummary,
  patch: Partial<SessionSummary>,
): boolean {
  for (const key of Object.keys(patch) as (keyof SessionSummary)[]) {
    const nextValue = patch[key];
    if (nextValue === undefined && !(key in existing)) continue;
    if (!Object.is(existing[key], nextValue)) return true;
  }
  return false;
}

function flushPendingSummaryUpdatedAt(): void {
  if (summaryUpdatedAtTimer !== undefined) {
    clearTimeout(summaryUpdatedAtTimer);
    summaryUpdatedAtTimer = undefined;
  }
  if (pendingSummaryUpdatedAt.size === 0) return;
  const pendingEntries = new Map(pendingSummaryUpdatedAt);
  pendingSummaryUpdatedAt.clear();
  const current = sessions();
  let next: SessionSummary[] | undefined;
  for (let i = 0; i < current.length; i += 1) {
    const session = current[i];
    const pendingTs = pendingEntries.get(session.id);
    if (!pendingTs || (session.updatedAt && pendingTs <= session.updatedAt)) continue;
    if (!next) next = current.slice();
    next[i] = { ...session, updatedAt: pendingTs };
  }
  if (next) {
    sessions.set(next);
  }
}

function scheduleSummaryUpdatedAt(sessionId: string, timestamp: string | undefined): void {
  if (!timestamp) return;
  const existing = sessions().find((session) => session.id === sessionId);
  if (existing && existing.updatedAt && timestamp <= existing.updatedAt) {
    return;
  }
  const prevPending = pendingSummaryUpdatedAt.get(sessionId);
  if (!prevPending || timestamp > prevPending) {
    pendingSummaryUpdatedAt.set(sessionId, timestamp);
  }
  if (summaryUpdatedAtTimer === undefined) {
    summaryUpdatedAtTimer = setTimeout(() => {
      summaryUpdatedAtTimer = undefined;
      flushPendingSummaryUpdatedAt();
    }, SUMMARY_TIMESTAMP_COALESCE_MS);
  }
}

function updateSummary(sessionId: string, patch: Partial<SessionSummary>): void {
  const current = sessions();
  const idx = current.findIndex((session) => session.id === sessionId);
  if (idx < 0) return;
  const existing = current[idx];
  const pendingTs = pendingSummaryUpdatedAt.get(sessionId);
  if (patch.updatedAt !== undefined && pendingTs !== undefined && patch.updatedAt >= pendingTs) {
    pendingSummaryUpdatedAt.delete(sessionId);
    clearSummaryUpdatedAtTimerIfEmpty();
  }
  if (!hasSessionSummaryDiff(existing, patch)) return;
  let effectivePatch = patch;
  if (
    patch.updatedAt === undefined &&
    pendingTs !== undefined &&
    (!existing.updatedAt || pendingTs > existing.updatedAt)
  ) {
    effectivePatch = { ...patch, updatedAt: pendingTs };
    pendingSummaryUpdatedAt.delete(sessionId);
    clearSummaryUpdatedAtTimerIfEmpty();
  }
  const next = current.slice();
  next[idx] = { ...existing, ...effectivePatch };
  sessions.set(next);
}

function putSnapshot(snapshot: SessionSnapshot): void {
  const prev = snapshots();
  const next: Record<string, SessionSnapshot> = { ...prev, [snapshot.id]: snapshot };
  const idx = snapshotLruOrder.indexOf(snapshot.id);
  if (idx >= 0) snapshotLruOrder.splice(idx, 1);
  snapshotLruOrder.push(snapshot.id);
  const pinned = activeSessionId();
  while (snapshotLruOrder.length > MAX_CACHED_SNAPSHOTS) {
    const oldest = snapshotLruOrder.shift();
    if (!oldest) break;
    if (oldest === pinned || oldest === snapshot.id) {
      snapshotLruOrder.push(oldest);
      break;
    }
    delete next[oldest];
  }
  snapshots.set(next);
}

function sortSessions(list: readonly SessionSummary[]): readonly SessionSummary[] {
  return [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

let sessionPageSyncState = createSessionPageSyncState();
let staleSessions = createStaleSessionTracker();
const loadingEarlierSessions = signal<Readonly<Record<string, boolean>>>({});

export function isLoadingEarlierSession(sessionId: string | undefined): boolean {
  return Boolean(sessionId && loadingEarlierSessions()[sessionId]);
}

function snapshotTotalMessages(snapshot: SessionSnapshot | undefined): number {
  if (!snapshot) return 0;
  return snapshot.transcript?.totalMessages ?? snapshot.messages.length;
}

function attachPage(pageResult: SessionPage): SessionSnapshot {
  return {
    ...pageResult.snapshot,
    transcript: pageResult.page,
  };
}

async function fetchSessionPage(
  sessionId: string,
  page?: SessionPageRequest,
): Promise<SessionSnapshot> {
  const res = await fetchSessionPageWithPolicy(
    (reqPage) =>
      client.rpc<SessionPage>("getSessionPage", {
        sessionId,
        ...(reqPage ? { page: reqPage } : {}),
      }),
    page,
    { isAuthError: isAuthFailureError },
  );
  return attachPage(res);
}

export async function loadEarlierSessionPage(targetId?: string): Promise<void> {
  const sessionId = targetId ?? activeSessionId();
  if (!sessionId || connectionState() !== "online") return;
  if (loadingEarlierSessions()[sessionId]) return;
  const current = snapshots()[sessionId];
  const currentPage = current?.transcript;
  if (!current || !currentPage?.hasMore || currentPage.messageOffset <= 0) return;

  const before = currentPage.messageOffset;
  const req = beginSessionRequest(sessionPageSyncState, sessionId, "earlier");
  sessionPageSyncState = req.state;
  loadingEarlierSessions.set({ ...loadingEarlierSessions(), [sessionId]: true });
  let shouldReconcileTail = false;
  try {
    const earlier = await client.rpc<SessionPage>("getSessionPage", {
      sessionId,
      page: { before },
    });
    if (!shouldCommitSessionResponse(sessionPageSyncState, sessionId, req.snapshotVersion)) {
      return;
    }
    const latest = snapshots()[sessionId];
    const latestPage = latest?.transcript;
    if (!latest || !latestPage || latestPage.messageOffset !== before) {
      return;
    }
    const merged = mergeEarlierSessionPage(latest, earlier);
    putSnapshot(merged);
    const reconcile = consumeTailReconcileAfterPrepend(sessionPageSyncState, sessionId, merged);
    sessionPageSyncState = reconcile.state;
    shouldReconcileTail = reconcile.shouldReconcile;
  } catch (error) {
    if (shouldCommitSessionResponse(sessionPageSyncState, sessionId, req.snapshotVersion)) {
      lastError.set(errorText(error));
      const reconcile = consumeTailReconcileAfterPrepend(sessionPageSyncState, sessionId);
      sessionPageSyncState = reconcile.state;
      shouldReconcileTail = reconcile.shouldReconcile;
    }
  } finally {
    if (loadingEarlierSessions()[sessionId]) {
      const next = { ...loadingEarlierSessions() };
      delete next[sessionId];
      loadingEarlierSessions.set(next);
    }
  }
  if (shouldReconcileTail) {
    void refreshSession(sessionId);
  }
}

export async function refreshInputQueue(sessionId: string): Promise<void> {
  if (connectionState() !== "online") return;
  try {
    const queue = await client.rpc<InputQueueSnapshot>("listInputs", { sessionId });
    inputQueues.set({ ...inputQueues(), [sessionId]: queue });
  } catch {
    // Queue reads are best-effort for sessions without active queues.
  }
}

export async function refreshSession(sessionId: string): Promise<void> {
  const req = beginSessionRequest(sessionPageSyncState, sessionId, "refresh");
  sessionPageSyncState = req.state;
  sessionRefreshInFlight.set(sessionId, (sessionRefreshInFlight.get(sessionId) ?? 0) + 1);
  try {
    const pageReq = buildRefreshPageRequest(snapshots()[sessionId]?.transcript);
    const rawSnapshot = await fetchSessionPage(sessionId, pageReq);
    if (!shouldCommitSessionResponse(sessionPageSyncState, sessionId, req.snapshotVersion)) return;
    sessionPageSyncState = completeSessionRequest(sessionPageSyncState, sessionId, req.snapshotVersion);
    const snapshot = reconcileCommittedPageMetadata(
      rawSnapshot,
      sessionPageSyncState,
      sessionId,
      req.snapshotVersion,
    );
    const currentRun = runFor(sessionId);
    const runPatch: Partial<RunUiState> = {};
    if (snapshot.plan) runPatch.plan = snapshot.plan;
    if (Array.isArray(snapshot.events) && snapshot.events.length > 0) {
      let foundContext = false;
      let foundUsage = false;
      for (let i = snapshot.events.length - 1; i >= 0 && (!foundContext || !foundUsage); i -= 1) {
        const ev = snapshot.events[i];
        if (!ev) continue;
        if (!foundContext && ev.type === "context_usage") {
          const ctx = extractContextInfo(ev);
          if (ctx) {
            runPatch.contextLabel = ctx.label;
            runPatch.contextPercent = ctx.percent;
            foundContext = true;
          }
        } else if (!foundUsage && (ev.type === "run_finished" || ev.type === "run_completed")) {
          const u = usageLabel(ev);
          if (u) {
            runPatch.usageLabel = u;
            foundUsage = true;
          }
        }
      }
    }

    const totalMessages = snapshotTotalMessages(snapshot);

    // Atomically clear optimistic/settling streaming buffers ONLY once the persisted snapshot includes them.
    if (currentRun.optimisticUserMessage) {
      const opt = currentRun.optimisticUserMessage;
      let lastUserContent: string | undefined;
      for (let i = snapshot.messages.length - 1; i >= 0; i -= 1) {
        const msg = snapshot.messages[i];
        if (msg && msg.role === "user") {
          lastUserContent = msg.content;
          break;
        }
      }
      if (
        totalMessages > opt.baselineMessages ||
        (lastUserContent !== undefined && lastUserContent.trim() === opt.text.trim()) ||
        !isWorkingStatus(snapshot.status)
      ) {
        runPatch.optimisticUserMessage = undefined;
      }
    }

    const liveText = peekStreamText(sessionId);
    const liveReasoning = peekStreamReasoning(sessionId);
    let clearStreamBuffers = false;
    if (liveText || liveReasoning || currentRun.streamingText || currentRun.streamingReasoning) {
      const hasCommittedGen = Boolean(
        currentRun.streamingGenerationId &&
        snapshot.messages.some(
          (m) => m.role === "assistant" && m.generationId === currentRun.streamingGenerationId,
        ),
      );
      const baseline = currentRun.streamingBaselineMessages ?? -1;
      const snapshotAdvanced = baseline >= 0 && totalMessages > baseline;
      const runEnded = !isWorkingStatus(snapshot.status) && !isWorkingStatus(currentRun.status);
      if (hasCommittedGen || (currentRun.streamingSettling && (snapshotAdvanced || runEnded)) || runEnded) {
        clearStreamBuffers = true;
        runPatch.streamingText = "";
        runPatch.streamingReasoning = "";
        runPatch.streamingSettling = false;
        runPatch.streamingGenerationId = undefined;
        runPatch.streamingMessageIndex = undefined;
        runPatch.streamingBaselineMessages = undefined;
      }
    }

    staleSessions = clearSessionStale(staleSessions, sessionId);
    batch(() => {
      putSnapshot(snapshot);
      if (clearStreamBuffers) {
        setStreamBuffersImmediate(sessionId, "", "");
      }
      if (isWorkingStatus(snapshot.status)) {
        updateSummary(sessionId, {
          title: snapshot.title,
          status: snapshot.status,
          model: snapshot.model,
          archived: snapshot.archived,
        });
        if (snapshot.updatedAt) {
          scheduleSummaryUpdatedAt(sessionId, snapshot.updatedAt);
        }
      } else {
        updateSummary(sessionId, {
          title: snapshot.title,
          status: snapshot.status,
          updatedAt: snapshot.updatedAt,
          model: snapshot.model,
          archived: snapshot.archived,
        });
      }
      if (Object.keys(runPatch).length > 0) {
        updateRun(sessionId, runPatch);
      }
    });
    const hasQueuedInputs = (inputQueues()[sessionId]?.items.length ?? 0) > 0;
    if (sessionId === activeSessionId() && hasQueuedInputs) {
      void refreshInputQueue(sessionId);
    }
  } catch (error) {
    if (shouldCommitSessionResponse(sessionPageSyncState, sessionId, req.snapshotVersion)) {
      sessionPageSyncState = completeSessionRequest(sessionPageSyncState, sessionId, req.snapshotVersion);
      lastError.set(errorText(error));
    }
  } finally {
    const remaining = (sessionRefreshInFlight.get(sessionId) ?? 1) - 1;
    if (remaining <= 0) {
      sessionRefreshInFlight.delete(sessionId);
      if (sessionRefreshDeferred.delete(sessionId) && connectionState() === "online") {
        if (sessionId === activeSessionId()) {
          scheduleCoalescedSessionRefresh(sessionId);
        } else {
          staleSessions = markSessionStale(staleSessions, sessionId);
        }
      }
    } else {
      sessionRefreshInFlight.set(sessionId, remaining);
    }
  }
}

export async function syncHostState(): Promise<void> {
  if (connectionState() !== "online") return;
  try {
    const state = await client.rpc<HostState>("getHostState");
    const liveRunIds = new Set(state.runs.map((r) => r.sessionId));
    const staleRunningIds: string[] = [];
    batch(() => {
      for (const run of state.runs) {
        updateRun(run.sessionId, {
          runId: run.runId,
          status: run.status,
          ...(run.permission ? { permission: run.permission } : {}),
          pendingApproval: run.pendingApprovals[0],
        });
        updateSummary(run.sessionId, { status: run.status });
      }
      // Reconcile sessions that finished while disconnected so UI never stays stuck in "running".
      const summaryById = new Map(sessions().map((s) => [s.id, s]));
      for (const [sid, run] of Object.entries(runStates())) {
        if (liveRunIds.has(sid)) continue;
        if (isWorkingStatus(run.status) || run.pendingApproval) {
          const summaryStatus = summaryById.get(sid)?.status;
          const nextStatus = summaryStatus && !isWorkingStatus(summaryStatus) ? summaryStatus : "idle";
          updateRun(sid, {
            runId: undefined,
            status: nextStatus,
            pendingApproval: undefined,
            currentTool: undefined,
            currentToolTarget: undefined,
            toolPreviewStats: undefined,
            activity: undefined,
            streamingSettling: false,
          });
          setStreamBuffersImmediate(sid, "", "");
          staleRunningIds.push(sid);
        }
      }
    });
    for (const sid of staleRunningIds) {
      if (sid === activeSessionId()) void refreshSession(sid);
    }
  } catch {
    // Optional host sync; reconnect still recovers via snapshots.
  }
}

export async function refreshProjects(): Promise<void> {
  if (connectionState() !== "online") return;
  try {
    const list = await client.rpc<readonly Project[]>("listProjects");
    projects.set(list);
    for (const project of list) {
      if (project.primaryWorkspace) void allowWorkspaceOnce(project.primaryWorkspace).catch(() => {});
      for (const extra of project.additionalFolders ?? []) {
        if (extra) void allowWorkspaceOnce(extra).catch(() => {});
      }
    }
  } catch {
    // Older Core hosts may not expose projects RPCs; leave empty cleanly.
  }
}

export async function saveProject(input: SaveProjectInput): Promise<Project> {
  if (connectionState() !== "online") throw new Error("Forge Core 当前离线。");
  projectsBusy.set(true);
  lastError.set(undefined);
  try {
    const saved = await client.rpc<Project>("saveProject", { input });
    await refreshProjects();
    if (!registeredWorkspaces().includes(saved.primaryWorkspace)) {
      registeredWorkspaces.set([...registeredWorkspaces(), saved.primaryWorkspace]);
      persistFleetMeta();
    }
    await Promise.allSettled([
      allowWorkspaceOnce(saved.primaryWorkspace),
      ...(saved.additionalFolders ?? []).filter(Boolean).map((extra) => allowWorkspaceOnce(extra)),
    ]);
    return saved;
  } catch (error) {
    lastError.set(errorText(error));
    throw error;
  } finally {
    projectsBusy.set(false);
  }
}

export async function removeProject(input: RemoveProjectInput): Promise<Project> {
  if (connectionState() !== "online") throw new Error("Forge Core 当前离线。");
  projectsBusy.set(true);
  lastError.set(undefined);
  try {
    const removed = await client.rpc<Project>("removeProject", { input });
    await refreshProjects();
    return removed;
  } catch (error) {
    lastError.set(errorText(error));
    throw error;
  } finally {
    projectsBusy.set(false);
  }
}

async function reconcileCurrentSelection(): Promise<string | undefined> {
  const current = activeSessionId();
  const result = reconcileSessionSelection({
    currentSessionId: current,
    navHistory: navHistory(),
    navigableIds: navigableSessionIdSet(),
    visibleFallbackIds: visibleSessions().map((s) => s.id),
    explicitEmptyWorkbench: explicitEmptyWorkbench(),
  });
  if (result.navHistory !== navHistory()) {
    navHistory.set(result.navHistory);
  }
  if (result.clearExplicitEmptyWorkbench) {
    explicitEmptyWorkbench.set(false);
  }
  if (result.selectedSessionId !== current) {
    if (result.selectedSessionId) {
      await selectSession(result.selectedSessionId, { recordHistory: false });
    } else {
      saveSessionDraft(current);
      advanceSelectionSeq();
      batch(() => {
        activeSessionId.set(undefined);
        if (stageMode() === "terminal") setStageMode("chat");
        composerText.set("");
        composerImages.set([]);
        composerModelOverride.set(undefined);
      });
    }
  }
  return result.selectedSessionId;
}

export async function toggleShowArchivedSessions(): Promise<void> {
  const next = !showArchivedSessions();
  showArchivedSessions.set(next);
  if (!next) {
    await reconcileCurrentSelection();
  }
}

export async function refreshSessions(): Promise<void> {
  const list = sortSessions(await client.rpc<readonly SessionSummary[]>("listSessions"));
  sessions.set(list);
  const previous = activeSessionId();
  if (!previous && !explicitEmptyWorkbench() && persistedActiveSessionId) {
    const candidate = persistedActiveSessionId;
    persistedActiveSessionId = undefined;
    if (navigableSessionIdSet().has(candidate)) {
      await selectSession(candidate, { recordHistory: true });
      return;
    }
  }
  const selected = await reconcileCurrentSelection();
  if (selected && !isPtyThread(selected) && selected === previous) {
    const summary = list.find((s) => s.id === selected);
    const skip = shouldSkipSessionRefresh({
      cachedSnapshot: snapshots()[selected],
      summary,
      runStatus: runFor(selected).status,
      isStale: isSessionStale(staleSessions, selected),
    });
    if (!skip) {
      await refreshSession(selected);
    }
  }
}

export async function refreshThreadMeta(): Promise<void> {
  try {
    const full = await fleetGetMetaFull();
    batch(() => {
      threadMetaMap.set(full.threads);
      if (Object.keys(full.settled).length > 0) {
        settledMap.set({ ...settledMap(), ...full.settled });
      }
      if (Object.keys(full.snoozed).length > 0) {
        snoozedMap.set({ ...snoozedMap(), ...full.snoozed });
      }
    });
  } catch {
    // Control plane metadata is optional during degraded startup.
  }
}

export async function refreshSuperAgent(): Promise<void> {
  if (connectionState() !== "online") return;
  try {
    const [state, items, suggs, outbox] = await Promise.all([
      client.rpc<SuperAgentState>("getSuperAgentState"),
      client.rpc<readonly WorkItem[]>("listWorkItems").catch(() => [] as readonly WorkItem[]),
      client.rpc<readonly Suggestion[]>("listSuggestions", { state: "pending" }).catch(() => [] as readonly Suggestion[]),
      client.rpc<readonly OutboxItem[]>("listOutbox", { state: "pending" }).catch(() => [] as readonly OutboxItem[]),
    ]);
    batch(() => {
      superAgentState.set(state);
      workItems.set(items);
      suggestions.set(suggs);
      outboxItems.set(outbox);
    });
  } catch {
    superAgentState.set(undefined);
  }
}

export async function decideSuggestion(suggestionId: string, accept: boolean): Promise<void> {
  if (superAgentBusy()) return;
  if (connectionState() !== "online") throw new Error("Forge Core 当前离线。");
  superAgentBusy.set(true);
  lastError.set(undefined);
  try {
    await client.rpc<Suggestion>("decideSuggestion", { suggestionId, accept });
    await refreshSuperAgent();
    await refreshSessions();
  } catch (error) {
    lastError.set(errorText(error));
    throw error;
  } finally {
    superAgentBusy.set(false);
  }
}

export async function decideOutbox(outboxId: string, approve: boolean): Promise<void> {
  if (superAgentBusy()) return;
  if (connectionState() !== "online") throw new Error("Forge Core 当前离线。");
  superAgentBusy.set(true);
  lastError.set(undefined);
  try {
    await client.rpc<OutboxItem>("decideOutbox", { outboxId, approve });
    await refreshSuperAgent();
  } catch (error) {
    lastError.set(errorText(error));
    throw error;
  } finally {
    superAgentBusy.set(false);
  }
}

export async function stopWorkItem(workId: string): Promise<void> {
  if (superAgentBusy() || connectionState() !== "online") return;
  superAgentBusy.set(true);
  try {
    await client.rpc<WorkItem>("stopWorkItem", { workId, reason: "Stopped from Forge NSH" });
    await refreshSuperAgent();
  } catch (error) {
    lastError.set(errorText(error));
  } finally {
    superAgentBusy.set(false);
  }
}

export async function resumeWorkItem(workId: string): Promise<void> {
  if (superAgentBusy() || connectionState() !== "online") return;
  superAgentBusy.set(true);
  try {
    await client.rpc<WorkItem>("resumeWorkItem", { workId });
    await refreshSuperAgent();
  } catch (error) {
    lastError.set(errorText(error));
  } finally {
    superAgentBusy.set(false);
  }
}

export interface CreateThreadOptions {
  isolation: ThreadIsolation;
  engine?: "forge" | "pty";
  ptyPreset?: string;
  herdrMachine?: string;
  herdrCommand?: string;
  projectId?: string;
  workspace?: string;
  models?: readonly string[];
  baseRef?: string;
  branchName?: string;
  title?: string;
  initialPrompt?: string;
}

/**
 * T3 Code + Herdr thread creation: supports shared checkout, isolated Git worktree,
 * non-Git scratch folder, Forge multi-model parallel launches, standalone PTY CLI Agent threads
 * (no Forge LLM key required!), and Herdr remote SSH threads.
 */
export async function createThread(options: CreateThreadOptions): Promise<readonly SessionSnapshot[]> {
  if (isBusy("create")) return [];
  const isPtyEngine = options.engine === "pty";
  if (!isPtyEngine && connectionState() !== "online") throw new Error("Forge Core 当前离线。");
  const startSeq = selectionGuardState.seq;
  setBusy("create", true);
  lastError.set(undefined);

  const defaultModel = coreSettings()?.model?.trim() || availableModels()[0];
  const targetModels = isPtyEngine
    ? [""]
    : options.models?.length
      ? options.models
      : (defaultModel ? [defaultModel] : [""]);
  const boundProject = options.projectId ? projectById(options.projectId) : undefined;
  const effectiveIsolation: ThreadIsolation =
    !isPtyEngine && boundProject ? "shared" : options.isolation;
  const baseWorkspace = boundProject?.primaryWorkspace
    || options.workspace?.trim()
    || workspace()
    || connectInfo()?.workspace
    || "";
  const slugBase = options.title?.trim() || options.ptyPreset || options.initialPrompt?.trim().slice(0, 32) || "thread";
  const created: SessionSnapshot[] = [];

  try {
    if (baseWorkspace) {
      await allowWorkspaceOnce(baseWorkspace).catch(() => {});
    }
    for (let idx = 0; idx < targetModels.length; idx += 1) {
      const model = targetModels[idx] || undefined;
      let sessionWorkspace = baseWorkspace;
      let meta: Omit<ThreadMeta, "sessionId"> = {
        kind: isPtyEngine ? "pty" : "forge",
        isolation: effectiveIsolation,
        workspace: baseWorkspace,
      };

      if (effectiveIsolation === "scratch") {
        const scratch = await gitCreateScratch(slugBase);
        sessionWorkspace = scratch.path;
        meta = {
          kind: isPtyEngine ? "pty" : "forge",
          isolation: "scratch",
          workspace: scratch.path,
        };
      } else if (effectiveIsolation === "worktree") {
        if (!baseWorkspace) throw new Error("请先选择一个 Git 工作区");
        const modelSuffix = targetModels.length > 1 && model ? `-${model.split("/").pop()?.slice(0, 10) ?? idx}` : "";
        const wt = await gitCreateWorktree({
          repoPath: baseWorkspace,
          baseRef: options.baseRef,
          branchName: targetModels.length === 1 ? options.branchName : undefined,
          slug: `${slugBase}${modelSuffix}`,
        });
        sessionWorkspace = wt.workspacePath;
        meta = {
          kind: isPtyEngine ? "pty" : "forge",
          isolation: "worktree",
          workspace: baseWorkspace,
          repoRoot: wt.repoRoot,
          worktreePath: wt.worktreePath,
          branch: wt.branch,
          baseRevision: wt.baseRevision,
        };
      }

      if (isPtyEngine) {
        const ptySessionId = `pty:${requestId()}`;
        const now = new Date().toISOString();
        const isRemoteHerdr = Boolean(options.herdrMachine && options.herdrMachine !== "local");
        const title = options.title?.trim() || (
          isRemoteHerdr
            ? `${options.herdrMachine}: ${options.herdrCommand || "shell"}`
            : `${options.ptyPreset ?? "终端"} 会话`
        );
        const fullMeta: ThreadMeta = {
          ...meta,
          sessionId: ptySessionId,
          kind: "pty",
          title,
          preset: isRemoteHerdr ? "herdr" : (options.ptyPreset ?? "shell"),
          ...(isRemoteHerdr ? { machine: options.herdrMachine } : {}),
          createdAt: now,
          updatedAt: now,
        };
        const savedMeta = await fleetUpsertThreadMeta(fullMeta).catch(() => fullMeta);
        threadMetaMap.set({ ...threadMetaMap(), [ptySessionId]: savedMeta });

        const remoteCmdParts = options.herdrCommand?.trim()
          ? options.herdrCommand.trim().split(/\s+/).filter(Boolean)
          : ["bash"];
        const argv = isRemoteHerdr && options.herdrMachine
          ? ["hc", "run", "--on", options.herdrMachine, ...remoteCmdParts]
          : undefined;
        await spawnThreadPane({
          threadId: ptySessionId,
          workspace: baseWorkspace || sessionWorkspace,
          cwd: sessionWorkspace,
          preset: isRemoteHerdr ? "shell" : (options.ptyPreset ?? "shell"),
          argv,
          title,
          openMode: "terminal",
        });

        created.push({
          version: 1,
          id: ptySessionId,
          title,
          workspace: sessionWorkspace,
          originWorkspace: baseWorkspace || sessionWorkspace,
          model: isRemoteHerdr ? `hc:${options.herdrMachine}` : (options.ptyPreset ?? "terminal"),
          createdAt: now,
          updatedAt: now,
          status: "idle",
          messages: [],
          events: [],
        });
        continue;
      }

      const title = options.title?.trim()
        ? (targetModels.length > 1 && model ? `${options.title.trim()} (${model})` : options.title.trim())
        : undefined;

      const snapshot = await client.rpc<SessionSnapshot>("createSession", {
        input: {
          ...(boundProject ? { projectId: boundProject.id } : { workspace: sessionWorkspace }),
          ...(title ? { title } : {}),
          ...(model ? { model } : {}),
        },
      });

      const savedMeta = await fleetUpsertThreadMeta({ ...meta, sessionId: snapshot.id }).catch(() => ({
        ...meta,
        sessionId: snapshot.id,
      }));
      threadMetaMap.set({ ...threadMetaMap(), [snapshot.id]: savedMeta });
      putSnapshot(snapshot);
      created.push(snapshot);

      const prompt = options.initialPrompt?.trim();
      if (prompt) {
        const perm = permissionMode();
        const attemptInput = { prompt, images: [] };
        const baselineMessages = snapshotTotalMessages(snapshots()[snapshot.id]);
        updateRun(snapshot.id, {
          runId: undefined,
          status: "running",
          activity: "正在启动执行",
          permission: perm,
          streamingText: "",
          streamingReasoning: "",
          lastAttempt: {
            input: attemptInput,
            journaled: false,
            baselineMessages,
          },
        });
        try {
          const handle = await client.rpc<RunHandle>("startRun", {
            input: { sessionId: snapshot.id, prompt, permission: perm, ...(model ? { model } : {}) },
          });
          const nextRun = reconcileStartRunAck(runFor(snapshot.id), {
            runId: handle.runId,
            attemptInput,
            baselineMessages,
            acceptedActivity: "已受理请求",
          });
          updateRun(snapshot.id, {
            runId: nextRun.runId,
            status: nextRun.status,
            activity: nextRun.activity,
            lastAttempt: nextRun.lastAttempt,
          });
        } catch (error) {
          const message = errorText(error);
          updateRun(snapshot.id, { status: "failed", error: message, activity: undefined });
          throw error;
        }
      }
    }

    if (created.length > 0) {
      const primary = created[0]!;
      batch(() => {
        if (options.isolation !== "scratch" && baseWorkspace) {
          if (canApplyAsyncSelection(startSeq, selectionGuardState)) {
            workspace.set(baseWorkspace);
          }
          if (!registeredWorkspaces().includes(baseWorkspace)) {
            registeredWorkspaces.set([...registeredWorkspaces(), baseWorkspace]);
            persistFleetMeta();
          }
        }
        if (!isPtyEngine && !sessions().some((s) => s.id === primary.id)) {
          sessions.set(sortSessions([primary, ...sessions()]));
        }
      });
      if (!canApplyAsyncSelection(startSeq, selectionGuardState)) {
        if (!isPtyEngine) await refreshSessions();
        return created;
      }
      await selectSession(primary.id);
      const postSelectSeq = selectionGuardState.seq;
      if (!isPtyEngine) {
        await refreshSessions();
        if (shouldReselectAfterRefresh(postSelectSeq, selectionGuardState, activeSessionId(), primary.id)) {
          await selectSession(primary.id, { recordHistory: false });
        }
      }
      if (canApplyAsyncSelection(postSelectSeq, selectionGuardState)) {
        syncCarouselCardForSession(primary.id);
      }
    }
    return created;
  } catch (error) {
    lastError.set(errorText(error));
    throw error;
  } finally {
    setBusy("create", false);
  }
}

export async function removeWorktreeForThread(sessionId: string): Promise<boolean> {
  const meta = threadMetaMap()[sessionId];
  if (!meta?.worktreePath || isBusy("sessionOp")) return false;
  setBusy("sessionOp", true);
  lastError.set(undefined);
  const worktreeLabel = meta.worktreePath.split("/").pop() || meta.worktreePath;
  try {
    for (const pane of panesForThread(sessionId)) {
      await closePane(pane.id);
    }
    await gitRemoveWorktree({ worktreePath: meta.worktreePath, repoRoot: meta.repoRoot });
    if (meta.kind === "pty") {
      await fleetDeleteThreadMeta(sessionId);
      const nextMap = { ...threadMetaMap() };
      delete nextMap[sessionId];
      threadMetaMap.set(nextMap);
      await reconcileAfterThreadRemoval(sessionId);
    } else {
      const updated = await fleetUpsertThreadMeta({
        ...meta,
        isolation: "shared",
        worktreePath: undefined,
        branch: undefined,
      });
      threadMetaMap.set({ ...threadMetaMap(), [sessionId]: updated });
      await archiveSessionCore(sessionId, true);
    }
    showToast(`已移除工作树 ${worktreeLabel}`, { tone: "primary" });
    return true;
  } catch (error) {
    const message = errorText(error);
    lastError.set(message);
    showToast(`移除工作树失败：${message}`, { tone: "danger" });
    return false;
  } finally {
    setBusy("sessionOp", false);
  }
}

export function exportActiveSessionMarkdown(): string | undefined {
  const snap = activeSnapshot();
  if (!snap) return undefined;
  const lines: string[] = [
    `# ${snap.title || "未命名对话"}`,
    "",
    `- Workspace: \`${snap.workspace}\``,
    `- Model: \`${snap.model}\``,
    `- Updated: ${snap.updatedAt}`,
    "",
  ];
  for (const msg of snap.messages) {
    if (msg.role === "system") continue;
    if (msg.role === "user") {
      lines.push("## User", "", msg.content, "");
    } else if (msg.role === "assistant" && msg.content) {
      lines.push("## Assistant", "", msg.content, "");
    }
  }
  return lines.join("\n");
}

export async function copyActiveSessionMarkdown(): Promise<boolean> {
  const markdown = exportActiveSessionMarkdown();
  if (!markdown) {
    showToast("当前没有可复制的对话内容", { tone: "danger" });
    return false;
  }
  try {
    const result = await Clipboard.writeText(markdown);
    if (result === "failed") {
      showToast("复制对话失败", { tone: "danger" });
      return false;
    }
    showToast("已复制当前对话 Markdown", { tone: "primary" });
    return true;
  } catch {
    showToast("复制对话失败", { tone: "danger" });
    return false;
  }
}

export async function manualRefresh(): Promise<void> {
  if (isBusy("refresh") || connectionState() !== "online") return;
  setBusy("refresh", true);
  lastError.set(undefined);
  try {
    await Promise.all([
      refreshProjects(),
      refreshSessions(),
      syncHostState(),
      refreshThreadMeta(),
      refreshSuperAgent(),
    ]);
  } catch (error) {
    lastError.set(errorText(error));
  } finally {
    setBusy("refresh", false);
  }
}

let sessionDrafts: SessionDraftStore<ImageAttachment> = createSessionDraftStore();
const draftStoreVersion = signal(0);
let persistedActiveSessionId: string | undefined;
let draftPersistTimer: ReturnType<typeof setTimeout> | undefined;
let composerPersistenceBound = false;
let selectionGuardState: SelectionGuardState = createSelectionGuardState();

function syncSessionDrafts(next: SessionDraftStore<ImageAttachment>, persistNow = false): void {
  sessionDrafts = next;
  draftStoreVersion.update((v) => v + 1);
  if (persistNow) persistComposerDraftsNow();
  else schedulePersistComposerDrafts();
}

const hasActiveComposerDraft = computed<boolean>(
  () => composerText().trim().length > 0 || composerImages().length > 0,
);

export const draftSessionIds = computed<ReadonlySet<string>>(() => {
  draftStoreVersion();
  return getDraftSessionIds(
    sessionDrafts,
    activeSessionId(),
    hasActiveComposerDraft() ? "1" : "",
    0,
  );
});

function persistActiveSessionId(sessionId: string | undefined): void {
  void Storage.setItem(STORAGE_ACTIVE_SESSION_KEY, sessionId ?? "").catch(() => {
    // Ignore storage quota/private mode errors.
  });
}

function persistComposerDraftsNow(): void {
  if (draftPersistTimer !== undefined) {
    clearTimeout(draftPersistTimer);
    draftPersistTimer = undefined;
  }
  const payload = serializeDraftStore(sessionDrafts, {
    activeSessionId: activeSessionId(),
    activeText: composerText(),
    recentPrompts: recentPrompts(),
  });
  void Storage.setItem(STORAGE_COMPOSER_KEY, JSON.stringify(payload)).catch(() => {
    // Ignore storage quota/private mode errors.
  });
}

function schedulePersistComposerDrafts(): void {
  if (draftPersistTimer !== undefined) clearTimeout(draftPersistTimer);
  draftPersistTimer = setTimeout(() => {
    draftPersistTimer = undefined;
    persistComposerDraftsNow();
  }, 300);
}

function bindComposerPersistence(): void {
  if (composerPersistenceBound) return;
  composerPersistenceBound = true;
  effect(() => {
    composerText();
    recentPrompts();
    if (!localHydrated) return;
    schedulePersistComposerDrafts();
  });
}

async function hydrateComposerState(): Promise<void> {
  try {
    const [rawDrafts, rawActiveId] = await Promise.all([
      Storage.getItem(STORAGE_COMPOSER_KEY).catch(() => null),
      Storage.getItem(STORAGE_ACTIVE_SESSION_KEY).catch(() => null),
    ]);
    if (rawActiveId && rawActiveId.trim().length > 0) {
      persistedActiveSessionId = rawActiveId.trim();
    }
    if (!rawDrafts) return;
    const parsed = deserializeDraftStore<ImageAttachment>(JSON.parse(rawDrafts));
    sessionDrafts = parsed.drafts;
    batch(() => {
      draftStoreVersion.update((v) => v + 1);
      if (parsed.recentPrompts.length > 0) {
        recentPrompts.set(parsed.recentPrompts);
      }
      const curId = activeSessionId();
      if (curId && composerText().trim().length === 0) {
        const restored = parsed.drafts.textBySession.get(curId);
        if (restored) composerText.set(restored);
      }
    });
  } catch {
    // Ignore malformed persisted drafts.
  }
}

function advanceSelectionSeq(): number {
  selectionGuardState = bumpSelectionSeq(selectionGuardState);
  return selectionGuardState.seq;
}

function saveSessionDraft(sessionId: string | undefined): void {
  syncSessionDrafts(
    saveSessionDraftToStore(sessionDrafts, sessionId, {
      text: composerText(),
      images: composerImages(),
    }),
  );
}

function clearSessionDraft(sessionId: string | undefined): void {
  syncSessionDrafts(clearSessionDraftInStore(sessionDrafts, sessionId), true);
}

export function setExplicitEmptyWorkbench(value: boolean): void {
  explicitEmptyWorkbench.set(value);
}

export function clearActiveSessionToEmptyWorkbench(): void {
  const next = transitionToEmptyWorkbench({
    activeSessionId: activeSessionId(),
    explicitEmptyWorkbench: explicitEmptyWorkbench(),
    stageMode: stageMode(),
    composer: { text: composerText(), images: composerImages() },
    drafts: sessionDrafts,
  });
  syncSessionDrafts(next.drafts, true);
  persistActiveSessionId(undefined);
  advanceSelectionSeq();
  batch(() => {
    explicitEmptyWorkbench.set(next.explicitEmptyWorkbench);
    activeSessionId.set(next.activeSessionId);
    setStageMode(next.stageMode);
    composerText.set(next.composer.text);
    composerImages.set(next.composer.images);
    composerModelOverride.set(undefined);
  });
}

function recordNavHistory(sessionId: string | undefined): void {
  if (!sessionId) return;
  const current = navHistory();
  const next = pushNavHistory(current, sessionId);
  if (next !== current) navHistory.set(next);
}

async function reconcileAfterThreadRemoval(removedId: string): Promise<void> {
  const navigable = navigableSessionIdSet();
  const current = activeSessionId();
  if (current !== removedId) {
    const reconciled = reconcileNavHistory(navHistory(), navigable, current);
    if (reconciled !== navHistory()) navHistory.set(reconciled);
    return;
  }
  const steppedBack = stepNavHistory(navHistory(), -1, navigable, removedId);
  const fallbackId = steppedBack.sessionId ?? visibleSessions().find((item) => item.id !== removedId)?.id;
  navHistory.set(reconcileNavHistory(navHistory(), navigable, fallbackId));
  if (fallbackId) {
    await selectSession(fallbackId, { recordHistory: false });
  } else {
    clearSessionDraft(removedId);
    advanceSelectionSeq();
    batch(() => {
      explicitEmptyWorkbench.set(false);
      activeSessionId.set(undefined);
      setStageMode("chat");
      composerText.set("");
      composerImages.set([]);
      composerModelOverride.set(undefined);
    });
  }
}

async function stepNavigationHistory(delta: -1 | 1): Promise<boolean> {
  const navigable = navigableSessionIdSet();
  const stepped = stepNavHistory(navHistory(), delta, navigable, activeSessionId());
  if (!stepped.sessionId) return false;
  navHistory.set(stepped.state);
  await selectSession(stepped.sessionId, { recordHistory: false });
  return true;
}

export async function navigateBack(): Promise<boolean> {
  return stepNavigationHistory(-1);
}

export async function navigateForward(): Promise<boolean> {
  return stepNavigationHistory(1);
}

export async function selectSession(
  sessionId: string,
  options?: { recordHistory?: boolean; skipRefresh?: boolean },
): Promise<void> {
  const prevId = activeSessionId();
  const ptyOnly = isPtyThread(sessionId);
  const nextDraftState = transitionSelectSessionWithDraft(
    {
      activeSessionId: prevId,
      explicitEmptyWorkbench: explicitEmptyWorkbench(),
      stageMode: stageMode(),
      composer: { text: composerText(), images: composerImages() },
      drafts: sessionDrafts,
    },
    sessionId,
    ptyOnly,
  );
  syncSessionDrafts(nextDraftState.drafts);
  persistActiveSessionId(sessionId);
  advanceSelectionSeq();
  if (options?.recordHistory !== false) {
    if (prevId && prevId !== sessionId && navHistory().entries.length === 0) {
      recordNavHistory(prevId);
    }
    recordNavHistory(sessionId);
  }
  const targetSummary = sortedSessions().find((item) => item.id === sessionId);
  const targetMeta = threadMetaMap()[sessionId];
  const resolvedWorkspace = resolveSessionDefaultWorkspace(targetSummary, targetMeta);
  batch(() => {
    explicitEmptyWorkbench.set(nextDraftState.explicitEmptyWorkbench);
    sidebarOpen.set(false);
    activeSessionId.set(nextDraftState.activeSessionId);
    syncCarouselCardForSession(sessionId);
    if (prevId !== sessionId) {
      composerText.set(nextDraftState.composer.text);
      composerImages.set(nextDraftState.composer.images);
    }
    composerModelOverride.set(undefined);
    if (resolvedWorkspace) {
      workspace.set(resolvedWorkspace);
    }
    if (nextDraftState.stageMode !== stageMode()) {
      setStageMode(nextDraftState.stageMode);
    }
    if (ptyOnly) {
      const firstPane = panesForThread(sessionId)[0];
      if (firstPane) focusPane(firstPane.id, "terminal");
    }
    scrollToBottomTick.update((n) => n + 1);
  });
  if (ptyOnly || options?.skipRefresh) return;
  void refreshInputQueue(sessionId);
  const cached = snapshots()[sessionId];
  if (!cached) {
    await refreshSession(sessionId);
    return;
  }
  const skip = shouldSkipSessionRefresh({
    cachedSnapshot: cached,
    summary: targetSummary,
    runStatus: runFor(sessionId).status,
    isStale: isSessionStale(staleSessions, sessionId),
  });
  if (!skip) {
    void refreshSession(sessionId);
  }
}

function adoptCoreSettings(settings: PublicSettings): void {
  coreSettings.set(settings);
  permissionMode.set(settings.defaultPermission ?? "workspace");
  setColorScheme(settings.theme ?? "system");
}

export async function listProviderModels(
  sourceId?: string,
  refresh = false,
): Promise<readonly string[]> {
  return client.rpc<readonly string[]>("listModels", {
    ...(sourceId ? { sourceId } : {}),
    ...(refresh ? { refresh: true } : {}),
  });
}

export async function listProviderCatalog(
  sourceId: string,
  refresh = false,
): Promise<Extract<ModelAccessResult, { type: "catalog" }>> {
  const result = await client.rpc<ModelAccessResult>("modelAccess", {
    input: {
      type: "catalog",
      sourceId,
      includeUnselected: true,
      ...(refresh ? { refresh: true } : {}),
    },
  });
  if (result.type !== "catalog") throw new Error("Forge Core 返回了错误的模型目录响应。");
  return result;
}

export async function listProviderPresets(): Promise<readonly PublicProviderPreset[]> {
  const result = await client.rpc<ModelAccessResult>("modelAccess", {
    input: { type: "presets" },
  });
  if (result.type !== "presets") throw new Error("Forge Core 返回了错误的预设响应。");
  return result.presets;
}

export async function browseDirectories(path?: string): Promise<WorkspaceDirectoryPage> {
  return client.browseWorkspaces(path);
}

let coreConfigRequest = 0;
let settingsSaveTail: Promise<void> = Promise.resolve();

export async function refreshCoreConfig(): Promise<boolean> {
  const request = ++coreConfigRequest;
  settingsLoadState.set("loading");
  settingsLoadError.set(undefined);
  const modelsPromise = listProviderModels().catch(() => [] as readonly string[]);
  try {
    const settings = await client.rpc<PublicSettings>("getSettings");
    if (request !== coreConfigRequest) return false;
    adoptCoreSettings(settings);
    settingsLoadState.set("ready");
    const models = await modelsPromise;
    if (request === coreConfigRequest) availableModels.set(models);
    return true;
  } catch (error) {
    if (request !== coreConfigRequest) return false;
    settingsLoadState.set("error");
    settingsLoadError.set(errorText(error));
    if (!coreSettings()) availableModels.set([]);
    return false;
  }
}

export function saveSettings(input: ConfigureInput): Promise<PublicSettings> {
  const operation = settingsSaveTail.then(async () => {
    const settings = await client.rpc<PublicSettings>("updateSettings", { input });
    coreConfigRequest += 1;
    batch(() => {
      adoptCoreSettings(settings);
      settingsLoadState.set("ready");
      settingsLoadError.set(undefined);
    });
    return settings;
  });
  settingsSaveTail = operation.then(
    () => undefined,
    () => undefined,
  );
  return operation;
}

export function openSettings(section?: SettingsSection): void {
  batch(() => {
    if (section) settingsSection.set(section);
    sidebarOpen.set(false);
    commandPaletteOpen.set(false);
    settingsOpen.set(true);
  });
}

export async function applyThemePreference(theme: ThemePreference): Promise<void> {
  setColorScheme(theme);
  if (!settingsWritable()) return;
  try {
    await saveSettings({ settings: { theme } });
  } catch (error) {
    lastError.set(errorText(error));
  }
}

export function applyThemePreset(preset: ThemePreset): void {
  themePresetTouched = true;
  const next = syncRuntimeThemePreset(preset);
  writeLocalStorageItem(THEME_PRESET_STORAGE_KEY, next);
  void Storage.setItem(THEME_PRESET_STORAGE_KEY, next).catch(() => {
    // Storage quota or private browsing errors should not interrupt the workbench.
  });
}

export async function setPermissionMode(
  mode: PermissionPreference,
): Promise<"updated" | "busy" | "offline" | "error"> {
  if (connectionState() !== "online") return "offline";
  if (isBusy("permission")) return "busy";
  const previous = permissionMode();
  permissionMode.set(mode);
  setBusy("permission", true);
  lastError.set(undefined);
  try {
    const sessionId = activeSessionId();
    const run = runFor(sessionId);
    if (sessionId && run.runId && isWorkingStatus(run.status)) {
      const updated = await client.rpc<PermissionPreference>("setRunPermission", {
        runId: run.runId,
        permission: mode,
      });
      updateRun(sessionId, { permission: updated });
    }
    if (settingsWritable()) {
      await saveSettings({ settings: { defaultPermission: mode } });
    }
    return "updated";
  } catch (error) {
    permissionMode.set(previous);
    lastError.set(errorText(error));
    return "error";
  } finally {
    setBusy("permission", false);
  }
}

export async function enableAutoAndApprove(): Promise<void> {
  if (connectionState() !== "online") return;
  await setPermissionMode("unrestricted");
  if (activeRun().pendingApproval) {
    await answerApproval(true);
  }
}

export function closeSettings(): void {
  holdPairingGate.set(false);
  settingsOpen.set(false);
}

type SettingsCloseGuard = () => Promise<boolean>;
let settingsCloseGuard: SettingsCloseGuard | undefined;

export function registerSettingsCloseGuard(guard: SettingsCloseGuard): void {
  settingsCloseGuard = guard;
}

export async function confirmLeaveSettingsIfOpen(): Promise<boolean> {
  if (!settingsOpen()) return true;
  if (settingsCloseGuard) {
    const closed = await settingsCloseGuard();
    return closed && !settingsOpen();
  }
  closeSettings();
  return !settingsOpen();
}

export async function navigateToSessionFromToast(sessionId: string): Promise<boolean> {
  if (!(await confirmLeaveSettingsIfOpen())) return false;
  await selectSession(sessionId);
  return true;
}

export async function navigateToBotSessionFromToast(): Promise<boolean> {
  if (!(await confirmLeaveSettingsIfOpen())) return false;
  await openBotSession();
  return true;
}

export async function createSession(
  targetWorkspace?: string,
  targetProjectId?: string,
): Promise<SessionSnapshot | undefined> {
  const project = targetProjectId ? projectById(targetProjectId) : undefined;
  const root = project?.primaryWorkspace || targetWorkspace?.trim() || workspace() || connectInfo()?.workspace;
  if (isBusy("create")) return undefined;
  if (connectionState() !== "online") throw new Error("Forge Core 当前离线。");
  if (!root && !project) throw new Error("请先选择一个工作区。");
  const startSeq = selectionGuardState.seq;
  setBusy("create", true);
  lastError.set(undefined);
  try {
    const configuredModel = coreSettings()?.model?.trim() || availableModels()[0];
    const rawSnapshot = await client.rpc<SessionSnapshot>("createSession", {
      input: {
        ...(project ? { projectId: project.id } : { workspace: root }),
        ...(configuredModel ? { model: configuredModel } : {}),
      },
    });
    const snapshot: SessionSnapshot = rawSnapshot.transcript
      ? rawSnapshot
      : {
          ...rawSnapshot,
          transcript: createEmptySessionPageInfo(rawSnapshot.messages.length, rawSnapshot.events.length),
        };
    const resolvedRoot = snapshot.workspace || root || "";
    staleSessions = clearSessionStale(staleSessions, snapshot.id);
    batch(() => {
      sidebarOpen.set(false);
      if (resolvedRoot) {
        if (canApplyAsyncSelection(startSeq, selectionGuardState)) {
          workspace.set(resolvedRoot);
        }
        if (!registeredWorkspaces().includes(resolvedRoot)) {
          registeredWorkspaces.set([...registeredWorkspaces(), resolvedRoot]);
          persistFleetMeta();
        }
      }
      putSnapshot(snapshot);
      if (!sessions().some((s) => s.id === snapshot.id)) {
        sessions.set(sortSessions([snapshot, ...sessions()]));
      }
    });
    if (!canApplyAsyncSelection(startSeq, selectionGuardState)) {
      scheduleCoalescedSessionsRefresh();
      return snapshot;
    }
    await selectSession(snapshot.id, { skipRefresh: true });
    if (canApplyAsyncSelection(selectionGuardState.seq, selectionGuardState)) {
      syncCarouselCardForSession(snapshot.id);
    }
    return snapshot;
  } catch (error) {
    lastError.set(errorText(error));
    throw error;
  } finally {
    setBusy("create", false);
  }
}

export async function renameSession(sessionId: string, title: string): Promise<void> {
  const trimmed = title.trim();
  if (!trimmed || isBusy("sessionOp")) return;
  if (isPtyThread(sessionId)) {
    const meta = threadMetaMap()[sessionId];
    if (!meta) return;
    const saved = await fleetUpsertThreadMeta({ ...meta, title: trimmed }).catch(() => ({ ...meta, title: trimmed }));
    threadMetaMap.set({ ...threadMetaMap(), [sessionId]: saved });
    return;
  }
  if (connectionState() !== "online") throw new Error("Forge Core 当前离线。");
  setBusy("sessionOp", true);
  lastError.set(undefined);
  try {
    const snapshot = await client.rpc<SessionSnapshot>("renameSession", { sessionId, title: trimmed });
    const syncResult = recordSessionMetadataMutation(sessionPageSyncState, sessionId, {
      title: snapshot.title,
      updatedAt: snapshot.updatedAt,
    });
    sessionPageSyncState = syncResult.state;
    const merged = mergeSessionMetadata(snapshots()[sessionId], snapshot);
    if (merged) putSnapshot(merged);
    updateSummary(sessionId, { title: snapshot.title, updatedAt: snapshot.updatedAt });
    if (syncResult.shouldReconcileTail) {
      void refreshSession(sessionId);
    }
  } catch (error) {
    lastError.set(errorText(error));
    throw error;
  } finally {
    setBusy("sessionOp", false);
  }
}

async function archiveSessionCore(sessionId: string, archived: boolean): Promise<void> {
  if (isPtyThread(sessionId)) {
    const meta = threadMetaMap()[sessionId];
    if (!meta) return;
    const saved = await fleetUpsertThreadMeta({ ...meta, archived }).catch(() => ({ ...meta, archived }));
    threadMetaMap.set({ ...threadMetaMap(), [sessionId]: saved });
    if (archived && !showArchivedSessions()) {
      await reconcileAfterThreadRemoval(sessionId);
    }
    return;
  }
  if (connectionState() !== "online") return;
  const snapshot = await client.rpc<SessionSnapshot>("archiveSession", { sessionId, archived });
  const syncResult = recordSessionMetadataMutation(sessionPageSyncState, sessionId, {
    archived: snapshot.archived,
    updatedAt: snapshot.updatedAt,
  });
  sessionPageSyncState = syncResult.state;
  const merged = mergeSessionMetadata(snapshots()[sessionId], snapshot);
  if (merged) putSnapshot(merged);
  updateSummary(sessionId, { archived: snapshot.archived, updatedAt: snapshot.updatedAt });
  if (archived && !showArchivedSessions()) {
    await reconcileAfterThreadRemoval(sessionId);
  } else if (syncResult.shouldReconcileTail) {
    void refreshSession(sessionId);
  }
}

export async function archiveSession(sessionId: string, archived: boolean): Promise<void> {
  if (isBusy("sessionOp")) return;
  const targetTitle = sortedSessions().find((s) => s.id === sessionId)?.title || "线程";
  if (isPtyThread(sessionId)) {
    await archiveSessionCore(sessionId, archived);
    if (archived) {
      showToast(`已归档「${targetTitle}」`, {
        durationMs: 6000,
        actionLabel: "撤销",
        onAction: async () => {
          if (!(await confirmLeaveSettingsIfOpen())) return false;
          await archiveSession(sessionId, false);
          await selectSession(sessionId);
          return true;
        },
      });
    }
    return;
  }
  if (connectionState() !== "online") return;
  setBusy("sessionOp", true);
  lastError.set(undefined);
  try {
    await archiveSessionCore(sessionId, archived);
    if (archived) {
      showToast(`已归档「${targetTitle}」`, {
        durationMs: 6000,
        actionLabel: "撤销",
        onAction: async () => {
          if (!(await confirmLeaveSettingsIfOpen())) return false;
          await archiveSession(sessionId, false);
          await selectSession(sessionId);
          return true;
        },
      });
    }
  } catch (error) {
    lastError.set(errorText(error));
  } finally {
    setBusy("sessionOp", false);
  }
}

export async function forkSession(sessionId: string): Promise<"ok" | "offline" | "busy" | "error"> {
  if (connectionState() !== "online") return "offline";
  if (isBusy("sessionOp")) return "busy";
  const startSeq = selectionGuardState.seq;
  setBusy("sessionOp", true);
  lastError.set(undefined);
  try {
    const snapshot = await client.rpc<SessionSnapshot>("forkSession", { sessionId });
    const req = beginSessionRequest(sessionPageSyncState, snapshot.id);
    sessionPageSyncState = req.state;
    const paged = await fetchSessionPage(snapshot.id).catch(() => ({
      ...snapshot,
      transcript: snapshot.transcript ?? createEmptySessionPageInfo(snapshot.messages.length, snapshot.events.length),
    }));
    if (shouldCommitSessionResponse(sessionPageSyncState, snapshot.id, req.snapshotVersion)) {
      sessionPageSyncState = completeSessionRequest(sessionPageSyncState, snapshot.id, req.snapshotVersion);
      staleSessions = clearSessionStale(staleSessions, snapshot.id);
      putSnapshot(paged);
    }
    if (!sessions().some((s) => s.id === snapshot.id)) {
      sessions.set(sortSessions([paged, ...sessions()]));
    }
    if (!canApplyAsyncSelection(startSeq, selectionGuardState)) {
      scheduleCoalescedSessionsRefresh();
      return "ok";
    }
    await selectSession(snapshot.id, { skipRefresh: true });
    if (canApplyAsyncSelection(selectionGuardState.seq, selectionGuardState)) {
      syncCarouselCardForSession(snapshot.id);
    }
    return "ok";
  } catch (error) {
    lastError.set(errorText(error));
    return "error";
  } finally {
    setBusy("sessionOp", false);
  }
}

export async function compactSession(sessionId: string): Promise<"ok" | "offline" | "busy" | "error"> {
  if (connectionState() !== "online") return "offline";
  if (isBusy("sessionOp")) return "busy";
  setBusy("sessionOp", true);
  lastError.set(undefined);
  try {
    await client.rpc<SessionSnapshot>("compactSession", { sessionId });
    const req = beginSessionRequest(sessionPageSyncState, sessionId, "refresh");
    sessionPageSyncState = req.state;
    try {
      const rawPaged = await fetchSessionPage(sessionId);
      if (shouldCommitSessionResponse(sessionPageSyncState, sessionId, req.snapshotVersion)) {
        sessionPageSyncState = completeSessionRequest(sessionPageSyncState, sessionId, req.snapshotVersion);
        const paged = reconcileCommittedPageMetadata(
          rawPaged,
          sessionPageSyncState,
          sessionId,
          req.snapshotVersion,
        );
        putSnapshot(paged);
        updateSummary(sessionId, {
          title: paged.title,
          status: paged.status,
          updatedAt: paged.updatedAt,
          model: paged.model,
          archived: paged.archived,
        });
      }
    } catch (readError) {
      if (shouldCommitSessionResponse(sessionPageSyncState, sessionId, req.snapshotVersion)) {
        sessionPageSyncState = completeSessionRequest(sessionPageSyncState, sessionId, req.snapshotVersion);
        lastError.set(errorText(readError));
        return "error";
      }
    }
    return "ok";
  } catch (error) {
    lastError.set(errorText(error));
    return "error";
  } finally {
    setBusy("sessionOp", false);
  }
}

export function addComposerImages(items: readonly ImageAttachment[]): void {
  const merged = [...composerImages(), ...items].slice(0, 4);
  composerImages.set(merged);
}

export function removeComposerImage(index: number): void {
  composerImages.set(composerImages().filter((_, i) => i !== index));
}

export async function sendPrompt(): Promise<void> {
  const sessionId = activeSessionId();
  const prompt = composerText().trim();
  const images = composerImages();
  if (!sessionId || isPtyThread(sessionId) || (!prompt && images.length === 0) || isBusy("send") || connectionState() !== "online") return;
  const currentStatus = runFor(sessionId).status ?? snapshots()[sessionId]?.status;
  if (isWorkingStatus(currentStatus)) {
    if (runningSubmitMode() === "steer") await steerActive();
    else await enqueueActive();
    return;
  }
  const perm = permissionMode();
  const mode = composerRunMode();
  const model = composerModelOverride();
  const attemptInput = { prompt, images: [...images] };
  const baselineMessages = snapshotTotalMessages(snapshots()[sessionId]);
  batch(() => {
    if (prompt) {
      const nextHistory = [prompt, ...recentPrompts().filter((p) => p !== prompt)].slice(0, 12);
      recentPrompts.set(nextHistory);
    }
    clearSessionDraft(sessionId);
    composerText.set("");
    composerImages.set([]);
    setBusy("send", true);
    lastError.set(undefined);
    scrollToBottomTick.update((n) => n + 1);
    setStreamBuffersImmediate(sessionId, "", "");
    updateRun(sessionId, {
      runId: undefined,
      status: "running",
      error: undefined,
      activity: "正在启动执行",
      permission: perm,
      currentTool: undefined,
      currentToolTarget: undefined,
      streamingText: "",
      streamingReasoning: "",
      streamingSettling: false,
      streamingGenerationId: undefined,
      streamingMessageIndex: undefined,
      streamingBaselineMessages: baselineMessages,
      lastAttempt: {
        input: attemptInput,
        journaled: false,
        baselineMessages,
      },
      optimisticUserMessage: {
        text: prompt || "（图片附件）",
        timestamp: new Date().toISOString(),
        ...(images.length > 0 ? { attachments: images.length } : {}),
        baselineMessages,
      },
    });
  });
  try {
    const handle = await client.rpc<RunHandle>("startRun", {
      input: {
        sessionId,
        prompt,
        mode,
        permission: perm,
        ...(model ? { model } : {}),
        ...(images.length > 0 ? { images } : {}),
      },
    });
    const nextRun = reconcileStartRunAck(runFor(sessionId), {
      runId: handle.runId,
      attemptInput,
      baselineMessages,
      acceptedActivity: "已受理请求",
    });
    updateRun(sessionId, {
      runId: nextRun.runId,
      status: nextRun.status,
      activity: nextRun.activity,
      lastAttempt: nextRun.lastAttempt,
    });
  } catch (error) {
    if (activeSessionId() === sessionId && composerText().trim().length === 0) {
      composerText.set(prompt);
      if (images.length > 0) composerImages.set(images);
    }
    const message = errorText(error);
    updateRun(sessionId, { status: "failed", error: message, activity: undefined, optimisticUserMessage: undefined });
    lastError.set(message);
  } finally {
    setBusy("send", false);
  }
}

/**
 * Sends the current (or provided) prompt; when invoked from an empty workbench with no
 * active session, transparently creates a new thread in the active workspace if a model
 * is configured, or prompts the user to open provider settings.
 */
export async function sendOrCreateThread(options?: {
  readonly prompt?: string;
  readonly images?: readonly ImageAttachment[];
  readonly workspace?: string;
  readonly projectId?: string;
}): Promise<boolean> {
  if (connectionState() !== "online") return false;
  const prompt = (options?.prompt ?? composerText()).trim();
  const images = options?.images ?? composerImages();
  if (!prompt && images.length === 0) return false;

  const existingId = activeSessionId();
  if (existingId && !isPtyThread(existingId)) {
    if (options?.prompt !== undefined) composerText.set(options.prompt);
    if (options?.images !== undefined) composerImages.set([...options.images]);
    await sendPrompt();
    return !lastError();
  }

  const hasConfiguredModel = Boolean(
    coreSettings()?.isConfigured ||
    coreSettings()?.model?.trim() ||
    availableModels().length > 0,
  );
  if (!hasConfiguredModel) {
    showToast("请先配置模型来源后再发送消息", {
      tone: "danger",
      durationMs: 6000,
      actionLabel: "去设置",
      onAction: () => openSettings("provider"),
    });
    return false;
  }

  const card = activeCarouselCard();
  const targetWorkspace = options?.workspace || card?.workspacePath || workspace() || connectInfo()?.workspace;
  const targetProjectId = options?.projectId ?? card?.projectId;
  let created: SessionSnapshot | undefined;
  try {
    created = await createSession(targetWorkspace, targetProjectId);
  } catch (error) {
    showToast(errorText(error), { tone: "danger" });
    return false;
  }
  if (!created) return false;
  batch(() => {
    composerText.set(prompt);
    if (images.length > 0) composerImages.set([...images]);
  });
  await sendPrompt();
  return !lastError();
}

/** T3 Code background submit: send current prompt and immediately spawn a fresh draft thread in the same workspace. */
export async function backgroundSubmitAndNew(): Promise<void> {
  const snap = activeSnapshot();
  const targetWorkspace = resolveSessionDefaultWorkspace(snap, activeThreadMeta()) || workspace();
  const targetProjectId = snap?.projectId;
  if ((!composerText().trim() && composerImages().length === 0) || !activeSessionId() || isPtyThread(activeSessionId())) return;
  await sendPrompt();
  if (!lastError()) {
    try {
      await createSession(targetWorkspace, targetProjectId);
    } catch (error) {
      showToast(errorText(error), { tone: "danger" });
    }
  }
}

export async function sendDirectPrompt(
  rawPrompt: string,
  images: readonly ImageAttachment[] = [],
): Promise<boolean> {
  const sessionId = activeSessionId();
  const prompt = rawPrompt.trim();
  if (!sessionId || isPtyThread(sessionId) || (!prompt && images.length === 0) || connectionState() !== "online") return false;
  const run = runFor(sessionId);
  const currentStatus = run.status ?? snapshots()[sessionId]?.status;
  const perm = permissionMode();
  const mode = composerRunMode();
  const model = composerModelOverride();

  if (isWorkingStatus(currentStatus)) {
    if (run.runId && !isBusy("steer")) {
      setBusy("steer", true);
      lastError.set(undefined);
      try {
        await client.rpc<null>("steerRun", {
          runId: run.runId,
          prompt,
          ...(images.length > 0 ? { images } : {}),
        });
        updateRun(sessionId, { activity: "已发送补充指令" });
        return true;
      } catch (error) {
        lastError.set(errorText(error));
        return false;
      } finally {
        setBusy("steer", false);
      }
    }
    if (isBusy("queue")) return false;
    setBusy("queue", true);
    lastError.set(undefined);
    try {
      await client.rpc<QueuedInput>("enqueueInput", {
        input: {
          inputId: requestId(),
          input: {
            sessionId,
            prompt,
            mode,
            permission: perm,
            ...(model ? { model } : {}),
            ...(images.length > 0 ? { images } : {}),
          },
        },
      });
      await refreshInputQueue(sessionId);
      return true;
    } catch (error) {
      lastError.set(errorText(error));
      return false;
    } finally {
      setBusy("queue", false);
    }
  }

  if (isBusy("send")) return false;
  const attemptInput = { prompt, images: [...images] };
  const baselineMessages = snapshotTotalMessages(snapshots()[sessionId]);
  batch(() => {
    setBusy("send", true);
    lastError.set(undefined);
    scrollToBottomTick.update((n) => n + 1);
    setStreamBuffersImmediate(sessionId, "", "");
    updateRun(sessionId, {
      runId: undefined,
      status: "running",
      error: undefined,
      activity: "正在启动执行",
      permission: perm,
      currentTool: undefined,
      currentToolTarget: undefined,
      streamingText: "",
      streamingReasoning: "",
      streamingSettling: false,
      streamingGenerationId: undefined,
      streamingMessageIndex: undefined,
      streamingBaselineMessages: baselineMessages,
      lastAttempt: {
        input: attemptInput,
        journaled: false,
        baselineMessages,
      },
      optimisticUserMessage: {
        text: prompt || "（图片附件）",
        timestamp: new Date().toISOString(),
        ...(images.length > 0 ? { attachments: images.length } : {}),
        baselineMessages,
      },
    });
  });
  try {
    const handle = await client.rpc<RunHandle>("startRun", {
      input: {
        sessionId,
        prompt,
        mode,
        permission: perm,
        ...(model ? { model } : {}),
        ...(images.length > 0 ? { images } : {}),
      },
    });
    const nextRun = reconcileStartRunAck(runFor(sessionId), {
      runId: handle.runId,
      attemptInput,
      baselineMessages,
      acceptedActivity: "已受理请求",
    });
    updateRun(sessionId, {
      runId: nextRun.runId,
      status: nextRun.status,
      activity: nextRun.activity,
      lastAttempt: nextRun.lastAttempt,
    });
    return true;
  } catch (error) {
    const message = errorText(error);
    updateRun(sessionId, { status: "failed", error: message, activity: undefined, optimisticUserMessage: undefined });
    lastError.set(message);
    return false;
  } finally {
    setBusy("send", false);
  }
}

export function canRetryLastTurn(): boolean {
  const snap = activeSnapshot();
  if (!snap || isPtyThread(snap.id)) return false;
  return resolveFailureRetryInput(snap, runFor(snap.id).lastAttempt) !== undefined;
}

export async function retryLastTurn(): Promise<void> {
  const snap = activeSnapshot();
  if (!snap || isPtyThread(snap.id) || activeWorking()) return;
  const input = resolveFailureRetryInput(snap, runFor(snap.id).lastAttempt);
  if (!input) return;
  await sendDirectPrompt(input.prompt, input.images);
}

export async function steerActive(): Promise<void> {
  const sessionId = activeSessionId();
  const prompt = composerText().trim();
  const images = composerImages();
  if (!sessionId || (!prompt && images.length === 0) || isBusy("steer") || connectionState() !== "online") return;
  const run = runFor(sessionId);
  if (!run.runId) {
    await enqueueActive();
    return;
  }
  batch(() => {
    if (prompt) {
      const nextHistory = [prompt, ...recentPrompts().filter((p) => p !== prompt)].slice(0, 12);
      recentPrompts.set(nextHistory);
    }
    clearSessionDraft(sessionId);
    composerText.set("");
    composerImages.set([]);
    setBusy("steer", true);
    lastError.set(undefined);
  });
  try {
    await client.rpc<null>("steerRun", {
      runId: run.runId,
      prompt,
      ...(images.length > 0 ? { images } : {}),
    });
    updateRun(sessionId, { activity: "已发送补充指令" });
  } catch (error) {
    if (activeSessionId() === sessionId && !composerText().trim()) {
      composerText.set(prompt);
      if (images.length > 0) composerImages.set(images);
    }
    lastError.set(errorText(error));
  } finally {
    setBusy("steer", false);
  }
}

export async function enqueueActive(): Promise<void> {
  const sessionId = activeSessionId();
  const prompt = composerText().trim();
  const images = composerImages();
  if (!sessionId || (!prompt && images.length === 0) || isBusy("queue") || connectionState() !== "online") return;
  const perm = permissionMode();
  const mode = composerRunMode();
  const model = composerModelOverride();
  batch(() => {
    if (prompt) {
      const nextHistory = [prompt, ...recentPrompts().filter((p) => p !== prompt)].slice(0, 12);
      recentPrompts.set(nextHistory);
    }
    clearSessionDraft(sessionId);
    composerText.set("");
    composerImages.set([]);
    setBusy("queue", true);
    lastError.set(undefined);
  });
  try {
    await client.rpc<QueuedInput>("enqueueInput", {
      input: {
        inputId: requestId(),
        input: {
          sessionId,
          prompt,
          mode,
          permission: perm,
          ...(model ? { model } : {}),
          ...(images.length > 0 ? { images } : {}),
        },
      },
    });
    await refreshInputQueue(sessionId);
  } catch (error) {
    if (activeSessionId() === sessionId && !composerText().trim()) {
      composerText.set(prompt);
      if (images.length > 0) composerImages.set(images);
    }
    lastError.set(errorText(error));
  } finally {
    setBusy("queue", false);
  }
}

export async function cancelQueuedInput(sessionId: string, inputId: string): Promise<void> {
  if (connectionState() !== "online" || isBusy("queue_cancel")) return;
  setBusy("queue_cancel", true);
  const existingItem = (inputQueues()[sessionId]?.items ?? []).find((item) => item.inputId === inputId);
  const removedPrompt = existingItem?.input?.prompt?.trim() ?? "";
  try {
    await client.rpc<boolean>("cancelInput", { sessionId, inputId });
    await refreshInputQueue(sessionId);
    showToast("已移除排队消息", {
      durationMs: 6000,
      ...(removedPrompt
        ? {
            actionLabel: "撤销",
            onAction: async () => {
              if (!(await confirmLeaveSettingsIfOpen())) return false;
              if (activeSessionId() !== sessionId) {
                await selectSession(sessionId);
              }
              insertTextIntoComposer(removedPrompt, { focus: true });
              return true;
            },
          }
        : {}),
    });
  } catch (error) {
    lastError.set(errorText(error));
  } finally {
    setBusy("queue_cancel", false);
  }
}

export async function toggleInputQueuePause(sessionId: string): Promise<void> {
  if (connectionState() !== "online" || isBusy("queue_pause")) return;
  setBusy("queue_pause", true);
  const paused = inputQueues()[sessionId]?.paused === true;
  try {
    const queue = await client.rpc<InputQueueSnapshot>(paused ? "resumeInputs" : "pauseInputs", { sessionId });
    inputQueues.set({ ...inputQueues(), [sessionId]: queue });
  } catch (error) {
    lastError.set(errorText(error));
  } finally {
    setBusy("queue_pause", false);
  }
}

export async function cancelActive(): Promise<void> {
  const sessionId = activeSessionId();
  if (!sessionId || isBusy("cancel")) return;
  const run = runFor(sessionId);
  setBusy("cancel", true);
  try {
    if (run.runId) {
      await client.rpc<null>("cancelRun", { runId: run.runId });
    } else {
      await client.rpc<boolean>("cancelSession", { sessionId });
    }
    updateRun(sessionId, { status: "cancelled", activity: "已请求停止" });
  } catch (error) {
    lastError.set(errorText(error));
  } finally {
    setBusy("cancel", false);
  }
}

export async function openBotSession(): Promise<void> {
  if (connectionState() !== "online") return;
  const existing = botSummary();
  if (existing) {
    botSessionId.set(existing.id);
    await selectSession(existing.id);
    setStageMode("chat");
    return;
  }
  if (botOpening()) return;
  const startSeq = selectionGuardState.seq;
  botOpening.set(true);
  lastError.set(undefined);
  try {
    const snapshot = await client.rpc<SessionSnapshot>(
      "getDispatcherSession",
      workspace() ? { workspace: workspace() } : {},
    );
    batch(() => {
      botSessionId.set(snapshot.id);
      putSnapshot(snapshot);
      if (!sessions().some((s) => s.id === snapshot.id)) {
        sessions.set(sortSessions([snapshot, ...sessions()]));
      }
    });
    if (!canApplyAsyncSelection(startSeq, selectionGuardState)) return;
    await selectSession(snapshot.id);
    setStageMode("chat");
  } catch (error) {
    lastError.set(errorText(error));
  } finally {
    botOpening.set(false);
  }
}

export async function answerChildApproval(
  childSessionId: string,
  runId: string | undefined,
  approvalId: string,
  approved: boolean,
): Promise<void> {
  if (connectionState() !== "online") return;
  const targetRunId = runId || runFor(childSessionId).runId;
  if (!targetRunId) {
    lastError.set("目标运行已结束。");
    return;
  }
  if (childApprovalBusy().has(approvalId)) return;
  const action: "approve" | "reject" = approved ? "approve" : "reject";
  const nextBusy = new Map(childApprovalBusy());
  nextBusy.set(approvalId, action);
  childApprovalBusy.set(nextBusy);
  try {
    await client.rpc<null>("answerApproval", {
      runId: targetRunId,
      approvalId,
      approved,
    });
    updateRun(childSessionId, {
      pendingApproval: undefined,
      status: "running",
      activity: approved ? "已批准执行" : "已拒绝执行",
    });
    const botId = botSummary()?.id ?? botSessionId();
    if (botId) {
      const prev = liveDispatcherNotices()[botId] ?? [];
      const childSummary = sessions().find((s) => s.id === childSessionId);
      const synthetic: DispatcherNoticePayload = {
        noticeId: requestId(),
        childSessionId,
        runId: targetRunId,
        kind: "approval_resolved",
        title: childSummary?.title ?? "会话",
        ...(childSummary?.projectId ? { projectId: childSummary.projectId } : {}),
        workspace: childSummary?.workspace ?? workspace() ?? "",
        status: "running",
        approvalId,
        approved,
      };
      liveDispatcherNotices.set({
        ...liveDispatcherNotices(),
        [botId]: [...prev, { timestamp: new Date().toISOString(), notice: synthetic }],
      });
    }
    showToast(approved ? "已批准操作" : "已拒绝操作", { tone: approved ? "primary" : "neutral" });
  } catch (error) {
    lastError.set(errorText(error));
  } finally {
    const doneBusy = new Map(childApprovalBusy());
    doneBusy.delete(approvalId);
    childApprovalBusy.set(doneBusy);
  }
}

export async function answerApproval(approved: boolean): Promise<void> {
  if (connectionState() !== "online") return;
  const sessionId = activeSessionId();
  if (!sessionId) return;
  const run = runFor(sessionId);
  const approval = run.pendingApproval;
  if (!run.runId || !approval || isBusy("approval_approve") || isBusy("approval_reject")) return;
  const busyKey: BusyAction = approved ? "approval_approve" : "approval_reject";
  setBusy(busyKey, true);
  try {
    await client.rpc<null>("answerApproval", {
      runId: run.runId,
      approvalId: approval.id,
      approved,
    });
    updateRun(sessionId, {
      pendingApproval: undefined,
      status: "running",
      activity: approved ? "已批准执行" : "已拒绝执行",
    });
  } catch (error) {
    lastError.set(errorText(error));
  } finally {
    setBusy(busyKey, false);
  }
}

function appendLimited(text: string, delta: string, limit: number): string {
  if (!delta) return text;
  const room = Math.max(0, limit - text.length);
  return text + delta.slice(0, room);
}

function usageLabel(event: AgentEvent): string | undefined {
  const usage = event.usage;
  if (!usage) return undefined;
  if ("totalTokens" in usage && typeof usage.totalTokens === "number") {
    return `${formatNumber(usage.totalTokens)} Token`;
  }
  return undefined;
}

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(tokens >= 100_000 ? 0 : 1)}k`;
  return String(Math.round(tokens));
}

function extractContextInfo(event: AgentEvent): { label: string; percent?: number } | undefined {
  const usage = event.usage;
  if (!usage || !("usedTokens" in usage) || typeof usage.usedTokens !== "number") return undefined;
  const used = formatCompactTokens(usage.usedTokens);
  const windowNum = "windowTokens" in usage && typeof usage.windowTokens === "number" && usage.windowTokens > 0
    ? usage.windowTokens
    : undefined;
  if (!windowNum) return { label: used };
  const percent = Math.min(100, Math.max(0, Math.round((usage.usedTokens / windowNum) * 100)));
  return {
    label: `${used}/${formatCompactTokens(windowNum)}`,
    percent,
  };
}

function contextLabel(event: AgentEvent): string | undefined {
  return extractContextInfo(event)?.label;
}

interface PendingRefresh {
  sessionIds: Set<string>;
  queueSessionIds: Set<string>;
  includeList: boolean;
}

const SESSION_REFRESH_COALESCE_MS = 200;
const SESSIONS_LIST_COALESCE_MS = 400;
const sessionRefreshTimers = new Map<string, ReturnType<typeof setTimeout>>();
const sessionRefreshInFlight = new Map<string, number>();
const sessionRefreshDeferred = new Set<string>();
let sessionsListRefreshTimer: ReturnType<typeof setTimeout> | undefined;

function isSessionRefreshInFlight(sessionId: string): boolean {
  return (sessionRefreshInFlight.get(sessionId) ?? 0) > 0;
}

function scheduleCoalescedSessionRefresh(sessionId: string): void {
  if (isSessionRefreshInFlight(sessionId)) {
    sessionRefreshDeferred.add(sessionId);
    return;
  }
  if (sessionRefreshTimers.has(sessionId)) return;
  const timer = setTimeout(() => {
    sessionRefreshTimers.delete(sessionId);
    if (connectionState() !== "online") return;
    if (sessionId !== activeSessionId()) {
      staleSessions = markSessionStale(staleSessions, sessionId);
      return;
    }
    if (isSessionRefreshInFlight(sessionId)) {
      sessionRefreshDeferred.add(sessionId);
      return;
    }
    void refreshSession(sessionId);
  }, SESSION_REFRESH_COALESCE_MS);
  sessionRefreshTimers.set(sessionId, timer);
}

function scheduleCoalescedSessionsRefresh(): void {
  if (sessionsListRefreshTimer !== undefined) return;
  sessionsListRefreshTimer = setTimeout(() => {
    sessionsListRefreshTimer = undefined;
    if (connectionState() !== "online") return;
    void refreshSessions().catch((error) => lastError.set(errorText(error)));
  }, SESSIONS_LIST_COALESCE_MS);
}

function queueRefresh(pending: PendingRefresh, sessionId: string, includeList = false): void {
  pending.sessionIds.add(sessionId);
  if (includeList) pending.includeList = true;
}

function queueInputQueueRefresh(pending: PendingRefresh, sessionId: string): void {
  pending.queueSessionIds.add(sessionId);
}

function flushPendingRefresh(pending: PendingRefresh): void {
  const active = activeSessionId();
  if (pending.includeList) {
    scheduleCoalescedSessionsRefresh();
  }
  for (const id of pending.sessionIds) {
    if (id === active) {
      scheduleCoalescedSessionRefresh(id);
    } else {
      staleSessions = markSessionStale(staleSessions, id);
    }
  }
  if (connectionState() === "online") {
    for (const id of pending.queueSessionIds) {
      if (id === active) {
        void refreshInputQueue(id);
      }
    }
  }
}

function isApprovalRequest(req: ApprovalRequest | AdvisorRequest | undefined): req is ApprovalRequest {
  return Boolean(req && "toolName" in req);
}

function isRunHostEvent(host: HostEvent): host is { runId: string; event: AgentEvent } {
  return "runId" in host && typeof host.runId === "string" && "event" in host && typeof host.event === "object" && host.event !== null;
}

let superAgentEventTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleSuperAgentRefresh(): void {
  if (superAgentEventTimer !== undefined) return;
  superAgentEventTimer = setTimeout(() => {
    superAgentEventTimer = undefined;
    void refreshSuperAgent();
  }, 500);
}

function handleHostEvent(host: HostEvent, pending: PendingRefresh): void {
  if (!isRunHostEvent(host)) {
    if ("type" in host && typeof host.type === "string" && host.type.startsWith("superagent_")) {
      scheduleSuperAgentRefresh();
      return;
    }
    if ("type" in host && host.type === "dispatcher_update") {
      const disp = host as DispatcherEvent;
      if (disp.dispatcherSessionId && disp.notice) {
        botSessionId.set(disp.dispatcherSessionId);
        const current = liveDispatcherNotices();
        const prev = current[disp.dispatcherSessionId] ?? [];
        if (!prev.some((item) => item.notice.noticeId === disp.notice.noticeId)) {
          liveDispatcherNotices.set({
            ...current,
            [disp.dispatcherSessionId]: [
              ...prev.slice(-199),
              { timestamp: disp.timestamp, notice: disp.notice },
            ],
          });
        }
        queueRefresh(pending, disp.dispatcherSessionId, true);
        queueRefresh(pending, disp.notice.childSessionId, true);
        const active = settingsOpen() ? undefined : activeSessionId();
        if (disp.notice.kind === "approval_requested" && active !== disp.notice.childSessionId) {
          showToast(`待审批 · ${disp.notice.title}`, {
            tone: "danger",
            actionLabel: "打开调度中心",
            onAction: () => navigateToBotSessionFromToast(),
          });
        } else if (
          (disp.notice.kind === "completed" || disp.notice.kind === "failed") &&
          active !== disp.dispatcherSessionId &&
          active !== disp.notice.childSessionId
        ) {
          showToast(
            `${disp.notice.kind === "failed" ? "执行失败" : "已完成"} · ${disp.notice.title}`,
            {
              tone: disp.notice.kind === "failed" ? "danger" : "primary",
              actionLabel: "打开",
              onAction: () => navigateToSessionFromToast(disp.notice.childSessionId),
            },
          );
        }
      }
    }
    return;
  }
  const event = host.event;
  const sessionId = event.sessionId;
  if (!sessionId) return;
  const isDelta = event.type === "text_delta" || event.type === "reasoning_delta";
  if (!isDelta && event.timestamp) scheduleSummaryUpdatedAt(sessionId, event.timestamp);

  if (event.type === "run_started") {
    const prevRun = runFor(sessionId);
    const baselineMessages = snapshots()[sessionId]
      ? snapshotTotalMessages(snapshots()[sessionId])
      : (prevRun.streamingBaselineMessages ?? 0);
    const prevAttempt = prevRun.lastAttempt;
    const nextAttempt: RunAttemptInputState =
      prevAttempt && (prevAttempt.runId === undefined || prevAttempt.runId === host.runId)
        ? { ...prevAttempt, runId: host.runId, journaled: true }
        : { runId: host.runId, journaled: true, baselineMessages };
    updateRun(sessionId, {
      runId: host.runId,
      status: "running",
      streamingText: "",
      streamingReasoning: "",
      streamingSettling: false,
      streamingGenerationId: undefined,
      streamingMessageIndex: undefined,
      streamingBaselineMessages: baselineMessages,
      lastAttempt: nextAttempt,
      pendingApproval: undefined,
      currentTool: undefined,
      currentToolTarget: undefined,
      toolPreviewStats: undefined,
      activity: "正在思考…",
      error: undefined,
      model: event.model,
      permission: event.permission,
      usageLabel: undefined,
      lastEventAt: event.timestamp,
    });
    updateSummary(sessionId, {
      status: "running",
      ...(event.title ? { title: event.title } : {}),
      ...(event.model ? { model: event.model } : {}),
    });
    queueRefresh(pending, sessionId, true);
    queueInputQueueRefresh(pending, sessionId);
    return;
  }

  if (event.type === "generation_started") {
    const current = runFor(sessionId);
    const keepSettlingUntilDelta = Boolean(
      current.streamingSettling && (peekStreamText(sessionId) || peekStreamReasoning(sessionId)),
    );
    if (!keepSettlingUntilDelta) {
      setStreamBuffersImmediate(sessionId, "", "");
    }
    updateRun(sessionId, {
      streamingGenerationId: event.generationId,
      streamingMessageIndex: event.messageIndex,
      streamingBaselineMessages: snapshots()[sessionId]
        ? snapshotTotalMessages(snapshots()[sessionId])
        : (current.streamingBaselineMessages ?? 0),
      ...(keepSettlingUntilDelta ? {} : { streamingSettling: false }),
      lastEventAt: event.timestamp,
    });
    return;
  }

  if (event.type === "retry_reset") {
    setStreamBuffersImmediate(sessionId, "", "");
    updateRun(sessionId, {
      streamingText: "",
      streamingReasoning: "",
      streamingSettling: false,
      currentTool: undefined,
      currentToolTarget: undefined,
      toolPreviewStats: undefined,
      lastEventAt: event.timestamp,
    });
    return;
  }

  if (event.type === "generation_finished") {
    flushStreamBuffers();
    const hasStreamed = Boolean(peekStreamText(sessionId).trim() || peekStreamReasoning(sessionId).trim());
    if (!hasStreamed) setStreamBuffersImmediate(sessionId, "", "");
    updateRun(sessionId, {
      ...(hasStreamed ? { streamingSettling: true } : { streamingText: "", streamingReasoning: "", streamingSettling: false }),
      currentTool: undefined,
      currentToolTarget: undefined,
      toolPreviewStats: undefined,
      lastEventAt: event.timestamp,
    });
    queueRefresh(pending, sessionId);
    return;
  }

  if (event.type === "text_delta" && event.text) {
    const current = runFor(sessionId);
    const isFreshStream = current.streamingSettling === true;
    queueStreamDelta("text", sessionId, event.text, isFreshStream);
    if (isFreshStream) {
      setStreamBuffersImmediate(sessionId, undefined, "");
    }
    // Avoid cloning global runStates on every token; only patch when run metadata actually transitions.
    if (isFreshStream || (current.status !== "running" && current.status !== "awaiting_approval") || current.activity !== undefined) {
      updateRun(sessionId, {
        status: current.status === "awaiting_approval" ? current.status : "running",
        ...(isFreshStream ? { streamingSettling: false } : {}),
        activity: undefined,
        lastEventAt: event.timestamp,
      });
    }
    return;
  }

  if (event.type === "reasoning_delta" && event.text) {
    const current = runFor(sessionId);
    const isFreshStream = current.streamingSettling === true;
    queueStreamDelta("reasoning", sessionId, event.text, isFreshStream);
    if (isFreshStream) {
      setStreamBuffersImmediate(sessionId, "", undefined);
      updateRun(sessionId, {
        streamingSettling: false,
        lastEventAt: event.timestamp,
      });
    }
    return;
  }

  if (event.type === "plan_updated" && event.plan) {
    updateRun(sessionId, { plan: event.plan, lastEventAt: event.timestamp });
    const snapshot = snapshots()[sessionId];
    if (snapshot) putSnapshot({ ...snapshot, plan: event.plan });
    return;
  }

  if (event.type === "agent_update" && event.childSessionId) {
    const current = subAgentStates();
    const prev = current[event.childSessionId];
    subAgentStates.set({
      ...current,
      [event.childSessionId]: {
        childSessionId: event.childSessionId,
        parentSessionId: sessionId,
        status: (event.status as SessionStatus | undefined) ?? prev?.status ?? "running",
        model: event.model ?? prev?.model,
        summary: event.summary ?? prev?.summary,
        currentTool: event.currentTool
          ? (event.currentTool.target ? `${event.currentTool.name} · ${event.currentTool.target}` : event.currentTool.name)
          : undefined,
        progressText: prev?.progressText,
        updatedAt: event.timestamp,
      },
    });
    queueRefresh(pending, sessionId, true);
    return;
  }

  if (event.type === "agent_progress" && event.childSessionId) {
    const current = subAgentStates();
    const prev = current[event.childSessionId];
    subAgentStates.set({
      ...current,
      [event.childSessionId]: {
        childSessionId: event.childSessionId,
        parentSessionId: sessionId,
        status: prev?.status ?? "running",
        model: prev?.model,
        summary: prev?.summary,
        currentTool: prev?.currentTool,
        progressText: event.text,
        updatedAt: event.timestamp,
      },
    });
    return;
  }

  if (event.type === "advisor_update") {
    queueRefresh(pending, sessionId);
    return;
  }

  if (event.type === "tool_call_preview") {
    updateRun(sessionId, {
      currentTool: event.name || "tool",
      toolPreviewStats: {
        ...(typeof event.argumentsChars === "number" ? { argsChars: event.argumentsChars } : {}),
        ...(typeof event.linesAdded === "number" ? { linesAdded: event.linesAdded } : {}),
        ...(typeof event.linesRemoved === "number" ? { linesRemoved: event.linesRemoved } : {}),
      },
      activity: `正在准备 ${describeToolTitleZh(event.name || "tool")}`,
      lastEventAt: event.timestamp,
    });
    return;
  }

  if (event.type === "tool_preview_reset") {
    updateRun(sessionId, {
      currentTool: undefined,
      currentToolTarget: undefined,
      toolPreviewStats: undefined,
      activity: undefined,
      lastEventAt: event.timestamp,
    });
    return;
  }

  if (event.type === "tool_started") {
    const info = event.call ? extractToolActivity(event.call) : undefined;
    flushStreamBuffers();
    const hasStreamed = Boolean(peekStreamText(sessionId).trim() || peekStreamReasoning(sessionId).trim());
    updateRun(sessionId, {
      ...(hasStreamed ? { streamingSettling: true } : {}),
      currentTool: info?.name ?? event.call?.function.name ?? "tool",
      currentToolTarget: info?.target || undefined,
      toolPreviewStats: undefined,
      activity: info
        ? (info.target ? `${describeToolTitleZh(info.name)} · ${info.target}` : `正在运行 ${describeToolTitleZh(info.name)}`)
        : "正在运行工具",
      lastEventAt: event.timestamp,
    });
    return;
  }

  if (event.type === "tool_finished") {
    updateRun(sessionId, {
      currentTool: undefined,
      currentToolTarget: undefined,
      activity: event.result?.isError ? "工具执行失败" : "工具执行完成",
      lastEventAt: event.timestamp,
    });
    queueRefresh(pending, sessionId);
    return;
  }

  if (event.type === "permission_changed" && event.permission) {
    updateRun(sessionId, {
      permission: event.permission,
      activity: `权限模式：${permissionLabel(event.permission)}`,
      lastEventAt: event.timestamp,
    });
    return;
  }

  if (event.type === "approval_requested" && isApprovalRequest(event.request)) {
    updateRun(sessionId, {
      status: "awaiting_approval",
      pendingApproval: event.request,
      activity: "等待确认",
      lastEventAt: event.timestamp,
    });
    updateSummary(sessionId, { status: "awaiting_approval" });
    queueRefresh(pending, sessionId);
    return;
  }

  if (event.type === "approval_resolved") {
    const current = runFor(sessionId);
    if (!current.pendingApproval || current.pendingApproval.id === event.approvalId) {
      updateRun(sessionId, {
        pendingApproval: undefined,
        status: "running",
        activity: event.approved ? "已批准执行" : "已拒绝执行",
        lastEventAt: event.timestamp,
      });
    } else {
      updateRun(sessionId, { lastEventAt: event.timestamp });
    }
    return;
  }

  if (event.type === "provider_retry") {
    updateRun(sessionId, {
      activity: `正在重试模型请求 (${event.attempt ?? 1}/${event.maxAttempts ?? 5})`,
      lastEventAt: event.timestamp,
    });
    return;
  }

  if (event.type === "context_usage") {
    const ctx = extractContextInfo(event);
    updateRun(sessionId, {
      contextLabel: ctx?.label ?? contextLabel(event),
      contextPercent: ctx?.percent,
      lastEventAt: event.timestamp,
    });
    return;
  }

  if (event.type === "state_changed" && event.status && event.status !== "superseded") {
    const current = runFor(sessionId);
    const status = current.pendingApproval ? "awaiting_approval" : event.status;
    updateRun(sessionId, { status, lastEventAt: event.timestamp });
    updateSummary(sessionId, { status });
    return;
  }

  if (event.type === "title_changed" && event.title) {
    const syncResult = recordSessionMetadataMutation(sessionPageSyncState, sessionId, {
      title: event.title,
    });
    sessionPageSyncState = syncResult.state;
    updateRun(sessionId, { lastEventAt: event.timestamp });
    updateSummary(sessionId, { title: event.title });
    const snapshot = snapshots()[sessionId];
    if (snapshot) putSnapshot({ ...snapshot, title: event.title });
    if (syncResult.shouldReconcileTail) {
      queueRefresh(pending, sessionId);
    }
    return;
  }

  if (event.type === "error" && event.error) {
    updateRun(sessionId, {
      error: errorText(event.error.message),
      activity: undefined,
      lastEventAt: event.timestamp,
    });
    return;
  }

  if (event.type === "run_finished" && event.status && event.status !== "superseded") {
    flushStreamBuffers();
    const current = runFor(sessionId);
    const nextRun = reconcileRunFinishedState(current, {
      runId: host.runId,
      status: event.status,
    });
    const hasStreamed = Boolean(peekStreamText(sessionId).trim() || peekStreamReasoning(sessionId).trim());
    if (!hasStreamed) setStreamBuffersImmediate(sessionId, "", "");
    updateRun(sessionId, {
      runId: nextRun.runId,
      status: nextRun.status,
      ...(hasStreamed
        ? { streamingSettling: true }
        : { streamingText: "", streamingReasoning: "", streamingSettling: false }),
      lastAttempt: nextRun.lastAttempt,
      pendingApproval: undefined,
      currentTool: undefined,
      currentToolTarget: undefined,
      toolPreviewStats: undefined,
      activity: nextRun.activity,
      usageLabel: usageLabel(event),
      lastEventAt: event.timestamp,
    });
    updateSummary(sessionId, { status: event.status });
    queueRefresh(pending, sessionId, true);
    queueInputQueueRefresh(pending, sessionId);
    return;
  }

  updateRun(sessionId, { lastEventAt: event.timestamp });
}

let reconnectTimer: number | undefined;
let reconnectAttempt = 0;
let reconnectInFlight: Promise<boolean> | undefined;
let localHydrated = false;
let localHydrationInFlight: Promise<void> | undefined;
let bootInFlight: Promise<void> | undefined;
let networkLifecycleBound = false;

function nextReconnectDelayMs(): number {
  const base = Math.min(15000, 1000 * Math.pow(2, Math.min(reconnectAttempt, 4)));
  const jitter = base * (0.85 + Math.random() * 0.3);
  reconnectAttempt += 1;
  return Math.round(jitter);
}

export function ingestHostEvents(events: readonly HostEvent[], nextCursor?: number): void {
  const pending: PendingRefresh = {
    sessionIds: new Set(),
    queueSessionIds: new Set(),
    includeList: false,
  };
  batch(() => {
    if (typeof nextCursor === "number") lastCursor.set(nextCursor);
    for (const hostEvent of events) handleHostEvent(hostEvent, pending);
  });
  flushPendingRefresh(pending);
}

export const __storeRefreshInternals = {
  SESSION_REFRESH_COALESCE_MS,
  SUMMARY_TIMESTAMP_COALESCE_MS,
  updateSummary,
  flushPendingSummaryUpdatedAt,
  resetTimers(): void {
    for (const timer of sessionRefreshTimers.values()) clearTimeout(timer);
    sessionRefreshTimers.clear();
    sessionRefreshInFlight.clear();
    sessionRefreshDeferred.clear();
    if (sessionsListRefreshTimer !== undefined) {
      clearTimeout(sessionsListRefreshTimer);
      sessionsListRefreshTimer = undefined;
    }
    pendingSummaryUpdatedAt.clear();
    if (summaryUpdatedAtTimer !== undefined) {
      clearTimeout(summaryUpdatedAtTimer);
      summaryUpdatedAtTimer = undefined;
    }
  },
};

function openEventStream(cursor: number): void {
  socketState.set("connecting");
  client.openEvents(cursor, {
    onOpen: () => {
      reconnectAttempt = 0;
      socketState.set("live");
    },
    onEvents: (events, nextCursor) => {
      ingestHostEvents(events, nextCursor);
    },
    onClose: (code) => {
      socketState.set("offline");
      workspaceAllowDeduper.reset();
      fleetHelloFallback.cancel();
      if (code === 4001) {
        reconnectAttempt = 0;
        connectionState.set("offline");
        void checkAuthAndAutoPair();
        return;
      }
      scheduleReconnect();
    },
    onError: () => socketState.set("offline"),
  });
}

async function reconnect(options?: { readonly forceFull?: boolean; readonly coldBoot?: boolean }): Promise<boolean> {
  if (reconnectInFlight) return reconnectInFlight;
  const run = (async (): Promise<boolean> => {
    connectionState.set("connecting");
    try {
      // Prefer cursor-based event resume before falling back to a full reconnect + snapshot reload.
      const currentCursor = lastCursor();
      if (!options?.forceFull && client.connectedClientId) {
        const resumable = await client.connectionResumable(currentCursor).catch(() => false);
        if (resumable) {
          reconnectAttempt = 0;
          connectionState.set("online");
          openEventStream(currentCursor);
          connectFleetEvents();
          void syncHostState();
          return true;
        }
      }

      if (!options?.coldBoot) {
        workspaceAllowDeduper.reset();
      }
      const info = await client.connect();
      reconnectAttempt = 0;
      batch(() => {
        connectInfo.set(info);
        if (!workspace()) workspace.set(info.workspace);
        connectionState.set("online");
        lastCursor.set(info.cursor);
      });
      openEventStream(info.cursor);
      if (options?.coldBoot) {
        fleetHelloFallback.resetBeforeConnect();
        connectFleetEvents();
        fleetHelloFallback.arm();
        await Promise.all([
          refreshProjects(),
          refreshSessions(),
          syncHostState(),
          refreshCoreConfig(),
        ]);
      } else {
        connectFleetEvents();
        await Promise.all([
          refreshThreadMeta(),
          refreshPtyState(),
          refreshProjects(),
          refreshSessions(),
          syncHostState(),
          refreshCoreConfig(),
        ]);
      }
      void refreshSuperAgent();
      return true;
    } catch (error) {
      workspaceAllowDeduper.reset();
      fleetHelloFallback.cancel();
      connectionState.set("offline");
      if (isAuthFailureError(error)) {
        reconnectAttempt = 0;
        void checkAuthAndAutoPair();
        return false;
      }
      lastError.set(errorText(error));
      scheduleReconnect();
      return false;
    } finally {
      reconnectInFlight = undefined;
    }
  })();
  reconnectInFlight = run;
  return run;
}

export const manualReconnecting = signal(false);
let manualReconnectInFlight: Promise<boolean> | undefined;

export async function reconnectNow(): Promise<boolean> {
  reconnectAttempt = 0;
  if (reconnectTimer !== undefined) {
    clearTimeout(reconnectTimer);
    reconnectTimer = undefined;
  }
  reconnectFleetEventsNow(true);
  return reconnect();
}

export function triggerManualReconnect(): Promise<boolean> {
  if (manualReconnectInFlight) return manualReconnectInFlight;
  manualReconnecting.set(true);
  const run = reconnectNow()
    .then((ok) => {
      if (ok) showToast("已重新连接", { tone: "primary" });
      else showToast("重连失败，请检查网络或服务状态", { tone: "danger" });
      return ok;
    })
    .catch(() => {
      showToast("重连失败，请检查网络或服务状态", { tone: "danger" });
      return false;
    })
    .finally(() => {
      manualReconnectInFlight = undefined;
      manualReconnecting.set(false);
    });
  manualReconnectInFlight = run;
  return run;
}

function scheduleReconnect(): void {
  if (reconnectTimer !== undefined) return;
  const delay = nextReconnectDelayMs();
  reconnectTimer = setTimeout(() => {
    reconnectTimer = undefined;
    void reconnect();
  }, delay);
}

function bindNetworkLifecycle(): void {
  if (networkLifecycleBound) return;
  networkLifecycleBound = true;
  client.onLeaseExpired = () => reconnect({ forceFull: true });
  const win = typeof globalThis !== "undefined"
    ? (globalThis as unknown as ViewportGlobal)
    : undefined;
  const syncViewportFromWindow = () => {
    const w = win?.window?.innerWidth;
    const hCandidates = [win?.window?.innerHeight, win?.window?.visualViewport?.height].filter(
      (v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0,
    );
    batch(() => {
      if (typeof w === "number") setViewportWidth(w);
      if (hCandidates.length > 0) setViewportHeight(Math.min(...hCandidates));
    });
  };
  win?.window?.addEventListener?.("offline", () => {
    socketState.set("offline");
    workspaceAllowDeduper.reset();
    fleetHelloFallback.cancel();
  });
  win?.window?.addEventListener?.("online", () => {
    if (authPhase() !== "ready") return;
    void reconnectNow();
  });
  win?.window?.addEventListener?.("resize", syncViewportFromWindow);
  win?.window?.visualViewport?.addEventListener?.("resize", syncViewportFromWindow);
  bindHoverCapability(win?.window as HoverWindowLike | undefined, setCanHover);
  win?.document?.addEventListener?.("visibilitychange", () => {
    if (win.document?.visibilityState !== "visible") return;
    if (authPhase() !== "ready") return;
    if (connectionState() !== "online" || socketState() !== "live") {
      void reconnectNow();
    } else {
      reconnectFleetEventsNow(false);
      void syncHostState();
    }
  });
}

let fleetSyncBound = false;

function bindFleetSync(): void {
  if (fleetSyncBound) return;
  fleetSyncBound = true;
  onFleetMetaEvent((event) => {
    if (event.type === "hello") {
      fleetHelloFallback.markHelloReceived();
      batch(() => {
        if (event.threads) threadMetaMap.set(event.threads);
        if (event.settled !== undefined) settledMap.set(event.settled);
        if (event.snoozed !== undefined) snoozedMap.set(event.snoozed);
      });
      return;
    }
    if (event.type === "thread_updated") {
      threadMetaMap.set({ ...threadMetaMap(), [event.thread.sessionId]: event.thread });
      return;
    }
    if (event.type === "thread_deleted") {
      const next = { ...threadMetaMap() };
      delete next[event.sessionId];
      threadMetaMap.set(next);
      void reconcileAfterThreadRemoval(event.sessionId);
      return;
    }
    if (event.type === "fleet_state_updated") {
      batch(() => {
        if (event.settled) settledMap.set(event.settled);
        if (event.snoozed) snoozedMap.set(event.snoozed);
      });
    }
  });
}

async function ensureLocalHydrated(): Promise<void> {
  if (localHydrated) return;
  if (localHydrationInFlight) return localHydrationInFlight;
  const run = (async () => {
    await Promise.all([hydrateFleetMeta(), hydrateComposerState()]);
    for (const dir of registeredWorkspaces()) {
      if (dir) void allowWorkspaceOnce(dir).catch(() => {});
    }
    localHydrated = true;
  })().finally(() => {
    localHydrationInFlight = undefined;
  });
  localHydrationInFlight = run;
  return run;
}

export async function boot(): Promise<void> {
  syncRuntimeThemePreset(themePreset());
  bindFleetSync();
  bindNetworkLifecycle();
  bindComposerPersistence();
  if (localHydrated && connectionState() === "online") return;
  if (bootInFlight) return bootInFlight;
  const run = (async () => {
    const authed = await checkAuthAndAutoPair();
    if (!authed) {
      workspaceAllowDeduper.reset();
      connectionState.set("offline");
      if (authPhase() === "pairing_required" || authPhase() === "error") {
        return;
      }
      scheduleReconnect();
      return;
    }
    await ensureLocalHydrated();
    if (connectionState() === "online") return;
    await reconnect({ forceFull: true, coldBoot: true });
  })().finally(() => {
    bootInFlight = undefined;
  });
  bootInFlight = run;
  return run;
}

export async function resumeAfterPairing(): Promise<boolean> {
  syncRuntimeThemePreset(themePreset());
  bindFleetSync();
  bindNetworkLifecycle();
  bindComposerPersistence();
  if (!localHydrated) {
    await boot();
    return connectionState() === "online";
  }
  reconnectAttempt = 0;
  if (reconnectTimer !== undefined) {
    clearTimeout(reconnectTimer);
    reconnectTimer = undefined;
  }
  lastError.set(undefined);
  reconnectFleetEventsNow(true);
  return reconnect({ forceFull: true });
}

export const activeSnapshotLoading = computed(() => {
  const id = activeSessionId();
  if (!id || isPtyThread(id)) return false;
  return snapshots()[id] === undefined;
});

let lastHistorySnap: SessionSnapshot | undefined;
let lastHistoryExtra: readonly { timestamp: string; notice: DispatcherNoticePayload }[] | undefined;
let lastHistoryItems: readonly TranscriptItem[] = [];

export const historyItems = computed<readonly TranscriptItem[]>(() => {
  const snapshot = activeSnapshot();
  if (!snapshot) return [];
  const extra = liveDispatcherNotices()[snapshot.id];
  if (snapshot === lastHistorySnap && extra === lastHistoryExtra) {
    return lastHistoryItems;
  }
  const built = buildTranscriptItems(snapshot, extra ?? []);
  lastHistorySnap = snapshot;
  lastHistoryExtra = extra;
  lastHistoryItems = built;
  return built;
});

export const historyMetadataIndex = computed<HistoryMetadataIndex>(() =>
  buildHistoryMetadataIndex(historyItems()),
);

export const optimisticUserItem = computed<UserTranscriptItem | undefined>(() => {
  const run = activeRun();
  const opt = run.optimisticUserMessage;
  if (!opt) return undefined;
  const { lastUserText } = historyMetadataIndex();
  const alreadyInHistory = Boolean(
    lastUserText !== undefined &&
    lastUserText.trim() === opt.text.trim() &&
    snapshotTotalMessages(activeSnapshot()) > opt.baselineMessages,
  );
  if (alreadyInHistory) return undefined;
  const sessionId = activeSessionId() ?? "live";
  return {
    id: `${sessionId}:user-${opt.baselineMessages}`,
    kind: "user",
    text: opt.text,
    ...(opt.timestamp ? { timestamp: opt.timestamp } : {}),
    ...(opt.attachments ? { attachments: opt.attachments } : {}),
    optimistic: true,
    animateEnter: true,
  };
});

export const liveReasoningItem = computed<ReasoningTranscriptItem | undefined>(() => {
  const sessionId = activeSessionId();
  if (!sessionId) return undefined;
  const rawReasoning = readStreamReasoning(sessionId);
  const trimmed = rawReasoning.trim();
  if (!trimmed) return undefined;
  const run = activeRun();
  const genId = run.streamingGenerationId;
  const id = genId
    ? `${sessionId}:reasoning-gen:${genId}`
    : run.streamingMessageIndex !== undefined
      ? `${sessionId}:reasoning-${run.streamingMessageIndex}`
      : `${sessionId}:live-reasoning`;
  const { itemIds, lastReasoning } = historyMetadataIndex();
  if (itemIds.has(id)) return undefined;
  if (run.streamingSettling && lastReasoning && lastReasoning.text.trim() === trimmed) {
    return undefined;
  }
  return {
    id,
    kind: "reasoning",
    text: clampText(trimmed, 8000),
    charCount: trimmed.length,
    live: run.streamingSettling !== true,
    settling: run.streamingSettling === true,
    animateEnter: true,
    ...(genId ? { generationId: genId } : {}),
  };
});

export const liveAssistantItem = computed<AssistantTranscriptItem | undefined>(() => {
  const sessionId = activeSessionId();
  if (!sessionId) return undefined;
  const rawText = readStreamText(sessionId);
  const trimmed = rawText.trim();
  if (!trimmed) return undefined;
  const run = activeRun();
  const genId = run.streamingGenerationId;
  const id = genId
    ? `${sessionId}:assistant-gen:${genId}`
    : run.streamingMessageIndex !== undefined
      ? `${sessionId}:assistant-${run.streamingMessageIndex}`
      : `${sessionId}:live-assistant`;
  const { itemIds, lastAssistant } = historyMetadataIndex();
  if (itemIds.has(id)) return undefined;
  if (run.streamingSettling && lastAssistant && lastAssistant.text.trim() === trimmed) {
    return undefined;
  }
  return {
    id,
    kind: "assistant",
    text: rawText,
    ...(run.lastEventAt ? { timestamp: run.lastEventAt } : {}),
    model: run.model ?? activeSnapshot()?.model,
    live: run.streamingSettling !== true,
    settling: run.streamingSettling === true,
    animateEnter: true,
    ...(genId ? { generationId: genId } : {}),
  };
});

/** Unified transcript list keeping stable keys across optimistic -> live -> persisted handoffs. */
export const transcriptItems = computed<readonly TranscriptItem[]>(() => {
  const base = historyItems();
  const optUser = optimisticUserItem();
  const reasoning = liveReasoningItem();
  const assistant = liveAssistantItem();
  if (!optUser && !reasoning && !assistant) return base;
  const items = [...base];
  if (optUser) items.push(optUser);
  if (reasoning) items.push(reasoning);
  if (assistant) items.push(assistant);
  return items;
});

export const showLiveWorking = computed(() =>
  activeWorking() &&
  (liveAssistantItem() === undefined || activeRun().currentTool !== undefined),
);

export const hasTranscriptContent = computed(() =>
  historyItems().length > 0 ||
  optimisticUserItem() !== undefined ||
  liveReasoningItem() !== undefined ||
  liveAssistantItem() !== undefined ||
  showLiveWorking() ||
  activeSnapshot()?.transcript?.hasMore === true
);

export const userTurnCount = computed(() =>
  activeSnapshot()?.messages.filter((message) => message.role === "user").length ?? 0
);
