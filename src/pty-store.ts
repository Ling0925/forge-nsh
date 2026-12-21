import { batch, computed, signal, UrlScheme } from "nsh";
import { ATTENTION_PRIORITY, type AttentionState, rollupAttention } from "./fleet";
import { errorText } from "./format";
import type { ThreadMeta } from "./git-client";
import { resolveAdoptedStageMode } from "./header-model";
import {
  authPair,
  authStatus,
  type AuthStatus,
  openFleetEventsWebSocket,
  ptyKillPane,
  ptyListPanes,
  ptyListPresets,
  type PtyPaneSummary,
  type PtyPreset,
  ptyRestartPane,
  ptySettlePane,
  ptySpawnPane,
} from "./pty-client";
import { showToast } from "./toast";

export type StageMode = "chat" | "split" | "terminal";
export type PaneSplitAxis = "horizontal" | "vertical";

export interface GitPulseEvent {
  readonly tick: number;
  readonly workspace?: string;
  readonly threadId?: string;
}

export type AuthPhase = "checking" | "pairing_required" | "error" | "ready";

export const authState = signal<AuthStatus>({ required: false, authenticated: true, deviceCount: 0 });
export const authPhase = signal<AuthPhase>("checking");
export const authChecked = signal(false);
export const authBusy = signal(false);
export const authError = signal<string | undefined>();
export const holdPairingGate = signal(false);

export const ptyPresets = signal<readonly PtyPreset[]>([]);
export const ptyPanes = signal<readonly PtyPaneSummary[]>([]);
export const busyPaneIds = signal<ReadonlySet<string>>(new Set());
export const spawningPane = signal(false);
export const ptyBusy = computed(() => spawningPane() || busyPaneIds().size > 0);

export function isPaneBusy(paneId: string | undefined): boolean {
  return Boolean(paneId && busyPaneIds().has(paneId));
}

function setPaneBusy(paneId: string, active: boolean): void {
  const current = busyPaneIds();
  if (active === current.has(paneId)) return;
  const next = new Set(current);
  if (active) next.add(paneId);
  else next.delete(paneId);
  busyPaneIds.set(next);
}

export const stageMode = signal<StageMode>("chat");
let stageModeSeq = 0;

export function setStageMode(next: StageMode): void {
  stageModeSeq += 1;
  stageMode.set(next);
}
export const activePaneId = signal<string | undefined>();
export const secondaryPaneId = signal<string | undefined>();
export const paneSplitAxis = signal<PaneSplitAxis>("horizontal");
export const zoomedPaneId = signal<string | undefined>();
export const terminalDockSize = signal(260);
export const terminalFontSize = signal(12);
export const gitPulseTick = signal(0);
export const lastGitPulse = signal<GitPulseEvent>({ tick: 0 });

export function adjustTerminalFontSize(delta: number): void {
  const next = Math.max(10, Math.min(16, terminalFontSize() + delta));
  terminalFontSize.set(next);
}

let fleetSocket: WebSocket | undefined;
let fleetReconnectTimer: number | undefined;

export const panesByThreadMap = computed<ReadonlyMap<string, readonly PtyPaneSummary[]>>(() => {
  const map = new Map<string, PtyPaneSummary[]>();
  for (const pane of ptyPanes()) {
    if (!pane.threadId) continue;
    const list = map.get(pane.threadId);
    if (list) list.push(pane);
    else map.set(pane.threadId, [pane]);
  }
  return map;
});

const standalonePanesComputed = computed<readonly PtyPaneSummary[]>(() =>
  ptyPanes().filter((pane) => !pane.threadId),
);

export function panesForThread(threadId: string | undefined): readonly PtyPaneSummary[] {
  if (!threadId) return [];
  return panesByThreadMap().get(threadId) ?? [];
}

export function standalonePanes(): readonly PtyPaneSummary[] {
  return standalonePanesComputed();
}

export function paneAttentionForThread(threadId: string | undefined): AttentionState {
  const list = panesForThread(threadId);
  if (!list.length) return "idle";
  return rollupAttention(list.map((p) => p.state));
}

export function blockedPaneForThread(threadId: string | undefined): PtyPaneSummary | undefined {
  return panesForThread(threadId).find((p) => p.state === "blocked");
}

