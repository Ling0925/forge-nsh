export type SidebarAttentionState = "blocked" | "working" | "done" | "idle";

export interface SidebarAttentionInput {
  readonly state: SidebarAttentionState;
}

export interface SidebarSessionInput {
  readonly id: string;
  readonly title?: string;
  readonly workspace: string;
  readonly originWorkspace?: string;
  readonly projectId?: string;
  readonly updatedAt: string;
  readonly status?: string;
  readonly parentSessionId?: string;
  readonly agentRole?: { readonly kind: string; readonly ownerId?: string };
  readonly archived?: boolean;
}

export interface SidebarProjectInput {
  readonly id: string;
  readonly name: string;
  readonly primaryWorkspace: string;
  readonly updatedAt?: string;
}

export interface SidebarThreadMetaInput {
  readonly sessionId: string;
  readonly isolation?: string;
  readonly workspace?: string;
  readonly repoRoot?: string;
  readonly pinned?: boolean;
}

export type AttentionMapInput = Readonly<
  Record<string, SidebarAttentionInput | SidebarAttentionState>
>;

const ATTENTION_RANK: Record<SidebarAttentionState, number> = {
  blocked: 0,
  working: 1,
  done: 2,
  idle: 3,
};

export const DEFAULT_NAV_HISTORY_CAP = 50;
export const DEFAULT_RECENT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export interface NavHistoryState {
  readonly entries: readonly string[];
  readonly index: number;
}

export interface StepNavHistoryResult {
  readonly state: NavHistoryState;
  readonly sessionId: string | undefined;
}

export type NavigableSessionFilter =
  | ReadonlySet<string>
  | ((sessionId: string) => boolean);

function isNavigableId(sessionId: string, filter?: NavigableSessionFilter): boolean {
  if (!sessionId) return false;
  if (!filter) return true;
  return typeof filter === "function" ? filter(sessionId) : filter.has(sessionId);
}

export function createNavHistory(initialSessionId?: string): NavHistoryState {
  const trimmed = initialSessionId?.trim();
  if (!trimmed) return { entries: [], index: -1 };
  return { entries: [trimmed], index: 0 };
}

function normalizeNavIndex(state: NavHistoryState): number {
  if (state.entries.length === 0) return -1;
  if (state.index < 0) return -1;
  if (state.index >= state.entries.length) return state.entries.length - 1;
  return state.index;
}

function findNavStepIndex(
  state: NavHistoryState,
  delta: -1 | 1,
  filter?: NavigableSessionFilter,
  currentSessionId?: string,
): number {
  const idx = normalizeNavIndex(state);
  if (idx < 0) return -1;
  const currentEffectiveId = currentSessionId ?? state.entries[idx];
  if (delta === -1) {
    for (let i = idx - 1; i >= 0; i -= 1) {
      const candidate = state.entries[i];
      if (!candidate || !isNavigableId(candidate, filter)) continue;
      if (candidate === currentEffectiveId) continue;
      return i;
    }
    return -1;
  }
  for (let i = idx + 1; i < state.entries.length; i += 1) {
    const candidate = state.entries[i];
    if (!candidate || !isNavigableId(candidate, filter)) continue;
    if (candidate === currentEffectiveId) continue;
    return i;
  }
  return -1;
}

export function canNavBack(
  state: NavHistoryState,
  filter?: NavigableSessionFilter,
  currentSessionId?: string,
): boolean {
  return findNavStepIndex(state, -1, filter, currentSessionId) >= 0;
}

export function canNavForward(
  state: NavHistoryState,
  filter?: NavigableSessionFilter,
  currentSessionId?: string,
): boolean {
  return findNavStepIndex(state, 1, filter, currentSessionId) >= 0;
}

export function pushNavHistory(
  state: NavHistoryState,
  sessionId: string,
  maxLength = DEFAULT_NAV_HISTORY_CAP,
): NavHistoryState {
  const trimmed = sessionId.trim();
  if (!trimmed) return state;

  const idx = normalizeNavIndex(state);
  if (idx >= 0 && state.entries[idx] === trimmed) {
    return state;
  }

  const cap = Number.isFinite(maxLength) ? Math.max(1, Math.floor(maxLength)) : DEFAULT_NAV_HISTORY_CAP;
  const prefix = idx >= 0 ? state.entries.slice(0, idx + 1) : [];
  let nextEntries = [...prefix, trimmed];
  if (nextEntries.length > cap) {
    nextEntries = nextEntries.slice(nextEntries.length - cap);
  }
  return {
    entries: nextEntries,
    index: nextEntries.length - 1,
  };
}

