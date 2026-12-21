import { batch, signal } from "nsh";
import { errorText } from "./format";
import { parseHttpError } from "./http-client";
import { HttpStatusError } from "./protocol";
import type { PtyPaneSummary } from "./pty-client";
import { focusPane, refreshPtyState } from "./pty-store";
import { activeSessionId, activeSnapshot, activeThreadMeta, client, connectionState, workspace } from "./store";

export interface McpRecordDto {
  id: string;
  label: string;
  command: string;
  args: readonly string[];
  enabled: boolean;
  requestTimeoutMs: number;
  transport?: "stdio" | "http" | "sse";
  url?: string;
}

export interface McpHealthDto {
  serverId: string;
  status: string;
  message?: string;
  toolCount?: number;
}

export interface PluginRecordDto {
  manifest: {
    id: string;
    name: string;
    version: string;
    description: string;
    builtin: boolean;
    capabilities: readonly string[];
  };
  enabled: boolean;
  status: "disabled" | "configured" | "running";
  activeSessions: number;
}

export interface PluginHealthDto {
  pluginId: string;
  status: "ready" | "unavailable";
  message: string;
}

export interface HerdrTerminalDto {
  id: string;
  name: string;
  machine: string;
  state: string;
  command: string;
  cwd?: string;
}

export interface HerdrMachineDto {
  id: string;
  target: string;
  status: string;
}

export interface FleetRuntimeInfo {
  controlSocketPath: string;
  ctlScriptPath: string;
  nodePath: string;
  workspace: string;
  herdrAvailable: boolean;
}

export const mcpServers = signal<readonly McpRecordDto[]>([]);
export const mcpHealthMap = signal<Record<string, McpHealthDto>>({});
export const plugins = signal<readonly PluginRecordDto[]>([]);
export const pluginHealthMap = signal<Record<string, PluginHealthDto>>({});
export const runtimeInfo = signal<FleetRuntimeInfo | undefined>();
export const herdrAvailable = signal(false);
export const herdrVersion = signal<string | undefined>();
export const herdrTerminals = signal<readonly HerdrTerminalDto[]>([]);
export const herdrMachines = signal<readonly HerdrMachineDto[]>([]);
export const integrationsLoading = signal(false);
export const integrationsBusy = signal(false);
export const integrationsError = signal<string | undefined>();
export const integrationsNotice = signal<string | undefined>();

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init });
  if (!response.ok) {
    throw new HttpStatusError(response.status, await parseHttpError(response));
  }
  return await response.json() as T;
}

export async function refreshHerdr(options?: { knownAvailable?: boolean }): Promise<void> {
  const knownAvailable = options?.knownAvailable ?? runtimeInfo()?.herdrAvailable;
  if (knownAvailable === false) {
    batch(() => {
      herdrAvailable.set(false);
      herdrVersion.set(undefined);
      herdrTerminals.set([]);
      herdrMachines.set([]);
    });
    return;
  }
  try {
    const [status, termRes, machRes] = await Promise.all([
      fetchJson<{ available: boolean; version?: string }>("/api/herdr/status"),
      fetchJson<{ terminals?: HerdrTerminalDto[] }>("/api/herdr/list").catch(() => ({ terminals: [] })),
      fetchJson<{ machines?: HerdrMachineDto[] }>("/api/herdr/machines").catch(() => ({ machines: [] })),
    ]);
    batch(() => {
      herdrAvailable.set(status.available);
      herdrVersion.set(status.version);
      if (!status.available) {
        herdrTerminals.set([]);
        herdrMachines.set([]);
      } else {
        herdrTerminals.set(termRes.terminals ?? []);
        herdrMachines.set(machRes.machines ?? []);
      }
    });
  } catch {
    // Optional bridge.
  }
}

export async function refreshIntegrations(): Promise<void> {
  if (connectionState() !== "online") return;
  integrationsLoading.set(true);
  integrationsError.set(undefined);
  try {
    const [mcps, pluginList, runtime] = await Promise.all([
      client.rpc<readonly McpRecordDto[]>("listMcpServers").catch(() => []),
      client.rpc<readonly PluginRecordDto[]>("listPlugins").catch(() => []),
      fetchJson<FleetRuntimeInfo>("/api/fleet/runtime").catch(() => undefined),
    ]);
    batch(() => {
      mcpServers.set(mcps);
      plugins.set(pluginList);
      runtimeInfo.set(runtime);
    });
    await refreshHerdr({ knownAvailable: runtime?.herdrAvailable });
  } catch (error) {
    integrationsError.set(errorText(error));
  } finally {
    integrationsLoading.set(false);
  }
}

