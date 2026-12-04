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
        label: "新建线程…",
        icon: "plus",
        disabled: isBusy("create") || connectionState() !== "online",
        onSelect: () => openNewThreadDialog(),
      },
      {
        id: "command-palette",
        label: "命令面板",
        icon: "search",
        onSelect: () => commandPaletteOpen.set(true),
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
          onSelect: () => void removeWorktreeForThread(id),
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

  return (
    <View
      class={`group flex-row items-center border-b border-border-subtle bg-background ${
        isRegular() ? "gap-3 px-4 py-2" : "gap-2 px-3 py-2"
      }`}
      style={{ minHeight: 52 }}
    >
      <Button
        variant="ghost"
        size="icon"
        onPress={toggleSidebar}
        accessibilityLabel={isRegular() ? "展开或收起侧边栏" : "打开侧边栏"}
        tooltip="侧边栏"
      >
        <Icon name="menu" size="sm" tone="muted" />
      </Button>

      <View class="min-w-0 flex-1 flex-row items-center gap-2">
        <If when={!isRegular() && activeSnapshot() !== undefined}>
          <View class={`size-2 shrink-0 rounded-full ${attentionDotClass(attention()?.state ?? "idle")}`} />
        </If>
        <If when={isRegular() && activeSnapshot() !== undefined}>
          <If
            when={isBotSessionActive()}
            else={(
              <View class="shrink-0 flex-row items-center gap-2">
                <If
                  when={activeProject() !== undefined}
                  else={(
                    <View class="shrink-0 flex-row items-center gap-1">
                      <Icon name="folder" size="xs" tone="muted" />
                      <Text class="shrink-0 text-[13px] font-medium leading-5 text-muted-foreground">
                        {meta()?.isolation === "scratch"
                          ? "临时目录"
                          : workspaceDisplayName(meta()?.repoRoot || activeSnapshot()!.originWorkspace || activeSnapshot()!.workspace)}
                      </Text>
                    </View>
                  )}
                >
                  <BaseButton
                    onPress={() => openProjectDialog(activeProject()!.id)}
                    accessibilityLabel={`编辑项目 ${activeProject()!.name}`}
                    tooltip="项目设置与目录"
                    class={`shrink-0 flex-row items-center gap-1 rounded-(--radius) px-2 py-1 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
                  >
                    <Icon name="layers" size="xs" tone="accent" />
                    <Text class="text-[13px] font-semibold leading-5 text-accent-text">
                      {activeProject()!.name}
                    </Text>
                    <If when={activeProject()!.additionalFolders.length > 0}>
                      <Text class="font-mono text-[11px] leading-4 text-accent-text">
                        +{activeProject()!.additionalFolders.length}
                      </Text>
                    </If>
                  </BaseButton>
                </If>
                <Text class="text-[13px] leading-5 text-muted-foreground">/</Text>
              </View>
            )}
          >
            <View class="shrink-0 flex-row items-center gap-1.5 rounded-(--radius) bg-primary-soft px-2.5 py-1">
              <Icon name="bot" size="xs" tone="accent" />
              <Text class="text-[12px] font-semibold leading-4 text-accent-text">
                {botCounts().total > 0 ? `调度中心 · ${botCounts().total}` : "调度中心"}
              </Text>
            </View>
          </If>
        </If>
        <If when={!isBotSessionActive() || !isRegular() || (activeSnapshot()?.title && activeSnapshot()!.title !== "Bot")}>
          <Text
            class={isRegular() ? textClasses.title : "text-[14px] font-semibold leading-5 text-foreground"}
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
                <View class="flex-row items-center gap-1 rounded-(--radius) bg-surface-soft px-2 py-1">
                  <Icon name="git-branch" size="xs" tone="muted" />
                  <Text class="font-mono text-[12px] leading-4 text-muted-foreground" style={{ numberOfLines: 1 }}>
                    {branchLabel()}
                  </Text>
                </View>
              )}
            >
              <CascadeMenu
                items={branchMenuItems()}
                accessibilityLabel="切换 Git 分支"
                triggerClass={`h-7 flex-row items-center gap-1 rounded-(--radius) bg-surface-soft px-2 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
                trigger={(
                  <View class="flex-row items-center gap-1">
                    <Icon name="git-branch" size="xs" tone="muted" />
                    <Text class="font-mono text-[12px] leading-4 text-muted-foreground" style={{ numberOfLines: 1 }}>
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

      <View class="shrink-0 flex-row items-center gap-2">
        <If when={!isPtyThread(activeSessionId())}>
          <SegmentedControl
            accessibilityLabel="视图切换"
            value={!isRegular() && stageMode() === "split" ? "terminal" : stageMode()}
            options={(isRegular() ? (["chat", "split", "terminal"] as readonly StageMode[]) : (["chat", "terminal"] as readonly StageMode[])).map((mode) => {
              const paneCount = panesForThread(activeSessionId()).length;
              const ptyAtt = paneAttentionForThread(activeSessionId());
              const label = mode === "chat" ? "对话" : mode === "split" ? "分屏" : "终端";
              return {
                value: mode,
                label,
                dotClass: mode === "terminal" && paneCount > 0 ? attentionDotClass(ptyAtt) : undefined,
                count: mode === "terminal" && isRegular() ? paneCount : undefined,
                accessibilityLabel: `切换到${label}视图`,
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

        <If when={diffTotals().files > 0}>
          <BaseButton
            onPress={() => openReview("changes")}
            accessibilityLabel={`查看 ${diffTotals().files} 个变更文件`}
            tooltip="查看代码变更 (⌘⇧R)"
            class={`flex-row items-center gap-1.5 rounded-(--radius) bg-surface-soft px-2.5 py-1 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
          >
            <Text class="font-mono text-[12px] font-medium leading-4 text-foreground">
              +{diffTotals().added}
            </Text>
            <Text class="font-mono text-[12px] font-medium leading-4 text-danger-foreground">
              -{diffTotals().removed}
            </Text>
          </BaseButton>
        </If>

        <If when={isRegular() && activeSessionId() !== undefined && attention()?.dismissable === true}>
          <Button
            variant="secondary"
            size="xs"
            icon="check"
            label={attention()?.state === "blocked" ? "忽略" : "已处理"}
            onPress={() => {
              const id = activeSessionId();
              if (id) settleSession(id);
            }}
            accessibilityLabel={attention()?.state === "blocked" ? "忽略提醒" : "标记已处理"}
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
              accessibilityLabel="刷新线程"
              tooltip="刷新"
            >
              <Icon name="refresh" size="sm" tone={isBusy("refresh") || connectionState() !== "online" ? "disabled" : "muted"} />
            </Button>
          </View>
        </If>

        <Button
          variant={inspectorOpen() ? "secondary" : "ghost"}
          size="icon"
          onPress={() => inspectorOpen.update((v) => !v)}
          accessibilityLabel="展开或收起审阅抽屉"
          tooltip="审阅抽屉 (⌘⇧R)"
        >
          <Icon name="panel-right" size="sm" tone={inspectorOpen() ? "default" : "muted"} />
        </Button>

        <CascadeMenu
          items={menuItems()}
          accessibilityLabel="工作台菜单"
          trigger={<Icon name="more" size="sm" />}
        />
      </View>
    </View>
  );
}
