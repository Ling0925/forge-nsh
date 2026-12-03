import { createMotion, effect, horizontalSizeClass, Scroll, signal, Text, View } from "nsh";
import type { ScrollEvent, ScrollRef } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { ptyPresets } from "../pty-store";
import {
  activePlan,
  activeRun,
  activeSessionId,
  activeSnapshot,
  activeSnapshotLoading,
  activeStatus,
  activeWorking,
  childSessionsForActive,
  composerText,
  connectionState,
  createSession,
  createThread,
  hasTranscriptContent,
  isBotSessionActive,
  isBusy,
  liveSubAgentsForActive,
  openBotSession,
  openNewThreadDialog,
  openReview,
  retryLastTurn,
  scrollToBottomTick,
  showLiveWorking,
  transcriptItems,
  type TranscriptItem,
} from "../store";
import { elevatedShadow, focusRingClass, motionClasses, textClasses } from "../theme";
import { BotHeroEmblem, ForgeHeroEmblem, ThreadHeroEmblem } from "../ui/animated-emblems";
import { Button } from "../ui/button";
import { Icon, type IconName } from "../ui/icon";
import { BotDispatchCard, BotManagedStrip, DispatcherNoticeCard } from "./transcript/BotCards";
import {
  AssistantMessageRow,
  LiveWorkingRow,
  ReasoningDisclosure,
  UserMessageRow,
} from "./transcript/MessageRows";
import { ToolGroupRow } from "./transcript/ToolActivity";

interface StarterCard {
  icon: IconName;
  title: string;
  subtitle: string;
  prompt: string;
}

const STARTER_PROMPTS: readonly StarterCard[] = [
  {
    icon: "compass",
    title: "Explore repository",
    subtitle: "Map layout, entry points, and scripts",
    prompt: "Explore this repository and summarize its structure",
  },
  {
    icon: "git-branch",
    title: "Review git changes",
    subtitle: "Inspect diffs & recent commits",
    prompt: "Review recent git changes and flag any risks",
  },
  {
    icon: "layers",
    title: "Explain architecture",
    subtitle: "Trace data flow and core modules",
    prompt: "Explain the architecture and key data flows",
  },
  {
    icon: "code",
    title: "Check for bugs",
    subtitle: "Audit edge cases, types, and tests",
    prompt: "Check for potential bugs and missing edge cases",
  },
];

const BOT_STARTER_PROMPTS: readonly StarterCard[] = [
  {
    icon: "layers",
    title: "查看项目与会话",
    subtitle: "列出所有 Project 与当前运行状态",
    prompt: "列出所有项目和正在运行的会话",
  },
  {
    icon: "bot",
    title: "并行拆分与分发",
    subtitle: "按模块分发到多个独立会话异步执行",
    prompt: "帮我拆分任务并分发到不同会话并行处理",
  },
  {
    icon: "terminal",
    title: "启动 CLI 终端",
    subtitle: "在指定项目目录拉起 Claude Code / Codex",
    prompt: "启动一个 Claude Code 终端来排查问题",
  },
  {
    icon: "inbox",
    title: "汇总最新进度",
    subtitle: "聚合所有已分发会话的结果与待审批项",
    prompt: "汇总所有已分发会话的最新进度",
  },
];

const BOT_CAPABILITIES: readonly { icon: IconName; label: string }[] = [
  { icon: "layers", label: "按 Project 路由" },
  { icon: "bot", label: "多会话并行分发" },
  { icon: "shield", label: "审批与结果回流" },
];

type TraceStep = Extract<TranscriptItem, { kind: "reasoning" | "tool_group" }>;
type GroupedTranscriptEntry =
  | { id: string; kind: "single"; item: TranscriptItem }
  | { id: string; kind: "trace"; steps: readonly TraceStep[] };

