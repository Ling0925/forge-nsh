import { basename } from "./format";
import type {
  FileChangeSummary,
  InputQueueSnapshot,
  Project,
  SessionSnapshot,
  SessionStatus,
  SessionSummary,
} from "./protocol";

/**
 * Herdr-inspired 4-state attention model unified across Forge sessions,
 * sub-agents, input queues, and future PTY panes.
 * Priority order: blocked > working > done > idle.
 */
export type AttentionState = "blocked" | "working" | "done" | "idle";

export const ATTENTION_PRIORITY: Record<AttentionState, number> = {
  blocked: 0,
  working: 1,
  done: 2,
  idle: 3,
};

export interface SessionAttentionInput {
  session: SessionSummary;
  runStatus?: SessionStatus;
  hasPendingApproval?: boolean;
  hasError?: boolean;
  snapshot?: SessionSnapshot;
  queue?: InputQueueSnapshot;
  settledAt?: string;
  snoozedUntil?: number;
  now?: number;
}

export interface SessionAttention {
  state: AttentionState;
  reason: string;
  needsInbox: boolean;
  /** True when the attention state can be cleared via Settle/Dismiss (e.g. done or failed, not an active approval prompt). */
  dismissable?: boolean;
}

function hasPendingAdvisor(snapshot: SessionSnapshot | undefined): boolean {
  return Boolean(snapshot?.advisorRequests?.some((req) => req.status === "pending"));
}

function isSnoozed(snoozedUntil: number | undefined, now: number): boolean {
  return snoozedUntil !== undefined && snoozedUntil > now;
}

function isSettled(updatedAt: string, settledAt: string | undefined): boolean {
  if (!settledAt) return false;
  return settledAt >= updatedAt;
}

export function computeSessionAttention(input: SessionAttentionInput): SessionAttention {
  const status = input.runStatus ?? input.session.status;
  const now = input.now ?? Date.now();
  const pendingApproval = input.hasPendingApproval === true || status === "awaiting_approval";
  const pendingAdvisor = hasPendingAdvisor(input.snapshot);
  const queueBlocked = Boolean(
    input.queue?.paused || input.queue?.items.some((item) => item.state === "blocked" || item.state === "uncertain"),
  );

  if (pendingApproval) {
    return { state: "blocked", reason: "Approve", needsInbox: true, dismissable: false };
  }
  if (pendingAdvisor) {
    return { state: "blocked", reason: "Question", needsInbox: true, dismissable: false };
  }
  if (queueBlocked) {
    return { state: "blocked", reason: "Queue paused", needsInbox: true, dismissable: false };
  }
  if (status === "failed" || status === "interrupted" || input.hasError) {
    const settled = isSettled(input.session.updatedAt, input.settledAt);
    if (!settled) {
      return {
        state: "blocked",
        reason: status === "interrupted" ? "Interrupted" : "Failed",
        needsInbox: true,
        dismissable: true,
      };
    }
  }

  if (status === "running") {
    return { state: "working", reason: "Working", needsInbox: !isSnoozed(input.snoozedUntil, now), dismissable: false };
  }

  if (status === "completed") {
    if (!input.session.archived && !isSettled(input.session.updatedAt, input.settledAt)) {
      return {
        state: "done",
        reason: "Ready",
        needsInbox: !isSnoozed(input.snoozedUntil, now),
        dismissable: true,
      };
    }
    return { state: "idle", reason: "Settled", needsInbox: false, dismissable: false };
  }

  if (status === "cancelled") {
    return { state: "idle", reason: "Cancelled", needsInbox: false, dismissable: false };
  }

  return { state: "idle", reason: "Idle", needsInbox: false, dismissable: false };
}

export function rollupAttention(states: readonly AttentionState[]): AttentionState {
  let best: AttentionState = "idle";
  for (const state of states) {
    if (ATTENTION_PRIORITY[state] < ATTENTION_PRIORITY[best]) {
      best = state;
    }
  }
  return best;
}

export function attentionLabel(state: AttentionState): string {
  switch (state) {
    case "blocked": return "Blocked";
    case "working": return "Working";
    case "done": return "Done";
    case "idle": return "Idle";
  }
}

export function attentionDotClass(state: AttentionState): string {
  switch (state) {
    case "blocked": return "bg-warning";
    case "working": return "bg-primary animate-pulse motion-reduce:animate-none";
    case "done": return "bg-foreground";
    case "idle": return "bg-muted-foreground/50";
  }
}

export interface AggregatedFileChange {
  path: string;
  kind: "created" | "modified" | "deleted";
  added: number;
  removed: number;
  patchText: string;
}

export interface SessionDiffAggregate {
  files: readonly AggregatedFileChange[];
  added: number;
  removed: number;
}

export function formatUnifiedPatch(change: FileChangeSummary): string {
  const hunks = change.patch?.hunks;
  if (!hunks?.length) return "";
  const oldPath = change.kind === "created" ? "/dev/null" : `a/${change.path}`;
  const newPath = change.kind === "deleted" ? "/dev/null" : `b/${change.path}`;
  const lines: string[] = [
    `diff --git a/${change.path} b/${change.path}`,
    `--- ${oldPath}`,
    `+++ ${newPath}`,
  ];
  for (const hunk of hunks) {
    lines.push(`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`);
    for (const line of hunk.lines) {
      const prefix = line.op === "insert" ? "+" : line.op === "delete" ? "-" : " ";
      lines.push(prefix + line.text.replace(/\r?\n$/, ""));
    }
  }
  return lines.join("\n");
}

export function aggregateSessionChanges(snapshot: SessionSnapshot | undefined): SessionDiffAggregate {
  if (!snapshot) return { files: [], added: 0, removed: 0 };
  const rawChanges: FileChangeSummary[] = [];
  if (snapshot.changes?.length) {
    rawChanges.push(...snapshot.changes);
  } else {
    for (const event of snapshot.events) {
      if (event.type === "tool_finished" && event.result?.changes?.length) {
        rawChanges.push(...event.result.changes);
      }
    }
  }
  if (!rawChanges.length) return { files: [], added: 0, removed: 0 };

  const byPath = new Map<string, AggregatedFileChange>();
  for (const change of rawChanges) {
    const patchText = formatUnifiedPatch(change);
    const added = change.patch?.added ?? 0;
    const removed = change.patch?.removed ?? 0;
    const prev = byPath.get(change.path);
    byPath.set(change.path, {
      path: change.path,
      kind: change.kind,
      added: (prev?.added ?? 0) + added,
      removed: (prev?.removed ?? 0) + removed,
      patchText: patchText || prev?.patchText || "",
    });
  }

  const files = Array.from(byPath.values());
  let totalAdded = 0;
  let totalRemoved = 0;
  for (const file of files) {
    totalAdded += file.added;
    totalRemoved += file.removed;
  }
  return { files, added: totalAdded, removed: totalRemoved };
}

export function workspaceDisplayName(path: string): string {
  const trimmed = path.trim();
  if (!trimmed) return "Workspace";
  return basename(trimmed) || trimmed;
}

export interface WorkspaceGroup {
  path: string;
  name: string;
  sessions: readonly SessionSummary[];
  attention: AttentionState;
  blockedCount: number;
  workingCount: number;
  doneCount: number;
}

export interface ProjectGroup {
  project: Project;
  sessions: readonly SessionSummary[];
  attention: AttentionState;
  blockedCount: number;
  workingCount: number;
  doneCount: number;
}
