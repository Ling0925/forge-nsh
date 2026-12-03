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
      label: att.state === "blocked" ? "Dismiss" : "Settle",
      icon: "check",
      onSelect: () => settleSession(session.id),
    });
  }
  if (att.needsInbox) {
    items.push({
      id: "snooze",
      label: "Snooze 30m",
      onSelect: () => snoozeSession(session.id, 30 * 60 * 1000),
    });
  }
  items.push(
    {
      id: "pin",
      label: isSessionPinned(session.id) ? "Unpin" : "Pin to top",
      icon: "pin",
      onSelect: () => void togglePinSession(session.id),
    },
    {
      id: "rename",
      label: "Rename",
      icon: "edit",
      onSelect: () => renameTargetSessionId.set(session.id),
    },
  );
  if (!ptyOnly) {
    items.push({
      id: "fork",
      label: "Fork",
      icon: "plus",
      onSelect: () => void forkSession(session.id),
    });
  }
  if (meta?.worktreePath) {
    items.push({
      id: "remove-wt",
      label: "Remove worktree",
      icon: "trash",
      danger: true,
      onSelect: () => void removeWorktreeForThread(session.id),
    });
  }
  items.push({
    id: "archive",
    label: session.archived ? "Unarchive" : "Archive",
    icon: "trash",
    danger: !session.archived,
    onSelect: () => void archiveSession(session.id, !session.archived),
  });
  return items;
}

