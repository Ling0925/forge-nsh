export type TriageAttentionState = "blocked" | "working" | "done" | "idle";

export interface TriageSessionInput {
  readonly session: {
    readonly id: string;
    readonly title?: string;
    readonly workspace: string;
    readonly originWorkspace?: string;
    readonly projectId?: string;
    readonly updatedAt: string;
    readonly model?: string;
  };
  readonly attention: {
    readonly state: TriageAttentionState;
    readonly reason: string;
    readonly needsInbox?: boolean;
    readonly dismissable?: boolean;
  };
  readonly subtitle?: string;
  readonly blockedPaneId?: string;
}

export interface TriagePaneInput {
  readonly id: string;
  readonly title: string;
  readonly state: TriageAttentionState;
  readonly reason?: string;
  readonly threadId?: string;
  readonly workspace?: string;
  readonly cwd?: string;
  readonly updatedAt: string;
  readonly subtitle?: string;
}

export interface BuildTriageGroupsInput {
  readonly inboxEntries: readonly TriageSessionInput[];
  readonly attentionPanes?: readonly TriagePaneInput[];
  readonly pendingSuggestionCount?: number;
  readonly pendingOutboxCount?: number;
  readonly formatPaneReason?: (reason?: string) => string;
}

export interface TriageItem {
  readonly key: string;
  readonly kind: "session" | "pane";
  readonly state: "blocked" | "working" | "done";
  readonly title: string;
  readonly subtitle: string;
  readonly reason: string;
  readonly updatedAt: string;
  readonly dismissable: boolean;
  readonly sessionId?: string;
  readonly paneId?: string;
}

export interface TriageGroupsResult {
  readonly blocked: readonly TriageItem[];
  readonly done: readonly TriageItem[];
  readonly working: readonly TriageItem[];
  readonly suggestionCount: number;
  readonly outboxCount: number;
  readonly totalCount: number;
  readonly hasDismissableBlocked: boolean;
  readonly isEmpty: boolean;
}

function pathTail(raw: string | undefined): string {
  const trimmed = raw?.trim().replace(/[\\/]+$/, "");
  if (!trimmed) return "";
  const idx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return (idx >= 0 ? trimmed.slice(idx + 1) : trimmed) || trimmed;
}

function compareDescIso(a: string, b: string): number {
  return b.localeCompare(a);
}

/**
 * Groups inbox sessions and attention-worthy PTY panes into the unified triage
 * cockpit buckets (`blocked`, `done`, `working`) without duplicating panes
 * whose parent thread is already represented in `inboxEntries`.
 */
export function buildTriageGroups(input: BuildTriageGroupsInput): TriageGroupsResult {
  const blocked: TriageItem[] = [];
  const done: TriageItem[] = [];
  const working: TriageItem[] = [];
  const representedThreadIds = new Set<string>();
  const seenKeys = new Set<string>();

  for (const entry of input.inboxEntries) {
    const state = entry.attention.state;
    if (state !== "blocked" && state !== "done" && state !== "working") continue;
    const key = `session:${entry.session.id}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    representedThreadIds.add(entry.session.id);

    const item: TriageItem = {
      key,
      kind: "session",
      state,
      title: entry.session.title?.trim() || "未命名线程",
      subtitle: entry.subtitle ?? pathTail(entry.session.originWorkspace || entry.session.workspace),
      reason: entry.attention.reason || (state === "blocked" ? "等待确认" : state === "working" ? "执行中" : "待查看"),
      updatedAt: entry.session.updatedAt,
      dismissable: entry.attention.dismissable === true,
      sessionId: entry.session.id,
      ...(entry.blockedPaneId ? { paneId: entry.blockedPaneId } : {}),
    };

    if (state === "blocked") blocked.push(item);
    else if (state === "done") done.push(item);
    else working.push(item);
  }

  for (const pane of input.attentionPanes ?? []) {
    const state = pane.state;
    if (state !== "blocked" && state !== "done" && state !== "working") continue;
    if (pane.threadId && representedThreadIds.has(pane.threadId)) continue;
    const key = `pane:${pane.id}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    const formattedReason = input.formatPaneReason
      ? input.formatPaneReason(pane.reason)
      : (pane.reason?.trim() || "");
    const fallbackReason = state === "blocked" ? "终端等待确认" : state === "working" ? "终端运行中" : "终端已完成";

    const item: TriageItem = {
      key,
      kind: "pane",
      state,
      title: pane.title?.trim() || "终端",
      subtitle: pane.subtitle ?? pathTail(pane.cwd || pane.workspace),
      reason: formattedReason || fallbackReason,
      updatedAt: pane.updatedAt,
      dismissable: state !== "working",
      ...(pane.threadId ? { sessionId: pane.threadId } : {}),
      paneId: pane.id,
    };

    if (state === "blocked") blocked.push(item);
    else if (state === "done") done.push(item);
    else working.push(item);
  }

  blocked.sort((a, b) => compareDescIso(a.updatedAt, b.updatedAt));
  done.sort((a, b) => compareDescIso(a.updatedAt, b.updatedAt));
  working.sort((a, b) => compareDescIso(a.updatedAt, b.updatedAt));

  const suggestionCount = Math.max(0, input.pendingSuggestionCount ?? 0);
  const outboxCount = Math.max(0, input.pendingOutboxCount ?? 0);
  const totalCount = blocked.length + done.length + working.length + suggestionCount + outboxCount;
  const hasDismissableBlocked = blocked.some((item) => item.dismissable);

  return {
    blocked,
    done,
    working,
    suggestionCount,
    outboxCount,
    totalCount,
    hasDismissableBlocked,
    isEmpty: totalCount === 0,
  };
}