export async function registerOrchestratorMcp(): Promise<void> {
  const rt = runtimeInfo();
  if (!rt || integrationsBusy()) return;
  integrationsBusy.set(true);
  integrationsError.set(undefined);
  integrationsNotice.set(undefined);
  try {
    await client.rpc<McpRecordDto>("registerMcpServer", {
      input: {
        id: "forge-orchestrator",
        label: "Forge Orchestrator",
        transport: "stdio",
        command: rt.nodePath,
        args: [rt.ctlScriptPath, "mcp"],
        env: { FORGE_NSH_CONTROL_SOCKET: rt.controlSocketPath },
        enabled: true,
        requestTimeoutMs: 30000,
      },
    });
    integrationsNotice.set("已注册 Forge 编排 MCP 服务");
    await refreshIntegrations();
  } catch (error) {
    integrationsError.set(errorText(error));
  } finally {
    integrationsBusy.set(false);
  }
}

export async function registerStdioMcp(input: {
  id: string;
  label: string;
  command: string;
  argsText: string;
}): Promise<boolean> {
  if (integrationsBusy()) return false;
  integrationsBusy.set(true);
  integrationsError.set(undefined);
  integrationsNotice.set(undefined);
  try {
    const args = input.argsText.trim() ? input.argsText.trim().split(/\s+/) : [];
    await client.rpc<McpRecordDto>("registerMcpServer", {
      input: {
        id: input.id.trim().toLowerCase(),
        label: input.label.trim(),
        transport: "stdio",
        command: input.command.trim(),
        args,
        enabled: true,
      },
    });
    integrationsNotice.set(`已注册 ${input.label.trim()}`);
    await refreshIntegrations();
    return true;
  } catch (error) {
    integrationsError.set(errorText(error));
    return false;
  } finally {
    integrationsBusy.set(false);
  }
}

export async function toggleMcpServer(serverId: string, enabled: boolean): Promise<void> {
  if (integrationsBusy()) return;
  integrationsBusy.set(true);
  integrationsError.set(undefined);
  try {
    await client.rpc<null>("setMcpEnabled", { serverId, enabled });
    await refreshIntegrations();
  } catch (error) {
    integrationsError.set(errorText(error));
  } finally {
    integrationsBusy.set(false);
  }
}

export async function removeMcpServer(serverId: string): Promise<void> {
  if (integrationsBusy()) return;
  integrationsBusy.set(true);
  integrationsError.set(undefined);
  try {
    await client.rpc<null>("removeMcpServer", { serverId });
    await refreshIntegrations();
  } catch (error) {
    integrationsError.set(errorText(error));
  } finally {
    integrationsBusy.set(false);
  }
}

export async function checkMcpHealth(serverId: string): Promise<void> {
  try {
    const health = await client.rpc<McpHealthDto>("getMcpHealth", { serverId });
    mcpHealthMap.set({ ...mcpHealthMap(), [serverId]: health });
  } catch (error) {
    integrationsError.set(errorText(error));
  }
}

export async function togglePlugin(pluginId: string, enabled: boolean): Promise<void> {
  if (integrationsBusy()) return;
  integrationsBusy.set(true);
  integrationsError.set(undefined);
  try {
    await client.rpc<PluginRecordDto>("configurePlugin", { input: { pluginId, enabled } });
    await refreshIntegrations();
  } catch (error) {
    integrationsError.set(errorText(error));
  } finally {
    integrationsBusy.set(false);
  }
}

export async function checkPlugin(pluginId: string): Promise<void> {
  try {
    const health = await client.rpc<PluginHealthDto>("checkPlugin", { pluginId });
    pluginHealthMap.set({ ...pluginHealthMap(), [pluginId]: health });
  } catch (error) {
    integrationsError.set(errorText(error));
  }
}

export async function attachHerdrTerminal(target: string): Promise<void> {
  if (integrationsBusy()) return;
  integrationsBusy.set(true);
  integrationsError.set(undefined);
  try {
    const cwd = activeSnapshot()?.workspace || activeThreadMeta()?.worktreePath || workspace();
    const res = await fetchJson<{ pane: PtyPaneSummary }>("/api/herdr/attach", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        target,
        threadId: activeSessionId(),
        workspace: activeThreadMeta()?.repoRoot || cwd,
        cwd,
      }),
    });
    await refreshPtyState();
    if (res.pane?.id) focusPane(res.pane.id, "split");
  } catch (error) {
    integrationsError.set(errorText(error));
  } finally {
    integrationsBusy.set(false);
  }
}

export async function runHerdrTerminal(input: { command: string; machine?: string }): Promise<void> {
  if (integrationsBusy()) return;
  integrationsBusy.set(true);
  integrationsError.set(undefined);
  integrationsNotice.set(undefined);
  try {
    await fetchJson("/api/herdr/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    integrationsNotice.set(`已在 ${input.machine === "local" || !input.machine ? "本机" : input.machine} 启动「${input.command}」`);
    await refreshHerdr();
  } catch (error) {
    integrationsError.set(errorText(error));
  } finally {
    integrationsBusy.set(false);
  }
}
