import { Clipboard, effect, horizontalSizeClass, signal, Text, View, type ViewRef } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { ARIA_LABELS, attentionLabelZh } from "../copy";
import { workspaceDisplayName } from "../fleet";
import {
  hasUncommittedWorktreeChanges,
  headerStageActionLabel,
  nextHeaderStageMode,
  resolveHeaderDensity,
  resolveWorkbenchLayout,
} from "../header-model";
import { paneAttentionForThread, panesForThread, setStageMode, spawnThreadPane, stageMode } from "../pty-store";
import { checkoutGitBranch, gitDiffData, gitRepoData, gitStatusData, refreshGitForActive } from "../review-store";
import {
  activeAttention,
  activeDiff,
  activeProject,
  activeSessionId,
  activeSnapshot,
  activeThreadMeta,
  applyThemePreference,
  applyThemePreset,
  archiveSession,
  botCounts,
  canHover,
  commandPaletteOpen,
  compactSession,
  connectionState,
  coreSettings,
  effectivePermission,
  exportActiveSessionMarkdown,
  forkSession,
  inspectorOpen,
  isBotSessionActive,
  isBusy,
  isPtyThread,
  isSessionPinned,
  manualRefresh,
  openNewThreadDialog,
  openProjectDialog,
  openReview,
  openSettings,
  openSidebarDrawer,
  removeWorktreeTargetSessionId,
  renameTargetSessionId,
  reviewTab,
  setPermissionMode,
  settleSession,
  sidebarCollapsed,
  sidebarOpen,
  snoozeSession,
  themePreset,
  toggleInspectorDrawer,
  togglePinSession,
  viewportWidth,
  workspace,
} from "../store";
import { focusRingClass, intentRevealClass, motionClasses, textClasses } from "../theme";
import { formatCompactDiffStat } from "../triage-model";
import { Button, captureFocusReturn, CascadeMenu, type CascadeMenuItem, Heading, Icon, registerFocusTarget, StatusIndicator } from "../ui";