export function stepNavHistory(
  state: NavHistoryState,
  delta: -1 | 1,
  filter?: NavigableSessionFilter,
  currentSessionId?: string,
): StepNavHistoryResult {
  const nextIndex = findNavStepIndex(state, delta, filter, currentSessionId);
  if (nextIndex < 0) return { state, sessionId: undefined };
  return {
    state: { entries: state.entries, index: nextIndex },
    sessionId: state.entries[nextIndex],
  };
}

export function reconcileNavHistory(
  state: NavHistoryState,
  filter: NavigableSessionFilter,
  activeSessionId?: string,
  maxLength = DEFAULT_NAV_HISTORY_CAP,
): NavHistoryState {
  const oldIdx = normalizeNavIndex(state);
  const filtered: string[] = [];
  let mappedIndex = -1;

  for (let i = 0; i < state.entries.length; i += 1) {
    const id = state.entries[i];
    if (!id || !isNavigableId(id, filter)) continue;
    if (filtered.length > 0 && filtered[filtered.length - 1] === id) {
      if (i <= oldIdx) mappedIndex = filtered.length - 1;
      continue;
    }
    filtered.push(id);
    if (i <= oldIdx) mappedIndex = filtered.length - 1;
  }

  const active = activeSessionId?.trim();
  if (!active || !isNavigableId(active, filter)) {
    if (filtered.length === 0) {
      return state.entries.length === 0 && state.index === -1 ? state : { entries: [], index: -1 };
    }
    const clamped = Math.max(0, Math.min(filtered.length - 1, mappedIndex < 0 ? filtered.length - 1 : mappedIndex));
    return { entries: filtered, index: clamped };
  }

  if (mappedIndex >= 0 && filtered[mappedIndex] === active) {
    if (
      filtered.length === state.entries.length &&
      mappedIndex === state.index &&
      filtered.every((id, i) => id === state.entries[i])
    ) {
      return state;
    }
    return { entries: filtered, index: mappedIndex };
  }

  let matchedIndex = -1;
  for (let i = Math.max(0, mappedIndex); i < filtered.length; i += 1) {
    if (filtered[i] === active) {
      matchedIndex = i;
      break;
    }
  }
  if (matchedIndex < 0) {
    for (let i = Math.min(filtered.length - 1, mappedIndex); i >= 0; i -= 1) {
      if (filtered[i] === active) {
        matchedIndex = i;
        break;
      }
    }
  }
  if (matchedIndex >= 0) {
    return { entries: filtered, index: matchedIndex };
  }

  const cap = Number.isFinite(maxLength) ? Math.max(1, Math.floor(maxLength)) : DEFAULT_NAV_HISTORY_CAP;
  const prefix = mappedIndex >= 0 ? filtered.slice(0, mappedIndex + 1) : filtered;
  let nextEntries = [...prefix, active];
  if (nextEntries.length > cap) {
    nextEntries = nextEntries.slice(nextEntries.length - cap);
  }
  return { entries: nextEntries, index: nextEntries.length - 1 };
}

export type StageModeKind = "chat" | "split" | "terminal";

export function resolveStageModeForSelection(
  currentStageMode: StageModeKind,
  isPtyTarget: boolean,
): StageModeKind {
  if (isPtyTarget) return "terminal";
  if (currentStageMode === "terminal") return "chat";
  return currentStageMode;
}

export interface ReconcileSessionSelectionInput {
  readonly currentSessionId: string | undefined;
  readonly navHistory: NavHistoryState;
  readonly navigableIds: NavigableSessionFilter;
  readonly visibleFallbackIds: readonly string[];
  readonly explicitEmptyWorkbench: boolean;
  readonly maxLength?: number;
}

export interface ReconcileSessionSelectionResult {
  readonly selectedSessionId: string | undefined;
  readonly navHistory: NavHistoryState;
  readonly shouldSelectSession: boolean;
  readonly clearExplicitEmptyWorkbench: boolean;
}

