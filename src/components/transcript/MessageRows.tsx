import { Clipboard, createMotion, effect, horizontalSizeClass, openUrl, Scroll, signal, Text, View } from "nsh";
import {
  Button as BaseButton,
  Collapsible,
  type MarkdownExtension,
  TextView,
  type TextViewCodeAction,
  type TextViewCodeActionEvent,
  type TextViewCodeBlock,
  type TextViewCustomNode,
} from "nsh/base";
import { ARIA_LABELS, ariaOpenFileAtLine } from "../../copy";
import { formatTime, oneLine } from "../../format";
import type { MessageCitation } from "../../protocol";
import { ptySendInput } from "../../pty-client";
import { activePaneId, focusPane, panesForThread, setStageMode, spawnThreadPane, stageMode } from "../../pty-store";
import { openWorkspaceFileAtLine } from "../../review-store";
import {
  activeRun,
  activeSessionId,
  activeSnapshot,
  activeStatus,
  activeThreadMeta,
  activeWorking,
  canHover,
  composerText,
  connectionState,
  focusComposer,
  forkSession,
  insertTextIntoComposer,
  isBotSessionActive,
  isBusy,
  isPtyThread,
  sendDirectPrompt,
  showLiveWorking,
  workspace,
} from "../../store";
import { focusRingClass, intentRevealClassFor, markdownClasses, motionClasses, textClasses } from "../../theme";
import { showToast } from "../../toast";
import {
  type AssistantTranscriptItem,
  formatCharCount,
  formatDuration,
  type ReasoningTranscriptItem,
  type TurnDividerTranscriptItem,
  type UserTranscriptItem,
} from "../../transcript";
import {
  classifyLinkTarget,
  formatCodeLanguageLabel,
  formatCodeQuote,
  formatSelectionQuote,
  hasRunnableShellBlock,
  isRunnableShellLanguage,
  normalizeRunnableCommand,
  parseSafeHttpUrl,
} from "../../transcript-actions";
import { EMBLEM_MOTION_LIMIT_MS, observeReducedMotion, prefersReducedMotion } from "../../ui/a11y-primitives";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { createStatusAnnouncer, StatusMessage } from "../../ui/live-region";
import { LiveToolRow } from "./ToolActivity";

const FILE_MENTION_EXTENSIONS: MarkdownExtension[] = [
  {
    name: "fileMention",
    pattern: "@(?:[A-Za-z0-9_.-]+/)+[A-Za-z0-9_.-]+(?::L?\\d+(?:-L?\\d+)?|:\\d+(?::\\d+)?)?",
  },
];

export async function runCommandInSplitTerminal(
  rawCommand: string,
  options?: { readonly cwd?: string },
): Promise<void> {
  const command = normalizeRunnableCommand(rawCommand);
  if (!command) return;

  const sid = activeSessionId();
  const isRegular = horizontalSizeClass() === "regular";
  const targetMode = isRegular ? "split" : "terminal";
  const cwd =
    options?.cwd?.trim() ||
    activeSnapshot()?.workspace ||
    activeThreadMeta()?.worktreePath ||
    activeThreadMeta()?.workspace ||
    workspace();

  const reusablePanes = panesForThread(sid).filter((pane) => !pane.exited && pane.preset === "shell");
  const currentActive = activePaneId();
  const reusable = reusablePanes.find((pane) => pane.id === currentActive) ?? reusablePanes[0];

  if (reusable) {
    focusPane(reusable.id, targetMode);
    if (stageMode() === "chat") {
      setStageMode(targetMode);
    }
    try {
      await ptySendInput(reusable.id, `${command}\r`);
      showToast("已在终端执行命令");
    } catch {
      showToast("发送命令到终端失败", { tone: "danger" });
    }
    return;
  }

  const spawned = await spawnThreadPane({
    threadId: sid,
    workspace: activeThreadMeta()?.repoRoot || cwd,
    cwd,
    preset: "shell",
    openMode: targetMode,
  });
  if (!spawned) return;

  setTimeout(() => {
    void ptySendInput(spawned.id, `${command}\r`).catch(() => {
      showToast("发送命令到终端失败", { tone: "danger" });
    });
  }, 250);
  showToast("已在分屏终端运行命令");
}

