import { horizontalSizeClass, signal, Text, View } from "nsh";
import { ariaEditProfile, permissionLabelZh } from "../../copy";
import type { AgentProfile, PermissionPreference } from "../../protocol";
import {
  adoptSuperAgentSettings,
  agentProfileDraft,
  agentProfileFieldErrors,
  agentProfileStatus,
  bootstrapDefaultAgentProfiles,
  removeAgentProfile,
  resetSuperAgentConfigDraft,
  saveAgentProfile,
  saveSuperAgentConfig,
  startEditingAgentProfile,
  superAgentBusy,
  superAgentConfigDirty,
  superAgentConfigStatus,
  superAgentDraft,
  superAgentFieldErrors,
  superAgentLoaded,
  superAgentValidation,
  toggleAgentProfileDraft,
  updateAgentProfileDraft,
  updateSuperAgentDraft,
} from "../../settings";
import {
  coreSettings,
  outboxItems,
  refreshSuperAgent,
  settingsWritable,
  suggestions,
  superAgentState,
  workItems,
} from "../../store";
import { textClasses } from "../../theme";
import { Badge, Button, Heading, Icon, InlineConfirm, SegmentedControl, type SegmentedOption, Switch } from "../../ui";
import { Field, SaveStatusLine, SettingsGroup, SettingsInput, ValidationList } from "./SettingsControls";

const ISOLATION_OPTIONS: readonly SegmentedOption<"worktree" | "shared">[] = [
  { value: "worktree", label: "独立工作树" },
  { value: "shared", label: "共享工作区" },
];

const PERMISSION_OPTIONS: readonly SegmentedOption<PermissionPreference>[] = [
  { value: "readonly", label: "只读" },
  { value: "workspace", label: "询问" },
  { value: "unrestricted", label: "自动" },
];

const BACKEND_OPTIONS: readonly SegmentedOption<"local" | "board">[] = [
  { value: "local", label: "本地存储" },
  { value: "board", label: "forge-board" },
];

