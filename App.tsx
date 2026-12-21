import "./src/fonts";
import { effect, horizontalSizeClass, keymap, mount, Notifications, Text, View, type ViewRef } from "nsh";
import { Button as BaseButton, ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { Head } from "nsh/web";
import { CenterHeader } from "./src/components/CenterHeader";
import { CommandPalette } from "./src/components/CommandPalette";
import { Composer } from "./src/components/Composer";
import { ConnectionBanner } from "./src/components/ConnectionBanner";
import { RenameThreadDialog, WorkspaceBrowserDialog } from "./src/components/Dialogs";
import { Inspector } from "./src/components/Inspector";
import { NewThreadDialog } from "./src/components/NewThreadDialog";
import { PairingScreen } from "./src/components/PairingScreen";
import { PendingBoardDialog } from "./src/components/PendingBoardDialog";
import { ProjectDialog } from "./src/components/ProjectDialog";
import { QuickOpenDialog } from "./src/components/QuickOpenDialog";
import { SettingsScreen } from "./src/components/Settings";
import { ShortcutsDialog } from "./src/components/ShortcutsDialog";
import { Sidebar } from "./src/components/Sidebar";
import { TerminalDock } from "./src/components/terminal/TerminalDock";
import { ToastHost } from "./src/components/ToastHost";
import { Transcript } from "./src/components/Transcript";
import { resolveEffectiveStageMode, resolveWorkbenchLayout } from "./src/header-model";
import { shouldShowConnectionBanner } from "./src/shell-layout";
import {
  authError,
  authPhase,
  gitPulseTick,
  holdPairingGate,
  lastGitPulse,
  panesForThread,
  setStageMode,
  spawnThreadPane,
  stageMode,
  terminalDockSize,
  togglePaneZoom,
} from "./src/pty-store";
import {
  invalidateWorkspaceFileIndex,
  refreshGitForActive,
  refreshGitSummaryBatch,
  resetFilesForSession,
} from "./src/review-store";
import {
  activeAttention,
  activeRun,
  activeSessionId,
  activeSnapshot,
  activeThreadMeta,
  answerApproval,
  backgroundSubmitAndNew,
  boot,
  closeAllModals,
  commandPaletteOpen,
  connectionState,
  dismissAllBlockedNotices,
  fleetCounts,
  focusComposer,
  inspectorOpen,
  isBotSessionActive,
  isPtyThread,
  jumpToNextBlocked,
  navigateBack,
  navigateForward,
  openNewThreadDialog,
  openPendingBoard,
  pendingBoardOpen,
  quickOpenDialogOpen,
  reviewWidth,
  setReviewWidth,
  setSidebarWidth,
  setViewportSize,
  setViewportWidth,
  settingsOpen,
  settleSession,
  shortcutsDialogOpen,
  sidebarCollapsed,
  sidebarOpen,
  sidebarWidth,
  stepAdjacentThread,
  threadMetaFor,
  toggleInspectorDrawer,
  toggleSidebarDrawer,
  transcriptSearchOpen,
  viewportWidth,
  visibleSessions,
  workspace,
} from "./src/store";
import { elevatedShadow, focusRingClass, motionClasses, resizeHandleClass, resizeHandleThumbClass } from "./src/theme";
import { applyDocumentLanguage, Button, focusLandmarkTarget, Heading, Icon, ModalDrawer, StatusMessage, TabPanel } from "./src/ui";

function CenterStage(props: { mainRef?: (ref: ViewRef) => void }) {
  const layout = () => resolveWorkbenchLayout(viewportWidth(), horizontalSizeClass());
  const isCompact = () => !layout().dockSidebar;
  const dockInspector = () => layout().dockInspector;
  const effectiveStage = () =>
    resolveEffectiveStageMode({
      stageMode: stageMode(),
      isRegular: horizontalSizeClass() === "regular",
      isPtyThread: isPtyThread(activeSessionId()),
    });
  const activeDismissableBlocked = () =>
    activeAttention()?.state === "blocked" && activeAttention()?.dismissable === true;

  const activeStageTab = (): { id: string; label: string } => {
    if (isBotSessionActive()) return { id: "main-stage-tab-dispatcher", label: "调度中心" };
    if (effectiveStage() === "terminal") return { id: "main-stage-tab-terminal", label: "终端" };
    return { id: "main-stage-tab-workbench", label: "工作台" };
  };

  return (
    <View class="relative h-full min-w-0 flex-1 bg-background">
      <CenterHeader />
      <View
        ref={(el) => props.mainRef?.(el)}
        role="main"
        testID="workbench-main"
        accessibilityLabel="工作台主内容"
        class="min-h-0 flex-1"
      >
      <StatusMessage politeness="polite" when={isCompact() && fleetCounts().blocked > 0}>
        <View class="flex-row items-center justify-between gap-2 border-b border-border-subtle bg-surface-soft px-3 py-1">
          <BaseButton
            onPress={() => void jumpToNextBlocked()}
            accessibilityLabel="跳转到下一个待处理事项"
            class={`min-h-9 min-w-0 flex-1 flex-row items-center gap-2 rounded-(--radius) py-1 ${focusRingClass}`}
          >
            <View class="size-2 shrink-0 rounded-full bg-danger" />
            <Text class="min-w-0 flex-1 text-[13px] font-semibold leading-5 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
              {fleetCounts().blocked} 项待处理
            </Text>
          </BaseButton>
          <View class="shrink-0 flex-row items-center gap-2">
            <If when={activeDismissableBlocked()}>
              <Button
                variant="secondary"
                size="xs"
                label={fleetCounts().blocked > 1 ? "全部忽略" : "忽略"}
                onPress={() => {
                  if (fleetCounts().blocked > 1) {
                    dismissAllBlockedNotices();
                  } else {
                    const id = activeSessionId();
                    if (id) settleSession(id);
                  }
                }}
              />
            </If>
            <Button
              variant="ghost"
              size="xs"
              label={fleetCounts().blocked === 1 && activeDismissableBlocked() ? "完成" : "查看"}
              onPress={() => void jumpToNextBlocked()}
            />
          </View>
        </View>
      </StatusMessage>
      <TabPanel
        panelId="main-stage-panel"
        labelledBy={activeStageTab().id}
        accessibilityLabel={activeStageTab().label}
        class="min-h-0 flex-1"
      >
        <If when={effectiveStage() === "chat"}>
          <View class="min-h-0 flex-1">
            <Transcript />
            <Composer />
          </View>
        </If>
        <If when={effectiveStage() === "terminal"}>
          <View class="min-h-0 flex-1">
            <TerminalDock full />
          </View>
        </If>
        <If when={effectiveStage() === "split"}>
          <ResizablePanelGroup
            axis="vertical"
            class="min-h-0 flex-1"
            handleClass="bg-border-subtle group-hover:bg-border-strong group-active:bg-primary transition-colors"
          >
            <ResizablePanel minSize={180}>
              <View class="h-full min-h-0 flex-1">
                <Transcript />
                <Composer />
              </View>
            </ResizablePanel>
            <ResizablePanel
              fixed
              size={terminalDockSize()}
              minSize={150}
              maxSize={560}
              onResize={(event) => terminalDockSize.set(Math.round(event.size))}
            >
              <TerminalDock />
            </ResizablePanel>
          </ResizablePanelGroup>
        </If>
      </TabPanel>
      </View>
      <If when={dockInspector() && !inspectorOpen()}>
        <View class="pointer-events-none absolute bottom-0 right-0 top-11 z-10 justify-center">
          <BaseButton
            onPress={() => inspectorOpen.set(true)}
            accessibilityLabel="展开审阅抽屉"
            tooltip="展开审阅抽屉 (⌘⇧R)"
            class={`group pointer-events-auto h-14 w-8 items-center justify-center rounded-l-(--radius) hover:bg-surface-hover/60 ${motionClasses.color} ${focusRingClass}`}
          >
            <View class="h-8 w-[3px] rounded-full bg-border-strong transition-colors group-hover:bg-foreground/70" />
          </BaseButton>
        </View>
      </If>
    </View>
  );
}

function Workbench() {
  const isRegular = () => horizontalSizeClass() === "regular";
  const layout = () => resolveWorkbenchLayout(viewportWidth(), horizontalSizeClass());
  const dockSidebar = () => layout().dockSidebar;
  const dockInspector = () => layout().dockInspector;
  let compactSidebarCloseRef: ViewRef | undefined;
  let compactInspectorCloseRef: ViewRef | undefined;
  let mainLandmarkRef: ViewRef | undefined;

  const skipToMain = () => {
    focusLandmarkTarget(mainLandmarkRef, "workbench-main");
  };

  effect(() => {
    if (dockSidebar()) sidebarOpen.set(false);
  });

  effect(() => {
    if (!dockSidebar() && sidebarOpen() && inspectorOpen()) {
      sidebarOpen.set(false);
    }
  });

  const currentCwd = () =>
    activeSnapshot()?.workspace ||
    activeThreadMeta()?.worktreePath ||
    activeThreadMeta()?.workspace ||
    workspace();

  const toggleTerminalDock = () => {
    const mode = stageMode();
    if (mode === "chat") {
      const targetMode = isRegular() ? "split" : "terminal";
      setStageMode(targetMode);
      const tid = activeSessionId();
      if (panesForThread(tid).length === 0) {
        void spawnThreadPane({
          threadId: tid,
          workspace: activeThreadMeta()?.repoRoot || currentCwd(),
          cwd: currentCwd(),
          preset: "shell",
          openMode: targetMode,
        });
      }
    } else {
      setStageMode("chat");
    }
  };

  // Reset session-scoped file & git review state on active session changes even while Inspector is unmounted.
  let lastResetSessionId: string | undefined;
  effect(() => {
    const id = activeSessionId();
    if (id === lastResetSessionId) return;
    lastResetSessionId = id;
    queueMicrotask(() => {
      if (activeSessionId() === id) resetFilesForSession();
    });
  });

  // Ensure workspace Git status loads cleanly even on an empty workbench before any thread exists.
  let lastEmptyWorkspaceGitKey = "";
  effect(() => {
    const id = activeSessionId();
    const ws = workspace();
    if (!id && ws) {
      if (ws === lastEmptyWorkspaceGitKey) return;
      lastEmptyWorkspaceGitKey = ws;
      queueMicrotask(() => {
        if (!activeSessionId() && workspace() === ws) {
          void refreshGitForActive();
        }
      });
    } else {
      lastEmptyWorkspaceGitKey = "";
    }
  });

  // Workspace-filtered debounced Git refresh on PTY completion pulses (avoids cross-repo storms).
  let gitPulseTimer: ReturnType<typeof setTimeout> | undefined;
  effect(() => {
    const pulse = lastGitPulse();
    if (pulse.tick <= 0) return;
    invalidateWorkspaceFileIndex(pulse.workspace);
    const activeId = activeSessionId();
    const activeRoot = activeThreadMeta()?.repoRoot || currentCwd();
    const matchesThread = !pulse.threadId || pulse.threadId === activeId;
    const matchesWorkspace =
      !pulse.workspace ||
      !activeRoot ||
      pulse.workspace === activeRoot ||
      activeRoot.startsWith(`${pulse.workspace}/`) ||
      pulse.workspace.startsWith(`${activeRoot}/`);
    if (!matchesThread && !matchesWorkspace) return;
    if (gitPulseTimer !== undefined) clearTimeout(gitPulseTimer);
    gitPulseTimer = setTimeout(() => {
      gitPulseTimer = undefined;
      void refreshGitForActive({ fresh: true });
    }, 400);
  });

  let summaryBatchTimer: ReturnType<typeof setTimeout> | undefined;
  let lastSummaryKey = "";
  let lastSummaryPulse = 0;
  effect(() => {
    const pulse = gitPulseTick();
    const list = visibleSessions();
    if (list.length === 0) return;
    const uniquePaths = Array.from(new Set(
      list
        .filter((s) => threadMetaFor(s.id)?.isolation !== "scratch")
        .map((s) => threadMetaFor(s.id)?.worktreePath || s.workspace)
        .filter((p): p is string => Boolean(p)),
    )).sort();
    if (uniquePaths.length === 0) return;
    const key = uniquePaths.join("\n");
    if (key === lastSummaryKey && pulse === lastSummaryPulse) return;
    lastSummaryKey = key;
    lastSummaryPulse = pulse;
    if (summaryBatchTimer !== undefined) clearTimeout(summaryBatchTimer);
    summaryBatchTimer = setTimeout(() => {
      summaryBatchTimer = undefined;
      void refreshGitSummaryBatch(uniquePaths);
    }, 2200);
  });

  keymap.bind({
    "mod+k": () => {
      const next = !commandPaletteOpen();
      if (next) closeAllModals("commandPalette");
      commandPaletteOpen.set(next);
    },
    "mod+p": () => {
      const next = !quickOpenDialogOpen();
      if (next) closeAllModals("quickOpen");
      quickOpenDialogOpen.set(next);
    },
    "mod+/": () => {
      const next = !shortcutsDialogOpen();
      if (next) closeAllModals("shortcuts");
      shortcutsDialogOpen.set(next);
    },
    "mod+shift+p": () => {
      if (pendingBoardOpen()) pendingBoardOpen.set(false);
      else openPendingBoard();
    },
    "mod+l": () => {
      const effective = resolveEffectiveStageMode({
        stageMode: stageMode(),
        isRegular: isRegular(),
        isPtyThread: isPtyThread(activeSessionId()),
      });
      if (effective === "terminal" && !isPtyThread(activeSessionId())) {
        setStageMode(isRegular() ? "split" : "chat");
      }
      focusComposer();
    },
    "mod+shift+f": () => {
      transcriptSearchOpen.update((v) => !v);
    },
    "alt+[": () => {
      void navigateBack();
    },
    "alt+]": () => {
      void navigateForward();
    },
    "mod+shift+y": () => {
      if (activeRun().pendingApproval) void answerApproval(true);
    },
    "mod+shift+n": () => {
      if (activeRun().pendingApproval) void answerApproval(false);
    },
    "mod+[": () => stepAdjacentThread(-1),
    "mod+]": () => stepAdjacentThread(1),
    "mod+j": () => {
      jumpToNextBlocked();
    },
    "mod+n": () => {
      closeAllModals("newThread");
      openNewThreadDialog();
    },
    "mod+b": () => toggleSidebarDrawer(),
    "mod+shift+r": () => toggleInspectorDrawer(),
    "mod+enter": () => {
      void backgroundSubmitAndNew();
    },
    "mod+`": toggleTerminalDock,
    "mod+d": () => {
      void spawnThreadPane({
        threadId: activeSessionId(),
        workspace: activeThreadMeta()?.repoRoot || currentCwd(),
        cwd: currentCwd(),
        preset: "shell",
        asSplit: "horizontal",
      });
    },
    "mod+shift+d": () => {
      void spawnThreadPane({
        threadId: activeSessionId(),
        workspace: activeThreadMeta()?.repoRoot || currentCwd(),
        cwd: currentCwd(),
        preset: "shell",
        asSplit: "vertical",
      });
    },
    "mod+shift+z": () => togglePaneZoom(),
    "mod+1": () => {
      if (!isPtyThread(activeSessionId())) setStageMode("chat");
    },
    "mod+2": () => {
      if (!isPtyThread(activeSessionId())) setStageMode(isRegular() ? "split" : "terminal");
    },
    "mod+3": () => {
      setStageMode("terminal");
    },
  });

  return (
    <View
      class="relative h-full w-full overflow-hidden bg-background"
      onLayout={(event) => setViewportWidth(Math.round(event.bounds.size.width))}
    >
      <BaseButton
        onPress={skipToMain}
        accessibilityLabel="跳转到主内容"
        class={`sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-2 focus:z-50 focus:flex-row focus:items-center focus:rounded-(--radius) focus:border focus:border-border focus:bg-surface-overlay focus:px-3 focus:py-2 ${motionClasses.color} ${focusRingClass}`}
      >
        <Text class="text-[13px] font-semibold leading-5 text-foreground">跳转到主内容</Text>
      </BaseButton>
      <If when={dockSidebar()} else={<CenterStage mainRef={(ref) => { mainLandmarkRef = ref; }} />}>
        <If
          when={dockInspector()}
          else={(
            <ResizablePanelGroup
              axis="horizontal"
              class="h-full w-full"
              handleClass={resizeHandleClass}
              handleThumbClass={resizeHandleThumbClass}
            >
              <ResizablePanel
                fixed
                visible={!sidebarCollapsed()}
                size={sidebarWidth()}
                minSize={220}
                maxSize={340}
                onResize={(event) => setSidebarWidth(event.size)}
              >
                <If when={!sidebarCollapsed()}>
                  <Sidebar />
                </If>
              </ResizablePanel>

              <ResizablePanel minSize={360}>
                <CenterStage mainRef={(ref) => { mainLandmarkRef = ref; }} />
              </ResizablePanel>
            </ResizablePanelGroup>
          )}
        >
          <ResizablePanelGroup
            axis="horizontal"
            class="h-full w-full"
            handleClass={resizeHandleClass}
            handleThumbClass={resizeHandleThumbClass}
          >
            <ResizablePanel
              fixed
              visible={!sidebarCollapsed()}
              size={sidebarWidth()}
              minSize={220}
              maxSize={340}
              onResize={(event) => setSidebarWidth(event.size)}
            >
              <If when={!sidebarCollapsed()}>
                <Sidebar />
              </If>
            </ResizablePanel>

            <ResizablePanel minSize={360}>
              <CenterStage mainRef={(ref) => { mainLandmarkRef = ref; }} />
            </ResizablePanel>

            <ResizablePanel
              fixed
              visible={inspectorOpen()}
              size={reviewWidth()}
              minSize={360}
              maxSize={640}
              onResize={(event) => setReviewWidth(event.size)}
            >
              <If when={inspectorOpen()}>
                <Inspector />
              </If>
            </ResizablePanel>
          </ResizablePanelGroup>
        </If>
      </If>

      <ModalDrawer
        open={!dockSidebar() && sidebarOpen()}
        side="left"
        accessibilityLabel="工作区与会话导航"
        width={Math.min(300, Math.round(viewportWidth() * 0.84))}
        maxWidth={300}
        initialFocusRef={() => compactSidebarCloseRef}
        focusScope="sidebar-drawer"
        fallbackFocus={focusComposer}
        onClose={() => sidebarOpen.set(false)}
      >
        <Sidebar compact closeButtonRef={(ref) => { compactSidebarCloseRef = ref; }} />
      </ModalDrawer>

      <ModalDrawer
        open={!dockInspector() && inspectorOpen()}
        side="right"
        accessibilityLabel="审阅抽屉"
        width={Math.min(400, Math.round(viewportWidth() * 0.92))}
        maxWidth={400}
        initialFocusRef={() => compactInspectorCloseRef}
        focusScope="inspector-drawer"
        fallbackFocus={focusComposer}
        onClose={() => inspectorOpen.set(false)}
      >
        <Inspector compact closeButtonRef={(ref) => { compactInspectorCloseRef = ref; }} />
      </ModalDrawer>

      <CommandPalette />
      <QuickOpenDialog />
      <ShortcutsDialog />
      <NewThreadDialog />
      <ProjectDialog />
      <WorkspaceBrowserDialog />
      <RenameThreadDialog />
      <PendingBoardDialog />
    </View>
  );
}

function BootLoadingShell() {
  return (
    <View
      role="main"
      accessibilityLabel="正在检查访问状态"
      class="h-full w-full items-center justify-center bg-background px-4 py-6"
    >
      <View class="items-center gap-3">
        <Icon name="shield" size="lg" tone="muted" />
        <Text class="text-[13px] leading-5 text-muted-foreground" role="status">
          正在检查访问状态…
        </Text>
      </View>
    </View>
  );
}

function BootErrorShell() {
  const isRegular = () => horizontalSizeClass() === "regular";

  return (
    <View
      role="main"
      accessibilityLabel="无法验证访问状态"
      class={`h-full w-full items-center justify-center bg-background ${isRegular() ? "p-6" : "px-3 py-4"}`}
    >
      <View
        class={`w-full max-w-[400px] gap-5 rounded-(--radius-2xl) border border-border bg-surface-overlay ${isRegular() ? "p-8" : "px-4 py-5"}`}
        style={{ boxShadow: elevatedShadow() }}
      >
        <View class="items-center gap-3">
          <Icon name="alert" size="lg" tone="danger" />
          <Heading level={1} variant="heading" style={{ textAlign: "center" }}>
            无法验证访问状态
          </Heading>
          <Text class="text-[13px] leading-5 text-muted-foreground" role="alert" style={{ textAlign: "center" }}>
            {authError() ?? "请检查网络连接或服务端状态后重试"}
          </Text>
        </View>
        <Button
          variant="primary"
          size="md"
          icon="refresh"
          label="重试连接"
          onPress={() => void boot()}
        />
      </View>
    </View>
  );
}

function App() {
  // Declare primary Simplified Chinese document language for WCAG 2.2 SC 3.1.1 / H57.
  applyDocumentLanguage("zh-CN");
  // Components run once in NSH; boot is idempotent and owned by the store.
  queueMicrotask(() => void boot());
  const needsPairing = () => authPhase() === "pairing_required" && !holdPairingGate();

  let prevBlocked = 0;
  effect(() => {
    const blocked = fleetCounts().blocked;
    if (blocked > prevBlocked) {
      void Notifications.permission().then((perm) => {
        if (perm === "granted") {
          void Notifications.show({
            id: "forge-nsh-attention",
            title: "Forge NSH 有待处理事项",
            body: `当前有 ${blocked} 项任务需要你介入确认`,
          });
        }
      }).catch(() => {});
    }
    prevBlocked = blocked;
  });

  const pageTitle = () => {
    const counts = fleetCounts();
    if (counts.blocked > 0) return `(${counts.blocked}) Forge NSH`;
    if (counts.working > 0) return `● Forge NSH`;
    return "Forge NSH";
  };

  const layout = () => resolveWorkbenchLayout(viewportWidth(), horizontalSizeClass());

  const inAuthenticatedShell = () =>
    authPhase() !== "checking" && authPhase() !== "error" && !needsPairing();

  const bannerVisible = () =>
    inAuthenticatedShell() &&
    shouldShowConnectionBanner({
      connectionState: connectionState(),
      needsPairing: needsPairing(),
    });

  const blockedBannerVisible = () =>
    inAuthenticatedShell() && !settingsOpen() && !layout().dockSidebar && fleetCounts().blocked > 0;

  return (
    <View
      class="h-full w-full overflow-hidden bg-background"
      onLayout={(event) => setViewportSize(event.bounds.size.width, event.bounds.size.height)}
    >
      <Head title={pageTitle()} />
      <If
        when={authPhase() === "checking"}
        else={(
          <If
            when={authPhase() === "error"}
            else={(
              <If
                when={needsPairing()}
                else={(
                  <View class="h-full w-full flex-col overflow-hidden bg-background">
                    <ConnectionBanner needsPairing={needsPairing()} />
                    <View class="min-h-0 flex-1 overflow-hidden">
                      <If when={settingsOpen()} else={<Workbench />}>
                        <SettingsScreen />
                      </If>
                    </View>
                  </View>
                )}
              >
                <PairingScreen />
              </If>
            )}
          >
            <BootErrorShell />
          </If>
        )}
      >
        <BootLoadingShell />
      </If>
      <ToastHost
        bannerVisible={bannerVisible()}
        blockedBannerVisible={blockedBannerVisible()}
        settingsOpen={inAuthenticatedShell() && settingsOpen()}
      />
    </View>
  );
}

mount(App);
