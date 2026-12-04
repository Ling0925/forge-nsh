import { effect, horizontalSizeClass, Image, type KeyEvent, Overlay, Picker, Scroll, signal, Text, View, type ViewRef } from "nsh";
import { Button as BaseButton, Input } from "nsh/base";
import { clampText, errorText, oneLine } from "../format";
import { gatewaySearchFiles } from "../git-client";
import type { ImageAttachment, PermissionPreference, ReasoningEffort } from "../protocol";
import { stageMode } from "../pty-store";
import {
  activeAdvisorRequests,
  activeQueue,
  activeQueuedItems,
  activeRun,
  activeSessionId,
  activeSnapshot,
  activeThreadMeta,
  activeWorking,
  addComposerImages,
  answerApproval,
  backgroundSubmitAndNew,
  cancelActive,
  cancelQueuedInput,
  compactSession,
  composerImages,
  composerModelOverride,
  composerRunMode,
  composerText,
  connectionState,
  coreSettings,
  effectivePermission,
  enableAutoAndApprove,
  forkSession,
  isBusy,
  isWorkingStatus,
  lastError,
  openNewThreadDialog,
  openReview,
  openSettings,
  quickOpenDialogOpen,
  recentPrompts,
  removeComposerImage,
  runningSubmitMode,
  saveSettings,
  selectableModels,
  sendPrompt,
  setPermissionMode,
  showLiveWorking,
  socketState,
  toggleInputQueuePause,
  workspace,
} from "../store";
import { cardShadow, elevatedShadow, focusRingClass, motionClasses } from "../theme";
import { showToast } from "../toast";
import { Button, Icon, type IconName, ProgressBar, SegmentedControl, Surface } from "../ui";

const PERMISSION_MODES: readonly {
  value: PermissionPreference;
  label: string;
  icon?: IconName;
  tooltip: string;
}[] = [
  { value: "unrestricted", label: "自动", icon: "bolt", tooltip: "自动模式：直接执行命令与修改，无需逐步审批" },
  { value: "workspace", label: "询问", icon: "shield", tooltip: "询问模式：执行危险命令前先请求确认" },
  { value: "readonly", label: "只读", icon: "file", tooltip: "只读模式：禁止修改文件和执行写命令" },
];

const EFFORT_OPTIONS: readonly { value: ReasoningEffort; label: string }[] = [
  { value: "default", label: "默认" },
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
  { value: "max", label: "极高" },
];

async function fileToDataUrl(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  const chunkSize = 8192;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  const mime = file.type && /^image\/(png|jpeg|webp|gif)$/.test(file.type) ? file.type : "image/jpeg";
  return `data:${mime};base64,${btoa(binary)}`;
}

async function pickImages(): Promise<void> {
  const remaining = Math.max(0, 4 - composerImages().length);
  if (remaining <= 0) return;
  try {
    const picked = await Picker.pickImages({
      multiple: true,
      limit: remaining,
      maxDimension: 1600,
      quality: 0.85,
      format: "compatible",
    });
    if (!picked.length) return;
    const attachments: ImageAttachment[] = [];
    for (const item of picked) {
      if (item.file.size > 2 * 1024 * 1024) {
        showToast(`图片 ${item.file.name} 超过 2 MiB 上限`, { tone: "danger" });
        continue;
      }
      const dataUrl = await fileToDataUrl(item.file);
      attachments.push({ name: item.file.name || "image.jpg", dataUrl });
    }
    if (attachments.length > 0) addComposerImages(attachments);
  } catch (error) {
    lastError.set(errorText(error));
  }
}

