import { Clipboard, effect, horizontalSizeClass, type InputRef, type JSX, type KeyEvent, Scroll, signal, Text, untracked, View, type ViewRef } from "nsh";
import { Button as BaseButton, Terminal, type TerminalRef, Toggle } from "nsh/base";
import { ARIA_LABELS, buildAccessibleName, ptyReasonLabelZh } from "../../copy";
import {
  computeReconnectBackoff,
  createManualReconnectState,
  type PaneDraftMap,
  prunePaneDrafts,
  readPaneDraft,
  resolveEffectiveStageMode,
  resolveMobileDraftSubmission,
  shouldUseCompactTerminalActions,
  writePaneDraft,
} from "../../header-model";
import {
  FOCUS_EXIT_ESCAPE_WINDOW_MS,
  formatTerminalAccessibilityLabel,
  isBareEscapeKey,
  isPrimaryFocusExitShortcut,
  isSecondaryFocusExitTab,
  resolveFocusExitCaptureKeys,
} from "../../keyboard-exit";
import { openPtyWebSocket, type PtyPaneSummary, ptyReadTail } from "../../pty-client";
import {
  activePaneId,
  adjustTerminalFontSize,
  checkAuthAndAutoPair,
  closePane,
  isPaneBusy,
  ptyPanes,
  restartPaneById,
  setStageMode,
  settlePaneById,
  spawnThreadPane,
  spawningPane,
  stageMode,
  terminalFontSize,
  togglePaneZoom,
  zoomedPaneId,
} from "../../pty-store";
import { formatTerminalHandoffPrompt } from "../../review-citation";
import { activeSessionId, canHover, insertTextIntoComposer, isPtyThread } from "../../store";
import { focusRingClass, intentRevealClass, motionClasses } from "../../theme";
import { showToast } from "../../toast";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { InlineConfirm } from "../../ui/inline-confirm";
import { Input } from "../../ui/input";
import { StatusMessage } from "../../ui/live-region";
import { CascadeMenu, type CascadeMenuItem } from "../../ui/menu";
import { StatusIndicator } from "../../ui/status-indicator";

function paneBtnClass(regular: boolean, active = false): string {
  return `group flex-row items-center justify-center gap-1.5 rounded-(--radius) border border-transparent px-2.5 py-1 ${
    regular ? "min-h-8" : "min-h-9"
  } ${motionClasses.color} ${focusRingClass} ${
    active ? "bg-terminal-border text-terminal-fg" : "bg-transparent text-terminal-muted hover:bg-terminal-border hover:text-terminal-fg"
  } disabled:opacity-50`;
}

function paneIconBtnClass(regular: boolean): string {
  return `group ${
    regular ? "size-8 min-h-8" : "size-9 min-h-9"
  } shrink-0 items-center justify-center rounded-(--radius) border border-transparent bg-transparent p-0 hover:bg-terminal-border active:bg-terminal-border ${motionClasses.color} ${focusRingClass} disabled:opacity-50`;
}

const MOBILE_QUICK_KEYS: readonly { label: string; seq: string; title: string }[] = [
  { label: "Esc", seq: "\x1b", title: "Esc 键" },
  { label: "Tab", seq: "\t", title: "Tab 键" },
  { label: "Ctrl+C", seq: "\x03", title: "中断 (Ctrl+C)" },
  { label: "Ctrl+D", seq: "\x04", title: "结束输入 (Ctrl+D)" },
  { label: "Ctrl+L", seq: "\x0c", title: "清屏 (Ctrl+L)" },
  { label: "↑", seq: "\x1b[A", title: "上方向键" },
  { label: "↓", seq: "\x1b[B", title: "下方向键" },
  { label: "←", seq: "\x1b[D", title: "左方向键" },
  { label: "→", seq: "\x1b[C", title: "右方向键" },
  { label: "y", seq: "y\r", title: "发送 y 并回车" },
  { label: "n", seq: "n\r", title: "发送 n 并回车" },
  { label: "↵", seq: "\r", title: "回车" },
];

