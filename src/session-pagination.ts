export interface SessionPageInfoLike {
  readonly messageOffset: number;
  readonly eventOffset: number;
  readonly messageEnd: number;
  readonly eventEnd: number;
  readonly totalMessages: number;
  readonly firstTurn: number;
  readonly hasMore: boolean;
  readonly usageBefore?: unknown;
}

export interface SessionPageRequestLike {
  readonly before?: number;
  readonly from?: number;
}

export interface SessionSnapshotLike {
  readonly id: string;
  readonly title: string;
  readonly workspace: string;
  readonly originWorkspace?: string;
  readonly projectId?: string;
  readonly model: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly status: string;
  readonly providerSourceId?: string;
  readonly parentSessionId?: string;
  readonly dispatchedBySessionId?: string;
  readonly agentProfileId?: string;
  readonly agentProfileName?: string;
  readonly agentRole?: unknown;
  readonly archived?: boolean;
  readonly messages: readonly unknown[];
  readonly events: readonly unknown[];
  readonly changes?: readonly unknown[];
  readonly agentWorktree?: unknown;
  readonly transcript?: SessionPageInfoLike;
}

export interface SessionPageLike<T extends SessionSnapshotLike = SessionSnapshotLike> {
  readonly snapshot: T;
  readonly page: SessionPageInfoLike;
}

export type SessionRequestKind = "refresh" | "earlier" | "metadata";

export interface SessionMetadataPatch {
  readonly title?: string;
  readonly archived?: boolean;
  readonly updatedAt?: string;
}

export interface SessionMetadataGuard extends SessionMetadataPatch {
  readonly version: number;
}

export interface SessionPageSyncState {
  readonly versions: ReadonlyMap<string, number>;
  readonly inFlightRefreshVersions?: ReadonlyMap<string, number>;
  readonly tailReconcilePending?: ReadonlySet<string>;
  readonly metadataGuards?: ReadonlyMap<string, SessionMetadataGuard>;
}

export interface BeginSessionRequestResult {
  readonly state: SessionPageSyncState;
  readonly sessionId: string;
  readonly snapshotVersion: number;
}

export interface RecordMetadataMutationResult {
  readonly state: SessionPageSyncState;
  readonly snapshotVersion: number;
  readonly shouldReconcileTail: boolean;
}

export interface TailReconcileResult {
  readonly state: SessionPageSyncState;
  readonly shouldReconcile: boolean;
}

export interface PrependScrollAnchorInput {
  readonly prevOffsetY: number;
  readonly prevContentHeight: number;
  readonly nextContentHeight: number;
  readonly prevAnchorY?: number;
  readonly nextAnchorY?: number;
}

export interface PrependScrollPlanInput extends PrependScrollAnchorInput {
  readonly viewportHeight: number;
  readonly verticalPadding?: number;
}

export interface PrependScrollPlan {
  readonly targetY: number;
  readonly trailingReserve: number;
  readonly maxScrollY: number;
}

export interface PrependRowAnchorCandidate {
  readonly rowId: string;
  readonly prevY: number;
}

export interface PendingPrependAnchor {
  readonly requestId: number;
  readonly sessionId: string;
  readonly prevMessageOffset: number;
  readonly prevOffsetY: number;
  readonly prevContentHeight: number;
  readonly anchorCandidates?: readonly PrependRowAnchorCandidate[];
}

export interface PendingReserveScroll {
  readonly sessionId: string;
  readonly requestId: number;
  readonly targetY: number;
  readonly minReserve: number;
}

export interface TrailingReserveSpec {
  readonly sessionId: string;
  readonly requestId: number;
  readonly height: number;
}

export interface ReserveScrollState {
  pending: PendingReserveScroll | undefined;
  readonly measuredByToken: Map<string, number>;
}

export interface PrependAnchorRegistry {
  readonly nextRequestId: number;
  readonly anchors: ReadonlyMap<string, PendingPrependAnchor>;
}

export function createSessionPageSyncState(): SessionPageSyncState {
  return {
    versions: new Map(),
    inFlightRefreshVersions: new Map(),
    tailReconcilePending: new Set(),
    metadataGuards: new Map(),
  };
}

