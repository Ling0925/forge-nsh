import { effect, horizontalSizeClass, signal, Text, View } from "nsh";
import { Toggle, ToggleGroup } from "nsh/base";
import {
  attachHerdrTerminal,
  checkMcpHealth,
  checkPlugin,
  formatHealthBadge,
  herdrAvailable,
  herdrLoadError,
  herdrLoading,
  herdrMachines,
  herdrTerminals,
  herdrVersion,
  integrationsBusy,
  integrationsError,
  integrationsLoading,
  integrationsNotice,
  mcpCheckingMap,
  mcpHealthMap,
  mcpLoadError,
  mcpServers,
  pluginCheckingMap,
  pluginHealthMap,
  plugins,
  pluginsLoadError,
  refreshHerdr,
  refreshIntegrations,
  registerOrchestratorMcp,
  registerStdioMcp,
  removeMcpServer,
  runHerdrTerminal,
  runtimeInfo,
  runtimeLoadError,
  toggleMcpServer,
  togglePlugin,
} from "../../integrations";
import { requestCloseSettings } from "../../settings";
import { resolveHerdrCommandRowLayout } from "../../settings/layout";
import { focusRingClass, motionClasses, textClasses } from "../../theme";
import { Badge, Button, FormField, Heading, InlineConfirm, StatusMessage } from "../../ui";
import { SettingsGroup, SettingsInput } from "./SettingsControls";