export function reconcileSessionSelection(
  input: ReconcileSessionSelectionInput,
): ReconcileSessionSelectionResult {
  const maxLength = input.maxLength ?? DEFAULT_NAV_HISTORY_CAP;
  const current = input.currentSessionId?.trim() || undefined;

  if (current && isNavigableId(current, input.navigableIds)) {
    let nextHistory = reconcileNavHistory(input.navHistory, input.navigableIds, current, maxLength);
    if (nextHistory.entries.length === 0) {
      nextHistory = pushNavHistory(nextHistory, current, maxLength);
    }
    return {
      selectedSessionId: current,
      navHistory: nextHistory,
      shouldSelectSession: false,
      clearExplicitEmptyWorkbench: false,
    };
  }

  if (!current && input.explicitEmptyWorkbench) {
    return {
      selectedSessionId: undefined,
      navHistory: reconcileNavHistory(input.navHistory, input.navigableIds, undefined, maxLength),
      shouldSelectSession: false,
      clearExplicitEmptyWorkbench: false,
    };
  }

  if (current) {
    const steppedBack = stepNavHistory(input.navHistory, -1, input.navigableIds, current);
    const steppedForward = steppedBack.sessionId
      ? undefined
      : stepNavHistory(input.navHistory, 1, input.navigableIds, current);
    const fallbackId =
      steppedBack.sessionId ??
      steppedForward?.sessionId ??
      input.visibleFallbackIds.find((id) => id !== current && isNavigableId(id, input.navigableIds));
    const baseHistory = steppedBack.sessionId
      ? steppedBack.state
      : steppedForward?.sessionId
        ? steppedForward.state
        : input.navHistory;
    let nextHistory = reconcileNavHistory(baseHistory, input.navigableIds, fallbackId, maxLength);
    if (fallbackId && nextHistory.entries.length === 0) {
      nextHistory = pushNavHistory(nextHistory, fallbackId, maxLength);
    }
    return {
      selectedSessionId: fallbackId,
      navHistory: nextHistory,
      shouldSelectSession: fallbackId !== undefined,
      clearExplicitEmptyWorkbench: input.explicitEmptyWorkbench,
    };
  }

  const fallbackId = input.visibleFallbackIds.find((id) => isNavigableId(id, input.navigableIds));
  let nextHistory = reconcileNavHistory(input.navHistory, input.navigableIds, fallbackId, maxLength);
  if (fallbackId && nextHistory.entries.length === 0) {
    nextHistory = pushNavHistory(nextHistory, fallbackId, maxLength);
  }
  return {
    selectedSessionId: fallbackId,
    navHistory: nextHistory,
    shouldSelectSession: fallbackId !== undefined,
    clearExplicitEmptyWorkbench: false,
  };
}

export type WorkspaceCardKind = "project" | "workspace" | "scratch";

export interface WorkspaceCard {
  readonly key: string;
  readonly kind: WorkspaceCardKind;
  readonly title: string;
  readonly subtitle: string;
  readonly index: number;
  readonly total: number;
  readonly indexLabel: string;
  readonly workspacePath?: string;
  readonly projectId?: string;
  readonly threadCount: number;
  readonly attentionCount: number;
  readonly blockedCount: number;
  readonly workingCount: number;
  readonly doneCount: number;
  readonly attention: SidebarAttentionState;
  readonly latestUpdatedAt: string;
}

export interface BuildWorkspaceCardsInput {
  readonly projects?: readonly SidebarProjectInput[];
  readonly workspaces?: readonly string[];
  readonly sessions?: readonly SidebarSessionInput[];
  readonly threadMetaMap?: Readonly<Record<string, SidebarThreadMetaInput>>;
  readonly attentionBySessionId?: AttentionMapInput;
  readonly scratchCount?: number;
  readonly activeWorkspace?: string;
}

function pathDisplayName(path: string): string {
  const trimmed = path.trim().replace(/[\\/]+$/, "");
  if (!trimmed) return "工作区";
  const idx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return (idx >= 0 ? trimmed.slice(idx + 1) : trimmed) || trimmed;
}

function resolveAttentionState(
  session: SidebarSessionInput,
  attentionMap?: AttentionMapInput,
): SidebarAttentionState {
  const entry = attentionMap?.[session.id];
  if (typeof entry === "string") return entry;
  if (entry && typeof entry.state === "string") return entry.state;
  switch (session.status) {
    case "awaiting_approval":
      return "blocked";
    case "running":
      return "working";
    case "completed":
      return "done";
    default:
      return "idle";
  }
}

function resolveSessionWorkspaceKey(
  session: SidebarSessionInput,
  meta: SidebarThreadMetaInput | undefined,
): string {
  return (meta?.repoRoot || meta?.workspace || session.originWorkspace || session.workspace || "").trim();
}

function isTopLevelUserSession(session: SidebarSessionInput): boolean {
  if (session.parentSessionId) return false;
  if (session.agentRole?.kind === "dispatcher") return false;
  return true;
}

function summarizeCardSessions(
  list: readonly SidebarSessionInput[],
  attentionMap: AttentionMapInput | undefined,
  fallbackUpdatedAt = "",
): {
  readonly threadCount: number;
  readonly attentionCount: number;
  readonly blockedCount: number;
  readonly workingCount: number;
  readonly doneCount: number;
  readonly attention: SidebarAttentionState;
  readonly latestUpdatedAt: string;
} {
  let blockedCount = 0;
  let workingCount = 0;
  let doneCount = 0;
  let bestAttention: SidebarAttentionState = "idle";
  let latestUpdatedAt = fallbackUpdatedAt;

  for (const session of list) {
    const att = resolveAttentionState(session, attentionMap);
    if (ATTENTION_RANK[att] < ATTENTION_RANK[bestAttention]) {
      bestAttention = att;
    }
    if (att === "blocked") blockedCount += 1;
    else if (att === "working") workingCount += 1;
    else if (att === "done") doneCount += 1;
    if (session.updatedAt > latestUpdatedAt) {
      latestUpdatedAt = session.updatedAt;
    }
  }

  return {
    threadCount: list.length,
    attentionCount: blockedCount + workingCount + doneCount,
    blockedCount,
    workingCount,
    doneCount,
    attention: bestAttention,
    latestUpdatedAt,
  };
}

