import { Clipboard, effect, horizontalSizeClass, type InputRef, type JSX, Scroll, signal, Text, View } from "nsh";
import { Button as BaseButton, Input, Terminal, type TerminalRef } from "nsh/base";
import { ARIA_LABELS, ptyReasonLabelZh } from "../../copy";
import { attentionDotClass } from "../../fleet";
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
import { activeSessionId, insertTextIntoComposer, isPtyThread } from "../../store";
import { focusRingClass, intentRevealClass, motionClasses, textClasses } from "../../theme";
import { showToast } from "../../toast";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { CascadeMenu, type CascadeMenuItem } from "../../ui/menu";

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
}) {
  let termRef: TerminalRef | undefined;
  let mobileInputRef: InputRef | undefined;
  let socket: WebSocket | undefined;
  let pendingWrite = "";
  let flushFrame: number | undefined;
  let resizeTimer: number | undefined;
  let hasMeasuredSize = false;
  let lastCols = 0;
  let lastRows = 0;

  const connected = signal(false);
  const mobileDraft = signal("");
  const showInputBar = signal(false);
  const copiedTail = signal(false);
  const handoffBusy = signal(false);
  const paneWidth = signal(0);
  const actionsMenuOpen = signal(false);
  const pane = (): PtyPaneSummary | undefined => ptyPanes().find((p) => p.id === props.paneId);
  const paneBusy = () => isPaneBusy(props.paneId);
  const isRegular = () => horizontalSizeClass() === "regular";
  const isZoomed = () => zoomedPaneId() === props.paneId;
  const compactActions = () => paneWidth() < 560;
  const inputBarVisible = () => !isRegular() || showInputBar();
  const hasFailedExit = () =>
    pane()?.exited === true &&
    typeof pane()?.exitCode === "number" &&
    pane()!.exitCode !== 0;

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
      setTimeout(() => copiedTail.set(false), 1600);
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
      if (stageMode() === "terminal" && !isPtyThread(activeSessionId())) {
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

  const sendRaw = (data: string) => {
    if (!data) return;
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: "input", data }));
    }
  };

  const submitMobileDraft = () => {
    const value = mobileDraft();
    mobileDraft.set("");
    sendRaw(`${value}\r`);
  };

  effect(() => {
    const id = props.paneId;
    let disposed = false;
    let reconnectTimer: number | undefined;
    let reconnectAttempt = 0;
    let lastOffset: number | undefined;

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
          const base = Math.min(15000, 1000 * Math.pow(2, Math.min(reconnectAttempt, 4)));
          const delay = Math.round(base * (0.85 + Math.random() * 0.3));
          reconnectAttempt += 1;
          reconnectTimer = setTimeout(connect, delay);
        }
      };
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer !== undefined) clearTimeout(reconnectTimer);
      if (resizeTimer !== undefined) {
        clearTimeout(resizeTimer);
        resizeTimer = undefined;
      }
      if (flushFrame !== undefined) {
        cancelAnimationFrame(flushFrame);
        flushFrame = undefined;
      }
      pendingWrite = "";
      if (socket) {
        const s = socket;
        socket = undefined;
        s.onopen = null;
        s.onmessage = null;
        s.onclose = null;
        if (s.readyState !== WebSocket.CLOSED) s.close();
      }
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
      class="group min-h-0 flex-1 overflow-hidden bg-terminal-bg text-terminal-fg"
      onLayout={(event) => paneWidth.set(event.bounds.size.width)}
    >
      <If when={props.compactHeader !== true}>
        <View
          class={`flex-row items-center justify-between gap-2 border-b border-border-subtle px-2.5 py-1 ${
            props.unifiedBar ? "border-t bg-sidebar" : "bg-surface-soft"
          }`}
          style={{ minHeight: props.unifiedBar ? 36 : isRegular() ? 32 : 36 }}
        >
          <View class="min-w-0 flex-1 flex-row items-center gap-2">
            <View class={`size-1.5 shrink-0 rounded-full ${attentionDotClass(pane()?.state ?? "idle")}`} />
            <Text
              class="text-[12px] font-semibold leading-4 text-foreground"
              style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
            >
              {pane()?.title ?? "终端"}
            </Text>
            <If when={hasFailedExit()}>
              <Badge tone="danger" label={`退出 ${pane()!.exitCode}`} />
            </If>
            <Text
              class={`${textClasses.secondary} min-w-0 flex-1 font-mono`}
              style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
            >
              {connected() ? (ptyReasonLabelZh(pane()?.reason) || "终端会话") : "连接中…"}
            </Text>
          </View>

          <View class="relative shrink-0 flex-row items-center justify-end gap-1">
            <If when={isRegular()}>
              <If
                when={compactActions()}
                else={(
                  <View
                    class={`pointer-events-none absolute right-full top-0 bottom-0 mr-1 flex-row items-center gap-0.5 rounded-(--radius) pl-2 group-hover:pointer-events-auto group-focus-within:pointer-events-auto ${
                      props.unifiedBar ? "bg-sidebar" : "bg-surface-soft"
                    } ${intentRevealClass}`}
                  >
                    <Button
                      variant="ghost"
                      size="xs"
                      label={copiedTail() ? "已复制" : "复制"}
                      onPress={() => void copyScreenTail()}
                      tooltip="复制最近终端输出"
                    />
                    <Button
                      variant="ghost"
                      size="xs"
                      label="清屏"
                      onPress={() => termRef?.reset()}
                      tooltip="清空终端显示缓冲"
                    />
                    <Button
                      variant="ghost"
                      size="xs"
                      label="A-"
                      onPress={() => adjustTerminalFontSize(-1)}
                      accessibilityLabel="缩小终端字号"
                      tooltip={`当前字号 ${terminalFontSize()}px`}
                    />
                    <Text class="px-0.5 font-mono text-[11px] leading-4 text-muted-foreground">
                      {terminalFontSize()}
                    </Text>
                    <Button
                      variant="ghost"
                      size="xs"
                      label="A+"
                      onPress={() => adjustTerminalFontSize(1)}
                      accessibilityLabel="放大终端字号"
                      tooltip={`当前字号 ${terminalFontSize()}px`}
                    />
                    <Button
                      variant={showInputBar() ? "secondary" : "ghost"}
                      size="xs"
                      label="输入框"
                      onPress={() => showInputBar.update((v) => !v)}
                      tooltip="展开或收起中文输入法辅助框"
                    />
                    <Button
                      variant="ghost"
                      size="xs"
                      label="分屏"
                      disabled={spawningPane()}
                      onPress={() => splitHere("horizontal")}
                      accessibilityLabel="向右分屏"
                      tooltip="向右分屏 (⌘D)"
                    />
                    <Button
                      variant="ghost"
                      size="xs"
                      label={isZoomed() ? "还原" : "放大"}
                      onPress={() => togglePaneZoom(props.paneId)}
                      accessibilityLabel="放大或还原窗格"
                      tooltip="放大窗格 (⌘⇧Z)"
                    />
                  </View>
                )}
              >
                <View
                  class={`flex-row items-center gap-0.5 rounded-(--radius) ${
                    props.unifiedBar ? "bg-sidebar" : "bg-surface-soft"
                  } ${
                    actionsMenuOpen()
                      ? "pointer-events-auto opacity-100"
                      : `pointer-events-none group-hover:pointer-events-auto group-focus-within:pointer-events-auto ${intentRevealClass}`
                  }`}
                >
                  <Button
                    variant="ghost"
                    size="icon"
                    onPress={() => void copyScreenTail()}
                    accessibilityLabel={copiedTail() ? "已复制" : "复制"}
                    tooltip="复制最近终端输出"
                  >
                    <Icon name={copiedTail() ? "check" : "copy"} size="xs" tone={copiedTail() ? "accent" : "muted"} />
                  </Button>
                  <CascadeMenu
                    items={overflowMenuItems()}
                    placement={props.unifiedBar ? "top" : "bottom"}
                    align="end"
                    onOpenChange={(open) => actionsMenuOpen.set(open)}
                    accessibilityLabel="更多终端操作"
                    triggerClass={`size-8 min-h-8 items-center justify-center rounded-(--radius) border border-transparent bg-transparent hover:bg-surface-hover active:bg-surface-pressed ${motionClasses.color} ${focusRingClass}`}
                    trigger={<Icon name="more" size="xs" tone="muted" />}
                  />
                </View>
              </If>
            </If>

            <If
              when={hasFailedExit()}
              else={(
                <Button
                  variant="ghost"
                  size="xs"
                  label="发到对话"
                  disabled={handoffBusy()}
                  onPress={() => void handoffToChat(false)}
                  accessibilityLabel={ARIA_LABELS.terminalSendToChat}
                  tooltip="将终端最近输出发送到对话"
                />
              )}
            >
              <Button
                variant="danger"
                size="xs"
                icon="sparkles"
                label="让代理排查"
                disabled={handoffBusy()}
                onPress={() => void handoffToChat(true)}
                accessibilityLabel={ARIA_LABELS.terminalAskFixError}
                tooltip="提取报错输出并发送到对话排查"
              />
            </If>

            <If when={pane()?.exited === true}>
              <If
                when={compactActions()}
                else={(
                  <Button
                    variant="secondary"
                    size="xs"
                    icon="refresh"
                    label="重启"
                    disabled={paneBusy()}
                    onPress={() => void restartPaneById(props.paneId)}
                    accessibilityLabel="重启已退出终端"
                  />
                )}
              >
                <Button
                  variant="secondary"
                  size="icon"
                  disabled={paneBusy()}
                  onPress={() => void restartPaneById(props.paneId)}
                  accessibilityLabel="重启已退出终端"
                  tooltip="重启终端"
                >
                  <Icon name="refresh" size="xs" tone="default" />
                </Button>
              </If>
            </If>
            <If when={pane()?.state === "done" || pane()?.state === "blocked"}>
              <Button
                variant="ghost"
                size="icon"
                onPress={() => void settlePaneById(props.paneId)}
                accessibilityLabel="标记终端状态为已处理"
                tooltip="已处理"
              >
                <Icon name="check" size="xs" tone="accent" />
              </Button>
            </If>
            <Button
              variant="ghost"
              size="icon"
              disabled={paneBusy()}
              onPress={() => void closePane(props.paneId)}
              accessibilityLabel="关闭并终止终端"
              tooltip="关闭并终止终端进程"
            >
              <Icon name="close" size="xs" tone="muted" />
            </Button>
            {props.dockControls}
          </View>
        </View>
      </If>

      <If when={pane()?.exited === true && props.compactHeader === true}>
        <View class="flex-row items-center justify-between gap-2 border-b border-border-subtle bg-surface-soft px-2.5 py-1.5">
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
            <Button
              variant="secondary"
              size="xs"
              icon="refresh"
              label="重启"
              disabled={paneBusy()}
              onPress={() => void restartPaneById(props.paneId)}
            />
          </View>
        </View>
      </If>

      <If
        when={isRegular()}
        else={(
          <BaseButton
            onPress={() => mobileInputRef?.focus()}
            accessibilityLabel={ARIA_LABELS.terminalTapToType}
            class="min-h-0 flex-1 items-stretch justify-start bg-terminal-bg px-1.5 py-1 text-terminal-fg"
          >
            <Terminal
              ref={(ref) => {
                termRef = ref;
                if (pendingWrite) flushOutput();
              }}
              scrollback={4000}
              fontSize={Math.max(10, terminalFontSize() - 1)}
              lineHeight={Math.max(14, terminalFontSize() + 3)}
              accessibilityLabel={pane()?.title ?? "交互式终端"}
              cursorClass="bg-terminal-fg/75"
              onData={handleData}
              onResize={handleResize}
              class="h-full w-full bg-terminal-bg text-terminal-fg"
            />
          </BaseButton>
        )}
      >
        <View class="min-h-0 flex-1 bg-terminal-bg px-1.5 py-1 text-terminal-fg">
          <Terminal
            ref={(ref) => {
              termRef = ref;
              if (pendingWrite) flushOutput();
            }}
            scrollback={4000}
            fontSize={terminalFontSize()}
            lineHeight={terminalFontSize() + 5}
            accessibilityLabel={pane()?.title ?? "交互式终端"}
            cursorClass="bg-terminal-fg/75"
            onData={handleData}
            onResize={handleResize}
            class="h-full w-full bg-terminal-bg text-terminal-fg"
          />
        </View>
      </If>

      <If when={inputBarVisible()}>
        <View class="gap-1.5 border-t border-border-subtle bg-sidebar px-2 py-1.5">
          <Scroll horizontal contentClass="flex-row items-center gap-1">
            {MOBILE_QUICK_KEYS.map((key) => (
              <BaseButton
                onPress={() => sendRaw(key.seq)}
                accessibilityLabel={key.title}
                class={`items-center justify-center rounded-(--radius) bg-surface-soft px-2.5 py-1 active:bg-surface-pressed hover:bg-surface-hover ${
                  isRegular() ? "min-w-7" : "min-w-9"
                } ${motionClasses.color} ${focusRingClass}`}
                style={{ minHeight: isRegular() ? 28 : 36 }}
              >
                <Text class="font-mono text-[11px] font-medium leading-4 text-foreground">
                  {key.label}
                </Text>
              </BaseButton>
            ))}
            <BaseButton
              onPress={fitScreenNow}
              accessibilityLabel={ARIA_LABELS.terminalFit}
              class={`items-center justify-center rounded-(--radius) bg-surface-soft px-2.5 py-1 active:bg-surface-pressed hover:bg-surface-hover ${
                isRegular() ? "" : "min-w-9"
              } ${motionClasses.color} ${focusRingClass}`}
              style={{ minHeight: isRegular() ? 28 : 36 }}
            >
              <Text class="font-mono text-[11px] font-medium leading-4 text-muted-foreground">适配</Text>
            </BaseButton>
            <BaseButton
              onPress={() => void copyScreenTail()}
              accessibilityLabel={ARIA_LABELS.terminalCopyTail}
              class={`items-center justify-center rounded-(--radius) bg-surface-soft px-2.5 py-1 active:bg-surface-pressed hover:bg-surface-hover ${
                isRegular() ? "" : "min-w-9"
              } ${motionClasses.color} ${focusRingClass}`}
              style={{ minHeight: isRegular() ? 28 : 36 }}
            >
              <Text class="font-mono text-[11px] font-medium leading-4 text-muted-foreground">
                {copiedTail() ? "已复制" : "复制"}
              </Text>
            </BaseButton>
            <BaseButton
              onPress={() => void handoffToChat(hasFailedExit())}
              accessibilityLabel={hasFailedExit() ? ARIA_LABELS.terminalAskFixError : ARIA_LABELS.terminalSendToChat}
              class={`items-center justify-center rounded-(--radius) bg-surface-soft px-2.5 py-1 active:bg-surface-pressed hover:bg-surface-hover ${
                isRegular() ? "" : "min-w-9"
              } ${motionClasses.color} ${focusRingClass}`}
              style={{ minHeight: isRegular() ? 28 : 36 }}
            >
              <Text class="font-mono text-[11px] font-medium leading-4 text-foreground">
                {hasFailedExit() ? "让代理排查" : "发到对话"}
              </Text>
            </BaseButton>
          </Scroll>

          <View class="flex-row items-center gap-1.5">
            <Input
              ref={(ref) => { mobileInputRef = ref; }}
              value={mobileDraft()}
              onChange={(event) => mobileDraft.set(event.value)}
              onSubmit={submitMobileDraft}
              submitBehavior="submit"
              placeholder="输入命令或消息…"
              accessibilityLabel={ARIA_LABELS.terminalInput}
              class="min-w-0 flex-1 rounded-(--radius) border border-input bg-background px-2.5 py-1 font-mono text-[12px] leading-4 text-foreground placeholder:text-dim-foreground focus-visible:outline-2 focus-visible:outline-ring"
              style={{ minHeight: isRegular() ? 32 : 36 }}
            />
            <Button
              variant="primary"
              size="sm"
              icon="send"
              label="发送"
              onPress={submitMobileDraft}
              accessibilityLabel={ARIA_LABELS.terminalSend}
            />
          </View>
        </View>
      </If>
    </View>
  );
}
