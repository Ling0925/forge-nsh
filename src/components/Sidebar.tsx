import { horizontalSizeClass, Scroll, signal, Text, View } from "nsh";
import { Button as BaseButton, Input } from "nsh/base";
import { attentionDotClass, type ProjectGroup, workspaceDisplayName, type WorkspaceGroup } from "../fleet";
import { formatTime, oneLine, statusLabel } from "../format";
import type { SessionSummary } from "../protocol";
import { closePane, focusPane, standalonePanes } from "../pty-store";
import { gitThreadSummaries } from "../review-store";
import {
  activeSessionId,
  archiveSession,
  attentionFor,
  botCounts,
  botOpening,
  botSummary,
  commandPaletteOpen,
  connectInfo,
  connectionState,
  decideOutbox,
  decideSuggestion,
  fleetCounts,
  forkSession,
  inboxEntries,
  type InboxSessionEntry,
  isBotSessionActive,
  isBusy,
  isProjectCollapsed,
  isPtyThread,
  isSessionPinned,
  isWorkspaceCollapsed,
  jumpToNextBlocked,
  openBotSession,
  openNewThreadDialog,
  openProjectDialog,
  openReview,
  openSettings,
  pendingOutbox,
  pendingSuggestions,
  pinnedSessions,
  projectById,
  projectGroups,
  removeWorktreeForThread,
  renameTargetSessionId,
  scratchSessions,
  selectSession,
  settleAllDone,
  settleSession,
  showArchivedSessions,
  sidebarOpen,
  snoozeSession,
  socketState,
  superAgentBusy,
  threadMetaFor,
  togglePinSession,
  toggleProjectCollapsed,
  toggleWorkspaceCollapsed,
  workspaceBrowserOpen,
  workspaceGroups,
} from "../store";
import { focusRingClass, intentRevealClass, motionClasses, textClasses } from "../theme";
import { Button, CascadeMenu, type CascadeMenuItem, Icon, Kbd, RowContextMenu } from "../ui";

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

