import { Clipboard, createMotion, effect, horizontalSizeClass, openUrl, signal, Text, View } from "nsh";
import { Button as BaseButton, Collapsible, TextView } from "nsh/base";
import { oneLine } from "../../format";
import type { MessageCitation } from "../../protocol";
import { activeRun, activeStatus, isBotSessionActive, showLiveWorking } from "../../store";
import { focusRingClass, intentRevealClass, markdownClasses, motionClasses, textClasses } from "../../theme";
import { showToast } from "../../toast";
import {
  type AssistantTranscriptItem,
  formatCharCount,
  type ReasoningTranscriptItem,
  type UserTranscriptItem,
} from "../../transcript";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { LiveToolRow } from "./ToolActivity";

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
    <Text class="text-[12px] font-bold leading-[18px] text-primary animate-pulse motion-reduce:animate-none">
      ▍
    </Text>
  );
}

function ThinkingDots(props: { tone?: "primary" | "warning" }) {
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
  const dot1 = createMotion(pulseSpec(0));
  const dot2 = createMotion(pulseSpec(180));
  const dot3 = createMotion(pulseSpec(360));
  const color = () => (props.tone === "warning" ? "bg-warning" : "bg-primary");
  return (
    <View class="flex-row items-center gap-1 px-0.5">
      <View class={`size-1.5 rounded-full ${color()}`} style={dot1.style} />
      <View class={`size-1.5 rounded-full ${color()}`} style={dot2.style} />
      <View class={`size-1.5 rounded-full ${color()}`} style={dot3.style} />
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
  const copied = signal(false);
  let timer: number | undefined;
  const copy = () => {
    void Clipboard.writeText(props.text)
      .then((result) => {
        if (result === "failed") return;
        copied.set(true);
        if (timer !== undefined) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = undefined;
          copied.set(false);
        }, 1800);
      })
      .catch(() => undefined);
  };
  return (
    <Button
      variant="ghost"
      size="xs"
      class="min-h-6 px-1.5 py-0.5"
      onPress={copy}
      accessibilityLabel={props.accessibilityLabel ?? "Copy text"}
    >
      <Icon name={copied() ? "check" : "copy"} size="xs" tone={copied() ? "accent" : "muted"} />
    </Button>
  );
}

