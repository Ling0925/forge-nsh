import { Clipboard, effect, horizontalSizeClass, type InputRef, Scroll, signal, Text, View } from "nsh";
import { Button as BaseButton, Input, Terminal, type TerminalRef } from "nsh/base";
import { attentionDotClass } from "../../fleet";
import { openPtyWebSocket, type PtyPaneSummary, ptyReadTail } from "../../pty-client";
import {
  activePaneId,
  adjustTerminalFontSize,
  checkAuthAndAutoPair,
  closePane,
  ptyBusy,
  ptyPanes,
  restartPaneById,
  settlePaneById,
  spawnThreadPane,
  terminalFontSize,
  togglePaneZoom,
  zoomedPaneId,
} from "../../pty-store";
import { focusRingClass, intentRevealClass, motionClasses, textClasses } from "../../theme";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { CascadeMenu, type CascadeMenuItem } from "../../ui/menu";

const MOBILE_QUICK_KEYS: readonly { label: string; seq: string; title: string }[] = [
  { label: "Esc", seq: "\x1b", title: "Escape" },
  { label: "Tab", seq: "\t", title: "Tab" },
  { label: "Ctrl+C", seq: "\x03", title: "Interrupt (Ctrl+C)" },
  { label: "Ctrl+D", seq: "\x04", title: "EOF (Ctrl+D)" },
  { label: "Ctrl+L", seq: "\x0c", title: "Clear screen (Ctrl+L)" },
  { label: "↑", seq: "\x1b[A", title: "Up arrow" },
  { label: "↓", seq: "\x1b[B", title: "Down arrow" },
  { label: "←", seq: "\x1b[D", title: "Left arrow" },
  { label: "→", seq: "\x1b[C", title: "Right arrow" },
  { label: "y", seq: "y\r", title: "Send y + Enter" },
  { label: "n", seq: "n\r", title: "Send n + Enter" },
  { label: "↵", seq: "\r", title: "Enter" },
];

