import {
  Clipboard,
  colorScheme,
  computed,
  effect,
  horizontalSizeClass,
  type InputRef,
  type KeyEvent,
  Scroll,
  type ScrollEvent,
  type ScrollRef,
  signal,
  Text,
  View,
} from "nsh";
import { Button as BaseButton } from "nsh/base";
import { ARIA_LABELS, ptyReasonLabelZh, REASONING_OPTIONS_ZH } from "../copy";
import { attentionLabel, workspaceDisplayName } from "../fleet";
import { errorText } from "../format";
import { computeScrollIntoViewOffset } from "../header-model";
import type { ReasoningEffort } from "../protocol";
import { focusPane, ptyPanes, ptyPresets, setStageMode, spawnThreadPane, stageMode, togglePaneZoom } from "../pty-store";
import { projectScriptsData } from "../review-store";
import {
  activeSessionId,
  activeSnapshot,
  activeThreadMeta,
  applyThemePreference,
  applyThemePreset,
  attentionFor,
  closeAllModals,
  commandPaletteOpen,
  compactSession,
  composerModelOverride,
  composerRunMode,
  connectInfo,
  coreSettings,
  createSession,
  createThread,
  effectivePermission,
  exportActiveSessionMarkdown,
  fleetCounts,
  focusComposer,
  forkSession,
  inspectorOpen,
  isPtyThread,
  isSessionPinned,
  jumpToNextBlocked,
  navHistory,
  openBotSession,
  openNewThreadDialog,
  openPendingBoard,
  openProjectDialog,
  openReview,
  openSettings,
  projectById,
  projects,
  quickOpenDialogOpen,
  saveSettings,
  selectableModels,
  selectSession,
  setPermissionMode,
  settingsWritable,
  settleAllDone,
  settleSession,
  shortcutsDialogOpen,
  sidebarCollapsed,
  themePreset,
  toggleInspectorDrawer,
  togglePinSession,
  toggleSidebarDrawer,
  transcriptSearchOpen,
  viewportHeight,
  visibleSessions,
  workspace,
  workspaceBrowserOpen,
} from "../store";
import { elevatedShadow, focusRingClass, motionClasses, textClasses } from "../theme";
import { showToast } from "../toast";
import {
  type CommandPaletteItemLike,
  filterAndGroupCommandPaletteItems,
  formatCommandShortcut,
  resolveThemeToggleTarget,
  selectRecentThreadIds,
} from "../triage-model";
import { Button, createCombobox, Icon, isImeComposingEvent, Kbd, ModalDialog, SearchInput } from "../ui";

