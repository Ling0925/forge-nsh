import { Clipboard, effect, horizontalSizeClass, Text, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { attentionDotClass, workspaceDisplayName } from "../fleet";
import { formatTime, statusLabel } from "../format";
import { paneAttentionForThread, panesForThread, spawnThreadPane, type StageMode, stageMode } from "../pty-store";
import { checkoutGitBranch, gitDiffData, gitRepoData, gitStatusData, refreshGitForActive } from "../review-store";
import {
  activeAttention,
  activeDiff,
  activeProject,
  activeSessionId,
  activeSnapshot,
  activeStatus,
  activeThreadMeta,
  applyThemePreference,
  archiveSession,
  botCounts,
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
  removeWorktreeForThread,
  renameTargetSessionId,
  setPermissionMode,
  settleSession,
  sidebarCollapsed,
  sidebarOpen,
  snoozeSession,
  togglePinSession,
} from "../store";
import { focusRingClass, intentRevealClass, motionClasses, textClasses } from "../theme";
import { Badge, type BadgeTone, Button, CascadeMenu, type CascadeMenuItem, Icon, SegmentedControl } from "../ui";

function statusTone(status: string | undefined): BadgeTone {
  if (status === "running") return "primary";
  if (status === "awaiting_approval") return "warning";
  if (status === "failed" || status === "cancelled" || status === "interrupted") return "danger";
  return "neutral";
}

export function CenterHeader() {
  effect(() => {
    const id = activeSessionId();
    const updated = activeSnapshot()?.updatedAt;
    if (id && updated && connectionState() === "online") {
      void refreshGitForActive();
    }
  });

  const status = () => activeStatus();
  const isRegular = () => horizontalSizeClass() === "regular";
  const currentTheme = () => coreSettings()?.theme ?? "system";
  const currentMode = () => effectivePermission();
  const attention = () => activeAttention();
  const meta = () => activeThreadMeta();

  const diffTotals = () => {
    const gitDiff = gitDiffData();
    if (gitDiff?.isGitRepo && gitDiff.files.length > 0) {
      return { files: gitDiff.files.length, added: gitDiff.totalAdded, removed: gitDiff.totalRemoved };
    }
    const forgeDiff = activeDiff();
    return { files: forgeDiff.files.length, added: forgeDiff.added, removed: forgeDiff.removed };
  };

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
    return branches.slice(0, 12).map((branch) => ({
      id: `branch:${branch}`,
      label: branch,
      selected: branch === current,
      onSelect: () => void checkoutGitBranch(branch),
    }));
  };

  const toggleSidebar = () => {
    if (isRegular()) {
      sidebarCollapsed.update((v) => !v);
    } else {
      sidebarOpen.set(true);
    }
  };

  const menuItems = (): readonly CascadeMenuItem[] => {
    const id = activeSessionId();
    const snap = activeSnapshot();
    const items: CascadeMenuItem[] = [
      {
        id: "new-thread",
        label: "New thread…",
        icon: "plus",
        disabled: isBusy("create") || connectionState() !== "online",
        onSelect: () => openNewThreadDialog(),
      },
      {
        id: "command-palette",
        label: "Command palette",
        icon: "search",
        onSelect: () => commandPaletteOpen.set(true),
      },
      {
        id: "refresh",
        label: "Refresh",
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
          label: "Settle",
          icon: "check",
          onSelect: () => settleSession(id),
        },
        {
          id: "thread-snooze",
          label: "Snooze 30m",
          onSelect: () => snoozeSession(id, 30 * 60 * 1000),
        },
        {
          id: "thread-pin",
          label: isSessionPinned(id) ? "Unpin" : "Pin to top",
          icon: "pin",
          onSelect: () => void togglePinSession(id),
        },
        {
          id: "thread-rename",
          label: "Rename",
          icon: "edit",
          onSelect: () => renameTargetSessionId.set(id),
        },
      ];
      if (!ptyOnly) {
        threadChildren.push(
          {
            id: "thread-fork",
            label: "Fork thread",
            icon: "plus",
            disabled: isBusy("sessionOp"),
            onSelect: () => void forkSession(id),
          },
          {
            id: "thread-compact",
            label: "Compact context",
            disabled: isBusy("sessionOp"),
            onSelect: () => void compactSession(id),
          },
          {
            id: "thread-export",
            label: "Copy Markdown",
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
          label: "Remove worktree",
          icon: "trash",
          danger: true,
          disabled: isBusy("sessionOp"),
          onSelect: () => void removeWorktreeForThread(id),
        });
      }
      threadChildren.push({
        id: "thread-archive",
        label: snap.archived ? "Unarchive" : "Archive",
        icon: "trash",
        danger: !snap.archived,
        disabled: isBusy("sessionOp"),
        onSelect: () => void archiveSession(id, !snap.archived),
      });
      items.push({
        id: "thread-actions",
        label: "Thread",
        icon: "edit",
        children: threadChildren,
      });
    }

    items.push(
      {
        id: "execution-mode",
        label: "Execution mode",
        icon: currentMode() === "unrestricted" ? "bolt" : "shield",
        children: [
          {
            id: "mode-auto",
            label: "Auto (full access)",
            icon: "bolt",
            selected: currentMode() === "unrestricted",
            onSelect: () => void setPermissionMode("unrestricted"),
          },
          {
            id: "mode-ask",
            label: "Ask (workspace)",
            icon: "shield",
            selected: currentMode() === "workspace",
            onSelect: () => void setPermissionMode("workspace"),
          },
          {
            id: "mode-readonly",
            label: "Read only",
            selected: currentMode() === "readonly",
            onSelect: () => void setPermissionMode("readonly"),
          },
        ],
      },
      {
        id: "appearance",
        label: "Appearance",
        icon: "sparkles",
        children: [
          {
            id: "theme-system",
            label: "System",
            selected: currentTheme() === "system",
            onSelect: () => void applyThemePreference("system"),
          },
          {
            id: "theme-light",
            label: "Light",
            selected: currentTheme() === "light",
            onSelect: () => void applyThemePreference("light"),
          },
          {
            id: "theme-dark",
            label: "Dark",
            selected: currentTheme() === "dark",
            onSelect: () => void applyThemePreference("dark"),
          },
        ],
      },
      {
        id: "settings",
        label: "Settings",
        icon: "settings",
        children: [
          {
            id: "settings-provider",
            label: "Providers",
            onSelect: () => openSettings("provider"),
          },
          {
            id: "settings-general",
            label: "General",
            onSelect: () => openSettings("general"),
          },
          {
            id: "settings-superagent",
            label: "Super-agent",
            onSelect: () => openSettings("superagent"),
          },
          {
            id: "settings-integrations",
            label: "Integrations & MCP",
            onSelect: () => openSettings("integrations"),
          },
          {
            id: "settings-security",
            label: "Security & Pairing",
            onSelect: () => openSettings("security"),
          },
        ],
      },
    );

    return items;
  };

  return (
    <View
      class={`group flex-row items-center border-b border-border-subtle bg-background ${
        isRegular() ? "gap-2 px-4 py-2" : "gap-1.5 px-2.5 py-1.5"
      }`}
      style={{ minHeight: isRegular() ? 44 : 46 }}
    >
      <Button
        variant="ghost"
        size="icon"
        onPress={toggleSidebar}
        accessibilityLabel={isRegular() ? "Toggle sidebar" : "Open sidebar"}
        tooltip="Sidebar"
      >
        <Icon name="menu" size="sm" tone="muted" />
      </Button>

      <View class="min-w-0 flex-1 flex-row items-center gap-1.5">
        <If when={!isRegular() && activeSnapshot() !== undefined}>
          <View class={`size-2 shrink-0 rounded-full ${attentionDotClass(attention()?.state ?? "idle")}`} />
        </If>
        <If when={isRegular() && activeSnapshot() !== undefined}>
          <If
            when={isBotSessionActive()}
            else={(
              <View class="shrink-0 flex-row items-center gap-1.5">
                <If
                  when={activeProject() !== undefined}
                  else={(
                    <View class="shrink-0 flex-row items-center gap-1">
                      <Icon name="folder" size="xs" tone="muted" />
                      <Text class="shrink-0 text-[12px] font-medium leading-4 text-muted-foreground">
                        {meta()?.isolation === "scratch"
                          ? "Scratch"
                          : workspaceDisplayName(meta()?.repoRoot || activeSnapshot()!.originWorkspace || activeSnapshot()!.workspace)}
                      </Text>
                    </View>
                  )}
                >
                  <BaseButton
                    onPress={() => openProjectDialog(activeProject()!.id)}
                    accessibilityLabel={`Edit project ${activeProject()!.name}`}
                    tooltip="Project settings & folders"
                    class={`shrink-0 flex-row items-center gap-1 rounded-(--radius) px-1.5 py-0.5 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
                  >
                    <Icon name="layers" size="xs" tone="accent" />
                    <Text class="text-[12px] font-semibold leading-4 text-primary">
                      {activeProject()!.name}
                    </Text>
                    <If when={activeProject()!.additionalFolders.length > 0}>
                      <Text class="font-mono text-[10px] leading-4 text-primary/80">
                        +{activeProject()!.additionalFolders.length}
                      </Text>
                    </If>
                  </BaseButton>
                </If>
                <Text class="text-[12px] leading-4 text-muted-foreground/50">/</Text>
              </View>
            )}
          >
            <View class="shrink-0 flex-row items-center gap-1 rounded-(--radius) border border-primary/30 bg-primary-soft px-2 py-0.5">
              <Icon name="bot" size="xs" tone="accent" />
              <Text class="text-[11px] font-semibold leading-4 text-primary">
                {botCounts().total > 0 ? `Bot · ${botCounts().total} sessions` : "Bot · Dispatcher"}
              </Text>
            </View>
          </If>
        </If>
        <If when={!isBotSessionActive() || !isRegular() || (activeSnapshot()?.title && activeSnapshot()!.title !== "Bot")}>
          <Text
            class={isRegular() ? textClasses.title : "text-[13px] font-semibold leading-4 text-foreground"}
            style={{ numberOfLines: 1, textOverflow: "ellipsis", flexShrink: 1 }}
          >
            {activeSnapshot()?.title ?? "Forge NSH"}
          </Text>
        </If>
        <If when={isRegular() && activeSnapshot() !== undefined}>
          <Badge dot tone={statusTone(status())} label={attention()?.reason ?? statusLabel(status())} />
          <If when={branchLabel() !== undefined}>
            <If
              when={branchMenuItems().length > 1 && meta()?.isolation !== "scratch"}
              else={(
                <View class="flex-row items-center gap-1 rounded-(--radius) bg-surface-soft px-2 py-0.5">
                  <Icon name="git-branch" size="xs" tone="muted" />
                  <Text class="font-mono text-[10.5px] leading-4 text-muted-foreground" style={{ numberOfLines: 1 }}>
                    {branchLabel()}
                  </Text>
                </View>
              )}
            >
              <CascadeMenu
                items={branchMenuItems()}
                accessibilityLabel="Switch Git branch"
                triggerClass={`h-6 flex-row items-center gap-1 rounded-(--radius) bg-surface-soft px-2 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
                trigger={(
                  <View class="flex-row items-center gap-1">
                    <Icon name="git-branch" size="xs" tone="muted" />
                    <Text class="font-mono text-[10.5px] leading-4 text-muted-foreground" style={{ numberOfLines: 1 }}>
                      {branchLabel()}
                    </Text>
                    <Icon name="chevron-down" size="xs" tone="muted" />
                  </View>
                )}
              />
            </If>
          </If>
          <Text
            class={`${textClasses.secondary} min-w-0 flex-1`}
            style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
          >
            {activeSnapshot()?.model ?? "—"} · {formatTime(activeSnapshot()?.updatedAt)}
          </Text>
        </If>
      </View>

      <View class="shrink-0 flex-row items-center gap-1">
        <If when={!isPtyThread(activeSessionId())}>
          <SegmentedControl
            accessibilityLabel="Stage view"
            value={!isRegular() && stageMode() === "split" ? "terminal" : stageMode()}
            options={(isRegular() ? (["chat", "split", "terminal"] as readonly StageMode[]) : (["chat", "terminal"] as readonly StageMode[])).map((mode) => {
              const paneCount = panesForThread(activeSessionId()).length;
              const ptyAtt = paneAttentionForThread(activeSessionId());
              const label = mode === "chat" ? "Chat" : mode === "split" ? "Split" : "Term";
              return {
                value: mode,
                label,
                dotClass: mode === "terminal" && paneCount > 0 ? attentionDotClass(ptyAtt) : undefined,
                count: mode === "terminal" && isRegular() ? paneCount : undefined,
                accessibilityLabel: `Switch stage to ${label}`,
              };
            })}
            onChange={(mode) => {
              const targetMode: StageMode = !isRegular() && mode === "split" ? "terminal" : mode;
              stageMode.set(targetMode);
              const tid = activeSessionId();
              if (targetMode !== "chat" && panesForThread(tid).length === 0) {
                const cwd = activeSnapshot()?.workspace || meta()?.worktreePath || meta()?.workspace;
                void spawnThreadPane({
                  threadId: tid,
                  workspace: meta()?.repoRoot || cwd,
                  cwd,
                  preset: "shell",
                  openMode: targetMode,
                });
              }
            }}
          />
        </If>

        <If when={isRegular() && diffTotals().files > 0}>
          <BaseButton
            onPress={() => openReview("changes")}
            accessibilityLabel={`Review ${diffTotals().files} changed files`}
            tooltip="Review changes (⌘⇧R)"
            class={`flex-row items-center gap-1.5 rounded-(--radius) bg-surface-soft px-2 py-1 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
          >
            <Text class="font-mono text-[11px] font-medium leading-4 text-success-foreground">
              +{diffTotals().added}
            </Text>
            <Text class="font-mono text-[11px] font-medium leading-4 text-danger-foreground">
              -{diffTotals().removed}
            </Text>
          </BaseButton>
        </If>

        <If when={isRegular() && activeSessionId() !== undefined && attention()?.dismissable === true}>
          <Button
            variant="secondary"
            size="xs"
            icon="check"
            label={attention()?.state === "blocked" ? "Dismiss" : "Settle"}
            onPress={() => {
              const id = activeSessionId();
              if (id) settleSession(id);
            }}
            accessibilityLabel={attention()?.state === "blocked" ? "Dismiss alert" : "Settle thread"}
          />
        </If>

        <If when={isRegular()}>
          <View class={intentRevealClass}>
            <Button
              variant="ghost"
              size="icon"
              onPress={() => void manualRefresh()}
              disabled={isBusy("refresh") || connectionState() !== "online"}
              busy={isBusy("refresh")}
              accessibilityLabel="Refresh threads"
              tooltip="Refresh"
            >
              <Icon name="refresh" size="sm" tone={isBusy("refresh") || connectionState() !== "online" ? "disabled" : "muted"} />
            </Button>
          </View>
        </If>

        <Button
          variant={inspectorOpen() ? "secondary" : "ghost"}
          size="icon"
          onPress={() => inspectorOpen.update((v) => !v)}
          accessibilityLabel="Toggle review drawer"
          tooltip="Review drawer (⌘⇧R)"
        >
          <Icon name="panel-right" size="sm" tone={inspectorOpen() ? "default" : "muted"} />
        </Button>

        <CascadeMenu
          items={menuItems()}
          accessibilityLabel="Workbench menu"
          trigger={<Icon name="more" size="sm" />}
        />
      </View>
    </View>
  );
}