function ComposerConfigTrigger(props: { canSend: () => boolean; running: () => boolean }) {
  const isRegular = () => horizontalSizeClass() === "regular";
  const configOpen = signal(false);
  const modelListOpen = signal(false);
  let triggerRef: ViewRef | undefined;

  const closeConfig = () => {
    configOpen.set(false);
    modelListOpen.set(false);
    queueMicrotask(() => triggerRef?.focus());
  };

  const models = () => selectableModels();
  const activeModel = () =>
    composerModelOverride() || activeRun().model || activeSnapshot()?.model || coreSettings()?.model || models()[0];

  const shortModel = () => {
    const full = activeModel();
    if (!full) return "未配置模型";
    const parts = full.split("/");
    const tail = parts[parts.length - 1] || full;
    const limit = isRegular() ? 20 : 12;
    return tail.length > limit ? `${tail.slice(0, limit - 1)}…` : tail;
  };

  const currentEffort = (): ReasoningEffort => coreSettings()?.reasoningEffort ?? "default";
  const setEffort = async (effort: ReasoningEffort) => {
    try {
      await saveSettings({ settings: { reasoningEffort: effort } });
      const label = EFFORT_OPTIONS.find((o) => o.value === effort)?.label ?? effort;
      showToast(`推理强度已切换为：${label}`);
    } catch (err) {
      showToast(errorText(err), { tone: "danger" });
    }
  };

  const currentPerm = () => effectivePermission();
  const permDisabled = () => connectionState() !== "online" || isBusy("permission");
  const activePermOption = () => PERMISSION_MODES.find((item) => item.value === currentPerm()) ?? PERMISSION_MODES[1]!;

  const runModeLabel = () => {
    if (props.running()) {
      return runningSubmitMode() === "steer" ? "插话" : "排队";
    }
    return composerRunMode() === "plan" ? "规划" : "构建";
  };

  const ctxLabel = () => activeRun().contextLabel;
  const ctxPercent = () => activeRun().contextPercent;
  const usage = () => activeRun().usageLabel;
  const msgCount = () => activeSnapshot()?.messages.length ?? 0;

  const ctxDisplayText = () => {
    const ctx = ctxLabel();
    if (ctx) {
      const pct = ctxPercent();
      return pct !== undefined ? `Ctx ${ctx} (${pct}%)` : `Ctx ${ctx}`;
    }
    const u = usage();
    if (u) return u;
    const count = msgCount();
    return count > 0 ? `Ctx · ${count} 条消息` : "Ctx 0%";
  };

  const ctxToneClass = () => {
    const pct = ctxPercent();
    if (pct !== undefined && pct >= 90) return "text-danger-foreground font-semibold";
    if (pct !== undefined && pct >= 75) return "text-warning-foreground font-medium";
    return "text-muted-foreground";
  };

  const ctxBarTone = () => {
    const pct = ctxPercent();
    if (pct !== undefined && pct >= 90) return "danger" as const;
    if (pct !== undefined && pct >= 75) return "warning" as const;
    return "primary" as const;
  };

  const triggerSummary = () => `${shortModel()} · ${runModeLabel()} · ${activePermOption().label}`;

  return (
    <View class="min-w-0 shrink">
      <BaseButton
        ref={(ref) => { triggerRef = ref; }}
        selected={configOpen()}
        onPress={() => {
          const next = !configOpen();
          configOpen.set(next);
          if (!next) modelListOpen.set(false);
        }}
        accessibilityLabel={`运行配置：${triggerSummary()}`}
        tooltip="模型、推理强度、权限与运行模式"
        class={`${isRegular() ? "h-8 min-h-8" : "h-9 min-h-9"} min-w-0 max-w-full flex-row items-center gap-1.5 rounded-(--radius) px-2.5 hover:bg-surface-hover active:bg-surface-pressed ${
          configOpen() ? "bg-surface-raised text-foreground" : "bg-transparent text-muted-foreground"
        } ${motionClasses.color} ${focusRingClass}`}
      >
        <Icon name="sliders" size="md" tone={configOpen() ? "default" : "muted"} />
        <Text
          class={`min-w-0 flex-1 text-[12px] font-medium leading-4 ${configOpen() ? "text-foreground" : "text-muted-foreground"}`}
          style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
        >
          {triggerSummary()}
        </Text>
        <Icon name="chevron-down" size="xs" tone="muted" />
      </BaseButton>

      <If when={configOpen() && triggerRef !== undefined}>
        <Overlay
          anchor={triggerRef}
          placement="top"
          align="start"
          offset={8}
          margin={12}
          onPressOutside={closeConfig}
          onCancel={closeConfig}
        >
          <View
            role="dialog"
            focusable
            captureKeys={["escape"]}
            onKeyDown={(event) => {
              if (event.key === "Escape") closeConfig();
            }}
            accessibilityLabel="运行配置面板"
            class={`${isRegular() ? "w-[336px]" : "w-[320px]"} rounded-(--radius-xl) border border-border bg-popover p-3`}
            style={{ boxShadow: elevatedShadow() }}
          >
            <Scroll style={{ maxHeight: 420 }} contentClass="gap-3">
              <View class="gap-1.5">
                <View class="flex-row items-center justify-between gap-2">
                  <Text class="text-[12px] font-medium leading-4 text-muted-foreground">模型</Text>
                  <If
                    when={models().length > 1}
                    else={(
                      <BaseButton
                        onPress={() => {
                          closeConfig();
                          openSettings("provider");
                        }}
                        accessibilityLabel={`配置模型与来源（当前：${activeModel() ?? "未配置"}）`}
                        class={`min-h-8 max-w-[220px] flex-row items-center gap-1.5 rounded-(--radius) px-2 py-1 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
                      >
                        <Text
                          class="min-w-0 flex-1 font-mono text-[12px] leading-4 text-foreground"
                          style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                        >
                          {activeModel() ?? "去配置模型"}
                        </Text>
                        <Icon name="settings" size="xs" tone="muted" />
                      </BaseButton>
                    )}
                  >
                    <BaseButton
                      onPress={() => modelListOpen.update((v) => !v)}
                      accessibilityLabel={`选择模型（当前：${activeModel() ?? "未配置"}）`}
                      class={`min-h-8 max-w-[232px] flex-row items-center gap-1.5 rounded-(--radius) bg-surface-soft px-2 py-1 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
                    >
                      <Text
                        class="min-w-0 flex-1 font-mono text-[12px] leading-4 text-foreground"
                        style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                      >
                        {activeModel() ?? "选择模型"}
                      </Text>
                      <Icon name="chevron-down" size="xs" tone="muted" />
                    </BaseButton>
                  </If>
                </View>

                <If when={modelListOpen() && models().length > 1}>
                  <View class="rounded-(--radius) border border-border-subtle bg-surface-soft p-1">
                    <Scroll style={{ maxHeight: 144 }} contentClass="gap-0.5">
                      <Each of={models().slice(0, 24)} key={(m) => m}>
                        {(m) => (
                          <BaseButton
                            selected={m() === activeModel()}
                            onPress={() => {
                              composerModelOverride.set(m());
                              modelListOpen.set(false);
                            }}
                            accessibilityLabel={`切换模型为 ${m()}`}
                            class={`min-h-8 w-full flex-row items-center justify-between gap-2 rounded-(--radius-sm) px-2 py-1 hover:bg-surface-hover ${
                              m() === activeModel() ? "bg-surface-raised" : "bg-transparent"
                            } ${motionClasses.color} ${focusRingClass}`}
                          >
                            <Text
                              class={`min-w-0 flex-1 font-mono text-[12px] leading-4 ${
                                m() === activeModel() ? "font-semibold text-foreground" : "text-foreground"
                              }`}
                              style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                            >
                              {m()}
                            </Text>
                            <If when={m() === activeModel()}>
                              <Icon name="check" size="xs" tone="accent" />
                            </If>
                          </BaseButton>
                        )}
                      </Each>
                    </Scroll>
                  </View>
                </If>
              </View>

              <View class="flex-row items-center justify-between gap-2">
                <Text class="shrink-0 text-[12px] font-medium leading-4 text-muted-foreground">推理强度</Text>
                <SegmentedControl
                  accessibilityLabel="推理强度"
                  size="xs"
                  value={currentEffort()}
                  options={EFFORT_OPTIONS.map((opt) => ({
                    value: opt.value,
                    label: opt.label,
                    accessibilityLabel: `推理强度：${opt.label}`,
                  }))}
                  onChange={(next) => void setEffort(next)}
                />
              </View>

              <View class="flex-row items-center justify-between gap-2">
                <Text class="shrink-0 text-[12px] font-medium leading-4 text-muted-foreground">执行权限</Text>
                <SegmentedControl
                  accessibilityLabel="执行权限"
                  size="xs"
                  value={currentPerm()}
                  disabled={permDisabled()}
                  options={PERMISSION_MODES.map((option) => ({
                    value: option.value,
                    label: option.label,
                    icon: option.icon,
                    tooltip: option.tooltip,
                    accent: option.value === "unrestricted",
                    accessibilityLabel: `执行权限：${option.label}`,
                  }))}
                  onChange={(next) => void setPermissionMode(next)}
                />
              </View>

              <View class="flex-row items-center justify-between gap-2">
                <Text class="shrink-0 text-[12px] font-medium leading-4 text-muted-foreground">运行模式</Text>
                <SegmentedControl
                  accessibilityLabel="运行模式"
                  size="xs"
                  value={composerRunMode()}
                  options={[
                    { value: "build", label: "构建", icon: "code", tooltip: "直接编码并执行工具", accessibilityLabel: "构建模式" },
                    { value: "plan", label: "规划", icon: "compass", accent: true, tooltip: "先产出实现方案再动手", accessibilityLabel: "规划模式" },
                  ]}
                  onChange={(next) => composerRunMode.set(next)}
                />
              </View>

              <View class="flex-row items-center justify-between gap-2">
                <Text class="shrink-0 text-[12px] font-medium leading-4 text-muted-foreground">运行中发送</Text>
                <SegmentedControl
                  accessibilityLabel="运行中发送方式"
                  size="xs"
                  value={runningSubmitMode()}
                  options={[
                    { value: "steer", label: "即时插话", icon: "bolt", accent: true, tooltip: "在当前工具间隙立即纠偏", accessibilityLabel: "即时插话纠偏" },
                    { value: "queue", label: "排队发送", icon: "layers", tooltip: "等当前轮次结束后自动执行", accessibilityLabel: "加入队列等待执行" },
                  ]}
                  onChange={(next) => runningSubmitMode.set(next)}
                />
              </View>

              <BaseButton
                onPress={() => {
                  closeConfig();
                  openReview("info");
                }}
                accessibilityLabel={`上下文用量：${ctxDisplayText()}，点击查看详情`}
                class={`min-h-8 flex-row items-center justify-between gap-2 rounded-(--radius) px-2 py-1 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
              >
                <Text class="text-[12px] font-medium leading-4 text-muted-foreground">上下文</Text>
                <View class="flex-row items-center gap-2">
                  <If when={ctxPercent() !== undefined}>
                    <ProgressBar
                      value={ctxPercent() ?? 0}
                      tone={ctxBarTone()}
                      size="xs"
                      class="w-10"
                      accessibilityLabel={`上下文占用 ${ctxPercent()}%`}
                    />
                  </If>
                  <Text class={`font-mono text-[12px] leading-4 ${ctxToneClass()}`} style={{ numberOfLines: 1 }}>
                    {ctxDisplayText()}
                  </Text>
                </View>
              </BaseButton>

              <Button
                variant="secondary"
                size="sm"
                label="后台发送并新建 (⌘↵)"
                disabled={!props.canSend() || isBusy("create")}
                onPress={() => {
                  closeConfig();
                  void backgroundSubmitAndNew();
                }}
                accessibilityLabel="后台发送并新建线程 (⌘↵)"
              />
            </Scroll>
          </View>
        </Overlay>
      </If>
    </View>
  );
}

function ApprovalCard() {
  const approval = () => activeRun().pendingApproval;
  const busy = () => isBusy("approval") || isBusy("permission");
  return (
    <If when={approval() !== undefined}>
      <View class="mx-auto mb-3 w-full max-w-[780px]">
        <Surface variant="bordered" class="gap-3 border-primary-border bg-primary-soft/50 p-4">
          <View class="flex-row items-center gap-2">
            <Icon name="alert" size="sm" tone="accent" />
            <Text class="flex-1 text-[14px] font-semibold leading-5 text-foreground">
              {approval()?.toolName ?? "工具"} 执行审批
            </Text>
          </View>
          <Text class="text-[13px] leading-5 text-muted-foreground">
            {clampText(approval()?.description ?? "", 500)}
          </Text>
          <If when={(approval()?.command?.length ?? 0) > 0}>
            <View class="rounded-(--radius) bg-background px-3 py-2">
              <Text class="font-mono text-[12px] leading-4 text-foreground">
                {oneLine(approval()?.command?.join(" ") ?? "", 220)}
              </Text>
            </View>
          </If>
          <View class="flex-row flex-wrap items-center justify-end gap-2">
            <Button
              variant="outline"
              size="sm"
              label="拒绝"
              onPress={() => void answerApproval(false)}
              disabled={busy()}
            />
            <Button
              variant="secondary"
              size="sm"
              label="允许一次"
              busy={isBusy("approval")}
              onPress={() => void answerApproval(true)}
              disabled={busy()}
            />
            <Button
              variant="monochrome"
              size="sm"
              icon="bolt"
              label="切换自动模式"
              busy={isBusy("permission")}
              onPress={() => void enableAutoAndApprove()}
              disabled={busy()}
            />
          </View>
        </Surface>
      </View>
    </If>
  );
}

function AdvisorAlertBar() {
  const requests = () => activeAdvisorRequests();
  const first = () => requests()[0];
  return (
    <If when={first() !== undefined}>
      <View class="mx-auto mb-3 w-full max-w-[780px]">
        <View class="flex-row items-center justify-between gap-3 rounded-(--radius-lg) bg-surface-soft px-4 py-3">
          <View class="min-w-0 flex-1 flex-row items-center gap-2">
            <Icon name="alert" size="sm" tone="accent" />
            <Text class="min-w-0 flex-1 text-[13px] font-medium leading-5 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
              子代理待确认：{first()!.question}
            </Text>
          </View>
          <Button
            variant="secondary"
            size="xs"
            label="去处理"
            onPress={() => openReview("agents")}
          />
        </View>
      </View>
    </If>
  );
}

function InputQueueBar() {
  const items = () => activeQueuedItems();
  const paused = () => activeQueue()?.paused === true;
  const sessionId = () => activeSessionId();

  return (
    <If when={items().length > 0 || paused()}>
      <View class="mx-auto mb-3 w-full max-w-[780px] gap-2 rounded-(--radius-lg) bg-surface-soft px-4 py-3">
        <View class="flex-row items-center justify-between gap-2">
          <Text class="text-[12px] font-semibold leading-4 text-foreground">
            待执行队列（{items().length}）{paused() ? " · 已暂停" : ""}
          </Text>
          <If when={sessionId() !== undefined}>
            <Button
              variant="ghost"
              size="xs"
              label={paused() ? "继续" : "暂停"}
              onPress={() => void toggleInputQueuePause(sessionId()!)}
            />
          </If>
        </View>
        <Each of={items()} key={(item) => item.inputId}>
          {(item) => (
            <View class="flex-row items-center justify-between gap-2">
              <Text
                class="min-w-0 flex-1 text-[12px] leading-4 text-muted-foreground"
                style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
              >
                {oneLine(item().input?.prompt ?? "（附件）", 100)}
              </Text>
              <Button
                variant="ghost"
                size="icon"
                onPress={() => {
                  const id = sessionId();
                  if (id) void cancelQueuedInput(id, item().inputId);
                }}
                accessibilityLabel="移除排队消息"
              >
                <Icon name="close" size="xs" tone="muted" />
              </Button>
            </View>
          )}
        </Each>
      </View>
    </If>
  );
}

type StatusTone = "neutral" | "accent" | "danger";

const statusTextClasses: Record<StatusTone, string> = {
  neutral: "text-muted-foreground",
  accent: "text-foreground",
  danger: "text-danger-foreground",
};

const statusDotClasses: Record<StatusTone, string> = {
  neutral: "bg-muted-foreground",
  accent: "bg-primary",
  danger: "bg-danger",
};

function StatusLine() {
  const run = () => activeRun();
  const text = () => {
    if (connectionState() !== "online") return "正在重连…";
    if (socketState() !== "live") return "正在连接事件流…";
    if (run().error) return run().error ?? "";
    if (lastError()) return lastError() ?? "";
    // Avoid duplicating the live activity text already shown inside LiveWorkingRow right above.
    if (showLiveWorking()) return "";
    if (run().activity) return run().activity ?? "";
    if (run().currentTool) return run().currentTool ?? "";
    return "";
  };
  const tone = (): StatusTone => run().error || lastError()
    ? "danger"
    : connectionState() !== "online" || socketState() !== "live"
      ? "neutral"
      : run().activity || run().currentTool
        ? "accent"
        : "neutral";
  return (
    <If when={text().length > 0}>
      <View class="min-h-4 flex-row items-center gap-1.5 px-1">
        <View
          class={`size-1.5 rounded-full ${statusDotClasses[tone()]} ${isWorkingStatus(run().status) ? "animate-pulse motion-reduce:animate-none" : ""}`}
        />
        <Text
          class={`text-[11px] leading-4 ${statusTextClasses[tone()]}`}
          style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
        >
          {text()}
        </Text>
      </View>
    </If>
  );
}

interface SlashCommandDef {
  cmd: string;
  label: string;
  run: () => void | Promise<void>;
}

function getSlashCommands(openHistory: () => void): readonly SlashCommandDef[] {
  return [
    { cmd: "/plan", label: "切换到规划模式", run: () => composerRunMode.set("plan") },
    { cmd: "/build", label: "切换到构建模式", run: () => composerRunMode.set("build") },
    { cmd: "/history", label: "插入近期发送过的指令", run: openHistory },
    { cmd: "/open", label: "快速打开文件 (⌘P)", run: () => quickOpenDialogOpen.set(true) },
    {
      cmd: "/compact",
      label: "压缩当前会话上下文",
      run: () => {
        const id = activeSessionId();
        if (id) void compactSession(id);
      },
    },
    {
      cmd: "/fork",
      label: "从当前线程创建分支",
      run: () => {
        const id = activeSessionId();
        if (id) void forkSession(id);
      },
    },
    { cmd: "/review", label: "打开代码变更与 Diff 抽屉", run: () => openReview("changes") },
    { cmd: "/files", label: "打开工作区文件抽屉", run: () => openReview("files") },
    { cmd: "/agents", label: "打开代理与终端抽屉", run: () => openReview("agents") },
    {
      cmd: "/term",
      label: "切换底部终端视图",
      run: () => stageMode.set(stageMode() === "chat" ? "split" : "chat"),
    },
    { cmd: "/new", label: "新建线程…", run: () => openNewThreadDialog() },
  ];
}

function SlashCommandTray(props: {
  matches: () => readonly SlashCommandDef[];
  activeIndex: () => number;
  onHighlight: (index: number) => void;
  onPick: (item: SlashCommandDef) => void;
}) {
  return (
    <If when={props.matches().length > 0}>
      <View class="mx-auto mb-1.5 w-full max-w-[780px] gap-0.5 rounded-(--radius-lg) border border-border bg-popover p-1" style={{ boxShadow: elevatedShadow() }}>
        <Each of={props.matches()} key={(item) => item.cmd}>
          {(item, index) => (
            <BaseButton
              onMouseEnter={() => props.onHighlight(index())}
              onPress={() => props.onPick(item())}
              selected={props.activeIndex() === index()}
              accessibilityLabel={`${item().cmd}: ${item().label}`}
              class={`w-full flex-row items-center justify-between gap-2 rounded-(--radius) px-2.5 py-1.5 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass} ${
                props.activeIndex() === index() ? "bg-surface-hover" : "bg-transparent"
              }`}
            >
              <Text class="font-mono text-[12px] font-semibold leading-4 text-accent-text">{item().cmd}</Text>
              <Text class="min-w-0 flex-1 text-right text-[11.5px] leading-4 text-muted-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                {item().label}
              </Text>
            </BaseButton>
          )}
        </Each>
      </View>
    </If>
  );
}

function FileMentionTray(props: {
  results: () => readonly string[];
  activeIndex: () => number;
  onHighlight: (index: number) => void;
  onPick: (rel: string) => void;
}) {
  return (
    <If when={props.results().length > 0}>
      <View class="mx-auto mb-1.5 w-full max-w-[780px] gap-0.5 rounded-(--radius-lg) border border-border bg-popover p-1" style={{ boxShadow: elevatedShadow() }}>
        <Each of={props.results()} key={(rel) => rel}>
          {(rel, index) => (
            <BaseButton
              onMouseEnter={() => props.onHighlight(index())}
              onPress={() => props.onPick(rel())}
              selected={props.activeIndex() === index()}
              accessibilityLabel={`引用文件 ${rel()}`}
              class={`w-full flex-row items-center gap-2 rounded-(--radius) px-2.5 py-1.5 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass} ${
                props.activeIndex() === index() ? "bg-surface-hover" : "bg-transparent"
              }`}
            >
              <Icon name="file" size="xs" tone="muted" />
              <Text class="min-w-0 flex-1 font-mono text-[11.5px] leading-4 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                {rel()}
              </Text>
            </BaseButton>
          )}
        </Each>
      </View>
    </If>
  );
}

export function Composer() {
  const isRegular = () => horizontalSizeClass() === "regular";
  const draggingFiles = signal(false);
  const historyOpen = signal(false);
  const mentionResults = signal<readonly string[]>([]);
  const slashIndex = signal(0);
  const mentionIndex = signal(0);
  const dismissedForText = signal<string | undefined>(undefined);
  let mentionTimer: ReturnType<typeof setTimeout> | undefined;
  let mentionSeq = 0;

  const hasSession = () => activeSessionId() !== undefined;
  const running = () => activeWorking();
  const busySubmit = () => isBusy("send") || isBusy("steer") || isBusy("queue");
  const hasDraft = () => composerText().trim().length > 0 || composerImages().length > 0;
  const canSend = () => hasSession()
    && hasDraft()
    && !busySubmit()
    && connectionState() === "online";

  const isTrayDismissed = () => dismissedForText() === composerText();

  const slashMatches = () => {
    if (isTrayDismissed()) return [];
    const raw = composerText().trim();
    if (!/^\/[a-z]*$/i.test(raw)) return [];
    const q = raw.toLowerCase();
    return getSlashCommands(() => historyOpen.set(true)).filter((item) => item.cmd.startsWith(q));
  };

  const mentionQuery = () => {
    if (isTrayDismissed()) return undefined;
    const match = composerText().match(/(?:^|\s)@([^\s@]*)$/);
    return match ? match[1] : undefined;
  };

  effect(() => {
    const q = mentionQuery();
    if (mentionTimer !== undefined) {
      clearTimeout(mentionTimer);
      mentionTimer = undefined;
    }
    if (q === undefined) {
      mentionResults.set([]);
      mentionIndex.set(0);
      return;
    }
    const root = activeSnapshot()?.workspace || activeThreadMeta()?.worktreePath || activeThreadMeta()?.workspace || workspace();
    if (!root) {
      mentionResults.set([]);
      return;
    }
    const req = ++mentionSeq;
    mentionTimer = setTimeout(() => {
      void gatewaySearchFiles({ rootPath: root, query: q, limit: 8 })
        .then((res) => {
          if (req === mentionSeq) {
            mentionResults.set(res.files);
            mentionIndex.set(0);
          }
        })
        .catch(() => {
          if (req === mentionSeq) mentionResults.set([]);
        });
    }, 60);
  });

  effect(() => {
    const count = slashMatches().length;
    if (count === 0) slashIndex.set(0);
    else if (slashIndex() >= count) slashIndex.set(0);
  });

  const activeMentionResults = () => (isTrayDismissed() ? [] : mentionResults());
  const hasActiveTray = () => activeMentionResults().length > 0 || slashMatches().length > 0;

  const pickSlashCommand = (item: SlashCommandDef) => {
    composerText.set("");
    dismissedForText.set(undefined);
    slashIndex.set(0);
    void item.run();
  };

  const pickMentionFile = (rel: string) => {
    const updated = composerText().replace(/(^|\s)@[^\s@]*$/, `$1@${rel} `);
    composerText.set(updated);
    mentionResults.set([]);
    mentionIndex.set(0);
    dismissedForText.set(undefined);
  };

  const handleComposerKeyDown = (event: KeyEvent) => {
    const mentions = activeMentionResults();
    if (mentions.length > 0) {
      if (event.key === "ArrowDown") {
        mentionIndex.set((mentionIndex() + 1) % mentions.length);
        return;
      }
      if (event.key === "ArrowUp") {
        mentionIndex.set((mentionIndex() - 1 + mentions.length) % mentions.length);
        return;
      }
      if (event.key === "Tab") {
        const chosen = mentions[mentionIndex()] ?? mentions[0];
        if (chosen) pickMentionFile(chosen);
        return;
      }
      if (event.key === "Escape") {
        dismissedForText.set(composerText());
        mentionResults.set([]);
        return;
      }
    }

    const slashes = slashMatches();
    if (slashes.length > 0) {
      if (event.key === "ArrowDown") {
        slashIndex.set((slashIndex() + 1) % slashes.length);
        return;
      }
      if (event.key === "ArrowUp") {
        slashIndex.set((slashIndex() - 1 + slashes.length) % slashes.length);
        return;
      }
      if (event.key === "Tab") {
        const chosen = slashes[slashIndex()] ?? slashes[0];
        if (chosen) pickSlashCommand(chosen);
        return;
      }
      if (event.key === "Escape") {
        dismissedForText.set(composerText());
        return;
      }
    }

    if (event.key === "Escape" && historyOpen()) {
      historyOpen.set(false);
    }
  };

  const handleSubmit = () => {
    const mentions = activeMentionResults();
    if (mentions.length > 0) {
      const chosen = mentions[mentionIndex()] ?? mentions[0];
      if (chosen) {
        pickMentionFile(chosen);
        return;
      }
    }
    const slashes = slashMatches();
    if (slashes.length > 0) {
      const chosen = slashes[slashIndex()] ?? slashes[0];
      if (chosen) {
        pickSlashCommand(chosen);
        return;
      }
    }
    const trimmed = composerText().trim();
    if (/^\/[a-z]+$/i.test(trimmed)) {
      const match = getSlashCommands(() => historyOpen.set(true)).find((item) => item.cmd === trimmed.toLowerCase());
      if (match) {
        pickSlashCommand(match);
        return;
      }
    }
    if (canSend()) void sendPrompt();
  };

  const handleFileDrop = async (event: {
    uris: string[];
    files: { file: File | null; name: string; type: string; size: number; status: "read" | "tooLarge" }[];
  }) => {
    draggingFiles.set(false);
    const images: ImageAttachment[] = [];
    const citedPaths: string[] = [];
    const root = activeSnapshot()?.workspace || activeThreadMeta()?.worktreePath || workspace();

    for (const item of event.files) {
      if (item.status === "tooLarge") {
        showToast(`${item.name} 超过大小限制`, { tone: "danger" });
        continue;
      }
      if (item.file && /^image\/(png|jpeg|webp|gif)$/i.test(item.type || item.file.type)) {
        if (item.size <= 2 * 1024 * 1024) {
          const dataUrl = await fileToDataUrl(item.file);
          images.push({ name: item.name || "dropped.png", dataUrl });
        } else {
          showToast(`图片 ${item.name} 超过 2 MiB 上限`, { tone: "danger" });
        }
      } else if (item.name) {
        citedPaths.push(item.name);
      }
    }

    if (images.length === 0 && citedPaths.length === 0 && event.uris.length > 0) {
      for (const uri of event.uris) {
        const clean = uri.replace(/^file:\/\//, "");
        const rel = root && clean.startsWith(`${root}/`) ? clean.slice(root.length + 1) : clean;
        if (rel) citedPaths.push(rel);
      }
    }

    if (images.length > 0) {
      addComposerImages(images);
      showToast(`已添加 ${images.length} 张图片`, { tone: "primary" });
    }
    if (citedPaths.length > 0) {
      const refs = citedPaths.map((p) => `@${p}`).join(" ");
      const cur = composerText();
      composerText.set(cur.trim() ? `${cur.trimEnd()} ${refs} ` : `${refs} `);
      showToast(`已引用 ${citedPaths.length} 个文件`);
    }
  };

  const submitLabel = () => {
    if (busySubmit()) return "发送中…";
    if (running()) return runningSubmitMode() === "steer" ? "即时插话" : "排队发送";
    return composerRunMode() === "plan" ? "提交规划" : "发送消息";
  };

  const actionCircleSizeClass = () => (isRegular() ? "size-8 min-h-8" : "size-9 min-h-9");

  return (
    <View class={`bg-background ${isRegular() ? "px-6 pb-5 pt-2" : "px-3 pb-3 pt-2"}`}>
      <ApprovalCard />
      <AdvisorAlertBar />
      <InputQueueBar />
      <If when={historyOpen() && recentPrompts().length > 0}>
        <View class="mx-auto mb-1.5 w-full max-w-[780px] gap-1 rounded-(--radius-lg) border border-border bg-popover p-1.5" style={{ boxShadow: elevatedShadow() }}>
          <View class="flex-row items-center justify-between px-1.5">
            <Text class="text-[11px] font-semibold leading-4 text-muted-foreground">近期提示词</Text>
            <Button variant="ghost" size="icon" class="size-5 min-h-5" onPress={() => historyOpen.set(false)} accessibilityLabel="关闭历史">
              <Icon name="close" size="xs" tone="muted" />
            </Button>
          </View>
          <Each of={recentPrompts().slice(0, 6)} key={(p) => p}>
            {(prompt) => (
              <BaseButton
                onPress={() => {
                  composerText.set(prompt());
                  historyOpen.set(false);
                }}
                class={`w-full rounded-(--radius) px-2 py-1 text-left hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
              >
                <Text class="text-[11.5px] leading-4 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                  {oneLine(prompt(), 120)}
                </Text>
              </BaseButton>
            )}
          </Each>
        </View>
      </If>
      <SlashCommandTray
        matches={slashMatches}
        activeIndex={slashIndex}
        onHighlight={(idx) => slashIndex.set(idx)}
        onPick={pickSlashCommand}
      />
      <FileMentionTray
        results={activeMentionResults}
        activeIndex={mentionIndex}
        onHighlight={(idx) => mentionIndex.set(idx)}
        onPick={pickMentionFile}
      />
      <View
        class="mx-auto w-full max-w-[780px] gap-1.5"
        captureKeys={hasActiveTray() ? ["up", "down", "tab", "escape"] : historyOpen() ? ["escape"] : "none"}
        onKeyDown={handleComposerKeyDown}
      >
        <StatusLine />
        <View
          onFileDragEnter={() => draggingFiles.set(true)}
          onFileDragLeave={() => draggingFiles.set(false)}
          onFileDrop={(e) => void handleFileDrop(e)}
        >
          <Surface
            variant="soft"
            class={`gap-2 border border-border p-3 ${draggingFiles() ? "border-primary" : ""}`}
            style={{ boxShadow: cardShadow() }}
          >
            <If when={composerImages().length > 0}>
              <View class="flex-row flex-wrap gap-2 px-1">
                <Each of={composerImages()} key={(img, idx) => `${idx}-${img.name}`}>
                  {(img, idx) => (
                    <View class="group relative flex-row items-center gap-2 rounded-(--radius-lg) bg-surface-raised p-1.5 pr-2">
                      <Image
                        src={img().dataUrl}
                        style={{ width: 40, height: 40, borderRadius: 8 }}
                      />
                      <Text class="max-w-[120px] font-mono text-[12px] leading-4 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                        {img().name}
                      </Text>
                      <Button
                        variant="ghost"
                        size="icon"
                        class="size-6 min-h-6"
                        onPress={() => removeComposerImage(idx())}
                        accessibilityLabel={`移除图片 ${img().name}`}
                      >
                        <Icon name="close" size="xs" tone="muted" />
                      </Button>
                    </View>
                  )}
                </Each>
              </View>
            </If>

            <Input
              multiline
              value={composerText()}
              onChange={(event) => composerText.set(event.value)}
              onSubmit={handleSubmit}
              submitBehavior="submit"
              readonly={!hasSession()}
              accessibilityLabel={hasSession() ? `给 ${activeSnapshot()?.title ?? "Forge"} 发消息` : "输入消息"}
              placeholder={hasSession()
                ? running()
                  ? runningSubmitMode() === "steer"
                    ? "输入补充指令，立即插话纠偏…"
                    : "输入下一条指令，加入执行队列…"
                  : composerRunMode() === "plan"
                    ? "描述要规划的需求（支持 /命令 和 @文件）…"
                    : `给 ${activeSnapshot()?.title ?? "Forge"} 发消息`
                : "先新建或选择一个线程…"}
              class="rounded-(--radius) border-0 bg-transparent px-1 py-1 text-[14px] leading-6 text-foreground caret-primary placeholder:text-dim-foreground selection:bg-selection focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2"
              style={{ minHeight: 40, maxHeight: isRegular() ? 160 : 120 }}
            />

            <View class="flex-row items-center justify-between gap-2">
              <View class="min-w-0 flex-1 flex-row items-center gap-1.5">
                <Button
                  variant="ghost"
                  size="icon"
                  class={`shrink-0 rounded-full ${actionCircleSizeClass()}`}
                  disabled={!hasSession() || composerImages().length >= 4}
                  onPress={() => void pickImages()}
                  accessibilityLabel="添加图片附件"
                  tooltip="添加图片（最多 4 张）"
                >
                  <Icon
                    name="paperclip"
                    size="md"
                    tone={!hasSession() || composerImages().length >= 4 ? "disabled" : "muted"}
                  />
                </Button>

                <ComposerConfigTrigger canSend={canSend} running={running} />
              </View>

              <View class="shrink-0 flex-row items-center gap-1.5">
                <If when={running()}>
                  <BaseButton
                    disabled={isBusy("cancel")}
                    onPress={() => void cancelActive()}
                    accessibilityLabel="停止当前执行"
                    tooltip={isBusy("cancel") ? "正在停止…" : "停止当前执行"}
                    class={`${actionCircleSizeClass()} shrink-0 items-center justify-center rounded-full ${
                      hasDraft()
                        ? "border border-border bg-surface-raised hover:bg-surface-hover active:bg-surface-pressed"
                        : "bg-foreground text-background hover:bg-foreground/90 active:bg-foreground/80 disabled:bg-control-disabled"
                    } ${motionClasses.color} ${focusRingClass}`}
                  >
                    <Icon
                      name="stop"
                      size="sm"
                      tone={isBusy("cancel") ? "disabled" : hasDraft() ? "default" : "background"}
                    />
                  </BaseButton>
                </If>

                <If when={!running() || hasDraft()}>
                  <BaseButton
                    disabled={!canSend()}
                    onPress={handleSubmit}
                    accessibilityLabel={submitLabel()}
                    tooltip={canSend() ? submitLabel() : "输入消息后发送"}
                    class={`${actionCircleSizeClass()} shrink-0 items-center justify-center rounded-full ${motionClasses.color} ${focusRingClass} ${
                      canSend()
                        ? "bg-foreground text-background hover:bg-foreground/90 active:bg-foreground/80"
                        : "bg-surface-raised text-control-disabled-foreground"
                    }`}
                  >
                    <Icon name="arrow-up" size="md" tone={canSend() ? "background" : "disabled"} />
                  </BaseButton>
                </If>
              </View>
            </View>
          </Surface>
        </View>
      </View>
    </View>
  );
}