export function TerminalPane(props: {
  paneId: string;
  compactHeader?: boolean;
  unifiedBar?: boolean;
  dockControls?: JSX.Element;
  splitSide?: "primary" | "secondary";
  isFocusedSide?: boolean;
  onFocusSide?: () => void;
}) {
  let termRef: TerminalRef | undefined;
  let mobileInputRef: InputRef | undefined;
  let exitFocusRef: ViewRef | undefined;
  let escapeArmTimer: ReturnType<typeof setTimeout> | undefined;
  let socket: WebSocket | undefined;
  let manualReconnect: (() => void) | undefined;
  let pendingWrite = "";
  let flushFrame: number | undefined;
  let resizeTimer: number | undefined;
  let hasMeasuredSize = false;
  let lastCols = 0;
  let lastRows = 0;

  const connected = signal(false);
  const mobileDraftsByPane = signal<PaneDraftMap>({});
  const mobileDraft = () => readPaneDraft(mobileDraftsByPane(), props.paneId);
  const setMobileDraft = (value: string) => {
    mobileDraftsByPane.update((prev) => writePaneDraft(prev, props.paneId, value));
  };
  const showInputBar = signal(false);
  const copiedTail = signal(false);
  let copiedTailTimer: ReturnType<typeof setTimeout> | undefined;
  const handoffBusy = signal(false);
  const paneWidth = signal(0);
  const actionsMenuOpen = signal(false);
  const escapeExitArmed = signal(false);
  const confirmCloseArmed = signal(false);
  effect(() => {
    props.paneId;
    confirmCloseArmed.set(false);
  });
  const pane = (): PtyPaneSummary | undefined => ptyPanes().find((p) => p.id === props.paneId);
  const paneBusy = () => isPaneBusy(props.paneId);
  const isRegular = () => horizontalSizeClass() === "regular";
  const isZoomed = () => zoomedPaneId() === props.paneId;
  const hasFailedExit = () =>
    pane()?.exited === true &&
    typeof pane()?.exitCode === "number" &&
    pane()!.exitCode !== 0;
  const compactActions = () =>
    shouldUseCompactTerminalActions({
      paneWidth: paneWidth(),
      hasFailedExit: hasFailedExit(),
      hasRestartButton: pane()?.exited === true,
      hasSettleButton: pane()?.state === "done" || pane()?.state === "blocked",
      hasDockControls: props.dockControls !== undefined,
    });
  const inputBarVisible = () => !isRegular() || showInputBar();

  const fitScreenNow = () => {
    if (hasMeasuredSize && socket && socket.readyState === WebSocket.OPEN && lastCols >= 10 && lastRows >= 4) {
      socket.send(JSON.stringify({ type: "resize", cols: lastCols, rows: lastRows, force: true }));
    }
  };

  const readPaneOutputText = async (): Promise<string> => {
    try {
      const tail = await ptyReadTail(props.paneId, 120);
      if (tail.trim().length > 0) return tail;
    } catch {
      // Fall back to live Terminal buffer when API tail read fails.
    }
    try {
      return (await termRef?.text()) ?? "";
    } catch {
      return "";
    }
  };

  const copyScreenTail = async () => {
    try {
      const text = await readPaneOutputText();
      if (!text.trim()) return;
      await Clipboard.writeText(text);
      copiedTail.set(true);
      if (copiedTailTimer !== undefined) clearTimeout(copiedTailTimer);
      copiedTailTimer = setTimeout(() => {
        copiedTailTimer = undefined;
        copiedTail.set(false);
      }, 1600);
    } catch {
      // Ignore copy errors.
    }
  };

  const handoffToChat = async (askFix: boolean) => {
    if (handoffBusy()) return;
    handoffBusy.set(true);
    try {
      const current = pane();
      const output = await readPaneOutputText();
      const formatted = formatTerminalHandoffPrompt({
        output,
        title: current?.title ?? "终端",
        command: current?.command,
        exitCode: current?.exitCode,
        askFix,
      });
      if (!formatted) {
        showToast("终端暂无可发送的输出");
        return;
      }
      insertTextIntoComposer(formatted, { focus: true });
      const effectiveStage = resolveEffectiveStageMode({
        stageMode: stageMode(),
        isRegular: isRegular(),
        isPtyThread: isPtyThread(activeSessionId()),
      });
      if (effectiveStage === "terminal" && !isPtyThread(activeSessionId())) {
        setStageMode(isRegular() ? "split" : "chat");
      }
      showToast(askFix ? "已将报错输出发送到输入框" : "已将终端输出发送到输入框");
    } finally {
      handoffBusy.set(false);
    }
  };

  const flushOutput = () => {
    flushFrame = undefined;
    if (!pendingWrite || !termRef) return;
    const chunk = pendingWrite;
    pendingWrite = "";
    termRef.write(chunk);
  };

  const enqueueOutput = (chunk: string) => {
    if (!chunk) return;
    pendingWrite += chunk;
    if (flushFrame === undefined) {
      flushFrame = requestAnimationFrame(flushOutput);
    }
  };

  const sendRaw = (data: string): boolean => {
    if (!data) return false;
    if (socket && socket.readyState === WebSocket.OPEN) {
      try {
        socket.send(JSON.stringify({ type: "input", data }));
        return true;
      } catch {
        return false;
      }
    }
    return false;
  };

  const clearEscapeArm = () => {
    if (escapeArmTimer !== undefined) {
      clearTimeout(escapeArmTimer);
      escapeArmTimer = undefined;
    }
    if (escapeExitArmed()) escapeExitArmed.set(false);
  };

  const exitTerminalFocus = () => {
    clearEscapeArm();
    (termRef as { blur?: () => void } | undefined)?.blur?.();
    if (exitFocusRef) {
      exitFocusRef.focus();
    } else if (mobileInputRef) {
      mobileInputRef.focus();
    }
  };

  const terminalCaptureKeys = () => resolveFocusExitCaptureKeys(escapeExitArmed());

  const handleTerminalKeyDown = (event: KeyEvent) => {
    if (isPrimaryFocusExitShortcut(event) || isSecondaryFocusExitTab(event, escapeExitArmed())) {
      exitTerminalFocus();
      return;
    }
    if (isBareEscapeKey(event)) {
      if (escapeArmTimer !== undefined) clearTimeout(escapeArmTimer);
      escapeExitArmed.set(true);
      escapeArmTimer = setTimeout(() => {
        escapeArmTimer = undefined;
        escapeExitArmed.set(false);
      }, FOCUS_EXIT_ESCAPE_WINDOW_MS);
      return;
    }
    if (escapeExitArmed()) {
      clearEscapeArm();
    }
  };

  const reconnectNow = () => {
    manualReconnect?.();
  };

  const sendQuickKey = (seq: string) => {
    if (!connected() || !sendRaw(seq)) {
      showToast("终端连接已断开，请重连后再发送按键", { tone: "danger" });
    }
  };

  const submitMobileDraft = () => {
    const value = mobileDraft();
    const sent = connected() && sendRaw(`${value}\r`);
    const result = resolveMobileDraftSubmission(value, sent);
    setMobileDraft(result.nextDraft);
    if (!result.sent) {
      showToast("终端连接已断开，请等待重连后再发送", { tone: "danger" });
    }
  };

  effect(() => {
    const openIds = ptyPanes().map((p) => p.id);
    const current = untracked(() => mobileDraftsByPane());
    const pruned = prunePaneDrafts(current, openIds);
    if (pruned !== current) {
      mobileDraftsByPane.set(pruned);
    }
  });

  effect(() => {
    const id = props.paneId;
    let disposed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let reconnectAttempt = 0;
    let lastOffset: number | undefined;

    connected.set(false);

    const clearReconnectTimer = () => {
      if (reconnectTimer !== undefined) {
        clearTimeout(reconnectTimer);
        reconnectTimer = undefined;
      }
    };

    const closeActiveSocket = () => {
      if (!socket) return;
      const s = socket;
      socket = undefined;
      s.onopen = null;
      s.onmessage = null;
      s.onclose = null;
      if (s.readyState !== WebSocket.CLOSED) s.close();
    };

    const connect = () => {
      if (disposed) return;
      const ws = openPtyWebSocket(id, lastOffset);
      socket = ws;

      ws.onopen = () => {
        if (disposed || socket !== ws) return;
        reconnectAttempt = 0;
        connected.set(true);
        if (hasMeasuredSize && lastCols >= 10 && lastRows >= 4) {
          ws.send(JSON.stringify({ type: "resize", cols: lastCols, rows: lastRows }));
        }
      };

      ws.onmessage = (event) => {
        if (disposed || socket !== ws || typeof event.data !== "string") return;
        try {
          const msg = JSON.parse(event.data) as { type?: string; data?: string; offset?: number };
          if (typeof msg.offset === "number" && Number.isFinite(msg.offset) && msg.offset >= 0) {
            lastOffset = msg.offset;
          }
          if (msg.type === "snapshot") {
            pendingWrite = "";
            if (termRef) {
              termRef.reset();
              if (msg.data) termRef.write(msg.data);
            } else if (msg.data) {
              enqueueOutput(msg.data);
            }
          } else if (msg.type === "delta") {
            // Zero-flicker incremental reconnect replay without resetting the terminal buffer.
            if (msg.data) enqueueOutput(msg.data);
          } else if (msg.type === "data" && msg.data) {
            enqueueOutput(msg.data);
          }
        } catch {
          // Ignore malformed control messages.
        }
      };

      ws.onclose = (event) => {
        if (socket === ws) socket = undefined;
        connected.set(false);
        if (event.code === 4001) {
          void checkAuthAndAutoPair();
          return;
        }
        if (!disposed && ptyPanes().some((p) => p.id === id)) {
          const nextBackoff = computeReconnectBackoff(reconnectAttempt);
          reconnectAttempt = nextBackoff.attempt;
          reconnectTimer = setTimeout(() => {
            reconnectTimer = undefined;
            connect();
          }, nextBackoff.delayMs);
        }
      };
    };

    manualReconnect = () => {
      if (disposed) return;
      const reset = createManualReconnectState();
      if (reset.clearTimer) clearReconnectTimer();
      reconnectAttempt = reset.attempt;
      closeActiveSocket();
      connected.set(false);
      connect();
    };

    connect();

    return () => {
      disposed = true;
      manualReconnect = undefined;
      connected.set(false);
      clearReconnectTimer();
      if (resizeTimer !== undefined) {
        clearTimeout(resizeTimer);
        resizeTimer = undefined;
      }
      if (flushFrame !== undefined) {
        cancelAnimationFrame(flushFrame);
        flushFrame = undefined;
      }
      clearEscapeArm();
      pendingWrite = "";
      closeActiveSocket();
    };
  });

  const handleData = (event: { data: string }) => {
    sendRaw(event.data);
  };

  // Debounce PTY resize notifications so mobile soft-keyboard transitions never spam SIGWINCH.
  const handleResize = (event: { cols: number; rows: number }) => {
    if (event.cols < 10 || event.rows < 4) return;
    lastCols = event.cols;
    lastRows = event.rows;
    hasMeasuredSize = true;
    if (resizeTimer !== undefined) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resizeTimer = undefined;
      if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: "resize", cols: lastCols, rows: lastRows }));
      }
    }, 120);
  };

  const splitHere = (axis: "horizontal" | "vertical") => {
    const current = pane();
    if (!current || spawningPane()) return;
    activePaneId.set(current.id);
    void spawnThreadPane({
      threadId: current.threadId,
      workspace: current.workspace,
      cwd: current.cwd,
      preset: "shell",
      asSplit: axis,
    });
  };

  const overflowMenuItems = (): readonly CascadeMenuItem[] => {
    const items: CascadeMenuItem[] = [];
    if (hasFailedExit()) {
      items.push({
        id: "ask-fix-error",
        label: `让代理排查（退出 ${pane()?.exitCode ?? 1}）`,
        icon: "sparkles",
        disabled: handoffBusy(),
        onSelect: () => void handoffToChat(true),
      });
    }
    items.push(
      {
        id: "send-to-chat",
        label: "发到对话",
        icon: "send",
        disabled: handoffBusy(),
        onSelect: () => void handoffToChat(false),
      },
      {
        id: "copy-tail",
        label: copiedTail() ? "已复制最近输出" : "复制最近输出",
        icon: copiedTail() ? "check" : "copy",
        onSelect: () => void copyScreenTail(),
      },
      {
        id: "clear-screen",
        label: "清屏",
        icon: "trash",
        onSelect: () => termRef?.reset(),
      },
      {
        id: "font-decrease",
        label: `缩小字号 (${terminalFontSize()}px → ${Math.max(10, terminalFontSize() - 1)}px)`,
        onSelect: () => adjustTerminalFontSize(-1),
      },
      {
        id: "font-increase",
        label: `放大字号 (${terminalFontSize()}px → ${Math.min(16, terminalFontSize() + 1)}px)`,
        onSelect: () => adjustTerminalFontSize(1),
      },
      {
        id: "toggle-input-bar",
        label: showInputBar() ? "隐藏中文输入辅助框" : "显示中文输入辅助框",
        selected: showInputBar(),
        onSelect: () => showInputBar.update((v) => !v),
      },
      {
        id: "split-horizontal",
        label: "向右分屏",
        icon: "layers",
        disabled: spawningPane(),
        onSelect: () => splitHere("horizontal"),
      },
      {
        id: "toggle-zoom",
        label: isZoomed() ? "还原窗格" : "放大窗格",
        onSelect: () => togglePaneZoom(props.paneId),
      },
    );
    return items;
  };

  return (
    <View
      class="group relative min-h-0 flex-1 overflow-hidden bg-terminal-bg text-terminal-fg"
      onLayout={(event) => paneWidth.set(event.bounds.size.width)}
    >
      <StatusMessage
        politeness="polite"
        visuallyHidden
        message={copiedTail() ? "已复制终端输出" : ""}
      />
      <If when={props.compactHeader !== true}>
        <View
          class="flex-row items-center justify-between gap-2 border-b border-terminal-border bg-terminal-bg px-3 py-1"
          style={{ minHeight: props.unifiedBar ? 36 : isRegular() ? 32 : 36 }}
        >
          <View class="min-w-0 flex-1 flex-row items-center gap-2">
            <If
              when={props.splitSide !== undefined && props.onFocusSide !== undefined}
              else={(
                <View class="min-w-0 flex-row items-center gap-2">
                  <StatusIndicator state={pane()?.state ?? "idle"} size="sm" surface="terminal" />
                  <Text
                    class="text-[12px] font-semibold leading-4 text-terminal-fg"
                    style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                  >
                    {pane()?.title ?? "终端"}
                  </Text>
                </View>
              )}
            >
              <Toggle
                pressed={props.isFocusedSide === true}
                onChange={() => {
                  props.onFocusSide?.();
                  termRef?.focus();
                }}
                accessibilityLabel={
                  props.splitSide === "secondary"
                    ? `聚焦副分屏窗格 ${pane()?.title ?? "终端"}`
                    : `聚焦主分屏窗格 ${pane()?.title ?? "终端"}`
                }
                class={`min-w-0 flex-row items-center gap-2 rounded-(--radius-sm) px-1.5 py-0.5 ${
                  isRegular() ? "min-h-8" : "min-h-9"
                } hover:bg-terminal-border/60 ${motionClasses.color} ${focusRingClass}`}
              >
                <StatusIndicator state={pane()?.state ?? "idle"} size="sm" surface="terminal" />
                <Text
                  class="text-[12px] font-semibold leading-4 text-terminal-fg"
                  style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                >
                  {pane()?.title ?? "终端"}
                </Text>
              </Toggle>
            </If>
            <If when={hasFailedExit()}>
              <Badge tone="danger" label={`退出 ${pane()!.exitCode}`} />
            </If>
            <Text
              class="min-w-0 flex-1 font-mono text-[12px] leading-4 text-terminal-muted tabular-nums"
              style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
            >
              {connected() ? (ptyReasonLabelZh(pane()?.reason) || "终端会话") : "连接中…"}
            </Text>
            <If when={!connected() && pane()?.exited !== true}>
              <BaseButton
                onPress={reconnectNow}
                accessibilityLabel="立即重连终端"
                tooltip="立即重新连接终端"
                class={`group shrink-0 flex-row items-center justify-center gap-1 rounded-(--radius) border border-terminal-border bg-terminal-border/60 px-2 py-1 ${
                  isRegular() ? "min-h-8" : "min-h-9"
                } hover:bg-terminal-border ${motionClasses.color} ${focusRingClass}`}
              >
                <Icon name="refresh" size="xs" tone="inverse" />
                <Text class="text-[12px] font-medium leading-4 text-terminal-fg">
                  重连
                </Text>
              </BaseButton>
            </If>
          </View>

          <View class="shrink-0 flex-row items-center justify-end gap-1">
            <If
              when={canHover() && isRegular() && !compactActions()}
              else={(
                <View
                  class={`flex-row items-center gap-0.5 rounded-(--radius) bg-terminal-bg ${
                    !canHover() || actionsMenuOpen()
                      ? "pointer-events-auto opacity-100"
                      : `pointer-events-none group-hover:pointer-events-auto group-focus-within:pointer-events-auto ${intentRevealClass}`
                  }`}
                >
                  <BaseButton
                    onPress={() => void copyScreenTail()}
                    accessibilityLabel={copiedTail() ? "已复制" : "复制"}
                    tooltip="复制最近终端输出"
                    class={paneIconBtnClass(isRegular())}
                  >
                    <Icon name={copiedTail() ? "check" : "copy"} size="xs" tone="inverse" class={copiedTail() || !canHover() ? "opacity-100" : "opacity-70 group-hover:opacity-100"} />
                  </BaseButton>
                  <CascadeMenu
                    items={overflowMenuItems()}
                    placement={props.unifiedBar ? "top" : "bottom"}
                    align="end"
                    onOpenChange={(open) => actionsMenuOpen.set(open)}
                    accessibilityLabel="更多终端操作"
                    triggerClass={paneIconBtnClass(isRegular())}
                    trigger={<Icon name="more" size="xs" tone="inverse" class={!canHover() || actionsMenuOpen() ? "opacity-100" : "opacity-70 group-hover:opacity-100"} />}
                  />
                </View>
              )}
            >
              <View
                class={`pointer-events-none flex-row items-center gap-0.5 rounded-(--radius) bg-terminal-bg group-hover:pointer-events-auto group-focus-within:pointer-events-auto ${intentRevealClass}`}
              >
                <BaseButton
                  onPress={() => void copyScreenTail()}
                  tooltip="复制最近终端输出"
                  accessibilityLabel={copiedTail() ? "已复制" : "复制"}
                  class={paneBtnClass(isRegular())}
                >
                  <Text class="text-[12px] font-medium leading-4 text-terminal-muted group-hover:text-terminal-fg">
                    {copiedTail() ? "已复制" : "复制"}
                  </Text>
                </BaseButton>
                <BaseButton
                  onPress={() => termRef?.reset()}
                  tooltip="清空终端显示缓冲"
                  accessibilityLabel="清屏"
                  class={paneBtnClass(isRegular())}
                >
                  <Text class="text-[12px] font-medium leading-4 text-terminal-muted group-hover:text-terminal-fg">
                    清屏
                  </Text>
                </BaseButton>
                <BaseButton
                  onPress={() => adjustTerminalFontSize(-1)}
                  accessibilityLabel={buildAccessibleName("A-", "缩小终端字号")}
                  tooltip={`当前字号 ${terminalFontSize()}px`}
                  class={paneBtnClass(isRegular())}
                >
                  <Text class="text-[12px] font-medium leading-4 text-terminal-muted group-hover:text-terminal-fg">
                    A-
                  </Text>
                </BaseButton>
                <Text class="px-1 font-mono text-[12px] leading-4 text-terminal-muted tabular-nums">
                  {terminalFontSize()}
                </Text>
                <BaseButton
                  onPress={() => adjustTerminalFontSize(1)}
                  accessibilityLabel={buildAccessibleName("A+", "放大终端字号")}
                  tooltip={`当前字号 ${terminalFontSize()}px`}
                  class={paneBtnClass(isRegular())}
                >
                  <Text class="text-[12px] font-medium leading-4 text-terminal-muted group-hover:text-terminal-fg">
                    A+
                  </Text>
                </BaseButton>
                <Button
                  variant="ghost"
                  size="xs"
                  expanded={showInputBar()}
                  selected={showInputBar()}
                  onPress={() => showInputBar.update((v) => !v)}
                  tooltip="展开或收起中文输入法辅助框"
                  accessibilityLabel="输入框"
                  class={`${paneBtnClass(isRegular(), showInputBar())} enabled:hover:bg-terminal-border enabled:active:bg-terminal-border`}
                >
                  <Text class={`text-[12px] font-medium leading-4 ${showInputBar() ? "text-terminal-fg" : "text-terminal-muted group-hover:text-terminal-fg"}`}>
                    输入框
                  </Text>
                </Button>
                <BaseButton
                  disabled={spawningPane()}
                  onPress={() => splitHere("horizontal")}
                  accessibilityLabel="向右分屏"
                  tooltip="向右分屏 (⌘D)"
                  class={paneBtnClass(isRegular())}
                >
                  <Text class="text-[12px] font-medium leading-4 text-terminal-muted group-hover:text-terminal-fg">
                    分屏
                  </Text>
                </BaseButton>
                <Toggle
                  pressed={isZoomed()}
                  onChange={() => togglePaneZoom(props.paneId)}
                  accessibilityLabel="放大或还原窗格"
                  tooltip="放大窗格 (⌘⇧Z)"
                  class={paneBtnClass(isRegular(), isZoomed())}
                >
                  <Text class={`text-[12px] font-medium leading-4 ${isZoomed() ? "text-terminal-fg" : "text-terminal-muted group-hover:text-terminal-fg"}`}>
                    {isZoomed() ? "还原" : "放大"}
                  </Text>
                </Toggle>
              </View>
            </If>

            <If
              when={hasFailedExit()}
              else={(
                <BaseButton
                  ref={(ref) => { exitFocusRef = ref; }}
                  disabled={handoffBusy()}
                  onPress={() => void handoffToChat(false)}
                  accessibilityLabel={ARIA_LABELS.terminalSendToChat}
                  tooltip="将终端最近输出发送到对话"
                  class={paneBtnClass(isRegular())}
                >
                  <Text class="text-[12px] font-medium leading-4 text-terminal-muted group-hover:text-terminal-fg">
                    发到对话
                  </Text>
                </BaseButton>
              )}
            >
              <BaseButton
                ref={(ref) => { exitFocusRef = ref; }}
                disabled={handoffBusy()}
                onPress={() => void handoffToChat(true)}
                accessibilityLabel={ARIA_LABELS.terminalAskFixError}
                tooltip="提取报错输出并发送到对话排查"
                class={`group flex-row items-center justify-center gap-1.5 rounded-(--radius) border border-danger bg-danger px-2.5 py-1 ${
                  isRegular() ? "min-h-8" : "min-h-9"
                } hover:bg-danger/90 ${motionClasses.color} ${focusRingClass} disabled:opacity-50`}
              >
                <Icon name="sparkles" size="xs" tone="inverse" />
                <Text class="text-[12px] font-medium leading-4 text-primary-foreground">
                  让代理排查
                </Text>
              </BaseButton>
            </If>

            <If when={pane()?.exited === true}>
              <If
                when={compactActions()}
                else={(
                  <BaseButton
                    disabled={paneBusy()}
                    onPress={() => void restartPaneById(props.paneId)}
                    accessibilityLabel="重启已退出终端"
                    class={`group flex-row items-center justify-center gap-1.5 rounded-(--radius) border border-terminal-border bg-terminal-border/60 px-2.5 py-1 ${
                      isRegular() ? "min-h-8" : "min-h-9"
                    } hover:bg-terminal-border ${motionClasses.color} ${focusRingClass} disabled:opacity-50`}
                  >
                    <Icon name="refresh" size="xs" tone="inverse" />
                    <Text class="text-[12px] font-medium leading-4 text-terminal-fg">
                      重启
                    </Text>
                  </BaseButton>
                )}
              >
                <BaseButton
                  disabled={paneBusy()}
                  onPress={() => void restartPaneById(props.paneId)}
                  accessibilityLabel="重启已退出终端"
                  tooltip="重启终端"
                  class={paneIconBtnClass(isRegular())}
                >
                  <Icon name="refresh" size="xs" tone="inverse" class="opacity-85 group-hover:opacity-100" />
                </BaseButton>
              </If>
            </If>
            <If when={pane()?.state === "done" || pane()?.state === "blocked"}>
              <BaseButton
                onPress={() => void settlePaneById(props.paneId)}
                accessibilityLabel="标记终端状态为已处理"
                tooltip="已处理"
                class={paneIconBtnClass(isRegular())}
              >
                <Icon name="check" size="xs" tone="inverse" class="opacity-85 group-hover:opacity-100" />
              </BaseButton>
            </If>
            <InlineConfirm
              armed={confirmCloseArmed()}
              onArmedChange={(armed) => confirmCloseArmed.set(armed)}
              variant="ghost"
              size="icon"
              confirmSize="xs"
              surface="terminal"
              confirmLabel="确认关闭"
              busy={paneBusy()}
              disabled={paneBusy()}
              accessibilityLabel="关闭并终止终端"
              tooltip="关闭并终止终端进程"
              class="shrink-0 flex-nowrap gap-1"
              triggerClass={paneIconBtnClass(isRegular())}
              triggerChildren={<Icon name="close" size="xs" tone="inverse" class="opacity-65 group-hover:opacity-100" />}
              onConfirm={() => void closePane(props.paneId)}
            />
            {props.dockControls}
          </View>
        </View>
      </If>

      <If when={props.compactHeader === true && !connected() && pane()?.exited !== true}>
        <View
          role="status"
          class="flex-row items-center justify-between gap-2 border-b border-terminal-border bg-terminal-bg px-3 py-1.5"
        >
          <View class="min-w-0 flex-1 flex-row items-center gap-2">
            <View class="size-1.5 shrink-0 rounded-full bg-primary animate-pulse motion-reduce:animate-none" />
            <Text
              class="min-w-0 flex-1 font-mono text-[12px] leading-4 text-terminal-muted"
              style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
            >
              终端重连中…
            </Text>
          </View>
          <BaseButton
            onPress={reconnectNow}
            accessibilityLabel="立即重连终端"
            class={`group shrink-0 flex-row items-center justify-center gap-1.5 rounded-(--radius) border border-terminal-border bg-terminal-border/60 px-2.5 py-1 ${
              isRegular() ? "min-h-8" : "min-h-9"
            } hover:bg-terminal-border ${motionClasses.color} ${focusRingClass}`}
          >
            <Icon name="refresh" size="xs" tone="inverse" />
            <Text class="text-[12px] font-medium leading-4 text-terminal-fg">
              重连
            </Text>
          </BaseButton>
        </View>
      </If>

      <If when={pane()?.exited === true && props.compactHeader === true}>
        <View class="flex-row items-center justify-between gap-2 border-b border-terminal-border bg-terminal-bg px-3 py-1.5">
          <View class="flex-row items-center gap-1.5">
            <Badge
              tone={hasFailedExit() ? "danger" : "neutral"}
              label={`已退出 (${pane()?.exitCode ?? 0})`}
            />
          </View>
          <View class="flex-row items-center gap-1">
            <If when={hasFailedExit()}>
              <Button
                variant="danger"
                size="xs"
                icon="sparkles"
                label="让代理排查"
                disabled={handoffBusy()}
                onPress={() => void handoffToChat(true)}
                accessibilityLabel={ARIA_LABELS.terminalAskFixError}
              />
            </If>
            <BaseButton
              disabled={paneBusy()}
              onPress={() => void restartPaneById(props.paneId)}
              accessibilityLabel="重启已退出终端"
              class={`group flex-row items-center justify-center gap-1.5 rounded-(--radius) border border-terminal-border bg-terminal-border/60 px-2.5 py-1 ${
                isRegular() ? "min-h-8" : "min-h-9"
              } hover:bg-terminal-border ${motionClasses.color} ${focusRingClass} disabled:opacity-50`}
            >
              <Icon name="refresh" size="xs" tone="inverse" />
              <Text class="text-[12px] font-medium leading-4 text-terminal-fg">
                重启
              </Text>
            </BaseButton>
          </View>
        </View>
      </If>

      <View
        class="min-h-0 flex-1 bg-terminal-bg px-3 py-2 text-terminal-fg"
        captureKeys={terminalCaptureKeys()}
        onKeyDown={handleTerminalKeyDown}
      >
        <Terminal
          ref={(ref) => {
            termRef = ref;
            if (pendingWrite) flushOutput();
          }}
          scrollback={4000}
          fontSize={isRegular() ? terminalFontSize() : Math.max(10, terminalFontSize() - 1)}
          lineHeight={isRegular() ? terminalFontSize() + 5 : Math.max(14, terminalFontSize() + 3)}
          accessibilityLabel={formatTerminalAccessibilityLabel(pane()?.title)}
          cursorClass="bg-terminal-fg/75"
          onData={handleData}
          onResize={handleResize}
          class="h-full w-full bg-terminal-bg text-terminal-fg"
        />
      </View>

      <If when={inputBarVisible()}>
        <View class="gap-2 border-t border-terminal-border bg-terminal-bg px-3 py-2">
          <Scroll horizontal contentClass="flex-row items-center gap-1">
            {MOBILE_QUICK_KEYS.map((key) => (
              <BaseButton
                disabled={!connected()}
                onPress={() => sendQuickKey(key.seq)}
                accessibilityLabel={key.title}
                class={`items-center justify-center rounded-(--radius) bg-terminal-border/75 px-2.5 py-1 hover:bg-terminal-border active:bg-terminal-border disabled:opacity-50 ${
                  isRegular() ? "min-w-8" : "min-w-9"
                } ${motionClasses.color} ${focusRingClass}`}
                style={{ minHeight: isRegular() ? 28 : 36 }}
              >
                <Text class="font-mono text-[12px] font-medium leading-4 text-terminal-fg">
                  {key.label}
                </Text>
              </BaseButton>
            ))}
            <BaseButton
              onPress={() => mobileInputRef?.focus()}
              accessibilityLabel={ARIA_LABELS.terminalTapToType}
              class={`items-center justify-center rounded-(--radius) bg-terminal-border/75 px-2.5 py-1 hover:bg-terminal-border active:bg-terminal-border ${
                isRegular() ? "" : "min-w-9"
              } ${motionClasses.color} ${focusRingClass}`}
              style={{ minHeight: isRegular() ? 28 : 36 }}
            >
              <Text class="font-mono text-[12px] font-medium leading-4 text-terminal-fg">聚焦输入</Text>
            </BaseButton>
            <BaseButton
              onPress={fitScreenNow}
              accessibilityLabel={ARIA_LABELS.terminalFit}
              class={`items-center justify-center rounded-(--radius) bg-terminal-border/75 px-2.5 py-1 hover:bg-terminal-border active:bg-terminal-border ${
                isRegular() ? "" : "min-w-9"
              } ${motionClasses.color} ${focusRingClass}`}
              style={{ minHeight: isRegular() ? 28 : 36 }}
            >
              <Text class="font-mono text-[12px] font-medium leading-4 text-terminal-muted">适配</Text>
            </BaseButton>
            <BaseButton
              onPress={() => void copyScreenTail()}
              accessibilityLabel={copiedTail() ? "已复制" : ARIA_LABELS.terminalCopyTail}
              class={`items-center justify-center rounded-(--radius) bg-terminal-border/75 px-2.5 py-1 hover:bg-terminal-border active:bg-terminal-border ${
                isRegular() ? "" : "min-w-9"
              } ${motionClasses.color} ${focusRingClass}`}
              style={{ minHeight: isRegular() ? 28 : 36 }}
            >
              <Text class="font-mono text-[12px] font-medium leading-4 text-terminal-muted">
                {copiedTail() ? "已复制" : "复制"}
              </Text>
            </BaseButton>
            <BaseButton
              onPress={() => void handoffToChat(hasFailedExit())}
              accessibilityLabel={hasFailedExit() ? ARIA_LABELS.terminalAskFixError : ARIA_LABELS.terminalSendToChat}
              class={`items-center justify-center rounded-(--radius) bg-terminal-border/75 px-2.5 py-1 hover:bg-terminal-border active:bg-terminal-border ${
                isRegular() ? "" : "min-w-9"
              } ${motionClasses.color} ${focusRingClass}`}
              style={{ minHeight: isRegular() ? 28 : 36 }}
            >
              <Text class="font-mono text-[12px] font-medium leading-4 text-terminal-fg">
                {hasFailedExit() ? "让代理排查" : "发到对话"}
              </Text>
            </BaseButton>
          </Scroll>

          <View class="flex-row items-center gap-2">
            <Input
              ref={(ref) => { mobileInputRef = ref; }}
              value={mobileDraft()}
              onChange={(event) => setMobileDraft(event.value)}
              onSubmit={submitMobileDraft}
              submitBehavior="submit"
              placeholder="输入命令或消息…"
              accessibilityLabel={ARIA_LABELS.terminalInput}
              class="min-w-0 flex-1 border-terminal-muted bg-terminal-bg py-1 font-mono text-[12px] text-terminal-fg placeholder:text-terminal-muted"
              style={{ minHeight: isRegular() ? 32 : 36 }}
            />
            <Button
              variant="primary"
              size="sm"
              icon="send"
              label="发送"
              disabled={!connected()}
              onPress={submitMobileDraft}
              accessibilityLabel={ARIA_LABELS.terminalSend}
            />
          </View>
        </View>
      </If>
    </View>
  );
}