export function getSessionSnapshotVersion(
  state: SessionPageSyncState,
  sessionId: string,
): number {
  return state.versions.get(sessionId) ?? 0;
}

export function beginSessionRequest(
  state: SessionPageSyncState,
  sessionId: string,
  kind: SessionRequestKind = "refresh",
): BeginSessionRequestResult {
  const nextVersion = getSessionSnapshotVersion(state, sessionId) + 1;
  const nextVersions = new Map(state.versions);
  nextVersions.set(sessionId, nextVersion);
  const nextInFlight = new Map(state.inFlightRefreshVersions);
  const nextReconcile = new Set(state.tailReconcilePending);
  if (kind === "refresh") {
    nextInFlight.set(sessionId, nextVersion);
    nextReconcile.delete(sessionId);
  } else if (nextInFlight.has(sessionId)) {
    nextReconcile.add(sessionId);
    nextInFlight.delete(sessionId);
  }
  return {
    state: {
      versions: nextVersions,
      inFlightRefreshVersions: nextInFlight,
      tailReconcilePending: nextReconcile,
      metadataGuards: state.metadataGuards ?? new Map(),
    },
    sessionId,
    snapshotVersion: nextVersion,
  };
}

export function completeSessionRequest(
  state: SessionPageSyncState,
  sessionId: string,
  snapshotVersion: number,
): SessionPageSyncState {
  if (state.inFlightRefreshVersions?.get(sessionId) !== snapshotVersion) {
    return state;
  }
  const nextInFlight = new Map(state.inFlightRefreshVersions);
  nextInFlight.delete(sessionId);
  return {
    versions: state.versions,
    inFlightRefreshVersions: nextInFlight,
    tailReconcilePending: state.tailReconcilePending ?? new Set(),
    metadataGuards: state.metadataGuards ?? new Map(),
  };
}

export function consumeTailReconcileAfterPrepend(
  state: SessionPageSyncState,
  sessionId: string,
  mergedSnapshot?: Pick<SessionSnapshotLike, "transcript">,
): TailReconcileResult {
  const wasPending = state.tailReconcilePending?.has(sessionId) ?? false;
  const transcript = mergedSnapshot?.transcript;
  const tailBehind = Boolean(
    transcript && transcript.totalMessages > transcript.messageEnd,
  );
  const shouldReconcile = wasPending || tailBehind;
  if (!wasPending) {
    return { state, shouldReconcile };
  }
  const nextReconcile = new Set(state.tailReconcilePending);
  nextReconcile.delete(sessionId);
  return {
    state: {
      versions: state.versions,
      inFlightRefreshVersions: state.inFlightRefreshVersions ?? new Map(),
      tailReconcilePending: nextReconcile,
      metadataGuards: state.metadataGuards ?? new Map(),
    },
    shouldReconcile,
  };
}

export function recordSessionMetadataMutation(
  state: SessionPageSyncState,
  sessionId: string,
  patch: SessionMetadataPatch,
): RecordMetadataMutationResult {
  const req = beginSessionRequest(state, sessionId, "metadata");
  const prevGuard = req.state.metadataGuards?.get(sessionId);
  const nextGuards = new Map(req.state.metadataGuards);
  const nextGuard: SessionMetadataGuard = {
    ...(prevGuard?.title !== undefined ? { title: prevGuard.title } : {}),
    ...(prevGuard?.archived !== undefined ? { archived: prevGuard.archived } : {}),
    ...(prevGuard?.updatedAt !== undefined ? { updatedAt: prevGuard.updatedAt } : {}),
    ...(patch.title !== undefined ? { title: patch.title } : {}),
    ...(patch.archived !== undefined ? { archived: patch.archived } : {}),
    ...(patch.updatedAt !== undefined ? { updatedAt: patch.updatedAt } : {}),
    version: req.snapshotVersion,
  };
  nextGuards.set(sessionId, nextGuard);
  const wasReconcilePending = req.state.tailReconcilePending?.has(sessionId) ?? false;
  const nextReconcile = new Set(req.state.tailReconcilePending);
  nextReconcile.delete(sessionId);
  return {
    state: {
      versions: req.state.versions,
      inFlightRefreshVersions: req.state.inFlightRefreshVersions ?? new Map(),
      tailReconcilePending: nextReconcile,
      metadataGuards: nextGuards,
    },
    snapshotVersion: req.snapshotVersion,
    shouldReconcileTail: wasReconcilePending,
  };
}