export function IntegrationsSettings() {
  const addingMcp = signal(false);
  const confirmRemoveMcpId = signal<string | undefined>();
  const registeringOrchestrator = signal(false);
  const submittingMcp = signal(false);
  const launchingHerdr = signal(false);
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
  const orchestratorReady = () => Boolean(runtimeInfo()?.nodePath && runtimeInfo()?.ctlScriptPath);
  const herdrBusy = () => herdrLoading() || integrationsLoading();

  const handleRegisterOrchestrator = async () => {
    if (!orchestratorReady() || integrationsBusy() || registeringOrchestrator()) return;
    registeringOrchestrator.set(true);
    try {
      await registerOrchestratorMcp();
    } finally {
      registeringOrchestrator.set(false);
    }
  };

  const submitNewMcp = async () => {
    if (submittingMcp()) return;
    submittingMcp.set(true);
    try {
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
    } finally {
      submittingMcp.set(false);
    }
  };

  const submitHerdrCommand = async () => {
    const cmd = herdrCmd().trim();
    if (!cmd || integrationsBusy() || launchingHerdr()) return;
    launchingHerdr.set(true);
    try {
      const ok = await runHerdrTerminal({ command: cmd, machine: herdrMachine() });
      if (ok) {
        herdrCmd.set("");
      }
    } finally {
      launchingHerdr.set(false);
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

        <SettingsGroup
          title="MCP 服务"
          actions={(
            <View class="flex-row flex-wrap items-center gap-1.5">
              <If when={!hasOrchestrator()}>
                <Button
                  variant="primary"
                  size="xs"
                  icon="sparkles"
                  label={registeringOrchestrator() ? "启用中…" : "启用编排 MCP"}
                  disabled={!orchestratorReady() || integrationsBusy() || registeringOrchestrator()}
                  onPress={() => void handleRegisterOrchestrator()}
                />
              </If>
              <Button
                variant="secondary"
                size="xs"
                icon="plus"
                expanded={addingMcp()}
                label={addingMcp() ? "收起" : "添加服务"}
                onPress={() => addingMcp.update((v) => !v)}
              />
            </View>
          )}
        >
          <If when={!hasOrchestrator() && !orchestratorReady()}>
            <Text class={textClasses.secondary}>
              {integrationsLoading()
                ? "正在获取运行时路径，稍后可启用编排 MCP"
                : runtimeLoadError()
                  ? `暂不可启用编排 MCP：${runtimeLoadError()}`
                  : "未获取到运行时路径，暂不可启用编排 MCP"}
            </Text>
          </If>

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
                  label={submittingMcp() ? "注册中…" : "注册 stdio MCP"}
                  disabled={!mcpId().trim() || !mcpCommand().trim() || integrationsBusy() || submittingMcp()}
                  onPress={() => void submitNewMcp()}
                />
              </View>
            </View>
          </If>

          <StatusMessage
            politeness="assertive"
            when={mcpLoadError() !== undefined}
            class={mcpLoadError() !== undefined ? undefined : "sr-only"}
          >
            <View class="flex-row flex-wrap items-center justify-between gap-2">
              <Text class="min-w-0 flex-1 text-[12px] leading-4 text-danger-foreground">{mcpLoadError()!}</Text>
              <Button
                variant="outline"
                size="xs"
                icon="refresh"
                label={integrationsLoading() ? "重试中…" : "重试"}
                disabled={integrationsLoading()}
                onPress={() => void refreshIntegrations()}
              />
            </View>
          </StatusMessage>

          <If
            when={mcpServers().length > 0}
            else={(
              <If when={mcpLoadError() === undefined}>
                <Text class={textClasses.secondary}>{integrationsLoading() ? "加载中…" : "尚未注册 MCP 服务"}</Text>
              </If>
            )}
          >
            <View>
              <Each of={mcpServers()} key={(s) => s.id}>
                {(server, index) => {
                  const health = () => mcpHealthMap()[server().id];
                  const checking = () => Boolean(mcpCheckingMap()[server().id]);
                  const badge = () => (health() ? formatHealthBadge(health()!.status) : undefined);
                  const diagnostic = () => health()?.message?.trim();
                  return (
                    <View class={`flex-row flex-wrap items-center justify-between gap-2.5 px-1 py-3 ${index() > 0 ? "border-t border-border-subtle" : ""}`}>
                      <View class="min-w-[180px] flex-1 gap-0.5">
                        <View class="flex-row flex-wrap items-center gap-1.5">
                          <Text class="text-[13px] font-semibold leading-5 text-foreground">{server().label}</Text>
                          <Badge dot={server().enabled} tone={server().enabled ? "outline" : "neutral"} label={server().enabled ? "已启用" : "已停用"} />
                          <If when={badge() !== undefined}>
                            <Badge tone={badge()!.tone} label={badge()!.label} />
                          </If>
                        </View>
                        <Text class="font-mono text-[12px] leading-4 text-muted-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                          {server().url || `${server().command} ${server().args.join(" ")}`}
                        </Text>
                        <If when={Boolean(diagnostic())}>
                          <Text class={badge()?.tone === "danger" ? "text-[12px] leading-4 text-danger-foreground" : textClasses.secondary}>
                            {diagnostic()!}
                          </Text>
                        </If>
                      </View>
                      <View class="flex-row items-center gap-1.5">
                        <Button
                          variant="ghost"
                          size="xs"
                          label={checking() ? "检测中…" : "检测"}
                          disabled={checking()}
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
        </SettingsGroup>
      </View>

      <View class="border-t border-border-subtle pt-6">
        <SettingsGroup title="插件扩展">
          <StatusMessage
            politeness="assertive"
            when={pluginsLoadError() !== undefined}
            class={pluginsLoadError() !== undefined ? undefined : "sr-only"}
          >
            <View class="flex-row flex-wrap items-center justify-between gap-2">
              <Text class="min-w-0 flex-1 text-[12px] leading-4 text-danger-foreground">{pluginsLoadError()!}</Text>
              <Button
                variant="outline"
                size="xs"
                icon="refresh"
                label={integrationsLoading() ? "重试中…" : "重试"}
                disabled={integrationsLoading()}
                onPress={() => void refreshIntegrations()}
              />
            </View>
          </StatusMessage>

          <If
            when={plugins().length > 0}
            else={(
              <If when={pluginsLoadError() === undefined}>
                <Text class={textClasses.secondary}>{integrationsLoading() ? "加载中…" : "未发现已安装插件"}</Text>
              </If>
            )}
          >
            <View>
              <Each of={plugins()} key={(p) => p.manifest.id}>
                {(plugin, index) => {
                  const health = () => pluginHealthMap()[plugin().manifest.id];
                  const checking = () => Boolean(pluginCheckingMap()[plugin().manifest.id]);
                  const badge = () => (health() ? formatHealthBadge(health()!.status) : undefined);
                  const diagnostic = () => health()?.message?.trim();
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
                          <If when={badge() !== undefined}>
                            <Badge tone={badge()!.tone} label={badge()!.label} />
                          </If>
                        </View>
                        <Text class={`${textClasses.secondary} tabular-nums`} style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                          {plugin().manifest.id} · v{plugin().manifest.version}
                        </Text>
                        <If when={Boolean(diagnostic())}>
                          <Text class={badge()?.tone === "danger" ? "text-[12px] leading-4 text-danger-foreground" : textClasses.secondary}>
                            {diagnostic()!}
                          </Text>
                        </If>
                      </View>
                      <View class="flex-row items-center gap-1">
                        <Button
                          variant="ghost"
                          size="xs"
                          label={checking() ? "检测中…" : "检测"}
                          disabled={checking()}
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
        </SettingsGroup>
      </View>

      <View class="border-t border-border-subtle pt-6">
        <SettingsGroup
          title="Herdr 桥接 (hc)"
          actions={(
            <View class="flex-row flex-wrap items-center gap-2">
              <Badge
                dot={herdrAvailable()}
                tone={herdrAvailable() ? "outline" : herdrLoadError() ? "danger" : "neutral"}
                label={herdrAvailable() ? (herdrVersion() || "已检测到") : herdrLoadError() ? "检测失败" : "未安装"}
              />
              <Button
                variant="ghost"
                size="xs"
                icon="refresh"
                label={herdrBusy() ? "刷新中…" : "刷新"}
                disabled={herdrBusy()}
                onPress={() => void refreshIntegrations()}
              />
            </View>
          )}
        >
          <StatusMessage
            politeness="assertive"
            when={herdrLoadError() !== undefined}
            class={herdrLoadError() !== undefined ? undefined : "sr-only"}
          >
            <View class="flex-row flex-wrap items-center justify-between gap-2">
              <Text class="min-w-0 flex-1 text-[12px] leading-4 text-danger-foreground">{herdrLoadError()!}</Text>
              <Button
                variant="outline"
                size="xs"
                icon="refresh"
                label={herdrLoading() ? "重试中…" : "重试"}
                disabled={herdrLoading()}
                onPress={() => void refreshHerdr()}
              />
            </View>
          </StatusMessage>

          <If when={herdrAvailable()}>
            <View class="gap-3">
              <If when={herdrMachines().length > 0}>
                <View class="gap-1.5">
                  <Heading level={3} variant="section" tone="muted" class="tabular-nums">
                    远程主机 ({herdrMachines().length})
                  </Heading>
                  <ToggleGroup accessibilityLabel="远程主机" class="flex-row flex-wrap gap-1.5">
                    <Toggle
                      pressed={herdrMachine() === "local"}
                      accessibilityLabel="远程主机：本机"
                      onChange={(event) => {
                        if (event.pressed || herdrMachine() !== "local") {
                          herdrMachine.set("local");
                        }
                      }}
                      class={`flex-row items-center justify-center rounded-(--radius) border font-medium ${
                        isRegular() ? "min-h-8 px-2.5 py-1" : "min-h-9 px-3 py-1.5"
                      } ${motionClasses.color} ${focusRingClass} ${
                        herdrMachine() === "local"
                          ? "border-border bg-secondary text-secondary-foreground enabled:hover:border-border-strong enabled:hover:bg-surface-hover"
                          : "border-transparent bg-transparent text-muted-foreground enabled:hover:bg-surface-hover enabled:hover:text-foreground"
                      }`}
                    >
                      <Text class={`text-[12px] font-medium leading-4 ${herdrMachine() === "local" ? "text-secondary-foreground" : "text-muted-foreground"}`}>
                        本机
                      </Text>
                    </Toggle>
                    <Each of={herdrMachines()} key={(m) => m.id}>
                      {(m) => {
                        const active = () => herdrMachine() === m().id;
                        return (
                          <Toggle
                            pressed={active()}
                            accessibilityLabel={`远程主机：${m().id}`}
                            onChange={(event) => {
                              if (event.pressed || !active()) {
                                herdrMachine.set(m().id);
                              }
                            }}
                            class={`flex-row items-center justify-center rounded-(--radius) border font-medium ${
                              isRegular() ? "min-h-8 px-2.5 py-1" : "min-h-9 px-3 py-1.5"
                            } ${motionClasses.color} ${focusRingClass} ${
                              active()
                                ? "border-border bg-secondary text-secondary-foreground enabled:hover:border-border-strong enabled:hover:bg-surface-hover"
                                : "border-transparent bg-transparent text-muted-foreground enabled:hover:bg-surface-hover enabled:hover:text-foreground"
                            }`}
                          >
                            <Text class={`text-[12px] font-medium leading-4 ${active() ? "text-secondary-foreground" : "text-muted-foreground"}`}>
                              {m().id}
                            </Text>
                          </Toggle>
                        );
                      }}
                    </Each>
                  </ToggleGroup>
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
                    label={launchingHerdr() ? "启动中…" : "通过 hc 启动"}
                    class={herdrRowLayout().buttonClass}
                    disabled={!herdrCmd().trim() || integrationsBusy() || launchingHerdr()}
                    onPress={() => void submitHerdrCommand()}
                  />
                </View>
              </FormField>

              <If when={herdrTerminals().length > 0}>
                <View class="gap-1.5">
                  <Heading level={3} variant="section" tone="muted" class="tabular-nums">
                    活跃 hc 终端 ({herdrTerminals().length})
                  </Heading>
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
        </SettingsGroup>
      </View>
    </View>
  );
}
