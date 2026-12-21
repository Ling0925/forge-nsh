import { colorScheme, horizontalSizeClass, Scroll, signal, Text, View, type ViewRef } from "nsh";
import { Button as BaseButton, Input, Toggle, ToggleGroup } from "nsh/base";
import { ARIA_LABELS, ariaQuickSettleThread } from "../copy";
import { aggregateSessionChanges, attentionDotClass, workspaceDisplayName } from "../fleet";
import type { SessionSummary } from "../protocol";
import { closePane, focusPane, setStageMode, stageMode, standalonePanes } from "../pty-store";
import { gitThreadSummaries } from "../review-store";
import { formatSidebarTime, getCarouselDotWindow, resolveCarouselMaxDots, type SidebarAttentionState, type WorkspaceCard } from "../sidebar-model";
import {
  activeCarouselCard,
  activeSessionId,
  archiveSession,
  attentionFor,
  botCounts,
  botOpening,
  canNavigateBack,
  canNavigateForward,
  clearActiveSessionToEmptyWorkbench,
  commandPaletteOpen,
  connectInfo,
  connectionState,
  draftSessionIds,
  fleetCounts,
  forkSession,
  isBotSessionActive,
  isBusy,
  isDispatcherSession,
  isPtyThread,
  isSessionPinned,
  manualRefresh,
  navigateBack,
  navigateForward,
  openBotSession,
  openNewThreadDialog,
  openPendingBoard,
  openProjectDialog,
  openSettings,
  reconnectNow,
  removeWorkspace,
  removeWorktreeForThread,
  renameTargetSessionId,
  selectSession,
  setActiveCarouselCardKey,
  setExplicitEmptyWorkbench,
  settleSession,
  showArchivedSessions,
  sidebarCollapsed,
  sidebarOpen,
  sidebarThreadGroups,
  sidebarWidth,
  snapshots,
  snoozeSession,
  socketState,
  stepCarouselCard,
  threadMetaFor,
  togglePinSession,
  toggleShowArchivedSessions,
  viewportWidth,
  visibleSessions,
  workspaceBrowserOpen,
  workspaceCards,
} from "../store";
import { cardShadow, focusRingClass, intentRevealClass, motionClasses, subtleShadow, textClasses } from "../theme";
import {
  filterSidebarThreadGroups,
  formatCompactDiffStat,
  resolveThreadRowDiffStat,
  resolveWorkspaceCardDiffStat,
  type SidebarQuickFilterMode,
} from "../triage-model";
import { Button, captureFocusReturn, CascadeMenu, type CascadeMenuItem, Disclosure, Icon, registerFocusTarget, RowContextMenu, Tab, Tabs } from "../ui";

function sessionMenuItems(session: SessionSummary): readonly CascadeMenuItem[] {
  const att = attentionFor(session);
  const meta = threadMetaFor(session.id);
  const ptyOnly = isPtyThread(session.id);
  const items: CascadeMenuItem[] = [];
  if (att.dismissable) {
    items.push({
      id: "settle",
      label: att.state === "blocked" ? "忽略" : "标记已处理",
      icon: "check",
      onSelect: () => settleSession(session.id),
    });
  }
  if (att.needsInbox) {
    items.push({
      id: "snooze",
      label: "稍后提醒（30 分钟）",
      onSelect: () => snoozeSession(session.id, 30 * 60 * 1000),
    });
  }
  items.push(
    {
      id: "pin",
      label: isSessionPinned(session.id) ? "取消置顶" : "置顶线程",
      icon: "pin",
      onSelect: () => void togglePinSession(session.id),
    },
    {
      id: "rename",
      label: "重命名",
      icon: "edit",
      onSelect: () => renameTargetSessionId.set(session.id),
    },
  );
  if (!ptyOnly) {
    items.push({
      id: "fork",
      label: "分支会话",
      icon: "plus",
      onSelect: () => void forkSession(session.id),
    });
  }
  if (meta?.worktreePath) {
    items.push({
      id: "remove-wt",
      label: "移除工作树",
      icon: "trash",
      danger: true,
      onSelect: () => void removeWorktreeForThread(session.id),
    });
  }
  items.push({
    id: "archive",
    label: session.archived ? "取消归档" : "归档线程",
    icon: "trash",
    danger: !session.archived,
    onSelect: () => void archiveSession(session.id, !session.archived),
  });
  return items;
}

