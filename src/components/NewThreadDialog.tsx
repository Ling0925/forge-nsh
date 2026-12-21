import { colorScheme, effect, horizontalSizeClass, type InputRef, Scroll, signal, Text, View } from "nsh";
import { Button as BaseButton, Input } from "nsh/base";
import { ARIA_LABELS, ariaToggleModel } from "../copy";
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
  focusComposer,
  isBusy,
  newThreadDefaultProjectId,
  newThreadDefaultWorkspace,
  newThreadDialogOpen,
  openProjectDialog,
  projectById,
  projects,
  viewportHeight,
  workspace,
} from "../store";
import { elevatedShadow, focusRingClass, motionClasses, subtleShadow, textClasses } from "../theme";
import { Badge, Button, Heading, Icon, ModalDialog, SegmentedControl } from "../ui";

const ISOLATION_OPTIONS: readonly { value: ThreadIsolation; label: string }[] = [
  { value: "worktree", label: "独立工作树" },
  { value: "shared", label: "共享工作区" },
  { value: "scratch", label: "临时目录" },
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
  let titleInputRef: InputRef | undefined;
  let repoRequestSeq = 0;

  const loadRepo = async (path: string) => {
    const requestSeq = ++repoRequestSeq;
    const trimmedPath = path.trim();
    if (!trimmedPath) {
      repoInfo.set(undefined);
      baseRef.set("");
      repoLoading.set(false);
      return;
    }
    repoLoading.set(true);
    try {
      const info = await gitRepoInfo(trimmedPath);
      if (requestSeq !== repoRequestSeq || !newThreadDialogOpen()) return;
      repoInfo.set(info);
      if (info.isGitRepo) {
        baseRef.set(info.branch || info.branches[0] || "HEAD");
      } else {
        baseRef.set("");
        if (isolation() === "worktree") isolation.set("shared");
      }
    } catch {
      if (requestSeq !== repoRequestSeq || !newThreadDialogOpen()) return;
      repoInfo.set(undefined);
      baseRef.set("");
    } finally {
      if (requestSeq === repoRequestSeq && newThreadDialogOpen()) {
        repoLoading.set(false);
      }
    }
  };

  effect(() => {
    if (!newThreadDialogOpen()) {
      repoRequestSeq += 1;
      repoLoading.set(false);
      return;
    }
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
    if (defaultWs) {
      void loadRepo(defaultWs);
    } else {
      repoRequestSeq += 1;
      repoInfo.set(undefined);
      baseRef.set("");
      repoLoading.set(false);
    }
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
    if (isBusy("create")) return "创建中…";
    if (engine() === "pty") {
      const preset = ptyPresets().find((p) => p.id === ptyPreset());
      return `启动 ${preset?.label ?? "终端"}`;
    }
    if (modelsCount() > 1) return `并行启动 ${modelsCount()} 个线程`;
    return initialPrompt().trim() ? "启动线程" : "创建线程";
  };

  const isRegular = () => horizontalSizeClass() === "regular";
  const isDark = () => colorScheme() === "dark";
  const pillHeightClass = () => (isRegular() ? "min-h-8" : "min-h-9");
  const tight = () => !isRegular() || viewportHeight() < 760;

  return (
    <ModalDialog
      open={newThreadDialogOpen()}
      accessibilityLabel={ARIA_LABELS.newThreadDialog}
      onClose={close}
      initialFocusRef={() => titleInputRef}
      focusScope="new-thread"
      fallbackFocus={focusComposer}
      layout={() => ({
        preferredMaxWidth: 540,
        preferredTopMargin: isRegular() ? 32 : 16,
        preferredScrollMaxHeight: tight() ? 480 : 600,
        chromeHeight: (tight() ? 160 : 188) + (localError() !== undefined ? (tight() ? 60 : 68) : 0),
      })}
    >
      {(modal) => (
      <View
        class={`w-full min-w-0 overflow-hidden rounded-(--radius-2xl) border border-border bg-surface-overlay ${tight() ? "gap-3 p-4" : "gap-4 p-6"}`}
        style={{ boxShadow: elevatedShadow(), maxHeight: modal.cardMaxHeight }}
      >
        <View class="flex-row items-center justify-between gap-2">
          <Heading level={2} variant="heading">新建线程</Heading>
          <Button variant="ghost" size="icon" onPress={close} accessibilityLabel="关闭新建线程窗口">
            <Icon name="close" size="sm" tone="muted" />
          </Button>
        </View>

        <If when={localError() !== undefined}>
          <View class="flex-row items-start justify-between gap-2 rounded-(--radius-lg) border border-danger-border bg-danger-soft/50 px-3 py-2">
            <Text class="min-w-0 flex-1 text-[13px] leading-5 text-danger-foreground" role="alert">
              {localError()}
            </Text>
            <Button
              variant="ghost"
              size="icon"
              class="size-6 min-h-6 shrink-0"
              onPress={() => localError.set(undefined)}
              accessibilityLabel="关闭错误提示"
            >
              <Icon name="close" size="xs" tone="danger" />
            </Button>
          </View>
        </If>

        <Scroll class="w-full min-w-0" style={{ maxHeight: modal.scrollMaxHeight }} contentClass="gap-3.5 px-0.5 pb-3 pt-0.5">
        <View class="gap-2">
          <Text class="text-[12px] font-semibold leading-4 text-muted-foreground">线程标题（可选）</Text>
          <Input
            ref={(el) => { titleInputRef = el; }}
            autoFocus
            value={title()}
            onChange={(event) => title.set(event.value)}
            placeholder="留空则根据首条消息自动命名"
            accessibilityLabel="线程标题"
            class={`${pillHeightClass()} rounded-(--radius) border border-input bg-background px-3 py-2 text-[13px] leading-5 text-foreground placeholder:text-dim-foreground focus-visible:outline-2 focus-visible:outline-ring`}
          />
        </View>

        <View class="gap-2">
          <Text class="text-[12px] font-semibold leading-4 text-muted-foreground">执行引擎</Text>
          <SegmentedControl
            accessibilityLabel="执行引擎"
            value={engine()}
            options={[
              { value: "forge", label: "Forge 混合对话" },
              { value: "pty", label: "命令行代理 / 终端" },
            ]}
            onChange={(next) => engine.set(next)}
          />
          <If when={engine() === "pty"}>
            <Scroll horizontal class="w-full min-w-0" contentClass="flex-row gap-1.5">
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
                      class={`flex-row items-center gap-1.5 rounded-(--radius) px-2.5 py-1 ${pillHeightClass()} ${motionClasses.color} ${focusRingClass} ${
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
                <Text class="text-[12px] font-semibold leading-4 text-muted-foreground">目标主机（本机 / 远程 SSH）</Text>
                <Scroll horizontal class="w-full min-w-0" contentClass="flex-row gap-1.5">
                  <BaseButton
                    selected={targetMachine() === "local"}
                    onPress={() => targetMachine.set("local")}
                    class={`items-center justify-center rounded-(--radius) px-2.5 py-1 ${pillHeightClass()} ${motionClasses.color} ${focusRingClass} ${
                      targetMachine() === "local" ? "bg-surface-hover" : "bg-surface-soft hover:bg-surface-hover"
                    }`}
                  >
                    <Text class={`font-mono text-[12px] leading-4 ${targetMachine() === "local" ? "font-semibold text-foreground" : "text-muted-foreground"}`}>
                      本机
                    </Text>
                  </BaseButton>
                  <Each of={herdrMachines()} key={(m) => m.id}>
                    {(m) => (
                      <BaseButton
                        selected={targetMachine() === m().id}
                        onPress={() => targetMachine.set(m().id)}
                        class={`items-center justify-center rounded-(--radius) px-2.5 py-1 ${pillHeightClass()} ${motionClasses.color} ${focusRingClass} ${
                          targetMachine() === m().id ? "bg-primary-soft" : "bg-surface-soft hover:bg-surface-hover"
                        }`}
                      >
                        <Text class={`font-mono text-[12px] leading-4 ${targetMachine() === m().id ? "font-semibold text-accent-text" : "text-foreground"}`}>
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
                    placeholder="远程执行命令（如 claude、bash）"
                    accessibilityLabel={ARIA_LABELS.remoteHerdrCommand}
                    class={`${pillHeightClass()} rounded-(--radius) border border-input bg-background px-3 py-1.5 font-mono text-[12px] leading-4 text-foreground placeholder:text-dim-foreground focus-visible:outline-2 focus-visible:outline-ring`}
                  />
                </If>
              </View>
            </If>
          </If>
        </View>

        <View class="gap-1.5">
          <View class="flex-row items-center justify-between gap-2">
            <Text class="text-[12px] font-semibold leading-4 text-muted-foreground">所属项目（独立记忆隔离）</Text>
            <Button
              variant="ghost"
              size="xs"
              icon="plus"
              label="新建项目"
              onPress={() => {
                close();
                openProjectDialog();
              }}
            />
          </View>
          <Scroll horizontal class="w-full min-w-0" contentClass="flex-row gap-1.5">
            <BaseButton
              selected={selectedProjectId() === undefined}
              onPress={() => {
                selectedProjectId.set(undefined);
                if (canUseWorktree()) isolation.set("worktree");
              }}
              class={`items-center justify-center rounded-(--radius) px-2.5 py-1 ${pillHeightClass()} ${motionClasses.color} ${focusRingClass} ${
                selectedProjectId() === undefined ? "bg-surface-hover" : "bg-surface-soft hover:bg-surface-hover"
              }`}
            >
              <Text class={`text-[12px] leading-4 ${selectedProjectId() === undefined ? "font-semibold text-foreground" : "text-muted-foreground"}`}>
                不关联（全局）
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
                    class={`flex-row items-center gap-1.5 rounded-(--radius) px-2.5 py-1 ${pillHeightClass()} ${motionClasses.color} ${focusRingClass} ${
                      active() ? "bg-primary-soft" : "bg-surface-soft hover:bg-surface-hover"
                    }`}
                  >
                    <Text class={`text-[12px] leading-4 ${active() ? "font-semibold text-accent-text" : "text-foreground"}`}>
                      {proj().name}
                    </Text>
                    <If when={proj().additionalFolders.length > 0}>
                      <Text class={`font-mono text-[12px] leading-4 tabular-nums ${active() ? "text-accent-text" : "text-muted-foreground"}`}>
                        +{proj().additionalFolders.length}
                      </Text>
                    </If>
                  </BaseButton>
                );
              }}
            </Each>
          </Scroll>
          <If when={selectedProject() !== undefined}>
            <View class="gap-1 rounded-(--radius) border border-border-subtle bg-surface-soft px-3 py-2">
              <View class="flex-row items-center justify-between gap-2">
                <Text class="font-mono text-[12px] font-medium leading-4 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                  主工作区：{workspaceDisplayName(selectedProject()!.primaryWorkspace)}
                </Text>
                <Badge tone="primary" label="项目独立记忆" />
              </View>
              <If when={selectedProject()!.additionalFolders.length > 0}>
                <Text class="font-mono text-[12px] leading-4 text-muted-foreground" style={{ numberOfLines: 2, textOverflow: "ellipsis" }}>
                  附加目录：{selectedProject()!.additionalFolders.map((f) => workspaceDisplayName(f)).join("、")}
                </Text>
              </If>
            </View>
          </If>
        </View>

        <If
          when={!projectLocked()}
          else={(
            <View class="rounded-(--radius-lg) border border-border-subtle bg-surface-soft px-3 py-2.5">
              <Text class={textClasses.secondary}>
                项目线程默认在所选项目的主工作区中运行（共享项目独立记忆，不额外创建工作树）。
              </Text>
            </View>
          )}
        >
          <View class="gap-2">
            <Text class="text-[12px] font-semibold leading-4 text-muted-foreground">隔离方式</Text>
            <View class="flex-row items-center gap-1 rounded-(--radius) border border-border-subtle/70 bg-surface-inset p-1">
              {ISOLATION_OPTIONS.map((opt) => {
                const disabled = () => opt.value === "worktree" && !repoLoading() && !canUseWorktree();
                const active = () => isolation() === opt.value;
                return (
                  <BaseButton
                    selected={active()}
                    disabled={disabled()}
                    onPress={() => isolation.set(opt.value)}
                    accessibilityLabel={`隔离方式：${opt.label}`}
                    class={`flex-1 items-center justify-center rounded-(--radius-sm) border ${isRegular() ? "px-3" : "px-2"} py-1.5 ${pillHeightClass()} ${motionClasses.color} ${focusRingClass} ${
                      active()
                        ? isDark()
                          ? "border-border-subtle bg-surface-raised"
                          : "border-border-subtle bg-background"
                        : "border-transparent bg-transparent enabled:hover:bg-surface-hover"
                    } disabled:opacity-40`}
                    style={active() ? { boxShadow: subtleShadow() } : undefined}
                  >
                    <Text class={`text-[13px] leading-4 ${active() ? "font-semibold text-foreground" : "font-medium text-muted-foreground"}`}>
                      {opt.label}
                    </Text>
                  </BaseButton>
                );
              })}
            </View>
          </View>
        </If>

        <If when={isolation() !== "scratch" && selectedProject() === undefined}>
          <View class="gap-1.5">
            <Text class="text-[12px] font-semibold leading-4 text-muted-foreground">工作区目录</Text>
            <Scroll horizontal class="w-full min-w-0" contentClass="flex-row gap-1.5">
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
                      class={`items-center justify-center rounded-(--radius) px-2.5 py-1 ${pillHeightClass()} ${motionClasses.color} ${focusRingClass} ${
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
          <View class="flex-col gap-3">
            <View class="min-w-0 gap-1.5">
              <Text class="text-[12px] font-semibold leading-4 text-muted-foreground">基线分支</Text>
              <View class="flex-row flex-wrap items-center gap-1.5">
                <Each of={(repoInfo()?.branches ?? []).slice(0, 8)} key={(b) => b}>
                  {(branch) => {
                    const active = () => baseRef() === branch();
                    return (
                      <BaseButton
                        selected={active()}
                        onPress={() => baseRef.set(branch())}
                        class={`shrink-0 items-center justify-center rounded-(--radius) px-2.5 py-1 ${pillHeightClass()} ${motionClasses.color} ${focusRingClass} ${
                          active() ? "bg-surface-hover" : "bg-surface-soft hover:bg-surface-hover"
                        }`}
                      >
                        <Text class={`font-mono text-[12px] leading-4 ${active() ? "font-semibold text-foreground" : "text-muted-foreground"}`}>
                          {branch()}
                        </Text>
                      </BaseButton>
                    );
                  }}
                </Each>
              </View>
            </View>

            <If when={modelsCount() === 1}>
              <View class="min-w-0 gap-1.5">
                <Text class="text-[12px] font-semibold leading-4 text-muted-foreground">新建分支名（可选）</Text>
                <Input
                  value={branchName()}
                  onChange={(event) => branchName.set(event.value)}
                  placeholder="留空自动生成分支名"
                  accessibilityLabel={ARIA_LABELS.newBranchName}
                  class={`${pillHeightClass()} w-full rounded-(--radius) border border-input bg-background px-3 py-1.5 font-mono text-[12px] leading-4 text-foreground placeholder:text-dim-foreground focus-visible:outline-2 focus-visible:outline-ring`}
                />
              </View>
            </If>
          </View>
        </If>

        <If when={engine() === "forge" && availableModels().length > 1}>
          <View class="gap-1.5">
            <View class="flex-row items-center justify-between">
              <Text class="text-[12px] font-semibold leading-4 text-muted-foreground tabular-nums">
                模型（已选 {selectedModels().length} 个）
              </Text>
            </View>
            <Scroll style={{ maxHeight: 108 }} contentClass="flex-row flex-wrap gap-1.5">
              <Each of={availableModels().slice(0, 16)} key={(m) => m}>
                {(model) => {
                  const checked = () => selectedModels().includes(model());
                  return (
                    <BaseButton
                      selected={checked()}
                      onPress={() => toggleModel(model())}
                      accessibilityLabel={ariaToggleModel(model())}
                      class={`flex-row items-center gap-1.5 rounded-(--radius) px-2.5 py-1 ${pillHeightClass()} ${motionClasses.color} ${focusRingClass} ${
                        checked() ? "bg-primary-soft" : "bg-surface-soft hover:bg-surface-hover"
                      }`}
                    >
                      <If when={checked()}>
                        <Icon name="check" size="xs" tone="accent" />
                      </If>
                      <Text class={`font-mono text-[12px] leading-4 ${checked() ? "font-semibold text-accent-text" : "text-foreground"}`}>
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
          <View class="gap-1.5 pb-1">
            <Text class="text-[12px] font-semibold leading-4 text-muted-foreground">初始指令（可选）</Text>
            <Input
              multiline
              value={initialPrompt()}
              onChange={(event) => initialPrompt.set(event.value)}
              placeholder="输入首条任务指令，创建后立即开始执行…"
              accessibilityLabel={ARIA_LABELS.initialPrompt}
              class="mb-0.5 min-h-[84px] w-full rounded-(--radius) border border-input bg-background px-3 py-2 text-[13px] leading-5 text-foreground placeholder:text-dim-foreground focus-visible:outline-2 focus-visible:outline-ring"
              style={{ minHeight: 84, maxHeight: 140 }}
            />
          </View>
        </If>

        </Scroll>

        <View class={`flex-row items-center justify-end gap-2 border-t border-border-subtle ${tight() ? "pt-3" : "pt-4"}`}>
          <Button variant="ghost" size="sm" label="取消" onPress={close} />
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
      )}
    </ModalDialog>
  );
}
