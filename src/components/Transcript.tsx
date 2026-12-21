import { computed, effect, horizontalSizeClass, keymap, Scroll, signal, Text, View } from "nsh";
import type { InputRef, KeyEvent, ScrollEvent, ScrollRef, ViewRef } from "nsh";
import { Button as BaseButton, Input } from "nsh/base";
import { ARIA_LABELS } from "../copy";
import { errorText } from "../format";
import { ptyPresets } from "../pty-store";
import {
  applyReserveSpacerLayout,
  armPendingReserveScroll,
  canConsumePendingReserveScroll,
  clearPendingPrependAnchor,
  clearPendingReserveScroll,
  computePrependScrollPlan,
  createPrependAnchorRegistry,
  createReserveScrollState,
  getPendingPrependAnchor,
  isPendingReserveOwner,
  type PrependRowAnchorCandidate,
  recordMeasuredReserveForToken,
  registerPendingPrependAnchor,
  reserveTokenKey,
  shouldClearAnchorAfterLoad,
  type TrailingReserveSpec,
} from "../session-pagination";
import {
  activePlan,
  activeRun,
  activeSessionId,
  activeSnapshot,
  activeSnapshotLoading,
  activeStatus,
  activeWorking,
  canRetryLastTurn,
  childSessionsForActive,
  composerText,
  connectionState,
  coreSettings,
  createThread,
  focusComposer,
  hasTranscriptContent,
  historyItems,
  isBotSessionActive,
  isBusy,
  isLoadingEarlierSession,
  liveAssistantItem,
  liveReasoningItem,
  liveSubAgentsForActive,
  loadEarlierSessionPage,
  openBotSession,
  openNewThreadDialog,
  openReview,
  openSettings,
  optimisticUserItem,
  retryLastTurn,
  scrollToBottomTick,
  showLiveWorking,
  snapshots,
  transcriptSearchOpen,
  transcriptSearchQuery,
  type TranscriptItem,
} from "../store";
import { elevatedShadow, focusRingClass, motionClasses, subtleShadow, textClasses } from "../theme";
import { showToast } from "../toast";
import {
  findTranscriptMatches,
  formatTranscriptSearchStatus,
  type GroupedTranscriptEntry,
  groupTranscriptEntries,
  mergeGroupedTranscriptTail,
  stepSearchIndex,
  type TraceStep,
  type TranscriptSearchMatch,
} from "../transcript-actions";
import { Button } from "../ui/button";
import { Disclosure } from "../ui/disclosure";
import { Heading } from "../ui/heading";
import { Icon, type IconName } from "../ui/icon";
import { StatusMessage } from "../ui/live-region";
import { BotDispatchCard, BotManagedStrip, DispatcherNoticeCard } from "./transcript/BotCards";
import {
  AssistantMessageRow,
  LiveWorkingRow,
  ReasoningDisclosure,
  TurnDividerRow,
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
    title: "梳理仓库结构",
    subtitle: "定位目录分层、核心入口与脚本",
    prompt: "梳理这个仓库的整体目录结构、核心入口与常用脚本",
  },
  {
    icon: "git-branch",
    title: "审查近期改动",
    subtitle: "检查 Diff、提交记录与潜在风险",
    prompt: "审查当前工作区和最近提交的 Git 改动，指出潜在风险",
  },
  {
    icon: "layers",
    title: "解析核心架构",
    subtitle: "追踪数据流、状态管理与模块边界",
    prompt: "解释当前项目的核心架构与关键数据流",
  },
  {
    icon: "code",
    title: "排查潜在缺陷",
    subtitle: "审计边界条件、类型安全与测试覆盖",
    prompt: "排查当前代码中的潜在 Bug、边界漏洞和缺失测试",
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

function TraceStepRow(props: {
  step: TraceStep;
  first: boolean;
  activeSearchMatch?: TranscriptSearchMatch;
}) {
  // Branch via plain `if` outside JSX so NSH mounts the child once per key and
  // only updates its reactive `item` getter on streaming chunks.
  if (props.step.kind === "reasoning") {
    return (
      <View class={props.first ? "" : "border-t border-border-subtle/45"}>
        <ReasoningDisclosure
          item={props.step as Extract<TraceStep, { kind: "reasoning" }>}
          embedded
          forceOpen={props.activeSearchMatch?.matchedStepIds?.includes(props.step.id) === true}
        />
      </View>
    );
  }
  return (
    <View class={props.first ? "" : "border-t border-border-subtle/45"}>
      <ToolGroupRow
        item={props.step as Extract<TraceStep, { kind: "tool_group" }>}
        embedded
        forceOpen={props.activeSearchMatch?.matchedStepIds?.includes(props.step.id) === true}
        matchedCallIds={props.activeSearchMatch?.matchedCallIds}
      />
    </View>
  );
}

function ActivityTraceBlock(props: {
  steps: readonly TraceStep[];
  activeSearchMatch?: TranscriptSearchMatch;
}) {
  const hasLive = () =>
    props.steps.some(
      (step) =>
        (step.kind === "reasoning" && step.live === true) ||
        (step.kind === "tool_group" && step.calls.some((c) => c.status === "pending")),
    );
  return (
    <View
      class={`overflow-hidden rounded-(--radius-xl) border bg-surface-soft/45 ${motionClasses.color} ${
        hasLive() ? "border-border-strong" : "border-border-subtle/70"
      }`}
    >
      <Each of={props.steps} key={(step) => step.id}>
        {(step, idx) => (
          <TraceStepRow
            step={step()}
            first={idx() === 0}
            activeSearchMatch={props.activeSearchMatch}
          />
        )}
      </Each>
    </View>
  );
}

function GroupedEntryRow(props: {
  entry: GroupedTranscriptEntry;
  activeSearchMatch?: TranscriptSearchMatch;
}) {
  // Entry kind is invariant for a given key; branch once on mount so streaming
  // updates never unmount/remount the subtree.
  if (props.entry.kind === "trace") {
    return (
      <ActivityTraceBlock
        steps={(props.entry as Extract<GroupedTranscriptEntry, { kind: "trace" }>).steps}
        activeSearchMatch={props.activeSearchMatch}
      />
    );
  }
  return (
    <TranscriptItemRow
      item={(props.entry as Extract<GroupedTranscriptEntry, { kind: "single" }>).item}
      activeSearchMatch={props.activeSearchMatch}
    />
  );
}

function TranscriptItemRow(props: {
  item: TranscriptItem;
  activeSearchMatch?: TranscriptSearchMatch;
}) {
  if (props.item.kind === "user") return <UserMessageRow item={props.item} />;
  if (props.item.kind === "turn_divider") return <TurnDividerRow item={props.item} />;
  if (props.item.kind === "reasoning") {
    return (
      <ReasoningDisclosure
        item={props.item}
        forceOpen={props.activeSearchMatch?.matchedStepIds?.includes(props.item.id) === true}
      />
    );
  }
  if (props.item.kind === "tool_group") {
    return (
      <ToolGroupRow
        item={props.item}
        forceOpen={props.activeSearchMatch?.matchedStepIds?.includes(props.item.id) === true}
        matchedCallIds={props.activeSearchMatch?.matchedCallIds}
      />
    );
  }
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
        <View class="rounded-(--radius-xl) border border-border-subtle bg-surface-soft/60 px-3.5 py-2">
          <Disclosure
            open={expanded()}
            onToggle={() => expanded.update((v) => !v)}
            accessibilityLabel="展开或收起任务计划"
            triggerClass={`w-full flex-row items-center justify-between gap-2 rounded-(--radius) ${
              horizontalSizeClass() === "regular" ? "min-h-8" : "min-h-9"
            } ${focusRingClass}`}
            content={(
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
            )}
          >
            <View class="min-w-0 flex-1 flex-row items-center gap-2">
              <Icon name="compass" size="xs" tone="accent" />
              <Text class="text-[12px] font-semibold leading-4 text-foreground tabular-nums">
                计划 {completedCount()}/{totalCount()}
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
          </Disclosure>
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
          accessibilityLabel="查看子代理"
          class={`w-full flex-row items-center justify-between gap-2 rounded-(--radius-xl) border border-border-subtle bg-surface-soft/60 px-3.5 py-1.5 ${
            horizontalSizeClass() === "regular" ? "min-h-8" : "min-h-9"
          } hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
        >
          <View class="flex-row items-center gap-2">
            <View
              class={`size-1.5 rounded-full ${
                runningCount() > 0 ? "bg-foreground animate-pulse motion-reduce:animate-none" : "bg-muted-foreground"
              }`}
            />
            <Icon name="bot" size="xs" tone={runningCount() > 0 ? "default" : "muted"} />
            <Text class="text-[12px] font-medium leading-4 text-foreground tabular-nums">
              {agentCount()} 个子代理
              {runningCount() > 0 ? ` · ${runningCount()} 个运行中` : ""}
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
    <View class="w-full gap-3">
      <Each of={rows()} key={(pair, idx) => `${idx}-${pair[0]?.title ?? ""}`}>
        {(pair) => (
          <View class={isRegular() ? "w-full flex-row gap-3" : "w-full gap-3"}>
            <Each of={pair()} key={(card) => card.title}>
              {(card) => (
                <BaseButton
                  onPress={() => {
                    composerText.set(card().prompt);
                    focusComposer();
                  }}
                  accessibilityLabel={`填入建议：${card().title}`}
                  class={`flex-1 flex-row items-center gap-3 rounded-(--radius-xl) border border-border-subtle bg-card p-4 hover:border-border-strong hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
                >
                  <View class="size-9 shrink-0 items-center justify-center rounded-(--radius-lg) border border-border-subtle bg-surface-soft">
                    <Icon name={card().icon} size="sm" tone="muted" />
                  </View>
                  <View class="min-w-0 flex-1 gap-0.5">
                    <Text class="text-[13px] font-semibold leading-5 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                      {card().title}
                    </Text>
                    <Text class="text-[12px] leading-4 text-muted-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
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
  const isRegular = () => horizontalSizeClass() === "regular";
  const prompts = () => (isBot() ? BOT_STARTER_PROMPTS : STARTER_PROMPTS);
  const needsProviderConfig = () => coreSettings() !== undefined && !coreSettings()?.isConfigured;

  return (
    <View class="flex-1 items-center justify-center p-8">
      <View class="w-full max-w-[600px] items-center gap-8">
        <View class="items-center gap-3">
          <View class="size-12 items-center justify-center rounded-(--radius-xl) border border-border-subtle bg-surface-soft">
            <Icon name={isBot() ? "bot" : hasSession() ? "sparkles" : "layers"} size="lg" tone={isBot() ? "accent" : "default"} />
          </View>
          <Heading level={2} variant="heading" style={{ textAlign: "center" }}>
            {isBot()
              ? "调度中心"
              : hasSession()
                ? (activeSnapshot()?.title ?? "新线程")
                : "Forge NSH"}
          </Heading>
        </View>

        <If when={needsProviderConfig()}>
          <View class="items-center">
            <Button
              variant="monochrome"
              size="md"
              icon="settings"
              label="先配置模型来源"
              accessibilityLabel={ARIA_LABELS.configureProviderNow}
              onPress={() => openSettings("provider")}
            />
          </View>
        </If>

        <If when={!hasSession()}>
          <View class="items-center gap-4">
            <View class="flex-row flex-wrap justify-center gap-3">
              <Button
                variant="monochrome"
                size="md"
                icon="bot"
                label="打开调度中心"
                disabled={connectionState() !== "online"}
                onPress={() => void openBotSession()}
              />
              <Button
                variant="outline"
                size="md"
                icon="git-branch"
                label="工作树 / 终端…"
                disabled={isBusy("create")}
                onPress={() => openNewThreadDialog()}
              />
            </View>
            <If when={ptyPresets().length > 0}>
              <View class="flex-row flex-wrap justify-center gap-2">
                <Each of={ptyPresets().slice(0, 4)} key={(p) => p.id}>
                  {(preset) => (
                    <Button
                      variant="ghost"
                      size={isRegular() ? "sm" : "md"}
                      icon={preset().isAgent ? "bot" : "terminal"}
                      label={preset().label}
                      disabled={isBusy("create")}
                      onPress={() => {
                        void createThread({ engine: "pty", ptyPreset: preset().id, isolation: "shared" }).catch((error) => {
                          showToast(errorText(error), { tone: "danger" });
                        });
                      }}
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

function isDurableEntry(entry: GroupedTranscriptEntry): boolean {
  if (entry.kind === "single") {
    const item = entry.item;
    if (item.kind === "user" && item.optimistic === true) return false;
    if (item.kind === "assistant" && item.live === true) return false;
    if (item.kind === "reasoning" && item.live === true) return false;
    if (item.kind === "tool_group" && item.calls.some((call) => call.status === "pending")) return false;
    return true;
  }
  return entry.steps.every(
    (step) =>
      !(step.kind === "reasoning" && step.live === true) &&
      !(step.kind === "tool_group" && step.calls.some((call) => call.status === "pending")),
  );
}

export function Transcript() {
  let scrollRef: ScrollRef | undefined;
  let contentRef: ViewRef | undefined;
  let lastOffsetY = 0;
  let lastContentHeight = 0;
  let lastScrollContentHeight = 0;
  let lastViewportHeight = 0;
  let lastRowsSessionId: string | undefined;
  let anchorRegistry = createPrependAnchorRegistry();
  const rowRefs = new Map<string, ViewRef>();
  const rowBounds = new Map<string, { y: number; height: number; messageOffset: number | undefined }>();
  const reserveSpacerRefs = new Map<string, ViewRef>();
  let lastContentLayout: { height: number; messageOffset: number | undefined } = {
    height: 0,
    messageOffset: undefined,
  };
  const trailingScrollReserve = signal<TrailingReserveSpec | undefined>(undefined);
  let currentTrailingReserve: TrailingReserveSpec | undefined;
  const reserveState = createReserveScrollState();
  let reserveRafOuter: number | undefined;
  let reserveRafInner: number | undefined;
  const cancelPendingReserveRafs = () => {
    if (reserveRafOuter !== undefined) {
      cancelAnimationFrame(reserveRafOuter);
      reserveRafOuter = undefined;
    }
    if (reserveRafInner !== undefined) {
      cancelAnimationFrame(reserveRafInner);
      reserveRafInner = undefined;
    }
  };
  const setTrailingScrollReserve = (nextReserve: TrailingReserveSpec | undefined) => {
    const normalized = nextReserve && nextReserve.height > 0 ? nextReserve : undefined;
    if (
      currentTrailingReserve?.sessionId !== normalized?.sessionId ||
      currentTrailingReserve?.requestId !== normalized?.requestId ||
      currentTrailingReserve?.height !== normalized?.height
    ) {
      currentTrailingReserve = normalized;
      if (!normalized) {
        reserveSpacerRefs.clear();
      } else {
        const activeKey = reserveTokenKey(normalized.sessionId, normalized.requestId);
        for (const key of reserveSpacerRefs.keys()) {
          if (key !== activeKey) reserveSpacerRefs.delete(key);
        }
      }
      trailingScrollReserve.set(normalized);
    }
  };
  const groupedHistoryEntries = computed(() => groupTranscriptEntries(historyItems()));
  const groupedEntries = computed(() => {
    const optUser = optimisticUserItem();
    const reasoning = liveReasoningItem();
    const assistant = liveAssistantItem();
    if (!optUser && !reasoning && !assistant) {
      return groupedHistoryEntries();
    }
    const liveTail: TranscriptItem[] = [];
    if (optUser) liveTail.push(optUser);
    if (reasoning) liveTail.push(reasoning);
    if (assistant) liveTail.push(assistant);
    return mergeGroupedTranscriptTail(groupedHistoryEntries(), liveTail);
  });
  const collectAnchorCandidates = (offsetY: number): readonly PrependRowAnchorCandidate[] => {
    const paddingTop = isRegular() ? 24 : 16;
    const entries = groupedEntries();
    const durableIndices: number[] = [];
    let firstVisiblePos = -1;
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i]!;
      if (!isDurableEntry(entry)) continue;
      const bounds = rowBounds.get(entry.id);
      if (!bounds) continue;
      const durablePos = durableIndices.length;
      durableIndices.push(i);
      if (firstVisiblePos < 0 && paddingTop + bounds.y + bounds.height > offsetY + 1) {
        firstVisiblePos = durablePos;
      }
    }
    if (durableIndices.length === 0) return [];
    const startPos = offsetY <= 4 || firstVisiblePos < 0 ? 0 : firstVisiblePos;
    const candidates: PrependRowAnchorCandidate[] = [];
    for (let pos = startPos; pos < durableIndices.length && candidates.length < 4; pos += 1) {
      const entry = entries[durableIndices[pos]!]!;
      const bounds = rowBounds.get(entry.id);
      if (bounds) {
        candidates.push({ rowId: entry.id, prevY: bounds.y });
      }
    }
    return candidates;
  };
  const pinnedToBottom = signal(true);
  const scrollToBottom = (animated: boolean) => {
    pinnedToBottom.set(true);
    cancelPendingReserveRafs();
    clearPendingReserveScroll(reserveState);
    if (currentTrailingReserve !== undefined) {
      setTrailingScrollReserve(undefined);
      requestAnimationFrame(() => scrollRef?.scrollToEnd({ animated }));
      return;
    }
    scrollRef?.scrollToEnd({ animated });
  };
  const applyPendingReserveScroll = (observation: {
    readonly sessionId: string;
    readonly requestId: number;
    readonly measuredReserveHeight: number;
  }) => {
    const verticalPadding = isRegular() ? 48 : 32;
    const reachableMaxScrollY =
      lastContentHeight > 0 && lastViewportHeight > 0
        ? Math.max(0, lastContentHeight + verticalPadding + observation.measuredReserveHeight - lastViewportHeight)
        : undefined;
    applyReserveSpacerLayout(reserveState, {
      activeSessionId: activeSessionId(),
      sessionId: observation.sessionId,
      requestId: observation.requestId,
      measuredReserveHeight: observation.measuredReserveHeight,
      ...(reachableMaxScrollY !== undefined ? { reachableMaxScrollY } : {}),
      onScrollTo: (target) => {
        scrollRef?.scrollTo({ y: target, animated: false });
        lastOffsetY = target;
      },
    });
  };
  const applyPrependScrollAnchor = (
    nextContentHeight: number,
    measuredViewportHeight?: number,
    resolvedRowDelta?: { readonly prevAnchorY: number; readonly nextAnchorY: number },
  ) => {
    const sid = activeSessionId();
    const anchor = getPendingPrependAnchor(anchorRegistry, sid);
    if (!anchor || !sid) return;
    const offset = activeSnapshot()?.transcript?.messageOffset;
    if (offset === undefined || offset >= anchor.prevMessageOffset) {
      return;
    }
    let anchorDelta = resolvedRowDelta;
    if (!anchorDelta && anchor.anchorCandidates?.length) {
      if (lastContentLayout.messageOffset !== offset) {
        return;
      }
      for (const candidate of anchor.anchorCandidates) {
        const bounds = rowBounds.get(candidate.rowId);
        if (bounds && bounds.messageOffset === offset) {
          anchorDelta = { prevAnchorY: candidate.prevY, nextAnchorY: bounds.y };
          break;
        }
      }
      if (!anchorDelta) {
        return;
      }
    }
    if (!anchorDelta && nextContentHeight <= anchor.prevContentHeight) {
      return;
    }
    const viewportHeight =
      measuredViewportHeight && measuredViewportHeight > 0
        ? measuredViewportHeight
        : lastViewportHeight;
    if (viewportHeight <= 0 && measuredViewportHeight === undefined) {
      return;
    }
    anchorRegistry = clearPendingPrependAnchor(anchorRegistry, sid, anchor.requestId);
    const verticalPadding = isRegular() ? 48 : 32;
    const plan = computePrependScrollPlan({
      prevOffsetY: anchor.prevOffsetY,
      prevContentHeight: anchor.prevContentHeight,
      nextContentHeight,
      viewportHeight,
      verticalPadding,
      ...(anchorDelta
        ? { prevAnchorY: anchorDelta.prevAnchorY, nextAnchorY: anchorDelta.nextAnchorY }
        : {}),
    });
    const targetY = plan.targetY;
    if (plan.trailingReserve > 0) {
      const capturedSessionId = sid;
      const capturedRequestId = anchor.requestId;
      const tokenKey = reserveTokenKey(capturedSessionId, capturedRequestId);
      cancelPendingReserveRafs();
      lastContentHeight = nextContentHeight;
      armPendingReserveScroll(reserveState, {
        sessionId: capturedSessionId,
        requestId: capturedRequestId,
        targetY,
        minReserve: plan.trailingReserve,
      });
      setTrailingScrollReserve({
        sessionId: capturedSessionId,
        requestId: capturedRequestId,
        height: plan.trailingReserve,
      });
      reserveRafOuter = requestAnimationFrame(() => {
        reserveRafOuter = undefined;
        reserveRafInner = requestAnimationFrame(() => {
          reserveRafInner = undefined;
          void (async () => {
            const currentPending = reserveState.pending;
            if (
              !isPendingReserveOwner(
                currentPending,
                activeSessionId(),
                capturedSessionId,
                capturedRequestId,
              )
            ) {
              return;
            }
            let measuredReserve = reserveState.measuredByToken.get(tokenKey) ?? 0;
            if (measuredReserve + 1 < currentPending!.minReserve) {
              const spacerRef = reserveSpacerRefs.get(tokenKey);
              const measured = spacerRef ? await spacerRef.measure() : null;
              if (
                !isPendingReserveOwner(
                  reserveState.pending,
                  activeSessionId(),
                  capturedSessionId,
                  capturedRequestId,
                )
              ) {
                return;
              }
              if (measured) {
                measuredReserve = measured.bounds.size.height;
                recordMeasuredReserveForToken(reserveState, {
                  activeSessionId: activeSessionId(),
                  sessionId: capturedSessionId,
                  requestId: capturedRequestId,
                  measuredReserveHeight: measuredReserve,
                });
              }
            }
            if (
              !canConsumePendingReserveScroll(reserveState.pending, {
                activeSessionId: activeSessionId(),
                sessionId: capturedSessionId,
                requestId: capturedRequestId,
                measuredReserveHeight: measuredReserve,
              })
            ) {
              return;
            }
            applyPendingReserveScroll({
              sessionId: capturedSessionId,
              requestId: capturedRequestId,
              measuredReserveHeight: measuredReserve,
            });
          })();
        });
      });
      return;
    }
    cancelPendingReserveRafs();
    setTrailingScrollReserve(undefined);
    clearPendingReserveScroll(reserveState);
    scrollRef?.scrollTo({ y: targetY, animated: false });
    lastOffsetY = targetY;
    lastContentHeight = nextContentHeight;
  };
  effect(() => {
    scrollToBottomTick();
    const sid = activeSessionId();
    if (sid !== lastRowsSessionId) {
      rowRefs.clear();
      rowBounds.clear();
      lastContentLayout = { height: 0, messageOffset: undefined };
      lastRowsSessionId = sid;
    }
    anchorRegistry = clearPendingPrependAnchor(anchorRegistry, sid);
    cancelPendingReserveRafs();
    clearPendingReserveScroll(reserveState);
    setTrailingScrollReserve(undefined);
    pinnedToBottom.set(true);
    lastOffsetY = 0;
    const frame = requestAnimationFrame(() => scrollRef?.scrollToEnd({ animated: false }));
    return () => cancelAnimationFrame(frame);
  });
  effect(() => {
    const sid = activeSessionId();
    const offset = activeSnapshot()?.transcript?.messageOffset;
    const anchor = getPendingPrependAnchor(anchorRegistry, sid);
    if (!sid || !anchor) return;
    if (offset !== undefined && offset < anchor.prevMessageOffset) {
      const capturedRequestId = anchor.requestId;
      requestAnimationFrame(() => {
        if (activeSessionId() !== sid) return;
        const currentAnchor = getPendingPrependAnchor(anchorRegistry, sid, capturedRequestId);
        if (!currentAnchor) return;
        void (async () => {
          const candidates = currentAnchor.anchorCandidates ?? [];
          const [measuredContent, measuredScroll, ...measuredCandidates] = await Promise.all([
            contentRef?.measure(),
            lastViewportHeight <= 0 ? scrollRef?.measure() : Promise.resolve(null),
            ...candidates.map((candidate) => rowRefs.get(candidate.rowId)?.measure() ?? Promise.resolve(null)),
          ]);
          if (activeSessionId() !== sid) return;
          if (!getPendingPrependAnchor(anchorRegistry, sid, capturedRequestId)) return;
          const nextContentHeight = measuredContent?.bounds.size.height ?? lastContentHeight;
          const measuredViewport = measuredScroll ? measuredScroll.bounds.size.height : undefined;
          if (measuredViewport && measuredViewport > 0) {
            lastViewportHeight = measuredViewport;
          }
          let resolvedRowDelta: { prevAnchorY: number; nextAnchorY: number } | undefined;
          for (let i = 0; i < candidates.length; i += 1) {
            const candidate = candidates[i]!;
            const layoutBounds = rowBounds.get(candidate.rowId);
            if (layoutBounds && layoutBounds.messageOffset === offset) {
              resolvedRowDelta = {
                prevAnchorY: candidate.prevY,
                nextAnchorY: layoutBounds.y,
              };
              break;
            }
            const measuredRow = measuredCandidates[i];
            if (measuredRow) {
              resolvedRowDelta = {
                prevAnchorY: candidate.prevY,
                nextAnchorY: measuredRow.bounds.origin.y,
              };
              break;
            }
          }
          applyPrependScrollAnchor(nextContentHeight, measuredViewport ?? (lastViewportHeight <= 0 ? 0 : undefined), resolvedRowDelta);
        })();
      });
    }
  });
  effect(() => {
    groupedEntries();
    showLiveWorking();
    activeRun().activity;
    activeRun().currentTool;
    activeRun().currentToolTarget;
    if (!pinnedToBottom() || reserveState.pending !== undefined) return;
    const frame = requestAnimationFrame(() => scrollRef?.scrollToEnd({ animated: false }));
    return () => cancelAnimationFrame(frame);
  });
  const isRegular = () => horizontalSizeClass() === "regular";
  let searchInputRef: InputRef | undefined;
  const searchMatchIndex = signal(0);
  const searchMatches = computed(() =>
    transcriptSearchOpen() ? findTranscriptMatches(groupedEntries(), transcriptSearchQuery()) : [],
  );
  const activeSearchMatch = computed<TranscriptSearchMatch | undefined>(() => {
    const matches = searchMatches();
    if (matches.length === 0) return undefined;
    const idx = Math.max(0, Math.min(searchMatchIndex(), matches.length - 1));
    return matches[idx];
  });
  const activeSearchEntryId = computed(() => activeSearchMatch()?.entryId);
  const loadEarlierHistory = () => {
    const sid = activeSessionId();
    const offset = activeSnapshot()?.transcript?.messageOffset;
    const prevHeight = lastContentHeight > 0 ? lastContentHeight : lastScrollContentHeight;
    const anchorCandidates = collectAnchorCandidates(lastOffsetY);
    let registeredRequestId: number | undefined;
    if (sid && offset !== undefined && prevHeight > 0) {
      const registered = registerPendingPrependAnchor(anchorRegistry, {
        sessionId: sid,
        prevMessageOffset: offset,
        prevOffsetY: lastOffsetY,
        prevContentHeight: prevHeight,
        ...(anchorCandidates.length > 0 ? { anchorCandidates } : {}),
      });
      anchorRegistry = registered.registry;
      registeredRequestId = registered.anchor.requestId;
    }
    pinnedToBottom.set(false);
    void loadEarlierSessionPage(sid).finally(() => {
      if (sid && registeredRequestId !== undefined) {
        const sessionOffset = snapshots()[sid]?.transcript?.messageOffset;
        anchorRegistry = shouldClearAnchorAfterLoad(
          anchorRegistry,
          sid,
          registeredRequestId,
          sessionOffset,
        );
      }
    });
  };
  const scrollToSearchEntry = (entryId: string | undefined) => {
    if (!entryId) return;
    const paddingTop = isRegular() ? 24 : 16;
    const bounds = rowBounds.get(entryId);
    if (bounds) {
      pinnedToBottom.set(false);
      scrollRef?.scrollTo({ y: Math.max(0, paddingTop + bounds.y - 24), animated: true });
      return;
    }
    void rowRefs.get(entryId)?.measure().then((measured) => {
      if (!measured) return;
      pinnedToBottom.set(false);
      scrollRef?.scrollTo({ y: Math.max(0, paddingTop + measured.bounds.origin.y - 24), animated: true });
    });
  };
  const stepSearch = (delta: 1 | -1) => {
    const matches = searchMatches();
    if (matches.length === 0) return;
    const nextIdx = stepSearchIndex(searchMatchIndex(), matches.length, delta);
    searchMatchIndex.set(nextIdx);
    scrollToSearchEntry(matches[nextIdx]?.entryId);
  };
  const closeSearch = () => {
    transcriptSearchOpen.set(false);
    focusComposer();
  };
  const handleSearchKeyDown = (event: KeyEvent) => {
    if (event.key === "Escape" || event.key === "escape") {
      closeSearch();
      return;
    }
    if (event.key === "Enter" && event.modifiers.shift) {
      stepSearch(-1);
    }
  };
  const scrollDockLabel = () => (activeWorking() ? "查看最新输出" : "回到底部");
  const scrollDockClass = () =>
    `pointer-events-auto flex-row items-center justify-center gap-1.5 border border-border bg-surface-overlay hover:bg-surface-hover active:bg-surface-pressed ${
      activeWorking() ? "min-h-9 px-3.5 py-1.5" : "size-9 min-h-9"
    } ${motionClasses.color} ${focusRingClass}`;

  effect(() => {
    activeSessionId();
    transcriptSearchQuery.set("");
    searchMatchIndex.set(0);
  });
  effect(() => {
    if (!transcriptSearchOpen()) return;
    const unbindEscape = keymap.bind("escape", closeSearch, { when: "always", overFocused: true });
    const frame = requestAnimationFrame(() => searchInputRef?.focus());
    return () => {
      unbindEscape();
      cancelAnimationFrame(frame);
    };
  });
  let lastAutoScrolledQuery = "";
  effect(() => {
    if (!transcriptSearchOpen()) {
      lastAutoScrolledQuery = "";
      return;
    }
    const q = transcriptSearchQuery().trim();
    const matches = searchMatches();
    if (!q || matches.length === 0) {
      searchMatchIndex.set(0);
      lastAutoScrolledQuery = q;
      return;
    }
    if (q !== lastAutoScrolledQuery) {
      lastAutoScrolledQuery = q;
      searchMatchIndex.set(0);
      scrollToSearchEntry(matches[0]?.entryId);
      return;
    }
    const clamped = Math.max(0, Math.min(searchMatchIndex(), matches.length - 1));
    if (clamped !== searchMatchIndex()) {
      searchMatchIndex.set(clamped);
    }
  });

  return (
    <View class="relative min-h-0 flex-1 bg-background">
      <If when={transcriptSearchOpen()}>
        <View
          captureKeys={["escape", "shift+enter"]}
          onKeyDown={handleSearchKeyDown}
          class="bg-background px-4 pt-2 pb-1"
        >
          <View
            class="mx-auto w-full max-w-[780px] gap-1.5 rounded-(--radius-xl) border border-border bg-surface-overlay px-3.5 py-1.5"
            style={{ boxShadow: subtleShadow() }}
          >
            <View class="flex-row items-center gap-2">
              <Icon name="search" size="xs" tone="muted" />
              <Input
                ref={(ref) => { searchInputRef = ref; }}
                autoFocus
                value={transcriptSearchQuery()}
                onChange={(e) => {
                  searchMatchIndex.set(0);
                  transcriptSearchQuery.set(e.value);
                }}
                onSubmit={() => stepSearch(1)}
                placeholder="搜索当前对话…"
                accessibilityLabel={ARIA_LABELS.transcriptSearch}
                class="min-w-0 flex-1 bg-transparent text-[13px] leading-5 text-foreground placeholder:text-muted-foreground"
                style={{ minHeight: isRegular() ? 32 : 36 }}
              />
              <StatusMessage
                politeness="polite"
                debounceMs={180}
                class="shrink-0"
                textClass={`${textClasses.stat} text-muted-foreground`}
                message={formatTranscriptSearchStatus(
                  transcriptSearchQuery(),
                  searchMatchIndex(),
                  searchMatches().length,
                )}
              />
              <Button
                variant="ghost"
                size="icon"
                disabled={searchMatches().length === 0}
                onPress={() => stepSearch(-1)}
                accessibilityLabel={ARIA_LABELS.transcriptSearchPrev}
                tooltip="上一个 (Shift+Enter)"
              >
                <Icon name="arrow-up" size="sm" tone="muted" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                disabled={searchMatches().length === 0}
                onPress={() => stepSearch(1)}
                accessibilityLabel={ARIA_LABELS.transcriptSearchNext}
                tooltip="下一个 (Enter)"
              >
                <Icon name="arrow-down" size="sm" tone="muted" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                onPress={closeSearch}
                accessibilityLabel={ARIA_LABELS.transcriptSearchClose}
                tooltip="关闭搜索 (Esc)"
              >
                <Icon name="close" size="xs" tone="muted" />
              </Button>
            </View>
            <If when={Boolean(activeSearchMatch()?.preview) || activeSnapshot()?.transcript?.hasMore === true}>
              <View class="gap-1 border-t border-border-subtle/60 pt-1.5">
                <If when={Boolean(activeSearchMatch()?.preview)}>
                  <Text
                    class="min-w-0 font-mono text-[12px] leading-4 text-muted-foreground"
                    style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                  >
                    {activeSearchMatch()!.preview}
                  </Text>
                </If>
                <If when={activeSnapshot()?.transcript?.hasMore === true}>
                  <View class="flex-row flex-wrap items-center justify-between gap-2">
                    <Text class="min-w-0 flex-1 text-[12px] leading-4 text-dim-foreground">
                      {(activeSnapshot()?.transcript?.messageOffset ?? 0) > 0
                        ? `仅搜索已加载消息（还有 ${activeSnapshot()?.transcript?.messageOffset ?? 0} 条更早记录未加载）`
                        : "仅搜索已加载消息（还有更早记录未加载）"}
                    </Text>
                    <Button
                      variant="ghost"
                      size="xs"
                      icon="refresh"
                      disabled={connectionState() !== "online" || isLoadingEarlierSession(activeSessionId())}
                      label={isLoadingEarlierSession(activeSessionId()) ? "正在加载…" : "加载更早消息"}
                      onPress={loadEarlierHistory}
                    />
                  </View>
                </If>
              </View>
            </If>
          </View>
        </View>
      </If>
      <BotManagedStrip />
      <PlanStrip />
      <SubAgentsStrip />
      <Scroll
        ref={(ref) => { scrollRef = ref; }}
        class="min-h-0 flex-1"
        contentClass={isRegular() ? "py-6" : "py-4"}
        contentStyle={{ flexGrow: 1 }}
        scrollEventThrottle={16}
        onLayout={(event) => {
          lastViewportHeight = event.bounds.size.height;
        }}
        onScroll={(event: ScrollEvent) => {
          const y = event.offset.y;
          lastScrollContentHeight = event.contentSize.height;
          if (event.size.height > 0) {
            lastViewportHeight = event.size.height;
          }
          if (reserveState.pending !== undefined) {
            lastOffsetY = y;
            return;
          }
          const distance = event.contentSize.height - (y + event.size.height);
          if (y < lastOffsetY - 4 && distance > 32) {
            pinnedToBottom.set(false);
          } else {
            pinnedToBottom.set(distance <= 48);
          }
          lastOffsetY = y;
        }}
        onScrollEnd={(event) => {
          lastOffsetY = event.offset.y;
        }}
      >
        <If
          when={!activeSnapshotLoading()}
          else={(
            <View class="flex-1 items-center justify-center p-8">
              <Text class={textClasses.secondary}>正在加载对话…</Text>
            </View>
          )}
        >
          <If when={hasTranscriptContent()} else={<EmptyTranscript />}>
            <View
              ref={(ref) => { contentRef = ref; }}
              onLayout={(event) => {
                const nextHeight = event.bounds.size.height;
                lastContentHeight = nextHeight;
                lastContentLayout = {
                  height: nextHeight,
                  messageOffset: activeSnapshot()?.transcript?.messageOffset,
                };
                applyPrependScrollAnchor(nextHeight);
              }}
              class={`mx-auto w-full max-w-[780px] ${isRegular() ? "gap-6 px-6" : "gap-4 px-4"}`}
            >
              <If when={activeSnapshot()?.transcript?.hasMore === true}>
                <View class="items-center pb-1">
                  <Button
                    variant="secondary"
                    size="xs"
                    icon="refresh"
                    disabled={connectionState() !== "online" || isLoadingEarlierSession(activeSessionId())}
                    label={
                      isLoadingEarlierSession(activeSessionId())
                        ? "正在加载更早对话…"
                        : `加载更早对话（前面还有 ${activeSnapshot()?.transcript?.messageOffset ?? 0} 条记录）`
                    }
                    onPress={loadEarlierHistory}
                  />
                </View>
              </If>
              <Each of={groupedEntries()} key={(entry) => entry.id}>
                {(entry) => {
                  const entryId = entry().id;
                  const isSearchActive = () =>
                    transcriptSearchOpen() &&
                    transcriptSearchQuery().trim().length > 0 &&
                    activeSearchEntryId() === entryId;
                  return (
                    <View
                      ref={(ref) => {
                        rowRefs.set(entryId, ref);
                      }}
                      class={isSearchActive() ? "rounded-(--radius-lg) outline-2 outline-ring outline-offset-4" : ""}
                      onLayout={(event) => {
                        rowBounds.set(entryId, {
                          y: event.bounds.origin.y,
                          height: event.bounds.size.height,
                          messageOffset: activeSnapshot()?.transcript?.messageOffset,
                        });
                        const sid = activeSessionId();
                        const pending = getPendingPrependAnchor(anchorRegistry, sid);
                        if (pending?.anchorCandidates?.some((candidate) => candidate.rowId === entryId)) {
                          applyPrependScrollAnchor(lastContentHeight);
                        }
                      }}
                    >
                      <GroupedEntryRow
                        entry={entry()}
                        activeSearchMatch={isSearchActive() ? activeSearchMatch() : undefined}
                      />
                    </View>
                  );
                }}
              </Each>
              <LiveWorkingRow />
              <StatusMessage
                politeness="assertive"
                when={!activeWorking() && (activeStatus() === "failed" || activeStatus() === "cancelled" || activeStatus() === "interrupted")}
              >
                <View class="flex-row items-center justify-between gap-3 rounded-(--radius-lg) border border-danger-border bg-danger-soft px-4 py-3">
                  <Text class="min-w-0 flex-1 text-[13px] leading-5 text-danger-foreground" style={{ numberOfLines: 2 }}>
                    {activeRun().error || `执行${activeStatus() === "cancelled" ? "已取消" : activeStatus() === "interrupted" ? "已中断" : "失败"}`}
                  </Text>
                  <If when={canRetryLastTurn()}>
                    <Button
                      variant="secondary"
                      size="xs"
                      icon="refresh"
                      label="重试"
                      disabled={isBusy("send") || connectionState() !== "online"}
                      onPress={() => void retryLastTurn()}
                    />
                  </If>
                </View>
              </StatusMessage>
            </View>
          </If>
        </If>
        <Each
          of={hasTranscriptContent() && trailingScrollReserve() ? [trailingScrollReserve()!] : []}
          key={(reserve) => reserveTokenKey(reserve.sessionId, reserve.requestId)}
        >
          {(reserve) => {
            const initial = reserve();
            const spacerSessionId = initial.sessionId;
            const spacerRequestId = initial.requestId;
            const spacerKey = reserveTokenKey(spacerSessionId, spacerRequestId);
            return (
              <View
                ref={(ref) => {
                  reserveSpacerRefs.set(spacerKey, ref);
                }}
                style={{ height: reserve().height, flexShrink: 0 }}
                onLayout={(event) => {
                  applyPendingReserveScroll({
                    sessionId: spacerSessionId,
                    requestId: spacerRequestId,
                    measuredReserveHeight: event.bounds.size.height,
                  });
                }}
              />
            );
          }}
        </Each>
      </Scroll>
      <If when={!pinnedToBottom() && hasTranscriptContent()}>
        <View class="pointer-events-none absolute inset-x-0 bottom-3 z-10 items-center">
          <BaseButton
            onPress={() => scrollToBottom(true)}
            accessibilityLabel={scrollDockLabel()}
            tooltip={scrollDockLabel()}
            class={`rounded-full ${scrollDockClass()}`}
            style={{ boxShadow: elevatedShadow() }}
          >
            <If when={activeWorking()}>
              <Text class="text-[12px] font-medium leading-4 text-foreground">新输出</Text>
            </If>
            <Icon name="arrow-down" size="sm" tone="default" />
          </BaseButton>
        </View>
      </If>
    </View>
  );
}