export function reconcileCommittedPageMetadata<T extends SessionSnapshotLike>(
  incoming: T,
  state: SessionPageSyncState,
  sessionId: string,
  requestVersion: number,
): T {
  const guard = state.metadataGuards?.get(sessionId);
  if (!guard || requestVersion >= guard.version) {
    return incoming;
  }
  return {
    ...incoming,
    ...(guard.title !== undefined ? { title: guard.title } : {}),
    ...(guard.archived !== undefined ? { archived: guard.archived } : {}),
    ...(guard.updatedAt !== undefined && guard.updatedAt > incoming.updatedAt
      ? { updatedAt: guard.updatedAt }
      : {}),
  };
}

export function shouldCommitSessionResponse(
  state: SessionPageSyncState,
  sessionId: string,
  snapshotVersion: number,
): boolean {
  if (!sessionId || !Number.isFinite(snapshotVersion) || snapshotVersion <= 0) {
    return false;
  }
  return getSessionSnapshotVersion(state, sessionId) === snapshotVersion;
}

export function isInvalidPageCursorError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = "code" in error ? (error as { code?: unknown }).code : undefined;
  const message =
    "message" in error && typeof (error as { message?: unknown }).message === "string"
      ? (error as { message: string }).message
      : "";
  if (code !== undefined && code !== "invalid_input") return false;
  return /session page cursor|execution-turn boundary|session page "(?:from|before)"/i.test(
    message,
  );
}

export async function fetchSessionPageWithPolicy<T extends SessionSnapshotLike>(
  rpc: (page?: SessionPageRequestLike) => Promise<SessionPageLike<T>>,
  page?: SessionPageRequestLike,
  options?: { readonly isAuthError?: (error: unknown) => boolean },
): Promise<SessionPageLike<T>> {
  try {
    return await rpc(page);
  } catch (error) {
    if (options?.isAuthError?.(error)) throw error;
    if (page?.from !== undefined) {
      if (page.from > 0 && isInvalidPageCursorError(error)) {
        return await rpc(undefined);
      }
      if (!isInvalidPageCursorError(error)) {
        return await rpc(page);
      }
    }
    throw error;
  }
}

export function buildRefreshPageRequest(
  existingTranscript: Pick<SessionPageInfoLike, "messageOffset"> | undefined,
): SessionPageRequestLike | undefined {
  const offset = existingTranscript?.messageOffset;
  if (typeof offset !== "number" || !Number.isFinite(offset) || offset < 0) {
    return undefined;
  }
  return { from: Math.floor(offset) };
}

export function mergeSessionMetadata<T extends SessionSnapshotLike>(
  existing: T | undefined,
  updated: T,
): T | undefined {
  if (!existing) return undefined;
  const next: T = {
    ...existing,
    title: updated.title,
    updatedAt: updated.updatedAt,
    status: updated.status,
    archived: updated.archived,
    model: updated.model,
    workspace: updated.workspace,
    ...(updated.originWorkspace !== undefined ? { originWorkspace: updated.originWorkspace } : {}),
    ...(updated.projectId !== undefined ? { projectId: updated.projectId } : {}),
    ...(updated.providerSourceId !== undefined ? { providerSourceId: updated.providerSourceId } : {}),
    ...(updated.agentWorktree !== undefined ? { agentWorktree: updated.agentWorktree } : {}),
    messages: existing.messages,
    events: existing.events,
  };
  const mutable = next as { changes?: readonly unknown[]; transcript?: SessionPageInfoLike };
  if (existing.changes !== undefined) mutable.changes = existing.changes;
  else delete mutable.changes;
  if (existing.transcript !== undefined) mutable.transcript = existing.transcript;
  else delete mutable.transcript;
  return next;
}