export function formatCardIndex(index: number, total: number): string {
  const safeTotal = Math.max(0, total);
  const safeCurrent = safeTotal === 0 ? 0 : Math.min(safeTotal, Math.max(1, index + 1));
  const width = Math.max(2, String(safeTotal).length);
  return `${String(safeCurrent).padStart(width, "0")}/${String(safeTotal).padStart(width, "0")}`;
}

export function buildWorkspaceCards(input: BuildWorkspaceCardsInput): readonly WorkspaceCard[] {
  const projects = input.projects ?? [];
  const metaMap = input.threadMetaMap ?? {};
  const attentionMap = input.attentionBySessionId;
  const seenSessionIds = new Set<string>();
  const validSessions: SidebarSessionInput[] = [];

  for (const session of input.sessions ?? []) {
    if (!session.id || seenSessionIds.has(session.id)) continue;
    seenSessionIds.add(session.id);
    if (!isTopLevelUserSession(session)) continue;
    validSessions.push(session);
  }

  const knownProjectIds = new Set(projects.map((p) => p.id));
  const projectSessions = new Map<string, SidebarSessionInput[]>();
  for (const project of projects) {
    projectSessions.set(project.id, []);
  }

  const workspaceSessions = new Map<string, SidebarSessionInput[]>();
  const orderedWorkspacePaths: string[] = [];
  const seenWorkspaces = new Set<string>();
  const ensureWorkspace = (rawPath: string | undefined) => {
    const trimmed = rawPath?.trim();
    if (!trimmed || seenWorkspaces.has(trimmed)) return;
    seenWorkspaces.add(trimmed);
    orderedWorkspacePaths.push(trimmed);
    if (!workspaceSessions.has(trimmed)) workspaceSessions.set(trimmed, []);
  };

  if (input.activeWorkspace) ensureWorkspace(input.activeWorkspace);
  for (const ws of input.workspaces ?? []) {
    ensureWorkspace(ws);
  }

  const scratchList: SidebarSessionInput[] = [];
  for (const session of validSessions) {
    const meta = metaMap[session.id];
    if (meta?.isolation === "scratch") {
      scratchList.push(session);
      continue;
    }
    if (session.projectId && knownProjectIds.has(session.projectId)) {
      projectSessions.get(session.projectId)?.push(session);
      continue;
    }
    const wsKey = resolveSessionWorkspaceKey(session, meta);
    if (!wsKey) continue;
    ensureWorkspace(wsKey);
    workspaceSessions.get(wsKey)?.push(session);
  }

  interface DraftCard {
    readonly key: string;
    readonly kind: WorkspaceCardKind;
    readonly title: string;
    readonly workspacePath?: string;
    readonly projectId?: string;
    readonly threadCount: number;
    readonly attentionCount: number;
    readonly blockedCount: number;
    readonly workingCount: number;
    readonly doneCount: number;
    readonly attention: SidebarAttentionState;
    readonly latestUpdatedAt: string;
  }

  const primaryCards: DraftCard[] = [];

  for (const project of projects) {
    const list = projectSessions.get(project.id) ?? [];
    const summary = summarizeCardSessions(list, attentionMap, project.updatedAt ?? "");
    primaryCards.push({
      key: `project:${project.id}`,
      kind: "project",
      title: project.name,
      workspacePath: project.primaryWorkspace,
      projectId: project.id,
      ...summary,
    });
  }

  for (const wsPath of orderedWorkspacePaths) {
    const list = workspaceSessions.get(wsPath) ?? [];
    const summary = summarizeCardSessions(list, attentionMap);
    primaryCards.push({
      key: `workspace:${wsPath}`,
      kind: "workspace",
      title: pathDisplayName(wsPath),
      workspacePath: wsPath,
      ...summary,
    });
  }

  primaryCards.sort((a, b) => {
    const rankDiff = ATTENTION_RANK[a.attention] - ATTENTION_RANK[b.attention];
    if (rankDiff !== 0) return rankDiff;
    if (a.latestUpdatedAt !== b.latestUpdatedAt) {
      return b.latestUpdatedAt.localeCompare(a.latestUpdatedAt);
    }
    if (a.kind !== b.kind) {
      return a.kind === "project" ? -1 : 1;
    }
    return a.title.localeCompare(b.title);
  });

  const effectiveScratchCount = Math.max(scratchList.length, input.scratchCount ?? 0);
  if (effectiveScratchCount > 0) {
    const scratchSummary = summarizeCardSessions(scratchList, attentionMap);
    primaryCards.push({
      key: "scratch",
      kind: "scratch",
      title: "临时目录",
      ...scratchSummary,
      threadCount: effectiveScratchCount,
    });
  }

  const total = primaryCards.length;
  return primaryCards.map((card, index) => ({
    ...card,
    subtitle: `${card.threadCount} 个线程`,
    index,
    total,
    indexLabel: formatCardIndex(index, total),
  }));
}

