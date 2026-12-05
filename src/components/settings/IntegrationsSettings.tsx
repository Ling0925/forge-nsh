import { effect, horizontalSizeClass, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  attachHerdrTerminal,
  checkMcpHealth,
  checkPlugin,
  herdrAvailable,
  herdrMachines,
  herdrTerminals,
  herdrVersion,
  integrationsBusy,
  integrationsError,
  integrationsLoading,
  integrationsNotice,
  mcpHealthMap,
  mcpServers,
  pluginHealthMap,
  plugins,
  refreshIntegrations,
  registerOrchestratorMcp,
  registerStdioMcp,
  removeMcpServer,
  runHerdrTerminal,
  toggleMcpServer,
  togglePlugin,
} from "../../integrations";
import { closeSettings } from "../../store";
import { textClasses } from "../../theme";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";

export function IntegrationsSettings() {
  const addingMcp = signal(false);
  const confirmRemoveMcpId = signal<string | undefined>();
  const mcpId = signal("");
  const mcpLabel = signal("");
  const mcpCommand = signal("");
  const mcpArgs = signal("");

  const herdrCmd = signal("");
  const herdrMachine = signal("local");

  effect(() => {
    void refreshIntegrations();
  });

  const isRegular = () => horizontalSizeClass() === "regular";
  const hasOrchestrator = () => mcpServers().some((s) => s.id === "forge-orchestrator");

  const submitNewMcp = async () => {
    const ok = await registerStdioMcp({
      id: mcpId(),
      label: mcpLabel() || mcpId(),
      command: mcpCommand(),
      argsText: mcpArgs(),
    });
    if (ok) {
      addingMcp.set(false);
      mcpId.set("");
      mcpLabel.set("");
      mcpCommand.set("");
      mcpArgs.set("");
    }
  };

  return (
    <View class="gap-8">
      <If when={integrationsError() !== undefined}>
        <Text class="text-[12px] leading-4 text-danger-foreground" role="alert">
          {integrationsError()}
        </Text>
      </If>
      <If when={integrationsNotice() !== undefined}>
        <Text class="text-[12px] leading-4 text-accent-text">
          {integrationsNotice()}
        </Text>
      </If>

      <View class="gap-3">
        <View class="flex-row flex-wrap items-center justify-between gap-2">
          <Text class={textClasses.heading}>MCP 服务</Text>
          <View class="flex-row flex-wrap items-center gap-1.5">
            <If when={!hasOrchestrator()}>
              <Button
                variant="primary"
                size="xs"
                icon="sparkles"
                label="启用编排 MCP"
                disabled={integrationsBusy()}
                onPress={() => void registerOrchestratorMcp()}
              />
            </If>
            <Button
              variant="secondary"
              size="xs"
              icon="plus"
              label={addingMcp() ? "收起" : "添加服务"}
              onPress={() => addingMcp.update((v) => !v)}
            />
          </View>
        </View>

        <If when={addingMcp()}>
          <View class="gap-2 rounded-(--radius-lg) bg-surface-soft p-3">
            <View class={isRegular() ? "flex-row gap-2" : "flex-col gap-2"}>
              <Input
                value={mcpId()}
                onChange={(e) => mcpId.set(e.value)}
                placeholder="服务 ID（如 my-tools）"
                accessibilityLabel="MCP 服务 ID"
                class="min-w-0 flex-1 rounded-(--radius) border border-input bg-background px-2.5 py-1.5 font-mono text-[12px] leading-4 text-foreground placeholder:text-dim-foreground"
              />
              <Input
                value={mcpLabel()}
                onChange={(e) => mcpLabel.set(e.value)}
                placeholder="显示名称"
                accessibilityLabel="MCP 显示名称"
                class="min-w-0 flex-1 rounded-(--radius) border border-input bg-background px-2.5 py-1.5 text-[12px] leading-4 text-foreground placeholder:text-dim-foreground"
              />
            </View>
            <View class={isRegular() ? "flex-row gap-2" : "flex-col gap-2"}>
              <Input
                value={mcpCommand()}
                onChange={(e) => mcpCommand.set(e.value)}
                placeholder="启动命令（如 npx）"
                accessibilityLabel="MCP 启动命令"
                class="min-w-0 flex-1 rounded-(--radius) border border-input bg-background px-2.5 py-1.5 font-mono text-[12px] leading-4 text-foreground placeholder:text-dim-foreground"
              />
              <Input
                value={mcpArgs()}
                onChange={(e) => mcpArgs.set(e.value)}
                placeholder="命令行参数（空格分隔）"
                accessibilityLabel="MCP 启动参数"
                class="min-w-0 flex-1 rounded-(--radius) border border-input bg-background px-2.5 py-1.5 font-mono text-[12px] leading-4 text-foreground placeholder:text-dim-foreground"
              />
            </View>
            <View class="flex-row justify-end">
              <Button
                variant="primary"
                size="xs"
                label="注册 stdio MCP"
                disabled={!mcpId().trim() || !mcpCommand().trim() || integrationsBusy()}
                onPress={() => void submitNewMcp()}
              />
            </View>
          </View>
        </If>

        <If
          when={mcpServers().length > 0}
          else={<Text class={textClasses.secondary}>{integrationsLoading() ? "加载中…" : "尚未注册 MCP 服务"}</Text>}
        >
          <View class="gap-2">
            <Each of={mcpServers()} key={(s) => s.id}>
              {(server) => {
                const health = () => mcpHealthMap()[server().id];
                return (
                  <View class="flex-row flex-wrap items-center justify-between gap-2.5 rounded-(--radius-lg) bg-surface-soft px-3 py-2.5">
                    <View class="min-w-[180px] flex-1 gap-0.5">
                      <View class="flex-row flex-wrap items-center gap-1.5">
                        <Text class="text-[12.5px] font-semibold leading-4 text-foreground">{server().label}</Text>
                        <Badge tone={server().enabled ? "primary" : "neutral"} label={server().enabled ? "已启用" : "已停用"} />
                        <If when={health() !== undefined}>
                          <Badge label={health()!.status === "ready" ? "就绪" : health()!.status} />
                        </If>
                      </View>
                      <Text class="font-mono text-[11px] leading-4 text-muted-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                        {server().url || `${server().command} ${server().args.join(" ")}`}
                      </Text>
                    </View>
                    <View class="flex-row items-center gap-1.5">
                      <Button
                        variant="ghost"
                        size="xs"
                        label="检测"
                        onPress={() => void checkMcpHealth(server().id)}
                      />
                      <Button
                        variant="secondary"
                        size="xs"
                        label={server().enabled ? "停用" : "启用"}
                        disabled={integrationsBusy()}
                        onPress={() => void toggleMcpServer(server().id, !server().enabled)}
                      />
                      <If
                        when={confirmRemoveMcpId() === server().id}
                        else={(
                          <Button
                            variant="ghost"
                            size="icon"
                            class="size-7 min-h-7"
                            disabled={integrationsBusy()}
                            onPress={() => confirmRemoveMcpId.set(server().id)}
                            accessibilityLabel={`移除 MCP 服务 ${server().label}`}
                          >
                            <Icon name="close" size="xs" tone="danger" />
                          </Button>
                        )}
                      >
                        <Button variant="ghost" size="xs" label="取消" onPress={() => confirmRemoveMcpId.set(undefined)} />
                        <Button
                          variant="danger"
                          size="xs"
                          label="确认移除"
                          disabled={integrationsBusy()}
                          onPress={() => {
                            confirmRemoveMcpId.set(undefined);
                            void removeMcpServer(server().id);
                          }}
                        />
                      </If>
                    </View>
                  </View>
                );
              }}
            </Each>
          </View>
        </If>
      </View>

      <View class="gap-3">
        <Text class={textClasses.heading}>插件扩展</Text>
        <If
          when={plugins().length > 0}
          else={<Text class={textClasses.secondary}>未发现已安装插件</Text>}
        >
          <View class="gap-2">
            <Each of={plugins()} key={(p) => p.manifest.id}>
              {(plugin) => {
                const health = () => pluginHealthMap()[plugin().manifest.id];
                const statusText = () =>
                  plugin().status === "running"
                    ? "运行中"
                    : plugin().status === "configured"
                      ? "已配置"
                      : "已停用";
                return (
                  <View class="flex-row flex-wrap items-center justify-between gap-2.5 rounded-(--radius-lg) bg-surface-soft px-3 py-2.5">
                    <View class="min-w-[180px] flex-1 gap-0.5">
                      <View class="flex-row flex-wrap items-center gap-1.5">
                        <Text class="text-[12.5px] font-semibold leading-4 text-foreground">{plugin().manifest.name}</Text>
                        <Badge tone={plugin().enabled ? "primary" : "neutral"} label={statusText()} />
                        <If when={health() !== undefined}>
                          <Badge
                            tone={health()!.status === "ready" ? "success" : "danger"}
                            label={health()!.status === "ready" ? "就绪" : "不可用"}
                          />
                        </If>
                      </View>
                      <Text class={textClasses.secondary} style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                        {plugin().manifest.id} · v{plugin().manifest.version}
                      </Text>
                    </View>
                    <View class="flex-row items-center gap-1">
                      <Button
                        variant="ghost"
                        size="xs"
                        label="检测"
                        onPress={() => void checkPlugin(plugin().manifest.id)}
                      />
                      <Button
                        variant="secondary"
                        size="xs"
                        label={plugin().enabled ? "停用" : "启用"}
                        disabled={integrationsBusy()}
                        onPress={() => void togglePlugin(plugin().manifest.id, !plugin().enabled)}
                      />
                    </View>
                  </View>
                );
              }}
            </Each>
          </View>
        </If>
      </View>

      <View class="gap-3">
        <View class="flex-row flex-wrap items-center justify-between gap-2">
          <View class="flex-row flex-wrap items-center gap-2">
            <Text class={textClasses.heading}>Herdr 桥接 (hc)</Text>
            <Badge tone={herdrAvailable() ? "primary" : "neutral"} label={herdrAvailable() ? (herdrVersion() || "已检测到") : "未安装"} />
          </View>
          <Button
            variant="ghost"
            size="xs"
            icon="refresh"
            label="刷新"
            onPress={() => void refreshIntegrations()}
          />
        </View>

        <If when={herdrAvailable()}>
          <View class="gap-3">
            <If when={herdrMachines().length > 0}>
              <View class="gap-1.5">
                <Text class="text-[11.5px] font-semibold leading-4 text-muted-foreground">
                  远程主机 ({herdrMachines().length})
                </Text>
                <View class="flex-row flex-wrap gap-1.5">
                  <Button
                    variant={herdrMachine() === "local" ? "secondary" : "ghost"}
                    size="xs"
                    label="本机"
                    onPress={() => herdrMachine.set("local")}
                  />
                  <Each of={herdrMachines()} key={(m) => m.id}>
                    {(m) => (
                      <Button
                        variant={herdrMachine() === m().id ? "secondary" : "ghost"}
                        size="xs"
                        label={m().id}
                        onPress={() => herdrMachine.set(m().id)}
                      />
                    )}
                  </Each>
                </View>
              </View>
            </If>

            <View class="flex-row items-center gap-2">
              <Input
                value={herdrCmd()}
                onChange={(e) => herdrCmd.set(e.value)}
                placeholder={`在 ${herdrMachine() === "local" ? "本机" : herdrMachine()} 运行命令（如 claude 或 npm test）`}
                accessibilityLabel="Herdr 运行命令"
                class="min-w-0 flex-1 rounded-(--radius) border border-input bg-background px-2.5 py-1.5 font-mono text-[12px] leading-4 text-foreground placeholder:text-dim-foreground"
              />
              <Button
                variant="primary"
                size="xs"
                label="通过 hc 启动"
                disabled={!herdrCmd().trim() || integrationsBusy()}
                onPress={() => {
                  const cmd = herdrCmd().trim();
                  if (!cmd) return;
                  herdrCmd.set("");
                  void runHerdrTerminal({ command: cmd, machine: herdrMachine() });
                }}
              />
            </View>

            <If when={herdrTerminals().length > 0}>
              <View class="gap-1.5">
                <Text class="text-[11.5px] font-semibold leading-4 text-muted-foreground">
                  活跃 hc 终端 ({herdrTerminals().length})
                </Text>
                <Each of={herdrTerminals()} key={(t) => t.id}>
                  {(term) => (
                    <View class="flex-row items-center justify-between gap-2 rounded-(--radius-lg) bg-surface-soft px-3 py-2">
                      <View class="min-w-0 flex-1 gap-0.5">
                        <Text class="font-mono text-[12px] font-semibold leading-4 text-foreground">
                          {term().id} · {term().name}
                        </Text>
                        <Text class="font-mono text-[11px] leading-4 text-muted-foreground">
                          {term().machine === "local" ? "本机" : term().machine} · {term().state === "live" ? "在线" : term().state === "exited" ? "已退出" : term().state}
                        </Text>
                      </View>
                      <Button
                        variant="secondary"
                        size="xs"
                        icon="terminal"
                        label="接入"
                        disabled={integrationsBusy()}
                        onPress={() => {
                          closeSettings();
                          void attachHerdrTerminal(term().id);
                        }}
                      />
                    </View>
                  )}
                </Each>
              </View>
            </If>
          </View>
        </If>
      </View>
    </View>
  );
}