function ThreadRow(props: { session: SessionSummary; compact?: boolean; cardWorkspacePath?: string }) {
  const selected = () => activeSessionId() === props.session.id;
  const attention = () => attentionFor(props.session);
  const isRegular = () => !props.compact && horizontalSizeClass() === "regular";
  const isPinned = () => isSessionPinned(props.session.id);
  const hasDraft = () => draftSessionIds().has(props.session.id);
  const showLiveCue = () => attention().state === "blocked" || attention().state === "working";
  const diffLabels = () => {
    const meta = threadMetaFor(props.session.id);
    const worktreePath = meta?.worktreePath;
    const worktreeSummary = worktreePath ? gitThreadSummaries()[worktreePath] : undefined;
    const snap = snapshots()[props.session.id];
    const ownDiff = snap ? aggregateSessionChanges(snap) : undefined;
    const stat = resolveThreadRowDiffStat({
      isolation: meta?.isolation,
      worktreePath,
      threadWorkspace: props.session.workspace,
      cardWorkspacePath: props.cardWorkspacePath,
      worktreeSummary,
      threadOwnChanges:
        ownDiff && ownDiff.files.length > 0
          ? { added: ownDiff.added, removed: ownDiff.removed }
          : undefined,
    });
    return formatCompactDiffStat(stat);
  };
  const titleText = () => props.session.title || "未命名线程";

  return (
    <RowContextMenu
      items={sessionMenuItems(props.session)}
      trigger={(
        <View
          class={`group relative flex-row items-center rounded-(--radius) ${
            selected() ? "bg-sidebar-accent" : "hover:bg-surface-hover"
          } ${motionClasses.color}`}
        >
          <BaseButton
            selected={selected()}
            onPress={() => void selectSession(props.session.id)}
            accessibilityLabel={`打开线程 ${titleText()}`}
            class={`min-w-0 flex-1 flex-row items-center gap-2 rounded-(--radius) px-2 py-1 ${
              isRegular() ? "min-h-8" : "min-h-9"
            } ${focusRingClass}`}
          >
            <View class={`size-1.5 shrink-0 rounded-full ${attentionDotClass(attention().state)}`} />
            <View class="min-w-0 flex-1 gap-0.5">
              <View class="min-w-0 flex-row items-center gap-1.5">
                <If when={isPinned()}>
                  <Icon name="pin" size="xs" tone="muted" />
                </If>
                <Text
                  class={`min-w-0 flex-1 truncate text-[13px] leading-5 ${
                    props.session.archived
                      ? "font-normal text-muted-foreground"
                      : selected()
                        ? "font-semibold text-foreground"
                        : "font-normal text-foreground"
                  }`}
                  style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                >
                  {titleText()}
                </Text>
                <If when={hasDraft()}>
                  <Text class="shrink-0 rounded-(--radius-sm) border border-border-subtle bg-surface-soft px-1.5 text-[12px] font-medium leading-4 tabular-nums text-muted-foreground">
                    草稿
                  </Text>
                </If>
              </View>
              <If when={showLiveCue()}>
                <Text
                  class="min-w-0 truncate text-[12px] leading-4 text-muted-foreground"
                  style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                >
                  {attention().reason}
                </Text>
              </If>
            </View>
            <View
              class={`shrink-0 flex-row items-center gap-1.5 ${
                isRegular() ? "group-hover:hidden group-focus-within:hidden" : ""
              }`}
            >
              <If when={diffLabels() !== undefined}>
                <View class="shrink-0 flex-row items-center gap-1">
                  <If when={diffLabels()?.addedLabel !== undefined}>
                    <Text class={`${textClasses.stat} text-muted-foreground`}>
                      {diffLabels()!.addedLabel}
                    </Text>
                  </If>
                  <If when={diffLabels()?.removedLabel !== undefined}>
                    <Text class={`${textClasses.stat} text-danger-foreground`}>
                      {diffLabels()!.removedLabel}
                    </Text>
                  </If>
                </View>
              </If>
              <Text class={`shrink-0 ${textClasses.stat} text-dim-foreground`}>
                {formatSidebarTime(props.session.updatedAt)}
              </Text>
            </View>
          </BaseButton>
          <View
            class={
              isRegular()
                ? `shrink-0 flex-row items-center gap-0.5 w-0 overflow-hidden opacity-0 pointer-events-none group-hover:w-auto group-hover:overflow-visible group-hover:opacity-100 group-hover:pointer-events-auto group-hover:pr-1 group-focus-within:w-auto group-focus-within:overflow-visible group-focus-within:opacity-100 group-focus-within:pointer-events-auto group-focus-within:pr-1 ${motionClasses.opacity}`
                : "shrink-0 pr-1 flex-row items-center"
            }
          >
            <If when={isRegular() && attention().state === "done"}>
              <Button
                variant="ghost"
                size="icon"
                class="size-8 min-h-8"
                onPress={() => settleSession(props.session.id)}
                accessibilityLabel={ariaQuickSettleThread(titleText())}
                tooltip="标记已处理"
              >
                <Icon name="check" size="xs" tone="muted" />
              </Button>
            </If>
            <CascadeMenu
              items={sessionMenuItems(props.session)}
              accessibilityLabel={`${titleText()} 的操作菜单`}
              triggerClass={
                isRegular()
                  ? `size-8 min-h-8 items-center justify-center rounded-(--radius-sm) bg-transparent hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`
                  : `size-9 min-h-9 items-center justify-center rounded-(--radius-sm) bg-transparent hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`
              }
              trigger={<Icon name="more" size="xs" tone="muted" />}
            />
          </View>
        </View>
      )}
    />
  );
}

function connectionDotClass(): string {
  if (connectionState() !== "online") return "bg-danger";
  if (fleetCounts().blocked > 0) return "bg-danger";
  return socketState() === "live" ? "bg-success" : "bg-primary";
}

function connectionSummary(): string {
  if (connectionState() !== "online") return "离线 · 点击重连";
  if (socketState() !== "live") return "重连中";
  const counts = fleetCounts();
  if (counts.blocked > 0) return `在线 · ${counts.blocked} 待处理`;
  if (counts.working > 0) return `在线 · ${counts.working} 运行中`;
  return "在线";
}

type SidebarMode = "workbench" | "terminal" | "dispatcher";