function isolationTag(sessionId: string): string | undefined {
  const meta = threadMetaFor(sessionId);
  const parts: string[] = [];
  if (meta?.pinned) parts.push("置顶");
  if (meta?.kind === "pty") parts.push(meta.machine ? `hc:${meta.machine}` : (meta.preset || "终端"));
  if (meta?.isolation === "worktree") parts.push("工作树");
  else if (meta?.isolation === "scratch") parts.push("临时");
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

function InboxRow(props: { entry: InboxSessionEntry; compact?: boolean }) {
  const session = () => props.entry.session;
  const attention = () => props.entry.attention;
  const selected = () => activeSessionId() === session().id;
  const isRegular = () => !props.compact && horizontalSizeClass() === "regular";
  const canSettle = () => attention().state === "done" || attention().state === "blocked";

  return (
    <RowContextMenu
      items={sessionMenuItems(session())}
      trigger={(
        <View class="group relative flex-row items-center">
          <If when={selected()}>
            <View class="pointer-events-none absolute left-0.5 z-10 h-5 w-[2px] rounded-full bg-primary" />
          </If>
          <Button
            variant="nav"
            selected={selected()}
            onPress={() => void selectSession(session().id)}
            accessibilityLabel={`打开线程 ${session().title}`}
            class="pr-14"
          >
            <View class="min-w-0 flex-1 flex-row items-center gap-2">
              <View class={`size-2 shrink-0 rounded-full ${attentionDotClass(attention().state)}`} />
              <View class="min-w-0 flex-1 gap-0.5">
                <Text
                  class={`text-[13px] leading-5 ${selected() ? "font-semibold text-foreground" : "font-normal text-foreground"}`}
                  style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                >
                  {session().title || "未命名线程"}
                </Text>
                <Text class={textClasses.secondary} style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                  {attention().reason} · {projectById(session().projectId)?.name ?? (isolationTag(session().id) === "临时" ? "临时目录" : workspaceDisplayName(session().originWorkspace || session().workspace))} · {formatTime(session().updatedAt)}
                </Text>
              </View>
            </View>
          </Button>
          <View class={`absolute right-1 flex-row items-center gap-0.5 ${isRegular() ? intentRevealClass : ""}`}>
            <If when={canSettle()}>
              <Button
                variant="ghost"
                size="icon"
                class="size-7 min-h-7"
                onPress={() => settleSession(session().id)}
                accessibilityLabel={`标记已处理 ${session().title}`}
                tooltip="标记已处理"
              >
                <Icon name="check" size="xs" tone="muted" />
              </Button>
            </If>
            <CascadeMenu
              items={sessionMenuItems(session())}
              accessibilityLabel={`${session().title} 的更多操作`}
              triggerClass={`size-7 items-center justify-center rounded-(--radius) bg-transparent hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
              trigger={<Icon name="more" size="xs" tone="muted" />}
            />
          </View>
        </View>
      )}
    />
  );
}

function WorkspaceSessionRow(props: { session: SessionSummary; compact?: boolean }) {
  const selected = () => activeSessionId() === props.session.id;
  const attention = () => attentionFor(props.session);
  const isRegular = () => !props.compact && horizontalSizeClass() === "regular";
  const iso = () => isolationTag(props.session.id);
  const gitStats = () => {
    const meta = threadMetaFor(props.session.id);
    if (meta?.isolation === "scratch") return undefined;
    const key = meta?.worktreePath || props.session.workspace;
    return key ? gitThreadSummaries()[key] : undefined;
  };

  return (
    <RowContextMenu
      items={sessionMenuItems(props.session)}
      trigger={(
        <View class="group relative flex-row items-center">
          <If when={selected()}>
            <View class="pointer-events-none absolute left-0.5 z-10 h-4 w-[2px] rounded-full bg-primary" />
          </If>
          <Button
            variant="nav"
            selected={selected()}
            onPress={() => void selectSession(props.session.id)}
            accessibilityLabel={`Open thread ${props.session.title}`}
            class="pl-4 pr-3"
          >
            <View class="min-w-0 flex-1 flex-row items-center gap-2">
              <View class={`size-1.5 shrink-0 rounded-full ${attentionDotClass(attention().state)}`} />
              <View class="min-w-0 flex-1 gap-0.5">
                <View class="flex-row items-center gap-1.5">
                  <Text
                    class={`min-w-0 flex-1 text-[12px] leading-4 ${
                      props.session.archived
                        ? "font-normal text-muted-foreground"
                        : selected()
                          ? "font-semibold text-foreground"
                          : "font-normal text-foreground"
                    }`}
                    style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                  >
                    {props.session.title || "Untitled thread"}
                  </Text>
                  <View class={`shrink-0 flex-row items-center gap-1.5 ${isRegular() ? "group-hover:opacity-0 group-focus-within:opacity-0 transition-opacity duration-150 motion-reduce:transition-none" : ""}`}>
                    <If when={(gitStats()?.added ?? 0) > 0 || (gitStats()?.removed ?? 0) > 0}>
                      <View class="shrink-0 flex-row items-center gap-1">
                        <Text class="font-mono text-[10px] leading-4 text-success-foreground">+{gitStats()!.added}</Text>
                        <Text class="font-mono text-[10px] leading-4 text-danger-foreground">-{gitStats()!.removed}</Text>
                      </View>
                    </If>
                    <If when={iso() !== undefined}>
                      <Text class="shrink-0 font-mono text-[10px] leading-4 text-muted-foreground">{iso()}</Text>
                    </If>
                  </View>
                </View>
                <Text class={textClasses.secondary} style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                  {props.session.agentProfileName ? `${props.session.agentProfileName} · ` : ""}
                  {statusLabel(props.session.status)} · {formatTime(props.session.updatedAt)}
                </Text>
              </View>
            </View>
          </Button>
          <View class={`absolute right-1 ${isRegular() ? intentRevealClass : ""}`}>
            <CascadeMenu
              items={sessionMenuItems(props.session)}
              accessibilityLabel={`Actions for ${props.session.title}`}
              trigger={<Icon name="more" size="xs" tone="muted" />}
            />
          </View>
        </View>
      )}
    />
  );
}

function ProjectSection(props: { group: ProjectGroup; compact?: boolean }) {
  const project = () => props.group.project;
  const collapsed = () => isProjectCollapsed(project().id);
  const activeCount = () => props.group.blockedCount + props.group.workingCount + props.group.doneCount;
  const extraCount = () => project().additionalFolders.length;
  const isRegular = () => !props.compact && horizontalSizeClass() === "regular";

  return (
    <View class="gap-0.5">
      <View class="group flex-row items-center justify-between gap-1 px-1">
        <BaseButton
          onPress={() => toggleProjectCollapsed(project().id)}
          accessibilityLabel={`Toggle project ${project().name}`}
          class={`min-w-0 flex-1 flex-row items-center gap-1.5 rounded-(--radius) px-1.5 py-1 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
        >
          <Icon name={collapsed() ? "chevron-right" : "chevron-down"} size="xs" tone="muted" />
          <Icon name="layers" size="xs" tone="accent" />
          <Text
            class="min-w-0 flex-1 text-[11.5px] font-semibold leading-4 text-foreground"
            style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
          >
            {project().name}
          </Text>
          <If when={extraCount() > 0}>
            <Text class="shrink-0 font-mono text-[10px] leading-4 text-primary">
              +{extraCount()}
            </Text>
          </If>
          <If when={props.group.attention !== "idle"}>
            <View class={`size-1.5 shrink-0 rounded-full ${attentionDotClass(props.group.attention)}`} />
          </If>
          <If when={activeCount() > 0}>
            <Text class="shrink-0 font-mono text-[10.5px] leading-4 text-muted-foreground">
              {activeCount()}
            </Text>
          </If>
        </BaseButton>
        <View class={`flex-row items-center gap-0.5 ${isRegular() ? intentRevealClass : ""}`}>
          <Button
            variant="ghost"
            size="icon"
            class="size-6 min-h-6"
            disabled={connectionState() !== "online"}
            onPress={() => openProjectDialog(project().id)}
            accessibilityLabel={`Edit project ${project().name}`}
            tooltip={`Project settings (${project().additionalFolders.length + 1} folders)`}
          >
            <Icon name="settings" size="xs" tone="muted" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            class="size-6 min-h-6"
            disabled={isBusy("create") || connectionState() !== "online"}
            onPress={() => openNewThreadDialog(project().primaryWorkspace, project().id)}
            accessibilityLabel={`New thread in project ${project().name}`}
            tooltip={`New thread in ${project().name}`}
          >
            <Icon name="plus" size="xs" tone="muted" />
          </Button>
        </View>
      </View>

      <If when={!collapsed()}>
        <View class="gap-0.5">
          <If
            when={props.group.sessions.length > 0}
            else={(
              <View class="flex-row items-center justify-between px-5 py-1">
                <Text class={textClasses.secondary}>
                  {workspaceDisplayName(project().primaryWorkspace)} · Isolated memory
                </Text>
              </View>
            )}
          >
            <Each of={props.group.sessions} key={(session) => session.id}>
              {(session) => <WorkspaceSessionRow session={session()} compact={props.compact} />}
            </Each>
          </If>
        </View>
      </If>
    </View>
  );
}

function WorkspaceSection(props: { group: WorkspaceGroup; compact?: boolean }) {
  const collapsed = () => isWorkspaceCollapsed(props.group.path);
  const activeCount = () => props.group.blockedCount + props.group.workingCount + props.group.doneCount;
  const isRegular = () => !props.compact && horizontalSizeClass() === "regular";

  return (
    <View class="gap-0.5">
      <View class="group flex-row items-center justify-between gap-1 px-1">
        <BaseButton
          onPress={() => toggleWorkspaceCollapsed(props.group.path)}
          accessibilityLabel={`Toggle workspace ${props.group.name}`}
          class={`min-w-0 flex-1 flex-row items-center gap-1.5 rounded-(--radius) px-1.5 py-1 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
        >
          <Icon name={collapsed() ? "chevron-right" : "chevron-down"} size="xs" tone="muted" />
          <Icon name="folder" size="xs" tone="muted" />
          <Text
            class="min-w-0 flex-1 text-[11.5px] font-semibold leading-4 text-foreground"
            style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
          >
            {props.group.name}
          </Text>
          <If when={props.group.attention !== "idle"}>
            <View class={`size-1.5 shrink-0 rounded-full ${attentionDotClass(props.group.attention)}`} />
          </If>
          <If when={activeCount() > 0}>
            <Text class="font-mono text-[10.5px] leading-4 text-muted-foreground">
              {activeCount()}
            </Text>
          </If>
        </BaseButton>
        <View class={isRegular() ? intentRevealClass : ""}>
          <Button
            variant="ghost"
            size="icon"
            class="size-6 min-h-6"
            disabled={isBusy("create") || connectionState() !== "online"}
            onPress={() => openNewThreadDialog(props.group.path)}
            accessibilityLabel={`New thread in ${props.group.name}`}
            tooltip={`New thread in ${props.group.name}`}
          >
            <Icon name="plus" size="xs" tone="muted" />
          </Button>
        </View>
      </View>

      <If when={!collapsed()}>
        <View class="gap-0.5">
          <If
            when={props.group.sessions.length > 0}
            else={(
              <View class="px-5 py-1.5">
                <Text class={textClasses.secondary}>No threads</Text>
              </View>
            )}
          >
            <Each of={props.group.sessions} key={(session) => session.id}>
              {(session) => <WorkspaceSessionRow session={session()} compact={props.compact} />}
            </Each>
          </If>
        </View>
      </If>
    </View>
  );
}

function connectionDotClass(): string {
  if (connectionState() !== "online") return "bg-danger";
  if (fleetCounts().blocked > 0) return "bg-warning";
  return socketState() === "live" ? "bg-success" : "bg-warning";
}

function connectionSummary(): string {
  if (connectionState() !== "online") return "Disconnected";
  if (socketState() !== "live") return "Reconnecting";
  const counts = fleetCounts();
  const parts: string[] = [];
  if (counts.blocked > 0) parts.push(`${counts.blocked} blocked`);
  if (counts.working > 0) parts.push(`${counts.working} working`);
  if (parts.length > 0) return parts.join(" · ");
  return "Live";
}

export function Sidebar(props: { compact?: boolean }) {
  const filterQuery = signal("");
  const canMultiWorkspace = () => connectInfo()?.restrictWorkspace === false;
  const queryText = () => filterQuery().trim().toLowerCase();

  const matchesSession = (session: SessionSummary): boolean => {
    const q = queryText();
    if (!q) return true;
    const meta = threadMetaFor(session.id);
    const project = projectById(session.projectId);
    const haystack = [
      session.title,
      session.model,
      session.agentProfileName,
      project?.name,
      project?.id,
      workspaceDisplayName(meta?.repoRoot || session.originWorkspace || session.workspace),
      meta?.branch,
      meta?.preset,
    ].filter(Boolean).join(" ").toLowerCase();
    return haystack.includes(q);
  };

  const filteredInbox = () => inboxEntries().filter((entry) => matchesSession(entry.session));
  const filteredPinned = () => pinnedSessions().filter(matchesSession);
  const filteredScratch = () => scratchSessions().filter(matchesSession);
  const filteredStandalonePanes = () => {
    const q = queryText();
    if (!q) return standalonePanes();
    return standalonePanes().filter((p) => `${p.title} ${p.command} ${p.reason}`.toLowerCase().includes(q));
  };
  const filteredProjectGroups = (): readonly ProjectGroup[] => {
    const q = queryText();
    if (!q) return projectGroups();
    return projectGroups()
      .map((group) => ({
        ...group,
        sessions: group.sessions.filter(matchesSession),
      }))
      .filter((group) =>
        group.sessions.length > 0 ||
        group.project.name.toLowerCase().includes(q) ||
        group.project.id.toLowerCase().includes(q) ||
        workspaceDisplayName(group.project.primaryWorkspace).toLowerCase().includes(q),
      );
  };
  const filteredGroups = (): readonly WorkspaceGroup[] => {
    const q = queryText();
    if (!q) return workspaceGroups();
    return workspaceGroups()
      .map((group) => ({
        ...group,
        sessions: group.sessions.filter(matchesSession),
      }))
      .filter((group) => group.sessions.length > 0 || group.name.toLowerCase().includes(q));
  };

  const hasInboxItems = () =>
    filteredInbox().length > 0 || (!queryText() && (pendingOutbox().length > 0 || pendingSuggestions().length > 0));

  return (
    <View
      class={props.compact ? "h-full w-[84%] max-w-[300px] border-r border-border-subtle bg-sidebar py-3" : "h-full w-full bg-sidebar py-3"}
      role="navigation"
      accessibilityLabel="Forge workspaces and inbox"
    >
      <View class="flex-row items-center justify-between gap-2 px-4 pb-3">
        <View class="flex-row items-center gap-2">
          <Icon name="sparkles" size="md" tone="accent" />
          <Text class={textClasses.title}>Forge NSH</Text>
        </View>
        <View class="flex-row items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            onPress={() => commandPaletteOpen.set(true)}
            accessibilityLabel="打开命令面板"
            tooltip="命令面板 (⌘K)"
          >
            <Icon name="search" size="sm" tone="muted" />
          </Button>
          <Button
            variant="primary"
            size="icon"
            onPress={() => openNewThreadDialog()}
            busy={isBusy("create")}
            disabled={isBusy("create")}
            accessibilityLabel="新建线程"
            tooltip="新建线程 (⌘N)"
          >
            <Icon name="plus" size="sm" tone={isBusy("create") ? "disabled" : "inverse"} />
          </Button>
          <If when={props.compact === true}>
            <Button
              variant="ghost"
              size="icon"
              onPress={() => sidebarOpen.set(false)}
              accessibilityLabel="关闭侧边栏"
            >
              <Icon name="close" size="sm" tone="muted" />
            </Button>
          </If>
        </View>
      </View>

      <View class="px-3 pb-3">
        <BaseButton
          selected={isBotSessionActive()}
          disabled={botOpening() || connectionState() !== "online"}
          onPress={() => {
            void openBotSession();
            if (props.compact) sidebarOpen.set(false);
          }}
          accessibilityLabel="打开调度中心"
          tooltip="统一调度各项目与并行任务"
          class={`w-full flex-row items-center justify-between gap-2 rounded-(--radius-lg) px-3 py-2.5 ${motionClasses.color} ${focusRingClass} ${
            isBotSessionActive()
              ? "bg-primary-soft"
              : "bg-surface-soft hover:bg-surface-hover"
          } disabled:opacity-60`}
        >
          <View class="min-w-0 flex-1 flex-row items-center gap-2.5">
            <Icon name="bot" size="md" tone={isBotSessionActive() ? "accent" : "default"} />
            <View class="min-w-0 flex-1">
              <Text class={`text-[13px] font-semibold leading-5 ${isBotSessionActive() ? "text-primary" : "text-foreground"}`}>
                调度中心
              </Text>
              <Text class="text-[12px] leading-4 text-muted-foreground" style={{ numberOfLines: 1 }}>
                {botCounts().blocked > 0
                  ? `${botCounts().blocked} 项待审批`
                  : botCounts().working > 0
                    ? `${botCounts().working} 个运行中 · 共 ${botCounts().total}`
                    : botCounts().total > 0
                      ? `已托管 ${botCounts().total} 个会话`
                      : "多项目统一入口"}
              </Text>
            </View>
          </View>
          <If when={botCounts().blocked > 0 || botCounts().working > 0}>
            <View
              class={`size-2 shrink-0 rounded-full ${
                botCounts().blocked > 0
                  ? "bg-danger"
                  : "bg-primary animate-pulse motion-reduce:animate-none"
              }`}
            />
          </If>
        </BaseButton>
      </View>

      <View class="px-3 pb-3">
        <View class="flex-row items-center gap-2 rounded-(--radius) bg-surface-inset px-3 py-1.5">
          <Icon name="search" size="xs" tone="muted" />
          <Input
            value={filterQuery()}
            onChange={(e) => filterQuery.set(e.value)}
            placeholder="筛选线程或工作区…"
            accessibilityLabel="筛选线程和工作区"
            class="min-w-0 flex-1 bg-transparent text-[13px] leading-5 text-foreground placeholder:text-dim-foreground"
            style={{ minHeight: 24 }}
          />
          <If
            when={filterQuery().length > 0}
            else={(
              <If when={!props.compact}>
                <Kbd>⌘K</Kbd>
              </If>
            )}
          >
            <Button
              variant="ghost"
              size="icon"
              class="size-6 min-h-6"
              onPress={() => filterQuery.set("")}
              accessibilityLabel="清除筛选"
            >
              <Icon name="close" size="xs" tone="muted" />
            </Button>
          </If>
        </View>
      </View>

      <Scroll class="min-h-0 flex-1" contentClass="gap-5 px-2 pb-4">
        <If when={hasInboxItems()}>
          <View class="gap-1.5">
            <View class="flex-row items-center justify-between px-2">
              <View class="flex-row items-center gap-1.5">
                <Text class="text-[12px] font-semibold leading-4 text-muted-foreground">待处理</Text>
                <Text class={textClasses.secondary}>
                  {queryText() ? filteredInbox().length : fleetCounts().total}
                </Text>
              </View>
              <View class="flex-row items-center gap-1">
                <If when={fleetCounts().done > 1}>
                  <Button
                    variant="ghost"
                    size="xs"
                    label="清空已完成"
                    onPress={() => settleAllDone()}
                    accessibilityLabel="标记所有已完成线程为已处理"
                  />
                </If>
                <If when={fleetCounts().blocked > 0}>
                  <Button
                    variant="ghost"
                    size="xs"
                    label="下一项"
                    onPress={() => void jumpToNextBlocked()}
                    accessibilityLabel="跳转到下一个待处理线程"
                    tooltip="跳转到下一个待处理 (⌘J)"
                  />
                </If>
              </View>
            </View>

            <If when={pendingOutbox().length > 0}>
              <View class="gap-1 px-1">
                <Each of={pendingOutbox()} key={(item) => item.id}>
                  {(item) => (
                    <View class="flex-row items-center justify-between gap-2 rounded-(--radius) bg-surface-soft px-3 py-2">
                      <BaseButton
                        onPress={() => openReview("changes")}
                        class="min-w-0 flex-1 flex-row items-center gap-2"
                      >
                        <View class="size-2 shrink-0 rounded-full bg-danger" />
                        <Text class="min-w-0 flex-1 text-[13px] font-medium leading-4 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                          待审外发 · {item().kind}
                        </Text>
                      </BaseButton>
                      <Button
                        variant="ghost"
                        size="icon"
                        class="size-7 min-h-7"
                        disabled={superAgentBusy()}
                        onPress={() => void decideOutbox(item().id, true)}
                        accessibilityLabel="批准外发项"
                        tooltip="批准"
                      >
                        <Icon name="check" size="xs" tone="accent" />
                      </Button>
                    </View>
                  )}
                </Each>
              </View>
            </If>

            <If when={pendingSuggestions().length > 0}>
              <View class="gap-1 px-1">
                <Each of={pendingSuggestions()} key={(s) => s.id}>
                  {(s) => (
                    <View class="flex-row items-center justify-between gap-2 rounded-(--radius) bg-surface-soft px-3 py-2">
                      <Text class="min-w-0 flex-1 text-[13px] leading-4 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                        {oneLine(s().brief, 48)}
                      </Text>
                      <Button
                        variant="ghost"
                        size="icon"
                        class="size-7 min-h-7"
                        disabled={superAgentBusy()}
                        onPress={() => void decideSuggestion(s().id, true)}
                        accessibilityLabel="采纳建议"
                        tooltip="采纳"
                      >
                        <Icon name="check" size="xs" tone="accent" />
                      </Button>
                    </View>
                  )}
                </Each>
              </View>
            </If>

            <View class="gap-0.5">
              <Each of={filteredInbox()} key={(entry) => entry.session.id}>
                {(entry) => <InboxRow entry={entry()} compact={props.compact} />}
              </Each>
            </View>
          </View>
        </If>

        <If when={filteredPinned().length > 0}>
          <View class="gap-1.5">
            <View class="flex-row items-center justify-between px-2">
              <Text class="text-[12px] font-semibold leading-4 text-muted-foreground">置顶</Text>
              <Text class={textClasses.secondary}>{filteredPinned().length}</Text>
            </View>
            <View class="gap-0.5">
              <Each of={filteredPinned()} key={(session) => `pin:${session.id}`}>
                {(session) => <WorkspaceSessionRow session={session()} compact={props.compact} />}
              </Each>
            </View>
          </View>
        </If>

        <View class="gap-2">
          <View class="flex-row items-center justify-between px-2">
            <View class="flex-row items-center gap-1.5">
              <Text class="text-[12px] font-semibold leading-4 text-muted-foreground">项目</Text>
              <If when={projectGroups().length > 0}>
                <Text class={textClasses.secondary}>{projectGroups().length}</Text>
              </If>
            </View>
            <Button
              variant="ghost"
              size="icon"
              class="size-7 min-h-7"
              onPress={() => openProjectDialog()}
              disabled={connectionState() !== "online"}
              accessibilityLabel="新建项目"
              tooltip="新建项目"
            >
              <Icon name="plus" size="xs" tone="muted" />
            </Button>
          </View>

          <View class="gap-2">
            <If
              when={filteredProjectGroups().length > 0}
              else={(
                <If when={!queryText()}>
                  <BaseButton
                    onPress={() => openProjectDialog()}
                    disabled={connectionState() !== "online"}
                    class={`mx-1 flex-row items-center gap-2 rounded-(--radius) px-3 py-2 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
                  >
                    <Icon name="plus" size="xs" tone="muted" />
                    <Text class="text-[13px] leading-5 text-muted-foreground">
                      新建项目
                    </Text>
                  </BaseButton>
                </If>
              )}
            >
              <Each of={filteredProjectGroups()} key={(group) => group.project.id}>
                {(group) => <ProjectSection group={group()} compact={props.compact} />}
              </Each>
            </If>
          </View>
        </View>

        <View class="gap-2">
          <View class="flex-row items-center justify-between px-2">
            <Text class="text-[12px] font-semibold leading-4 text-muted-foreground">工作区</Text>
            <View class="flex-row items-center gap-1">
              <Button
                variant="ghost"
                size="xs"
                label={showArchivedSessions() ? "隐藏归档" : "已归档"}
                onPress={() => showArchivedSessions.update((v) => !v)}
                accessibilityLabel="切换显示已归档线程"
              />
              <If when={canMultiWorkspace()}>
                <Button
                  variant="ghost"
                  size="icon"
                  class="size-7 min-h-7"
                  onPress={() => workspaceBrowserOpen.set(true)}
                  disabled={connectionState() !== "online"}
                  accessibilityLabel="添加工作区目录"
                  tooltip="添加工作区"
                >
                  <Icon name="plus" size="xs" tone="muted" />
                </Button>
              </If>
            </View>
          </View>

          <View class="gap-2">
            <If
              when={filteredGroups().length > 0}
              else={(
                <View class="px-2 py-4">
                  <Text class={textClasses.secondary}>{queryText() ? "未找到匹配线程" : "暂无工作区"}</Text>
                </View>
              )}
            >
              <Each of={filteredGroups()} key={(group) => group.path}>
                {(group) => <WorkspaceSection group={group()} compact={props.compact} />}
              </Each>
            </If>
          </View>
        </View>

        <If when={filteredScratch().length > 0}>
          <View class="gap-1.5">
            <View class="flex-row items-center justify-between px-2">
              <Text class="text-[12px] font-semibold leading-4 text-muted-foreground">临时目录</Text>
              <Text class={textClasses.secondary}>{filteredScratch().length}</Text>
            </View>
            <View class="gap-0.5">
              <Each of={filteredScratch()} key={(session) => session.id}>
                {(session) => <WorkspaceSessionRow session={session()} compact={props.compact} />}
              </Each>
            </View>
          </View>
        </If>

        <If when={filteredStandalonePanes().length > 0}>
          <View class="gap-1.5">
            <View class="flex-row items-center justify-between px-2">
              <Text class="text-[12px] font-semibold leading-4 text-muted-foreground">独立终端</Text>
              <Text class={textClasses.secondary}>{filteredStandalonePanes().length}</Text>
            </View>
            <View class="gap-0.5">
              <Each of={filteredStandalonePanes()} key={(pane) => pane.id}>
                {(pane) => (
                  <View class="group relative flex-row items-center">
                    <Button
                      variant="nav"
                      onPress={() => {
                        focusPane(pane().id, "terminal");
                        if (props.compact) sidebarOpen.set(false);
                      }}
                      accessibilityLabel={`聚焦终端 ${pane().title}`}
                      class="pr-9"
                    >
                      <View class="min-w-0 flex-1 flex-row items-center gap-2">
                        <View class={`size-2 shrink-0 rounded-full ${attentionDotClass(pane().state)}`} />
                        <View class="min-w-0 flex-1 gap-0.5">
                          <Text class="text-[13px] leading-5 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                            {pane().title}
                          </Text>
                          <Text class={textClasses.secondary} style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                            {pane().reason} · {workspaceDisplayName(pane().cwd)}
                          </Text>
                        </View>
                      </View>
                    </Button>
                    <View class={`absolute right-1 ${!props.compact ? intentRevealClass : ""}`}>
                      <Button
                        variant="ghost"
                        size="icon"
                        class="size-7 min-h-7"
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
          </View>
        </If>
      </Scroll>

      <View class="flex-row items-center justify-between gap-2 px-3 pt-2">
        <BaseButton
          onPress={() => {
            if (fleetCounts().blocked > 0) jumpToNextBlocked();
            else commandPaletteOpen.set(true);
          }}
          accessibilityLabel={connectionSummary()}
          class={`min-w-0 flex-1 flex-row items-center gap-2 rounded-(--radius) px-2 py-1.5 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
        >
          <View class={`size-2 shrink-0 rounded-full ${connectionDotClass()}`} />
          <Text class={textClasses.secondary} style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
            {connectionSummary()}
          </Text>
        </BaseButton>
        <Button
          variant="ghost"
          size="xs"
          icon="settings"
          label="设置"
          onPress={() => openSettings()}
          accessibilityLabel="打开系统设置"
        />
      </View>
    </View>
  );
}