export type SidebarGroupKey = "active" | "recent" | "older";

export interface SidebarThreadGroup<TSession extends SidebarSessionInput = SidebarSessionInput> {
  readonly key: SidebarGroupKey;
  readonly label: "进行中" | "过去 7 天" | "以往的对话";
  readonly sessions: readonly TSession[];
}

export interface GroupSidebarThreadsOptions {
  readonly filterCardKey?: string | null;
  readonly attentionMap?: AttentionMapInput;
  readonly pinnedIds?: ReadonlySet<string> | readonly string[];
  readonly threadMetaMap?: Readonly<Record<string, SidebarThreadMetaInput>>;
  readonly knownProjectIds?: ReadonlySet<string> | readonly string[];
  readonly includeArchived?: boolean;
  readonly recentWindowMs?: number;
}

export interface GroupSidebarThreadsResult<TSession extends SidebarSessionInput = SidebarSessionInput> {
  readonly active: readonly TSession[];
  readonly recent: readonly TSession[];
  readonly older: readonly TSession[];
  readonly groups: readonly SidebarThreadGroup<TSession>[];
  readonly totalCount: number;
}

function toSet(input: ReadonlySet<string> | readonly string[] | undefined): ReadonlySet<string> {
  if (!input) return new Set();
  if (input instanceof Set) return input;
  return new Set(input);
}

function matchesCardFilter(
  session: SidebarSessionInput,
  filterCardKey: string | null | undefined,
  metaMap: Readonly<Record<string, SidebarThreadMetaInput>>,
  knownProjectIds: ReadonlySet<string>,
): boolean {
  const key = filterCardKey?.trim();
  if (!key || key === "all") return true;

  const meta = metaMap[session.id];
  if (key === "scratch") {
    return meta?.isolation === "scratch";
  }
  if (key.startsWith("project:")) {
    const projectId = key.slice("project:".length);
    return session.projectId === projectId;
  }
  if (key.startsWith("workspace:")) {
    const targetPath = key.slice("workspace:".length);
    if (meta?.isolation === "scratch") return false;
    if (session.projectId && knownProjectIds.has(session.projectId)) return false;
    return resolveSessionWorkspaceKey(session, meta) === targetPath;
  }
  return true;
}

export function groupSidebarThreads<TSession extends SidebarSessionInput>(
  sessions: readonly TSession[],
  nowMs = Date.now(),
  options: GroupSidebarThreadsOptions = {},
): GroupSidebarThreadsResult<TSession> {
  const metaMap = options.threadMetaMap ?? {};
  const pinnedIds = toSet(options.pinnedIds);
  const knownProjectIds = toSet(options.knownProjectIds);
  const includeArchived = options.includeArchived !== false;
  const recentWindowMs = options.recentWindowMs ?? DEFAULT_RECENT_WINDOW_MS;

  const seenIds = new Set<string>();
  const active: TSession[] = [];
  const recent: TSession[] = [];
  const older: TSession[] = [];

  for (const session of sessions) {
    if (!session.id || seenIds.has(session.id)) continue;
    seenIds.add(session.id);

    if (!isTopLevelUserSession(session)) continue;
    if (!includeArchived && session.archived) continue;
    if (!matchesCardFilter(session, options.filterCardKey, metaMap, knownProjectIds)) continue;

    if (session.archived) {
      older.push(session);
      continue;
    }

    const att = resolveAttentionState(session, options.attentionMap);
    const isPinned = pinnedIds.has(session.id) || metaMap[session.id]?.pinned === true;
    if (att === "blocked" || att === "working" || isPinned) {
      active.push(session);
      continue;
    }

    const updatedMs = Date.parse(session.updatedAt);
    if (Number.isFinite(updatedMs) && nowMs - updatedMs <= recentWindowMs) {
      recent.push(session);
    } else {
      older.push(session);
    }
  }

  active.sort((a, b) => {
    const aAtt = resolveAttentionState(a, options.attentionMap);
    const bAtt = resolveAttentionState(b, options.attentionMap);
    const rankDiff = ATTENTION_RANK[aAtt] - ATTENTION_RANK[bAtt];
    if (rankDiff !== 0) return rankDiff;

    return b.updatedAt.localeCompare(a.updatedAt);
  });

  recent.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  older.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  return {
    active,
    recent,
    older,
    groups: [
      { key: "active", label: "进行中", sessions: active },
      { key: "recent", label: "过去 7 天", sessions: recent },
      { key: "older", label: "以往的对话", sessions: older },
    ],
    totalCount: active.length + recent.length + older.length,
  };
}

