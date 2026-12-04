import { effect, horizontalSizeClass, signal, Text, View } from "nsh";
import { Button as BaseButton, Input } from "nsh/base";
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
import { focusRingClass, motionClasses, textClasses } from "../../theme";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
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
      error.set("Profile ID must start with a lowercase letter and use only a-z, 0-9, _ or - (max 64 chars).");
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
      notice.set(`Saved profile "${input.name.trim()}"`);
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
      notice.set(`Removed profile "${existing.name}"`);
    } catch (err) {
      error.set(errorText(err));
    } finally {
      busy.set(false);
    }
  };

  const bootstrapDefaultProfiles = async () => {
    const okRouter = await saveProfile({
      id: "sa-router",
      name: "Super-agent Router",
      description: "Triages incoming GitHub triggers into work items or suggestions.",
      whenToUse: "Route external issues, PRs, and mentions.",
      instructions: "Classify each GitHub trigger carefully. Create concise briefs for workers and ignore noise.",
      isolation: "shared",
      permission: "workspace",
    });
    if (!okRouter) return;
    const okWorker = await saveProfile({
      id: "sa-worker",
      name: "Super-agent Worker",
      description: "Executes coding work items inside isolated Git worktrees.",
      whenToUse: "Implement fixes, tests, and PR proposals in an isolated worktree.",
      instructions: "Work cleanly inside the assigned worktree, verify tests, and propose external actions via superagent_send.",
      isolation: "worktree",
      permission: "workspace",
    });
    if (!okWorker) return;
    routerProfileId.set("sa-router");
    workerProfileId.set("sa-worker");
    notice.set("Created sa-router & sa-worker profiles");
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
        error.set("Router profile ID must match /^[a-z][a-z0-9_-]{0,63}$/");
        return;
      }
      if (workerId && !/^[a-z][a-z0-9_-]{0,63}$/.test(workerId)) {
        error.set("Worker profile ID must match /^[a-z][a-z0-9_-]{0,63}$/");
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
      notice.set("Super-agent settings saved (restart service to activate/deactivate runtime)");
    } catch (err) {
      error.set(errorText(err));
    } finally {
      busy.set(false);
    }
  };

  return (
    <View class="gap-8">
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

      <View class="gap-3">
        <View class="flex-row items-center justify-between gap-2">
          <View class="flex-row items-center gap-2">
            <Text class={textClasses.heading}>Super-agent Runtime</Text>
            <Badge
              tone={superAgentState()?.enabled ? "primary" : "neutral"}
              label={superAgentState()?.enabled ? "Active" : "Inactive"}
            />
          </View>
          <Text class={textClasses.secondary}>
            {workItems().length} work items · {suggestions().length} suggestions · {outboxItems().length} outbox
          </Text>
        </View>
      </View>

      <View class="gap-3">
        <View class="flex-row items-center justify-between gap-2">
          <Text class={textClasses.heading}>Agent Profiles</Text>
          <View class="flex-row items-center gap-1.5">
            <If when={!profiles().some((p) => p.id === "sa-router")}>
              <Button
                variant="secondary"
                size="xs"
                icon="sparkles"
                label="Create Router & Worker"
                disabled={busy() || !settingsWritable()}
                onPress={() => void bootstrapDefaultProfiles()}
              />
            </If>
            <Button
              variant="ghost"
              size="xs"
              icon="plus"
              label={addingProfile() ? "Close" : "New profile"}
              onPress={() => addingProfile.update((v) => !v)}
            />
          </View>
        </View>

        <If when={addingProfile()}>
          <View class="gap-2 rounded-(--radius-lg) bg-surface-soft p-3">
            <View class={isRegular() ? "flex-row gap-2" : "flex-col gap-2"}>
              <Input
                value={profileId()}
                onChange={(e) => profileId.set(e.value)}
                placeholder="id (e.g. reviewer)"
                class="min-w-0 flex-1 rounded-(--radius) border border-input bg-background px-2.5 py-1.5 font-mono text-[12px] text-foreground"
              />
              <Input
                value={profileName()}
                onChange={(e) => profileName.set(e.value)}
                placeholder="Name"
                class="min-w-0 flex-1 rounded-(--radius) border border-input bg-background px-2.5 py-1.5 text-[12px] text-foreground"
              />
            </View>
            <Input
              value={profileDesc()}
              onChange={(e) => profileDesc.set(e.value)}
              placeholder="Role summary"
              class="rounded-(--radius) border border-input bg-background px-2.5 py-1.5 text-[12px] text-foreground"
            />
            <Input
              multiline
              value={profileInstructions()}
              onChange={(e) => profileInstructions.set(e.value)}
              placeholder="System instructions…"
              class="rounded-(--radius) border border-input bg-background px-2.5 py-1.5 text-[12px] text-foreground"
              style={{ minHeight: 56 }}
            />
            <View class="flex-row flex-wrap items-center justify-between gap-2">
              <View class="flex-row flex-wrap items-center gap-2">
                <View class="flex-row gap-1">
                  <Button
                    variant={profileIsolation() === "worktree" ? "secondary" : "ghost"}
                    size="xs"
                    label="Worktree"
                    onPress={() => profileIsolation.set("worktree")}
                  />
                  <Button
                    variant={profileIsolation() === "shared" ? "secondary" : "ghost"}
                    size="xs"
                    label="Shared"
                    onPress={() => profileIsolation.set("shared")}
                  />
                </View>
                <View class="flex-row gap-1">
                  <Button
                    variant={profilePermission() === "readonly" ? "secondary" : "ghost"}
                    size="xs"
                    label="Read"
                    onPress={() => profilePermission.set("readonly")}
                  />
                  <Button
                    variant={profilePermission() === "workspace" ? "secondary" : "ghost"}
                    size="xs"
                    label="Ask"
                    onPress={() => profilePermission.set("workspace")}
                  />
                  <Button
                    variant={profilePermission() === "unrestricted" ? "secondary" : "ghost"}
                    size="xs"
                    label="Auto"
                    onPress={() => profilePermission.set("unrestricted")}
                  />
                </View>
              </View>
              <Button
                variant="primary"
                size="xs"
                label="Save profile"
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
          else={<Text class={textClasses.secondary}>No agent profiles configured</Text>}
        >
          <View class="gap-1.5">
            <Each of={profiles()} key={(p) => p.id}>
              {(profile) => (
                <View class="flex-row flex-wrap items-center justify-between gap-2 rounded-(--radius-lg) bg-surface-soft px-3 py-2">
                  <View class="min-w-[160px] flex-1 gap-0.5">
                    <View class="flex-row flex-wrap items-center gap-1.5">
                      <Text class="text-[12px] font-semibold text-foreground">{profile().name}</Text>
                      <Badge label={profile().isolation} />
                      <Badge label={profile().permission} />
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
                      accessibilityLabel={`Edit ${profile().name}`}
                      tooltip="Edit profile"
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
      </View>

      <View class="gap-4">
        <View class="flex-row items-center justify-between gap-2">
          <Text class={textClasses.heading}>超级代理配置</Text>
          <Switch
            checked={enabled()}
            label={enabled() ? "已启用" : "已停用"}
            onChange={(val) => enabled.set(val)}
          />
        </View>

        <View class="gap-3">
          <Field label="Git 工作区路径">
            <Input
              value={saWorkspace()}
              onChange={(e) => saWorkspace.set(e.value)}
              placeholder="Git 仓库绝对路径"
              accessibilityLabel="Git 工作区路径"
              class="rounded-(--radius) border border-input bg-background px-3 py-2 font-mono text-[13px] text-foreground focus-visible:outline-2 focus-visible:outline-ring"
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
                  class="rounded-(--radius) border border-input bg-background px-3 py-2 font-mono text-[13px] text-foreground focus-visible:outline-2 focus-visible:outline-ring"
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
                  class="rounded-(--radius) border border-input bg-background px-3 py-2 font-mono text-[13px] text-foreground focus-visible:outline-2 focus-visible:outline-ring"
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
                  class="rounded-(--radius) border border-input bg-background px-3 py-2 font-mono text-[13px] text-foreground focus-visible:outline-2 focus-visible:outline-ring"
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
                  class="rounded-(--radius) border border-input bg-background px-3 py-2 font-mono text-[13px] text-foreground focus-visible:outline-2 focus-visible:outline-ring"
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
                  class="rounded-(--radius) border border-input bg-background px-3 py-2 font-mono text-[13px] text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                />
              </Field>
            </View>
          </View>
          <Input
            value={githubRepos()}
            onChange={(e) => githubRepos.set(e.value)}
            placeholder="GitHub repos (owner/repo, comma separated)"
            class="rounded-(--radius) border border-input bg-background px-2.5 py-1.5 font-mono text-[12px] text-foreground"
          />
          <Input
            masked
            value={webhookSecret()}
            onChange={(e) => webhookSecret.set(e.value)}
            placeholder={coreSettings()?.superAgent?.github?.hasWebhookSecret ? "Webhook secret (saved — leave blank to keep)" : "GitHub webhook secret"}
            class="rounded-(--radius) border border-input bg-background px-2.5 py-1.5 font-mono text-[12px] text-foreground"
          />

          <View class="flex-row items-center gap-2 pt-1">
            <Text class={textClasses.secondary}>Work items backend:</Text>
            <Button
              variant={backend() === "local" ? "secondary" : "ghost"}
              size="xs"
              label="Local"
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
            <View class="gap-2 rounded-(--radius-lg) bg-surface-soft p-3">
              <Input
                value={boardUrl()}
                onChange={(e) => boardUrl.set(e.value)}
                placeholder="Board URL"
                class="rounded-(--radius) border border-input bg-background px-2.5 py-1.5 font-mono text-[12px] text-foreground"
              />
              <View class={isRegular() ? "flex-row gap-2" : "flex-col gap-2"}>
                <Input
                  value={boardProjectId()}
                  onChange={(e) => boardProjectId.set(e.value)}
                  placeholder="Project ID"
                  class="min-w-0 flex-1 rounded-(--radius) border border-input bg-background px-2.5 py-1.5 font-mono text-[12px] text-foreground"
                />
                <Input
                  value={boardAccountable()}
                  onChange={(e) => boardAccountable.set(e.value)}
                  placeholder="Accountable ID"
                  class="min-w-0 flex-1 rounded-(--radius) border border-input bg-background px-2.5 py-1.5 font-mono text-[12px] text-foreground"
                />
              </View>
              <Input
                masked
                value={boardToken()}
                onChange={(e) => boardToken.set(e.value)}
                placeholder={coreSettings()?.superAgent?.board?.hasToken ? "Board token (saved)" : "Board API token"}
                class="rounded-(--radius) border border-input bg-background px-2.5 py-1.5 font-mono text-[12px] text-foreground"
              />
            </View>
          </If>

          <View class="flex-row justify-end pt-1">
            <Button
              variant="primary"
              size="sm"
              label={busy() ? "Saving…" : "Save Super-agent settings"}
              busy={busy()}
              disabled={busy() || !settingsWritable()}
              onPress={() => void saveSuperAgentConfig()}
            />
          </View>
        </View>
      </View>
    </View>
  );
}