function groupTranscriptEntries(items: readonly TranscriptItem[]): readonly GroupedTranscriptEntry[] {
  const entries: GroupedTranscriptEntry[] = [];
  let traceBuffer: TraceStep[] = [];

  const flushTrace = () => {
    if (traceBuffer.length === 0) return;
    // Always use a stable `trace:<firstId>` key so adding a 2nd step after a live
    // reasoning/tool item never remounts the existing step.
    entries.push({
      id: `trace:${traceBuffer[0]!.id}`,
      kind: "trace",
      steps: traceBuffer,
    });
    traceBuffer = [];
  };

  for (const item of items) {
    if (item.kind === "reasoning" || item.kind === "tool_group") {
      traceBuffer.push(item);
    } else {
      flushTrace();
      entries.push({ id: item.id, kind: "single", item });
    }
  }
  flushTrace();
  return entries;
}

function TraceStepRow(props: { step: TraceStep; first: boolean }) {
  // Branch via plain `if` outside JSX so NSH mounts the child once per key and
  // only updates its reactive `item` getter on streaming chunks.
  if (props.step.kind === "reasoning") {
    return (
      <View class={props.first ? "" : "border-t border-border-subtle/55"}>
        <ReasoningDisclosure item={props.step as Extract<TraceStep, { kind: "reasoning" }>} embedded />
      </View>
    );
  }
  return (
    <View class={props.first ? "" : "border-t border-border-subtle/55"}>
      <ToolGroupRow item={props.step as Extract<TraceStep, { kind: "tool_group" }>} embedded />
    </View>
  );
}

function ActivityTraceBlock(props: { steps: readonly TraceStep[] }) {
  const hasLive = () =>
    props.steps.some(
      (step) =>
        (step.kind === "reasoning" && step.live === true) ||
        (step.kind === "tool_group" && step.calls.some((c) => c.status === "pending")),
    );
  return (
    <View
      class={`overflow-hidden rounded-(--radius-xl) border bg-surface-soft/55 ${motionClasses.color} ${
        hasLive() ? "border-primary/35" : "border-border-subtle/80"
      }`}
    >
      <Each of={props.steps} key={(step) => step.id}>
        {(step, idx) => <TraceStepRow step={step()} first={idx() === 0} />}
      </Each>
    </View>
  );
}

function GroupedEntryRow(props: { entry: GroupedTranscriptEntry }) {
  // Entry kind is invariant for a given key; branch once on mount so streaming
  // updates never unmount/remount the subtree.
  if (props.entry.kind === "trace") {
    return <ActivityTraceBlock steps={(props.entry as Extract<GroupedTranscriptEntry, { kind: "trace" }>).steps} />;
  }
  return <TranscriptItemRow item={(props.entry as Extract<GroupedTranscriptEntry, { kind: "single" }>).item} />;
}

function TranscriptItemRow(props: { item: TranscriptItem }) {
  if (props.item.kind === "user") return <UserMessageRow item={props.item} />;
  if (props.item.kind === "reasoning") return <ReasoningDisclosure item={props.item} />;
  if (props.item.kind === "tool_group") return <ToolGroupRow item={props.item} />;
  if (props.item.kind === "bot_dispatch") return <BotDispatchCard item={props.item} />;
  if (props.item.kind === "dispatcher_notice") return <DispatcherNoticeCard item={props.item} />;
  return <AssistantMessageRow item={props.item} />;
}