function handleMarkdownLinkPress(rawUrl: string): void {
  const target = classifyLinkTarget(rawUrl);
  if (target.kind === "external") {
    const label = oneLine(target.url, 48);
    void openUrl(target.url)
      .then((res) => {
        if (!res.opened) {
          void Clipboard.writeText(target.url);
          showToast(`已复制链接：${label}`);
        }
      })
      .catch(() => {
        void Clipboard.writeText(target.url);
        showToast(`已复制链接：${label}`);
      });
    return;
  }
  if (target.kind === "file") {
    void openWorkspaceFileAtLine(target.path, target.line);
  }
}

function renderCustomMarkdownNode(node: TextViewCustomNode) {
  if (node.name === "fileMention" && node.text) {
    const target = classifyLinkTarget(node.text);
    if (target.kind === "file") {
      return (
        <BaseButton
          onPress={() => void openWorkspaceFileAtLine(target.path, target.line)}
          accessibilityLabel={ariaOpenFileAtLine(target.path, target.line, node.text)}
          tooltip={target.line ? `打开 ${target.path}:${target.line}` : `打开 ${target.path}`}
          class={`inline-flex rounded-[6px] border border-border bg-surface-raised px-1.5 py-0.5 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
        >
          <Text class="font-mono text-[12px] leading-4 text-accent-text underline">
            {node.text}
          </Text>
        </BaseButton>
      );
    }
  }
  return <Text class="text-[14px] leading-6 text-foreground">{node.text ?? ""}</Text>;
}

/** Soft entrance for newly added/live transcript blocks; never replays on cached history. */
function useSubtleEnterMotion(enabled: boolean) {
  if (!enabled) return undefined;
  return createMotion({
    enter: {
      keyframes: [
        { opacity: 0, translateY: 6 },
        { opacity: 1, translateY: 0 },
      ],
      duration: 180,
    },
  });
}

/**
 * Adaptive 60fps display pacer for streaming text:
 * - Initializes at current length so switching into an in-progress session never replays from 0.
 * - Glides smoothly through bursty SSE chunks (never splitting UTF-16 surrogate pairs).
 * - Snaps immediately to full text the instant streaming settles or completes.
 */
function useSmoothedStreamText(getText: () => string, getLive: () => boolean) {
  const displayedLength = signal(getText().length);
  let rafId: number | undefined;

  const stopRaf = () => {
    if (rafId !== undefined) {
      cancelAnimationFrame(rafId);
      rafId = undefined;
    }
  };

  const step = () => {
    rafId = undefined;
    const target = getText();
    const live = getLive();
    if (!live) {
      displayedLength.set(target.length);
      return;
    }
    const cur = displayedLength();
    if (cur >= target.length) {
      if (cur > target.length) displayedLength.set(target.length);
      return;
    }
    const remaining = target.length - cur;
    const advance = remaining <= 10
      ? Math.max(2, Math.ceil(remaining / 2))
      : Math.max(4, Math.ceil(remaining * 0.24));
    let next = Math.min(target.length, cur + advance);
    // Avoid slicing inside a UTF-16 surrogate pair (emoji / extended CJK).
    if (next < target.length) {
      const code = target.charCodeAt(next - 1);
      if (code >= 0xd800 && code <= 0xdbff) {
        next = Math.min(target.length, next + 1);
      }
    }
    displayedLength.set(next);
    if (next < target.length) {
      rafId = requestAnimationFrame(step);
    }
  };

  effect(() => {
    const target = getText();
    const live = getLive();
    if (!live) {
      stopRaf();
      displayedLength.set(target.length);
      return () => stopRaf();
    }
    const cur = displayedLength();
    if (target.length < cur) {
      stopRaf();
      displayedLength.set(target.length);
    } else if (target.length > cur && rafId === undefined) {
      rafId = requestAnimationFrame(step);
    }
    return () => stopRaf();
  });

  return () => {
    const target = getText();
    if (!getLive()) return target;
    const len = displayedLength();
    return len >= target.length ? target : target.slice(0, len);
  };
}

function StreamingCaret() {
  return (
    <Text class="text-[12px] font-bold leading-[18px] text-accent-text animate-pulse motion-reduce:animate-none">
      ▍
    </Text>
  );
}

function ThinkingDots(props: { tone?: "primary" | "warning" }) {
  const initialReduced = prefersReducedMotion();
  const animate = signal(!initialReduced);

  effect(() => {
    const stopObserve = observeReducedMotion((reduced) => {
      if (reduced) {
        animate.set(false);
      }
    });
    let limitTimer: ReturnType<typeof setTimeout> | undefined;
    if (!initialReduced) {
      limitTimer = setTimeout(() => {
        animate.set(false);
      }, EMBLEM_MOTION_LIMIT_MS);
    }
    return () => {
      stopObserve();
      if (limitTimer !== undefined) clearTimeout(limitTimer);
    };
  });

  const pulseSpec = (delay: number) => ({
    enter: {
      keyframes: [
        { opacity: 0.35, translateY: 0 },
        { opacity: 1, translateY: -2.5 },
        { opacity: 0.35, translateY: 0 },
      ],
      duration: 1050,
      delay,
      iterations: Infinity,
    },
  });
  const dot1 = initialReduced ? undefined : createMotion(pulseSpec(0));
  const dot2 = initialReduced ? undefined : createMotion(pulseSpec(180));
  const dot3 = initialReduced ? undefined : createMotion(pulseSpec(360));
  const color = () => (props.tone === "warning" ? "bg-warning" : "bg-primary");
  return (
    <View class="flex-row items-center gap-1 px-0.5">
      <View class={`size-1.5 rounded-full ${color()}`} style={animate() ? dot1?.style : undefined} />
      <View class={`size-1.5 rounded-full ${color()}`} style={animate() ? dot2?.style : undefined} />
      <View class={`size-1.5 rounded-full ${color()}`} style={animate() ? dot3?.style : undefined} />
    </View>
  );
}

function citationLabel(citation: MessageCitation): string {
  if (citation.title?.trim()) return oneLine(citation.title, 36);
  try {
    return new URL(citation.url).hostname;
  } catch {
    return oneLine(citation.url, 36);
  }
}

export function CopyButton(props: { text: string; accessibilityLabel?: string }) {
  const isRegular = () => horizontalSizeClass() === "regular";
  const copied = signal(false);
  let timer: number | undefined;
  const copy = () => {
    void Clipboard.writeText(props.text)
      .then((result) => {
        if (result === "failed") {
          showToast("复制失败", { tone: "danger" });
          return;
        }
        copied.set(true);
        if (timer !== undefined) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = undefined;
          copied.set(false);
        }, 1800);
      })
      .catch(() => {
        showToast("复制失败", { tone: "danger" });
      });
  };
  return (
    <View class="relative">
      <Button
        variant="ghost"
        size="icon"
        class={isRegular() ? "size-8 min-h-8" : "size-9 min-h-9"}
        onPress={copy}
        tooltip={copied() ? "已复制" : (props.accessibilityLabel ?? "复制")}
        accessibilityLabel={props.accessibilityLabel ?? "复制文本"}
      >
        <Icon name={copied() ? "check" : "copy"} size="xs" tone={copied() ? "default" : "muted"} />
      </Button>
      <StatusMessage
        politeness="polite"
        visuallyHidden
        message={copied() ? "已复制" : ""}
      />
    </View>
  );
}

export function UserMessageRow(props: { item: UserTranscriptItem }) {
  const isRegular = () => horizontalSizeClass() === "regular";
  const enterMotion = useSubtleEnterMotion(props.item.animateEnter === true);
  return (
    <View class="group items-end gap-1" style={enterMotion?.style}>
      <View
        class={`${isRegular() ? "max-w-[78%]" : "max-w-[88%]"} gap-2 rounded-(--radius-2xl) border border-border-subtle/70 bg-surface-raised px-4 py-3 ${motionClasses.color}`}
      >
        <View selectable>
          <Text class="text-[14px] leading-6 text-foreground selection:bg-selection">
            {props.item.text}
          </Text>
        </View>
        <If when={props.item.attachments !== undefined && props.item.attachments > 0}>
          <Badge tone="neutral" label={`${props.item.attachments} 个附件`} />
        </If>
      </View>
      <View class={`min-h-8 flex-row items-center justify-end gap-1.5 ${intentRevealClassFor(canHover())}`}>
        <If when={props.item.timestamp !== undefined}>
          <Text class={`${textClasses.stat} text-dim-foreground`}>
            {formatTime(props.item.timestamp)}
          </Text>
        </If>
        <Button
          variant="ghost"
          size="icon"
          class={isRegular() ? "size-8 min-h-8" : "size-9 min-h-9"}
          onPress={() => {
            composerText.set(props.item.text);
            focusComposer();
            showToast("已载入提问到输入框");
          }}
          tooltip="编辑重发"
          accessibilityLabel={ARIA_LABELS.editAndResend}
        >
          <Icon name="edit" size="xs" tone="muted" />
        </Button>
        <CopyButton text={props.item.text} accessibilityLabel="复制提问" />
      </View>
    </View>
  );
}

function CodeBlockCard(props: { block: TextViewCodeBlock }) {
  const isRegular = () => horizontalSizeClass() === "regular";
  const copied = signal(false);
  let timer: number | undefined;
  const runnable = () => isRunnableShellLanguage(props.block.language);
  const pillClass = () =>
    `${isRegular() ? "min-h-8" : "min-h-9"} flex-row items-center gap-1 rounded-(--radius) border border-border-subtle bg-surface-overlay/90 px-2 hover:bg-surface-hover active:bg-surface-pressed ${motionClasses.color} ${focusRingClass}`;

  const copyCode = () => {
    void Clipboard.writeText(props.block.code)
      .then((result) => {
        if (result === "failed") {
          showToast("复制代码失败", { tone: "danger" });
          return;
        }
        copied.set(true);
        showToast(`已复制 ${formatCodeLanguageLabel(props.block.language)} 代码`);
        if (timer !== undefined) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = undefined;
          copied.set(false);
        }, 1800);
      })
      .catch(() => {
        showToast("复制代码失败", { tone: "danger" });
      });
  };

  const quoteCode = () => {
    const quoted = formatCodeQuote(props.block.code, props.block.language);
    if (!quoted) return;
    insertTextIntoComposer(quoted, { focus: true });
    showToast(`已引用 ${formatCodeLanguageLabel(props.block.language)} 代码块到输入框`);
  };

  const runCode = () => {
    if (!runnable()) return;
    void runCommandInSplitTerminal(props.block.code);
  };

  return (
    <View class="my-1 overflow-hidden rounded-(--radius-lg) border border-code-border bg-code">
      <View
        selectable={false}
        class="flex-row items-center justify-between gap-2 border-b border-code-border bg-surface-soft/50 px-3.5 py-1.5"
      >
        <Text class="min-w-0 flex-1 font-mono text-[12px] font-medium leading-4 text-muted-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
          {formatCodeLanguageLabel(props.block.language)}
        </Text>
        <View class="shrink-0 flex-row items-center gap-1.5">
          <BaseButton
            onPress={copyCode}
            accessibilityLabel={copied() ? "已复制" : "复制代码"}
            tooltip={copied() ? "已复制" : "复制代码"}
            class={pillClass()}
          >
            <Icon name={copied() ? "check" : "copy"} size="xs" tone={copied() ? "default" : "muted"} />
            <Text class="text-[12px] font-medium leading-4 text-muted-foreground">
              {copied() ? "已复制" : "复制"}
            </Text>
          </BaseButton>
          <BaseButton
            onPress={quoteCode}
            accessibilityLabel={ARIA_LABELS.codeBlockQuote}
            tooltip="引用到输入框"
            class={pillClass()}
          >
            <Text class="text-[12px] font-medium leading-4 text-muted-foreground">引用</Text>
          </BaseButton>
          <If when={runnable()}>
            <BaseButton
              onPress={runCode}
              accessibilityLabel={ARIA_LABELS.codeBlockRun}
              tooltip="在终端运行"
              class={pillClass()}
            >
              <Icon name="terminal" size="xs" tone="muted" />
              <Text class="text-[12px] font-medium leading-4 text-muted-foreground">运行</Text>
            </BaseButton>
          </If>
        </View>
      </View>
      <TextView
        document={{
          blocks: [
            {
              type: "codeBlock",
              code: props.block.code,
              ...(props.block.language ? { language: props.block.language } : {}),
            },
          ],
        }}
        selectable
        classes={{
          root: "gap-0",
          codeBlock: "my-0 rounded-none border-0 bg-transparent",
          codeBlockScroll: "px-4 py-3.5",
          codeBlockCode: markdownClasses.codeBlockCode,
        }}
      />
    </View>
  );
}

export function AssistantMessageRow(props: { item: AssistantTranscriptItem }) {
  const isLive = () => props.item.live === true;
  const isBot = () => isBotSessionActive();
  const isRegular = () => horizontalSizeClass() === "regular";
  const enterMotion = useSubtleEnterMotion(props.item.animateEnter === true);
  const displayedText = useSmoothedStreamText(
    () => props.item.text,
    () => props.item.live === true,
  );
  const selectedText = signal("");
  const actionBtnClass = () => (isRegular() ? "size-8 min-h-8" : "size-9 min-h-9");
  const codeBlockActions = (): TextViewCodeAction[] => {
    const actions: TextViewCodeAction[] = [
      { id: "copy", label: "复制代码" },
      { id: "quote", label: ARIA_LABELS.codeBlockQuote },
    ];
    if (hasRunnableShellBlock(displayedText())) {
      actions.push({ id: "run", label: ARIA_LABELS.codeBlockRun });
    }
    return actions;
  };
  const handleCodeBlockAction = (event: TextViewCodeActionEvent) => {
    if (event.id === "copy") {
      showToast(`已复制 ${formatCodeLanguageLabel(event.code.language)} 代码`);
      return;
    }
    if (event.id === "quote") {
      const quoted = formatCodeQuote(event.code.code, event.code.language);
      if (quoted) {
        insertTextIntoComposer(quoted, { focus: true });
        showToast(`已引用 ${formatCodeLanguageLabel(event.code.language)} 代码块到输入框`);
      }
      return;
    }
    if (event.id === "run") {
      if (!isRunnableShellLanguage(event.code.language)) {
        showToast("仅支持在终端运行 Shell 代码块");
        return;
      }
      void runCommandInSplitTerminal(event.code.code);
    }
  };
  const renderCodeBlockAction = (action: TextViewCodeAction) => {
    const text = action.id === "quote"
      ? "引用"
      : action.id === "run"
        ? "运行"
        : (action.label ?? action.id);
    return (
      <View class="min-h-7 flex-row items-center justify-center rounded-(--radius) border border-border-subtle bg-surface-overlay/90 px-2 hover:bg-surface-hover">
        <Text class="text-[12px] font-medium leading-4 text-muted-foreground">
          {text}
        </Text>
      </View>
    );
  };

  return (
    <View class="group gap-2" style={enterMotion?.style}>
      <View class="w-full">
        <TextView
          markdown={displayedText()}
          options={{ streaming: isLive() }}
          extensions={FILE_MENTION_EXTENSIONS}
          selectable
          links="report"
          classes={markdownClasses}
          streamingCaret={isLive() ? <StreamingCaret /> : undefined}
          codeBlockActions={codeBlockActions()}
          renderCodeBlockAction={renderCodeBlockAction}
          renderCodeBlock={(block) => <CodeBlockCard block={block} />}
          renderCustom={renderCustomMarkdownNode}
          onLinkPress={(event) => handleMarkdownLinkPress(event.url)}
          onCodeBlockAction={handleCodeBlockAction}
          onSelectionChange={(event) => selectedText.set(event.text.trim())}
        />

        <If when={(props.item.citations?.length ?? 0) > 0}>
          <View class="flex-row flex-wrap gap-1.5 pt-2">
            <Each of={props.item.citations ?? []} key={(citation) => citation.url}>
              {(citation) => (
                <BaseButton
                  onPress={() => {
                    const safeUrl = parseSafeHttpUrl(citation().url);
                    if (!safeUrl) {
                      showToast("不支持打开该链接协议", { tone: "danger" });
                      return;
                    }
                    void openUrl(safeUrl)
                      .then((res) => {
                        if (!res.opened) {
                          void Clipboard.writeText(safeUrl);
                          showToast(`已复制链接：${citationLabel(citation())}`);
                        }
                      })
                      .catch(() => {
                        void Clipboard.writeText(safeUrl);
                        showToast(`已复制链接：${citationLabel(citation())}`);
                      });
                  }}
                  tooltip={citation().url}
                  accessibilityLabel={`打开引用链接 ${citationLabel(citation())}`}
                  class={`${isRegular() ? "min-h-8" : "min-h-9"} flex-row items-center gap-1.5 rounded-(--radius-lg) border border-border-subtle bg-surface-soft px-2.5 py-1 hover:bg-surface-hover active:bg-surface-pressed ${motionClasses.color} ${focusRingClass}`}
                >
                  <Icon name="arrow-up-right" size="xs" tone="accent" />
                  <Text class="text-[12px] leading-4 text-foreground" style={{ numberOfLines: 1 }}>
                    {citationLabel(citation())}
                  </Text>
                </BaseButton>
              )}
            </Each>
          </View>
        </If>
      </View>

      <View class="min-h-8 flex-row flex-wrap items-center gap-2">
        <If when={props.item.timestamp !== undefined}>
          <Text class={`${textClasses.stat} text-dim-foreground`}>
            {formatTime(props.item.timestamp)}
          </Text>
        </If>
        <If when={selectedText().length > 0}>
          <Button
            variant="secondary"
            size="xs"
            icon="edit"
            label="引用选中"
            accessibilityLabel={ARIA_LABELS.quoteSelection}
            onPress={() => {
              const quoted = formatSelectionQuote(selectedText());
              if (!quoted) return;
              insertTextIntoComposer(quoted, { focus: true });
              selectedText.set("");
              showToast("已引用选中内容到输入框");
            }}
          />
        </If>
        <StatusMessage politeness="polite" when={isLive()} class={isLive() ? undefined : "sr-only"}>
          <View class="flex-row items-center gap-1.5">
            <ThinkingDots />
            <Text class="text-[12px] leading-4 text-dim-foreground">生成中…</Text>
          </View>
        </StatusMessage>
        <If when={!isLive()}>
          <View class={`flex-row items-center gap-0.5 ${intentRevealClassFor(canHover())}`}>
            <CopyButton text={props.item.text} accessibilityLabel="复制回复" />
            <If when={!isBot() && activeSessionId() !== undefined && props.item.retryInput !== undefined}>
              <Button
                variant="ghost"
                size="icon"
                class={actionBtnClass()}
                disabled={activeWorking() || isBusy("send") || connectionState() !== "online"}
                onPress={() => {
                  const input = props.item.retryInput;
                  if (input) void sendDirectPrompt(input.prompt, input.images);
                }}
                accessibilityLabel="重试此轮回复"
                tooltip="重试"
              >
                <Icon name="refresh" size="xs" tone="muted" />
              </Button>
            </If>
            <If when={activeSessionId() !== undefined && !isPtyThread(activeSessionId())}>
              <Button
                variant="ghost"
                size="icon"
                class={actionBtnClass()}
                disabled={isBusy("sessionOp") || connectionState() !== "online"}
                onPress={() => {
                  const id = activeSessionId();
                  if (id) void forkSession(id);
                }}
                accessibilityLabel="从当前会话创建分支"
                tooltip="分支会话"
              >
                <Icon name="git-branch" size="xs" tone="muted" />
              </Button>
            </If>
          </View>
        </If>
      </View>
    </View>
  );
}

export function TurnDividerRow(props: { item: TurnDividerTranscriptItem }) {
  const label = () => formatDuration(props.item.durationMs);
  return (
    <If when={label() !== undefined}>
      <View class="w-full flex-row items-center gap-3 py-1.5">
        <View class="h-px flex-1 bg-border-subtle/70" />
        <Text class={`shrink-0 ${textClasses.stat} text-dim-foreground`}>
          {`耗时 ${label()}`}
        </Text>
        <View class="h-px flex-1 bg-border-subtle/70" />
      </View>
    </If>
  );
}

export function ReasoningDisclosure(props: {
  item: ReasoningTranscriptItem;
  embedded?: boolean;
  forceOpen?: boolean;
}) {
  const open = signal(props.item.live === true);
  const isOpen = () => open() || props.forceOpen === true;
  const isLive = () => props.item.live === true;
  const enterMotion = useSubtleEnterMotion(props.item.animateEnter === true);
  const displayedReasoning = useSmoothedStreamText(
    () => props.item.text,
    () => props.item.live === true,
  );
  return (
    <View
      class={props.embedded
        ? `overflow-hidden ${motionClasses.color} bg-transparent`
        : `overflow-hidden rounded-(--radius-lg) border border-border-subtle/60 bg-transparent ${motionClasses.color}`}
      style={enterMotion?.style}
    >
      <Collapsible
        open={isOpen()}
        reveal={!isLive()}
        content={(
          <Scroll style={{ maxHeight: 240 }} contentClass="px-3.5 pb-3 pt-1.5">
            <View selectable class="border-l-2 border-border-subtle pl-3">
              <Text class="text-[12px] leading-5 text-muted-foreground selection:bg-selection">
                {displayedReasoning()}
              </Text>
            </View>
          </Scroll>
        )}
      >
        <BaseButton
          selected={isOpen()}
          onPress={() => open.update((value) => !value)}
          accessibilityLabel={isLive() ? "展开或收起实时思考" : "展开或收起思考过程"}
          class={`w-full flex-row items-center justify-between gap-2 px-3 py-1.5 hover:bg-surface-soft/60 ${motionClasses.color} ${focusRingClass}`}
          style={{ minHeight: horizontalSizeClass() === "regular" ? 32 : 36 }}
        >
          <View class="min-w-0 flex-1 flex-row items-center gap-2">
            <Icon name="brain" size="xs" tone="muted" />
            <If when={isLive()}>
              <View class="size-1.5 rounded-full bg-foreground animate-pulse motion-reduce:animate-none" />
            </If>
            <Text class={`text-[12px] leading-4 ${isLive() ? "font-medium text-foreground" : "font-medium text-muted-foreground"}`}>
              {isLive() ? "正在思考…" : "思考过程"}
            </Text>
            <Text class={`${textClasses.stat} text-dim-foreground`}>{formatCharCount(props.item.charCount)}</Text>
          </View>
          <Icon name={isOpen() ? "chevron-down" : "chevron-right"} size="xs" tone="muted" />
        </BaseButton>
      </Collapsible>
    </View>
  );
}

function LiveWorkingContent() {
  const run = () => activeRun();
  const isApproval = () => activeStatus() === "awaiting_approval";
  const activityText = () => run().activity ?? (isApproval() ? "等待确认" : "正在思考…");
  const activityAnnouncer = createStatusAnnouncer({
    debounceMs: 250,
    initial: activityText(),
  });
  effect(() => {
    activityAnnouncer.update(activityText());
    return () => activityAnnouncer.dispose();
  });
  const enterMotion = createMotion({
    enter: {
      keyframes: [
        { opacity: 0, translateY: 4 },
        { opacity: 1, translateY: 0 },
      ],
      duration: 160,
    },
  });
  return (
    <View style={enterMotion.style}>
      <If
        when={run().currentTool !== undefined}
        else={(
          <View class={`w-fit flex-row items-center gap-2 rounded-(--radius-lg) border px-3 py-1.5 bg-surface-soft/50 ${motionClasses.color} ${
            isApproval() ? "border-border-strong" : "border-border-subtle/70"
          }`}>
            <Icon
              name={isApproval() ? "shield" : "brain"}
              size="xs"
              tone={isApproval() ? "default" : "muted"}
            />
            <ThinkingDots tone={isApproval() ? "warning" : "primary"} />
            <Text class="text-[12px] font-medium leading-4 text-foreground">
              {activityAnnouncer.value()}
            </Text>
          </View>
        )}
      >
        <LiveToolRow />
      </If>
    </View>
  );
}

export function LiveWorkingRow() {
  return (
    <StatusMessage politeness="polite" when={showLiveWorking()} class={showLiveWorking() ? undefined : "sr-only"}>
      <LiveWorkingContent />
    </StatusMessage>
  );
}
