import { horizontalSizeClass, Scroll, signal, Text, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { attentionDotClass, workspaceDisplayName } from "../fleet";
import type { SessionSummary } from "../protocol";
import { closePane, focusPane, setStageMode, stageMode, standalonePanes } from "../pty-store";
import { gitThreadSummaries } from "../review-store";
import { formatSidebarTime, getCarouselDotWindow, type WorkspaceCard } from "../sidebar-model";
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
  fleetCounts,
  forkSession,
  inboxEntries,
  isBotSessionActive,
  isBusy,
  isDispatcherSession,
  isPtyThread,
  isSessionPinned,
  jumpToNextBlocked,
  manualRefresh,
  navigateBack,
  navigateForward,
  openBotSession,
  openNewThreadDialog,
  openProjectDialog,
  openReview,
  openSettings,
  pendingBoardOpen,
  pendingSuggestions,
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
  snoozeSession,
  socketState,
  stepCarouselCard,
  threadMetaFor,
  togglePinSession,
  toggleShowArchivedSessions,
  visibleSessions,
  workspaceBrowserOpen,
  workspaceCards,
} from "../store";
import { focusRingClass, intentRevealClass, motionClasses } from "../theme";
import { Button, CascadeMenu, type CascadeMenuItem, Icon, RowContextMenu } from "../ui";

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