export const allAttentionPanes = computed<readonly PtyPaneSummary[]>(() => {
  return [...ptyPanes()]
    .filter((p) => p.state !== "idle")
    .sort((a, b) => {
      const diff = ATTENTION_PRIORITY[a.state] - ATTENTION_PRIORITY[b.state];
      if (diff !== 0) return diff;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
});

export const ptyAttentionCounts = computed(() => {
  let blocked = 0;
  let working = 0;
  let done = 0;
  for (const pane of ptyPanes()) {
    if (pane.state === "blocked") blocked += 1;
    else if (pane.state === "working") working += 1;
    else if (pane.state === "done") done += 1;
  }
  return { blocked, working, done, total: ptyPanes().length };
});

function upsertPane(next: PtyPaneSummary): void {
  const current = ptyPanes();
  const idx = current.findIndex((p) => p.id === next.id);
  if (idx >= 0) {
    const copy = [...current];
    copy[idx] = next;
    ptyPanes.set(copy);
  } else {
    ptyPanes.set([...current, next]);
  }
}

function removePaneLocal(paneId: string): void {
  const remaining = ptyPanes().filter((p) => p.id !== paneId);
  const prevSecondary = secondaryPaneId();
  batch(() => {
    ptyPanes.set(remaining);
    if (zoomedPaneId() === paneId) zoomedPaneId.set(undefined);
    if (prevSecondary === paneId) secondaryPaneId.set(undefined);
    if (activePaneId() === paneId) {
      const fallback = prevSecondary && prevSecondary !== paneId ? prevSecondary : remaining[0]?.id;
      activePaneId.set(fallback);
    }
  });
}

export async function checkAuthAndAutoPair(): Promise<boolean> {
  const prevPhase = authPhase();
  if (prevPhase === "checking" || prevPhase === "error") {
    batch(() => {
      authPhase.set("checking");
      authError.set(undefined);
    });
  }
  try {
    let status = await authStatus();
    let autoPairError: string | undefined;
    if (status.required && !status.authenticated) {
      // Check for one-click ?pair=<token> in page URL.
      let pairToken: string | null = null;
      try {
        const rawUrl = UrlScheme.url();
        if (rawUrl) pairToken = new URL(rawUrl).searchParams.get("pair");
      } catch {
        // Ignore URL parse error.
      }
      if (pairToken) {
        try {
          status = await authPair({ token: pairToken, label: "Web 浏览器" });
        } catch (err) {
          autoPairError = errorText(err);
        }
      }
    }
    const authed = !status.required || status.authenticated;
    batch(() => {
      authState.set(status);
      authChecked.set(true);
      authPhase.set(authed ? "ready" : "pairing_required");
      if (authed) {
        authError.set(undefined);
      } else if (autoPairError !== undefined) {
        authError.set(autoPairError);
      }
    });
    return authed;
  } catch (err) {
    batch(() => {
      authError.set(errorText(err));
      authChecked.set(true);
      if (authPhase() === "checking" || authPhase() === "error") {
        authPhase.set("error");
      }
    });
    return false;
  }
}

export async function submitPairingCode(code: string): Promise<boolean> {
  const cleaned = code.trim();
  if (!cleaned || authBusy()) return false;
  authBusy.set(true);
  authError.set(undefined);
  try {
    const status = await authPair({ code: cleaned, label: "Web 浏览器" });
    const authed = !status.required || status.authenticated;
    batch(() => {
      authState.set(status);
      authChecked.set(true);
      authPhase.set(authed ? "ready" : "pairing_required");
      if (authed) authError.set(undefined);
    });
    return status.authenticated;
  } catch (err) {
    authError.set(errorText(err));
    return false;
  } finally {
    authBusy.set(false);
  }
}

export async function refreshPtyState(): Promise<void> {
  try {
    const [presets, panes] = await Promise.all([ptyListPresets(), ptyListPanes()]);
    batch(() => {
      ptyPresets.set(presets);
      ptyPanes.set(panes);
    });
  } catch {
    // Best-effort refresh.
  }
}

let fleetReconnectAttempt = 0;
let fleetEventCursor = 0;

export type FleetSyncEvent =
  | {
      type: "hello";
      threads?: Record<string, ThreadMeta>;
      settled?: Record<string, string>;
      snoozed?: Record<string, number>;
    }
  | { type: "thread_updated"; thread: ThreadMeta }
  | { type: "thread_deleted"; sessionId: string }
  | {
      type: "fleet_state_updated";
      settled?: Record<string, string>;
      snoozed?: Record<string, number>;
    };

const fleetSyncListeners = new Set<(event: FleetSyncEvent) => void>();

export function onFleetMetaEvent(listener: (event: FleetSyncEvent) => void): () => void {
  fleetSyncListeners.add(listener);
  return () => fleetSyncListeners.delete(listener);
}

function emitFleetSync(event: FleetSyncEvent): void {
  for (const listener of fleetSyncListeners) {
    try {
      listener(event);
    } catch {
      // Keep WS message dispatch resilient.
    }
  }
}

function nextBackoffMs(attempt: number, baseMs = 1200, maxMs = 15000): number {
  const raw = Math.min(maxMs, baseMs * Math.pow(2, Math.min(attempt, 5)));
  const jitter = raw * (0.85 + Math.random() * 0.3);
  return Math.round(jitter);
}

export function connectFleetEvents(): void {
  if (fleetSocket && (fleetSocket.readyState === WebSocket.OPEN || fleetSocket.readyState === WebSocket.CONNECTING)) {
    return;
  }
  if (fleetReconnectTimer !== undefined) {
    clearTimeout(fleetReconnectTimer);
    fleetReconnectTimer = undefined;
  }
  try {
    const socket = openFleetEventsWebSocket(fleetEventCursor > 0 ? fleetEventCursor : undefined);
    fleetSocket = socket;
    socket.onopen = () => {
      if (fleetSocket !== socket) return;
      fleetReconnectAttempt = 0;
    };
    socket.onmessage = (event) => {
      if (fleetSocket !== socket || typeof event.data !== "string") return;
      try {
        const msg = JSON.parse(event.data) as {
          type?: string;
          cursor?: number;
          panes?: PtyPaneSummary[];
          presets?: PtyPreset[];
          pane?: PtyPaneSummary;
          paneId?: string;
          threads?: Record<string, ThreadMeta>;
          thread?: ThreadMeta;
          sessionId?: string;
          settled?: Record<string, string>;
          snoozed?: Record<string, number>;
          workspace?: string;
          threadId?: string;
        };
        if (typeof msg.cursor === "number" && msg.cursor > fleetEventCursor) {
          fleetEventCursor = msg.cursor;
        }
        if (msg.type === "resumed") {
          return;
        }
        if (msg.type === "hello") {
          batch(() => {
            if (Array.isArray(msg.panes)) ptyPanes.set(msg.panes);
            if (Array.isArray(msg.presets)) ptyPresets.set(msg.presets);
          });
          emitFleetSync({
            type: "hello",
            threads: msg.threads,
            settled: msg.settled,
            snoozed: msg.snoozed,
          });
        } else if ((msg.type === "pane_created" || msg.type === "pane_updated") && msg.pane) {
          upsertPane(msg.pane);
        } else if (msg.type === "pane_removed" && msg.paneId) {
          removePaneLocal(msg.paneId);
        } else if (msg.type === "thread_updated" && msg.thread) {
          emitFleetSync({ type: "thread_updated", thread: msg.thread });
        } else if (msg.type === "thread_deleted" && msg.sessionId) {
          emitFleetSync({ type: "thread_deleted", sessionId: msg.sessionId });
        } else if (msg.type === "fleet_state_updated") {
          emitFleetSync({
            type: "fleet_state_updated",
            settled: msg.settled,
            snoozed: msg.snoozed,
          });
        } else if (msg.type === "git_pulse") {
          const nextTick = gitPulseTick() + 1;
          batch(() => {
            gitPulseTick.set(nextTick);
            lastGitPulse.set({
              tick: nextTick,
              ...(typeof msg.workspace === "string" && msg.workspace ? { workspace: msg.workspace } : {}),
              ...(typeof msg.threadId === "string" && msg.threadId ? { threadId: msg.threadId } : {}),
            });
          });
        }
      } catch {
        // Ignore malformed event frames.
      }
    };
    socket.onclose = (event) => {
      if (fleetSocket !== socket) return;
      fleetSocket = undefined;
      if (event.code === 4001) {
        fleetReconnectAttempt = 0;
        void checkAuthAndAutoPair();
        return;
      }
      if (fleetReconnectTimer !== undefined) return;
      const delay = nextBackoffMs(fleetReconnectAttempt, 1200, 15000);
      fleetReconnectAttempt += 1;
      fleetReconnectTimer = setTimeout(() => {
        fleetReconnectTimer = undefined;
        connectFleetEvents();
      }, delay);
    };
  } catch {
    // Reconnect on next boot/manual retry.
  }
}

export function reconnectFleetEventsNow(forceReopen = false): void {
  fleetReconnectAttempt = 0;
  if (fleetReconnectTimer !== undefined) {
    clearTimeout(fleetReconnectTimer);
    fleetReconnectTimer = undefined;
  }
  if (forceReopen && fleetSocket) {
    const prev = fleetSocket;
    fleetSocket = undefined;
    prev.onopen = null;
    prev.onmessage = null;
    prev.onclose = null;
    try {
      if (prev.readyState !== WebSocket.CLOSED) prev.close();
    } catch {
      // Ignore close error on stale socket.
    }
  }
  connectFleetEvents();
}

export async function spawnThreadPane(input: {
  threadId?: string;
  workspace?: string;
  cwd?: string;
  preset?: string;
  command?: string;
  argv?: readonly string[];
  title?: string;
  openMode?: StageMode;
  asSplit?: PaneSplitAxis;
}): Promise<PtyPaneSummary | undefined> {
  if (spawningPane()) return undefined;
  spawningPane.set(true);
  const startStageSeq = stageModeSeq;
  const startStageMode = stageMode();
  try {
    const pane = await ptySpawnPane({
      threadId: input.threadId,
      workspace: input.workspace,
      cwd: input.cwd,
      preset: input.preset ?? "shell",
      command: input.command,
      argv: input.argv,
      title: input.title,
    });
    batch(() => {
      upsertPane(pane);
      if (input.asSplit && activePaneId() && activePaneId() !== pane.id) {
        paneSplitAxis.set(input.asSplit);
        secondaryPaneId.set(pane.id);
        zoomedPaneId.set(undefined);
      } else {
        activePaneId.set(pane.id);
      }
      const adoptedMode = resolveAdoptedStageMode({
        requestedOpenMode: input.openMode,
        currentStageMode: stageMode(),
        startStageMode,
        currentStageSeq: stageModeSeq,
        startStageSeq,
      });
      if (adoptedMode !== undefined && adoptedMode !== stageMode()) {
        setStageMode(adoptedMode);
      }
    });
    return pane;
  } catch (error) {
    showToast(`启动终端失败：${errorText(error)}`, { tone: "danger" });
    return undefined;
  } finally {
    spawningPane.set(false);
  }
}

export async function closePane(paneId: string): Promise<void> {
  if (isPaneBusy(paneId)) return;
  setPaneBusy(paneId, true);
  try {
    await ptyKillPane(paneId);
    removePaneLocal(paneId);
  } catch (error) {
    showToast(`关闭终端失败：${errorText(error)}`, { tone: "danger" });
  } finally {
    setPaneBusy(paneId, false);
  }
}

export async function restartPaneById(paneId: string): Promise<void> {
  if (isPaneBusy(paneId)) return;
  setPaneBusy(paneId, true);
  try {
    const updated = await ptyRestartPane(paneId);
    upsertPane(updated);
  } catch (error) {
    showToast(`重启终端失败：${errorText(error)}`, { tone: "danger" });
  } finally {
    setPaneBusy(paneId, false);
  }
}

export async function settlePaneById(paneId: string): Promise<void> {
  try {
    const updated = await ptySettlePane(paneId);
    upsertPane(updated);
  } catch {
    // Ignore transient settle errors.
  }
}

export function focusPane(paneId: string, preferredMode: StageMode = "split"): void {
  batch(() => {
    activePaneId.set(paneId);
    if (stageMode() === "chat") setStageMode(preferredMode);
  });
}

export function togglePaneZoom(paneId?: string): void {
  const target = paneId ?? activePaneId();
  if (!target) return;
  zoomedPaneId.set(zoomedPaneId() === target ? undefined : target);
}

export function clearSplit(): void {
  batch(() => {
    secondaryPaneId.set(undefined);
    zoomedPaneId.set(undefined);
  });
}
