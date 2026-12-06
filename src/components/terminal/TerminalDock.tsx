import { effect, horizontalSizeClass, Scroll, signal, Text, View } from "nsh";
import { Button as BaseButton, ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { attentionDotClass } from "../../fleet";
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
import { focusRingClass, motionClasses, textClasses } from "../../theme";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { CascadeMenu, type CascadeMenuItem } from "../../ui/menu";
import { TerminalPane } from "./TerminalPane";

export function TerminalDock(props: { full?: boolean }) {
  const isRegular = () => horizontalSizeClass() === "regular";
  const focusedSide = signal<"primary" | "secondary">("primary");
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
    const scripts = projectScriptsData();
    if (scripts.length > 0) {
      items.push({
        id: "scripts-group",
        label: `运行项目脚本 (${scripts.length})`,
        icon: "bolt",
        children: scripts.slice(0, 14).map((script) => ({
          id: `script:${script.name}`,
          label: script.name,
          icon: "terminal",
          onSelect: () => void spawnThreadPane({
            threadId: threadId(),
            workspace: activeThreadMeta()?.repoRoot || threadCwd(),
            cwd: threadCwd(),
            command: script.command,
            title: script.name,
            openMode: props.full ? "terminal" : "split",
          }),
        })),
      });
    }
    return items;
  };

  const primaryPane = () => {
    const id = primaryId();
    return id ? visiblePanes().find((p) => p.id === id) : undefined;
  };
  const isPurePty = () => isPtyThread(threadId());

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
        trigger={<Icon name="plus" size="xs" tone="default" />}
      />
      <If when={isRegular() && !isPurePty()}>
        <Button
          variant="ghost"
          size="xs"
          label={props.full ? "分栏" : "全屏"}
          onPress={() => setStageMode(props.full ? "split" : "terminal")}
        />
      </If>
      <If when={!isPurePty()}>
        <Button
          variant="ghost"
          size="icon"
          onPress={() => setStageMode("chat")}
          accessibilityLabel="收起终端面板"
          tooltip="收起终端面板，后台进程保持运行 (⌘`)"
        >
          <Icon name="chevron-down" size="xs" tone="muted" />
        </Button>
      </If>
    </View>
  );

  return (
    <View class="h-full min-h-0 w-full flex-1 bg-background">
      <If when={!singleUnifiedPane()}>
        <View
          class={`flex-row items-center justify-between gap-1.5 border-b border-border-subtle bg-sidebar ${
            isRegular() ? "border-t px-3 py-1.5" : "px-2 py-1"
          }`}
          style={{ minHeight: isRegular() ? 36 : 40 }}
        >
          <Scroll horizontal contentClass="flex-row items-center gap-1" class="min-w-0 flex-1">
            <Each of={visiblePanes()} key={(p) => p.id}>
              {(pane) => {
                const isInSplit = () => secondaryId() !== undefined;
                const selected = () =>
                  isInSplit()
                    ? (focusedSide() === "secondary" ? secondaryId() === pane().id : primaryId() === pane().id)
                    : primaryId() === pane().id;
                return (
                  <View class="flex-row items-center">
                    <BaseButton
                      selected={selected()}
                      onPress={() => {
                        if (secondaryId() === pane().id) {
                          // 点击副窗格标签只切换焦点，不销毁分屏
                          focusedSide.set("secondary");
                          if (zoomedPaneId()) zoomedPaneId.set(pane().id);
                        } else {
                          focusedSide.set("primary");
                          activePaneId.set(pane().id);
                          if (zoomedPaneId() && zoomedPaneId() !== pane().id) zoomedPaneId.set(pane().id);
                        }
                      }}
                      accessibilityLabel={`切换到终端 ${pane().title}`}
                      class={`flex-row items-center gap-1.5 rounded-(--radius) px-2.5 py-1 ${
                        isRegular() ? "min-h-8" : "min-h-9"
                      } ${motionClasses.color} ${focusRingClass} ${
                        selected() ? "bg-surface-hover" : "bg-transparent hover:bg-surface-hover"
                      }`}
                    >
                      <View class={`size-1.5 shrink-0 rounded-full ${attentionDotClass(pane().state)}`} />
                      <Text class={`text-[12px] leading-4 ${selected() ? "font-semibold text-foreground" : "text-muted-foreground"}`}>
                        {pane().title}
                      </Text>
                    </BaseButton>
                    <Button
                      variant="ghost"
                      size="icon"
                      disabled={isPaneBusy(pane().id)}
                      onPress={() => void closePane(pane().id)}
                      accessibilityLabel={`关闭终端 ${pane().title}`}
                      tooltip="关闭并结束终端进程"
                    >
                      <Icon name="close" size="xs" tone="muted" />
                    </Button>
                  </View>
                );
              }}
            </Each>
            <If when={visiblePanes().length === 0}>
              <Text class={textClasses.secondary}>暂无活跃终端</Text>
            </If>
          </Scroll>

          <View class="shrink-0 flex-row items-center gap-1">
            <If when={!isRegular() && primaryPane()?.exited === true}>
              <Button
                variant="ghost"
                size="icon"
                disabled={isPaneBusy(primaryId())}
                onPress={() => {
                  const id = primaryId();
                  if (id) void restartPaneById(id);
                }}
                accessibilityLabel="重启终端"
              >
                <Icon name="refresh" size="xs" tone="accent" />
              </Button>
            </If>
            <If when={!isRegular() && (primaryPane()?.state === "done" || primaryPane()?.state === "blocked")}>
              <Button
                variant="ghost"
                size="icon"
                onPress={() => {
                  const id = primaryId();
                  if (id) void settlePaneById(id);
                }}
                accessibilityLabel="标记终端已处理"
              >
                <Icon name="check" size="xs" tone="accent" />
              </Button>
            </If>
            <If when={isRegular() && secondaryId() !== undefined}>
              <Button
                variant="ghost"
                size="xs"
                label="取消分屏"
                onPress={() => {
                  focusedSide.set("primary");
                  clearSplit();
                }}
              />
            </If>
            <If when={isRegular() && primaryId() !== undefined}>
              <Button
                variant="ghost"
                size="xs"
                label={paneSplitAxis() === "horizontal" ? "左右分屏" : "上下分屏"}
                disabled={spawningPane()}
                onPress={() => launchPreset("shell", paneSplitAxis())}
                tooltip="分屏终端窗格 (⌘D)"
              />
            </If>
            {renderDockControls()}
          </View>
        </View>
      </If>

      <If
        when={primaryId() !== undefined}
        else={(
          <View class="flex-1 items-center justify-center gap-4 p-6">
            <Text class={textClasses.secondary} style={{ textAlign: "center" }}>
              在当前工作区启动持久化终端或 CLI 代理
            </Text>
            <View class="flex-row flex-wrap justify-center gap-2">
              <Each of={ptyPresets()} key={(p) => p.id}>
                {(preset) => (
                  <Button
                    variant={preset().id === "shell" ? "primary" : "secondary"}
                    size="sm"
                    icon={preset().isAgent ? "sparkles" : "terminal"}
                    label={preset().label}
                    disabled={spawningPane()}
                    onPress={() => launchPreset(preset().id)}
                  />
                )}
              </Each>
            </View>
          </View>
        )}
      >
        <If
          when={!isRegular() || zoomedId() !== undefined || secondaryId() === undefined}
          else={(
            <ResizablePanelGroup
              axis={paneSplitAxis()}
              class="min-h-0 flex-1"
              handleClass="bg-border-subtle group-hover:bg-border-strong group-active:bg-primary transition-colors"
            >
              <ResizablePanel minSize={180}>
                <View
                  class={`h-full min-h-0 flex-1 border-t-2 ${focusedSide() === "primary" ? "border-primary" : "border-transparent"}`}
                  onPress={() => focusedSide.set("primary")}
                >
                  <TerminalPane paneId={primaryId()!} />
                </View>
              </ResizablePanel>
              <ResizablePanel minSize={180}>
                <View
                  class={`h-full min-h-0 flex-1 border-t-2 ${focusedSide() === "secondary" ? "border-primary" : "border-transparent"}`}
                  onPress={() => focusedSide.set("secondary")}
                >
                  <TerminalPane paneId={secondaryId()!} />
                </View>
              </ResizablePanel>
            </ResizablePanelGroup>
          )}
        >
          <TerminalPane
            paneId={zoomedId() ?? primaryId()!}
            compactHeader={!isRegular()}
            unifiedBar={singleUnifiedPane()}
            dockControls={singleUnifiedPane() ? renderDockControls() : undefined}
          />
        </If>
      </If>
    </View>
  );
}