export interface DiffStat {
  readonly added: number;
  readonly removed: number;
}

export interface CompactDiffLabels {
  readonly addedLabel?: string;
  readonly removedLabel?: string;
}

/**
 * Formats `+A` / `-R` diff counters while omitting `+0` / `-0` visual noise.
 */
export function formatCompactDiffStat(stat: DiffStat | undefined): CompactDiffLabels | undefined {
  if (!stat) return undefined;
  const added = Number.isFinite(stat.added) ? Math.max(0, Math.floor(stat.added)) : 0;
  const removed = Number.isFinite(stat.removed) ? Math.max(0, Math.floor(stat.removed)) : 0;
  if (added === 0 && removed === 0) return undefined;
  return {
    ...(added > 0 ? { addedLabel: `+${added}` } : {}),
    ...(removed > 0 ? { removedLabel: `-${removed}` } : {}),
  };
}

function normalizePathKey(raw: string | undefined): string {
  return (raw ?? "").trim().replace(/[\\/]+$/, "");
}

export interface ThreadDiffVisibilityInput {
  readonly isolation?: string;
  readonly worktreePath?: string;
  readonly threadWorkspace?: string;
  readonly cardWorkspacePath?: string;
  readonly worktreeSummary?: DiffStat;
  readonly threadOwnChanges?: DiffStat;
}

/**
 * Only returns per-thread diff stats when the thread owns a distinct worktree
 * checkout or thread-specific file edits — never repeating identical shared
 * workspace diff stats on untouched threads.
 */
export function resolveThreadRowDiffStat(input: ThreadDiffVisibilityInput): DiffStat | undefined {
  if (input.isolation === "scratch") return undefined;

  const worktreeKey = normalizePathKey(input.worktreePath);
  const cardKey = normalizePathKey(input.cardWorkspacePath);
  const hasDistinctWorktree = worktreeKey.length > 0 && worktreeKey !== cardKey;

  if (hasDistinctWorktree && input.worktreeSummary) {
    const added = Math.max(0, input.worktreeSummary.added);
    const removed = Math.max(0, input.worktreeSummary.removed);
    if (added > 0 || removed > 0) {
      return { added, removed };
    }
  }

  if (input.threadOwnChanges) {
    const added = Math.max(0, input.threadOwnChanges.added);
    const removed = Math.max(0, input.threadOwnChanges.removed);
    if (added > 0 || removed > 0) {
      return { added, removed };
    }
  }

  return undefined;
}

export function resolveWorkspaceCardDiffStat(
  cardWorkspacePath: string | undefined,
  summaries: Readonly<Record<string, DiffStat | undefined>>,
): DiffStat | undefined {
  const key = cardWorkspacePath?.trim();
  if (!key) return undefined;
  const direct = summaries[key];
  if (direct && (direct.added > 0 || direct.removed > 0)) {
    return { added: Math.max(0, direct.added), removed: Math.max(0, direct.removed) };
  }
  const normalized = normalizePathKey(key);
  if (normalized && normalized !== key) {
    const alt = summaries[normalized];
    if (alt && (alt.added > 0 || alt.removed > 0)) {
      return { added: Math.max(0, alt.added), removed: Math.max(0, alt.removed) };
    }
  }
  return undefined;
}

export type SidebarQuickFilterMode = "all" | "pending" | "draft";