export function SuperAgentSettings() {
  const confirmRemoveProfileId = signal<string | undefined>();

  queueMicrotask(() => {
    const current = coreSettings();
    if (current && !superAgentLoaded()) {
      adoptSuperAgentSettings(current);
    }
    void refreshSuperAgent();
  });

  const isRegular = () => horizontalSizeClass() === "regular";
  const disabled = () => !settingsWritable() || superAgentBusy();
  const profiles = (): readonly AgentProfile[] => coreSettings()?.agentProfiles ?? [];

  return (
    <View class="gap-8">
      <View class="flex-row flex-wrap items-center justify-between gap-2 rounded-(--radius-xl) border border-border-subtle bg-background px-4 py-3">
        <View class="flex-row items-center gap-2">
          <Heading level={2} variant="title">超级代理运行状态</Heading>
          <Badge
            dot
            tone={superAgentState()?.enabled ? "outline" : "neutral"}
            label={superAgentState()?.enabled ? "运行中" : "未启用"}
          />
        </View>
        <Text class={`${textClasses.stat} text-muted-foreground`}>
          {workItems().length} 个工作项 · {suggestions().length} 条建议 · {outboxItems().length} 项待审批外发
        </Text>
      </View>

      <SettingsGroup
        title="代理角色配置"
        actions={(
          <View class="flex-row items-center gap-1.5">
            <If when={!profiles().some((p) => p.id === "sa-router")}>
              <Button
                variant="secondary"
                size="xs"
                icon="sparkles"
                label="创建默认 Router 与 Worker"
                disabled={disabled()}
                onPress={() => void bootstrapDefaultAgentProfiles()}
              />
            </If>
            <Button
              variant="outline"
              size="xs"
              icon="plus"
              expanded={agentProfileDraft().open}
              label={agentProfileDraft().open ? "收起" : "新建角色"}
              disabled={!agentProfileDraft().open && disabled()}
              onPress={() => toggleAgentProfileDraft()}
            />
          </View>
        )}
      >
        <If when={agentProfileDraft().open}>
          <View class="gap-3 rounded-(--radius-xl) border border-border bg-background p-4">
            <View class={isRegular() ? "flex-row gap-3" : "flex-col gap-3"}>
              <View class="min-w-0 flex-1">
                <Field label="角色 ID" required error={agentProfileFieldErrors().id}>
                  <SettingsInput
                    required
                    readonly={disabled()}
                    invalid={agentProfileFieldErrors().id !== undefined}
                    value={agentProfileDraft().id}
                    onChange={(e) => updateAgentProfileDraft({ id: e.value })}
                    placeholder="角色 ID（如 reviewer）"
                    accessibilityLabel="角色 ID"
                    class="font-mono"
                  />
                </Field>
              </View>
              <View class="min-w-0 flex-1">
                <Field label="显示名称" required>
                  <SettingsInput
                    required
                    readonly={disabled()}
                    value={agentProfileDraft().name}
                    onChange={(e) => updateAgentProfileDraft({ name: e.value })}
                    placeholder="显示名称"
                    accessibilityLabel="显示名称"
                  />
                </Field>
              </View>
            </View>
            <Field label="角色职责简介">
              <SettingsInput
                readonly={disabled()}
                value={agentProfileDraft().description}
                onChange={(e) => updateAgentProfileDraft({ description: e.value })}
                placeholder="角色职责简介"
                accessibilityLabel="角色职责简介"
              />
            </Field>
            <Field label="系统指令" required>
              <SettingsInput
                multiline
                required
                readonly={disabled()}
                value={agentProfileDraft().instructions}
                onChange={(e) => updateAgentProfileDraft({ instructions: e.value })}
                placeholder="系统指令（Prompt）…"
                accessibilityLabel="系统指令"
                class="min-h-[64px] py-2"
                style={{ minHeight: 64 }}
              />
            </Field>
            <View class="flex-row flex-wrap items-center justify-between gap-2">
              <View class="flex-row flex-wrap items-center gap-2">
                <SegmentedControl
                  size="xs"
                  accessibilityLabel="工作区隔离方式"
                  value={agentProfileDraft().isolation}
                  options={ISOLATION_OPTIONS}
                  disabled={disabled()}
                  onChange={(isolation) => updateAgentProfileDraft({ isolation })}
                />
                <SegmentedControl
                  size="xs"
                  accessibilityLabel="角色执行权限"
                  value={agentProfileDraft().permission}
                  options={PERMISSION_OPTIONS}
                  disabled={disabled()}
                  onChange={(permission) => updateAgentProfileDraft({ permission })}
                />
              </View>
              <Button
                variant="primary"
                size="xs"
                label="保存角色"
                busy={agentProfileStatus().state === "saving"}
                disabled={
                  !agentProfileDraft().id.trim() ||
                  !agentProfileDraft().name.trim() ||
                  !agentProfileDraft().instructions.trim() ||
                  disabled()
                }
                onPress={() => {
                  const p = agentProfileDraft();
                  void saveAgentProfile({
                    id: p.id.trim(),
                    name: p.name.trim(),
                    description: p.description.trim() || p.name.trim(),
                    whenToUse: p.description.trim() || p.name.trim(),
                    instructions: p.instructions.trim(),
                    isolation: p.isolation,
                    permission: p.permission,
                  });
                }}
              />
            </View>
          </View>
        </If>

        <If
          when={profiles().length > 0}
          else={<Text class={textClasses.secondary}>尚未配置代理角色</Text>}
        >
          <View>
            <Each of={profiles()} key={(p) => p.id}>
              {(profile, index) => (
                <View class={`flex-row flex-wrap items-center justify-between gap-2 px-1 py-2.5 ${index() > 0 ? "border-t border-border-subtle" : ""}`}>
                  <View class="min-w-[160px] flex-1 gap-0.5">
                    <View class="flex-row flex-wrap items-center gap-1.5">
                      <Text class="text-[13px] font-semibold leading-5 text-foreground">{profile().name}</Text>
                      <Badge label={profile().isolation === "worktree" ? "独立工作树" : "共享工作区"} />
                      <Badge label={permissionLabelZh(profile().permission)} />
                    </View>
                    <Text class="font-mono text-[12px] leading-4 text-muted-foreground">{profile().id}</Text>
                  </View>
                  <View class="flex-row items-center gap-1">
                    <Button
                      variant="ghost"
                      size="icon"
                      class="shrink-0"
                      disabled={disabled()}
                      onPress={() => startEditingAgentProfile(profile())}
                      accessibilityLabel={ariaEditProfile(profile().name)}
                      tooltip="编辑角色"
                    >
                      <Icon name="edit" size="xs" tone="muted" />
                    </Button>
                    <InlineConfirm
                      confirming={confirmRemoveProfileId() === profile().id}
                      onConfirmingChange={(next) => confirmRemoveProfileId.set(next ? profile().id : undefined)}
                      disabled={disabled()}
                      triggerVariant="ghost"
                      triggerSize="icon"
                      triggerClass="shrink-0"
                      triggerIcon="close"
                      triggerIconTone="danger"
                      triggerAccessibilityLabel={`删除角色 ${profile().name}`}
                      triggerTooltip="删除角色"
                      confirmLabel="确认删除"
                      actionSize="xs"
                      onConfirm={() => {
                        void removeAgentProfile(profile().id);
                      }}
                    />
                  </View>
                </View>
              )}
            </Each>
          </View>
        </If>

        <SaveStatusLine status={agentProfileStatus()} />
      </SettingsGroup>

      <View class="gap-4 border-t border-border-subtle pt-6">
        <ValidationList errors={superAgentValidation()} />

        <SettingsGroup
          title="超级代理配置"
          actions={(
            <Switch
              checked={superAgentDraft().enabled}
              disabled={disabled()}
              label={superAgentDraft().enabled ? "已启用" : "已停用"}
              onChange={(val) => updateSuperAgentDraft({ enabled: val })}
            />
          )}
        >
          <Field label="Git 工作区路径">
            <SettingsInput
              readonly={disabled()}
              value={superAgentDraft().workspace}
              onChange={(e) => updateSuperAgentDraft({ workspace: e.value })}
              placeholder="Git 仓库绝对路径"
              accessibilityLabel="Git 工作区路径"
              class="font-mono"
            />
          </Field>
          <View class={isRegular() ? "flex-row gap-3" : "flex-col gap-3"}>
            <View class="min-w-0 flex-1">
              <Field label="Router 角色 ID" error={superAgentFieldErrors().routerProfileId}>
                <SettingsInput
                  readonly={disabled()}
                  invalid={superAgentFieldErrors().routerProfileId !== undefined}
                  value={superAgentDraft().routerProfileId}
                  onChange={(e) => updateSuperAgentDraft({ routerProfileId: e.value })}
                  placeholder="Router 角色 ID"
                  accessibilityLabel="Router 角色 ID"
                  class="font-mono"
                />
              </Field>
            </View>
            <View class="min-w-0 flex-1">
              <Field label="Worker 角色 ID" error={superAgentFieldErrors().workerProfileId}>
                <SettingsInput
                  readonly={disabled()}
                  invalid={superAgentFieldErrors().workerProfileId !== undefined}
                  value={superAgentDraft().workerProfileId}
                  onChange={(e) => updateSuperAgentDraft({ workerProfileId: e.value })}
                  placeholder="Worker 角色 ID"
                  accessibilityLabel="Worker 角色 ID"
                  class="font-mono"
                />
              </Field>
            </View>
            <View class={isRegular() ? "w-28" : "w-full"}>
              <Field label="最大并发数" error={superAgentFieldErrors().maxWorkers}>
                <SettingsInput
                  readonly={disabled()}
                  invalid={superAgentFieldErrors().maxWorkers !== undefined}
                  keyboardType="numeric"
                  autoCorrect={false}
                  autoCapitalize="none"
                  value={superAgentDraft().maxWorkers}
                  onChange={(e) => updateSuperAgentDraft({ maxWorkers: e.value })}
                  placeholder="2"
                  accessibilityLabel="最大并发数（Worker）"
                  class="font-mono tabular-nums"
                />
              </Field>
            </View>
          </View>
          <View class={isRegular() ? "flex-row gap-3" : "flex-col gap-3"}>
            <View class="min-w-0 flex-1">
              <Field label="GitHub 账号">
                <SettingsInput
                  readonly={disabled()}
                  value={superAgentDraft().githubLogin}
                  onChange={(e) => updateSuperAgentDraft({ githubLogin: e.value })}
                  placeholder="GitHub 用户名"
                  accessibilityLabel="GitHub 账号"
                  class="font-mono"
                />
              </Field>
            </View>
            <View class={isRegular() ? "w-32" : "w-full"}>
              <Field label="Webhook 端口" error={superAgentFieldErrors().webhookPort}>
                <SettingsInput
                  readonly={disabled()}
                  invalid={superAgentFieldErrors().webhookPort !== undefined}
                  keyboardType="numeric"
                  autoCorrect={false}
                  autoCapitalize="none"
                  value={superAgentDraft().webhookPort}
                  onChange={(e) => updateSuperAgentDraft({ webhookPort: e.value })}
                  placeholder="8787"
                  accessibilityLabel="Webhook 端口"
                  class="font-mono tabular-nums"
                />
              </Field>
            </View>
          </View>
          <Field label="监听仓库列表">
            <SettingsInput
              readonly={disabled()}
              value={superAgentDraft().githubRepos}
              onChange={(e) => updateSuperAgentDraft({ githubRepos: e.value })}
              placeholder="GitHub 仓库（owner/repo，逗号分隔）"
              accessibilityLabel="监听仓库列表（GitHub）"
              class="font-mono"
            />
          </Field>
          <Field label="Webhook 密钥">
            <SettingsInput
              masked
              readonly={disabled()}
              value={superAgentDraft().webhookSecret}
              onChange={(e) => updateSuperAgentDraft({ webhookSecret: e.value })}
              placeholder={coreSettings()?.superAgent?.github?.hasWebhookSecret ? "Webhook 密钥（已保存，留空则保持不变）" : "输入 GitHub Webhook 密钥"}
              accessibilityLabel="Webhook 密钥（GitHub）"
              class="font-mono"
            />
          </Field>

          <View class="flex-row flex-wrap items-center gap-2 pt-1">
            <Text class={textClasses.secondary}>工作项存储后端：</Text>
            <SegmentedControl
              size="xs"
              accessibilityLabel="工作项存储后端"
              value={superAgentDraft().backend}
              options={BACKEND_OPTIONS}
              disabled={disabled()}
              onChange={(backend) => updateSuperAgentDraft({ backend })}
            />
          </View>

          <If when={superAgentDraft().backend === "board"}>
            <View class="gap-3 border-l-2 border-border pl-4">
              <Field label="看板服务 URL">
                <SettingsInput
                  readonly={disabled()}
                  value={superAgentDraft().boardUrl}
                  onChange={(e) => updateSuperAgentDraft({ boardUrl: e.value })}
                  placeholder="看板服务 URL"
                  accessibilityLabel="看板服务 URL"
                  class="font-mono"
                />
              </Field>
              <View class={isRegular() ? "flex-row gap-3" : "flex-col gap-3"}>
                <View class="min-w-0 flex-1">
                  <Field label="看板项目 ID">
                    <SettingsInput
                      readonly={disabled()}
                      value={superAgentDraft().boardProjectId}
                      onChange={(e) => updateSuperAgentDraft({ boardProjectId: e.value })}
                      placeholder="项目 ID"
                      accessibilityLabel="看板项目 ID"
                      class="font-mono"
                    />
                  </Field>
                </View>
                <View class="min-w-0 flex-1">
                  <Field label="看板负责人 ID">
                    <SettingsInput
                      readonly={disabled()}
                      value={superAgentDraft().boardAccountable}
                      onChange={(e) => updateSuperAgentDraft({ boardAccountable: e.value })}
                      placeholder="负责人 ID"
                      accessibilityLabel="看板负责人 ID"
                      class="font-mono"
                    />
                  </Field>
                </View>
              </View>
              <Field label="看板 API 令牌">
                <SettingsInput
                  masked
                  readonly={disabled()}
                  value={superAgentDraft().boardToken}
                  onChange={(e) => updateSuperAgentDraft({ boardToken: e.value })}
                  placeholder={coreSettings()?.superAgent?.board?.hasToken ? "看板令牌（已保存）" : "输入看板 API 令牌"}
                  accessibilityLabel="看板 API 令牌"
                  class="font-mono"
                />
              </Field>
            </View>
          </If>

          <View class="flex-row flex-wrap items-center justify-between gap-3 pt-2">
            <View class="flex-row flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                label="重置"
                disabled={!superAgentConfigDirty() || disabled()}
                onPress={() => resetSuperAgentConfigDraft()}
              />
              <SaveStatusLine
                status={superAgentConfigStatus()}
                idleText={superAgentConfigDirty() ? "有未保存更改" : ""}
              />
            </View>
            <Button
              variant="primary"
              size="sm"
              icon="check"
              label={superAgentConfigStatus().state === "saving" ? "保存中…" : "保存超级代理设置"}
              busy={superAgentConfigStatus().state === "saving"}
              disabled={!superAgentConfigDirty() || disabled()}
              onPress={() => void saveSuperAgentConfig()}
            />
          </View>
        </SettingsGroup>
      </View>
    </View>
  );
}