export function TerminalPane(props: {
  paneId: string;
  compactHeader?: boolean;
}) {
  let termRef: TerminalRef | undefined;
  let mobileInputRef: InputRef | undefined;
  let socket: WebSocket | undefined;
  let pendingWrite = "";
  let flushFrame: number | undefined;
  let resizeTimer: number | undefined;
  let lastCols = 120;
  let lastRows = 32;

  const connected = signal(false);
  const mobileDraft = signal("");
  const showInputBar = signal(false);
  const copiedTail = signal(false);
  const paneWidth = signal(0);
  const actionsMenuOpen = signal(false);
  const pane = (): PtyPaneSummary | undefined => ptyPanes().find((p) => p.id === props.paneId);
  const isRegular = () => horizontalSizeClass() === "regular";
  const isZoomed = () => zoomedPaneId() === props.paneId;
  const compactActions = () => paneWidth() < 520;
  const inputBarVisible = () => !isRegular() || showInputBar();

  const fitScreenNow = () => {
    if (socket && socket.readyState === WebSocket.OPEN && lastCols >= 10 && lastRows >= 4) {
      socket.send(JSON.stringify({ type: "resize", cols: lastCols, rows: lastRows, force: true }));
    }
  };

  const copyScreenTail = async () => {
    try {
      const text = await ptyReadTail(props.paneId, 120);
      if (!text.trim()) return;
      await Clipboard.writeText(text);
      copiedTail.set(true);
      setTimeout(() => copiedTail.set(false), 1600);
    } catch {
      // Ignore copy errors.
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

    const connect = () => {
      if (disposed) return;
      const ws = openPtyWebSocket(id);
      socket = ws;

      ws.onopen = () => {
        if (disposed || socket !== ws) return;
        reconnectAttempt = 0;
        connected.set(true);
        ws.send(JSON.stringify({ type: "resize", cols: lastCols, rows: lastRows }));
      };

      ws.onmessage = (event) => {
        if (disposed || socket !== ws || typeof event.data !== "string") return;
        try {
          const msg = JSON.parse(event.data) as { type?: string; data?: string };
          if (msg.type === "snapshot") {
            pendingWrite = "";
            if (termRef) {
              termRef.reset();
              if (msg.data) termRef.write(msg.data);
            } else if (msg.data) {
              enqueueOutput(msg.data);
            }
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
    if (!current) return;
    activePaneId.set(current.id);
    void spawnThreadPane({
      threadId: current.threadId,
      workspace: current.workspace,
      cwd: current.cwd,
      preset: "shell",
      asSplit: axis,
    });
  };

  const overflowMenuItems = (): readonly CascadeMenuItem[] => [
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
      label: `缩小字号 (${terminalFontSize()}px → ${Math.max(9, terminalFontSize() - 1)}px)`,
      onSelect: () => adjustTerminalFontSize(-1),
    },
    {
      id: "font-increase",
      label: `放大字号 (${terminalFontSize()}px → ${Math.min(24, terminalFontSize() + 1)}px)`,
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
      onSelect: () => splitHere("horizontal"),
    },
    {
      id: "toggle-zoom",
      label: isZoomed() ? "还原窗格" : "放大窗格",
      onSelect: () => togglePaneZoom(props.paneId),
    },
  ];

  return (
    <View
      class="group min-h-0 flex-1 overflow-hidden bg-terminal-bg text-terminal-fg"
      onLayout={(event) => paneWidth.set(event.bounds.size.width)}
    >
      <If when={props.compactHeader !== true}>
        <View class="flex-row items-center justify-between gap-2 border-b border-border-subtle bg-surface-soft px-2.5 py-1" style={{ minHeight: 28 }}>
          <View class="min-w-0 flex-1 flex-row items-center gap-2">
            <View class={`size-1.5 shrink-0 rounded-full ${attentionDotClass(pane()?.state ?? "idle")}`} />
            <Text
              class="text-[11.5px] font-semibold leading-4 text-foreground"
              style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
            >
              {pane()?.title ?? "Terminal"}
            </Text>
            <Text
              class={`${textClasses.secondary} min-w-0 flex-1 font-mono`}
              style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
            >
              {connected() ? (pane()?.reason ?? "Shell") : "Connecting…"}
            </Text>
          </View>

          <View class="relative shrink-0 flex-row items-center justify-end gap-0.5">
            <If when={isRegular()}>
              <If
                when={compactActions()}
                else={(
                  <View class={`pointer-events-none absolute right-full top-0 bottom-0 mr-0.5 flex-row items-center gap-0.5 rounded-(--radius) bg-surface-soft pl-2 group-hover:pointer-events-auto group-focus-within:pointer-events-auto ${intentRevealClass}`}>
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
                  class={`absolute right-full top-0 bottom-0 mr-0.5 flex-row items-center gap-0.5 rounded-(--radius) bg-surface-soft pl-1.5 ${
                    actionsMenuOpen()
                      ? "pointer-events-auto opacity-100"
                      : `pointer-events-none group-hover:pointer-events-auto group-focus-within:pointer-events-auto ${intentRevealClass}`
                  }`}
                >
                  <Button
                    variant="ghost"
                    size="icon"
                    class="size-7 min-h-7"
                    onPress={() => void copyScreenTail()}
                    accessibilityLabel={copiedTail() ? "已复制" : "复制"}
                    tooltip="复制最近终端输出"
                  >
                    <Icon name={copiedTail() ? "check" : "copy"} size="xs" tone={copiedTail() ? "accent" : "muted"} />
                  </Button>
                  <CascadeMenu
                    items={overflowMenuItems()}
                    placement="bottom"
                    align="end"
                    onOpenChange={(open) => actionsMenuOpen.set(open)}
                    accessibilityLabel="更多终端操作"
                    triggerClass={`size-7 min-h-7 items-center justify-center rounded-(--radius) border border-transparent bg-transparent hover:bg-surface-hover active:bg-surface-pressed ${motionClasses.color} ${focusRingClass}`}
                    trigger={<Icon name="more" size="xs" tone="muted" />}
                  />
                </View>
              </If>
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
                    disabled={ptyBusy()}
                    onPress={() => void restartPaneById(props.paneId)}
                    accessibilityLabel="重启已退出终端"
                  />
                )}
              >
                <Button
                  variant="secondary"
                  size="icon"
                  class="size-7 min-h-7"
                  disabled={ptyBusy()}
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
                class="size-7 min-h-7"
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
              class={isRegular() ? "size-7 min-h-7" : "size-6 min-h-6"}
              onPress={() => void closePane(props.paneId)}
              accessibilityLabel="关闭并终止终端"
              tooltip="关闭并终止终端进程"
            >
              <Icon name="close" size="xs" tone="muted" />
            </Button>
          </View>
        </View>
      </If>

      <If when={pane()?.exited === true && props.compactHeader === true}>
        <View class="flex-row items-center justify-between gap-2 border-b border-border-subtle bg-surface-soft px-2.5 py-1.5">
          <Text class="font-mono text-[11px] leading-4 text-muted-foreground">
            Exited ({pane()?.exitCode ?? 0})
          </Text>
          <Button
            variant="secondary"
            size="xs"
            icon="refresh"
            label="Restart"
            disabled={ptyBusy()}
            onPress={() => void restartPaneById(props.paneId)}
          />
        </View>
      </If>

      <If
        when={isRegular()}
        else={(
          <BaseButton
            onPress={() => mobileInputRef?.focus()}
            accessibilityLabel="Tap to type in terminal"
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
              accessibilityLabel={pane()?.title ?? "Interactive terminal"}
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
            accessibilityLabel={pane()?.title ?? "Interactive terminal"}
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
                class={`rounded-(--radius) bg-surface-soft px-2 py-0.5 active:bg-surface-pressed hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
                style={{ minHeight: 26 }}
              >
                <Text class="font-mono text-[11px] font-medium leading-4 text-foreground">
                  {key.label}
                </Text>
              </BaseButton>
            ))}
            <BaseButton
              onPress={fitScreenNow}
              accessibilityLabel="Fit terminal width to this screen"
              class={`rounded-(--radius) bg-surface-soft px-2 py-0.5 active:bg-surface-pressed hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
              style={{ minHeight: 26 }}
            >
              <Text class="font-mono text-[11px] font-medium leading-4 text-muted-foreground">Fit</Text>
            </BaseButton>
            <BaseButton
              onPress={() => void copyScreenTail()}
              accessibilityLabel="Copy recent terminal output"
              class={`rounded-(--radius) bg-surface-soft px-2 py-0.5 active:bg-surface-pressed hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
              style={{ minHeight: 26 }}
            >
              <Text class="font-mono text-[11px] font-medium leading-4 text-muted-foreground">
                {copiedTail() ? "Copied" : "Copy"}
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
              placeholder="Type command or message…"
              accessibilityLabel="Terminal command input"
              class="min-w-0 flex-1 rounded-(--radius) border border-input bg-background px-2.5 py-1 font-mono text-[12px] leading-4 text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              style={{ minHeight: 34 }}
            />
            <Button
              variant="primary"
              size="sm"
              icon="send"
              label="Send"
              onPress={submitMobileDraft}
              accessibilityLabel="Send input to terminal"
            />
          </View>
        </View>
      </If>
    </View>
  );
}
