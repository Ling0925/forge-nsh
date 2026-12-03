import type { AttentionState } from "./fleet";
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

async function parseError(response: Response): Promise<string> {
  try {
    const body = await response.json() as { error?: string };
    if (typeof body.error === "string" && body.error) return body.error;
  } catch {
    // Fallback below.
  }
  return `HTTP ${response.status}`;
}

export async function authStatus(): Promise<AuthStatus> {
  const response = await fetch("/api/auth/status", { cache: "no-store" });
  if (!response.ok) throw new Error(await parseError(response));
  return await response.json() as AuthStatus;
}

export async function authPair(input: { code?: string; token?: string; label?: string }): Promise<AuthStatus> {
  const response = await fetch("/api/auth/pair", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!response.ok) throw new Error(await parseError(response));
  const data = await response.json() as { status: AuthStatus };
  return data.status;
}

export async function authLogout(): Promise<void> {
  await fetch("/api/auth/logout", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
}

export async function authRotateCode(): Promise<{ pairingCode: string; pairingToken: string }> {
  const response = await fetch("/api/auth/rotate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  if (!response.ok) throw new Error(await parseError(response));
  return await response.json() as { pairingCode: string; pairingToken: string };
}

export async function authRevokeDevice(id: string): Promise<{ ok: boolean; removed: boolean }> {
  const response = await fetch("/api/auth/devices/revoke", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });
  if (!response.ok) throw new Error(await parseError(response));
  return await response.json() as { ok: boolean; removed: boolean };
}

export async function authRevokeAll(): Promise<{ pairingCode: string }> {
  const response = await fetch("/api/auth/revoke-all", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  if (!response.ok) throw new Error(await parseError(response));
  return await response.json() as { pairingCode: string };
}

export async function ptyListPresets(): Promise<readonly PtyPreset[]> {
  const response = await fetch("/api/pty/presets", { cache: "no-store" });
  if (!response.ok) throw new Error(await parseError(response));
  const data = await response.json() as { presets?: PtyPreset[] };
  return data.presets ?? [];
}

export async function ptyListPanes(): Promise<readonly PtyPaneSummary[]> {
  const response = await fetch("/api/pty/panes", { cache: "no-store" });
  if (!response.ok) throw new Error(await parseError(response));
  const data = await response.json() as { panes?: PtyPaneSummary[] };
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
  const response = await fetch("/api/pty/panes/spawn", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!response.ok) throw new Error(await parseError(response));
  const data = await response.json() as { pane: PtyPaneSummary };
  return data.pane;
}

export async function ptySendInput(paneId: string, data: string): Promise<void> {
  const response = await fetch("/api/pty/panes/input", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ paneId, data }),
  });
  if (!response.ok) throw new Error(await parseError(response));
}

export async function ptySettlePane(paneId: string): Promise<PtyPaneSummary> {
  const response = await fetch("/api/pty/panes/settle", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ paneId }),
  });
  if (!response.ok) throw new Error(await parseError(response));
  const data = await response.json() as { pane: PtyPaneSummary };
  return data.pane;
}

export async function ptyRestartPane(paneId: string): Promise<PtyPaneSummary> {
  const response = await fetch("/api/pty/panes/restart", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ paneId }),
  });
  if (!response.ok) throw new Error(await parseError(response));
  const data = await response.json() as { pane: PtyPaneSummary };
  return data.pane;
}

export async function ptyReadTail(paneId: string, lines = 120): Promise<string> {
  const response = await fetch("/api/pty/panes/read", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ paneId, lines }),
  });
  if (!response.ok) throw new Error(await parseError(response));
  const data = await response.json() as { text?: string };
  return data.text ?? "";
}

export async function ptyKillPane(paneId: string): Promise<void> {
  const response = await fetch("/api/pty/panes/kill", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ paneId }),
  });
  if (!response.ok) throw new Error(await parseError(response));
}

export function wsOrigin(): string {
  return pageOrigin().replace(/^http:/, "ws:").replace(/^https:/, "wss:");
}

export function openPtyWebSocket(paneId: string): WebSocket {
  return new WebSocket(`${wsOrigin()}/api/pty/ws?paneId=${encodeURIComponent(paneId)}`);
}

export function openFleetEventsWebSocket(): WebSocket {
  return new WebSocket(`${wsOrigin()}/api/fleet/events`);
}
