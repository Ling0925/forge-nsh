import { effect, horizontalSizeClass, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { ariaEditProfile, permissionLabelZh } from "../../copy";
import { errorText } from "../../format";
import type { AgentProfile, PermissionPreference } from "../../protocol";
import {
  coreSettings,
  outboxItems,
  refreshSuperAgent,
  saveSettings,
  settingsWritable,
  suggestions,
  superAgentState,
  workItems,
  workspace,
} from "../../store";
import { textClasses } from "../../theme";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "../../ui/card";
import { Icon } from "../../ui/icon";
import { Switch } from "../../ui/switch";
import { Field } from "./SettingsControls";

export function SuperAgentSettings() {
  const busy = signal(false);
  const confirmRemoveProfileId = signal<string | undefined>();
  const error = signal<string | undefined>();
  const notice = signal<string | undefined>();

  // Super-agent config form state
  const enabled = signal(false);
  const saWorkspace = signal("");
  const routerProfileId = signal("");
  const workerProfileId = signal("");
  const maxWorkers = signal("2");
  const githubLogin = signal("");
  const githubRepos = signal("");
  const webhookPort = signal("8787");
  const webhookSecret = signal("");
  const backend = signal<"local" | "board">("local");
  const boardUrl = signal("");
  const boardProjectId = signal("");
  const boardAccountable = signal("");
  const boardToken = signal("");

  // Quick add/edit agent profile state
  const addingProfile = signal(false);
  const profileId = signal("");
  const profileName = signal("");
  const profileDesc = signal("");
  const profileInstructions = signal("");
  const profileIsolation = signal<"shared" | "worktree">("worktree");
  const profilePermission = signal<PermissionPreference>("workspace");

  effect(() => {
    const sa = coreSettings()?.superAgent;
    enabled.set(sa?.enabled === true);
    saWorkspace.set(sa?.workspace ?? workspace() ?? "");
    routerProfileId.set(sa?.routerProfileId ?? "");
    workerProfileId.set(sa?.workerProfileId ?? "");
    maxWorkers.set(String(sa?.maxWorkers ?? 2));
    githubLogin.set(sa?.github?.login ?? "");
    githubRepos.set((sa?.github?.repos ?? []).join(", "));
    webhookPort.set(String(sa?.github?.webhook?.port ?? 8787));
    backend.set(sa?.workItems?.backend ?? "local");
    boardUrl.set(sa?.board?.url ?? "");
    boardProjectId.set(sa?.board?.projectId ?? "");
    boardAccountable.set(sa?.board?.accountable ?? "");
    void refreshSuperAgent();
  });

  const isRegular = () => horizontalSizeClass() === "regular";
  const profiles = (): readonly AgentProfile[] => coreSettings()?.agentProfiles ?? [];

  const saveProfile = async (input: {
    id: string;
    name: string;
    description: string;
    whenToUse: string;
    instructions: string;
    isolation: "shared" | "worktree";
    permission: PermissionPreference;
  }): Promise<boolean> => {
    if (!settingsWritable() || busy()) return false;
    const normalizedId = input.id.trim().toLowerCase();
    if (!/^[a-z][a-z0-9_-]{0,63}$/.test(normalizedId)) {
      error.set("角色 ID 必须以小写字母开头，仅允许小写字母、数字、下划线或连字符（最多 64 个字符）。");
      return false;
    }
    busy.set(true);
    error.set(undefined);
    notice.set(undefined);
    try {
      const existing = profiles().find((p) => p.id === normalizedId);
      await saveSettings({
        agent: {
          type: "save",
          profile: {
            id: normalizedId,
            name: input.name.trim(),
            description: input.description.trim() || input.name.trim(),
            whenToUse: input.whenToUse.trim() || input.description.trim() || input.name.trim(),
            instructions: input.instructions.trim(),
            enabled: true,
            model: { mode: "inherit" },
            permission: input.permission,
            tools: { mode: "inherit" },
            isolation: input.isolation,
          },
          expectedRevision: existing ? existing.revision : 0,
        },
      });
      notice.set(`已保存角色「${input.name.trim()}」`);
      addingProfile.set(false);
      profileId.set("");
      profileName.set("");
      profileDesc.set("");
      profileInstructions.set("");
      return true;
    } catch (err) {
      error.set(errorText(err));
      return false;
    } finally {
      busy.set(false);
    }
  };

  const removeProfile = async (id: string) => {
    if (!settingsWritable() || busy()) return;
    const existing = profiles().find((p) => p.id === id);
    if (!existing) return;
    busy.set(true);
    error.set(undefined);
    notice.set(undefined);
    try {
      await saveSettings({
        agent: {
          type: "remove",
          id: existing.id,
          expectedRevision: existing.revision,
        },
      });
      notice.set(`已删除角色「${existing.name}」`);
    } catch (err) {
      error.set(errorText(err));
    } finally {
      busy.set(false);
    }
  };

  const bootstrapDefaultProfiles = async () => {
    const okRouter = await saveProfile({
      id: "sa-router",
      name: "超级代理路由 (Router)",
      description: "分诊 GitHub 事件与触发器，转化为工作项或建议。",
      whenToUse: "路由外部 Issue、PR 与 @提及事件。",
      instructions: "仔细分类每条 GitHub 触发事件，为 Worker 生成简明任务简报，忽略无关噪音。",
      isolation: "shared",
      permission: "workspace",
    });
    if (!okRouter) return;
    const okWorker = await saveProfile({
      id: "sa-worker",
      name: "超级代理执行 (Worker)",
      description: "在独立 Git 工作树中执行代码修改与测试任务。",
      whenToUse: "在隔离工作树中实现修复、补充测试并发起 PR 提案。",
      instructions: "在分配的工作树中保持变更整洁、运行验证测试，并通过 superagent_send 提交外发审批。",
      isolation: "worktree",
      permission: "workspace",
    });
    if (!okWorker) return;
    routerProfileId.set("sa-router");
    workerProfileId.set("sa-worker");
    notice.set("已创建 sa-router 与 sa-worker 默认角色");
  };

  const saveSuperAgentConfig = async () => {
    if (!settingsWritable() || busy()) return;
    busy.set(true);
    error.set(undefined);
    notice.set(undefined);
    try {
      const repos = githubRepos()
        .split(/[,\n]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const portNum = Number(webhookPort());
      const workersNum = Number(maxWorkers());
      const routerId = routerProfileId().trim().toLowerCase();
      const workerId = workerProfileId().trim().toLowerCase();
      if (routerId && !/^[a-z][a-z0-9_-]{0,63}$/.test(routerId)) {
        error.set("Router 角色 ID 必须符合 ^[a-z][a-z0-9_-]{0,63}$ 格式。");
        return;
      }
      if (workerId && !/^[a-z][a-z0-9_-]{0,63}$/.test(workerId)) {
        error.set("Worker 角色 ID 必须符合 ^[a-z][a-z0-9_-]{0,63}$ 格式。");
        return;
      }
      const githubConfig = {
        ...(githubLogin().trim() ? { login: githubLogin().trim() } : {}),
        ...(repos.length ? { repos } : {}),
        ...(Number.isInteger(portNum) && portNum > 0 ? { webhook: { port: portNum } } : {}),
        ...(webhookSecret().trim() ? { webhookSecret: webhookSecret().trim() } : {}),
      };
      const boardConfig = {
        ...(boardUrl().trim() ? { url: boardUrl().trim() } : {}),
        ...(boardProjectId().trim() ? { projectId: boardProjectId().trim() } : {}),
        ...(boardAccountable().trim() ? { accountable: boardAccountable().trim() } : {}),
        ...(boardToken().trim() ? { token: boardToken().trim() } : {}),
      };
      await saveSettings({
        settings: {
          superAgent: {
            enabled: enabled(),
            ...(saWorkspace().trim() ? { workspace: saWorkspace().trim() } : {}),
            ...(routerId ? { routerProfileId: routerId } : {}),
            ...(workerId ? { workerProfileId: workerId } : {}),
            ...(Number.isInteger(workersNum) && workersNum > 0 ? { maxWorkers: workersNum } : {}),
            workItems: { backend: backend() },
            ...(Object.keys(githubConfig).length > 0 ? { github: githubConfig } : {}),
            ...(backend() === "board" && Object.keys(boardConfig).length > 0 ? { board: boardConfig } : {}),
          },
        },
      });
      webhookSecret.set("");
      boardToken.set("");
      notice.set("超级代理配置已保存（重启服务后生效）。");
    } catch (err) {
      error.set(errorText(err));
    } finally {
      busy.set(false);
    }
  };

  return (
    <View class="gap-5">
      <If when={error() !== undefined}>
        <Text class="text-[12px] leading-4 text-danger-foreground" role="alert">
          {error()}
        </Text>
      </If>
      <If when={notice() !== undefined}>
        <Text class="text-[12px] leading-4 text-accent-text">
          {notice()}
        </Text>
      </If>

      <Card soft>
        <CardHeader class="flex-row flex-wrap items-center justify-between gap-2 pb-6">
          <View class="flex-row items-center gap-2">
            <CardTitle>超级代理运行状态</CardTitle>
            <Badge
              dot
              tone={superAgentState()?.enabled ? "primary" : "neutral"}
              label={superAgentState()?.enabled ? "运行中" : "未启用"}
            />
          </View>
          <Text class={textClasses.secondary}>
            {workItems().length} 个工作项 · {suggestions().length} 条建议 · {outboxItems().length} 项待审批外发
          </Text>
        </CardHeader>
      </Card>

      <Card soft>
        <CardHeader class="flex-row flex-wrap items-center justify-between gap-2">
          <View class="gap-1">
            <CardTitle>代理角色配置</CardTitle>
            <CardDescription>定义用于分诊路由（Router）和独立执行（Worker）的专用角色。</CardDescription>
          </View>
          <View class="flex-row items-center gap-1.5">
            <If when={!profiles().some((p) => p.id === "sa-router")}>
              <Button
                variant="secondary"
                size="xs"
                icon="sparkles"
                label="创建默认 Router 与 Worker"
                disabled={busy() || !settingsWritable()}
                onPress={() => void bootstrapDefaultProfiles()}
              />
            </If>
            <Button
              variant="outline"
              size="xs"
              icon="plus"
              label={addingProfile() ? "收起" : "新建角色"}
              onPress={() => addingProfile.update((v) => !v)}
            />
          </View>
        </CardHeader>

        <CardContent>
          <If when={addingProfile()}>
            <View class="gap-2.5 rounded-(--radius-lg) border border-border-subtle bg-background p-3">
              <View class={isRegular() ? "flex-row gap-2" : "flex-col gap-2"}>
                <Input
                  value={profileId()}
                  onChange={(e) => profileId.set(e.value)}
                  placeholder="角色 ID（如 reviewer）"
                  accessibilityLabel="角色 ID"
                  class="min-w-0 flex-1 rounded-(--radius) border border-input bg-background px-2.5 py-1.5 font-mono text-[12px] text-foreground placeholder:text-dim-foreground"
                />
                <Input
                  value={profileName()}
                  onChange={(e) => profileName.set(e.value)}
                  placeholder="显示名称"
                  accessibilityLabel="角色显示名称"
                  class="min-w-0 flex-1 rounded-(--radius) border border-input bg-background px-2.5 py-1.5 text-[12px] text-foreground placeholder:text-dim-foreground"
                />
              </View>
              <Input
                value={profileDesc()}
                onChange={(e) => profileDesc.set(e.value)}
                placeholder="角色职责简介"
                accessibilityLabel="角色职责简介"
                class="rounded-(--radius) border border-input bg-background px-2.5 py-1.5 text-[12px] text-foreground placeholder:text-dim-foreground"
              />
              <Input
                multiline
                value={profileInstructions()}
                onChange={(e) => profileInstructions.set(e.value)}
                placeholder="系统指令（Prompt）…"
                accessibilityLabel="系统指令"
                class="rounded-(--radius) border border-input bg-background px-2.5 py-1.5 text-[12px] text-foreground placeholder:text-dim-foreground"
                style={{ minHeight: 56 }}
              />
              <View class="flex-row flex-wrap items-center justify-between gap-2">
                <View class="flex-row flex-wrap items-center gap-2">
                  <View class="flex-row gap-1">
                    <Button
                      variant={profileIsolation() === "worktree" ? "secondary" : "ghost"}
                      size="xs"
                      label="独立工作树"
                      onPress={() => profileIsolation.set("worktree")}
                    />
                    <Button
                      variant={profileIsolation() === "shared" ? "secondary" : "ghost"}
                      size="xs"
                      label="共享工作区"
                      onPress={() => profileIsolation.set("shared")}
                    />
                  </View>
                  <View class="flex-row gap-1">
                    <Button
                      variant={profilePermission() === "readonly" ? "secondary" : "ghost"}
                      size="xs"
                      label="只读"
                      onPress={() => profilePermission.set("readonly")}
                    />
                    <Button
                      variant={profilePermission() === "workspace" ? "secondary" : "ghost"}
                      size="xs"
                      label="询问"
                      onPress={() => profilePermission.set("workspace")}
                    />
                    <Button
                      variant={profilePermission() === "unrestricted" ? "secondary" : "ghost"}
                      size="xs"
                      label="自动"
                      onPress={() => profilePermission.set("unrestricted")}
                    />
                  </View>
                </View>
                <Button
                  variant="primary"
                  size="xs"
                  label="保存角色"
                  disabled={!profileId().trim() || !profileName().trim() || !profileInstructions().trim() || busy()}
                  onPress={() => void saveProfile({
                    id: profileId().trim(),
                    name: profileName().trim(),
                    description: profileDesc().trim() || profileName().trim(),
                    whenToUse: profileDesc().trim() || profileName().trim(),
                    instructions: profileInstructions().trim(),
                    isolation: profileIsolation(),
                    permission: profilePermission(),
                  })}
                />
              </View>
            </View>
          </If>

          <If
            when={profiles().length > 0}
            else={<Text class={textClasses.secondary}>尚未配置代理角色</Text>}
          >
            <View class="gap-1.5">
              <Each of={profiles()} key={(p) => p.id}>
                {(profile) => (
                  <View class="flex-row flex-wrap items-center justify-between gap-2 rounded-(--radius-lg) bg-background px-3 py-2">
                    <View class="min-w-[160px] flex-1 gap-0.5">
                      <View class="flex-row flex-wrap items-center gap-1.5">
                        <Text class="text-[12px] font-semibold text-foreground">{profile().name}</Text>
                        <Badge label={profile().isolation === "worktree" ? "独立工作树" : "共享工作区"} />
                        <Badge label={permissionLabelZh(profile().permission)} />
                      </View>
                      <Text class="font-mono text-[11px] text-muted-foreground">{profile().id}</Text>
                    </View>
                    <View class="flex-row items-center gap-1">
                      <Button
                        variant="ghost"
                        size="icon"
                        class="size-6 min-h-6"
                        disabled={busy()}
                        onPress={() => {
                          const p = profile();
                          profileId.set(p.id);
                          profileName.set(p.name);
                          profileDesc.set(p.description);
                          profileInstructions.set(p.instructions);
                          profileIsolation.set(p.isolation);
                          profilePermission.set(p.permission);
                          addingProfile.set(true);
                        }}
                        accessibilityLabel={ariaEditProfile(profile().name)}
                        tooltip="编辑角色"
                      >
                        <Icon name="edit" size="xs" tone="muted" />
                      </Button>
                      <If
                        when={confirmRemoveProfileId() === profile().id}
                        else={(
                          <Button
                            variant="ghost"
                            size="icon"
                            class="size-7 min-h-7"
                            disabled={busy()}
                            onPress={() => confirmRemoveProfileId.set(profile().id)}
                            accessibilityLabel={`删除角色 ${profile().name}`}
                            tooltip="删除角色"
                          >
                            <Icon name="close" size="xs" tone="danger" />
                          </Button>
                        )}
                      >
                        <Button variant="ghost" size="xs" label="取消" onPress={() => confirmRemoveProfileId.set(undefined)} />
                        <Button
                          variant="danger"
                          size="xs"
                          label="确认删除"
                          disabled={busy()}
                          onPress={() => {
                            confirmRemoveProfileId.set(undefined);
                            void removeProfile(profile().id);
                          }}
                        />
                      </If>
                    </View>
                  </View>
                )}
              </Each>
            </View>
          </If>
        </CardContent>
      </Card>

      <Card soft>
        <CardHeader class="flex-row items-center justify-between gap-2">
          <View class="gap-1">
            <CardTitle>超级代理配置</CardTitle>
            <CardDescription>配置自动值守仓库、Webhook 监听与工作项存储后端。</CardDescription>
          </View>
          <Switch
            checked={enabled()}
            label={enabled() ? "已启用" : "已停用"}
            onChange={(val) => enabled.set(val)}
          />
        </CardHeader>

        <CardContent>
          <Field label="Git 工作区路径">
            <Input
              value={saWorkspace()}
              onChange={(e) => saWorkspace.set(e.value)}
              placeholder="Git 仓库绝对路径"
              accessibilityLabel="Git 工作区路径"
              class="rounded-(--radius) border border-input bg-background px-3 py-2 font-mono text-[13px] text-foreground placeholder:text-dim-foreground focus-visible:outline-2 focus-visible:outline-ring"
            />
          </Field>
          <View class={isRegular() ? "flex-row gap-3" : "flex-col gap-3"}>
            <View class="min-w-0 flex-1">
              <Field label="Router 角色 ID">
                <Input
                  value={routerProfileId()}
                  onChange={(e) => routerProfileId.set(e.value)}
                  placeholder="Router 角色 ID"
                  accessibilityLabel="Router 角色 ID"
                  class="rounded-(--radius) border border-input bg-background px-3 py-2 font-mono text-[13px] text-foreground placeholder:text-dim-foreground focus-visible:outline-2 focus-visible:outline-ring"
                />
              </Field>
            </View>
            <View class="min-w-0 flex-1">
              <Field label="Worker 角色 ID">
                <Input
                  value={workerProfileId()}
                  onChange={(e) => workerProfileId.set(e.value)}
                  placeholder="Worker 角色 ID"
                  accessibilityLabel="Worker 角色 ID"
                  class="rounded-(--radius) border border-input bg-background px-3 py-2 font-mono text-[13px] text-foreground placeholder:text-dim-foreground focus-visible:outline-2 focus-visible:outline-ring"
                />
              </Field>
            </View>
            <View class={isRegular() ? "w-28" : "w-full"}>
              <Field label="最大并发数">
                <Input
                  value={maxWorkers()}
                  onChange={(e) => maxWorkers.set(e.value)}
                  placeholder="2"
                  accessibilityLabel="最大 Worker 并发数"
                  class="rounded-(--radius) border border-input bg-background px-3 py-2 font-mono text-[13px] text-foreground placeholder:text-dim-foreground focus-visible:outline-2 focus-visible:outline-ring"
                />
              </Field>
            </View>
          </View>
          <View class={isRegular() ? "flex-row gap-3" : "flex-col gap-3"}>
            <View class="min-w-0 flex-1">
              <Field label="GitHub 账号">
                <Input
                  value={githubLogin()}
                  onChange={(e) => githubLogin.set(e.value)}
                  placeholder="GitHub 用户名"
                  accessibilityLabel="GitHub 账号"
                  class="rounded-(--radius) border border-input bg-background px-3 py-2 font-mono text-[13px] text-foreground placeholder:text-dim-foreground focus-visible:outline-2 focus-visible:outline-ring"
                />
              </Field>
            </View>
            <View class={isRegular() ? "w-32" : "w-full"}>
              <Field label="Webhook 端口">
                <Input
                  value={webhookPort()}
                  onChange={(e) => webhookPort.set(e.value)}
                  placeholder="8787"
                  accessibilityLabel="Webhook 监听端口"
                  class="rounded-(--radius) border border-input bg-background px-3 py-2 font-mono text-[13px] text-foreground placeholder:text-dim-foreground focus-visible:outline-2 focus-visible:outline-ring"
                />
              </Field>
            </View>
          </View>
          <Field label="监听仓库列表">
            <Input
              value={githubRepos()}
              onChange={(e) => githubRepos.set(e.value)}
              placeholder="GitHub 仓库（owner/repo，逗号分隔）"
              accessibilityLabel="监听的 GitHub 仓库列表"
              class="rounded-(--radius) border border-input bg-background px-2.5 py-1.5 font-mono text-[12px] text-foreground placeholder:text-dim-foreground"
            />
          </Field>
          <Field label="Webhook 密钥">
            <Input
              masked
              value={webhookSecret()}
              onChange={(e) => webhookSecret.set(e.value)}
              placeholder={coreSettings()?.superAgent?.github?.hasWebhookSecret ? "Webhook 密钥（已保存，留空则保持不变）" : "输入 GitHub Webhook 密钥"}
              accessibilityLabel="GitHub Webhook 密钥"
              class="rounded-(--radius) border border-input bg-background px-2.5 py-1.5 font-mono text-[12px] text-foreground placeholder:text-dim-foreground"
            />
          </Field>

          <View class="flex-row items-center gap-2 pt-1">
            <Text class={textClasses.secondary}>工作项存储后端：</Text>
            <Button
              variant={backend() === "local" ? "secondary" : "ghost"}
              size="xs"
              label="本地存储"
              onPress={() => backend.set("local")}
            />
            <Button
              variant={backend() === "board" ? "secondary" : "ghost"}
              size="xs"
              label="forge-board"
              onPress={() => backend.set("board")}
            />
          </View>

          <If when={backend() === "board"}>
            <View class="gap-2 rounded-(--radius-lg) border border-border-subtle bg-background p-3">
              <Input
                value={boardUrl()}
                onChange={(e) => boardUrl.set(e.value)}
                placeholder="看板服务 URL"
                accessibilityLabel="看板服务 URL"
                class="rounded-(--radius) border border-input bg-background px-2.5 py-1.5 font-mono text-[12px] text-foreground placeholder:text-dim-foreground"
              />
              <View class={isRegular() ? "flex-row gap-2" : "flex-col gap-2"}>
                <Input
                  value={boardProjectId()}
                  onChange={(e) => boardProjectId.set(e.value)}
                  placeholder="项目 ID"
                  accessibilityLabel="看板项目 ID"
                  class="min-w-0 flex-1 rounded-(--radius) border border-input bg-background px-2.5 py-1.5 font-mono text-[12px] text-foreground placeholder:text-dim-foreground"
                />
                <Input
                  value={boardAccountable()}
                  onChange={(e) => boardAccountable.set(e.value)}
                  placeholder="负责人 ID"
                  accessibilityLabel="看板负责人 ID"
                  class="min-w-0 flex-1 rounded-(--radius) border border-input bg-background px-2.5 py-1.5 font-mono text-[12px] text-foreground placeholder:text-dim-foreground"
                />
              </View>
              <Input
                masked
                value={boardToken()}
                onChange={(e) => boardToken.set(e.value)}
                placeholder={coreSettings()?.superAgent?.board?.hasToken ? "看板令牌（已保存）" : "输入看板 API 令牌"}
                accessibilityLabel="看板 API 令牌"
                class="rounded-(--radius) border border-input bg-background px-2.5 py-1.5 font-mono text-[12px] text-foreground placeholder:text-dim-foreground"
              />
            </View>
          </If>
        </CardContent>

        <CardFooter class="justify-end">
          <Button
            variant="primary"
            size="sm"
            icon="check"
            label={busy() ? "保存中…" : "保存超级代理设置"}
            busy={busy()}
            disabled={busy() || !settingsWritable()}
            onPress={() => void saveSuperAgentConfig()}
          />
        </CardFooter>
      </Card>
    </View>
  );
}