function PlanStrip() {
  const expanded = signal(false);
  const plan = () => activePlan();
  const completedCount = () => (plan()?.steps ?? []).filter((step) => step.status === "completed").length;
  const totalCount = () => plan()?.steps.length ?? 0;
  const currentStep = () => (plan()?.steps ?? []).find((step) => step.status === "in_progress");

  return (
    <If when={plan() !== undefined && totalCount() > 0}>
      <View class="mx-auto w-full max-w-[780px] px-4 pt-2">
        <View class="rounded-(--radius-lg) border border-border-subtle bg-surface-soft px-3 py-2">
          <BaseButton
            onPress={() => expanded.update((v) => !v)}
            accessibilityLabel="Toggle task plan"
            class={`w-full flex-row items-center justify-between gap-2 ${focusRingClass}`}
          >
            <View class="min-w-0 flex-1 flex-row items-center gap-2">
              <Icon name="compass" size="xs" tone="accent" />
              <Text class="text-[12px] font-semibold leading-4 text-foreground">
                Plan {completedCount()}/{totalCount()}
              </Text>
              <If when={currentStep() !== undefined}>
                <Text
                  class={`${textClasses.secondary} min-w-0 flex-1`}
                  style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                >
                  {currentStep()!.step}
                </Text>
              </If>
            </View>
            <Icon name={expanded() ? "chevron-down" : "chevron-right"} size="xs" tone="muted" />
          </BaseButton>
          <If when={expanded()}>
            <View class="gap-1.5 pt-2">
              <Each of={plan()?.steps ?? []} key={(step, idx) => `${idx}-${step.step}`}>
                {(step) => (
                  <View class="flex-row items-start gap-2">
                    <View
                      class={`mt-1.5 size-1.5 shrink-0 rounded-full ${
                        step().status === "completed"
                          ? "bg-success"
                          : step().status === "in_progress"
                            ? "bg-primary animate-pulse motion-reduce:animate-none"
                            : "bg-muted-foreground/40"
                      }`}
                    />
                    <Text
                      class={`min-w-0 flex-1 text-[12px] leading-4 ${
                        step().status === "completed" ? "text-muted-foreground" : "text-foreground"
                      }`}
                    >
                      {step().step}
                    </Text>
                  </View>
                )}
              </Each>
            </View>
          </If>
        </View>
      </View>
    </If>
  );
}

function SubAgentsStrip() {
  const agentCount = () => Math.max(liveSubAgentsForActive().length, childSessionsForActive().length);
  const runningCount = () => liveSubAgentsForActive().filter((a) => a.status === "running").length;

  return (
    <If when={agentCount() > 0}>
      <View class="mx-auto w-full max-w-[780px] px-4 pt-2">
        <BaseButton
          onPress={() => openReview("agents")}
          accessibilityLabel="Inspect sub-agents"
          class={`w-full flex-row items-center justify-between gap-2 rounded-(--radius-lg) border border-border-subtle bg-surface-soft px-3 py-1.5 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
        >
          <View class="flex-row items-center gap-2">
            <View
              class={`size-1.5 rounded-full ${
                runningCount() > 0 ? "bg-primary animate-pulse motion-reduce:animate-none" : "bg-muted-foreground"
              }`}
            />
            <Icon name="bot" size="xs" tone={runningCount() > 0 ? "accent" : "muted"} />
            <Text class="text-[12px] font-medium leading-4 text-foreground">
              {agentCount()} {agentCount() === 1 ? "sub-agent" : "sub-agents"}
              {runningCount() > 0 ? ` · ${runningCount()} active` : ""}
            </Text>
          </View>
          <Icon name="chevron-right" size="xs" tone="muted" />
        </BaseButton>
      </View>
    </If>
  );
}

function StarterPromptGrid(props: { cards: readonly StarterCard[] }) {
  const isRegular = () => horizontalSizeClass() === "regular";
  const rows = () => {
    const list = props.cards;
    const pairs: Array<readonly StarterCard[]> = [];
    for (let i = 0; i < list.length; i += 2) {
      pairs.push(list.slice(i, i + 2));
    }
    return pairs;
  };
  return (
    <View class="w-full gap-2">
      <Each of={rows()} key={(pair, idx) => `${idx}-${pair[0]?.title ?? ""}`}>
        {(pair) => (
          <View class={isRegular() ? "w-full flex-row gap-2" : "w-full gap-2"}>
            <Each of={pair()} key={(card) => card.title}>
              {(card) => (
                <BaseButton
                  onPress={() => composerText.set(card().prompt)}
                  accessibilityLabel={`Use prompt: ${card().prompt}`}
                  class={`flex-1 flex-row items-start gap-2.5 rounded-(--radius-xl) border border-border bg-surface-soft px-3 py-2.5 hover:border-primary/45 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
                >
                  <View class="mt-0.5 size-7 shrink-0 items-center justify-center rounded-(--radius) border border-border-subtle bg-background">
                    <Icon name={card().icon} size="sm" tone="accent" />
                  </View>
                  <View class="min-w-0 flex-1 gap-0.5">
                    <Text class="text-[12px] font-semibold leading-4 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                      {card().title}
                    </Text>
                    <Text class="text-[11px] leading-4 text-muted-foreground" style={{ numberOfLines: 2, textOverflow: "ellipsis" }}>
                      {card().subtitle}
                    </Text>
                  </View>
                </BaseButton>
              )}
            </Each>
          </View>
        )}
      </Each>
    </View>
  );
}

