import type { AttentionState } from "./fleet";
import { getJson, postJson } from "./http-client";
import { pageOrigin } from "./protocol";

export interface PairedDevice {
  id: string;
  label: string;
  createdAt: string;
  current: boolean;
}

export interface AuthStatus {
  required: boolean;
  authenticated: boolean;
  deviceCount: number;
  pairingCode?: string;
  pairingToken?: string;
  devices?: readonly PairedDevice[];
}

export interface PtyPreset {
  id: string;
  label: string;
  command: string;
  isAgent: boolean;
  available: boolean;
}

export interface PtyPaneSummary {
  id: string;
  threadId?: string;
  workspace: string;
  cwd: string;
  preset: string;
  title: string;
  command: string;
  cols: number;
  rows: number;
  state: AttentionState;
  reason: string;
  fgComm: string;
  exited: boolean;
  exitCode: number | null;
  createdAt: string;
  updatedAt: string;
}

export async function authStatus(): Promise<AuthStatus> {
  return getJson<AuthStatus>("/api/auth/status");
}

export async function authPair(input: { code?: string; token?: string; label?: string }): Promise<AuthStatus> {
  const data = await postJson<{ status: AuthStatus }>("/api/auth/pair", input as Record<string, unknown>);
  return data.status;
}

export async function authLogout(): Promise<void> {
  await postJson("/api/auth/logout", {});
}

export async function authRotateCode(): Promise<{ pairingCode: string; pairingToken: string }> {
  return postJson<{ pairingCode: string; pairingToken: string }>("/api/auth/rotate", {});
}

export async function authRevokeDevice(id: string): Promise<{ ok: boolean; removed: boolean }> {
  return postJson<{ ok: boolean; removed: boolean }>("/api/auth/devices/revoke", { id });
}

export async function authRevokeAll(): Promise<{ pairingCode: string }> {
  return postJson<{ pairingCode: string }>("/api/auth/revoke-all", {});
}

export async function ptyListPresets(): Promise<readonly PtyPreset[]> {
  const data = await getJson<{ presets?: PtyPreset[] }>("/api/pty/presets");
  return data.presets ?? [];
}

export async function ptyListPanes(): Promise<readonly PtyPaneSummary[]> {
  const data = await getJson<{ panes?: PtyPaneSummary[] }>("/api/pty/panes");
  return data.panes ?? [];
}

export async function ptySpawnPane(input: {
  threadId?: string;
  workspace?: string;
  cwd?: string;
  preset?: string;
  command?: string;
  argv?: readonly string[];
  title?: string;
  cols?: number;
  rows?: number;
}): Promise<PtyPaneSummary> {
  const data = await postJson<{ pane: PtyPaneSummary }>("/api/pty/panes/spawn", input as Record<string, unknown>);
  return data.pane;
}

export async function ptySendInput(paneId: string, data: string): Promise<void> {
  await postJson("/api/pty/panes/input", { paneId, data });
}

export async function ptySettlePane(paneId: string): Promise<PtyPaneSummary> {
  const data = await postJson<{ pane: PtyPaneSummary }>("/api/pty/panes/settle", { paneId });
  return data.pane;
}

export async function ptyRestartPane(paneId: string): Promise<PtyPaneSummary> {
  const data = await postJson<{ pane: PtyPaneSummary }>("/api/pty/panes/restart", { paneId });
  return data.pane;
}

export async function ptyReadTail(paneId: string, lines = 120): Promise<string> {
  const data = await postJson<{ text?: string }>("/api/pty/panes/read", { paneId, lines });
  return data.text ?? "";
}

export async function ptyKillPane(paneId: string): Promise<void> {
  await postJson("/api/pty/panes/kill", { paneId });
}

export function wsOrigin(): string {
  return pageOrigin().replace(/^http:/, "ws:").replace(/^https:/, "wss:");
}

export function ptyWsUrl(paneId: string, offset?: number): string {
  const base = `${wsOrigin()}/api/pty/ws?paneId=${encodeURIComponent(paneId)}`;
  if (typeof offset === "number" && Number.isFinite(offset) && offset >= 0) {
    return `${base}&offset=${encodeURIComponent(String(Math.floor(offset)))}`;
  }
  return base;
}

export function openPtyWebSocket(paneId: string, offset?: number): WebSocket {
  return new WebSocket(ptyWsUrl(paneId, offset));
}

export function openFleetEventsWebSocket(cursor?: number): WebSocket {
  const query = typeof cursor === "number" && cursor > 0 ? `?cursor=${encodeURIComponent(String(cursor))}` : "";
  return new WebSocket(`${wsOrigin()}/api/fleet/events${query}`);
}