export interface FilterableSidebarSession {
  readonly id: string;
  readonly title?: string;
  readonly workspace: string;
  readonly originWorkspace?: string;
  readonly model?: string;
}

export interface FilterSidebarThreadGroupsInput<TSession extends FilterableSidebarSession> {
  readonly groups: {
    readonly active: readonly TSession[];
    readonly recent: readonly TSession[];
    readonly older: readonly TSession[];
  };
  readonly query: string;
  readonly filterMode: SidebarQuickFilterMode;
  readonly attentionById: Readonly<Record<string, TriageAttentionState>>;
  readonly draftSessionIds: ReadonlySet<string>;
  readonly getSearchText?: (session: TSession) => string;
}

export interface FilterSidebarThreadGroupsResult<TSession extends FilterableSidebarSession> {
  readonly active: readonly TSession[];
  readonly recent: readonly TSession[];
  readonly older: readonly TSession[];
  readonly totalCount: number;
  readonly pendingCount: number;
  readonly draftCount: number;
  readonly isFiltered: boolean;
}

function isPendingAttention(state: TriageAttentionState | undefined): boolean {
  return state === "blocked" || state === "working" || state === "done";
}

/**
 * Pure-TS sidebar quick filter supporting free-text multi-token search and
 * `all` / `pending` / `draft` filter pills across the 3 sidebar buckets.
 */
export function filterSidebarThreadGroups<TSession extends FilterableSidebarSession>(
  input: FilterSidebarThreadGroupsInput<TSession>,
): FilterSidebarThreadGroupsResult<TSession> {
  const tokens = input.query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const isFiltered = tokens.length > 0 || input.filterMode !== "all";

  const matchesQuery = (session: TSession): boolean => {
    if (tokens.length === 0) return true;
    const haystack = [
      session.title ?? "",
      pathTail(session.originWorkspace || session.workspace),
      session.model ?? "",
      input.getSearchText ? input.getSearchText(session) : "",
    ]
      .join(" ")
      .toLowerCase();
    return tokens.every((tok) => haystack.includes(tok));
  };

  let pendingCount = 0;
  let draftCount = 0;
  const countBucket = (list: readonly TSession[]) => {
    for (const session of list) {
      if (isPendingAttention(input.attentionById[session.id])) pendingCount += 1;
      if (input.draftSessionIds.has(session.id)) draftCount += 1;
    }
  };
  countBucket(input.groups.active);
  countBucket(input.groups.recent);
  countBucket(input.groups.older);

  const keep = (session: TSession): boolean => {
    if (input.filterMode === "pending" && !isPendingAttention(input.attentionById[session.id])) {
      return false;
    }
    if (input.filterMode === "draft" && !input.draftSessionIds.has(session.id)) {
      return false;
    }
    return matchesQuery(session);
  };

  const active = isFiltered ? input.groups.active.filter(keep) : input.groups.active;
  const recent = isFiltered ? input.groups.recent.filter(keep) : input.groups.recent;
  const older = isFiltered ? input.groups.older.filter(keep) : input.groups.older;

  return {
    active,
    recent,
    older,
    totalCount: active.length + recent.length + older.length,
    pendingCount,
    draftCount,
    isFiltered,
  };
}

export const DEFAULT_COMMAND_GROUP_ORDER: readonly string[] = [
  "最近线程",
  "常用操作",
  "当前线程",
  "视图",
  "切换模型",
  "推理深度",
  "偏好设置",
  "项目脚本",
  "终端",
  "活跃终端",
  "项目",
  "设置",
];

/**
 * Aggregates command palette items by `group` so every category header renders
 * strictly once in deterministic order while preserving relative item order
 * within each category and deduplicating duplicate item IDs.
 */