export function mergeEarlierSessionPage<T extends SessionSnapshotLike>(
  latest: T,
  earlier: SessionPageLike<T>,
): T {
  const latestPage = latest.transcript;
  const next: T = {
    ...latest,
    messages: [...earlier.snapshot.messages, ...latest.messages],
    events: [...earlier.snapshot.events, ...latest.events],
    changes: [...(earlier.snapshot.changes ?? []), ...(latest.changes ?? [])],
    transcript: {
      messageOffset: earlier.page.messageOffset,
      eventOffset: earlier.page.eventOffset,
      messageEnd: latestPage?.messageEnd ?? earlier.page.messageEnd,
      eventEnd: latestPage?.eventEnd ?? earlier.page.eventEnd,
      totalMessages: Math.max(latestPage?.totalMessages ?? 0, earlier.page.totalMessages),
      firstTurn: earlier.page.firstTurn,
      hasMore: earlier.page.hasMore,
      ...(earlier.page.usageBefore !== undefined ? { usageBefore: earlier.page.usageBefore } : {}),
    },
  };
  return next;
}

export function computePrependScrollTarget(input: PrependScrollAnchorInput): number {
  const prevOffsetY = Number.isFinite(input.prevOffsetY) ? Math.max(0, input.prevOffsetY) : 0;
  if (
    input.prevAnchorY !== undefined &&
    input.nextAnchorY !== undefined &&
    Number.isFinite(input.prevAnchorY) &&
    Number.isFinite(input.nextAnchorY)
  ) {
    const rowDelta = input.nextAnchorY - input.prevAnchorY;
    return Math.max(0, prevOffsetY + rowDelta);
  }
  const prevHeight = Number.isFinite(input.prevContentHeight) ? Math.max(0, input.prevContentHeight) : 0;
  const nextHeight = Number.isFinite(input.nextContentHeight) ? Math.max(0, input.nextContentHeight) : 0;
  const delta = Math.max(0, nextHeight - prevHeight);
  return Math.max(0, prevOffsetY + delta);
}

export function computePrependScrollPlan(input: PrependScrollPlanInput): PrependScrollPlan {
  const prevOffsetY = Number.isFinite(input.prevOffsetY) ? Math.max(0, input.prevOffsetY) : 0;
  const prevHeight = Number.isFinite(input.prevContentHeight) ? Math.max(0, input.prevContentHeight) : 0;
  const nextHeight = Number.isFinite(input.nextContentHeight) ? Math.max(0, input.nextContentHeight) : 0;
  const viewportHeight = Number.isFinite(input.viewportHeight) ? Math.max(0, input.viewportHeight) : 0;
  const verticalPadding =
    input.verticalPadding !== undefined && Number.isFinite(input.verticalPadding)
      ? Math.max(0, input.verticalPadding)
      : 0;

  const desiredTargetY = computePrependScrollTarget({
    prevOffsetY,
    prevContentHeight: prevHeight,
    nextContentHeight: nextHeight,
    prevAnchorY: input.prevAnchorY,
    nextAnchorY: input.nextAnchorY,
  });
  if (viewportHeight <= 0) {
    return {
      targetY: desiredTargetY,
      trailingReserve: 0,
      maxScrollY: desiredTargetY,
    };
  }
  const naturalScrollHeight = nextHeight + verticalPadding;
  const neededScrollHeight = desiredTargetY + viewportHeight;
  const trailingReserve = Math.max(0, neededScrollHeight - naturalScrollHeight);
  const totalScrollHeight = Math.max(viewportHeight, naturalScrollHeight + trailingReserve);
  const maxScrollY = Math.max(0, totalScrollHeight - viewportHeight);
  return {
    targetY: Math.min(desiredTargetY, maxScrollY),
    trailingReserve,
    maxScrollY,
  };
}

export function reserveTokenKey(sessionId: string, requestId: number): string {
  return `${sessionId}:${requestId}`;
}

export function createReserveScrollState(): ReserveScrollState {
  return {
    pending: undefined,
    measuredByToken: new Map(),
  };
}

export function armPendingReserveScroll(
  state: ReserveScrollState,
  pending: PendingReserveScroll,
): void {
  state.pending = pending;
  state.measuredByToken.clear();
}