export function Sidebar(props: { compact?: boolean; closeButtonRef?: (ref: ViewRef) => void }) {
  const olderExpanded = signal(false);
  const filterQuery = signal("");
  const filterMode = signal<SidebarQuickFilterMode>("all");
  let commandPaletteBtnRef: ViewRef | undefined;
  let newThreadBtnRef: ViewRef | undefined;
  let pendingBoardBtnRef: ViewRef | undefined;
  let projectSettingsBtnRef: ViewRef | undefined;
  let workspaceNewThreadBtnRef: ViewRef | undefined;
  let emptyNewThreadBtnRef: ViewRef | undefined;
  let statusBarBtnRef: ViewRef | undefined;
  const canMultiWorkspace = () => connectInfo()?.restrictWorkspace === false;
  const isRegular = () => !props.compact && horizontalSizeClass() === "regular";
  const isDark = () => colorScheme() === "dark";
  const activeSegmentClass = (active: boolean) =>
    active
      ? (isDark() ? "border border-border-subtle bg-surface-raised" : "border border-border-subtle bg-background")
      : "border border-transparent bg-transparent hover:bg-surface-hover";

  const stageTabRefs = new Map<SidebarMode, ViewRef>();
  const activeMode = (): SidebarMode => {
    if (stageMode() === "terminal" || isPtyThread(activeSessionId())) return "terminal";
    if (isBotSessionActive()) return "dispatcher";
    return "workbench";
  };

  const switchToWorkbench = () => {
    setStageMode("chat");
    if (isBotSessionActive() || isPtyThread(activeSessionId())) {
      const fallback = visibleSessions().find((s) => !isDispatcherSession(s) && !isPtyThread(s.id));
      if (fallback) {
        void selectSession(fallback.id);
      } else {
        clearActiveSessionToEmptyWorkbench();
      }
    } else if (!activeSessionId()) {
      clearActiveSessionToEmptyWorkbench();
    }
    if (props.compact) sidebarOpen.set(false);
  };

  const switchToTerminal = () => {
    setStageMode("terminal");
    setExplicitEmptyWorkbench(false);
    if (!activeSessionId() && standalonePanes().length === 0) {
      const ptyFallback = visibleSessions().find((s) => isPtyThread(s.id));
      if (ptyFallback) void selectSession(ptyFallback.id);
    }
    if (props.compact) sidebarOpen.set(false);
  };

  const switchToDispatcher = () => {
    void openBotSession();
    if (props.compact) sidebarOpen.set(false);
  };

  const nodeMenuItems = (): readonly CascadeMenuItem[] => {
    const items: CascadeMenuItem[] = [
      {
        id: "node-new-thread",
        label: "新建线程…",
        icon: "plus",
        disabled: isBusy("create") || connectionState() !== "online",
        onSelect: () => openNewThreadDialog(),
      },
      {
        id: "node-new-project",
        label: "新建项目…",
        icon: "layers",
        disabled: connectionState() !== "online",
        onSelect: () => openProjectDialog(),
      },
    ];
    if (canMultiWorkspace()) {
      items.push({
        id: "node-add-workspace",
        label: "添加工作区目录…",
        icon: "folder",
        disabled: connectionState() !== "online",
        onSelect: () => workspaceBrowserOpen.set(true),
      });
    }
    items.push(
      {
        id: "node-toggle-archived",
        label: showArchivedSessions() ? "隐藏已归档线程" : "显示已归档线程",
        icon: "inbox",
        onSelect: () => void toggleShowArchivedSessions(),
      },
      {
        id: "node-refresh",
        label: "刷新会话列表",
        icon: "refresh",
        disabled: isBusy("refresh") || connectionState() !== "online",
        onSelect: () => void manualRefresh(),
      },
      {
        id: "node-settings",
        label: "系统设置",
        icon: "settings",
        onSelect: () => {
          if (props.compact) sidebarOpen.set(false);
          openSettings();
        },
      },
    );
    return items;
  };

  const cardMenuItems = (card: WorkspaceCard): readonly CascadeMenuItem[] => {
    const items: CascadeMenuItem[] = [
      {
        id: "card-new-thread",
        label: "在当前工作区新建线程…",
        icon: "plus",
        disabled: isBusy("create") || connectionState() !== "online",
        onSelect: () => openNewThreadDialog(card.workspacePath, card.projectId),
      },
    ];
    if (card.kind === "project" && card.projectId) {
      items.push({
        id: "card-edit-project",
        label: "编辑项目设置…",
        icon: "settings",
        disabled: connectionState() !== "online",
        onSelect: () => openProjectDialog(card.projectId),
      });
    } else {
      items.push({
        id: "card-new-project",
        label: "新建项目…",
        icon: "layers",
        disabled: connectionState() !== "online",
        onSelect: () => openProjectDialog(),
      });
    }
    if (canMultiWorkspace()) {
      items.push({
        id: "card-add-workspace",
        label: "添加工作区目录…",
        icon: "folder",
        disabled: connectionState() !== "online",
        onSelect: () => workspaceBrowserOpen.set(true),
      });
    }
    if (card.kind === "workspace" && card.workspacePath && workspaceCards().length > 1) {
      items.push({
        id: "card-remove-workspace",
        label: "从列表移除工作区",
        icon: "trash",
        danger: true,
        onSelect: () => removeWorkspace(card.workspacePath!),
      });
    }
    return items;
  };

  const rawGroups = () => sidebarThreadGroups();
  const filteredGroups = () => {
    const base = rawGroups();
    const attentionById: Record<string, SidebarAttentionState> = {};
    for (const bucket of [base.active, base.recent, base.older]) {
      for (const session of bucket) {
        attentionById[session.id] = attentionFor(session).state;
      }
    }
    return filterSidebarThreadGroups({
      groups: base,
      query: filterQuery(),
      filterMode: filterMode(),
      attentionById,
      draftSessionIds: draftSessionIds(),
    });
  };

  const railWidth = signal(0);
  const effectiveRailWidth = () =>
    railWidth() > 0
      ? railWidth()
      : props.compact
        ? Math.min(300, Math.round(viewportWidth() * 0.84))
        : sidebarWidth();
  const cards = () => workspaceCards();
  const currentCard = () => activeCarouselCard();
  const cardDiffLabels = () =>
    formatCompactDiffStat(resolveWorkspaceCardDiffStat(currentCard()?.workspacePath, gitThreadSummaries()));
  const dotWindow = () => {
    const all = cards();
    const current = currentCard();
    const maxDots = resolveCarouselMaxDots(effectiveRailWidth(), { compact: props.compact });
    return getCarouselDotWindow(all, current?.index ?? 0, maxDots);
  };

  const clearFilters = () => {
    filterQuery.set("");
    filterMode.set("all");
  };

  return (
    <View
      onLayout={(event) => {
        const w = Math.round(event.bounds.size.width);
        if (w > 0 && w !== railWidth()) railWidth.set(w);
      }}
      class={props.compact ? "h-full w-full border-r border-border-subtle bg-sidebar" : "h-full w-full bg-sidebar"}
      role="navigation"
      accessibilityLabel="工作区与会话导航"
    >
      {/* 44px 极简顶部图标栏 */}
      <View class="h-11 shrink-0 flex-row items-center justify-between gap-1 px-3">
        <View class="flex-row items-center gap-0.5">
          <Button
            ref={(el) => props.closeButtonRef?.(el)}
            variant="ghost"
            size="icon"
            class={props.compact ? "size-9 min-h-9" : "size-8 min-h-8"}
            onPress={() => {
              if (props.compact) sidebarOpen.set(false);
              else sidebarCollapsed.set(true);
            }}
            accessibilityLabel={props.compact ? "关闭侧边栏" : "收起侧边栏"}
            tooltip={props.compact ? "关闭侧边栏" : "收起侧边栏 (⌘B)"}
          >
            <Icon name="panel-left" size="sm" tone="inherit" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            class={props.compact ? "size-9 min-h-9" : "size-8 min-h-8"}
            disabled={!canNavigateBack()}
            onPress={() => void navigateBack()}
            accessibilityLabel="后退到上一个线程"
            tooltip="后退"
          >
            <Icon name="chevron-left" size="sm" tone="inherit" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            class={props.compact ? "size-9 min-h-9" : "size-8 min-h-8"}
            disabled={!canNavigateForward()}
            onPress={() => void navigateForward()}
            accessibilityLabel="前进到下一个线程"
            tooltip="前进"
          >
            <Icon name="chevron-right" size="sm" tone={canNavigateForward() ? "muted" : "disabled"} />
          </Button>
        </View>
        <View class="flex-row items-center gap-0.5">
          <Button
            ref={(el) => { commandPaletteBtnRef = el; }}
            variant="ghost"
            size="icon"
            class={props.compact ? "size-9 min-h-9" : "size-8 min-h-8"}
            onPress={() => {
              captureFocusReturn("command-palette", commandPaletteBtnRef);
              commandPaletteOpen.set(true);
            }}
            accessibilityLabel="打开命令面板"
            tooltip="搜索与命令 (⌘K)"
          >
            <Icon name="search" size="sm" tone="muted" />
          </Button>
          <Button
            ref={(el) => { newThreadBtnRef = el; }}
            variant="ghost"
            size="icon"
            class={props.compact ? "size-9 min-h-9" : "size-8 min-h-8"}
            busy={isBusy("create")}
            disabled={isBusy("create")}
            onPress={() => {
              captureFocusReturn("new-thread", newThreadBtnRef);
              openNewThreadDialog();
            }}
            accessibilityLabel="新建线程"
            tooltip="新建线程 (⌘N)"
          >
            <Icon name="plus" size="sm" tone={isBusy("create") ? "disabled" : "muted"} />
          </Button>
        </View>
      </View>

      {/* 节点头 + 单行 3 态模式切换 + 单行待处理/看板入口 */}
      <View class="shrink-0 gap-1.5 px-3 pb-2.5">
        <View class="flex-row items-center justify-between gap-2">
          <Text
            class="min-w-0 flex-1 text-[13px] font-semibold leading-5 text-foreground"
            style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
          >
            本机工作台
          </Text>
          <CascadeMenu
            items={nodeMenuItems()}
            align="end"
            accessibilityLabel="工作台与项目管理菜单"
            triggerClass={`${
              props.compact ? "size-9 min-h-9" : "size-8 min-h-8"
            } items-center justify-center rounded-(--radius-sm) bg-transparent hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
            trigger={<Icon name="more" size="xs" tone="muted" />}
          />
        </View>

        <Tabs
          items={[
            { id: "workbench" as const },
            { id: "terminal" as const },
            { id: "dispatcher" as const, disabled: botOpening() || connectionState() !== "online" },
          ]}
          activeId={activeMode()}
          onSelect={(mode) => {
            if (mode === "workbench") switchToWorkbench();
            else if (mode === "terminal") switchToTerminal();
            else switchToDispatcher();
          }}
          orientation="horizontal"
          accessibilityLabel="主舞台模式切换"
          getTabRef={(id) => stageTabRefs.get(id)}
          class="w-full flex-row items-center gap-1 rounded-(--radius-lg) border border-border-subtle/70 bg-surface-inset p-1"
        >
          <Tab
            ref={(el) => { stageTabRefs.set("workbench", el); }}
            selected={activeMode() === "workbench"}
            tabId="main-stage-tab-workbench"
            controls="main-stage-panel"
            onPress={switchToWorkbench}
            accessibilityLabel="工作台模式"
            class={`min-w-0 flex-1 flex-row items-center justify-center gap-1 rounded-(--radius) px-1 py-1 ${
              props.compact ? "min-h-9" : "min-h-8"
            } ${motionClasses.color} ${focusRingClass} ${activeSegmentClass(activeMode() === "workbench")}`}
            style={activeMode() === "workbench" ? { boxShadow: subtleShadow() } : undefined}
          >
            <Icon name="sparkles" size="xs" tone={activeMode() === "workbench" ? "default" : "muted"} />
            <Text
              class={`text-[12px] leading-4 ${
                activeMode() === "workbench" ? "font-semibold text-foreground" : "font-medium text-muted-foreground"
              }`}
              style={{ numberOfLines: 1 }}
            >
              工作台
            </Text>
          </Tab>

          <Tab
            ref={(el) => { stageTabRefs.set("terminal", el); }}
            selected={activeMode() === "terminal"}
            tabId="main-stage-tab-terminal"
            controls="main-stage-panel"
            onPress={switchToTerminal}
            accessibilityLabel="终端模式"
            class={`min-w-0 flex-1 flex-row items-center justify-center gap-1 rounded-(--radius) px-1 py-1 ${
              props.compact ? "min-h-9" : "min-h-8"
            } ${motionClasses.color} ${focusRingClass} ${activeSegmentClass(activeMode() === "terminal")}`}
            style={activeMode() === "terminal" ? { boxShadow: subtleShadow() } : undefined}
          >
            <Icon name="terminal" size="xs" tone={activeMode() === "terminal" ? "default" : "muted"} />
            <Text
              class={`text-[12px] leading-4 ${
                activeMode() === "terminal" ? "font-semibold text-foreground" : "font-medium text-muted-foreground"
              }`}
              style={{ numberOfLines: 1 }}
            >
              终端
            </Text>
          </Tab>

          <Tab
            ref={(el) => { stageTabRefs.set("dispatcher", el); }}
            selected={activeMode() === "dispatcher"}
            tabId="main-stage-tab-dispatcher"
            controls="main-stage-panel"
            disabled={botOpening() || connectionState() !== "online"}
            onPress={switchToDispatcher}
            accessibilityLabel="调度中心模式"
            class={`min-w-0 flex-1 flex-row items-center justify-center gap-1 rounded-(--radius) px-1 py-1 ${
              props.compact ? "min-h-9" : "min-h-8"
            } ${motionClasses.color} ${focusRingClass} ${activeSegmentClass(activeMode() === "dispatcher")} disabled:opacity-50`}
            style={activeMode() === "dispatcher" ? { boxShadow: subtleShadow() } : undefined}
          >
            <View class="relative shrink-0">
              <Icon name="bot" size="xs" tone={activeMode() === "dispatcher" ? "default" : "muted"} />
              <If when={botCounts().blocked > 0 || botCounts().working > 0}>
                <View class={`absolute -right-0.5 -top-0.5 size-1.5 rounded-full ${botCounts().blocked > 0 ? "bg-danger" : "bg-primary"}`} />
              </If>
            </View>
            <Text
              class={`text-[12px] leading-4 ${
                activeMode() === "dispatcher" ? "font-semibold text-foreground" : "font-medium text-muted-foreground"
              }`}
              style={{ numberOfLines: 1 }}
            >
              调度中心
            </Text>
          </Tab>
        </Tabs>

        <BaseButton
          ref={(el) => { pendingBoardBtnRef = el; }}
          onPress={() => {
            captureFocusReturn("pending-board", pendingBoardBtnRef);
            openPendingBoard();
          }}
          accessibilityLabel="打开待处理与看板"
          class={`group w-full flex-row items-center justify-between gap-2 rounded-(--radius) px-2 py-1 ${
            props.compact ? "min-h-9" : "min-h-8"
          } hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
        >
          <View class="min-w-0 flex-1 flex-row items-center gap-2">
            <Icon name="kanban" size="md" tone={fleetCounts().blocked > 0 ? "danger" : "inherit"} />
            <Text class="text-[12px] font-medium leading-4 text-muted-foreground" style={{ numberOfLines: 1 }}>
              待处理 / 看板
            </Text>
          </View>
          <If when={fleetCounts().total > 0}>
            <View class="shrink-0 flex-row items-center gap-1.5">
              <If when={fleetCounts().blocked > 0}>
                <View class="size-1.5 rounded-full bg-danger" />
              </If>
              <Text class={`${textClasses.stat} text-muted-foreground`}>
                {fleetCounts().total}
              </Text>
            </View>
          </If>
        </BaseButton>
      </View>

      {/* 工作区卡片（多工作区时显示叠层轮播，单工作区时精简为单卡片） */}
      <View class="shrink-0 px-3 pb-2.5">
        <View class="flex-row items-center justify-between gap-2 pb-1.5">
          <Text class="text-[12px] font-medium leading-4 text-muted-foreground">工作区</Text>
          <View class="flex-row items-center gap-0.5">
            <If when={currentCard() !== undefined}>
              <CascadeMenu
                items={cardMenuItems(currentCard()!)}
                align="end"
                accessibilityLabel="管理工作区与项目"
                triggerClass={`${
                  props.compact ? "size-9 min-h-9" : "size-8 min-h-8"
                } items-center justify-center rounded-(--radius-sm) bg-transparent hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
                trigger={<Icon name="more" size="xs" tone="muted" />}
              />
            </If>
          </View>
        </View>

        <If
          when={currentCard() !== undefined}
          else={(
            <View class="rounded-(--radius-lg) border border-border-subtle bg-card px-3 py-2.5">
              <Text class="text-[13px] font-medium leading-5 text-muted-foreground">暂无工作区</Text>
            </View>
          )}
        >
          <View>
            <View
              class={
                cards().length > 1
                  ? "rounded-(--radius-xl) border border-border bg-card p-3.5"
                  : "rounded-(--radius-lg) border border-border-subtle bg-card px-3 py-2.5"
              }
              style={cards().length > 1 ? { boxShadow: cardShadow() } : undefined}
            >
              <View class="flex-row items-center justify-between gap-1.5">
                <Text
                  class="min-w-0 flex-1 text-[14px] font-semibold leading-5 text-foreground"
                  style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                >
                  {currentCard()!.title}
                </Text>
                <If when={cards().length > 1}>
                  <View class="shrink-0 flex-row items-center gap-0.5">
                    <BaseButton
                      onPress={() => stepCarouselCard(-1)}
                      accessibilityLabel="上一个工作区"
                      class={`group ${props.compact ? "size-9 min-h-9" : "size-8 min-h-8"} items-center justify-center rounded-(--radius-sm) hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
                    >
                      <Icon name="chevron-left" size="md" tone="inherit" />
                    </BaseButton>
                    <Text class={`${textClasses.stat} text-dim-foreground`}>
                      {currentCard()!.indexLabel}
                    </Text>
                    <BaseButton
                      onPress={() => stepCarouselCard(1)}
                      accessibilityLabel="下一个工作区"
                      class={`${props.compact ? "size-9 min-h-9" : "size-8 min-h-8"} items-center justify-center rounded-(--radius-sm) hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
                    >
                      <Icon name="chevron-right" size="xs" tone="muted" />
                    </BaseButton>
                  </View>
                </If>
              </View>

              <View class={`flex-row items-center justify-between gap-2 ${cards().length > 1 ? "pt-2" : "pt-1"}`}>
                <View class="min-w-0 flex-1 flex-row items-center gap-1.5">
                  <If when={currentCard()!.attention !== "idle"}>
                    <View class={`size-1.5 shrink-0 rounded-full ${attentionDotClass(currentCard()!.attention)}`} />
                  </If>
                  <Text class="shrink-0 text-[12px] leading-4 tabular-nums text-muted-foreground" style={{ numberOfLines: 1 }}>
                    {currentCard()!.subtitle}
                  </Text>
                  <If when={cardDiffLabels() !== undefined}>
                    <View class="shrink-0 flex-row items-center gap-1 rounded-(--radius-sm) bg-surface-soft px-1.5 py-0.5">
                      <If when={cardDiffLabels()?.addedLabel !== undefined}>
                        <Text class={`${textClasses.stat} text-muted-foreground`}>
                          {cardDiffLabels()!.addedLabel}
                        </Text>
                      </If>
                      <If when={cardDiffLabels()?.removedLabel !== undefined}>
                        <Text class={`${textClasses.stat} text-danger-foreground`}>
                          {cardDiffLabels()!.removedLabel}
                        </Text>
                      </If>
                    </View>
                  </If>
                </View>
                <View class="shrink-0 flex-row items-center gap-0.5">
                  <If when={currentCard()!.kind === "project" && currentCard()!.projectId !== undefined}>
                    <BaseButton
                      ref={(el) => { projectSettingsBtnRef = el; }}
                      disabled={connectionState() !== "online"}
                      onPress={() => {
                        captureFocusReturn("project", projectSettingsBtnRef);
                        openProjectDialog(currentCard()!.projectId);
                      }}
                      accessibilityLabel={`编辑项目 ${currentCard()!.title}`}
                      tooltip="项目设置"
                      class={`${props.compact ? "size-9 min-h-9" : "size-8 min-h-8"} items-center justify-center rounded-(--radius-sm) hover:bg-surface-hover ${motionClasses.color} ${focusRingClass} disabled:opacity-40`}
                    >
                      <Icon name="settings" size="xs" tone="muted" />
                    </BaseButton>
                  </If>
                  <BaseButton
                    ref={(el) => { workspaceNewThreadBtnRef = el; }}
                    disabled={isBusy("create") || connectionState() !== "online"}
                    onPress={() => {
                      captureFocusReturn("new-thread", workspaceNewThreadBtnRef);
                      openNewThreadDialog(currentCard()!.workspacePath, currentCard()!.projectId);
                    }}
                    accessibilityLabel={`在 ${currentCard()!.title} 新建线程`}
                    tooltip="在此工作区新建线程"
                    class={`${props.compact ? "size-9 min-h-9" : "size-8 min-h-8"} items-center justify-center rounded-(--radius-sm) hover:bg-surface-hover ${motionClasses.color} ${focusRingClass} disabled:opacity-40`}
                  >
                    <Icon name="plus" size="xs" tone="muted" />
                  </BaseButton>
                </View>
              </View>
            </View>

            <If when={cards().length > 1}>
              <View>
                {/* 叠层卡片中性底边 */}
                <View class="mx-2 h-1.5 rounded-b-(--radius-lg) border-x border-b border-border bg-surface-soft" />
                <View class="mx-4 h-1 rounded-b-(--radius-lg) border-x border-b border-border-subtle bg-sidebar" />

                {/* 可点击分页圆点 */}
                <View class="flex-row items-center justify-center gap-0.5 pt-2">
                  <Each of={dotWindow()} key={(card) => card.key}>
                    {(card) => {
                      const isActive = () => currentCard()?.key === card().key;
                      return (
                        <BaseButton
                          selected={isActive()}
                          onPress={() => setActiveCarouselCardKey(card().key)}
                          accessibilityLabel={`切换到工作区 ${card().title} (${card().indexLabel})`}
                          class={`${props.compact ? "size-9 min-h-9" : "size-8 min-h-8"} items-center justify-center rounded-full hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
                        >
                          <View
                            class={`size-1.5 rounded-full ${
                              isActive() ? "bg-foreground" : "bg-muted-foreground/35"
                            }`}
                          />
                        </BaseButton>
                      );
                    }}
                  </Each>
                </View>
              </View>
            </If>
          </View>
        </If>
      </View>

      {/* 行内快速筛选（搜索 + 全部/待处理/草稿） */}
      <View class="shrink-0 gap-1.5 px-3 pb-2.5">
        <View
          class={`flex-row items-center gap-1.5 rounded-(--radius) border border-border-subtle ${
            isDark() ? "bg-surface-inset" : "bg-background"
          } px-2.5 ${props.compact ? "min-h-9" : "min-h-8"}`}
        >
          <Icon name="search" size="xs" tone="muted" />
          <Input
            value={filterQuery()}
            onChange={(event) => filterQuery.set(event.value)}
            placeholder="筛选线程…"
            accessibilityLabel={ARIA_LABELS.sidebarFilterInput}
            class="min-w-0 flex-1 bg-transparent text-[12px] leading-4 text-foreground placeholder:text-dim-foreground"
          />
          <If when={filterQuery().trim().length > 0}>
            <BaseButton
              onPress={() => filterQuery.set("")}
              accessibilityLabel="清空线程搜索"
              class={`size-6 items-center justify-center rounded-(--radius-sm) hover:bg-surface-hover ${focusRingClass}`}
            >
              <Icon name="close" size="xs" tone="muted" />
            </BaseButton>
          </If>
        </View>

        <ToggleGroup
          accessibilityLabel="线程筛选"
          class="flex-row items-center gap-1 rounded-(--radius-lg) border border-border-subtle/70 bg-surface-inset p-1"
        >
          <Toggle
            pressed={filterMode() === "all"}
            onChange={(event) => {
              if (event.pressed || filterMode() !== "all") filterMode.set("all");
            }}
            accessibilityLabel={ARIA_LABELS.sidebarFilterAll}
            class={`flex-1 items-center justify-center rounded-(--radius) px-1.5 ${
              props.compact ? "min-h-9" : "min-h-8"
            } ${motionClasses.color} ${focusRingClass} ${activeSegmentClass(filterMode() === "all")}`}
            style={filterMode() === "all" ? { boxShadow: subtleShadow() } : undefined}
          >
            <Text
              class={`text-[12px] leading-4 ${
                filterMode() === "all" ? "font-semibold text-foreground" : "font-medium text-muted-foreground"
              }`}
            >
              全部
            </Text>
          </Toggle>
          <Toggle
            pressed={filterMode() === "pending"}
            onChange={(event) => {
              if (event.pressed || filterMode() !== "pending") filterMode.set("pending");
            }}
            accessibilityLabel={ARIA_LABELS.sidebarFilterPending}
            class={`flex-1 flex-row items-center justify-center gap-1 rounded-(--radius) px-1.5 ${
              props.compact ? "min-h-9" : "min-h-8"
            } ${motionClasses.color} ${focusRingClass} ${activeSegmentClass(filterMode() === "pending")}`}
            style={filterMode() === "pending" ? { boxShadow: subtleShadow() } : undefined}
          >
            <Text
              class={`text-[12px] leading-4 ${
                filterMode() === "pending" ? "font-semibold text-foreground" : "font-medium text-muted-foreground"
              }`}
            >
              待处理
            </Text>
            <If when={filteredGroups().pendingCount > 0}>
              <Text class={`${textClasses.stat} text-dim-foreground`}>
                {filteredGroups().pendingCount}
              </Text>
            </If>
          </Toggle>
          <Toggle
            pressed={filterMode() === "draft"}
            onChange={(event) => {
              if (event.pressed || filterMode() !== "draft") filterMode.set("draft");
            }}
            accessibilityLabel={ARIA_LABELS.sidebarFilterDraft}
            class={`flex-1 flex-row items-center justify-center gap-1 rounded-(--radius) px-1.5 ${
              props.compact ? "min-h-9" : "min-h-8"
            } ${motionClasses.color} ${focusRingClass} ${activeSegmentClass(filterMode() === "draft")}`}
            style={filterMode() === "draft" ? { boxShadow: subtleShadow() } : undefined}
          >
            <Text
              class={`text-[12px] leading-4 ${
                filterMode() === "draft" ? "font-semibold text-foreground" : "font-medium text-muted-foreground"
              }`}
            >
              草稿
            </Text>
            <If when={filteredGroups().draftCount > 0}>
              <Text class={`${textClasses.stat} text-dim-foreground`}>
                {filteredGroups().draftCount}
              </Text>
            </If>
          </Toggle>
        </ToggleGroup>
      </View>

      {/* 平铺单行 3 段线程列表 */}
      <Scroll class="min-h-0 flex-1" contentClass="gap-3 px-3 pb-4">
        <If when={filteredGroups().active.length > 0}>
          <View class="gap-0.5">
            <Text class="px-2 py-0.5 text-[12px] font-medium leading-4 text-muted-foreground">进行中</Text>
            <Each of={filteredGroups().active} key={(session) => session.id}>
              {(session) => (
                <ThreadRow
                  session={session()}
                  compact={props.compact}
                  cardWorkspacePath={currentCard()?.workspacePath}
                />
              )}
            </Each>
          </View>
        </If>

        <If when={filteredGroups().recent.length > 0}>
          <View class="gap-0.5">
            <Text class="px-2 py-0.5 text-[12px] font-medium leading-4 text-muted-foreground">过去 7 天</Text>
            <Each of={filteredGroups().recent} key={(session) => session.id}>
              {(session) => (
                <ThreadRow
                  session={session()}
                  compact={props.compact}
                  cardWorkspacePath={currentCard()?.workspacePath}
                />
              )}
            </Each>
          </View>
        </If>

        <If when={filteredGroups().older.length > 0}>
          <View class="gap-0.5">
            <Disclosure
              open={olderExpanded() || filteredGroups().isFiltered}
              onToggle={() => olderExpanded.update((v) => !v)}
              accessibilityLabel={`切换以往的对话 (${filteredGroups().older.length})`}
              triggerClass={`w-full flex-row items-center justify-between gap-2 rounded-(--radius) px-2 py-1 ${
                isRegular() ? "min-h-8" : "min-h-9"
              } hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
              content={(
                <View class="gap-0.5">
                  <Each of={filteredGroups().older} key={(session) => session.id}>
                    {(session) => (
                      <ThreadRow
                        session={session()}
                        compact={props.compact}
                        cardWorkspacePath={currentCard()?.workspacePath}
                      />
                    )}
                  </Each>
                </View>
              )}
            >
              <View class="min-w-0 flex-1 flex-row items-center gap-1.5">
                <Icon
                  name={olderExpanded() || filteredGroups().isFiltered ? "chevron-down" : "chevron-right"}
                  size="xs"
                  tone="muted"
                />
                <Text class="text-[12px] font-medium leading-4 text-muted-foreground">以往的对话</Text>
              </View>
              <Text class={`shrink-0 ${textClasses.stat} text-dim-foreground`}>
                {filteredGroups().older.length}
              </Text>
            </Disclosure>
          </View>
        </If>

        <If when={standalonePanes().length > 0 && !filteredGroups().isFiltered}>
          <View class="gap-0.5">
            <Text class="px-2 py-0.5 text-[12px] font-medium leading-4 text-muted-foreground">独立终端</Text>
            <Each of={standalonePanes()} key={(pane) => pane.id}>
              {(pane) => (
                <View class="group relative flex-row items-center gap-1 rounded-(--radius) hover:bg-surface-hover">
                  <BaseButton
                    onPress={() => {
                      focusPane(pane().id, "terminal");
                      if (props.compact) sidebarOpen.set(false);
                    }}
                    accessibilityLabel={`聚焦终端 ${pane().title}`}
                    class={`min-w-0 flex-1 flex-row items-center gap-2 rounded-(--radius) px-2 py-1 ${
                      isRegular() ? "min-h-8" : "min-h-9"
                    } ${focusRingClass}`}
                  >
                    <View class={`size-1.5 shrink-0 rounded-full ${attentionDotClass(pane().state)}`} />
                    <Text class="min-w-0 flex-1 text-[13px] leading-5 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                      {pane().title}
                    </Text>
                    <Text class={`shrink-0 ${textClasses.stat} text-dim-foreground`}>
                      {workspaceDisplayName(pane().cwd)}
                    </Text>
                  </BaseButton>
                  <View class={isRegular() ? `shrink-0 pr-1 ${intentRevealClass}` : "shrink-0 pr-1"}>
                    <Button
                      variant="ghost"
                      size="icon"
                      class={isRegular() ? "size-8 min-h-8" : "size-9 min-h-9"}
                      onPress={() => void closePane(pane().id)}
                      accessibilityLabel={`关闭终端 ${pane().title}`}
                    >
                      <Icon name="close" size="xs" tone="muted" />
                    </Button>
                  </View>
                </View>
              )}
            </Each>
          </View>
        </If>

        <If when={filteredGroups().totalCount === 0 && (filteredGroups().isFiltered || standalonePanes().length === 0)}>
          <View class="items-start gap-2 px-2 py-3">
            <Text class="text-[12px] leading-4 text-dim-foreground">
              {filteredGroups().isFiltered ? "无匹配线程" : "当前工作区暂无线程"}
            </Text>
            <If
              when={filteredGroups().isFiltered}
              else={(
                <Button
                  ref={(el) => { emptyNewThreadBtnRef = el; }}
                  variant="ghost"
                  size="xs"
                  icon="plus"
                  label="新建线程"
                  class={props.compact ? "min-h-9" : "min-h-8"}
                  disabled={isBusy("create") || connectionState() !== "online"}
                  onPress={() => {
                    captureFocusReturn("new-thread", emptyNewThreadBtnRef);
                    openNewThreadDialog(currentCard()?.workspacePath, currentCard()?.projectId);
                  }}
                />
              )}
            >
              <Button
                variant="ghost"
                size="xs"
                label="清除筛选"
                class={props.compact ? "min-h-9" : "min-h-8"}
                onPress={clearFilters}
              />
            </If>
          </View>
        </If>
      </Scroll>

      {/* 极简底栏：连接状态（离线支持一键重连） + 设置入口 */}
      <View class="shrink-0 flex-row items-center justify-between gap-2 px-3 py-2">
        <BaseButton
          ref={(el) => { statusBarBtnRef = el; }}
          onPress={() => {
            if (connectionState() !== "online") {
              void reconnectNow();
              return;
            }
            if (fleetCounts().blocked > 0) {
              captureFocusReturn("pending-board", statusBarBtnRef);
              openPendingBoard();
            } else {
              captureFocusReturn("command-palette", statusBarBtnRef);
              commandPaletteOpen.set(true);
            }
          }}
          accessibilityLabel={
            connectionState() !== "online"
              ? ARIA_LABELS.reconnectNow
              : `连接状态：${connectionSummary()}`
          }
          class={`min-w-0 flex-1 flex-row items-center gap-2 rounded-(--radius) px-2 py-1 ${
            props.compact ? "min-h-9" : "min-h-8"
          } hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
        >
          <View class={`size-2 shrink-0 rounded-full ${connectionDotClass()}`} />
          <Text
            class={`text-[12px] leading-4 ${
              connectionState() !== "online" ? "font-medium text-foreground" : "text-muted-foreground"
            }`}
            style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
          >
            {connectionSummary()}
          </Text>
        </BaseButton>
        <Button
          ref={(el) => {
            if (!props.compact) registerFocusTarget("settings", el);
          }}
          variant="ghost"
          size="xs"
          icon="settings"
          label="设置"
          class={props.compact ? "min-h-9 px-2.5" : "min-h-8 px-2"}
          onPress={() => {
            if (props.compact) sidebarOpen.set(false);
            openSettings();
          }}
          accessibilityLabel="打开系统设置"
        />
      </View>
    </View>
  );
}