export function CenterHeader() {
  let projectTriggerRef: ViewRef | undefined;
  let renameTriggerRef: ViewRef | undefined;
  let workbenchMenuTriggerRef: ViewRef | undefined;
  // Trigger fast-tier Git refresh ONLY on session/workspace/connection key transitions,
  // deferred outside effect tracking so reading gitStatusData/changesSourceMode inside
  // refreshGitForActive never creates a reactive feedback storm.
  let lastGitRefreshKey = "";
  effect(() => {
    const id = activeSessionId() ?? "";
    const ws = activeThreadMeta()?.worktreePath || workspace() || "";
    const conn = connectionState();
    if (conn !== "online" || (!id && !ws)) {
      lastGitRefreshKey = "";
      return;
    }
    const nextKey = `${id}:${ws}:${conn}`;
    if (nextKey === lastGitRefreshKey) return;
    lastGitRefreshKey = nextKey;
    queueMicrotask(() => {
      void refreshGitForActive();
    });
  });

  const headerWidth = signal(viewportWidth());
  const isRegular = () => horizontalSizeClass() === "regular";
  const layout = () => resolveWorkbenchLayout(viewportWidth(), horizontalSizeClass());
  const dockSidebar = () => layout().dockSidebar;
  const density = () => resolveHeaderDensity(headerWidth(), isRegular());
  const currentTheme = () => coreSettings()?.theme ?? "system";
  const currentMode = () => effectivePermission();
  const attention = () => activeAttention();
  const meta = () => activeThreadMeta();

  const iconBtnClass = (active = false) =>
    `${
      isRegular() ? "size-8 min-h-8" : "size-9 min-h-9"
    } relative items-center justify-center rounded-(--radius) border border-transparent ${
      active
        ? "bg-surface-raised text-foreground"
        : "bg-transparent hover:bg-surface-hover active:bg-surface-pressed"
    }`;

  const cascadeTriggerClass = (active = false) =>
    `${iconBtnClass(active)} ${motionClasses.color} ${focusRingClass}`;

  const diffTotals = () => {
    const gitDiff = gitDiffData();
    if (gitDiff?.isGitRepo && gitDiff.files.length > 0) {
      return { files: gitDiff.files.length, added: gitDiff.totalAdded, removed: gitDiff.totalRemoved };
    }
    const forgeDiff = activeDiff();
    return { files: forgeDiff.files.length, added: forgeDiff.added, removed: forgeDiff.removed };
  };

  const compactDiff = () =>
    formatCompactDiffStat({ added: diffTotals().added, removed: diffTotals().removed });

  const hasDirtyChanges = () => hasUncommittedWorktreeChanges(gitStatusData());

  const branchLabel = () => {
    if (meta()?.isolation === "scratch") return "scratch";
    const statusInfo = gitStatusData();
    const branch = statusInfo?.branch || meta()?.branch;
    if (!branch) return undefined;
    const base = meta()?.isolation === "worktree" ? `wt · ${branch}` : branch;
    const sync: string[] = [];
    if ((statusInfo?.ahead ?? 0) > 0) sync.push(`↑${statusInfo!.ahead}`);
    if ((statusInfo?.behind ?? 0) > 0) sync.push(`↓${statusInfo!.behind}`);
    return sync.length > 0 ? `${base} ${sync.join(" ")}` : base;
  };

  const branchMenuItems = (): readonly CascadeMenuItem[] => {
    const current = gitStatusData()?.branch;
    const branches = gitRepoData()?.branches ?? [];
    if (branches.length === 0 && current) {
      return [{ id: `branch:${current}`, label: current, selected: true }];
    }
    return branches.slice(0, 12).map((branch) => ({
      id: `branch:${branch}`,
      label: branch,
      selected: branch === current,
      onSelect: () => void checkoutGitBranch(branch),
    }));
  };

  const toggleSidebar = () => {
    if (dockSidebar()) {
      sidebarCollapsed.update((v) => !v);
    } else {
      openSidebarDrawer();
    }
  };

  const toggleTerminalStage = () => {
    const tid = activeSessionId();
    if (isPtyThread(tid)) return;
    const nextMode = nextHeaderStageMode(stageMode(), isRegular());
    setStageMode(nextMode);
    if (nextMode !== "chat" && panesForThread(tid).length === 0) {
      const cwd = activeSnapshot()?.workspace || meta()?.worktreePath || meta()?.workspace;
      void spawnThreadPane({
        threadId: tid,
        workspace: meta()?.repoRoot || cwd,
        cwd,
        preset: "shell",
        openMode: nextMode,
      });
    }
  };

  const workspaceLabel = () => {
    const snap = activeSnapshot();
    if (!snap) return "";
    if (meta()?.isolation === "scratch") return "临时目录";
    return workspaceDisplayName(meta()?.repoRoot || snap.originWorkspace || snap.workspace);
  };

  const menuItems = (): readonly CascadeMenuItem[] => {
    const id = activeSessionId();
    const snap = activeSnapshot();
    const items: CascadeMenuItem[] = [
      {
        id: "new-thread",
        label: "新建线程…",
        icon: "plus",
        disabled: isBusy("create") || connectionState() !== "online",
        onSelect: () => {
          captureFocusReturn("new-thread", workbenchMenuTriggerRef);
          openNewThreadDialog();
        },
      },
      {
        id: "command-palette",
        label: "命令面板",
        icon: "search",
        onSelect: () => {
          captureFocusReturn("command-palette", workbenchMenuTriggerRef);
          commandPaletteOpen.set(true);
        },
      },
      {
        id: "refresh",
        label: "刷新",
        icon: "refresh",
        disabled: isBusy("refresh") || connectionState() !== "online",
        onSelect: () => void manualRefresh(),
      },
    ];

    if (id && snap) {
      const ptyOnly = isPtyThread(id);
      const threadChildren: CascadeMenuItem[] = [
        {
          id: "thread-settle",
          label: "标记已处理",
          icon: "check",
          onSelect: () => settleSession(id),
        },
        {
          id: "thread-snooze",
          label: "稍后提醒（30 分钟）",
          onSelect: () => snoozeSession(id, 30 * 60 * 1000),
        },
        {
          id: "thread-pin",
          label: isSessionPinned(id) ? "取消置顶" : "置顶线程",
          icon: "pin",
          onSelect: () => void togglePinSession(id),
        },
        {
          id: "thread-rename",
          label: "重命名",
          icon: "edit",
          onSelect: () => renameTargetSessionId.set(id),
        },
      ];
      if (!ptyOnly) {
        threadChildren.push(
          {
            id: "thread-fork",
            label: "分支会话",
            icon: "plus",
            disabled: isBusy("sessionOp"),
            onSelect: () => void forkSession(id),
          },
          {
            id: "thread-compact",
            label: "压缩上下文",
            disabled: isBusy("sessionOp"),
            onSelect: () => void compactSession(id),
          },
          {
            id: "thread-export",
            label: "复制 Markdown",
            icon: "copy",
            onSelect: () => {
              const md = exportActiveSessionMarkdown();
              if (md) void Clipboard.writeText(md);
            },
          },
        );
      }
      if (meta()?.worktreePath) {
        threadChildren.push({
          id: "thread-remove-wt",
          label: "移除工作树",
          icon: "trash",
          danger: true,
          disabled: isBusy("sessionOp"),
          onSelect: () => {
            captureFocusReturn("remove-worktree", workbenchMenuTriggerRef);
            removeWorktreeTargetSessionId.set(id);
          },
        });
      }
      threadChildren.push({
        id: "thread-archive",
        label: snap.archived ? "取消归档" : "归档线程",
        icon: "trash",
        danger: !snap.archived,
        disabled: isBusy("sessionOp"),
        onSelect: () => void archiveSession(id, !snap.archived),
      });
      items.push({
        id: "thread-actions",
        label: "当前线程",
        icon: "edit",
        children: threadChildren,
      });
    }

    items.push(
      {
        id: "execution-mode",
        label: "执行权限",
        icon: currentMode() === "unrestricted" ? "bolt" : "shield",
        children: [
          {
            id: "mode-auto",
            label: "自动执行",
            icon: "bolt",
            selected: currentMode() === "unrestricted",
            onSelect: () => void setPermissionMode("unrestricted"),
          },
          {
            id: "mode-ask",
            label: "执行前询问",
            icon: "shield",
            selected: currentMode() === "workspace",
            onSelect: () => void setPermissionMode("workspace"),
          },
          {
            id: "mode-readonly",
            label: "仅只读",
            selected: currentMode() === "readonly",
            onSelect: () => void setPermissionMode("readonly"),
          },
        ],
      },
      {
        id: "appearance",
        label: "外观主题",
        icon: "sparkles",
        children: [
          {
            id: "theme-system",
            label: "跟随系统",
            selected: currentTheme() === "system",
            onSelect: () => void applyThemePreference("system"),
          },
          {
            id: "theme-light",
            label: "浅色模式",
            selected: currentTheme() === "light",
            onSelect: () => void applyThemePreference("light"),
          },
          {
            id: "theme-dark",
            label: "深色模式",
            selected: currentTheme() === "dark",
            onSelect: () => void applyThemePreference("dark"),
          },
        ],
      },
      {
        id: "theme-preset",
        label: "配色方案",
        icon: "sliders",
        children: [
          {
            id: "preset-default",
            label: "默认配色",
            selected: themePreset() === "default",
            onSelect: () => applyThemePreset("default"),
          },
          {
            id: "preset-claude",
            label: "Claude 配色",
            selected: themePreset() === "claude",
            onSelect: () => applyThemePreset("claude"),
          },
        ],
      },
      {
        id: "settings",
        label: "系统设置",
        icon: "settings",
        children: [
          {
            id: "settings-provider",
            label: "模型与来源",
            onSelect: () => openSettings("provider"),
          },
          {
            id: "settings-general",
            label: "通用设置",
            onSelect: () => openSettings("general"),
          },
          {
            id: "settings-superagent",
            label: "超级代理",
            onSelect: () => openSettings("superagent"),
          },
          {
            id: "settings-integrations",
            label: "集成与 MCP",
            onSelect: () => openSettings("integrations"),
          },
          {
            id: "settings-security",
            label: "安全与配对",
            onSelect: () => openSettings("security"),
          },
        ],
      },
    );

    return items;
  };

  const terminalActive = () => isPtyThread(activeSessionId()) || stageMode() !== "chat";
  const ptyAttention = () => paneAttentionForThread(activeSessionId());
  const hasBranchMenu = () => branchMenuItems().length > 0 && meta()?.isolation !== "scratch";
  const canRenameActive = () =>
    isRegular() && activeSessionId() !== undefined && activeSnapshot() !== undefined && !isBotSessionActive();

  const toggleInspector = () => {
    if ((!isRegular() || !density().showSeparateFilesButtons) && !inspectorOpen() && hasDirtyChanges()) {
      openReview("changes");
      return;
    }
    toggleInspectorDrawer();
  };

  return (
    <View
      role="banner"
      accessibilityLabel="工作台顶栏"
      onLayout={(event) => {
        const w = Math.round(event.bounds.size.width);
        if (w > 0 && w !== headerWidth()) headerWidth.set(w);
      }}
      class={`h-11 shrink-0 flex-row items-center justify-between overflow-hidden border-b border-border-subtle bg-background ${
        isRegular() ? "gap-2 px-3" : "gap-1 px-2"
      }`}
      style={{ minHeight: 44 }}
    >
      <View class="min-w-0 flex-1 flex-row items-center gap-2 overflow-hidden">
        <If when={!dockSidebar() || sidebarCollapsed()}>
          <Button
            ref={(el) => registerFocusTarget("sidebar-drawer", el)}
            variant="ghost"
            size="icon"
            expanded={dockSidebar() ? !sidebarCollapsed() : sidebarOpen()}
            class={iconBtnClass()}
            onPress={toggleSidebar}
            accessibilityLabel={dockSidebar() ? "展开侧边栏" : "打开侧边栏"}
            tooltip={dockSidebar() ? "展开侧边栏 (⌘B)" : "打开侧边栏"}
          >
            <Icon name="panel-left" size="sm" tone="inherit" />
          </Button>
        </If>

        <If when={!isRegular() && activeSnapshot() !== undefined && attention()?.state !== "idle"}>
          <StatusIndicator state={attention()?.state ?? "idle"} size="sm" />
        </If>

        <If
          when={activeSnapshot() !== undefined}
          else={(
            <Heading
              level={1}
              variant="title"
              class="min-w-0 flex-1 truncate"
              style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
            >
              Forge NSH
            </Heading>
          )}
        >
          <View class="min-w-0 flex-1 flex-row items-center gap-1.5 overflow-hidden">
            <If when={density().showWorkspacePrefix}>
              <If
                when={isBotSessionActive()}
                else={(
                  <View class="min-w-0 max-w-[180px] shrink flex-row items-center gap-1.5">
                    <If
                      when={activeProject() !== undefined}
                      else={(
                        <Text
                          class="min-w-0 max-w-[180px] shrink truncate text-[13px] font-medium leading-5 text-muted-foreground"
                          style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                        >
                          {workspaceLabel()}
                        </Text>
                      )}
                    >
                      <BaseButton
                        ref={(el) => { projectTriggerRef = el; }}
                        onPress={() => {
                          captureFocusReturn("project", projectTriggerRef);
                          openProjectDialog(activeProject()!.id);
                        }}
                        accessibilityLabel={`编辑项目 ${activeProject()!.name}`}
                        tooltip="项目设置与目录"
                        class={`min-h-8 min-w-0 max-w-[180px] shrink flex-row items-center gap-1 rounded-(--radius) px-1.5 py-0.5 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
                      >
                        <Text
                          class="min-w-0 truncate text-[13px] font-medium leading-5 text-muted-foreground hover:text-foreground"
                          style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                        >
                          {activeProject()!.name}
                        </Text>
                      </BaseButton>
                    </If>
                    <Text class="shrink-0 text-[13px] leading-5 text-dim-foreground">/</Text>
                  </View>
                )}
              >
                <View class="min-w-0 shrink flex-row items-center gap-1.5 overflow-hidden">
                  <View class="min-w-0 shrink flex-row items-center gap-1 overflow-hidden rounded-(--radius) bg-primary-soft px-2 py-0.5">
                    <Icon name="bot" size="xs" tone="accent" />
                    <Text
                      class="min-w-0 truncate text-[12px] font-semibold leading-4 text-accent-text"
                      style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                    >
                      {botCounts().total > 0 ? `调度中心 · ${botCounts().total}` : "调度中心"}
                    </Text>
                  </View>
                  <If when={activeSnapshot()?.title && activeSnapshot()!.title !== "Bot"}>
                    <Text class="shrink-0 text-[13px] leading-5 text-dim-foreground">/</Text>
                  </If>
                </View>
              </If>
            </If>
            <If when={!isBotSessionActive() || !density().showWorkspacePrefix || (activeSnapshot()?.title !== undefined && activeSnapshot()!.title !== "Bot")}>
              <View class={density().showTitleMinWidth ? "group min-w-[140px] flex-1 flex-row items-center gap-1 overflow-hidden" : "group min-w-0 flex-1 flex-row items-center gap-1 overflow-hidden"}>
                <Heading
                  level={1}
                  variant="title"
                  class={
                    density().showTitleMinWidth
                      ? "min-w-[120px] flex-1 truncate"
                      : "min-w-0 flex-1 truncate"
                  }
                  style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                >
                  {isBotSessionActive() && !density().showWorkspacePrefix && activeSnapshot()?.title === "Bot"
                    ? (botCounts().total > 0 ? `调度中心 · ${botCounts().total}` : "调度中心")
                    : (activeSnapshot()?.title ?? "未命名线程")}
                </Heading>
                <If when={canRenameActive()}>
                  <View class={`shrink-0 ${canHover() ? intentRevealClass : "opacity-100 pointer-events-auto"}`}>
                    <Button
                      ref={(el) => { renameTriggerRef = el; }}
                      variant="ghost"
                      size="icon"
                      class="size-8 min-h-8"
                      onPress={() => {
                        const id = activeSessionId();
                        if (id) {
                          captureFocusReturn("rename-thread", renameTriggerRef);
                          renameTargetSessionId.set(id);
                        }
                      }}
                      accessibilityLabel={ARIA_LABELS.renameActiveThread}
                      tooltip="重命名线程"
                    >
                      <Icon name="edit" size="xs" tone="muted" />
                    </Button>
                  </View>
                </If>
              </View>
            </If>
          </View>
        </If>
      </View>

      <View class={density().showSeparateFilesButtons ? "shrink-0 flex-row items-center gap-1.5" : "max-w-[212px] shrink-0 flex-row items-center gap-0.5"}>
        <If when={density().showSeparateFilesButtons || hasBranchMenu()}>
          <If
            when={hasBranchMenu()}
            else={(
              <Button
                variant="ghost"
                size="icon"
                class={iconBtnClass()}
                disabled
                accessibilityLabel={branchLabel() ? `Git 分支：${branchLabel()}` : "Git 分支（当前工作区不可切换）"}
                tooltip={branchLabel() ? `分支：${branchLabel()}` : "当前工作区无可用 Git 分支"}
              >
                <Icon name="git-branch" size="sm" tone={branchLabel() ? "muted" : "disabled"} />
              </Button>
            )}
          >
            <CascadeMenu
              items={branchMenuItems()}
              onOpenChange={(open) => {
                if (open) void refreshGitForActive({ includeDeferred: true });
              }}
              accessibilityLabel={branchLabel() ? `切换 Git 分支（当前：${branchLabel()}）` : "切换 Git 分支"}
              triggerClass={
                density().showBranchText && branchLabel()
                  ? `min-h-8 max-w-[156px] shrink overflow-hidden flex-row items-center gap-1.5 rounded-(--radius) border border-transparent bg-transparent px-2 py-1 hover:bg-surface-hover active:bg-surface-pressed ${motionClasses.color} ${focusRingClass}`
                  : cascadeTriggerClass(false)
              }
              trigger={
                density().showBranchText && branchLabel()
                  ? (
                    <View class="min-w-0 flex-1 flex-row items-center gap-1 overflow-hidden">
                      <Icon name="git-branch" size="xs" tone="muted" />
                      <Text
                        class={`min-w-0 flex-1 truncate ${textClasses.stat} text-muted-foreground`}
                        style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                      >
                        {branchLabel()}
                      </Text>
                    </View>
                  )
                  : <Icon name="git-branch" size="sm" tone="muted" />
              }
            />
          </If>
        </If>

        {/* Wide desktop shows compact Changes chip (+A -R, hiding +0/-0); narrow/mobile folds Changes into the single Review Drawer trigger */}
        <If when={density().showSeparateFilesButtons}>
          <Button
            variant="ghost"
            size={density().showDiffText && compactDiff() ? "xs" : "icon"}
            expanded={inspectorOpen() && reviewTab() === "changes"}
            class={
              density().showDiffText && compactDiff()
                ? `relative min-h-8 flex-row items-center gap-1.5 rounded-(--radius) border border-transparent px-2 ${
                    inspectorOpen() && reviewTab() === "changes" ? "bg-surface-raised text-foreground" : ""
                  }`
                : iconBtnClass(inspectorOpen() && reviewTab() === "changes")
            }
            onPress={() => openReview("changes")}
            accessibilityLabel={
              hasDirtyChanges()
                ? `查看代码变更（${diffTotals().files} 个文件，+${diffTotals().added} -${diffTotals().removed}）`
                : "查看代码变更"
            }
            tooltip={
              diffTotals().files > 0
                ? `代码变更 +${diffTotals().added} -${diffTotals().removed} (⌘⇧R)`
                : "代码变更 (⌘⇧R)"
            }
          >
            <Icon name="diff" size="sm" tone={hasDirtyChanges() || (inspectorOpen() && reviewTab() === "changes") ? "default" : "inherit"} />
            <If when={density().showDiffText && compactDiff() !== undefined}>
              <View class="shrink-0 flex-row items-center gap-1">
                <If when={compactDiff()?.addedLabel !== undefined}>
                  <Text class={`${textClasses.stat} text-muted-foreground`}>
                    {compactDiff()!.addedLabel}
                  </Text>
                </If>
                <If when={compactDiff()?.removedLabel !== undefined}>
                  <Text class={`${textClasses.stat} text-danger-foreground`}>
                    {compactDiff()!.removedLabel}
                  </Text>
                </If>
              </View>
            </If>
            <If when={hasDirtyChanges() && (!density().showDiffText || compactDiff() === undefined)}>
              <StatusIndicator state="dirty" size="badge" class="pointer-events-none absolute right-1 top-1" />
            </If>
          </Button>
        </If>

        <Button
          variant="ghost"
          size="icon"
          pressed={terminalActive()}
          class={iconBtnClass(terminalActive())}
          disabled={isPtyThread(activeSessionId())}
          onPress={toggleTerminalStage}
          accessibilityLabel={
            isPtyThread(activeSessionId())
              ? "终端视图（当前为独立终端线程）"
              : ptyAttention() !== "idle" && panesForThread(activeSessionId()).length > 0
                ? `${headerStageActionLabel(stageMode(), isRegular())}（终端${attentionLabelZh(ptyAttention())}）`
                : headerStageActionLabel(stageMode(), isRegular())
          }
          tooltip={
            isPtyThread(activeSessionId())
              ? "当前为独立终端线程"
              : isRegular()
                ? `${headerStageActionLabel(stageMode(), true)} (⌘1/⌘2/⌘3)`
                : headerStageActionLabel(stageMode(), false)
          }
        >
          <Icon
            name="terminal"
            size="sm"
            tone={isPtyThread(activeSessionId()) ? "disabled" : terminalActive() ? "default" : "muted"}
          />
          <If when={ptyAttention() !== "idle" && panesForThread(activeSessionId()).length > 0}>
            <StatusIndicator state={ptyAttention()} size="badge" class="pointer-events-none absolute right-1 top-1" />
          </If>
        </Button>

        <If when={density().showSeparateFilesButtons}>
          <Button
            variant="ghost"
            size="icon"
            expanded={inspectorOpen() && reviewTab() === "files"}
            class={iconBtnClass(inspectorOpen() && reviewTab() === "files")}
            onPress={() => {
              if (inspectorOpen() && reviewTab() === "files") {
                inspectorOpen.set(false);
              } else {
                openReview("files");
              }
            }}
            accessibilityLabel="查看工作区文件"
            tooltip="工作区文件"
          >
            <Icon name="folder" size="sm" tone={inspectorOpen() && reviewTab() === "files" ? "default" : "muted"} />
          </Button>
        </If>

        <Button
          ref={(el) => registerFocusTarget("inspector-drawer", el)}
          variant="ghost"
          size="icon"
          expanded={inspectorOpen()}
          class={iconBtnClass(inspectorOpen())}
          onPress={toggleInspector}
          accessibilityLabel={
            inspectorOpen()
              ? "收起审阅抽屉"
              : (!isRegular() || !density().showSeparateFilesButtons) && hasDirtyChanges()
                ? `展开审阅抽屉（有 ${diffTotals().files} 处代码变更）`
                : "展开审阅抽屉"
          }
          tooltip="审阅抽屉 (⌘⇧R)"
        >
          <Icon name="panel-right" size="sm" tone={inspectorOpen() ? "default" : "muted"} />
          <If when={!isRegular() && hasDirtyChanges()}>
            <StatusIndicator state="dirty" size="badge" class="pointer-events-none absolute right-1 top-1" />
          </If>
          <If when={isRegular() && !density().showSeparateFilesButtons && hasDirtyChanges()}>
            <StatusIndicator state="dirty" size="badge" class="pointer-events-none absolute right-1 top-1" />
          </If>
        </Button>

        <CascadeMenu
          items={menuItems()}
          accessibilityLabel="工作台菜单"
          triggerClass={cascadeTriggerClass(false)}
          triggerRef={(el) => {
            workbenchMenuTriggerRef = el;
            registerFocusTarget("settings", el, { fallback: true });
          }}
          trigger={<Icon name="more" size="sm" tone="muted" />}
        />
      </View>
    </View>
  );
}