export function clearPendingReserveScroll(state: ReserveScrollState): void {
  state.pending = undefined;
  state.measuredByToken.clear();
}

export function isPendingReserveOwner(
  pending: PendingReserveScroll | undefined,
  activeSessionId: string | undefined,
  sessionId: string,
  requestId: number,
): boolean {
  return (
    pending !== undefined &&
    activeSessionId === sessionId &&
    pending.sessionId === sessionId &&
    pending.requestId === requestId
  );
}

export function canConsumePendingReserveScroll(
  pending: PendingReserveScroll | undefined,
  check: {
    readonly activeSessionId: string | undefined;
    readonly sessionId: string;
    readonly requestId: number;
    readonly measuredReserveHeight: number;
    readonly reachableMaxScrollY?: number;
  },
): boolean {
  if (!isPendingReserveOwner(pending, check.activeSessionId, check.sessionId, check.requestId)) {
    return false;
  }
  if (!Number.isFinite(check.measuredReserveHeight)) return false;
  if (check.measuredReserveHeight + 1 < pending!.minReserve) return false;
  if (check.reachableMaxScrollY !== undefined) {
    if (!Number.isFinite(check.reachableMaxScrollY) || check.reachableMaxScrollY + 1 < pending!.targetY) {
      return false;
    }
  }
  return true;
}

export function recordMeasuredReserveForToken(
  state: ReserveScrollState,
  observation: {
    readonly activeSessionId: string | undefined;
    readonly sessionId: string;
    readonly requestId: number;
    readonly measuredReserveHeight: number;
  },
): boolean {
  if (
    !isPendingReserveOwner(
      state.pending,
      observation.activeSessionId,
      observation.sessionId,
      observation.requestId,
    )
  ) {
    return false;
  }
  if (!Number.isFinite(observation.measuredReserveHeight)) return false;
  state.measuredByToken.set(
    reserveTokenKey(observation.sessionId, observation.requestId),
    observation.measuredReserveHeight,
  );
  return true;
}

export function applyReserveSpacerLayout(
  state: ReserveScrollState,
  observation: {
    readonly activeSessionId: string | undefined;
    readonly sessionId: string;
    readonly requestId: number;
    readonly measuredReserveHeight: number;
    readonly reachableMaxScrollY?: number;
    readonly onScrollTo: (targetY: number) => void;
  },
): boolean {
  const pending = state.pending;
  if (!pending) return false;
  if (observation.activeSessionId !== pending.sessionId) {
    clearPendingReserveScroll(state);
    return false;
  }
  if (
    !recordMeasuredReserveForToken(state, {
      activeSessionId: observation.activeSessionId,
      sessionId: observation.sessionId,
      requestId: observation.requestId,
      measuredReserveHeight: observation.measuredReserveHeight,
    })
  ) {
    return false;
  }
  if (!canConsumePendingReserveScroll(pending, observation)) {
    return false;
  }
  const target = pending.targetY;
  clearPendingReserveScroll(state);
  observation.onScrollTo(target);
  return true;
}

export function createPrependAnchorRegistry(): PrependAnchorRegistry {
  return { nextRequestId: 0, anchors: new Map() };
}

export function registerPendingPrependAnchor(
  registry: PrependAnchorRegistry,
  input: Omit<PendingPrependAnchor, "requestId">,
): { readonly registry: PrependAnchorRegistry; readonly anchor: PendingPrependAnchor } {
  const requestId = registry.nextRequestId + 1;
  const anchor: PendingPrependAnchor = {
    requestId,
    sessionId: input.sessionId,
    prevMessageOffset: input.prevMessageOffset,
    prevOffsetY: input.prevOffsetY,
    prevContentHeight: input.prevContentHeight,
    ...(input.anchorCandidates?.length ? { anchorCandidates: input.anchorCandidates } : {}),
  };
  const nextAnchors = new Map(registry.anchors);
  nextAnchors.set(input.sessionId, anchor);
  return {
    registry: { nextRequestId: requestId, anchors: nextAnchors },
    anchor,
  };
}

