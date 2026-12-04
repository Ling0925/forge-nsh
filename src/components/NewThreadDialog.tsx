import { effect, horizontalSizeClass, Scroll, signal, Text, View } from "nsh";
import { Button as BaseButton, Dialog, Input } from "nsh/base";
import { workspaceDisplayName } from "../fleet";
import { errorText } from "../format";
import { gitRepoInfo, type GitRepoInfo, type ThreadIsolation } from "../git-client";
import { herdrAvailable, herdrMachines, refreshHerdr } from "../integrations";
import { ptyPresets } from "../pty-store";
import {
  allWorkspaces,
  availableModels,
  connectionState,
  coreSettings,
  createThread,
  isBusy,
  newThreadDefaultProjectId,
  newThreadDefaultWorkspace,
  newThreadDialogOpen,
  openProjectDialog,
  projectById,
  projects,
  workspace,
} from "../store";
import { elevatedShadow, focusRingClass, motionClasses, textClasses } from "../theme";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Icon } from "../ui/icon";
import { SegmentedControl } from "../ui/segmented-control";

const ISOLATION_OPTIONS: readonly { value: ThreadIsolation; label: string }[] = [
  { value: "worktree", label: "Worktree" },
  { value: "shared", label: "Shared" },
  { value: "scratch", label: "Scratch" },
];