function EmptyTranscript() {
  const hasSession = () => activeSessionId() !== undefined;
  const isBot = () => isBotSessionActive();
  const prompts = () => (isBot() ? BOT_STARTER_PROMPTS : STARTER_PROMPTS);
  const enterMotion = createMotion({ enter: "fadeInUp", duration: 240 });

  return (
    <View class="flex-1 items-center justify-center p-6">
      <View class="w-full max-w-[540px] items-center gap-5" style={enterMotion.style}>
        <If
          when={isBot()}
          else={(
            <If when={hasSession()} else={<ForgeHeroEmblem />}>
              <ThreadHeroEmblem />
            </If>
          )}
        >
          <BotHeroEmblem />
        </If>

        <View class="items-center gap-1.5">
          <Text class="text-[16px] font-semibold leading-6 tracking-tight text-foreground" style={{ textAlign: "center" }}>
            {isBot()
              ? "Bot · Main Dispatcher"
              : hasSession()
                ? (activeSnapshot()?.title ?? "New thread")
                : "Forge NSH"}
          </Text>
          <If when={isBot()}>
            <Text class={textClasses.secondary} style={{ textAlign: "center" }}>
              单一主入口：直接下发需求，Bot 会自动按 Project 路由、异步分发多个 Forge 或 CLI 会话，并在完成或需要审批时把结果卡片推送到这里。
            </Text>
          </If>
          <If when={!hasSession()}>
            <Text class={textClasses.secondary} style={{ textAlign: "center" }}>
              选择一个会话，或直接进入 Bot 主入口统一调度多项目与并行任务。
            </Text>
          </If>
        </View>

        <If when={isBot()}>
          <View class="flex-row flex-wrap items-center justify-center gap-1.5">
            {BOT_CAPABILITIES.map((cap) => (
              <View class="flex-row items-center gap-1.5 rounded-(--radius) border border-border bg-surface-soft px-2.5 py-1">
                <Icon name={cap.icon} size="xs" tone="accent" />
                <Text class="text-[11px] font-medium leading-4 text-foreground">{cap.label}</Text>
              </View>
            ))}
          </View>
        </If>

        <If when={!hasSession()}>
          <View class="items-center gap-3">
            <View class="flex-row flex-wrap justify-center gap-2">
              <Button
                variant="primary"
                size="sm"
                icon="bot"
                label="Open Bot"
                disabled={connectionState() !== "online"}
                onPress={() => void openBotSession()}
              />
              <Button
                variant="secondary"
                size="sm"
                icon="plus"
                label={isBusy("create") ? "Creating…" : "New thread"}
                busy={isBusy("create")}
                disabled={isBusy("create") || connectionState() !== "online"}
                onPress={() => void createSession()}
              />
              <Button
                variant="secondary"
                size="sm"
                icon="git-branch"
                label="Worktree / CLI…"
                disabled={isBusy("create")}
                onPress={() => openNewThreadDialog()}
              />
            </View>
            <If when={ptyPresets().length > 0}>
              <View class="flex-row flex-wrap justify-center gap-1.5">
                <Each of={ptyPresets().slice(0, 4)} key={(p) => p.id}>
                  {(preset) => (
                    <Button
                      variant="ghost"
                      size="xs"
                      icon={preset().isAgent ? "bot" : "terminal"}
                      label={preset().label}
                      disabled={isBusy("create")}
                      onPress={() => void createThread({ engine: "pty", ptyPreset: preset().id, isolation: "shared" })}
                    />
                  )}
                </Each>
              </View>
            </If>
          </View>
        </If>

        <If when={hasSession()}>
          <StarterPromptGrid cards={prompts()} />
        </If>
      </View>
    </View>
  );
}

