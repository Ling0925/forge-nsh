import { effect, horizontalSizeClass, keymap, Scroll, signal, Text, View, type ViewRef } from "nsh";
import { Button as BaseButton, ResizablePanel, Toggle, ToggleGroup } from "nsh/base";
import { buildAccessibleName } from "../../copy";
import type { PtyPaneSummary } from "../../pty-client";
import {
  activePaneId,
  clearSplit,
  closePane,
  isPaneBusy,
  paneSplitAxis,
  panesForThread,
  ptyPanes,
  ptyPresets,
  restartPaneById,
  secondaryPaneId,
  setStageMode,
  settlePaneById,
  spawnThreadPane,
  spawningPane,
  zoomedPaneId,
} from "../../pty-store";
import { projectScriptsData } from "../../review-store";
import { activeSessionId, activeSnapshot, activeThreadMeta, isPtyThread, workspace } from "../../store";
import { focusRingClass, motionClasses } from "../../theme";
import { resolveSplitPaneFocusSide, type SplitPaneSide } from "../../ui/aria";
import { Icon } from "../../ui/icon";
import { InlineConfirm } from "../../ui/inline-confirm";
import { CascadeMenu, type CascadeMenuItem } from "../../ui/menu";
import { SplitPanelGroup } from "../../ui/split-panel-group";
import { StatusIndicator } from "../../ui/status-indicator";
import { Tab, TabPanel, Tabs } from "../../ui/tabs";
import { TerminalPane } from "./TerminalPane";

function termBtnClass(regular: boolean, active = false): string {
  return `group flex-row items-center justify-center gap-1.5 rounded-(--radius) border border-transparent px-2.5 py-1 ${
    regular ? "min-h-8" : "min-h-9"
  } ${motionClasses.color} ${focusRingClass} ${
    active ? "bg-terminal-border text-terminal-fg" : "bg-transparent text-terminal-muted hover:bg-terminal-border hover:text-terminal-fg"
  } disabled:opacity-50`;
}

function termIconBtnClass(regular: boolean): string {
  return `group ${
    regular ? "size-8 min-h-8" : "size-9 min-h-9"
  } shrink-0 items-center justify-center rounded-(--radius) border border-transparent bg-transparent p-0 hover:bg-terminal-border active:bg-terminal-border ${motionClasses.color} ${focusRingClass} disabled:opacity-50`;
}