export function NewThreadDialog() {
  const engine = signal<"forge" | "pty">("forge");
  const ptyPreset = signal("claude");
  const targetMachine = signal("local");
  const remoteCommand = signal("claude");
  const isolation = signal<ThreadIsolation>("worktree");
  const selectedProjectId = signal<string | undefined>();
  const selectedWorkspace = signal("");
  const repoInfo = signal<GitRepoInfo | undefined>();
  const repoLoading = signal(false);
  const baseRef = signal("");
  const branchName = signal("");
  const title = signal("");
  const initialPrompt = signal("");
  const selectedModels = signal<readonly string[]>([]);
  const localError = signal<string | undefined>();

  const loadRepo = async (path: string) => {
    if (!path) {
      repoInfo.set(undefined);
      return;
    }
    repoLoading.set(true);
    try {
      const info = await gitRepoInfo(path);
      repoInfo.set(info);
      if (info.isGitRepo) {
        baseRef.set(info.branch || info.branches[0] || "HEAD");
      } else {
        baseRef.set("");
        if (isolation() === "worktree") isolation.set("shared");
      }
    } catch {
      repoInfo.set(undefined);
    } finally {
      repoLoading.set(false);
    }
  };

  effect(() => {
    if (!newThreadDialogOpen()) return;
    const defaultProjId = newThreadDefaultProjectId();
    const defaultProj = projectById(defaultProjId);
    const defaultWs = defaultProj?.primaryWorkspace || newThreadDefaultWorkspace() || workspace() || allWorkspaces()[0] || "";
    const defaultModel = coreSettings()?.model?.trim() || availableModels()[0];
    const presets = ptyPresets();
    const defaultPreset = presets.find((p) => p.isAgent)?.id ?? presets[0]?.id ?? "shell";
    engine.set("forge");
    ptyPreset.set(defaultPreset);
    targetMachine.set("local");
    remoteCommand.set("claude");
    selectedProjectId.set(defaultProj?.id);
    selectedWorkspace.set(defaultWs);
    selectedModels.set(defaultModel ? [defaultModel] : []);
    title.set("");
    branchName.set("");
    initialPrompt.set("");
    localError.set(undefined);
    isolation.set(defaultProj ? "shared" : "worktree");
    if (defaultWs) void loadRepo(defaultWs);
    void refreshHerdr();
  });

  const selectedProject = () => projectById(selectedProjectId());
  const projectLocked = () => engine() === "forge" && selectedProject() !== undefined;

  const close = () => newThreadDialogOpen.set(false);

  const toggleModel = (model: string) => {
    const current = selectedModels();
    if (current.includes(model)) {
      if (current.length <= 1) return;
      selectedModels.set(current.filter((m) => m !== model));
    } else {
      selectedModels.set([...current, model]);
    }
  };

  const canUseWorktree = () => repoInfo()?.isGitRepo === true;
  const modelsCount = () => engine() === "pty" ? 1 : Math.max(1, selectedModels().length);

  const submit = async () => {
    if (isBusy("create")) return;
    if (engine() === "forge" && connectionState() !== "online") return;
    localError.set(undefined);
    const proj = selectedProject();
    const chosenIsolation: ThreadIsolation = projectLocked()
      ? "shared"
      : isolation() === "worktree" && !canUseWorktree()
        ? "shared"
        : isolation();
    try {
      const created = await createThread({
        engine: engine(),
        ptyPreset: engine() === "pty" ? ptyPreset() : undefined,
        herdrMachine: engine() === "pty" && targetMachine() !== "local" ? targetMachine() : undefined,
        herdrCommand: engine() === "pty" && targetMachine() !== "local" ? remoteCommand().trim() : undefined,
        isolation: chosenIsolation,
        projectId: engine() === "forge" ? proj?.id : undefined,
        workspace: chosenIsolation === "scratch" ? undefined : (proj?.primaryWorkspace || selectedWorkspace()),
        models: engine() === "pty" ? undefined : selectedModels(),
        baseRef: chosenIsolation === "worktree" ? (baseRef().trim() || undefined) : undefined,
        branchName: chosenIsolation === "worktree" && modelsCount() === 1 ? (branchName().trim() || undefined) : undefined,
        title: title().trim() || undefined,
        initialPrompt: engine() === "pty" ? undefined : (initialPrompt().trim() || undefined),
      });
      if (created.length > 0) close();
    } catch (error) {
      localError.set(errorText(error));
    }
  };

  const submitLabel = () => {
    if (isBusy("create")) return "Creating…";
    if (engine() === "pty") {
      const preset = ptyPresets().find((p) => p.id === ptyPreset());
      return `Launch ${preset?.label ?? "Terminal"}`;
    }
    if (modelsCount() > 1) return `Launch ${modelsCount()} threads`;
    return initialPrompt().trim() ? "Launch thread" : "Create thread";
  };

  const isRegular = () => horizontalSizeClass() === "regular";

  return (
    <Dialog
      open={newThreadDialogOpen()}
      animation="fade"
      accessibilityLabel="New thread"
      onOpenChange={(event) => {
        if (!event.open) close();
      }}
      backdropClass="bg-black/35"
      class={`mx-auto w-full max-w-[540px] ${isRegular() ? "mt-14 px-4" : "mt-4 px-2.5"}`}
    >
      <View
        class={`gap-5 rounded-(--radius-2xl) border border-border bg-surface-overlay ${isRegular() ? "p-6" : "p-4"}`}
        style={{ boxShadow: elevatedShadow() }}
      >
        <View class="flex-row items-center justify-between gap-2">
          <Text class={textClasses.heading}>新建线程</Text>
          <Button variant="ghost" size="icon" onPress={close} accessibilityLabel="关闭新建线程窗口">
            <Icon name="close" size="sm" tone="muted" />
          </Button>
        </View>

        <Scroll style={{ maxHeight: isRegular() ? 520 : 420 }} contentClass="gap-4">
        <View class="gap-2">
          <Text class="text-[12px] font-semibold leading-4 text-muted-foreground">线程标题（可选）</Text>
          <Input
            value={title()}
            onChange={(event) => title.set(event.value)}
            placeholder="留空则根据首条消息自动命名"
            accessibilityLabel="线程标题"
            class="rounded-(--radius) border border-input bg-background px-3 py-2 text-[13px] leading-5 text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          />
        </View>

        <View class="gap-2">
          <Text class="text-[12px] font-semibold leading-4 text-muted-foreground">执行引擎</Text>
          <SegmentedControl
            accessibilityLabel="执行引擎"
            value={engine()}
            options={[
              { value: "forge", label: "Forge 混合对话" },
              { value: "pty", label: "CLI 代理 / 终端" },
            ]}
            onChange={(next) => engine.set(next)}
          />
          <If when={engine() === "pty"}>
            <Scroll horizontal contentClass="flex-row gap-1.5">
              <Each of={ptyPresets()} key={(p) => p.id}>
                {(preset) => {
                  const active = () => targetMachine() === "local" && ptyPreset() === preset().id;
                  return (
                    <BaseButton
                      selected={active()}
                      onPress={() => {
                        targetMachine.set("local");
                        ptyPreset.set(preset().id);
                      }}
                      class={`flex-row items-center gap-1.5 rounded-(--radius) px-2.5 py-1 ${motionClasses.color} ${focusRingClass} ${
                        active() ? "bg-primary-soft" : "bg-surface-soft hover:bg-surface-hover"
                      }`}
                    >
                      <Icon name={preset().isAgent ? "sparkles" : "terminal"} size="xs" tone={active() ? "accent" : "muted"} />
                      <Text class={`text-[12px] leading-4 ${active() ? "font-semibold text-accent-text" : "text-foreground"}`}>
                        {preset().label}
                      </Text>
                    </BaseButton>
                  );
                }}
              </Each>
            </Scroll>

            <If when={herdrAvailable() && herdrMachines().length > 0}>
              <View class="gap-1.5 pt-1">
                <Text class="text-[11px] font-semibold leading-4 text-muted-foreground">Host (local / Herdr SSH)</Text>
                <Scroll horizontal contentClass="flex-row gap-1.5">
                  <BaseButton
                    selected={targetMachine() === "local"}
                    onPress={() => targetMachine.set("local")}
                    class={`rounded-(--radius) px-2.5 py-1 ${motionClasses.color} ${focusRingClass} ${
                      targetMachine() === "local" ? "bg-surface-hover" : "bg-surface-soft hover:bg-surface-hover"
                    }`}
                  >
                    <Text class={`font-mono text-[11px] leading-4 ${targetMachine() === "local" ? "font-semibold text-foreground" : "text-muted-foreground"}`}>
                      local
                    </Text>
                  </BaseButton>
                  <Each of={herdrMachines()} key={(m) => m.id}>
                    {(m) => (
                      <BaseButton
                        selected={targetMachine() === m().id}
                        onPress={() => targetMachine.set(m().id)}
                        class={`rounded-(--radius) px-2.5 py-1 ${motionClasses.color} ${focusRingClass} ${
                          targetMachine() === m().id ? "bg-primary-soft" : "bg-surface-soft hover:bg-surface-hover"
                        }`}
                      >
                        <Text class={`font-mono text-[11px] leading-4 ${targetMachine() === m().id ? "font-semibold text-accent-text" : "text-foreground"}`}>
                          {m().id}
                        </Text>
                      </BaseButton>
                    )}
                  </Each>
                </Scroll>
                <If when={targetMachine() !== "local"}>
                  <Input
                    value={remoteCommand()}
                    onChange={(e) => remoteCommand.set(e.value)}
                    placeholder="Remote command (e.g. claude, bash)"
                    accessibilityLabel="Remote Herdr command"
                    class="rounded-(--radius) border border-input bg-background px-2.5 py-1.5 font-mono text-[11.5px] leading-4 text-foreground"
                  />
                </If>
              </View>
            </If>
          </If>
        </View>

        <View class="gap-1.5">
          <View class="flex-row items-center justify-between gap-2">
            <Text class="text-[11px] font-semibold leading-4 text-muted-foreground">Project (isolated memory)</Text>
            <Button
              variant="ghost"
              size="xs"
              icon="plus"
              label="New project"
              onPress={() => {
                close();
                openProjectDialog();
              }}
            />
          </View>
          <Scroll horizontal contentClass="flex-row gap-1.5">
            <BaseButton
              selected={selectedProjectId() === undefined}
              onPress={() => {
                selectedProjectId.set(undefined);
                if (canUseWorktree()) isolation.set("worktree");
              }}
              class={`rounded-(--radius) px-2.5 py-1 ${motionClasses.color} ${focusRingClass} ${
                selectedProjectId() === undefined ? "bg-surface-hover" : "bg-surface-soft hover:bg-surface-hover"
              }`}
            >
              <Text class={`text-[12px] leading-4 ${selectedProjectId() === undefined ? "font-semibold text-foreground" : "text-muted-foreground"}`}>
                None (Global)
              </Text>
            </BaseButton>
            <Each of={projects()} key={(p) => p.id}>
              {(proj) => {
                const active = () => selectedProjectId() === proj().id;
                return (
                  <BaseButton
                    selected={active()}
                    onPress={() => {
                      selectedProjectId.set(proj().id);
                      selectedWorkspace.set(proj().primaryWorkspace);
                      if (engine() === "forge") isolation.set("shared");
                      void loadRepo(proj().primaryWorkspace);
                    }}
                    class={`flex-row items-center gap-1.5 rounded-(--radius) px-2.5 py-1 ${motionClasses.color} ${focusRingClass} ${
                      active() ? "bg-primary-soft" : "bg-surface-soft hover:bg-surface-hover"
                    }`}
                  >
                    <Text class={`text-[12px] leading-4 ${active() ? "font-semibold text-accent-text" : "text-foreground"}`}>
                      {proj().name}
                    </Text>
                    <If when={proj().additionalFolders.length > 0}>
                      <Text class={`font-mono text-[10.5px] leading-4 ${active() ? "text-accent-text" : "text-muted-foreground"}`}>
                        +{proj().additionalFolders.length}
                      </Text>
                    </If>
                  </BaseButton>
                );
              }}
            </Each>
          </Scroll>
          <If when={selectedProject() !== undefined}>
            <View class="gap-1 rounded-(--radius) bg-surface-soft px-2.5 py-2">
              <View class="flex-row items-center justify-between gap-2">
                <Text class="font-mono text-[11px] font-medium leading-4 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                  Primary: {workspaceDisplayName(selectedProject()!.primaryWorkspace)}
                </Text>
                <Badge tone="primary" label="Project memory" />
              </View>
              <If when={selectedProject()!.additionalFolders.length > 0}>
                <Text class="font-mono text-[10.5px] leading-4 text-muted-foreground" style={{ numberOfLines: 2, textOverflow: "ellipsis" }}>
                  + Folders: {selectedProject()!.additionalFolders.map((f) => workspaceDisplayName(f)).join(", ")}
                </Text>
              </If>
            </View>
          </If>
        </View>

        <If
          when={!projectLocked()}
          else={(
            <View class="rounded-(--radius-lg) bg-surface-soft px-3 py-2">
              <Text class={textClasses.secondary}>
                项目线程默认在所选项目的主工作区中运行（共享项目独立记忆，不额外创建工作树）。
              </Text>
            </View>
          )}
        >
          <View class="gap-2">
            <Text class="text-[12px] font-semibold leading-4 text-muted-foreground">隔离方式</Text>
            <View class="flex-row items-center gap-1 rounded-(--radius) bg-surface-inset p-1">
              {ISOLATION_OPTIONS.map((opt) => {
                const disabled = () => opt.value === "worktree" && !repoLoading() && !canUseWorktree();
                const active = () => isolation() === opt.value;
                const zhLabel = opt.value === "shared" ? "共享工作区" : opt.value === "worktree" ? "独立工作树" : "临时目录";
                return (
                  <BaseButton
                    selected={active()}
                    disabled={disabled()}
                    onPress={() => isolation.set(opt.value)}
                    accessibilityLabel={`隔离方式：${zhLabel}`}
                    class={`flex-1 items-center justify-center rounded-(--radius-sm) px-3 py-1.5 ${motionClasses.color} ${focusRingClass} ${
                      active() ? "bg-surface-raised" : "bg-transparent enabled:hover:bg-surface-hover"
                    } disabled:opacity-40`}
                  >
                    <Text class={`text-[13px] leading-4 ${active() ? "font-semibold text-foreground" : "font-medium text-muted-foreground"}`}>
                      {zhLabel}
                    </Text>
                  </BaseButton>
                );
              })}
            </View>
          </View>
        </If>

        <If when={isolation() !== "scratch" && selectedProject() === undefined}>
          <View class="gap-1.5">
            <Text class="text-[11px] font-semibold leading-4 text-muted-foreground">Workspace</Text>
            <Scroll horizontal contentClass="flex-row gap-1.5">
              <Each of={allWorkspaces()} key={(ws) => ws}>
                {(ws) => {
                  const active = () => selectedWorkspace() === ws();
                  return (
                    <BaseButton
                      selected={active()}
                      onPress={() => {
                        selectedWorkspace.set(ws());
                        void loadRepo(ws());
                      }}
                      class={`rounded-(--radius) px-2.5 py-1 ${motionClasses.color} ${focusRingClass} ${
                        active() ? "bg-primary-soft" : "bg-surface-soft hover:bg-surface-hover"
                      }`}
                    >
                      <Text class={`text-[12px] leading-4 ${active() ? "font-semibold text-accent-text" : "text-foreground"}`}>
                        {workspaceDisplayName(ws())}
                      </Text>
                    </BaseButton>
                  );
                }}
              </Each>
            </Scroll>
          </View>
        </If>

        <If when={isolation() === "worktree" && canUseWorktree()}>
          <View class={isRegular() ? "flex-row gap-3" : "flex-col gap-3"}>
            <View class="min-w-0 flex-1 gap-1.5">
              <Text class="text-[11px] font-semibold leading-4 text-muted-foreground">Base branch</Text>
              <Scroll horizontal contentClass="flex-row gap-1">
                <Each of={(repoInfo()?.branches ?? []).slice(0, 8)} key={(b) => b}>
                  {(branch) => {
                    const active = () => baseRef() === branch();
                    return (
                      <BaseButton
                        selected={active()}
                        onPress={() => baseRef.set(branch())}
                        class={`rounded-(--radius) px-2 py-1 ${motionClasses.color} ${focusRingClass} ${
                          active() ? "bg-surface-hover" : "bg-surface-soft hover:bg-surface-hover"
                        }`}
                      >
                        <Text class={`font-mono text-[11px] leading-4 ${active() ? "font-semibold text-foreground" : "text-muted-foreground"}`}>
                          {branch()}
                        </Text>
                      </BaseButton>
                    );
                  }}
                </Each>
              </Scroll>
            </View>

            <If when={modelsCount() === 1}>
              <View class="min-w-0 flex-1 gap-1.5">
                <Text class="text-[11px] font-semibold leading-4 text-muted-foreground">Branch (optional)</Text>
                <Input
                  value={branchName()}
                  onChange={(event) => branchName.set(event.value)}
                  placeholder="forge/auto"
                  accessibilityLabel="New branch name"
                  class="rounded-(--radius) border border-input bg-background px-2.5 py-1 font-mono text-[11.5px] leading-4 text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                />
              </View>
            </If>
          </View>
        </If>

        <If when={engine() === "forge" && availableModels().length > 1}>
          <View class="gap-1.5">
            <View class="flex-row items-center justify-between">
              <Text class="text-[11px] font-semibold leading-4 text-muted-foreground">
                Models ({selectedModels().length} selected)
              </Text>
            </View>
            <Scroll style={{ maxHeight: 96 }} contentClass="flex-row flex-wrap gap-1.5">
              <Each of={availableModels().slice(0, 16)} key={(m) => m}>
                {(model) => {
                  const checked = () => selectedModels().includes(model());
                  return (
                    <BaseButton
                      selected={checked()}
                      onPress={() => toggleModel(model())}
                      accessibilityLabel={`Toggle model ${model()}`}
                      class={`flex-row items-center gap-1.5 rounded-(--radius) px-2 py-1 ${motionClasses.color} ${focusRingClass} ${
                        checked() ? "bg-primary-soft" : "bg-surface-soft hover:bg-surface-hover"
                      }`}
                    >
                      <If when={checked()}>
                        <Icon name="check" size="xs" tone="accent" />
                      </If>
                      <Text class={`font-mono text-[11px] leading-4 ${checked() ? "font-semibold text-accent-text" : "text-foreground"}`}>
                        {model()}
                      </Text>
                    </BaseButton>
                  );
                }}
              </Each>
            </Scroll>
          </View>
        </If>

        <If when={engine() === "forge"}>
          <View class="gap-1.5">
            <Text class="text-[11px] font-semibold leading-4 text-muted-foreground">Prompt (optional)</Text>
            <Input
              multiline
              value={initialPrompt()}
              onChange={(event) => initialPrompt.set(event.value)}
              placeholder="Start immediately with a task prompt…"
              accessibilityLabel="Initial prompt"
              class="rounded-(--radius) border border-input bg-background px-2.5 py-2 text-[12px] leading-[18px] text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              style={{ minHeight: 60, maxHeight: 120 }}
            />
          </View>
        </If>

        <If when={localError() !== undefined}>
          <Text class="text-[12px] leading-4 text-danger-foreground" role="alert">
            {localError()}
          </Text>
        </If>
        </Scroll>

        <View class="flex-row items-center justify-end gap-2 border-t border-border-subtle pt-2.5">
          <Button variant="ghost" size="sm" label="Cancel" onPress={close} />
          <Button
            variant="primary"
            size="sm"
            icon="plus"
            label={submitLabel()}
            busy={isBusy("create")}
            disabled={isBusy("create") || (engine() === "forge" && connectionState() !== "online")}
            onPress={() => void submit()}
          />
        </View>
      </View>
    </Dialog>
  );
}