export function Transcript() {
  let scrollRef: ScrollRef | undefined;
  const pinnedToBottom = signal(true);
  const scrollToBottom = (animated: boolean) => {
    pinnedToBottom.set(true);
    scrollRef?.scrollToEnd({ animated });
  };
  effect(() => {
    scrollToBottomTick();
    activeSessionId();
    pinnedToBottom.set(true);
    const frame = requestAnimationFrame(() => scrollRef?.scrollToEnd({ animated: false }));
    return () => cancelAnimationFrame(frame);
  });
  effect(() => {
    transcriptItems();
    showLiveWorking();
    activeRun().streamingText;
    activeRun().streamingReasoning;
    activeRun().activity;
    activeRun().currentTool;
    activeRun().currentToolTarget;
    if (!pinnedToBottom()) return;
    const frame = requestAnimationFrame(() => scrollRef?.scrollToEnd({ animated: false }));
    return () => cancelAnimationFrame(frame);
  });
  const isRegular = () => horizontalSizeClass() === "regular";
  return (
    <View class="relative min-h-0 flex-1 bg-background">
      <BotManagedStrip />
      <PlanStrip />
      <SubAgentsStrip />
      <Scroll
        ref={(ref) => { scrollRef = ref; }}
        class="min-h-0 flex-1"
        contentClass={isRegular() ? "py-4" : "py-3"}
        contentStyle={{ flexGrow: 1 }}
        scrollEventThrottle={60}
        onScroll={(event: ScrollEvent) => {
          const distance = event.contentSize.height - (event.offset.y + event.size.height);
          pinnedToBottom.set(distance <= 48);
        }}
      >
        <If
          when={!activeSnapshotLoading()}
          else={(
            <View class="flex-1 items-center justify-center p-6">
              <View class="items-center gap-2.5">
                <BotHeroEmblem size="sm" />
                <Text class={textClasses.secondary}>Loading conversation…</Text>
              </View>
            </View>
          )}
        >
          <If when={hasTranscriptContent()} else={<EmptyTranscript />}>
            <View class={`mx-auto w-full max-w-[780px] ${isRegular() ? "gap-4 px-4" : "gap-3 px-3"}`}>
              <Each of={groupTranscriptEntries(transcriptItems())} key={(entry) => entry.id}>
                {(entry) => <GroupedEntryRow entry={entry()} />}
              </Each>
              <LiveWorkingRow />
              <If when={!activeWorking() && (activeStatus() === "failed" || activeStatus() === "cancelled" || activeStatus() === "interrupted")}>
                <View class="flex-row items-center justify-between gap-2 rounded-(--radius-lg) bg-danger-soft px-3 py-2">
                  <Text class="min-w-0 flex-1 text-[12px] leading-4 text-danger-foreground" style={{ numberOfLines: 2 }}>
                    {activeRun().error || `Run ${activeStatus()}`}
                  </Text>
                  <Button
                    variant="secondary"
                    size="xs"
                    icon="refresh"
                    label="Retry"
                    disabled={isBusy("send") || connectionState() !== "online"}
                    onPress={() => void retryLastTurn()}
                  />
                </View>
              </If>
            </View>
          </If>
        </If>
      </Scroll>
      <If when={!pinnedToBottom() && hasTranscriptContent()}>
        <View class="absolute bottom-3 right-4">
          <Button
            variant="outline"
            size="xs"
            icon="arrow-down"
            class="rounded-(--radius-lg) bg-surface-overlay px-2.5"
            label={activeWorking() ? "New output" : "Jump to bottom"}
            style={{ boxShadow: elevatedShadow() }}
            onPress={() => scrollToBottom(true)}
            accessibilityLabel="Jump to latest messages"
          />
        </View>
      </If>
    </View>
  );
}
