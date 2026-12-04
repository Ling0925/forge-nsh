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

export interface SessionPageSyncState {
  readonly versions: ReadonlyMap<string, number>;
}

export interface BeginSessionRequestResult {
  readonly state: SessionPageSyncState;
  readonly sessionId: string;
  readonly snapshotVersion: number;
}

export interface PrependScrollAnchorInput {
  readonly prevOffsetY: number;
  readonly prevContentHeight: number;
  readonly nextContentHeight: number;
}

export function createSessionPageSyncState(): SessionPageSyncState {
  return { versions: new Map() };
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
): BeginSessionRequestResult {
  const nextVersion = getSessionSnapshotVersion(state, sessionId) + 1;
  const nextVersions = new Map(state.versions);
  nextVersions.set(sessionId, nextVersion);
  return {
    state: { versions: nextVersions },
    sessionId,
    snapshotVersion: nextVersion,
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
  const prevHeight = Number.isFinite(input.prevContentHeight) ? Math.max(0, input.prevContentHeight) : 0;
  const nextHeight = Number.isFinite(input.nextContentHeight) ? Math.max(0, input.nextContentHeight) : 0;
  const delta = Math.max(0, nextHeight - prevHeight);
  return Math.max(0, prevOffsetY + delta);
}