export function CommandPalette() {
  const combobox = createCombobox("command-palette");
  const isRegular = () => horizontalSizeClass() === "regular";
  const tight = () => !isRegular() || viewportHeight() < 760;
  const query = signal("");
  const highlightedId = signal<string | undefined>(undefined);
  let searchInputRef: InputRef | undefined;
  let scrollRef: ScrollRef | undefined;
  let scrollOffsetY = 0;
  let scrollViewportHeight = 0;
  let fallbackViewportHeight = 344;
  const sectionTops = new Map<string, number>();
  const rowBounds = new Map<string, { group: string; y: number; height: number }>();

  const close = () => {
    commandPaletteOpen.set(false);
    query.set("");
    highlightedId.set(undefined);
    scrollOffsetY = 0;
    sectionTops.clear();
    rowBounds.clear();
  };

  const rawItems = computed((): CommandPaletteItemLike[] => {
    if (!commandPaletteOpen()) return [];
    const activeId = activeSessionId();
    const currentScheme = colorScheme();
    const nextToggleScheme = resolveThemeToggleTarget(currentScheme);
    const currentModel = composerModelOverride() ?? activeSnapshot()?.model ?? coreSettings()?.model;
    const currentReasoning = coreSettings()?.reasoningEffort ?? "default";
    const sessionsList = visibleSessions();
    const sessionById = new Map(sessionsList.map((session) => [session.id, session]));
    const recentIds = selectRecentThreadIds(navHistory(), activeId, new Set(sessionById.keys()), 5);
    const recentIdSet = new Set(recentIds);

    const raw: CommandPaletteItemLike[] = [];

    // 最近线程（来自导航历史）
    for (const sid of recentIds) {
      const session = sessionById.get(sid);
      if (!session) continue;
      const att = attentionFor(session);
      const proj = projectById(session.projectId);
      const scope = proj ? proj.name : workspaceDisplayName(session.originWorkspace || session.workspace);
      raw.push({
        id: `session:${session.id}`,
        label: `${session.title || "未命名线程"} · ${scope}`,
        group: "最近线程",
        keywords: ["recent", "最近", scope, attentionLabel(att.state), att.reason, session.model].filter(Boolean),
        checked: session.id === activeId,
      });
    }

    // 常用操作
    raw.push(
      {
        id: "action:open-pending-board",
        label: fleetCounts().total > 0 ? `打开统一待处理看板 (${fleetCounts().total})` : "打开统一待处理看板",
        group: "常用操作",
        keywords: ["triage", "inbox", "pending", "board", "kanban", "待处理", "看板"],
        shortcut: "mod+shift+p",
      },
      {
        id: "action:toggle-theme",
        label: nextToggleScheme === "dark" ? "切换浅色/深色主题 · 转为深色" : "切换浅色/深色主题 · 转为浅色",
        group: "常用操作",
        keywords: ["theme", "dark", "light", "appearance", "toggle", "切换浅色", "切换深色", "主题", "浅色", "深色"],
      },
      {
        id: "action:transcript-search",
        label: "对话内搜索",
        group: "常用操作",
        keywords: ["find", "search", "transcript", "message", "对话内搜索", "搜索", "⌘⇧F"],
        shortcut: "mod+shift+f",
      },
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
        id: "action:settle-all-done",
        label: `一键标记全部已完成 (${fleetCounts().done})`,
        group: "常用操作",
        keywords: ["inbox", "clear", "done", "settle", "已处理"],
        disabled: fleetCounts().done === 0,
      },
      {
        id: "action:next-blocked",
        label: `跳转到下一个待处理事项 (${fleetCounts().blocked})`,
        group: "常用操作",
        keywords: ["approve", "attention", "inbox", "blocked", "待处理"],
        shortcut: "mod+j",
        disabled: fleetCounts().blocked === 0,
      },
    );

    if (connectInfo()?.restrictWorkspace === false) {
      raw.push({
        id: "action:add-workspace",
        label: "添加工作区目录…",
        group: "常用操作",
        keywords: ["project", "folder", "repo", "工作区"],
      });
    }

    // 当前线程
    if (activeId) {
      const ptyOnly = isPtyThread(activeId);
      raw.push(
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
        raw.push(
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

    // 视图
    raw.push(
      {
        id: "action:shortcuts",
        label: "查看快捷键列表",
        group: "视图",
        keywords: ["keys", "help", "hotkeys", "shortcuts", "快捷键"],
        shortcut: "mod+/",
      },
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
    );

    // 切换模型
    for (const model of selectableModels().slice(0, 12)) {
      raw.push({
        id: `model:${model}`,
        label: `切换模型：${model}`,
        group: "切换模型",
        keywords: ["model", "llm", "provider", model, "模型"],
        checked: model === currentModel,
      });
    }

    // 推理深度
    for (const opt of REASONING_OPTIONS_ZH) {
      raw.push({
        id: `reasoning:${opt.value}`,
        label: `推理深度：${opt.title}`,
        group: "推理深度",
        keywords: ["reasoning", "effort", "thinking", opt.value, opt.title, "推理"],
        checked: currentReasoning === opt.value,
        disabled: !settingsWritable(),
      });
    }

    // 偏好设置
    raw.push(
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
        id: "theme-preset:default",
        label: "配色方案：默认",
        group: "偏好设置",
        keywords: ["appearance", "theme", "preset", "default", "palette", "配色", "默认", "主题"],
        checked: themePreset() === "default",
      },
      {
        id: "theme-preset:claude",
        label: "配色方案：Claude",
        group: "偏好设置",
        keywords: ["appearance", "theme", "preset", "claude", "anthropic", "warm", "terracotta", "配色", "主题"],
        checked: themePreset() === "claude",
      },
    );

    // 项目脚本
    for (const script of projectScriptsData().filter((s) => Boolean(s.argv?.length)).slice(0, 12)) {
      raw.push({
        id: `script:${script.name}`,
        label: `运行脚本：${script.name}`,
        group: "项目脚本",
        keywords: ["run", "npm", "pnpm", "make", "script", script.command, "脚本"],
      });
    }

    // 终端
    raw.push(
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
    );

    // 活跃终端
    for (const pane of ptyPanes()) {
      raw.push({
        id: `pane:${pane.id}`,
        label: `${pane.title} · ${ptyReasonLabelZh(pane.reason)}`,
        group: "活跃终端",
        keywords: [pane.command, pane.cwd, pane.state, pane.preset],
      });
    }

    // 项目
    for (const project of projects()) {
      raw.push(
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

    // 设置
    raw.push(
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

    // 全部线程（跳过已在「最近线程」中展示的条目以避免重复）
    for (const session of sessionsList) {
      if (recentIdSet.has(session.id)) continue;
      const att = attentionFor(session);
      const proj = projectById(session.projectId);
      const groupName = proj ? `项目 · ${proj.name}` : `线程 · ${workspaceDisplayName(session.originWorkspace || session.workspace)}`;
      raw.push({
        id: `session:${session.id}`,
        label: session.title || "未命名线程",
        group: groupName,
        keywords: [proj?.name ?? "", workspaceDisplayName(session.originWorkspace || session.workspace), attentionLabel(att.state), att.reason, session.model].filter(Boolean),
        checked: session.id === activeId,
      });
    }

    return raw;
  });

  const filtered = computed(() => filterAndGroupCommandPaletteItems(rawItems(), query()));

  const activeHighlightId = computed(() => {
    const enabled = filtered().enabledIds;
    if (enabled.length === 0) return undefined;
    const current = highlightedId();
    if (current && enabled.includes(current)) return current;
    return enabled[0];
  });

  effect(() => {
    const open = commandPaletteOpen();
    if (!open) {
      return combobox.scheduleSync({
        open: false,
        inputRef: searchInputRef,
        listboxLabel: ARIA_LABELS.commandPalette,
        activeOptionId: undefined,
        options: [],
      });
    }
    const items = filtered().flatItems;
    const activeId = activeHighlightId();
    return combobox.scheduleSync({
      open: true,
      inputRef: searchInputRef,
      listboxLabel: ARIA_LABELS.commandPalette,
      activeOptionId: activeId ? combobox.optionId(activeId) : undefined,
      options: items.map((item) => ({
        id: combobox.optionId(item.id),
        selected: !item.disabled && activeId === item.id,
        disabled: item.disabled,
      })),
    });
  });

  const handleSelect = (id: string) => {
    close();
    if (id === "action:open-pending-board") openPendingBoard();
    else if (id === "action:toggle-theme") {
      const next = resolveThemeToggleTarget(colorScheme());
      void applyThemePreference(next);
      showToast(next === "dark" ? "已切换为深色主题" : "已切换为浅色主题");
    } else if (id === "action:transcript-search") {
      transcriptSearchOpen.set(true);
    } else if (id === "action:open-bot") void openBotSession();
    else if (id === "action:new-thread-dialog") {
      closeAllModals("newThread");
      openNewThreadDialog();
    } else if (id === "action:new-project") {
      closeAllModals("project");
      openProjectDialog();
    } else if (id.startsWith("project-new-thread:")) {
      const pid = id.slice("project-new-thread:".length);
      const proj = projectById(pid);
      closeAllModals("newThread");
      openNewThreadDialog(proj?.primaryWorkspace, pid);
    } else if (id.startsWith("project-edit:")) {
      closeAllModals("project");
      openProjectDialog(id.slice("project-edit:".length));
    } else if (id === "action:quick-open-file") {
      closeAllModals("quickOpen");
      quickOpenDialogOpen.set(true);
    } else if (id === "action:shortcuts") {
      closeAllModals("shortcuts");
      shortcutsDialogOpen.set(true);
    } else if (id === "action:settle-all-done") {
      settleAllDone();
    } else if (id.startsWith("script:")) {
      const name = id.slice("script:".length);
      const script = projectScriptsData().find((s) => s.name === name);
      if (script?.argv?.length) {
        const cwd = activeSnapshot()?.workspace || activeThreadMeta()?.worktreePath || workspace();
        void spawnThreadPane({
          threadId: activeSessionId(),
          workspace: activeThreadMeta()?.repoRoot || cwd,
          cwd,
          argv: script.argv,
          title: script.name,
          openMode: "split",
        });
        showToast(`正在运行 ${script.name}`, { tone: "primary" });
      }
    } else if (id === "action:quick-thread") {
      void createSession().catch((error) => {
        showToast(errorText(error), { tone: "danger" });
      });
    } else if (id === "action:new-scratch") {
      void createThread({ isolation: "scratch" }).catch((error) => {
        showToast(errorText(error), { tone: "danger" });
      });
    } else if (id === "action:next-blocked") jumpToNextBlocked();
    else if (id === "action:toggle-terminal") {
      setStageMode(stageMode() === "chat" ? (isRegular() ? "split" : "terminal") : "chat");
    } else if (id === "action:split-terminal-h") {
      const cwd = activeSnapshot()?.workspace || activeThreadMeta()?.worktreePath || workspace();
      void spawnThreadPane({ threadId: activeSessionId(), workspace: activeThreadMeta()?.repoRoot || cwd, cwd, preset: "shell", asSplit: "horizontal" });
    } else if (id === "action:zoom-terminal") {
      togglePaneZoom();
    } else if (id.startsWith("pty-preset:")) {
      const presetId = id.slice("pty-preset:".length);
      const cwd = activeSnapshot()?.workspace || activeThreadMeta()?.worktreePath || workspace();
      void spawnThreadPane({ threadId: activeSessionId(), workspace: activeThreadMeta()?.repoRoot || cwd, cwd, preset: presetId, openMode: "split" });
    } else if (id === "action:toggle-review") toggleInspectorDrawer();
    else if (id === "action:open-changes") openReview("changes");
    else if (id === "action:open-files") openReview("files");
    else if (id === "action:open-agents") openReview("agents");
    else if (id === "action:toggle-sidebar") toggleSidebarDrawer();
    else if (id === "action:settings") openSettings();
    else if (id === "settings:superagent") openSettings("superagent");
    else if (id === "settings:integrations") openSettings("integrations");
    else if (id === "settings:security") openSettings("security");
    else if (id === "action:add-workspace") {
      closeAllModals("workspaceBrowser");
      workspaceBrowserOpen.set(true);
    } else if (id === "action:settle-active") {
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
    } else if (id.startsWith("model:")) {
      const model = id.slice("model:".length);
      composerModelOverride.set(model);
      showToast(`已切换模型：${model}`);
    } else if (id.startsWith("reasoning:")) {
      const value = id.slice("reasoning:".length) as ReasoningEffort;
      const opt = REASONING_OPTIONS_ZH.find((item) => item.value === value);
      if (settingsWritable()) {
        void saveSettings({ settings: { reasoningEffort: value } }).then(
          () => showToast(`推理深度已设为：${opt?.title ?? value}`),
          () => showToast("更新推理深度失败", { tone: "danger" }),
        );
      }
    } else if (id === "mode:build") composerRunMode.set("build");
    else if (id === "mode:plan") composerRunMode.set("plan");
    else if (id === "perm:unrestricted") void setPermissionMode("unrestricted");
    else if (id === "perm:workspace") void setPermissionMode("workspace");
    else if (id === "perm:readonly") void setPermissionMode("readonly");
    else if (id === "theme:system") {
      void applyThemePreference("system");
      showToast("已切换为跟随系统主题");
    } else if (id === "theme:light") {
      void applyThemePreference("light");
      showToast("已切换为浅色主题");
    } else if (id === "theme:dark") {
      void applyThemePreference("dark");
      showToast("已切换为深色主题");
    } else if (id === "theme-preset:default") {
      applyThemePreset("default");
      showToast("已切换为默认配色");
    } else if (id === "theme-preset:claude") {
      applyThemePreset("claude");
      showToast("已切换为 Claude 配色");
    } else if (id.startsWith("pane:")) {
      const paneId = id.slice("pane:".length);
      const pane = ptyPanes().find((p) => p.id === paneId);
      if (pane?.threadId) void selectSession(pane.threadId);
      focusPane(paneId, "terminal");
    } else if (id.startsWith("session:")) {
      void selectSession(id.slice("session:".length));
    }
  };

  const submitHighlighted = () => {
    const target = activeHighlightId();
    if (target) handleSelect(target);
  };

  const scrollItemIntoView = (itemId: string | undefined) => {
    if (!itemId) return;
    const measured = rowBounds.get(itemId);
    if (!measured) return;
    const itemTop = (sectionTops.get(measured.group) ?? 0) + measured.y;
    const viewportHeightPx = scrollViewportHeight > 0 ? scrollViewportHeight : fallbackViewportHeight;
    const nextY = computeScrollIntoViewOffset({
      itemTop,
      itemHeight: measured.height,
      scrollOffsetY,
      viewportHeight: viewportHeightPx,
      padding: 4,
    });
    if (nextY !== undefined) {
      scrollOffsetY = nextY;
      scrollRef?.scrollTo({ y: nextY, animated: false });
    }
  };

  const handleKeyDown = (event: KeyEvent) => {
    if (event.key === "Escape" || event.key === "escape") {
      if (!isImeComposingEvent(event)) close();
      return;
    }
    const enabled = filtered().enabledIds;
    if (enabled.length === 0) return;
    const current = activeHighlightId();
    const currentIdx = current ? enabled.indexOf(current) : 0;
    if (event.key === "ArrowDown") {
      const nextId = enabled[(currentIdx + 1) % enabled.length];
      highlightedId.set(nextId);
      scrollItemIntoView(nextId);
      return;
    }
    if (event.key === "ArrowUp") {
      const nextId = enabled[(currentIdx - 1 + enabled.length) % enabled.length];
      highlightedId.set(nextId);
      scrollItemIntoView(nextId);
      return;
    }
    if (event.key === "Home") {
      const nextId = enabled[0];
      highlightedId.set(nextId);
      scrollItemIntoView(nextId);
      return;
    }
    if (event.key === "End") {
      const nextId = enabled[enabled.length - 1];
      highlightedId.set(nextId);
      scrollItemIntoView(nextId);
    }
  };

  return (
    <ModalDialog
      open={commandPaletteOpen()}
      accessibilityLabel={ARIA_LABELS.commandPalette}
      onClose={close}
      initialFocusRef={() => searchInputRef}
      focusScope="command-palette"
      fallbackFocus={focusComposer}
      layout={() => ({
        preferredMaxWidth: 540,
        preferredTopMargin: 64,
        preferredScrollMaxHeight: tight() ? 264 : 344,
        chromeHeight: 140,
      })}
    >
      {(modal) => {
        fallbackViewportHeight = modal.scrollMaxHeight;
        return (
      <View
        captureKeys={["up", "down", "home", "end", "escape"]}
        onKeyDown={handleKeyDown}
        class="w-full min-w-0 overflow-hidden rounded-(--radius-2xl) border border-border bg-surface-overlay"
        style={{ boxShadow: elevatedShadow(), maxHeight: modal.cardMaxHeight }}
      >
        <SearchInput
          testID={combobox.inputHostId}
          ref={(el) => { searchInputRef = el; }}
          iconSize="sm"
          insetFocus
          autoFocus
          value={query()}
          onChange={(event) => {
            query.set(event.value);
            highlightedId.set(undefined);
            scrollOffsetY = 0;
            scrollRef?.scrollTo({ y: 0, animated: false });
          }}
          onKeyPress={(event) => {
            if (event.key === "Escape" && !isImeComposingEvent(event)) close();
          }}
          onSubmit={submitHighlighted}
          placeholder="跳转到线程、工作区或执行操作…"
          accessibilityLabel={ARIA_LABELS.commandPalette}
          containerClass="gap-2.5 border-b border-border-subtle px-4 py-3"
          inputClass="text-[14px] leading-5"
        >
          <Button
            variant="ghost"
            size="icon"
            class={isRegular() ? "size-8 min-h-8 shrink-0" : "size-9 min-h-9 shrink-0"}
            onPress={close}
            accessibilityLabel="关闭命令面板"
          >
            <Icon name="close" size="xs" tone="muted" />
          </Button>
        </SearchInput>

        <View testID={combobox.listboxHostId} class="p-2">
          <Scroll
            ref={(ref) => { scrollRef = ref; }}
            role="listbox"
            accessibilityLabel={ARIA_LABELS.commandPalette}
            class="w-full min-w-0"
            style={{ maxHeight: modal.scrollMaxHeight }}
            contentClass="gap-2"
            scrollEventThrottle={16}
            onLayout={(event) => {
              scrollViewportHeight = event.bounds.size.height;
            }}
            onScroll={(event: ScrollEvent) => {
              scrollOffsetY = event.offset.y;
              if (event.size.height > 0) scrollViewportHeight = event.size.height;
            }}
            onScrollEnd={(event) => {
              scrollOffsetY = event.offset.y;
            }}
          >
            <If
              when={filtered().sections.length > 0}
              else={(
                <View class="items-center justify-center py-8">
                  <Text class={textClasses.secondary}>未找到匹配的线程或操作</Text>
                </View>
              )}
            >
              <Each of={filtered().sections} key={(section) => section.group}>
                {(section, sectionIdx) => (
                  <View
                    class="gap-1"
                    onLayout={(event) => {
                      sectionTops.set(section().group, event.bounds.origin.y);
                    }}
                  >
                    <If when={sectionIdx() > 0}>
                      <View class="my-1 h-px bg-border-subtle" />
                    </If>
                    <View class="h-6 justify-center px-2.5">
                      <Text class="text-[12px] font-medium leading-4 text-muted-foreground">
                        {section().group}
                      </Text>
                    </View>
                    <Each of={section().items} key={(item) => item.id}>
                      {(item) => {
                        const isHighlighted = () => !item().disabled && activeHighlightId() === item().id;
                        const shortcutLabel = () => formatCommandShortcut(item().shortcut);
                        return (
                          <BaseButton
                            role="option"
                            disabled={item().disabled}
                            selected={isHighlighted()}
                            onLayout={(event) => {
                              rowBounds.set(item().id, {
                                group: section().group,
                                y: event.bounds.origin.y,
                                height: event.bounds.size.height,
                              });
                            }}
                            onMouseEnter={() => {
                              if (!item().disabled) highlightedId.set(item().id);
                            }}
                            onPress={() => {
                              if (!item().disabled) handleSelect(item().id);
                            }}
                            accessibilityLabel={item().label}
                            class={`h-9 w-full flex-row items-center justify-between gap-2 rounded-(--radius) px-2.5 ${motionClasses.color} ${focusRingClass} ${
                              isHighlighted() ? "bg-surface-hover" : "bg-transparent hover:bg-surface-hover"
                            } disabled:opacity-45`}
                          >
                            <View class="min-w-0 flex-1 flex-row items-center gap-2">
                              <Text
                                class={`min-w-0 flex-1 text-[13px] leading-5 ${
                                  item().checked ? "font-semibold text-accent-text" : "text-foreground"
                                }`}
                                style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                              >
                                {item().label}
                              </Text>
                              <If when={item().checked === true}>
                                <Icon name="check" size="xs" tone="accent" />
                              </If>
                            </View>
                            <If when={shortcutLabel() !== undefined}>
                              <Kbd>{shortcutLabel()!}</Kbd>
                            </If>
                          </BaseButton>
                        );
                      }}
                    </Each>
                  </View>
                )}
              </Each>
            </If>
          </Scroll>
        </View>
      </View>
        );
      }}
    </ModalDialog>
  );
}