export function UserMessageRow(props: { item: UserTranscriptItem }) {
  const isRegular = () => horizontalSizeClass() === "regular";
  const enterMotion = useSubtleEnterMotion(props.item.animateEnter === true);
  return (
    <View class="group items-end gap-0.5" style={enterMotion?.style}>
      <View
        class={`${isRegular() ? "max-w-[82%]" : "max-w-[92%]"} gap-1.5 rounded-(--radius-xl) border border-border-subtle bg-surface-soft px-3.5 py-2.5 ${motionClasses.color}`}
      >
        <View selectable>
          <Text class={`${isRegular() ? "text-[12.5px] leading-[19px]" : "text-[13px] leading-[19px]"} text-foreground selection:bg-selection`}>
            {props.item.text}
          </Text>
        </View>
        <If when={props.item.attachments !== undefined && props.item.attachments > 0}>
          <Badge tone="neutral" label={`${props.item.attachments} attachment(s)`} />
        </If>
      </View>
      <If when={isRegular()}>
        <View class={`min-h-6 flex-row items-center justify-end ${intentRevealClass}`}>
          <CopyButton text={props.item.text} accessibilityLabel="Copy prompt" />
        </View>
      </If>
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

  return (
    <View class="group gap-1.5" style={enterMotion?.style}>
      <View class="min-h-6 flex-row items-center justify-between gap-2">
        <View class="min-w-0 flex-1 flex-row items-center gap-2">
          <View
            class={`size-5 shrink-0 items-center justify-center rounded-(--radius) border ${motionClasses.color} ${
              isLive()
                ? "border-primary/45 bg-primary-soft"
                : isBot()
                  ? "border-primary/25 bg-primary-soft/60"
                  : "border-border-subtle bg-surface-soft"
            }`}
          >
            <Icon
              name={isBot() ? "bot" : "sparkles"}
              size="xs"
              tone={isLive() || isBot() ? "accent" : "muted"}
            />
          </View>
          <Text class="shrink-0 text-[12px] font-semibold leading-4 text-foreground">
            {isBot() ? "Bot" : "Forge"}
          </Text>
          <If when={props.item.model !== undefined && props.item.model.length > 0}>
            <Text class="min-w-0 flex-1 font-mono text-[11px] leading-4 text-muted-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
              {props.item.model}
            </Text>
          </If>
          <If when={isLive()}>
            <Badge dot tone="primary" label="Streaming" />
          </If>
        </View>
        <View class={`min-h-6 shrink-0 ${isRegular() ? intentRevealClass : ""}`}>
          <If when={!isLive()}>
            <CopyButton text={props.item.text} accessibilityLabel="Copy assistant response" />
          </If>
        </View>
      </View>

      <View
        class={`${isRegular() ? "ml-2.5 pl-3.5" : "ml-1.5 pl-3"} border-l-2 ${motionClasses.color} ${
          isLive() ? "border-primary/50" : "border-transparent"
        }`}
      >
        <TextView
          markdown={displayedText()}
          options={{ streaming: isLive() }}
          selectable
          classes={markdownClasses}
          streamingCaret={isLive() ? <StreamingCaret /> : undefined}
          codeBlockActions={[{ id: "copy" }]}
        />

        <If when={(props.item.citations?.length ?? 0) > 0}>
          <View class="flex-row flex-wrap gap-1.5 pt-2">
            <Each of={props.item.citations ?? []} key={(citation) => citation.url}>
              {(citation) => (
                <BaseButton
                  onPress={() => {
                    const url = citation().url;
                    if (!url) return;
                    void openUrl(url)
                      .then((res) => {
                        if (!res.opened) {
                          void Clipboard.writeText(url);
                          showToast(`已复制链接：${citationLabel(citation())}`);
                        }
                      })
                      .catch(() => {
                        void Clipboard.writeText(url);
                        showToast(`已复制链接：${citationLabel(citation())}`);
                      });
                  }}
                  tooltip={citation().url}
                  accessibilityLabel={`打开引用链接 ${citationLabel(citation())}`}
                  class={`flex-row items-center gap-1 rounded-(--radius) border border-border-subtle bg-surface-soft px-2 py-1 hover:bg-surface-hover active:bg-surface-pressed ${motionClasses.color} ${focusRingClass}`}
                >
                  <Icon name="arrow-up-right" size="xs" tone="accent" />
                  <Text class="text-[11px] leading-4 text-foreground" style={{ numberOfLines: 1 }}>
                    {citationLabel(citation())}
                  </Text>
                </BaseButton>
              )}
            </Each>
          </View>
        </If>
      </View>
    </View>
  );
}

export function ReasoningDisclosure(props: { item: ReasoningTranscriptItem; embedded?: boolean }) {
  const open = signal(props.item.live === true);
  const isLive = () => props.item.live === true;
  const enterMotion = useSubtleEnterMotion(props.item.animateEnter === true);
  const displayedReasoning = useSmoothedStreamText(
    () => props.item.text,
    () => props.item.live === true,
  );
  return (
    <View
      class={props.embedded
        ? `overflow-hidden ${motionClasses.color} ${isLive() ? "bg-primary-soft/25" : "bg-transparent"}`
        : `overflow-hidden rounded-(--radius-lg) border ${motionClasses.color} ${
            isLive() ? "border-primary/35 bg-primary-soft/30" : "border-border-subtle/75 bg-surface-soft/60"
          }`}
      style={enterMotion?.style}
    >
      <Collapsible
        open={open()}
        reveal={!isLive()}
        content={(
          <View selectable class="border-t border-border-subtle/70 px-3 pb-2.5 pt-2">
            <Text class="text-[11.5px] leading-[17px] text-muted-foreground selection:bg-selection">
              {displayedReasoning()}
            </Text>
          </View>
        )}
      >
        <BaseButton
          selected={open()}
          onPress={() => open.update((value) => !value)}
          accessibilityLabel={isLive() ? "Toggle live thinking" : "Toggle thought process"}
          class={`w-full flex-row items-center justify-between gap-2 px-2.5 py-1 hover:bg-surface-hover/80 ${motionClasses.color} ${focusRingClass}`}
          style={{ minHeight: 26 }}
        >
          <View class="min-w-0 flex-1 flex-row items-center gap-2">
            <Icon name="brain" size="xs" tone={isLive() ? "accent" : "muted"} />
            <If when={isLive()}>
              <View class="size-1.5 rounded-full bg-primary animate-pulse motion-reduce:animate-none" />
            </If>
            <Text class={`text-[11.5px] leading-4 ${isLive() ? "font-medium text-foreground" : "font-medium text-muted-foreground"}`}>
              {isLive() ? "Thinking…" : "Thought process"}
            </Text>
            <Text class="font-mono text-[10.5px] leading-4 text-dim-foreground">{formatCharCount(props.item.charCount)}</Text>
          </View>
          <Icon name={open() ? "chevron-down" : "chevron-right"} size="xs" tone="muted" />
        </BaseButton>
      </Collapsible>
    </View>
  );
}

function LiveWorkingContent() {
  const run = () => activeRun();
  const isApproval = () => activeStatus() === "awaiting_approval";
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
          <View class={`w-fit flex-row items-center gap-2 rounded-(--radius-lg) border px-3 py-1.5 ${motionClasses.color} ${
            isApproval() ? "border-warning/40 bg-warning-soft" : "border-primary/25 bg-surface-soft"
          }`}>
            <Icon
              name={isApproval() ? "shield" : "brain"}
              size="xs"
              tone={isApproval() ? "warning" : "accent"}
            />
            <ThinkingDots tone={isApproval() ? "warning" : "primary"} />
            <Text class="text-[11.5px] font-medium leading-4 text-foreground">
              {run().activity ?? (isApproval() ? "Approval required" : "Thinking…")}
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
    <If when={showLiveWorking()}>
      <LiveWorkingContent />
    </If>
  );
}
