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
export const mcpCheckingMap = signal<Record<string, boolean>>({});
export const mcpLoadError = signal<string | undefined>();
export const plugins = signal<readonly PluginRecordDto[]>([]);
export const pluginHealthMap = signal<Record<string, PluginHealthDto>>({});
export const pluginCheckingMap = signal<Record<string, boolean>>({});
export const pluginsLoadError = signal<string | undefined>();
export const runtimeInfo = signal<FleetRuntimeInfo | undefined>();
export const runtimeLoadError = signal<string | undefined>();
export const herdrAvailable = signal(false);
export const herdrVersion = signal<string | undefined>();
export const herdrTerminals = signal<readonly HerdrTerminalDto[]>([]);
export const herdrMachines = signal<readonly HerdrMachineDto[]>([]);
export const herdrLoading = signal(false);
export const herdrLoadError = signal<string | undefined>();
export const integrationsLoading = signal(false);
export const integrationsBusy = signal(false);
export const integrationsError = signal<string | undefined>();
export const integrationsNotice = signal<string | undefined>();

export interface HealthBadgeInfo {
  tone: "success" | "danger" | "warning" | "neutral";
  label: string;
}

export function formatHealthBadge(status: string): HealthBadgeInfo {
  const normalized = status.trim().toLowerCase();
  switch (normalized) {
    case "ready":
    case "ok":
    case "healthy":
      return { tone: "success", label: "就绪" };
    case "disabled":
      return { tone: "neutral", label: "已停用" };
    case "degraded":
    case "timeout":
      return { tone: "warning", label: "异常" };
    case "unavailable":
      return { tone: "danger", label: "不可用" };
    case "error":
    case "unhealthy":
    case "failed":
      return { tone: "danger", label: "异常" };
    default:
      return { tone: "danger", label: "不可用" };
  }
}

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
      herdrLoadError.set(undefined);
    });
    return;
  }
  if (herdrLoading()) return;
  herdrLoading.set(true);
  herdrLoadError.set(undefined);
  try {
    const [statusRes, termRes, machRes] = await Promise.allSettled([
      fetchJson<{ available: boolean; version?: string }>("/api/herdr/status"),
      fetchJson<{ terminals?: HerdrTerminalDto[] }>("/api/herdr/list"),
      fetchJson<{ machines?: HerdrMachineDto[] }>("/api/herdr/machines"),
    ]);
    const errors: string[] = [];
    batch(() => {
      if (statusRes.status === "fulfilled") {
        herdrAvailable.set(statusRes.value.available);
        herdrVersion.set(statusRes.value.version);
        if (!statusRes.value.available) {
          herdrTerminals.set([]);
          herdrMachines.set([]);
        } else {
          if (termRes.status === "fulfilled") {
            herdrTerminals.set(termRes.value.terminals ?? []);
          } else {
            errors.push(`Herdr 终端列表加载失败：${errorText(termRes.reason)}`);
          }
          if (machRes.status === "fulfilled") {
            herdrMachines.set(machRes.value.machines ?? []);
          } else {
            errors.push(`Herdr 主机列表加载失败：${errorText(machRes.reason)}`);
          }
        }
      } else {
        errors.push(`Herdr 状态加载失败：${errorText(statusRes.reason)}`);
        if (termRes.status === "fulfilled") {
          herdrTerminals.set(termRes.value.terminals ?? []);
        }
        if (machRes.status === "fulfilled") {
          herdrMachines.set(machRes.value.machines ?? []);
        }
      }
      const combined = errors.length > 0 ? errors.join("；") : undefined;
      herdrLoadError.set(combined);
      if (combined) {
        integrationsError.set(combined);
      }
    });
  } finally {
    herdrLoading.set(false);
  }
}

export async function refreshIntegrations(): Promise<void> {
  if (connectionState() !== "online") return;
  integrationsLoading.set(true);
  batch(() => {
    integrationsError.set(undefined);
    mcpLoadError.set(undefined);
    pluginsLoadError.set(undefined);
    runtimeLoadError.set(undefined);
    herdrLoadError.set(undefined);
  });
  try {
    const [mcpRes, pluginRes, runtimeRes] = await Promise.allSettled([
      client.rpc<readonly McpRecordDto[]>("listMcpServers"),
      client.rpc<readonly PluginRecordDto[]>("listPlugins"),
      fetchJson<FleetRuntimeInfo>("/api/fleet/runtime"),
    ]);
    const errors: string[] = [];
    batch(() => {
      if (mcpRes.status === "fulfilled") {
        mcpServers.set(mcpRes.value);
        mcpLoadError.set(undefined);
      } else {
        const msg = `MCP 服务列表加载失败：${errorText(mcpRes.reason)}`;
        mcpLoadError.set(msg);
        errors.push(msg);
      }
      if (pluginRes.status === "fulfilled") {
        plugins.set(pluginRes.value);
        pluginsLoadError.set(undefined);
      } else {
        const msg = `插件列表加载失败：${errorText(pluginRes.reason)}`;
        pluginsLoadError.set(msg);
        errors.push(msg);
      }
      if (runtimeRes.status === "fulfilled") {
        runtimeInfo.set(runtimeRes.value);
        runtimeLoadError.set(undefined);
      } else {
        const msg = `运行时信息加载失败：${errorText(runtimeRes.reason)}`;
        runtimeLoadError.set(msg);
        errors.push(msg);
      }
    });
    await refreshHerdr({
      knownAvailable: runtimeRes.status === "fulfilled" ? runtimeRes.value?.herdrAvailable : undefined,
    });
    const herdrErr = herdrLoadError();
    if (herdrErr) {
      errors.push(herdrErr);
    }
    integrationsError.set(errors.length > 0 ? errors.join("；") : undefined);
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
  if (mcpCheckingMap()[serverId]) return;
  mcpCheckingMap.set({ ...mcpCheckingMap(), [serverId]: true });
  integrationsError.set(undefined);
  try {
    const health = await client.rpc<McpHealthDto>("getMcpHealth", { serverId });
    mcpHealthMap.set({ ...mcpHealthMap(), [serverId]: health });
  } catch (error) {
    integrationsError.set(errorText(error));
  } finally {
    const next = { ...mcpCheckingMap() };
    delete next[serverId];
    mcpCheckingMap.set(next);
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
  if (pluginCheckingMap()[pluginId]) return;
  pluginCheckingMap.set({ ...pluginCheckingMap(), [pluginId]: true });
  integrationsError.set(undefined);
  try {
    const health = await client.rpc<PluginHealthDto>("checkPlugin", { pluginId });
    pluginHealthMap.set({ ...pluginHealthMap(), [pluginId]: health });
  } catch (error) {
    integrationsError.set(errorText(error));
  } finally {
    const next = { ...pluginCheckingMap() };
    delete next[pluginId];
    pluginCheckingMap.set(next);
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

export async function runHerdrTerminal(input: { command: string; machine?: string }): Promise<boolean> {
  if (integrationsBusy()) return false;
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
    return true;
  } catch (error) {
    integrationsError.set(errorText(error));
    return false;
  } finally {
    integrationsBusy.set(false);
  }
}