export function getPendingPrependAnchor(
  registry: PrependAnchorRegistry,
  sessionId: string | undefined,
  requestId?: number,
): PendingPrependAnchor | undefined {
  if (!sessionId) return undefined;
  const anchor = registry.anchors.get(sessionId);
  if (!anchor) return undefined;
  if (requestId !== undefined && anchor.requestId !== requestId) return undefined;
  return anchor;
}

export function clearPendingPrependAnchor(
  registry: PrependAnchorRegistry,
  sessionId: string | undefined,
  requestId?: number,
): PrependAnchorRegistry {
  if (!sessionId) return registry;
  const existing = registry.anchors.get(sessionId);
  if (!existing) return registry;
  if (requestId !== undefined && existing.requestId !== requestId) return registry;
  const nextAnchors = new Map(registry.anchors);
  nextAnchors.delete(sessionId);
  return {
    nextRequestId: registry.nextRequestId,
    anchors: nextAnchors,
  };
}

export function shouldClearAnchorAfterLoad(
  registry: PrependAnchorRegistry,
  sessionId: string,
  requestId: number,
  currentMessageOffset: number | undefined,
): PrependAnchorRegistry {
  const anchor = getPendingPrependAnchor(registry, sessionId, requestId);
  if (!anchor) return registry;
  if (currentMessageOffset === undefined || currentMessageOffset >= anchor.prevMessageOffset) {
    return clearPendingPrependAnchor(registry, sessionId, requestId);
  }
  return registry;
}

export interface StaleSessionTracker {
  readonly staleIds: ReadonlySet<string>;
}

export function createStaleSessionTracker(): StaleSessionTracker {
  return { staleIds: new Set() };
}

export function markSessionStale(
  tracker: StaleSessionTracker,
  sessionId: string,
): StaleSessionTracker {
  if (!sessionId || tracker.staleIds.has(sessionId)) return tracker;
  const next = new Set(tracker.staleIds);
  next.add(sessionId);
  return { staleIds: next };
}

export function clearSessionStale(
  tracker: StaleSessionTracker,
  sessionId: string,
): StaleSessionTracker {
  if (!sessionId || !tracker.staleIds.has(sessionId)) return tracker;
  const next = new Set(tracker.staleIds);
  next.delete(sessionId);
  return { staleIds: next };
}

export function isSessionStale(
  tracker: StaleSessionTracker,
  sessionId: string | undefined,
): boolean {
  return Boolean(sessionId && tracker.staleIds.has(sessionId));
}

export interface CacheHitSwitchCheckInput {
  readonly cachedSnapshot: Pick<SessionSnapshotLike, "updatedAt" | "status" | "transcript"> | undefined;
  readonly summary: { readonly updatedAt: string; readonly status?: string } | undefined;
  readonly runStatus?: string;
  readonly isStale?: boolean;
}

function isActiveWorkingSessionStatus(status: string | undefined): boolean {
  return status === "running" || status === "awaiting_approval";
}

/**
 * Returns true when switching to a cached session can complete in 0 RPCs without losing
 * fresh state or clobbering already-expanded transcript pages.
 */
export function shouldSkipSessionRefresh(input: CacheHitSwitchCheckInput): boolean {
  const { cachedSnapshot, summary, runStatus, isStale } = input;
  if (!cachedSnapshot || isStale) return false;
  if (isActiveWorkingSessionStatus(runStatus)) return false;
  if (isActiveWorkingSessionStatus(cachedSnapshot.status)) return false;
  if (isActiveWorkingSessionStatus(summary?.status)) return false;
  if (!summary) return true;
  return cachedSnapshot.updatedAt === summary.updatedAt;
}

/**
 * Attaches an authoritative empty-page descriptor to a newly created session snapshot so
 * createSession does not need a redundant getSessionPage round-trip.
 */
export function createEmptySessionPageInfo(
  messageCount = 0,
  eventCount = 0,
): SessionPageInfoLike {
  const safeMessages = Math.max(0, Math.floor(messageCount));
  const safeEvents = Math.max(0, Math.floor(eventCount));
  return {
    messageOffset: 0,
    eventOffset: 0,
    messageEnd: safeMessages,
    eventEnd: safeEvents,
    totalMessages: safeMessages,
    firstTurn: 1,
    hasMore: false,
  };
}