function isolationTag(sessionId: string): string | undefined {
  const meta = threadMetaFor(sessionId);
  const parts: string[] = [];
  if (meta?.pinned) parts.push("pinned");
  if (meta?.kind === "pty") parts.push(meta.machine ? `hc:${meta.machine}` : (meta.preset || "pty"));
  if (meta?.isolation === "worktree") parts.push("wt");
  else if (meta?.isolation === "scratch") parts.push("scratch");
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

function InboxRow(props: { entry: InboxSessionEntry; compact?: boolean }) {
  const session = () => props.entry.session;
  const attention = () => props.entry.attention;
  const selected = () => activeSessionId() === session().id;
  const isRegular = () => !props.compact && horizontalSizeClass() === "regular";
  const canSettle = () => attention().state === "done" || attention().state === "blocked";

  return (
    <View class="group relative flex-row items-center">
      <If when={selected()}>
        <View class="pointer-events-none absolute left-0.5 z-10 h-4 w-[2px] rounded-full bg-primary" />
      </If>
      <Button
        variant="nav"
        selected={selected()}
        onPress={() => void selectSession(session().id)}
        accessibilityLabel={`Open thread ${session().title}`}
        class="pr-7"
      >
        <View class="min-w-0 flex-1 flex-row items-center gap-2">
          <View class={`size-1.5 shrink-0 rounded-full ${attentionDotClass(attention().state)}`} />
          <View class="min-w-0 flex-1 gap-0.5">
            <Text
              class={`text-[12px] leading-4 ${selected() ? "font-semibold text-foreground" : "font-normal text-foreground"}`}
              style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
            >
              {session().title || "Untitled thread"}
            </Text>
            <Text class={textClasses.secondary} style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
              {attention().reason} · {projectById(session().projectId)?.name ?? (isolationTag(session().id) === "scratch" ? "Scratch" : workspaceDisplayName(session().originWorkspace || session().workspace))} · {formatTime(session().updatedAt)}
            </Text>
          </View>
        </View>
      </Button>
      <If when={canSettle()}>
        <View class={`absolute right-1 ${isRegular() ? intentRevealClass : ""}`}>
          <Button
            variant="ghost"
            size="icon"
            class="size-6 min-h-6"
            onPress={() => settleSession(session().id)}
            accessibilityLabel={`Settle ${session().title}`}
            tooltip="Settle"
          >
            <Icon name="check" size="xs" tone="muted" />
          </Button>
        </View>
      </If>
    </View>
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
      <View class="flex-row items-center justify-between gap-2 px-3 pb-2.5">
        <View class="flex-row items-center gap-2">
          <View class="size-6 shrink-0 items-center justify-center rounded-(--radius) border border-primary-hover/40 bg-primary">
            <Icon name="sparkles" size="xs" tone="inverse" />
          </View>
          <Text class={textClasses.title}>Forge NSH</Text>
        </View>
        <View class="flex-row items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            onPress={() => commandPaletteOpen.set(true)}
            accessibilityLabel="Open command palette"
            tooltip="Command palette (⌘K)"
          >
            <Icon name="search" size="sm" tone="muted" />
          </Button>
          <Button
            variant="primary"
            size="icon"
            onPress={() => openNewThreadDialog()}
            busy={isBusy("create")}
            disabled={isBusy("create")}
            accessibilityLabel="Create a new thread"
            tooltip="New thread (⌘N)"
          >
            <Icon name="plus" size="sm" tone={isBusy("create") ? "disabled" : "inverse"} />
          </Button>
          <If when={props.compact === true}>
            <Button
              variant="ghost"
              size="icon"
              onPress={() => sidebarOpen.set(false)}
              accessibilityLabel="Close sidebar"
            >
              <Icon name="close" size="sm" tone="muted" />
            </Button>
          </If>
        </View>
      </View>

      <View class="px-3 pb-2">
        <BaseButton
          selected={isBotSessionActive()}
          disabled={botOpening() || connectionState() !== "online"}
          onPress={() => {
            void openBotSession();
            if (props.compact) sidebarOpen.set(false);
          }}
          accessibilityLabel="Open Bot main dispatcher"
          tooltip="Bot · Single entry point to dispatch & manage sessions"
          class={`w-full flex-row items-center justify-between gap-2 rounded-(--radius-lg) border px-2.5 py-2 ${motionClasses.color} ${focusRingClass} ${
            isBotSessionActive()
              ? "border-primary/45 bg-primary-soft"
              : "border-border bg-background hover:bg-surface-hover"
          } disabled:opacity-60`}
        >
          <View class="min-w-0 flex-1 flex-row items-center gap-2">
            <View
              class={`size-7 shrink-0 items-center justify-center rounded-(--radius) border ${motionClasses.color} ${
                isBotSessionActive()
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-primary/25 bg-primary-soft"
              }`}
            >
              <Icon name="bot" size="sm" tone={isBotSessionActive() ? "inverse" : "accent"} />
            </View>
            <View class="min-w-0 flex-1">
              <View class="flex-row items-center gap-1.5">
                <Text class={`text-[12.5px] font-semibold leading-4 ${isBotSessionActive() ? "text-primary" : "text-foreground"}`}>
                  Bot
                </Text>
                <Text class="text-[10.5px] leading-4 text-muted-foreground">
                  主入口
                </Text>
              </View>
              <Text class="text-[10.5px] leading-3.5 text-muted-foreground" style={{ numberOfLines: 1 }}>
                {botCounts().blocked > 0
                  ? `${botCounts().blocked} waiting approval`
                  : botCounts().working > 0
                    ? `${botCounts().working} running · ${botCounts().total} managed`
                    : botCounts().total > 0
                      ? `${botCounts().total} managed sessions`
                      : botSummary()
                        ? "Dispatch across projects"
                        : "Start coordinator"}
              </Text>
            </View>
          </View>
          <If when={botCounts().blocked > 0 || botCounts().working > 0}>
            <View
              class={`size-2 shrink-0 rounded-full ${
                botCounts().blocked > 0
                  ? "bg-warning"
                  : "bg-primary animate-pulse motion-reduce:animate-none"
              }`}
            />
          </If>
        </BaseButton>
      </View>

      <View class="px-3 pb-2.5">
        <View class="flex-row items-center gap-1.5 rounded-(--radius) border border-border bg-surface-inset px-2 py-1">
          <Icon name="search" size="xs" tone="muted" />
          <Input
            value={filterQuery()}
            onChange={(e) => filterQuery.set(e.value)}
            placeholder="Filter threads…"
            accessibilityLabel="Filter threads and workspaces"
            class="min-w-0 flex-1 bg-transparent text-[11.5px] leading-4 text-foreground placeholder:text-dim-foreground"
            style={{ minHeight: 20 }}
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
              class="size-4 min-h-4"
              onPress={() => filterQuery.set("")}
              accessibilityLabel="Clear filter"
            >
              <Icon name="close" size="xs" tone="muted" />
            </Button>
          </If>
        </View>
      </View>

      <Scroll class="min-h-0 flex-1" contentClass="gap-4 px-2 pb-3">
        <If when={hasInboxItems()}>
          <View class="gap-1">
            <View class="flex-row items-center justify-between px-2">
              <View class="flex-row items-center gap-1.5">
                <Icon name="inbox" size="xs" tone="accent" />
                <Text class="text-[10.5px] font-semibold uppercase tracking-wider leading-4 text-muted-foreground">Inbox</Text>
                <Text class={textClasses.secondary}>{fleetCounts().total}</Text>
              </View>
              <View class="flex-row items-center gap-1">
                <If when={fleetCounts().done > 1}>
                  <Button
                    variant="ghost"
                    size="xs"
                    label="Settle done"
                    onPress={() => settleAllDone()}
                    accessibilityLabel="Settle all completed threads"
                  />
                </If>
                <If when={fleetCounts().blocked > 0}>
                  <Button
                    variant="ghost"
                    size="xs"
                    label="Next blocked"
                    onPress={() => void jumpToNextBlocked()}
                    accessibilityLabel="Jump to next blocked thread"
                    tooltip="Next blocked (⌘J)"
                  />
                </If>
              </View>
            </View>

            <If when={pendingOutbox().length > 0}>
              <View class="gap-1 px-1">
                <Each of={pendingOutbox()} key={(item) => item.id}>
                  {(item) => (
                    <View class="flex-row items-center justify-between gap-1.5 rounded-(--radius) bg-warning-soft px-2 py-1.5">
                      <BaseButton
                        onPress={() => openReview("changes")}
                        class="min-w-0 flex-1 flex-row items-center gap-1.5"
                      >
                        <View class="size-1.5 shrink-0 rounded-full bg-warning" />
                        <Text class="min-w-0 flex-1 text-[11.5px] font-medium leading-4 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                          Outbox · {item().kind}
                        </Text>
                      </BaseButton>
                      <Button
                        variant="ghost"
                        size="icon"
                        class="size-5 min-h-5"
                        disabled={superAgentBusy()}
                        onPress={() => void decideOutbox(item().id, true)}
                        accessibilityLabel="Approve outbox item"
                        tooltip="Approve"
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
                    <View class="flex-row items-center justify-between gap-1.5 rounded-(--radius) bg-surface-soft px-2 py-1.5">
                      <Text class="min-w-0 flex-1 text-[11.5px] leading-4 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                        {oneLine(s().brief, 48)}
                      </Text>
                      <Button
                        variant="ghost"
                        size="icon"
                        class="size-5 min-h-5"
                        disabled={superAgentBusy()}
                        onPress={() => void decideSuggestion(s().id, true)}
                        accessibilityLabel="Accept suggestion"
                        tooltip="Accept"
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
          <View class="gap-1 border-t border-border-subtle/70 pt-3">
            <View class="flex-row items-center justify-between px-2">
              <View class="flex-row items-center gap-1.5">
                <Icon name="pin" size="xs" tone="muted" />
                <Text class="text-[10.5px] font-semibold uppercase tracking-wider leading-4 text-muted-foreground">Pinned</Text>
              </View>
              <Text class={textClasses.secondary}>{filteredPinned().length}</Text>
            </View>
            <View class="gap-0.5">
              <Each of={filteredPinned()} key={(session) => `pin:${session.id}`}>
                {(session) => <WorkspaceSessionRow session={session()} compact={props.compact} />}
              </Each>
            </View>
          </View>
        </If>

        <View class="gap-1.5 border-t border-border-subtle/70 pt-3">
          <View class="flex-row items-center justify-between px-2">
            <View class="flex-row items-center gap-1.5">
              <Icon name="layers" size="xs" tone="accent" />
              <Text class="text-[10.5px] font-semibold uppercase tracking-wider leading-4 text-muted-foreground">Projects</Text>
              <If when={projectGroups().length > 0}>
                <Text class={textClasses.secondary}>{projectGroups().length}</Text>
              </If>
            </View>
            <Button
              variant="ghost"
              size="icon"
              class="size-6 min-h-6"
              onPress={() => openProjectDialog()}
              disabled={connectionState() !== "online"}
              accessibilityLabel="Create new project"
              tooltip="New project (isolated memory & folders)"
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
                    class={`mx-1 flex-row items-center gap-1.5 rounded-(--radius) border border-dashed border-border-subtle px-2.5 py-1.5 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
                  >
                    <Icon name="plus" size="xs" tone="muted" />
                    <Text class="text-[11.5px] leading-4 text-muted-foreground">
                      New project (isolated memory)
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

        <View class="gap-1.5 border-t border-border-subtle/70 pt-3">
          <View class="flex-row items-center justify-between px-2">
            <View class="flex-row items-center gap-1.5">
              <Icon name="folder" size="xs" tone="muted" />
              <Text class="text-[10.5px] font-semibold uppercase tracking-wider leading-4 text-muted-foreground">Workspaces</Text>
            </View>
            <View class="flex-row items-center gap-1">
              <Button
                variant="ghost"
                size="xs"
                label={showArchivedSessions() ? "Hide archived" : "Archived"}
                onPress={() => showArchivedSessions.update((v) => !v)}
                accessibilityLabel="Toggle archived threads"
              />
              <If when={canMultiWorkspace()}>
                <Button
                  variant="ghost"
                  size="icon"
                  class="size-6 min-h-6"
                  onPress={() => workspaceBrowserOpen.set(true)}
                  disabled={connectionState() !== "online"}
                  accessibilityLabel="Add workspace directory"
                  tooltip="Add workspace"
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
                  <Text class={textClasses.secondary}>{queryText() ? "No matching threads" : "No workspaces"}</Text>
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
          <View class="gap-1">
            <View class="flex-row items-center justify-between px-2">
              <Text class="text-[11px] font-semibold leading-4 text-foreground">Scratch</Text>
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
          <View class="gap-1">
            <View class="flex-row items-center justify-between px-2">
              <Text class="text-[11px] font-semibold leading-4 text-foreground">Terminals</Text>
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
                      accessibilityLabel={`Focus terminal ${pane().title}`}
                      class="pr-7"
                    >
                      <View class="min-w-0 flex-1 flex-row items-center gap-2">
                        <View class={`size-1.5 shrink-0 rounded-full ${attentionDotClass(pane().state)}`} />
                        <View class="min-w-0 flex-1 gap-0.5">
                          <Text class="text-[12px] leading-4 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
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
                        class="size-6 min-h-6"
                        onPress={() => void closePane(pane().id)}
                        accessibilityLabel={`Close terminal ${pane().title}`}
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
          class={`min-w-0 flex-1 flex-row items-center gap-1.5 rounded-(--radius) px-1 py-1 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
        >
          <View class={`size-1.5 shrink-0 rounded-full ${connectionDotClass()}`} />
          <Text class={textClasses.secondary} style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
            {connectionSummary()}
          </Text>
        </BaseButton>
        <Button
          variant="ghost"
          size="xs"
          icon="settings"
          label="Settings"
          onPress={() => openSettings()}
          accessibilityLabel="Open Forge settings"
        />
      </View>
    </View>
  );
}