const WEEKDAY_LABELS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

export function formatSidebarTime(iso: string | undefined, nowMs = Date.now()): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";

  const now = new Date(nowMs);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const dayDiff = Math.round((startOfToday - startOfDate) / (24 * 60 * 60 * 1000));

  if (dayDiff === 0) {
    const hours = String(date.getHours()).padStart(2, "0");
    const minutes = String(date.getMinutes()).padStart(2, "0");
    return `${hours}:${minutes}`;
  }
  if (dayDiff === 1) return "昨天";
  if (dayDiff > 1 && dayDiff < 7) {
    return WEEKDAY_LABELS[date.getDay()] ?? "—";
  }
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${month}-${day}`;
}

export function resolveCarouselMaxDots(
  railWidth: number,
  options?: {
    compact?: boolean;
    horizontalPadding?: number;
    gap?: number;
    maxCap?: number;
  },
): number {
  const compact = options?.compact ?? false;
  const buttonSize = compact ? 36 : 32;
  const gap = options?.gap ?? 2;
  const horizontalPadding = options?.horizontalPadding ?? 24;
  const maxCap = options?.maxCap ?? 9;
  const width = Number.isFinite(railWidth) && railWidth > 0 ? railWidth : (compact ? 300 : 252);
  const availableWidth = Math.max(buttonSize, width - horizontalPadding);
  const count = Math.floor((availableWidth + gap) / (buttonSize + gap));
  return Math.max(1, Math.min(maxCap, count));
}

export function getCarouselDotWindow<T>(
  cards: readonly T[],
  activeIndex: number,
  maxDots = 9,
): readonly T[] {
  if (cards.length <= maxDots || maxDots <= 0) return cards;
  const clampedActive = Math.max(0, Math.min(cards.length - 1, activeIndex));
  const half = Math.floor(maxDots / 2);
  let start = clampedActive - half;
  if (start < 0) start = 0;
  if (start + maxDots > cards.length) start = cards.length - maxDots;
  return cards.slice(start, start + maxDots);
}

export function resolveSessionDefaultWorkspace(
  session: Pick<SidebarSessionInput, "workspace" | "originWorkspace"> | undefined,
  meta: Pick<SidebarThreadMetaInput, "isolation" | "workspace" | "repoRoot"> | undefined,
): string | undefined {
  if (meta?.isolation === "scratch") return undefined;
  const candidate =
    meta?.workspace?.trim() ||
    meta?.repoRoot?.trim() ||
    session?.originWorkspace?.trim() ||
    session?.workspace?.trim();
  return candidate || undefined;
}

export interface SelectionGuardState {
  readonly seq: number;
}

export function createSelectionGuardState(initialSeq = 0): SelectionGuardState {
  return { seq: initialSeq };
}

export function bumpSelectionSeq(state: SelectionGuardState): SelectionGuardState {
  return { seq: state.seq + 1 };
}

export function canApplyAsyncSelection(
  capturedSeq: number,
  currentState: SelectionGuardState,
): boolean {
  return capturedSeq === currentState.seq;
}

export function shouldReselectAfterRefresh(
  capturedSeq: number,
  currentState: SelectionGuardState,
  currentActiveSessionId: string | undefined,
  targetSessionId: string,
): boolean {
  return capturedSeq === currentState.seq && currentActiveSessionId !== targetSessionId;
}

export interface ComposerDraft<TImage = unknown> {
  readonly text: string;
  readonly images: readonly TImage[];
}

export interface SessionDraftStore<TImage = unknown> {
  readonly textBySession: ReadonlyMap<string, string>;
  readonly imagesBySession: ReadonlyMap<string, readonly TImage[]>;
}

export interface WorkbenchDraftSnapshot<TImage = unknown> {
  readonly activeSessionId: string | undefined;
  readonly explicitEmptyWorkbench: boolean;
  readonly stageMode: StageModeKind;
  readonly composer: ComposerDraft<TImage>;
  readonly drafts: SessionDraftStore<TImage>;
}

export function createSessionDraftStore<TImage = unknown>(): SessionDraftStore<TImage> {
  return {
    textBySession: new Map(),
    imagesBySession: new Map(),
  };
}

export function saveSessionDraftToStore<TImage = unknown>(
  store: SessionDraftStore<TImage>,
  sessionId: string | undefined,
  draft: ComposerDraft<TImage>,
): SessionDraftStore<TImage> {
  if (!sessionId) return store;
  const nextText = new Map(store.textBySession);
  const nextImages = new Map(store.imagesBySession);
  if (draft.text.trim().length > 0) nextText.set(sessionId, draft.text);
  else nextText.delete(sessionId);
  if (draft.images.length > 0) nextImages.set(sessionId, draft.images);
  else nextImages.delete(sessionId);
  return {
    textBySession: nextText,
    imagesBySession: nextImages,
  };
}

export function restoreSessionDraftFromStore<TImage = unknown>(
  store: SessionDraftStore<TImage>,
  sessionId: string | undefined,
): ComposerDraft<TImage> {
  if (!sessionId) return { text: "", images: [] };
  return {
    text: store.textBySession.get(sessionId) ?? "",
    images: store.imagesBySession.get(sessionId) ?? [],
  };
}

export function clearSessionDraftInStore<TImage = unknown>(
  store: SessionDraftStore<TImage>,
  sessionId: string | undefined,
): SessionDraftStore<TImage> {
  if (!sessionId) return store;
  if (!store.textBySession.has(sessionId) && !store.imagesBySession.has(sessionId)) {
    return store;
  }
  const nextText = new Map(store.textBySession);
  const nextImages = new Map(store.imagesBySession);
  nextText.delete(sessionId);
  nextImages.delete(sessionId);
  return {
    textBySession: nextText,
    imagesBySession: nextImages,
  };
}

export function transitionToEmptyWorkbench<TImage = unknown>(
  state: WorkbenchDraftSnapshot<TImage>,
): WorkbenchDraftSnapshot<TImage> {
  const nextDrafts = saveSessionDraftToStore(state.drafts, state.activeSessionId, state.composer);
  return {
    activeSessionId: undefined,
    explicitEmptyWorkbench: true,
    stageMode: "chat",
    composer: { text: "", images: [] },
    drafts: nextDrafts,
  };
}

export function transitionSelectSessionWithDraft<TImage = unknown>(
  state: WorkbenchDraftSnapshot<TImage>,
  nextSessionId: string,
  isPtyTarget = false,
): WorkbenchDraftSnapshot<TImage> {
  const sameSession = state.activeSessionId === nextSessionId;
  const nextDrafts = sameSession
    ? state.drafts
    : saveSessionDraftToStore(state.drafts, state.activeSessionId, state.composer);
  const nextComposer = sameSession
    ? state.composer
    : restoreSessionDraftFromStore(nextDrafts, nextSessionId);
  return {
    activeSessionId: nextSessionId,
    explicitEmptyWorkbench: false,
    stageMode: resolveStageModeForSelection(state.stageMode, isPtyTarget),
    composer: nextComposer,
    drafts: nextDrafts,
  };
}

export const MAX_PERSISTED_DRAFTS = 50;
export const MAX_PERSISTED_DRAFT_CHARS = 32 * 1024;
export const MAX_PERSISTED_RECENT_PROMPTS = 12;

export interface PersistedDraftEntry {
  readonly sessionId: string;
  readonly text: string;
}

export interface PersistedComposerPayload {
  readonly version: 1;
  readonly drafts: readonly PersistedDraftEntry[];
  readonly recentPrompts: readonly string[];
}

export interface SerializeDraftStoreOptions {
  readonly maxEntries?: number;
  readonly maxTotalChars?: number;
  readonly activeSessionId?: string;
  readonly activeText?: string;
  readonly recentPrompts?: readonly string[];
}

/**
 * Serializes per-session text drafts with bounded LRU order (most recently touched last)
 * and total character cap so browser Storage stays compact and fast across reloads.
 */
export function serializeDraftStore<TImage = unknown>(
  store: SessionDraftStore<TImage>,
  options: SerializeDraftStoreOptions = {},
): PersistedComposerPayload {
  const maxEntries = Math.max(1, Math.floor(options.maxEntries ?? MAX_PERSISTED_DRAFTS));
  const maxTotalChars = Math.max(256, Math.floor(options.maxTotalChars ?? MAX_PERSISTED_DRAFT_CHARS));

  const ordered = new Map<string, string>();
  for (const [sid, raw] of store.textBySession.entries()) {
    const id = sid.trim();
    if (!id || raw.trim().length === 0) continue;
    ordered.set(id, raw);
  }
  const activeId = options.activeSessionId?.trim();
  if (activeId) {
    ordered.delete(activeId);
    if (options.activeText && options.activeText.trim().length > 0) {
      ordered.set(activeId, options.activeText);
    }
  }

  // Keep most-recent entries up to both maxEntries and maxTotalChars budget.
  const allEntries = Array.from(ordered.entries());
  const selectedRev: PersistedDraftEntry[] = [];
  let totalChars = 0;
  for (let i = allEntries.length - 1; i >= 0 && selectedRev.length < maxEntries; i -= 1) {
    const [sessionId, rawText] = allEntries[i]!;
    const remaining = maxTotalChars - totalChars;
    if (remaining <= 0) break;
    const text = rawText.length > remaining ? rawText.slice(0, remaining) : rawText;
    if (text.trim().length === 0) continue;
    selectedRev.push({ sessionId, text });
    totalChars += text.length;
  }
  selectedRev.reverse();

  const seenPrompts = new Set<string>();
  const recentPrompts: string[] = [];
  for (const item of options.recentPrompts ?? []) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seenPrompts.has(trimmed)) continue;
    seenPrompts.add(trimmed);
    recentPrompts.push(trimmed.slice(0, 2000));
    if (recentPrompts.length >= MAX_PERSISTED_RECENT_PROMPTS) break;
  }

  return {
    version: 1,
    drafts: selectedRev,
    recentPrompts,
  };
}

export interface DeserializeDraftStoreResult<TImage = unknown> {
  readonly drafts: SessionDraftStore<TImage>;
  readonly recentPrompts: readonly string[];
}

export function deserializeDraftStore<TImage = unknown>(
  raw: unknown,
  options?: { readonly maxEntries?: number; readonly maxTotalChars?: number },
): DeserializeDraftStoreResult<TImage> {
  const empty: DeserializeDraftStoreResult<TImage> = {
    drafts: createSessionDraftStore<TImage>(),
    recentPrompts: [],
  };
  if (!raw || typeof raw !== "object") return empty;
  const maxEntries = Math.max(1, Math.floor(options?.maxEntries ?? MAX_PERSISTED_DRAFTS));
  const maxTotalChars = Math.max(256, Math.floor(options?.maxTotalChars ?? MAX_PERSISTED_DRAFT_CHARS));
  const record = raw as {
    drafts?: unknown;
    recentPrompts?: unknown;
  };

  const textBySession = new Map<string, string>();
  const rawEntries: PersistedDraftEntry[] = [];
  if (Array.isArray(record.drafts)) {
    for (const entry of record.drafts) {
      if (!entry || typeof entry !== "object") continue;
      const sid = (entry as { sessionId?: unknown }).sessionId;
      const text = (entry as { text?: unknown }).text;
      if (typeof sid !== "string" || typeof text !== "string") continue;
      const id = sid.trim();
      if (!id || text.trim().length === 0) continue;
      rawEntries.push({ sessionId: id, text });
    }
  } else if (record.drafts && typeof record.drafts === "object") {
    for (const [sid, text] of Object.entries(record.drafts as Record<string, unknown>)) {
      if (typeof text !== "string") continue;
      const id = sid.trim();
      if (!id || text.trim().length === 0) continue;
      rawEntries.push({ sessionId: id, text });
    }
  }

  const keptRev: PersistedDraftEntry[] = [];
  const seenIds = new Set<string>();
  let totalChars = 0;
  for (let i = rawEntries.length - 1; i >= 0 && keptRev.length < maxEntries; i -= 1) {
    const entry = rawEntries[i]!;
    if (seenIds.has(entry.sessionId)) continue;
    const remaining = maxTotalChars - totalChars;
    if (remaining <= 0) break;
    const text = entry.text.length > remaining ? entry.text.slice(0, remaining) : entry.text;
    if (text.trim().length === 0) continue;
    seenIds.add(entry.sessionId);
    keptRev.push({ sessionId: entry.sessionId, text });
    totalChars += text.length;
  }
  keptRev.reverse();
  for (const entry of keptRev) {
    textBySession.set(entry.sessionId, entry.text);
  }

  const seenPrompts = new Set<string>();
  const recentPrompts: string[] = [];
  if (Array.isArray(record.recentPrompts)) {
    for (const item of record.recentPrompts) {
      if (typeof item !== "string") continue;
      const trimmed = item.trim();
      if (!trimmed || seenPrompts.has(trimmed)) continue;
      seenPrompts.add(trimmed);
      recentPrompts.push(trimmed.slice(0, 2000));
      if (recentPrompts.length >= MAX_PERSISTED_RECENT_PROMPTS) break;
    }
  }

  return {
    drafts: {
      textBySession,
      imagesBySession: new Map(),
    },
    recentPrompts,
  };
}

export function getDraftSessionIds<TImage = unknown>(
  store: SessionDraftStore<TImage>,
  activeSessionId?: string,
  activeText?: string,
  activeImageCount = 0,
): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const [sid, text] of store.textBySession.entries()) {
    if (text.trim().length > 0) ids.add(sid);
  }
  for (const [sid, images] of store.imagesBySession.entries()) {
    if (images.length > 0) ids.add(sid);
  }
  if (activeSessionId) {
    if ((activeText && activeText.trim().length > 0) || activeImageCount > 0) {
      ids.add(activeSessionId);
    } else {
      ids.delete(activeSessionId);
    }
  }
  return ids;
}
