import { effect, horizontalSizeClass, signal, Text, View } from "nsh";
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
import { requestCloseSettings } from "../../settings";
import { resolveHerdrCommandRowLayout } from "../../settings/layout";
import { textClasses } from "../../theme";
import { Badge, Button, FormField, Heading, InlineConfirm, StatusMessage } from "../../ui";
import { SettingsInput } from "./SettingsControls";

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
  const herdrRowLayout = () => resolveHerdrCommandRowLayout(isRegular());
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
      <View>
        <StatusMessage
          politeness="assertive"
          message={integrationsError()}
          textClass="mb-3 text-[12px] leading-4 text-danger-foreground"
        />
        <StatusMessage
          politeness="polite"
          message={integrationsNotice()}
          textClass="mb-3 text-[12px] leading-4 text-accent-text"
        />

        <View class="gap-3">
        <View class="flex-row flex-wrap items-center justify-between gap-2">
          <Heading level={2} variant="subheading">MCP 服务</Heading>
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
          <View class="gap-3 rounded-(--radius-xl) border border-border bg-background p-4">
            <View class={isRegular() ? "flex-row gap-3" : "flex-col gap-3"}>
              <View class="min-w-0 flex-1">
                <FormField label="MCP 服务 ID" required>
                  <SettingsInput
                    required
                    value={mcpId()}
                    onChange={(e) => mcpId.set(e.value)}
                    placeholder="服务 ID（如 my-tools）"
                    accessibilityLabel="MCP 服务 ID"
                    class="font-mono"
                  />
                </FormField>
              </View>
              <View class="min-w-0 flex-1">
                <FormField label="MCP 显示名称">
                  <SettingsInput
                    value={mcpLabel()}
                    onChange={(e) => mcpLabel.set(e.value)}
                    placeholder="显示名称"
                    accessibilityLabel="MCP 显示名称"
                  />
                </FormField>
              </View>
            </View>
            <View class={isRegular() ? "flex-row gap-3" : "flex-col gap-3"}>
              <View class="min-w-0 flex-1">
                <FormField label="MCP 启动命令" required>
                  <SettingsInput
                    required
                    value={mcpCommand()}
                    onChange={(e) => mcpCommand.set(e.value)}
                    placeholder="启动命令（如 npx）"
                    accessibilityLabel="MCP 启动命令"
                    class="font-mono"
                  />
                </FormField>
              </View>
              <View class="min-w-0 flex-1">
                <FormField label="MCP 启动参数">
                  <SettingsInput
                    value={mcpArgs()}
                    onChange={(e) => mcpArgs.set(e.value)}
                    placeholder="命令行参数（空格分隔）"
                    accessibilityLabel="MCP 启动参数"
                    class="font-mono"
                  />
                </FormField>
              </View>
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
          <View>
            <Each of={mcpServers()} key={(s) => s.id}>
              {(server, index) => {
                const health = () => mcpHealthMap()[server().id];
                return (
                  <View class={`flex-row flex-wrap items-center justify-between gap-2.5 px-1 py-3 ${index() > 0 ? "border-t border-border-subtle" : ""}`}>
                    <View class="min-w-[180px] flex-1 gap-0.5">
                      <View class="flex-row flex-wrap items-center gap-1.5">
                        <Text class="text-[13px] font-semibold leading-5 text-foreground">{server().label}</Text>
                        <Badge dot={server().enabled} tone={server().enabled ? "outline" : "neutral"} label={server().enabled ? "已启用" : "已停用"} />
                        <If when={health() !== undefined}>
                          <Badge label={health()!.status === "ready" ? "就绪" : health()!.status} />
                        </If>
                      </View>
                      <Text class="font-mono text-[12px] leading-4 text-muted-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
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
                      <InlineConfirm
                        confirming={confirmRemoveMcpId() === server().id}
                        onConfirmingChange={(next) => confirmRemoveMcpId.set(next ? server().id : undefined)}
                        disabled={integrationsBusy()}
                        triggerVariant="ghost"
                        triggerSize="icon"
                        triggerClass="shrink-0"
                        triggerIcon="close"
                        triggerIconTone="danger"
                        triggerAccessibilityLabel={`移除 MCP 服务 ${server().label}`}
                        confirmLabel="确认移除"
                        actionSize="xs"
                        onConfirm={() => {
                          void removeMcpServer(server().id);
                        }}
                      />
                    </View>
                  </View>
                );
              }}
            </Each>
          </View>
        </If>
        </View>
      </View>

      <View class="gap-3 border-t border-border-subtle pt-6">
        <Heading level={2} variant="subheading">插件扩展</Heading>
        <If
          when={plugins().length > 0}
          else={<Text class={textClasses.secondary}>未发现已安装插件</Text>}
        >
          <View>
            <Each of={plugins()} key={(p) => p.manifest.id}>
              {(plugin, index) => {
                const health = () => pluginHealthMap()[plugin().manifest.id];
                const statusText = () =>
                  plugin().status === "running"
                    ? "运行中"
                    : plugin().status === "configured"
                      ? "已配置"
                      : "已停用";
                return (
                  <View class={`flex-row flex-wrap items-center justify-between gap-2.5 px-1 py-3 ${index() > 0 ? "border-t border-border-subtle" : ""}`}>
                    <View class="min-w-[180px] flex-1 gap-0.5">
                      <View class="flex-row flex-wrap items-center gap-1.5">
                        <Text class="text-[13px] font-semibold leading-5 text-foreground">{plugin().manifest.name}</Text>
                        <Badge dot={plugin().enabled} tone={plugin().enabled ? "outline" : "neutral"} label={statusText()} />
                        <If when={health() !== undefined}>
                          <Badge
                            tone={health()!.status === "ready" ? "success" : "danger"}
                            label={health()!.status === "ready" ? "就绪" : "不可用"}
                          />
                        </If>
                      </View>
                      <Text class={`${textClasses.secondary} tabular-nums`} style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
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

      <View class="gap-3 border-t border-border-subtle pt-6">
        <View class="flex-row flex-wrap items-center justify-between gap-2">
          <View class="flex-row flex-wrap items-center gap-2">
            <Heading level={2} variant="subheading">Herdr 桥接 (hc)</Heading>
            <Badge dot={herdrAvailable()} tone={herdrAvailable() ? "outline" : "neutral"} label={herdrAvailable() ? (herdrVersion() || "已检测到") : "未安装"} />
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
                <Text class="text-[12px] font-semibold leading-4 text-muted-foreground tabular-nums">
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

            <FormField label="Herdr 运行命令">
              <View class={herdrRowLayout().rowClass}>
                <SettingsInput
                  value={herdrCmd()}
                  onChange={(e) => herdrCmd.set(e.value)}
                  placeholder={`在 ${herdrMachine() === "local" ? "本机" : herdrMachine()} 运行命令（如 claude 或 npm test）`}
                  accessibilityLabel="Herdr 运行命令"
                  class={herdrRowLayout().inputClass}
                />
                <Button
                  variant="primary"
                  size="xs"
                  label="通过 hc 启动"
                  class={herdrRowLayout().buttonClass}
                  disabled={!herdrCmd().trim() || integrationsBusy()}
                  onPress={() => {
                    const cmd = herdrCmd().trim();
                    if (!cmd) return;
                    herdrCmd.set("");
                    void runHerdrTerminal({ command: cmd, machine: herdrMachine() });
                  }}
                />
              </View>
            </FormField>

            <If when={herdrTerminals().length > 0}>
              <View class="gap-1.5">
                <Text class="text-[12px] font-semibold leading-4 text-muted-foreground tabular-nums">
                  活跃 hc 终端 ({herdrTerminals().length})
                </Text>
                <View>
                  <Each of={herdrTerminals()} key={(t) => t.id}>
                    {(term, index) => (
                      <View class={`flex-row items-center justify-between gap-2 px-1 py-2.5 ${index() > 0 ? "border-t border-border-subtle" : ""}`}>
                        <View class="min-w-0 flex-1 gap-0.5">
                          <Text class="font-mono text-[13px] font-semibold leading-5 text-foreground tabular-nums">
                            {term().id} · {term().name}
                          </Text>
                          <Text class="font-mono text-[12px] leading-4 text-muted-foreground">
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
                            void (async () => {
                              if (!(await requestCloseSettings())) return;
                              await attachHerdrTerminal(term().id);
                            })();
                          }}
                        />
                      </View>
                    )}
                  </Each>
                </View>
              </View>
            </If>
          </View>
        </If>
      </View>
    </View>
  );
}