export function TerminalDock(props: { full?: boolean }) {
  const isRegular = () => horizontalSizeClass() === "regular";
  const focusedSide = signal<SplitPaneSide>("primary");
  const confirmClosePaneId = signal<string | undefined>();
  const tabRefs = new Map<string, ViewRef>();
  const threadId = () => activeSessionId();
  const threadCwd = () =>
    activeSnapshot()?.workspace ||
    activeThreadMeta()?.worktreePath ||
    activeThreadMeta()?.workspace ||
    workspace();

  const visiblePanes = (): readonly PtyPaneSummary[] => {
    const tid = threadId();
    const attached = panesForThread(tid);
    if (attached.length > 0) return attached;
    return ptyPanes().filter((p) => !p.threadId);
  };

  // Keep activePaneId aligned with the current thread's panes.
  effect(() => {
    const list = visiblePanes();
    const current = activePaneId();
    if (list.length === 0) return;
    if (!current || !list.some((p) => p.id === current)) {
      activePaneId.set(list[0]!.id);
    }
  });

  const primaryId = () => {
    const list = visiblePanes();
    const chosen = activePaneId();
    if (chosen && list.some((p) => p.id === chosen)) return chosen;
    return list[0]?.id;
  };

  const secondaryId = () => {
    const sec = secondaryPaneId();
    if (!sec || sec === primaryId()) return undefined;
    return visiblePanes().some((p) => p.id === sec) ? sec : undefined;
  };

  const zoomedId = () => {
    const z = zoomedPaneId();
    if (!z) return undefined;
    return visiblePanes().some((p) => p.id === z) ? z : undefined;
  };

  const launchPreset = (presetId: string, asSplit?: "horizontal" | "vertical") => {
    void spawnThreadPane({
      threadId: threadId(),
      workspace: activeThreadMeta()?.repoRoot || threadCwd(),
      cwd: threadCwd(),
      preset: presetId,
      openMode: props.full ? "terminal" : "split",
      asSplit,
    });
  };

  const spawnMenuItems = (): readonly CascadeMenuItem[] => {
    const items: CascadeMenuItem[] = ptyPresets().map((preset) => ({
      id: `preset:${preset.id}`,
      label: preset.label,
      icon: preset.isAgent ? "sparkles" : "terminal",
      onSelect: () => launchPreset(preset.id),
    }));
    const scripts = projectScriptsData().filter((script) => Boolean(script.argv?.length));
    if (scripts.length > 0) {
      items.push({
        id: "scripts-group",
        label: `运行项目脚本 (${scripts.length})`,
        icon: "bolt",
        children: scripts.slice(0, 14).map((script) => ({
          id: `script:${script.name}`,
          label: script.name,
          icon: "terminal",
          onSelect: () => {
            if (!script.argv?.length) return;
            void spawnThreadPane({
              threadId: threadId(),
              workspace: activeThreadMeta()?.repoRoot || threadCwd(),
              cwd: threadCwd(),
              argv: script.argv,
              title: script.name,
              openMode: props.full ? "terminal" : "split",
            });
          },
        })),
      });
    }
    return items;
  };

  const primaryPane = () => {
    const id = primaryId();
    return id ? visiblePanes().find((p) => p.id === id) : undefined;
  };
  const isSplitVisible = () =>
    isRegular() && zoomedId() === undefined && secondaryId() !== undefined;
  const focusedPaneId = () =>
    isSplitVisible() && focusedSide() === "secondary"
      ? (secondaryId() ?? primaryId())
      : (zoomedId() ?? primaryId());
  const focusedPane = () => {
    const id = focusedPaneId();
    return id ? visiblePanes().find((p) => p.id === id) : undefined;
  };
  effect(() => {
    focusedPaneId();
    confirmClosePaneId.set(undefined);
  });
  const isPurePty = () => isPtyThread(threadId());

  const selectTerminalTab = (paneId: string) => {
    if (secondaryId() === paneId) {
      // 点击或按键切换到副窗格标签只切换焦点，不销毁分屏
      focusedSide.set("secondary");
      if (zoomedPaneId()) zoomedPaneId.set(paneId);
    } else {
      focusedSide.set("primary");
      activePaneId.set(paneId);
      if (zoomedPaneId() && zoomedPaneId() !== paneId) zoomedPaneId.set(paneId);
    }
  };

  effect(() => {
    if (!isSplitVisible()) return;
    const unbindPrimary = keymap.bind("mod+alt+[", () => {
      focusedSide.set(resolveSplitPaneFocusSide(focusedSide(), "primary"));
    });
    const unbindSecondary = keymap.bind("mod+alt+]", () => {
      focusedSide.set(resolveSplitPaneFocusSide(focusedSide(), "secondary"));
    });
    return () => {
      unbindPrimary?.();
      unbindSecondary?.();
    };
  });

  // Collapse double-stacked dock + pane headers into ONE sleek 36px bar when a thread has a single pane on desktop.
  const singleUnifiedPane = () =>
    isRegular() && visiblePanes().length === 1 && secondaryId() === undefined;

  const renderDockControls = () => (
    <View class="shrink-0 flex-row items-center gap-1">
      <CascadeMenu
        items={spawnMenuItems()}
        placement={isRegular() ? "top" : "bottom"}
        align="end"
        accessibilityLabel="新建终端或 CLI 代理"
        triggerClass={termIconBtnClass(isRegular())}
        trigger={<Icon name="plus" size="xs" tone="inverse" class="opacity-80 group-hover:opacity-100" />}
      />
      <If when={isRegular() && !isPurePty()}>
        <BaseButton
          onPress={() => setStageMode(props.full ? "split" : "terminal")}
          accessibilityLabel={props.full ? "切换为分栏视图" : "切换为全屏终端"}
          class={termBtnClass(isRegular())}
        >
          <Text class="text-[12px] font-medium leading-4 text-terminal-muted group-hover:text-terminal-fg">
            {props.full ? "分栏" : "全屏"}
          </Text>
        </BaseButton>
      </If>
      <If when={!isPurePty()}>
        <BaseButton
          onPress={() => setStageMode("chat")}
          accessibilityLabel="收起终端面板"
          tooltip="收起终端面板，后台进程保持运行 (⌘`)"
          class={termIconBtnClass(isRegular())}
        >
          <Icon name="chevron-down" size="xs" tone="inverse" class="opacity-70 group-hover:opacity-100" />
        </BaseButton>
      </If>
    </View>
  );

  return (
    <View class="h-full min-h-0 w-full flex-1 border-t border-terminal-border bg-terminal-bg text-terminal-fg">
      <If when={!singleUnifiedPane()}>
        <View
          class={`flex-row items-center justify-between gap-1.5 border-b border-terminal-border bg-terminal-bg ${
            isRegular() ? "px-3 py-1" : "px-2.5 py-1"
          }`}
          style={{ minHeight: isRegular() ? 36 : 40 }}
        >
          <Scroll horizontal contentClass="flex-row items-center gap-1" class="min-w-0 flex-1">
            <If when={visiblePanes().length > 0}>
              <Tabs
                items={visiblePanes().map((p) => ({ id: p.id }))}
                activeId={focusedPaneId() ?? ""}
                onSelect={selectTerminalTab}
                orientation="horizontal"
                accessibilityLabel="终端标签页"
                getTabRef={(id) => tabRefs.get(id)}
                class="flex-row items-center gap-1"
              >
                <Each of={visiblePanes()} key={(p) => p.id}>
                  {(pane) => {
                    const selected = () => focusedPaneId() === pane().id;
                    return (
                      <Tab
                        ref={(el) => { tabRefs.set(pane().id, el); }}
                        selected={selected()}
                        tabId={`terminal-tab-${pane().id}`}
                        controls={`terminal-panel-${pane().id}`}
                        onPress={() => selectTerminalTab(pane().id)}
                        accessibilityLabel={`切换到终端 ${pane().title}`}
                        class={`group flex-row items-center gap-1.5 rounded-(--radius) px-2.5 py-1 ${
                          isRegular() ? "min-h-8" : "min-h-9"
                        } ${motionClasses.color} ${focusRingClass} ${
                          selected() ? "bg-terminal-border text-terminal-fg" : "bg-transparent text-terminal-muted hover:bg-terminal-border/60 hover:text-terminal-fg"
                        }`}
                      >
                        <StatusIndicator state={pane().state} size="sm" surface="terminal" />
                        <Text class={`text-[12px] leading-4 ${selected() ? "font-semibold text-terminal-fg" : "text-terminal-muted group-hover:text-terminal-fg"}`}>
                          {pane().title}
                        </Text>
                      </Tab>
                    );
                  }}
                </Each>
              </Tabs>
            </If>
            <If when={visiblePanes().length === 0}>
              <Text class="text-[12px] leading-4 text-terminal-muted">暂无活跃终端</Text>
            </If>
          </Scroll>

          <View class="shrink-0 flex-row items-center gap-1">
            <If when={focusedPane() !== undefined}>
              <InlineConfirm
                armed={confirmClosePaneId() === focusedPane()!.id}
                onArmedChange={(armed) => confirmClosePaneId.set(armed ? focusedPane()!.id : undefined)}
                variant="ghost"
                size="icon"
                confirmSize="xs"
                surface="terminal"
                confirmLabel="确认关闭"
                busy={isPaneBusy(focusedPane()!.id)}
                disabled={isPaneBusy(focusedPane()!.id)}
                accessibilityLabel={`关闭终端 ${focusedPane()!.title}`}
                tooltip="关闭并结束当前终端进程"
                class="shrink-0 flex-nowrap gap-1"
                triggerClass={termIconBtnClass(isRegular())}
                triggerChildren={<Icon name="close" size="xs" tone="inverse" class="opacity-65 group-hover:opacity-100" />}
                onConfirm={() => void closePane(focusedPane()!.id)}
              />
            </If>
            <If when={isSplitVisible()}>
              <ToggleGroup accessibilityLabel="分屏窗格焦点" class="flex-row items-center gap-0.5">
                <Toggle
                  pressed={focusedSide() === "primary"}
                  onChange={(event) => {
                    if (event.pressed || focusedSide() !== "primary") {
                      focusedSide.set("primary");
                    }
                  }}
                  accessibilityLabel={buildAccessibleName("主窗格", "聚焦主分屏窗格")}
                  tooltip="聚焦主分屏窗格 (⌘⌥[)"
                  class={termBtnClass(isRegular(), focusedSide() === "primary")}
                >
                  <Text class={`text-[12px] font-medium leading-4 ${focusedSide() === "primary" ? "text-terminal-fg" : "text-terminal-muted group-hover:text-terminal-fg"}`}>
                    主窗格
                  </Text>
                </Toggle>
                <Toggle
                  pressed={focusedSide() === "secondary"}
                  onChange={(event) => {
                    if (event.pressed || focusedSide() !== "secondary") {
                      focusedSide.set("secondary");
                    }
                  }}
                  accessibilityLabel={buildAccessibleName("副窗格", "聚焦副分屏窗格")}
                  tooltip="聚焦副分屏窗格 (⌘⌥])"
                  class={termBtnClass(isRegular(), focusedSide() === "secondary")}
                >
                  <Text class={`text-[12px] font-medium leading-4 ${focusedSide() === "secondary" ? "text-terminal-fg" : "text-terminal-muted group-hover:text-terminal-fg"}`}>
                    副窗格
                  </Text>
                </Toggle>
              </ToggleGroup>
            </If>
            <If when={!isRegular() && primaryPane()?.exited === true}>
              <BaseButton
                disabled={isPaneBusy(primaryId())}
                onPress={() => {
                  const id = primaryId();
                  if (id) void restartPaneById(id);
                }}
                accessibilityLabel="重启终端"
                class={termIconBtnClass(isRegular())}
              >
                <Icon name="refresh" size="xs" tone="inverse" class="opacity-85 group-hover:opacity-100" />
              </BaseButton>
            </If>
            <If when={!isRegular() && (primaryPane()?.state === "done" || primaryPane()?.state === "blocked")}>
              <BaseButton
                onPress={() => {
                  const id = primaryId();
                  if (id) void settlePaneById(id);
                }}
                accessibilityLabel="标记终端已处理"
                class={termIconBtnClass(isRegular())}
              >
                <Icon name="check" size="xs" tone="inverse" class="opacity-85 group-hover:opacity-100" />
              </BaseButton>
            </If>
            <If when={isRegular() && secondaryId() !== undefined}>
              <BaseButton
                onPress={() => {
                  focusedSide.set("primary");
                  clearSplit();
                }}
                accessibilityLabel="取消分屏"
                class={termBtnClass(isRegular())}
              >
                <Text class="text-[12px] font-medium leading-4 text-terminal-muted group-hover:text-terminal-fg">
                  取消分屏
                </Text>
              </BaseButton>
            </If>
            <If when={isRegular() && primaryId() !== undefined}>
              <BaseButton
                disabled={spawningPane()}
                onPress={() => launchPreset("shell", paneSplitAxis())}
                accessibilityLabel={paneSplitAxis() === "horizontal" ? "左右分屏" : "上下分屏"}
                tooltip="分屏终端窗格 (⌘D)"
                class={termBtnClass(isRegular())}
              >
                <Text class="text-[12px] font-medium leading-4 text-terminal-muted group-hover:text-terminal-fg">
                  {paneSplitAxis() === "horizontal" ? "左右分屏" : "上下分屏"}
                </Text>
              </BaseButton>
            </If>
            {renderDockControls()}
          </View>
        </View>
      </If>

      <If
        when={primaryId() !== undefined}
        else={(
          <View class="flex-1 items-center justify-center gap-4 p-6">
            <Text class="text-[13px] leading-5 text-terminal-muted" style={{ textAlign: "center" }}>
              在当前工作区启动持久化终端或 CLI 代理
            </Text>
            <View class="flex-row flex-wrap justify-center gap-2">
              <Each of={ptyPresets()} key={(p) => p.id}>
                {(preset) => (
                  <BaseButton
                    disabled={spawningPane()}
                    onPress={() => launchPreset(preset().id)}
                    class={`flex-row items-center gap-2 rounded-(--radius) border px-3 py-1.5 ${
                      isRegular() ? "min-h-8" : "min-h-9"
                    } ${motionClasses.color} ${focusRingClass} ${
                      preset().id === "shell"
                        ? "border-transparent bg-primary text-primary-foreground hover:bg-primary-hover"
                        : "border-terminal-border bg-terminal-border/60 text-terminal-fg hover:bg-terminal-border"
                    } disabled:opacity-50`}
                  >
                    <Icon
                      name={preset().isAgent ? "sparkles" : "terminal"}
                      size="xs"
                      tone="inverse"
                    />
                    <Text class={`text-[13px] font-medium leading-4 ${preset().id === "shell" ? "text-primary-foreground" : "text-terminal-fg"}`}>
                      {preset().label}
                    </Text>
                  </BaseButton>
                )}
              </Each>
            </View>
          </View>
        )}
      >
        <TabPanel
          panelId={`terminal-panel-${focusedPaneId() ?? "empty"}`}
          labelledBy={focusedPaneId() ? `terminal-tab-${focusedPaneId()}` : undefined}
          accessibilityLabel={focusedPane()?.title ?? "终端"}
          class="min-h-0 flex-1"
        >
          <If
            when={!isSplitVisible()}
            else={(
              <SplitPanelGroup
                axis={paneSplitAxis()}
                tone="terminal"
                class="min-h-0 flex-1"
              >
                <ResizablePanel minSize={180}>
                  <View
                    class={`h-full min-h-0 flex-1 border-t-2 ${focusedSide() === "primary" ? "border-primary" : "border-transparent"}`}
                  >
                    <TerminalPane
                      paneId={primaryId()!}
                      splitSide="primary"
                      isFocusedSide={focusedSide() === "primary"}
                      onFocusSide={() => focusedSide.set("primary")}
                    />
                  </View>
                </ResizablePanel>
                <ResizablePanel minSize={180}>
                  <View
                    class={`h-full min-h-0 flex-1 border-t-2 ${focusedSide() === "secondary" ? "border-primary" : "border-transparent"}`}
                  >
                    <TerminalPane
                      paneId={secondaryId()!}
                      splitSide="secondary"
                      isFocusedSide={focusedSide() === "secondary"}
                      onFocusSide={() => focusedSide.set("secondary")}
                    />
                  </View>
                </ResizablePanel>
              </SplitPanelGroup>
            )}
          >
            <TerminalPane
              paneId={zoomedId() ?? primaryId()!}
              compactHeader={!isRegular()}
              unifiedBar={singleUnifiedPane()}
              dockControls={singleUnifiedPane() ? renderDockControls() : undefined}
            />
          </If>
        </TabPanel>
      </If>
    </View>
  );
}
