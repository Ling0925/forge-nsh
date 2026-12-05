import { Clipboard, horizontalSizeClass, signal, Text, View } from "nsh";
import { Command, type CommandItem, Dialog } from "nsh/base";
import { ARIA_LABELS, ptyReasonLabelZh } from "../copy";
import { attentionLabel, workspaceDisplayName } from "../fleet";
import { focusPane, ptyPanes, ptyPresets, setStageMode, spawnThreadPane, stageMode, togglePaneZoom } from "../pty-store";
import { projectScriptsData } from "../review-store";
import {
  activeSessionId,
  activeSnapshot,
  activeThreadMeta,
  applyThemePreference,
  attentionFor,
  commandPaletteOpen,
  compactSession,
  composerRunMode,
  connectInfo,
  coreSettings,
  createSession,
  createThread,
  effectivePermission,
  exportActiveSessionMarkdown,
  fleetCounts,
  forkSession,
  inspectorOpen,
  isPtyThread,
  isSessionPinned,
  jumpToNextBlocked,
  openBotSession,
  openNewThreadDialog,
  openProjectDialog,
  openReview,
  openSettings,
  projectById,
  projects,
  quickOpenDialogOpen,
  selectSession,
  setPermissionMode,
  settleAllDone,
  settleSession,
  shortcutsDialogOpen,
  sidebarCollapsed,
  togglePinSession,
  visibleSessions,
  workspace,
  workspaceBrowserOpen,
} from "../store";
import { showToast } from "../toast";
import { elevatedShadow, textClasses } from "../theme";
import { Icon, Kbd } from "../ui";

