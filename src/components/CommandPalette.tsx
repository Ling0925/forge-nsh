import { Clipboard, horizontalSizeClass, signal, Text, View } from "nsh";
import { Command, type CommandItem, Dialog } from "nsh/base";
import { attentionLabel, workspaceDisplayName } from "../fleet";
import { focusPane, ptyPanes, ptyPresets, spawnThreadPane, stageMode, togglePaneZoom } from "../pty-store";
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
        label: "Open Bot (Main Dispatcher)",
        group: "Actions",
        keywords: ["bot", "dispatcher", "coordinator", "main", "route"],
      },
      {
        id: "action:new-thread-dialog",
        label: "New thread (Worktree / Scratch / Multi-model)…",
        group: "Actions",
        keywords: ["create", "worktree", "branch", "scratch", "parallel", "model"],
        shortcut: "mod+n",
      },
      {
        id: "action:new-project",
        label: "New project (isolated memory & multi-folder)…",
        group: "Actions",
        keywords: ["project", "memory", "isolated", "folder", "workspace"],
      },
      {
        id: "action:quick-thread",
        label: "Quick thread in current workspace",
        group: "Actions",
        keywords: ["create", "session", "fast"],
      },
      {
        id: "action:new-scratch",
        label: "New scratch thread (no Git)",
        group: "Actions",
        keywords: ["scratch", "temp", "sandbox"],
      },
      {
        id: "action:quick-open-file",
        label: "Quick open file in workspace…",
        group: "Actions",
        keywords: ["file", "open", "search", "find", "code"],
        shortcut: "mod+p",
      },
      {
        id: "action:shortcuts",
        label: "Show keyboard shortcuts",
        group: "View",
        keywords: ["keys", "help", "hotkeys", "shortcuts"],
        shortcut: "mod+/",
      },
      {
        id: "action:settle-all-done",
        label: `Settle all completed (${fleetCounts().done})`,
        group: "Actions",
        keywords: ["inbox", "clear", "done", "settle"],
        disabled: fleetCounts().done === 0,
      },
      ...projectScriptsData().slice(0, 12).map((script) => ({
        id: `script:${script.name}`,
        label: `Run script: ${script.name}`,
        group: "Scripts",
        keywords: ["run", "npm", "pnpm", "make", "script", script.command],
      })),
      {
        id: "action:next-blocked",
        label: `Jump to next blocked (${fleetCounts().blocked})`,
        group: "Actions",
        keywords: ["approve", "attention", "inbox", "blocked"],
        shortcut: "mod+j",
        disabled: fleetCounts().blocked === 0,
      },
      {
        id: "action:toggle-terminal",
        label: stageMode() === "chat" ? "Open terminal dock" : "Hide terminal dock",
        group: "Terminal",
        keywords: ["pty", "shell", "herdr", "pane"],
        shortcut: "mod+`",
      },
      {
        id: "action:split-terminal-h",
        label: "Split terminal right",
        group: "Terminal",
        keywords: ["pane", "split", "herdr"],
        shortcut: "mod+d",
      },
      {
        id: "action:zoom-terminal",
        label: "Zoom / unzoom terminal pane",
        group: "Terminal",
        keywords: ["pane", "zoom", "maximize"],
        shortcut: "mod+shift+z",
      },
      ...ptyPresets().map((preset) => ({
        id: `pty-preset:${preset.id}`,
        label: `Open ${preset.label} in terminal`,
        group: "Terminal",
        keywords: ["pty", "cli", "agent", preset.id],
      })),
      {
        id: "action:toggle-review",
        label: inspectorOpen() ? "Close review drawer" : "Open review drawer",
        group: "View",
        keywords: ["diff", "changes", "inspector", "files"],
        shortcut: "mod+shift+r",
      },
      {
        id: "action:open-changes",
        label: "Review changes & checkpoints",
        group: "View",
        keywords: ["diff", "checkpoint", "patch"],
      },
      {
        id: "action:open-files",
        label: "Browse workspace files",
        group: "View",
        keywords: ["tree", "explorer", "code"],
      },
      {
        id: "action:open-agents",
        label: "Inspect sub-agents",
        group: "View",
        keywords: ["herdr", "subagent", "advisor"],
      },
      {
        id: "action:toggle-sidebar",
        label: sidebarCollapsed() ? "Show sidebar" : "Hide sidebar",
        group: "View",
        shortcut: "mod+b",
      },
      {
        id: "action:settings",
        label: "Open settings",
        group: "View",
        keywords: ["provider", "model", "theme"],
      },
    ];

    if (connectInfo()?.restrictWorkspace === false) {
      list.push({
        id: "action:add-workspace",
        label: "Add workspace directory",
        group: "Actions",
        keywords: ["project", "folder", "repo"],
      });
    }

    const activeId = activeSessionId();
    if (activeId) {
      const ptyOnly = isPtyThread(activeId);
      list.push(
        {
          id: "action:settle-active",
          label: "Settle current thread",
          group: "Thread",
          keywords: ["done", "archive", "inbox"],
        },
        {
          id: "action:pin-active",
          label: isSessionPinned(activeId) ? "Unpin current thread" : "Pin current thread to top",
          group: "Thread",
          keywords: ["pin", "star", "favorite"],
        },
      );
      if (!ptyOnly) {
        list.push(
          {
            id: "action:compact-active",
            label: "Compact current thread context",
            group: "Thread",
            keywords: ["compact", "context", "tokens"],
          },
          {
            id: "action:fork-active",
            label: "Fork current thread",
            group: "Thread",
            keywords: ["fork", "branch", "duplicate"],
          },
          {
            id: "action:export-md",
            label: "Copy thread transcript as Markdown",
            group: "Thread",
            keywords: ["export", "copy", "markdown"],
          },
        );
      }
    }

    list.push(
      {
        id: "mode:build",
        label: "Run mode: Build",
        group: "Preferences",
        keywords: ["mode", "build", "edit"],
        checked: composerRunMode() === "build",
      },
      {
        id: "mode:plan",
        label: "Run mode: Plan",
        group: "Preferences",
        keywords: ["mode", "plan"],
        checked: composerRunMode() === "plan",
      },
      {
        id: "perm:unrestricted",
        label: "Execution mode: Auto (full access)",
        group: "Preferences",
        keywords: ["permission", "auto", "unrestricted"],
        checked: effectivePermission() === "unrestricted",
      },
      {
        id: "perm:workspace",
        label: "Execution mode: Ask (workspace)",
        group: "Preferences",
        keywords: ["permission", "ask", "workspace"],
        checked: effectivePermission() === "workspace",
      },
      {
        id: "perm:readonly",
        label: "Execution mode: Read only",
        group: "Preferences",
        keywords: ["permission", "readonly"],
        checked: effectivePermission() === "readonly",
      },
      {
        id: "theme:system",
        label: "Theme: System",
        group: "Preferences",
        keywords: ["appearance", "theme", "system"],
        checked: (coreSettings()?.theme ?? "system") === "system",
      },
      {
        id: "theme:light",
        label: "Theme: Light",
        group: "Preferences",
        keywords: ["appearance", "theme", "light"],
        checked: coreSettings()?.theme === "light",
      },
      {
        id: "theme:dark",
        label: "Theme: Dark",
        group: "Preferences",
        keywords: ["appearance", "theme", "dark"],
        checked: coreSettings()?.theme === "dark",
      },
      {
        id: "settings:superagent",
        label: "Settings: Super-agent & Profiles",
        group: "Settings",
        keywords: ["superagent", "profile", "router", "worker", "github"],
      },
      {
        id: "settings:integrations",
        label: "Settings: Integrations, MCP & Herdr",
        group: "Settings",
        keywords: ["mcp", "plugin", "herdr", "hc"],
      },
      {
        id: "settings:security",
        label: "Settings: Security, Pairing & Devices",
        group: "Settings",
        keywords: ["pair", "device", "cookie", "notifications"],
      },
    );

    for (const pane of ptyPanes()) {
      list.push({
        id: `pane:${pane.id}`,
        label: `${pane.title} · ${pane.reason}`,
        group: "Active Terminals",
        keywords: [pane.command, pane.cwd, pane.state, pane.preset],
      });
    }

    for (const project of projects()) {
      list.push(
        {
          id: `project-new-thread:${project.id}`,
          label: `New thread in project: ${project.name}`,
          group: "Projects",
          keywords: [project.id, project.name, workspaceDisplayName(project.primaryWorkspace), "memory", "isolated"],
        },
        {
          id: `project-edit:${project.id}`,
          label: `Edit project: ${project.name}`,
          group: "Projects",
          keywords: [project.id, project.name, "folders", "settings"],
        },
      );
    }

    for (const session of visibleSessions()) {
      const att = attentionFor(session);
      const proj = projectById(session.projectId);
      const groupName = proj ? `Project · ${proj.name}` : `Threads · ${workspaceDisplayName(session.originWorkspace || session.workspace)}`;
      list.push({
        id: `session:${session.id}`,
        label: session.title || "Untitled thread",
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
      if (n > 0) showToast(`Settled ${n} completed ${n === 1 ? "thread" : "threads"}`);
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
        showToast(`Running ${script.name}`, { tone: "primary" });
      }
    } else if (id === "action:quick-thread") void createSession();
    else if (id === "action:new-scratch") void createThread({ isolation: "scratch" });
    else if (id === "action:next-blocked") jumpToNextBlocked();
    else if (id === "action:toggle-terminal") {
      stageMode.set(stageMode() === "chat" ? "split" : "chat");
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
      accessibilityLabel="Command palette"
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
          placeholder="Jump to thread, workspace, or action…"
          accessibilityLabel="Command palette"
          searchBarClass="flex-row items-center gap-2 border-b border-border-subtle px-3 py-2.5"
          searchClass="min-w-0 flex-1 bg-transparent text-[13px] leading-5 text-foreground placeholder:text-muted-foreground"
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
                class={`min-w-0 flex-1 text-[12px] leading-4 ${entry.checked ? "font-semibold text-primary" : "text-foreground"}`}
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
              <Text class={textClasses.secondary}>No matching threads or actions</Text>
            </View>
          )}
        />
      </View>
    </Dialog>
  );
}