function ThreadRow(props: { session: SessionSummary; compact?: boolean }) {
  const selected = () => activeSessionId() === props.session.id;
  const attention = () => attentionFor(props.session);
  const isRegular = () => !props.compact && horizontalSizeClass() === "regular";
  const gitStats = () => {
    const meta = threadMetaFor(props.session.id);
    if (meta?.isolation === "scratch") return undefined;
    const key = meta?.worktreePath || props.session.workspace;
    return key ? gitThreadSummaries()[key] : undefined;
  };
  const titleText = () => props.session.title || "未命名线程";

  return (
    <RowContextMenu
      items={sessionMenuItems(props.session)}
      trigger={(
        <View
          class={`group relative flex-row items-center gap-1 rounded-(--radius) ${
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
            <Text
              class={`min-w-0 flex-1 text-[13px] leading-5 ${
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
            <View
              class={`shrink-0 flex-row items-center gap-1.5 ${
                isRegular()
                  ? "group-hover:opacity-0 group-focus-within:opacity-0 transition-opacity duration-150 motion-reduce:transition-none"
                  : ""
              }`}
            >
              <If when={(gitStats()?.added ?? 0) > 0 || (gitStats()?.removed ?? 0) > 0}>
                <View class="shrink-0 flex-row items-center gap-1">
                  <Text class="font-mono text-[10px] leading-4 text-muted-foreground">+{gitStats()!.added}</Text>
                  <Text class="font-mono text-[10px] leading-4 text-danger-foreground">-{gitStats()!.removed}</Text>
                </View>
              </If>
              <Text class="shrink-0 font-mono text-[11px] leading-4 text-dim-foreground">
                {formatSidebarTime(props.session.updatedAt)}
              </Text>
            </View>
          </BaseButton>
          <View
            class={
              isRegular()
                ? `absolute right-1 ${intentRevealClass}`
                : "shrink-0 pr-1 flex-row items-center"
            }
          >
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
  if (connectionState() !== "online") return "离线";
  if (socketState() !== "live") return "重连中";
  const counts = fleetCounts();
  if (counts.blocked > 0) return `在线 · ${counts.blocked} 待处理`;
  if (counts.working > 0) return `在线 · ${counts.working} 运行中`;
  return "在线";
}

type SidebarMode = "workbench" | "terminal" | "dispatcher";

export function Sidebar(props: { compact?: boolean }) {
  const olderExpanded = signal(false);
  const canMultiWorkspace = () => connectInfo()?.restrictWorkspace === false;
  const isRegular = () => !props.compact && horizontalSizeClass() === "regular";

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

  const openPendingBoard = () => {
    if (pendingSuggestions().length > 0) {
      pendingBoardOpen.set(true);
      if (props.compact) sidebarOpen.set(false);
      return;
    }
    if (jumpToNextBlocked()) {
      if (props.compact) sidebarOpen.set(false);
      return;
    }
    const entries = inboxEntries();
    if (entries.length > 0) {
      void selectSession(entries[0]!.session.id);
      if (props.compact) sidebarOpen.set(false);
      return;
    }
    if (connectionState() === "online") {
      void openBotSession();
    } else {
      openReview("agents");
    }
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

  const groups = () => sidebarThreadGroups();
  const cards = () => workspaceCards();
  const currentCard = () => activeCarouselCard();
  const dotWindow = () => {
    const all = cards();
    const current = currentCard();
    return getCarouselDotWindow(all, current?.index ?? 0, 9);
  };

  return (
    <View
      class={props.compact ? "h-full w-[84%] max-w-[300px] border-r border-border-subtle bg-sidebar" : "h-full w-full bg-sidebar"}
      role="navigation"
      accessibilityLabel="工作区与会话导航"
    >
      {/* 44px 极简顶部图标栏 */}
      <View class="h-11 shrink-0 flex-row items-center justify-between gap-1 px-2">
        <View class="flex-row items-center gap-0.5">
          <Button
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
            <Icon name="panel-left" size="md" tone="inherit" />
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
            <Icon name="chevron-left" size="md" tone="inherit" />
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
            variant="ghost"
            size="icon"
            class={props.compact ? "size-9 min-h-9" : "size-8 min-h-8"}
            onPress={() => commandPaletteOpen.set(true)}
            accessibilityLabel="打开命令面板"
            tooltip="搜索与命令 (⌘K)"
          >
            <Icon name="search" size="sm" tone="muted" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            class={props.compact ? "size-9 min-h-9" : "size-8 min-h-8"}
            busy={isBusy("create")}
            disabled={isBusy("create")}
            onPress={() => openNewThreadDialog()}
            accessibilityLabel="新建线程"
            tooltip="新建线程 (⌘N)"
          >
            <Icon name="plus" size="sm" tone={isBusy("create") ? "disabled" : "muted"} />
          </Button>
        </View>
      </View>

      {/* 节点头 + 单行 3 态模式切换 + 单行待处理/看板入口 */}
      <View class="shrink-0 gap-1 px-2 pb-2">
        <View class="flex-row items-center justify-between gap-2 px-1">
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

        <View class="w-full flex-row items-center gap-1" role="tablist" accessibilityLabel="主舞台模式切换">
          <BaseButton
            role="tab"
            selected={activeMode() === "workbench"}
            onPress={switchToWorkbench}
            accessibilityLabel="工作台模式"
            class={`min-w-0 flex-row items-center justify-center gap-1 rounded-(--radius) px-1 py-1 ${
              props.compact ? "min-h-9" : "min-h-8"
            } ${motionClasses.color} ${focusRingClass} ${
              activeMode() === "workbench"
                ? "bg-surface-raised"
                : "bg-transparent hover:bg-surface-hover"
            }`}
          >
            <Icon name="sparkles" size="xs" tone={activeMode() === "workbench" ? "default" : "muted"} />
            <Text
              class={`text-[11.5px] leading-4 ${
                activeMode() === "workbench" ? "font-semibold text-foreground" : "font-medium text-muted-foreground"
              }`}
              style={{ numberOfLines: 1 }}
            >
              工作台
            </Text>
          </BaseButton>

          <BaseButton
            role="tab"
            selected={activeMode() === "terminal"}
            onPress={switchToTerminal}
            accessibilityLabel="终端模式"
            class={`min-w-0 flex-row items-center justify-center gap-1 rounded-(--radius) px-1 py-1 ${
              props.compact ? "min-h-9" : "min-h-8"
            } ${motionClasses.color} ${focusRingClass} ${
              activeMode() === "terminal"
                ? "bg-surface-raised"
                : "bg-transparent hover:bg-surface-hover"
            }`}
          >
            <Icon name="terminal" size="xs" tone={activeMode() === "terminal" ? "default" : "muted"} />
            <Text
              class={`text-[11.5px] leading-4 ${
                activeMode() === "terminal" ? "font-semibold text-foreground" : "font-medium text-muted-foreground"
              }`}
              style={{ numberOfLines: 1 }}
            >
              终端
            </Text>
          </BaseButton>

          <BaseButton
            role="tab"
            selected={activeMode() === "dispatcher"}
            disabled={botOpening() || connectionState() !== "online"}
            onPress={switchToDispatcher}
            accessibilityLabel="调度中心模式"
            class={`min-w-0 flex-row items-center justify-center gap-1 rounded-(--radius) px-1 py-1 ${
              props.compact ? "min-h-9" : "min-h-8"
            } ${motionClasses.color} ${focusRingClass} ${
              activeMode() === "dispatcher"
                ? "bg-surface-raised"
                : "bg-transparent hover:bg-surface-hover"
            } disabled:opacity-50`}
          >
            <View class="relative shrink-0">
              <Icon name="bot" size="xs" tone={activeMode() === "dispatcher" ? "default" : "muted"} />
              <If when={botCounts().blocked > 0 || botCounts().working > 0}>
                <View class={`absolute -right-0.5 -top-0.5 size-1.5 rounded-full ${botCounts().blocked > 0 ? "bg-danger" : "bg-primary"}`} />
              </If>
            </View>
            <Text
              class={`text-[11.5px] leading-4 ${
                activeMode() === "dispatcher" ? "font-semibold text-foreground" : "font-medium text-muted-foreground"
              }`}
              style={{ numberOfLines: 1 }}
            >
              调度中心
            </Text>
          </BaseButton>
        </View>

        <BaseButton
          onPress={openPendingBoard}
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
              <Text class="font-mono text-[11px] leading-4 text-muted-foreground">
                {fleetCounts().total}
              </Text>
            </View>
          </If>
        </BaseButton>
      </View>

      {/* 工作区叠层卡片轮播 */}
      <View class="shrink-0 px-3 pb-3">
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
            <View class="rounded-(--radius-lg) border border-border bg-card px-3 py-2.5">
              <Text class="text-[13px] font-medium leading-5 text-muted-foreground">暂无工作区</Text>
            </View>
          )}
        >
          <View>
            <View class="rounded-(--radius-lg) border border-border bg-card px-3 py-2.5">
              <View class="flex-row items-center justify-between gap-1.5">
                <Text
                  class="min-w-0 flex-1 text-[14px] font-semibold leading-5 text-foreground"
                  style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                >
                  {currentCard()!.title}
                </Text>
                <View class="shrink-0 flex-row items-center gap-0.5">
                  <If when={cards().length > 1}>
                    <BaseButton
                      onPress={() => stepCarouselCard(-1)}
                      accessibilityLabel="上一个工作区"
                      class={`group ${props.compact ? "size-9 min-h-9" : "size-8 min-h-8"} items-center justify-center rounded-(--radius-sm) hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
                    >
                      <Icon name="chevron-left" size="md" tone="inherit" />
                    </BaseButton>
                  </If>
                  <Text class="font-mono text-[11px] leading-4 text-dim-foreground">
                    {currentCard()!.indexLabel}
                  </Text>
                  <If when={cards().length > 1}>
                    <BaseButton
                      onPress={() => stepCarouselCard(1)}
                      accessibilityLabel="下一个工作区"
                      class={`${props.compact ? "size-9 min-h-9" : "size-8 min-h-8"} items-center justify-center rounded-(--radius-sm) hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
                    >
                      <Icon name="chevron-right" size="xs" tone="muted" />
                    </BaseButton>
                  </If>
                </View>
              </View>

              <View class="flex-row items-center justify-between gap-2 pt-1.5">
                <View class="min-w-0 flex-1 flex-row items-center gap-1.5">
                  <If when={currentCard()!.attention !== "idle"}>
                    <View class={`size-1.5 shrink-0 rounded-full ${attentionDotClass(currentCard()!.attention)}`} />
                  </If>
                  <Text class="text-[12px] leading-4 text-muted-foreground" style={{ numberOfLines: 1 }}>
                    {currentCard()!.subtitle}
                  </Text>
                </View>
                <View class="shrink-0 flex-row items-center gap-0.5">
                  <If when={currentCard()!.kind === "project" && currentCard()!.projectId !== undefined}>
                    <BaseButton
                      disabled={connectionState() !== "online"}
                      onPress={() => openProjectDialog(currentCard()!.projectId)}
                      accessibilityLabel={`编辑项目 ${currentCard()!.title}`}
                      tooltip="项目设置"
                      class={`${props.compact ? "size-9 min-h-9" : "size-8 min-h-8"} items-center justify-center rounded-(--radius-sm) hover:bg-surface-hover ${motionClasses.color} ${focusRingClass} disabled:opacity-40`}
                    >
                      <Icon name="settings" size="xs" tone="muted" />
                    </BaseButton>
                  </If>
                  <BaseButton
                    disabled={isBusy("create") || connectionState() !== "online"}
                    onPress={() => openNewThreadDialog(currentCard()!.workspacePath, currentCard()!.projectId)}
                    accessibilityLabel={`在 ${currentCard()!.title} 新建线程`}
                    tooltip="在此工作区新建线程"
                    class={`${props.compact ? "size-9 min-h-9" : "size-8 min-h-8"} items-center justify-center rounded-(--radius-sm) hover:bg-surface-hover ${motionClasses.color} ${focusRingClass} disabled:opacity-40`}
                  >
                    <Icon name="plus" size="xs" tone="muted" />
                  </BaseButton>
                </View>
              </View>
            </View>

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

      {/* 平铺单行 3 段线程列表 */}
      <Scroll class="min-h-0 flex-1" contentClass="gap-3 px-2 pb-4">
        <If when={groups().active.length > 0}>
          <View class="gap-0.5">
            <Text class="px-2 py-0.5 text-[12px] font-medium leading-4 text-muted-foreground">进行中</Text>
            <Each of={groups().active} key={(session) => session.id}>
              {(session) => <ThreadRow session={session()} compact={props.compact} />}
            </Each>
          </View>
        </If>

        <If when={groups().recent.length > 0}>
          <View class="gap-0.5">
            <Text class="px-2 py-0.5 text-[12px] font-medium leading-4 text-muted-foreground">过去 7 天</Text>
            <Each of={groups().recent} key={(session) => session.id}>
              {(session) => <ThreadRow session={session()} compact={props.compact} />}
            </Each>
          </View>
        </If>

        <If when={groups().older.length > 0}>
          <View class="gap-0.5">
            <BaseButton
              onPress={() => olderExpanded.update((v) => !v)}
              accessibilityLabel={`切换以往的对话 (${groups().older.length})`}
              class={`w-full flex-row items-center justify-between gap-2 rounded-(--radius) px-2 py-1 ${
                isRegular() ? "min-h-8" : "min-h-9"
              } hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
            >
              <View class="min-w-0 flex-1 flex-row items-center gap-1.5">
                <Icon name={olderExpanded() ? "chevron-down" : "chevron-right"} size="xs" tone="muted" />
                <Text class="text-[12px] font-medium leading-4 text-muted-foreground">以往的对话</Text>
              </View>
              <Text class="shrink-0 font-mono text-[11px] leading-4 text-dim-foreground">
                {groups().older.length}
              </Text>
            </BaseButton>
            <If when={olderExpanded()}>
              <View class="gap-0.5">
                <Each of={groups().older} key={(session) => session.id}>
                  {(session) => <ThreadRow session={session()} compact={props.compact} />}
                </Each>
              </View>
            </If>
          </View>
        </If>

        <If when={standalonePanes().length > 0}>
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
                    <Text class="shrink-0 font-mono text-[10px] leading-4 text-dim-foreground">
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

        <If when={groups().totalCount === 0 && standalonePanes().length === 0}>
          <View class="items-start gap-2 px-2 py-3">
            <Text class="text-[12px] leading-4 text-dim-foreground">当前工作区暂无线程</Text>
            <Button
              variant="ghost"
              size="xs"
              icon="plus"
              label="新建线程"
              class={props.compact ? "min-h-9" : "min-h-8"}
              disabled={isBusy("create") || connectionState() !== "online"}
              onPress={() => openNewThreadDialog(currentCard()?.workspacePath, currentCard()?.projectId)}
            />
          </View>
        </If>
      </Scroll>

      {/* 极简底栏：连接状态 + 设置入口 */}
      <View class="shrink-0 flex-row items-center justify-between gap-2 px-3 py-2">
        <BaseButton
          onPress={() => {
            if (fleetCounts().blocked > 0) void jumpToNextBlocked();
            else commandPaletteOpen.set(true);
          }}
          accessibilityLabel={`连接状态：${connectionSummary()}`}
          class={`min-w-0 flex-1 flex-row items-center gap-2 rounded-(--radius) px-2 py-1 ${
            props.compact ? "min-h-9" : "min-h-8"
          } hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
        >
          <View class={`size-2 shrink-0 rounded-full ${connectionDotClass()}`} />
          <Text class="text-[12px] leading-4 text-muted-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
            {connectionSummary()}
          </Text>
        </BaseButton>
        <Button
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