export function CommandPalette() {
  const query = signal("");

  const close = () => {
    commandPaletteOpen.set(false);
    query.set("");
  };

  const items = (): CommandItem[] => {
    const list: CommandItem[] = [
      {
        id: "action:open-bot",
        label: "打开调度中心（多项目统一入口）",
        group: "常用操作",
        keywords: ["bot", "dispatcher", "coordinator", "main", "route", "调度"],
      },
      {
        id: "action:new-thread-dialog",
        label: "新建线程（工作树 / 临时 / 多模型）…",
        group: "常用操作",
        keywords: ["create", "worktree", "branch", "scratch", "parallel", "model", "新建"],
        shortcut: "mod+n",
      },
      {
        id: "action:new-project",
        label: "新建项目（独立记忆与多目录）…",
        group: "常用操作",
        keywords: ["project", "memory", "isolated", "folder", "workspace", "项目"],
      },
      {
        id: "action:quick-thread",
        label: "在当前工作区快速新建线程",
        group: "常用操作",
        keywords: ["create", "session", "fast", "线程"],
      },
      {
        id: "action:new-scratch",
        label: "新建临时线程（无 Git）",
        group: "常用操作",
        keywords: ["scratch", "temp", "sandbox", "临时"],
      },
      {
        id: "action:quick-open-file",
        label: "快速打开工作区文件…",
        group: "常用操作",
        keywords: ["file", "open", "search", "find", "code", "文件"],
        shortcut: "mod+p",
      },
      {
        id: "action:shortcuts",
        label: "查看快捷键列表",
        group: "视图",
        keywords: ["keys", "help", "hotkeys", "shortcuts", "快捷键"],
        shortcut: "mod+/",
      },
      {
        id: "action:settle-all-done",
        label: `一键标记全部已完成 (${fleetCounts().done})`,
        group: "常用操作",
        keywords: ["inbox", "clear", "done", "settle", "已处理"],
        disabled: fleetCounts().done === 0,
      },
      ...projectScriptsData().slice(0, 12).map((script) => ({
        id: `script:${script.name}`,
        label: `运行脚本：${script.name}`,
        group: "项目脚本",
        keywords: ["run", "npm", "pnpm", "make", "script", script.command, "脚本"],
      })),
      {
        id: "action:next-blocked",
        label: `跳转到下一个待处理事项 (${fleetCounts().blocked})`,
        group: "常用操作",
        keywords: ["approve", "attention", "inbox", "blocked", "待处理"],
        shortcut: "mod+j",
        disabled: fleetCounts().blocked === 0,
      },
      {
        id: "action:toggle-terminal",
        label: stageMode() === "chat" ? "展开底部终端" : "收起底部终端",
        group: "终端",
        keywords: ["pty", "shell", "herdr", "pane", "终端"],
        shortcut: "mod+`",
      },
      {
        id: "action:split-terminal-h",
        label: "向右分屏终端",
        group: "终端",
        keywords: ["pane", "split", "herdr", "分屏"],
        shortcut: "mod+d",
      },
      {
        id: "action:zoom-terminal",
        label: "放大 / 还原当前终端窗格",
        group: "终端",
        keywords: ["pane", "zoom", "maximize", "放大"],
        shortcut: "mod+shift+z",
      },
      ...ptyPresets().map((preset) => ({
        id: `pty-preset:${preset.id}`,
        label: `在终端中启动 ${preset.label}`,
        group: "终端",
        keywords: ["pty", "cli", "agent", preset.id, "终端"],
      })),
      {
        id: "action:toggle-review",
        label: inspectorOpen() ? "关闭右侧审阅抽屉" : "打开右侧审阅抽屉",
        group: "视图",
        keywords: ["diff", "changes", "inspector", "files", "审阅"],
        shortcut: "mod+shift+r",
      },
      {
        id: "action:open-changes",
        label: "查看代码变更与检查点",
        group: "视图",
        keywords: ["diff", "checkpoint", "patch", "变更"],
      },
      {
        id: "action:open-files",
        label: "浏览工作区文件",
        group: "视图",
        keywords: ["tree", "explorer", "code", "文件"],
      },
      {
        id: "action:open-agents",
        label: "查看子代理与终端",
        group: "视图",
        keywords: ["herdr", "subagent", "advisor", "代理"],
      },
      {
        id: "action:toggle-sidebar",
        label: sidebarCollapsed() ? "展开侧边栏" : "收起侧边栏",
        group: "视图",
        shortcut: "mod+b",
      },
      {
        id: "action:settings",
        label: "打开系统设置",
        group: "视图",
        keywords: ["provider", "model", "theme", "settings", "设置"],
      },
    ];

    if (connectInfo()?.restrictWorkspace === false) {
      list.push({
        id: "action:add-workspace",
        label: "添加工作区目录…",
        group: "常用操作",
        keywords: ["project", "folder", "repo", "工作区"],
      });
    }

    const activeId = activeSessionId();
    if (activeId) {
      const ptyOnly = isPtyThread(activeId);
      list.push(
        {
          id: "action:settle-active",
          label: "标记当前线程已处理",
          group: "当前线程",
          keywords: ["done", "archive", "inbox", "已处理"],
        },
        {
          id: "action:pin-active",
          label: isSessionPinned(activeId) ? "取消置顶当前线程" : "置顶当前线程",
          group: "当前线程",
          keywords: ["pin", "star", "favorite", "置顶"],
        },
      );
      if (!ptyOnly) {
        list.push(
          {
            id: "action:compact-active",
            label: "压缩当前线程上下文",
            group: "当前线程",
            keywords: ["compact", "context", "tokens", "压缩"],
          },
          {
            id: "action:fork-active",
            label: "从当前线程创建分支",
            group: "当前线程",
            keywords: ["fork", "branch", "duplicate", "分支"],
          },
          {
            id: "action:export-md",
            label: "复制当前对话为 Markdown",
            group: "当前线程",
            keywords: ["export", "copy", "markdown", "导出"],
          },
        );
      }
    }

    list.push(
      {
        id: "mode:build",
        label: "运行模式：构建 (Build)",
        group: "偏好设置",
        keywords: ["mode", "build", "edit", "构建"],
        checked: composerRunMode() === "build",
      },
      {
        id: "mode:plan",
        label: "运行模式：规划 (Plan)",
        group: "偏好设置",
        keywords: ["mode", "plan", "规划"],
        checked: composerRunMode() === "plan",
      },
      {
        id: "perm:unrestricted",
        label: "执行权限：自动（完全自主执行）",
        group: "偏好设置",
        keywords: ["permission", "auto", "unrestricted", "自动"],
        checked: effectivePermission() === "unrestricted",
      },
      {
        id: "perm:workspace",
        label: "执行权限：询问（工作区确认）",
        group: "偏好设置",
        keywords: ["permission", "ask", "workspace", "询问"],
        checked: effectivePermission() === "workspace",
      },
      {
        id: "perm:readonly",
        label: "执行权限：只读",
        group: "偏好设置",
        keywords: ["permission", "readonly", "只读"],
        checked: effectivePermission() === "readonly",
      },
      {
        id: "theme:system",
        label: "外观主题：跟随系统",
        group: "偏好设置",
        keywords: ["appearance", "theme", "system", "主题"],
        checked: (coreSettings()?.theme ?? "system") === "system",
      },
      {
        id: "theme:light",
        label: "外观主题：浅色",
        group: "偏好设置",
        keywords: ["appearance", "theme", "light", "浅色"],
        checked: coreSettings()?.theme === "light",
      },
      {
        id: "theme:dark",
        label: "外观主题：深色",
        group: "偏好设置",
        keywords: ["appearance", "theme", "dark", "深色"],
        checked: coreSettings()?.theme === "dark",
      },
      {
        id: "settings:superagent",
        label: "设置：超级代理与角色配置",
        group: "设置",
        keywords: ["superagent", "profile", "router", "worker", "github", "超级代理"],
      },
      {
        id: "settings:integrations",
        label: "设置：集成、MCP 与 Herdr",
        group: "设置",
        keywords: ["mcp", "plugin", "herdr", "hc", "集成"],
      },
      {
        id: "settings:security",
        label: "设置：安全、配对与设备",
        group: "设置",
        keywords: ["pair", "device", "cookie", "notifications", "安全"],
      },
    );

    for (const pane of ptyPanes()) {
      list.push({
        id: `pane:${pane.id}`,
        label: `${pane.title} · ${ptyReasonLabelZh(pane.reason)}`,
        group: "活跃终端",
        keywords: [pane.command, pane.cwd, pane.state, pane.preset],
      });
    }

    for (const project of projects()) {
      list.push(
        {
          id: `project-new-thread:${project.id}`,
          label: `在项目中新建线程：${project.name}`,
          group: "项目",
          keywords: [project.id, project.name, workspaceDisplayName(project.primaryWorkspace), "memory", "isolated", "项目"],
        },
        {
          id: `project-edit:${project.id}`,
          label: `编辑项目：${project.name}`,
          group: "项目",
          keywords: [project.id, project.name, "folders", "settings", "编辑"],
        },
      );
    }

    for (const session of visibleSessions()) {
      const att = attentionFor(session);
      const proj = projectById(session.projectId);
      const groupName = proj ? `项目 · ${proj.name}` : `线程 · ${workspaceDisplayName(session.originWorkspace || session.workspace)}`;
      list.push({
        id: `session:${session.id}`,
        label: session.title || "未命名线程",
        group: groupName,
        keywords: [proj?.name ?? "", workspaceDisplayName(session.originWorkspace || session.workspace), attentionLabel(att.state), att.reason, session.model].filter(Boolean),
        checked: session.id === activeId,
      });
    }

    return list;
  };

  const handleSelect = (id: string) => {
    close();
    if (id === "action:open-bot") void openBotSession();
    else if (id === "action:new-thread-dialog") openNewThreadDialog();
    else if (id === "action:new-project") openProjectDialog();
    else if (id.startsWith("project-new-thread:")) {
      const pid = id.slice("project-new-thread:".length);
      const proj = projectById(pid);
      openNewThreadDialog(proj?.primaryWorkspace, pid);
    } else if (id.startsWith("project-edit:")) {
      openProjectDialog(id.slice("project-edit:".length));
    } else if (id === "action:quick-open-file") quickOpenDialogOpen.set(true);
    else if (id === "action:shortcuts") shortcutsDialogOpen.set(true);
    else if (id === "action:settle-all-done") {
      const n = settleAllDone();
      if (n > 0) showToast(`已标记 ${n} 个已完成线程为已处理`);
    } else if (id.startsWith("script:")) {
      const name = id.slice("script:".length);
      const script = projectScriptsData().find((s) => s.name === name);
      if (script) {
        const cwd = activeSnapshot()?.workspace || activeThreadMeta()?.worktreePath || workspace();
        void spawnThreadPane({
          threadId: activeSessionId(),
          workspace: activeThreadMeta()?.repoRoot || cwd,
          cwd,
          command: script.command,
          title: script.name,
          openMode: "split",
        });
        showToast(`正在运行 ${script.name}`, { tone: "primary" });
      }
    } else if (id === "action:quick-thread") void createSession();
    else if (id === "action:new-scratch") void createThread({ isolation: "scratch" });
    else if (id === "action:next-blocked") jumpToNextBlocked();
    else if (id === "action:toggle-terminal") {
      setStageMode(stageMode() === "chat" ? "split" : "chat");
    } else if (id === "action:split-terminal-h") {
      const cwd = activeSnapshot()?.workspace || activeThreadMeta()?.worktreePath || workspace();
      void spawnThreadPane({ threadId: activeSessionId(), workspace: activeThreadMeta()?.repoRoot || cwd, cwd, preset: "shell", asSplit: "horizontal" });
    } else if (id === "action:zoom-terminal") {
      togglePaneZoom();
    } else if (id.startsWith("pty-preset:")) {
      const presetId = id.slice("pty-preset:".length);
      const cwd = activeSnapshot()?.workspace || activeThreadMeta()?.worktreePath || workspace();
      void spawnThreadPane({ threadId: activeSessionId(), workspace: activeThreadMeta()?.repoRoot || cwd, cwd, preset: presetId, openMode: "split" });
    } else if (id === "action:toggle-review") inspectorOpen.update((v) => !v);
    else if (id === "action:open-changes") openReview("changes");
    else if (id === "action:open-files") openReview("files");
    else if (id === "action:open-agents") openReview("agents");
    else if (id === "action:toggle-sidebar") sidebarCollapsed.update((v) => !v);
    else if (id === "action:settings") openSettings();
    else if (id === "settings:superagent") openSettings("superagent");
    else if (id === "settings:integrations") openSettings("integrations");
    else if (id === "settings:security") openSettings("security");
    else if (id === "action:add-workspace") workspaceBrowserOpen.set(true);
    else if (id === "action:settle-active") {
      const activeId = activeSessionId();
      if (activeId) settleSession(activeId);
    } else if (id === "action:pin-active") {
      const activeId = activeSessionId();
      if (activeId) void togglePinSession(activeId);
    } else if (id === "action:compact-active") {
      const activeId = activeSessionId();
      if (activeId) void compactSession(activeId);
    } else if (id === "action:fork-active") {
      const activeId = activeSessionId();
      if (activeId) void forkSession(activeId);
    } else if (id === "action:export-md") {
      const md = exportActiveSessionMarkdown();
      if (md) void Clipboard.writeText(md);
    } else if (id === "mode:build") composerRunMode.set("build");
    else if (id === "mode:plan") composerRunMode.set("plan");
    else if (id === "perm:unrestricted") void setPermissionMode("unrestricted");
    else if (id === "perm:workspace") void setPermissionMode("workspace");
    else if (id === "perm:readonly") void setPermissionMode("readonly");
    else if (id === "theme:system") void applyThemePreference("system");
    else if (id === "theme:light") void applyThemePreference("light");
    else if (id === "theme:dark") void applyThemePreference("dark");
    else if (id.startsWith("pane:")) {
      const paneId = id.slice("pane:".length);
      const pane = ptyPanes().find((p) => p.id === paneId);
      if (pane?.threadId) void selectSession(pane.threadId);
      focusPane(paneId, "terminal");
    } else if (id.startsWith("session:")) {
      void selectSession(id.slice("session:".length));
    }
  };

  const isRegular = () => horizontalSizeClass() === "regular";

  return (
    <Dialog
      open={commandPaletteOpen()}
      animation="fade"
      accessibilityLabel={ARIA_LABELS.commandPalette}
      onOpenChange={(event) => {
        if (!event.open) close();
      }}
      backdropClass="bg-black/35"
      class={`mx-auto w-full max-w-[540px] ${isRegular() ? "mt-20 px-4" : "mt-6 px-2.5"}`}
    >
      <View
        class="overflow-hidden rounded-(--radius-2xl) border border-border bg-surface-overlay"
        style={{ boxShadow: elevatedShadow() }}
      >
        <Command
          items={items()}
          query={query()}
          autoFocus
          placeholder="跳转到线程、工作区或执行操作…"
          accessibilityLabel={ARIA_LABELS.commandPalette}
          searchBarClass="flex-row items-center gap-2 border-b border-border-subtle px-3 py-2.5"
          searchClass="min-w-0 flex-1 bg-transparent text-[13px] leading-5 text-foreground placeholder:text-dim-foreground"
          searchPrefix={<Icon name="search" size="sm" tone="muted" />}
          listClass={isRegular() ? "max-h-[360px] p-1.5" : "max-h-[280px] p-1.5"}
          groupClass="px-2 pb-1 pt-2 text-[11px] font-semibold leading-4 text-muted-foreground"
          itemClass="w-full flex-row items-center justify-between gap-2 rounded-(--radius) px-2.5 py-2 focus:bg-surface-hover hover:bg-surface-hover"
          separatorClass="my-1 h-px bg-border-subtle"
          onQueryChange={(event) => query.set(event.query)}
          onSelect={(event) => handleSelect(event.id)}
          onCancel={close}
          renderItem={(entry) => (
            <View class="w-full flex-row items-center justify-between gap-2">
              <Text
                class={`min-w-0 flex-1 text-[12px] leading-4 ${entry.checked ? "font-semibold text-accent-text" : "text-foreground"}`}
                style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
              >
                {entry.label}
              </Text>
              <If when={Boolean(entry.shortcutLabel)}>
                <Kbd>{entry.shortcutLabel!}</Kbd>
              </If>
            </View>
          )}
          empty={(
            <View class="items-center justify-center py-8">
              <Text class={textClasses.secondary}>未找到匹配的线程或操作</Text>
            </View>
          )}
        />
      </View>
    </Dialog>
  );
}