export function groupCommandPaletteItems<T extends { readonly id: string; readonly group?: string | null }>(
  items: readonly T[],
  preferredGroupOrder: readonly string[] = DEFAULT_COMMAND_GROUP_ORDER,
): T[] {
  const buckets = new Map<string, T[]>();
  const seenIds = new Set<string>();
  const dynamicOrder: string[] = [];
  const preferredSet = new Set(preferredGroupOrder);

  for (const item of items) {
    if (!item.id || seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    const groupKey = item.group ?? "";
    let bucket = buckets.get(groupKey);
    if (!bucket) {
      bucket = [];
      buckets.set(groupKey, bucket);
      if (!preferredSet.has(groupKey)) {
        dynamicOrder.push(groupKey);
      }
    }
    bucket.push(item);
  }

  const ordered: T[] = [];
  for (const groupKey of preferredGroupOrder) {
    const bucket = buckets.get(groupKey);
    if (bucket && bucket.length > 0) {
      ordered.push(...bucket);
    }
  }
  for (const groupKey of dynamicOrder) {
    const bucket = buckets.get(groupKey);
    if (bucket && bucket.length > 0) {
      ordered.push(...bucket);
    }
  }
  return ordered;
}

export interface RecentHistoryInput {
  readonly entries: readonly string[];
  readonly index: number;
}

/**
 * Selects up to `limit` distinct recent navigable thread IDs from `navHistory`,
 * ordered most-recent first and excluding the currently active session.
 */
export function selectRecentThreadIds(
  history: RecentHistoryInput,
  activeSessionId: string | undefined,
  validSessionIds: ReadonlySet<string>,
  limit = 5,
): readonly string[] {
  const maxItems = Math.max(0, Math.floor(limit));
  if (maxItems === 0 || history.entries.length === 0) return [];
  const result: string[] = [];
  const seen = new Set<string>();
  if (activeSessionId) seen.add(activeSessionId);

  for (let i = history.entries.length - 1; i >= 0 && result.length < maxItems; i -= 1) {
    const id = history.entries[i];
    if (!id || seen.has(id) || !validSessionIds.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

/**
 * Returns the opposite color scheme for 1-click light/dark theme toggling.
 */
export function resolveThemeToggleTarget(currentScheme: "light" | "dark"): "light" | "dark" {
  return currentScheme === "dark" ? "light" : "dark";
}

export interface CommandPaletteItemLike {
  readonly id: string;
  readonly label: string;
  readonly group?: string | null;
  readonly keywords?: readonly string[];
  readonly shortcut?: string;
  readonly disabled?: boolean;
  readonly checked?: boolean;
}

export interface CommandPaletteSection<T extends CommandPaletteItemLike> {
  readonly group: string;
  readonly items: readonly T[];
}

export interface FilteredCommandPaletteResult<T extends CommandPaletteItemLike> {
  readonly sections: readonly CommandPaletteSection<T>[];
  readonly flatItems: readonly T[];
  readonly enabledIds: readonly string[];
}

/**
 * Filters command palette items by multi-token query (matching label, group, or
 * keywords case-insensitively) and groups the surviving items into strictly
 * unique category sections so headers never scramble or duplicate during search.
 */
export function filterAndGroupCommandPaletteItems<T extends CommandPaletteItemLike>(
  items: readonly T[],
  query: string,
  preferredGroupOrder: readonly string[] = DEFAULT_COMMAND_GROUP_ORDER,
): FilteredCommandPaletteResult<T> {
  const ordered = groupCommandPaletteItems(items, preferredGroupOrder);
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  const matched = tokens.length === 0
    ? ordered
    : ordered.filter((item) => {
        const haystack = [
          item.label,
          item.group ?? "",
          ...(item.keywords ?? []),
        ]
          .join(" ")
          .toLowerCase();
        return tokens.every((tok) => haystack.includes(tok));
      });

  const sections: CommandPaletteSection<T>[] = [];
  const sectionByGroup = new Map<string, T[]>();
  const flatItems: T[] = [];
  const enabledIds: string[] = [];

  for (const item of matched) {
    const groupName = item.group?.trim() || "其他";
    let list = sectionByGroup.get(groupName);
    if (!list) {
      list = [];
      sectionByGroup.set(groupName, list);
      sections.push({ group: groupName, items: list });
    }
    list.push(item);
    flatItems.push(item);
    if (!item.disabled) {
      enabledIds.push(item.id);
    }
  }

  return { sections, flatItems, enabledIds };
}

/**
 * Formats a keymap shortcut spec (e.g. `mod+shift+p`) into a compact badge label.
 */
export function formatCommandShortcut(shortcut: string | undefined): string | undefined {
  if (!shortcut) return undefined;
  const parts = shortcut.split("+").filter(Boolean);
  if (parts.length === 0) return undefined;
  return parts
    .map((part) => {
      const lower = part.toLowerCase();
      if (lower === "mod") return "⌘";
      if (lower === "shift") return "⇧";
      if (lower === "alt" || lower === "option") return "⌥";
      if (lower === "ctrl" || lower === "control") return "⌃";
      if (lower === "enter") return "↵";
      if (lower === "escape") return "Esc";
      return part.length === 1 ? part.toUpperCase() : part;
    })
    .join("");
}
