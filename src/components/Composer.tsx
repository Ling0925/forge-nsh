import {
  effect,
  horizontalSizeClass,
  Image,
  type InputRef,
  type KeyEvent,
  type PasteEvent,
  Picker,
  Scroll,
  signal,
  Text,
  View,
  type ViewRef,
} from "nsh";
import { Button as BaseButton, Input } from "nsh/base";
import {
  applyMentionReplacement,
  extractMentionQuery,
  formatContextCompactPillLabel,
  getSlashCommandInsertion,
  INITIAL_PROMPT_HISTORY_STATE,
  MAX_COMPOSER_IMAGE_BYTES,
  MAX_COMPOSER_IMAGES,
  matchSlashCommands,
  parseEffortArg,
  parsePermissionArg,
  parseSlashCommand,
  planPasteAttachments,
  type PromptHistoryState,
  resolveComposerCaptureKeys,
  resolveComposerLayout,
  resolveModelQuery,
  shouldShowContextCompactPill,
  shouldShowUnconfiguredProviderCta,
  type SlashCommandSpec,
  stepPromptHistory,
} from "../composer-model";
import { ARIA_LABELS, ariaImageAttachmentPreview, buildAccessibleName, permissionLabelZh, REASONING_OPTIONS_ZH } from "../copy";
import { clampText, errorText, oneLine } from "../format";
import { isComposerModeToggleShortcut } from "../keyboard-exit";
import type { ImageAttachment, PermissionPreference, ReasoningEffort } from "../protocol";
import { setStageMode, stageMode } from "../pty-store";
import { searchWorkspaceFilesFast } from "../review-store";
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
  composerFocusTick,
  composerImages,
  composerModelOverride,
  composerRunMode,
  composerText,
  connectionState,
  copyActiveSessionMarkdown,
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
  sendOrCreateThread,
  setPermissionMode,
  showLiveWorking,
  socketState,
  toggleInputQueuePause,
  transcriptSearchOpen,
  transcriptSearchQuery,
  viewportWidth,
  workspace,
} from "../store";
import { cardShadow, composerShadow, elevatedShadow, focusRingClass, motionClasses, subtleShadow } from "../theme";
import { showToast } from "../toast";
import { isExpandableApprovalCommand } from "../transcript-actions";
import {
  Button,
  createAriaId,
  createCombobox,
  createComboboxId,
  createStatusAnnouncer,
  Icon,
  type IconName,
  Kbd,
  PopoverSurface,
  ProgressBar,
  scheduleMultiTrayComboboxSync,
  SegmentedControl,
  StatusMessage,
  Surface,
  syncAriaAttributes,
} from "../ui";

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

// Track the highest composerFocusTick already acted on so focusComposer() works even when
// Composer mounts right after switching out of full-screen terminal stage.
let handledFocusTick = 0;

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
  const remaining = Math.max(0, MAX_COMPOSER_IMAGES - composerImages().length);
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
      if (item.file.size > MAX_COMPOSER_IMAGE_BYTES) {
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

interface ConfigOpenRequest {
  readonly tick: number;
  readonly openModels?: boolean;
}

function ComposerConfigTrigger(props: {
  canSend: () => boolean;
  running: () => boolean;
  openRequest?: () => ConfigOpenRequest;
}) {
  const isRegular = () => horizontalSizeClass() === "regular";
  const popoverLayout = () => resolveComposerLayout(viewportWidth(), isRegular());
  const configRowClass = () => (
    popoverLayout().stackPopoverRows
      ? "flex-col gap-1.5"
      : "flex-row items-center justify-between gap-2"
  );
  const configOpen = signal(false);
  const modelListOpen = signal(false);
  let triggerRef: ViewRef | undefined;
  let primaryModelActionRef: ViewRef | undefined;
  let handledOpenTick = 0;

  const closeConfig = () => {
    configOpen.set(false);
    modelListOpen.set(false);
  };

  const models = () => selectableModels();
  const activeModel = () =>
    composerModelOverride() || activeRun().model || activeSnapshot()?.model || coreSettings()?.model || models()[0];

  effect(() => {
    const req = props.openRequest?.();
    if (!req || req.tick <= handledOpenTick) return;
    handledOpenTick = req.tick;
    configOpen.set(true);
    if (req.openModels && models().length > 1) {
      modelListOpen.set(true);
    }
  });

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
      const label = EFFORT_OPTIONS.find((o) => o.value === effort)?.label
        ?? REASONING_OPTIONS_ZH.find((o) => o.value === effort)?.title
        ?? effort;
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
  const configTriggerTestId = createAriaId("composer-config-trigger");
  const configPanelId = createAriaId("composer-config-panel");
  const configPanelTestId = createAriaId("composer-config-panel-host");
  const modelTriggerTestId = createAriaId("composer-model-trigger");
  const modelPanelId = createAriaId("composer-model-panel");
  const modelPanelTestId = createAriaId("composer-model-panel-host");

  effect(() => {
    const open = configOpen();
    const modelOpen = modelListOpen();
    const timer = setTimeout(() => {
      syncAriaAttributes(configTriggerTestId, {
        "aria-expanded": open,
        "aria-controls": configPanelId,
      });
      if (open) {
        syncAriaAttributes(configPanelTestId, { id: configPanelId });
        syncAriaAttributes(modelTriggerTestId, {
          "aria-expanded": modelOpen,
          "aria-controls": modelPanelId,
        });
        if (modelOpen) {
          syncAriaAttributes(modelPanelTestId, { id: modelPanelId });
        }
      }
    }, 0);
    return () => clearTimeout(timer);
  });

  return (
    <View class="min-w-0 shrink">
      <BaseButton
        ref={(ref) => { triggerRef = ref; }}
        testID={configTriggerTestId}
        selected={configOpen()}
        onPress={() => {
          const next = !configOpen();
          configOpen.set(next);
          if (!next) modelListOpen.set(false);
        }}
        accessibilityLabel={`运行配置：${triggerSummary()}`}
        tooltip="模型、推理强度、权限与运行模式"
        class={`group ${isRegular() ? "h-8 min-h-8" : "h-9 min-h-9"} min-w-0 max-w-full flex-row items-center gap-2 rounded-(--radius) px-2 hover:bg-surface-hover active:bg-surface-pressed ${
          configOpen() ? "bg-surface-raised text-foreground" : "bg-transparent text-muted-foreground"
        } ${motionClasses.color} ${focusRingClass}`}
      >
        <Icon name="sliders" size="xs" tone={configOpen() ? "default" : "inherit"} />
        <Text
          class={`min-w-0 flex-1 text-[12px] font-medium leading-4 tabular-nums ${configOpen() ? "text-foreground" : "text-muted-foreground"}`}
          style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
        >
          {triggerSummary()}
        </Text>
        <Icon name="chevron-down" size="xs" tone="muted" />
      </BaseButton>

      <PopoverSurface
        open={configOpen()}
        anchor={triggerRef}
        testID={configPanelTestId}
        accessibilityLabel="运行配置面板"
        placement="top"
        align="start"
        offset={8}
        margin={12}
        onClose={closeConfig}
        initialFocusRef={() => primaryModelActionRef}
        returnFocusTo={() => triggerRef}
        class="rounded-(--radius-xl) border border-border bg-surface-overlay p-4"
        style={{ width: popoverLayout().popoverWidth, boxShadow: elevatedShadow() }}
      >
        {({ close }) => (
          <Scroll style={{ maxHeight: 420 }} contentClass="gap-3.5">
            <View class="gap-2">
              <View class="flex-row items-center justify-between gap-2">
                <Text class="text-[12px] font-medium leading-4 text-muted-foreground">模型</Text>
                <If
                  when={models().length > 1}
                  else={(
                    <BaseButton
                      ref={(el) => { primaryModelActionRef = el; }}
                      onPress={() => {
                        close({ skipFocusReturn: true });
                        openSettings("provider");
                      }}
                      accessibilityLabel={`配置模型与来源（当前：${activeModel() ?? "未配置"}）`}
                      class={`min-h-8 max-w-[220px] flex-row items-center gap-2 rounded-(--radius) px-2 py-1 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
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
                    ref={(el) => { primaryModelActionRef = el; }}
                    testID={modelTriggerTestId}
                    selected={modelListOpen()}
                    onPress={() => modelListOpen.update((v) => !v)}
                    accessibilityLabel={`选择模型（当前：${activeModel() ?? "未配置"}）`}
                    class={`min-h-8 max-w-[232px] flex-row items-center gap-2 rounded-(--radius) bg-surface-soft px-2 py-1 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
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
                  <View testID={modelPanelTestId} class="rounded-(--radius) border border-border-subtle bg-surface-soft p-1">
                    <Scroll style={{ maxHeight: 144 }} contentClass="gap-1">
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

              <View class={configRowClass()}>
                <Text class="shrink-0 text-[12px] font-medium leading-4 text-muted-foreground">推理强度</Text>
                <SegmentedControl
                  accessibilityLabel="推理强度"
                  size="xs"
                  fullWidth={popoverLayout().fullWidthPopoverControls}
                  value={currentEffort()}
                  options={EFFORT_OPTIONS.map((opt) => ({
                    value: opt.value,
                    label: opt.label,
                    accessibilityLabel: `推理强度：${opt.label}`,
                  }))}
                  onChange={(next) => void setEffort(next)}
                />
              </View>

              <View class={configRowClass()}>
                <Text class="shrink-0 text-[12px] font-medium leading-4 text-muted-foreground">执行权限</Text>
                <SegmentedControl
                  accessibilityLabel="执行权限"
                  size="xs"
                  fullWidth={popoverLayout().fullWidthPopoverControls}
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

              <View class={configRowClass()}>
                <Text class="shrink-0 text-[12px] font-medium leading-4 text-muted-foreground">运行模式</Text>
                <SegmentedControl
                  accessibilityLabel="运行模式"
                  size="xs"
                  fullWidth={popoverLayout().fullWidthPopoverControls}
                  value={composerRunMode()}
                  options={[
                    { value: "build", label: "构建", icon: "code", tooltip: "直接编码并执行工具", accessibilityLabel: "构建模式" },
                    { value: "plan", label: "规划", icon: "compass", accent: true, tooltip: "先产出实现方案再动手", accessibilityLabel: "规划模式" },
                  ]}
                  onChange={(next) => composerRunMode.set(next)}
                />
              </View>

              <View class={configRowClass()}>
                <Text class="shrink-0 text-[12px] font-medium leading-4 text-muted-foreground">运行中发送</Text>
                <SegmentedControl
                  accessibilityLabel="运行中发送方式"
                  size="xs"
                  fullWidth={popoverLayout().fullWidthPopoverControls}
                  value={runningSubmitMode()}
                  options={[
                    { value: "steer", label: "即时插话", icon: "bolt", accent: true, tooltip: "在当前工具间隙立即纠偏", accessibilityLabel: "即时插话纠偏" },
                    { value: "queue", label: "排队发送", icon: "layers", tooltip: "等当前轮次结束后自动执行", accessibilityLabel: buildAccessibleName("排队发送", "加入队列等待执行") },
                  ]}
                  onChange={(next) => runningSubmitMode.set(next)}
                />
              </View>

              <BaseButton
                onPress={() => {
                  close({ skipFocusReturn: true });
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
                  <Text class={`font-mono text-[12px] leading-4 tabular-nums ${ctxToneClass()}`} style={{ numberOfLines: 1 }}>
                    {ctxDisplayText()}
                  </Text>
                </View>
              </BaseButton>

              <Button
                variant="secondary"
                size="sm"
                label="后台发送并新建 (⌘↵)"
                disabled={!props.canSend() || activeSessionId() === undefined || isBusy("create")}
                onPress={() => {
                  close({ skipFocusReturn: true });
                  void backgroundSubmitAndNew();
                }}
                accessibilityLabel={buildAccessibleName("后台发送并新建 (⌘↵)", "新建线程")}
              />
            </Scroll>
          )}
      </PopoverSurface>
    </View>
  );
}

function ApprovalCard() {
  const isRegular = () => horizontalSizeClass() === "regular";
  const commandExpanded = signal(false);
  const approval = () => activeRun().pendingApproval;
  const approvalId = () => approval()?.id;
  const fullCommand = () => approval()?.command?.join(" ") ?? "";
  const expandableCommand = () => isExpandableApprovalCommand(fullCommand());
  const busy = () => isBusy("approval_approve") || isBusy("approval_reject") || isBusy("permission");

  effect(() => {
    approvalId();
    commandExpanded.set(false);
  });

  return (
    <StatusMessage politeness="assertive" when={approval() !== undefined}>
      <View class="mx-auto mb-3 w-full max-w-[780px]">
        <Surface variant="bordered" class="gap-3 rounded-(--radius-xl) border-border-strong bg-surface-overlay p-4" style={{ boxShadow: cardShadow() }}>
          <View class="flex-row items-center gap-2">
            <Icon name="alert" size="sm" tone="default" />
            <Text class="flex-1 text-[14px] font-semibold leading-5 text-foreground">
              {approval()?.toolName ?? "工具"} 执行审批
            </Text>
          </View>
          <Text class="text-[13px] leading-5 text-muted-foreground">
            {clampText(approval()?.description ?? "", 500)}
          </Text>
          <If when={fullCommand().length > 0}>
            <View class="overflow-hidden rounded-(--radius-lg) border border-code-border bg-code">
              <If
                when={expandableCommand() && commandExpanded()}
                else={(
                  <View class="px-3 py-2">
                    <Text
                      class="font-mono text-[12px] leading-5 text-code-foreground"
                      style={{ numberOfLines: 2, textOverflow: "ellipsis" }}
                    >
                      {fullCommand()}
                    </Text>
                  </View>
                )}
              >
                <Scroll style={{ maxHeight: 240 }} contentClass="px-3 py-2">
                  <View selectable>
                    <Text class="font-mono text-[12px] leading-5 text-code-foreground selection:bg-selection">
                      {fullCommand()}
                    </Text>
                  </View>
                </Scroll>
              </If>
              <If when={expandableCommand()}>
                <View class="flex-row items-center justify-end border-t border-code-border px-2 py-1">
                  <Button
                    variant="ghost"
                    size="xs"
                    icon={commandExpanded() ? "chevron-down" : "chevron-right"}
                    expanded={commandExpanded()}
                    label={commandExpanded() ? "收起命令" : "展开完整命令"}
                    onPress={() => commandExpanded.update((v) => !v)}
                  />
                </View>
              </If>
            </View>
          </If>
          <View class="flex-row flex-wrap items-center justify-end gap-2">
            <Button
              variant="outline"
              size="sm"
              accessibilityLabel={ARIA_LABELS.rejectShortcut}
              busy={isBusy("approval_reject")}
              onPress={() => void answerApproval(false)}
              disabled={busy() || connectionState() !== "online"}
            >
              <Text class="text-[13px] font-medium leading-4 text-foreground group-disabled:text-control-disabled-foreground">
                拒绝
              </Text>
              <If when={isRegular()}>
                <Kbd>⌘⇧N</Kbd>
              </If>
            </Button>
            <Button
              variant="secondary"
              size="sm"
              accessibilityLabel={ARIA_LABELS.approveOnceShortcut}
              busy={isBusy("approval_approve")}
              onPress={() => void answerApproval(true)}
              disabled={busy() || connectionState() !== "online"}
            >
              <Text class="text-[13px] font-medium leading-4 text-secondary-foreground group-disabled:text-control-disabled-foreground">
                允许本次
              </Text>
              <If when={isRegular()}>
                <Kbd>⌘⇧Y</Kbd>
              </If>
            </Button>
            <Button
              variant="monochrome"
              size="sm"
              icon="bolt"
              label="切换自动模式"
              busy={isBusy("permission")}
              onPress={() => void enableAutoAndApprove()}
              disabled={busy() || connectionState() !== "online"}
            />
          </View>
        </Surface>
      </View>
    </StatusMessage>
  );
}

function AdvisorAlertBar() {
  const requests = () => activeAdvisorRequests();
  const first = () => requests()[0];
  return (
    <StatusMessage politeness="assertive" when={first() !== undefined}>
      <View class="mx-auto mb-3 w-full max-w-[780px]">
        <View class="flex-row items-center justify-between gap-3 rounded-(--radius-xl) border border-border-subtle bg-card px-4 py-3">
          <View class="min-w-0 flex-1 flex-row items-center gap-2">
            <Icon name="alert" size="sm" tone="default" />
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
    </StatusMessage>
  );
}

function InputQueueBar() {
  const items = () => activeQueuedItems();
  const paused = () => activeQueue()?.paused === true;
  const sessionId = () => activeSessionId();

  return (
    <If when={items().length > 0 || paused()}>
      <View class="mx-auto mb-3 w-full max-w-[780px] gap-2 rounded-(--radius-xl) border border-border-subtle bg-card px-4 py-3">
        <View class="flex-row items-center justify-between gap-2">
          <Text class="text-[12px] font-semibold leading-4 text-foreground tabular-nums">
            待执行队列（{items().length}）{paused() ? " · 已暂停" : ""}
          </Text>
          <If when={sessionId() !== undefined}>
            <Button
              variant="ghost"
              size="xs"
              label={paused() ? "继续" : "暂停"}
              busy={isBusy("queue_pause")}
              disabled={isBusy("queue_pause") || connectionState() !== "online"}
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
                busy={isBusy("queue_cancel")}
                disabled={isBusy("queue_cancel") || connectionState() !== "online"}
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
    if (connectionState() === "online" && socketState() !== "live") return "正在连接事件流…";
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
    : connectionState() === "online" && socketState() !== "live"
      ? "neutral"
      : run().activity || run().currentTool
        ? "accent"
        : "neutral";

  const announcer = createStatusAnnouncer({ debounceMs: 180 });
  effect(() => {
    const next = text();
    const urgent = tone() === "danger";
    announcer.update(next, { immediate: urgent });
    return () => announcer.dispose();
  });

  return (
    <StatusMessage politeness="polite" when={announcer.value().length > 0}>
      <View class="mb-2 min-h-8 flex-row items-center justify-between gap-2 px-1">
        <View class="min-w-0 flex-1 flex-row items-center gap-2">
          <View
            class={`size-1.5 shrink-0 rounded-full ${statusDotClasses[tone()]} ${isWorkingStatus(run().status) ? "animate-pulse motion-reduce:animate-none" : ""}`}
          />
          <Text
            class={`min-w-0 flex-1 text-[12px] leading-4 ${statusTextClasses[tone()]}`}
            style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
          >
            {announcer.value()}
          </Text>
        </View>
      </View>
    </StatusMessage>
  );
}

function SlashCommandTray(props: {
  listboxHostId: string;
  matches: () => readonly SlashCommandSpec[];
  activeIndex: () => number;
  onHighlight: (index: number) => void;
  onPick: (item: SlashCommandSpec) => void;
}) {
  const isRegular = () => horizontalSizeClass() === "regular";
  return (
    <If when={props.matches().length > 0}>
      <View
        testID={props.listboxHostId}
        class="mx-auto mb-2 w-full max-w-[780px] rounded-(--radius-xl) border border-border bg-surface-overlay p-1.5"
        style={{ boxShadow: elevatedShadow() }}
      >
        <Scroll
          role="listbox"
          accessibilityLabel="斜杠命令建议"
          style={{ maxHeight: 240 }}
          contentClass="gap-1"
        >
          <Each of={props.matches()} key={(item) => item.cmd}>
            {(item, index) => (
              <BaseButton
                role="option"
                onMouseEnter={() => props.onHighlight(index())}
                onPress={() => props.onPick(item())}
                selected={props.activeIndex() === index()}
                accessibilityLabel={`${item().cmd}: ${item().label}`}
                class={`${isRegular() ? "min-h-8" : "min-h-9"} w-full flex-row items-center justify-between gap-2 rounded-(--radius) px-3 py-1 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass} ${
                  props.activeIndex() === index() ? "bg-surface-hover" : "bg-transparent"
                }`}
              >
                <View class="shrink-0 flex-row items-center gap-2">
                  <Text class="font-mono text-[12px] font-semibold leading-4 text-accent-text">{item().cmd}</Text>
                  <If when={item().argHint !== undefined}>
                    <Text class="font-mono text-[12px] leading-4 text-dim-foreground">{item().argHint}</Text>
                  </If>
                </View>
                <Text class="min-w-0 flex-1 text-right text-[12px] leading-4 text-muted-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                  {item().label}
                </Text>
              </BaseButton>
            )}
          </Each>
        </Scroll>
      </View>
    </If>
  );
}

function FileMentionTray(props: {
  listboxHostId: string;
  results: () => readonly string[];
  activeIndex: () => number;
  onHighlight: (index: number) => void;
  onPick: (rel: string) => void;
}) {
  const isRegular = () => horizontalSizeClass() === "regular";
  return (
    <If when={props.results().length > 0}>
      <View
        testID={props.listboxHostId}
        role="listbox"
        accessibilityLabel="引用工作区文件"
        class="mx-auto mb-2 w-full max-w-[780px] gap-1 rounded-(--radius-xl) border border-border bg-surface-overlay p-1.5"
        style={{ boxShadow: elevatedShadow() }}
      >
        <Each of={props.results()} key={(rel) => rel}>
          {(rel, index) => (
            <BaseButton
              role="option"
              onMouseEnter={() => props.onHighlight(index())}
              onPress={() => props.onPick(rel())}
              selected={props.activeIndex() === index()}
              accessibilityLabel={`引用文件 ${rel()}`}
              class={`${isRegular() ? "min-h-8" : "min-h-9"} w-full flex-row items-center gap-2 rounded-(--radius) px-3 py-1 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass} ${
                props.activeIndex() === index() ? "bg-surface-hover" : "bg-transparent"
              }`}
            >
              <Icon name="file" size="xs" tone="muted" />
              <Text class="min-w-0 flex-1 font-mono text-[12px] leading-4 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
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
  const composerInputHostId = `${createComboboxId("composer")}-input-host`;
  const slashCombobox = createCombobox("composer-slash");
  const mentionCombobox = createCombobox("composer-mention");
  const isRegular = () => horizontalSizeClass() === "regular";
  const draggingFiles = signal(false);
  const historyOpen = signal(false);
  const mentionResults = signal<readonly string[]>([]);
  const slashIndex = signal(0);
  const mentionIndex = signal(0);
  const dismissedForText = signal<string | undefined>(undefined);
  const promptHistory = signal<PromptHistoryState>(INITIAL_PROMPT_HISTORY_STATE);
  const configOpenRequest = signal<ConfigOpenRequest>({ tick: 0 });
  let inputRef: InputRef | undefined;
  let mentionAbort: AbortController | undefined;
  let mentionSeq = 0;

  const hasSession = () => activeSessionId() !== undefined;
  const running = () => activeWorking();
  const busySubmit = () => isBusy("send") || isBusy("steer") || isBusy("queue");
  const hasDraft = () => composerText().trim().length > 0 || composerImages().length > 0;
  const showUnconfiguredCta = () => shouldShowUnconfiguredProviderCta(coreSettings());
  const ctxPercent = () => activeRun().contextPercent;
  const showContextCompactPill = () => shouldShowContextCompactPill(ctxPercent(), hasSession());

  const canSend = () => hasDraft()
    && !busySubmit()
    && !isBusy("create")
    && connectionState() === "online";

  const isTrayDismissed = () => dismissedForText() === composerText();

  const slashMatches = (): readonly SlashCommandSpec[] => {
    if (isTrayDismissed()) return [];
    return matchSlashCommands(composerText());
  };

  const mentionQuery = () => {
    if (isTrayDismissed()) return undefined;
    return extractMentionQuery(composerText());
  };

  // Auto-focus composer input whenever ⌘L, starter cards, or quote/cite/send-to-chat actions fire.
  effect(() => {
    const tick = composerFocusTick();
    if (tick <= handledFocusTick) return;
    handledFocusTick = tick;
    queueMicrotask(() => {
      if (!inputRef) return;
      inputRef.focus();
      const len = composerText().length;
      inputRef.setSelection(len, len);
    });
  });

  // Reset history recall pointer and popup when switching active sessions.
  effect(() => {
    activeSessionId();
    promptHistory.set(INITIAL_PROMPT_HISTORY_STATE);
    historyOpen.set(false);
  });

  // Instant <1ms @mention fuzzy search backed by SWR file index + modified-file boost.
  effect(() => {
    const q = mentionQuery();
    if (mentionAbort) {
      mentionAbort.abort();
      mentionAbort = undefined;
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
    const controller = new AbortController();
    mentionAbort = controller;
    void searchWorkspaceFilesFast(root, q, { limit: 8, signal: controller.signal })
      .then((res) => {
        if (req === mentionSeq) {
          mentionResults.set(res.files);
          mentionIndex.set(0);
        }
      })
      .catch(() => {
        if (req === mentionSeq) mentionResults.set([]);
      });
  });

  effect(() => {
    const count = slashMatches().length;
    if (count === 0) slashIndex.set(0);
    else if (slashIndex() >= count) slashIndex.set(0);
  });

  const activeMentionResults = () => (isTrayDismissed() ? [] : mentionResults());
  const hasActiveTray = () => activeMentionResults().length > 0 || slashMatches().length > 0;

  effect(() => {
    const mentions = activeMentionResults();
    const mIdx = mentions.length > 0 && mentionIndex() >= 0 && mentionIndex() < mentions.length ? mentionIndex() : 0;
    const activeMention = mentions.length > 0 ? mentions[mIdx] : undefined;

    const slashes = slashMatches();
    const sIdx = slashes.length > 0 && slashIndex() >= 0 && slashIndex() < slashes.length ? slashIndex() : 0;
    const activeSlash = slashes.length > 0 ? slashes[sIdx] : undefined;

    return scheduleMultiTrayComboboxSync({
      inputHostId: composerInputHostId,
      inputRef,
      popups: [
        mentionCombobox.buildPopupState({
          open: mentions.length > 0,
          activeKey: activeMention,
          listboxLabel: "引用工作区文件",
          items: mentions.map((rel, i) => ({
            key: rel,
            selected: i === mIdx,
          })),
        }),
        slashCombobox.buildPopupState({
          open: slashes.length > 0,
          activeKey: activeSlash?.cmd,
          listboxLabel: "斜杠命令建议",
          items: slashes.map((spec, i) => ({
            key: spec.cmd,
            selected: i === sIdx,
          })),
        }),
      ],
    });
  });

  const requestOpenConfig = (openModels = false) => {
    configOpenRequest.update((prev) => ({ tick: prev.tick + 1, openModels }));
  };

  const executeSlashCommand = async (spec: SlashCommandSpec, arg: string) => {
    dismissedForText.set(undefined);
    slashIndex.set(0);
    promptHistory.set(INITIAL_PROMPT_HISTORY_STATE);
    historyOpen.set(false);

    switch (spec.name) {
      case "plan": {
        composerRunMode.set("plan");
        if (arg) {
          composerText.set(arg);
          if (connectionState() !== "online") {
            showToast("当前处于离线状态，已切换为规划模式并保留草稿", { tone: "danger" });
            return;
          }
          await sendOrCreateThread({ prompt: arg });
        } else {
          composerText.set("");
          showToast("已切换为规划模式");
        }
        return;
      }
      case "build": {
        composerRunMode.set("build");
        if (arg) {
          composerText.set(arg);
          if (connectionState() !== "online") {
            showToast("当前处于离线状态，已切换为构建模式并保留草稿", { tone: "danger" });
            return;
          }
          await sendOrCreateThread({ prompt: arg });
        } else {
          composerText.set("");
          showToast("已切换为构建模式");
        }
        return;
      }
      case "model": {
        composerText.set("");
        if (!arg) {
          if (selectableModels().length > 1) requestOpenConfig(true);
          else openSettings("provider");
          return;
        }
        const matched = resolveModelQuery(arg, selectableModels());
        if (matched) {
          composerModelOverride.set(matched);
          showToast(`已切换模型：${matched}`);
        } else {
          showToast(`未找到匹配模型：${arg}`, { tone: "danger" });
        }
        return;
      }
      case "effort": {
        composerText.set("");
        if (!arg) {
          requestOpenConfig(false);
          return;
        }
        const level = parseEffortArg(arg);
        if (!level) {
          showToast("可选推理强度：default / low / medium / high / max", { tone: "danger" });
          return;
        }
        try {
          await saveSettings({ settings: { reasoningEffort: level } });
          const label = EFFORT_OPTIONS.find((o) => o.value === level)?.label
            ?? REASONING_OPTIONS_ZH.find((o) => o.value === level)?.title
            ?? level;
          showToast(`推理强度已切换为：${label}`);
        } catch (err) {
          showToast(errorText(err), { tone: "danger" });
        }
        return;
      }
      case "perm": {
        composerText.set("");
        if (!arg) {
          requestOpenConfig(false);
          return;
        }
        const mode = parsePermissionArg(arg);
        if (!mode) {
          showToast("可选执行权限：readonly / workspace / unrestricted", { tone: "danger" });
          return;
        }
        const status = await setPermissionMode(mode);
        if (status === "updated") {
          showToast(`执行权限已切换为：${permissionLabelZh(mode)}`);
        } else if (status === "busy") {
          showToast("执行权限正在更新，请稍后再试");
        } else if (status === "offline") {
          showToast("当前处于离线状态，无法切换执行权限", { tone: "danger" });
        } else {
          showToast(lastError() ?? "切换执行权限失败", { tone: "danger" });
        }
        return;
      }
      case "clear": {
        composerText.set("");
        composerImages.set([]);
        showToast("已清空当前输入");
        return;
      }
      case "copy": {
        composerText.set("");
        await copyActiveSessionMarkdown();
        return;
      }
      case "find": {
        composerText.set("");
        if (arg) {
          transcriptSearchQuery.set(arg);
        }
        transcriptSearchOpen.set(true);
        if (arg) {
          showToast(`已打开对话搜索：${arg}`);
        }
        return;
      }
      case "history": {
        composerText.set("");
        if (recentPrompts().length === 0) {
          showToast("暂无历史提示词");
          return;
        }
        historyOpen.set(true);
        return;
      }
      case "open": {
        composerText.set("");
        quickOpenDialogOpen.set(true);
        return;
      }
      case "compact": {
        composerText.set("");
        const id = activeSessionId();
        if (!id) {
          showToast("当前没有可压缩的活跃会话", { tone: "danger" });
          return;
        }
        const status = await compactSession(id);
        if (status === "offline") {
          showToast("当前处于离线状态，无法压缩会话", { tone: "danger" });
        } else if (status === "busy") {
          showToast("正在处理会话操作，请稍后再试");
        } else if (status === "error") {
          showToast(lastError() ?? "压缩会话失败", { tone: "danger" });
        }
        return;
      }
      case "fork": {
        composerText.set("");
        const id = activeSessionId();
        if (!id) {
          showToast("当前没有可分支的活跃会话", { tone: "danger" });
          return;
        }
        const status = await forkSession(id);
        if (status === "offline") {
          showToast("当前处于离线状态，无法创建分支", { tone: "danger" });
        } else if (status === "busy") {
          showToast("正在处理会话操作，请稍后再试");
        } else if (status === "error") {
          showToast(lastError() ?? "创建分支失败", { tone: "danger" });
        }
        return;
      }
      case "review": {
        composerText.set("");
        openReview("changes");
        return;
      }
      case "files": {
        composerText.set("");
        openReview("files");
        return;
      }
      case "agents": {
        composerText.set("");
        openReview("agents");
        return;
      }
      case "term": {
        composerText.set("");
        setStageMode(stageMode() === "chat" ? (isRegular() ? "split" : "terminal") : "chat");
        return;
      }
      case "new": {
        composerText.set("");
        openNewThreadDialog();
        return;
      }
    }
  };

  const pickSlashCommand = (item: SlashCommandSpec) => {
    const insertion = getSlashCommandInsertion(item);
    if (insertion !== undefined) {
      dismissedForText.set(undefined);
      slashIndex.set(0);
      promptHistory.set(INITIAL_PROMPT_HISTORY_STATE);
      composerText.set(insertion);
      queueMicrotask(() => {
        if (!inputRef) return;
        inputRef.focus();
        const len = composerText().length;
        inputRef.setSelection(len, len);
      });
      return;
    }
    void executeSlashCommand(item, "");
  };

  const pickMentionFile = (rel: string) => {
    const updated = applyMentionReplacement(composerText(), rel);
    composerText.set(updated);
    mentionResults.set([]);
    mentionIndex.set(0);
    dismissedForText.set(undefined);
  };

  const handleComposerKeyDown = (event: KeyEvent) => {
    // Mod+Shift+M inside Composer toggles Build <-> Plan mode without trapping Shift+Tab.
    if (isComposerModeToggleShortcut(event)) {
      const next = composerRunMode() === "plan" ? "build" : "plan";
      composerRunMode.set(next);
      showToast(next === "plan" ? "已切换为规划模式" : "已切换为构建模式");
      return;
    }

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
      if (event.key === "Tab" && !event.modifiers.shift) {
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
      if (event.key === "Tab" && !event.modifiers.shift) {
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
      return;
    }

    // Shell-style prompt history recall (ArrowUp/ArrowDown when empty or currently cycling).
    if (
      (event.key === "ArrowUp" || event.key === "ArrowDown")
      && !event.modifiers.shift
      && !event.modifiers.control
      && !event.modifiers.alt
      && !event.modifiers.platform
    ) {
      const step = stepPromptHistory(
        promptHistory(),
        event.key === "ArrowUp" ? "up" : "down",
        composerText(),
        recentPrompts(),
      );
      if (step.handled) {
        promptHistory.set(step.nextState);
        if (step.nextText !== undefined) {
          composerText.set(step.nextText);
          queueMicrotask(() => {
            const len = composerText().length;
            inputRef?.setSelection(len, len);
          });
        }
        return;
      }
    }

    if (event.key === "Escape" && promptHistory().index >= 0) {
      const restored = promptHistory().savedDraft;
      promptHistory.set(INITIAL_PROMPT_HISTORY_STATE);
      composerText.set(restored);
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
    const parsedSlash = parseSlashCommand(composerText());
    const slashes = slashMatches();
    if (slashes.length > 0) {
      const chosen = slashes[slashIndex()] ?? slashes[0];
      if (chosen) {
        if (parsedSlash?.spec && chosen.name === parsedSlash.spec.name) {
          void executeSlashCommand(parsedSlash.spec, parsedSlash.arg);
        } else {
          pickSlashCommand(chosen);
        }
        return;
      }
    }
    if (parsedSlash) {
      if (parsedSlash.spec) {
        void executeSlashCommand(parsedSlash.spec, parsedSlash.arg);
        return;
      }
      showToast(`未知命令：${parsedSlash.cmd}`, { tone: "danger" });
      return;
    }
    if (canSend()) {
      promptHistory.set(INITIAL_PROMPT_HISTORY_STATE);
      historyOpen.set(false);
      void sendOrCreateThread();
    }
  };

  const handleComposerPaste = async (event: PasteEvent) => {
    if (event.files.length === 0 && event.tooLarge.length === 0 && event.uris.length === 0) {
      return;
    }
    const root = activeSnapshot()?.workspace || activeThreadMeta()?.worktreePath || activeThreadMeta()?.workspace || workspace();
    const plan = planPasteAttachments({
      files: event.files.map((file) => ({ name: file.name, type: file.type, size: file.size })),
      tooLarge: event.tooLarge,
      uris: event.uris,
      existingImageCount: composerImages().length,
      maxImages: MAX_COMPOSER_IMAGES,
      maxBytes: MAX_COMPOSER_IMAGE_BYTES,
      workspaceRoot: root,
    });

    const images: ImageAttachment[] = [];
    for (const idx of plan.acceptedImageIndices) {
      const file = event.files[idx];
      if (!file) continue;
      try {
        const dataUrl = await fileToDataUrl(file);
        images.push({ name: file.name || `screenshot-${Date.now()}.png`, dataUrl });
      } catch (err) {
        showToast(errorText(err), { tone: "danger" });
      }
    }

    if (images.length > 0) {
      addComposerImages(images);
      showToast(`已粘贴 ${images.length} 张图片`, { tone: "primary" });
    }
    if (plan.tooLargeNames.length > 0) {
      showToast(`图片 ${plan.tooLargeNames[0]} 超过 2 MiB 上限`, { tone: "danger" });
    }
    if (plan.skippedLimitCount > 0) {
      showToast(`最多可添加 ${MAX_COMPOSER_IMAGES} 张图片，已跳过 ${plan.skippedLimitCount} 张`, { tone: "danger" });
    }
    if (plan.unsupportedImageNames.length > 0) {
      showToast(`暂不支持该图片格式：${plan.unsupportedImageNames[0]}`, { tone: "danger" });
    }
    if (plan.citedPaths.length > 0) {
      const refs = plan.citedPaths.map((p) => `@${p}`).join(" ");
      const cur = composerText();
      composerText.set(cur.trim() ? `${cur.trimEnd()} ${refs} ` : `${refs} `);
      showToast(`已引用 ${plan.citedPaths.length} 个文件`);
    }
  };

  const handleFileDrop = async (event: {
    uris: string[];
    files: { file: File | null; name: string; type: string; size: number; status: "read" | "tooLarge" }[];
  }) => {
    draggingFiles.set(false);
    if (event.files.length === 0 && event.uris.length === 0) {
      return;
    }
    const root = activeSnapshot()?.workspace || activeThreadMeta()?.worktreePath || activeThreadMeta()?.workspace || workspace();
    const readableFiles = event.files.filter((item) => item.status !== "tooLarge");
    const tooLargeFiles = event.files.filter((item) => item.status === "tooLarge");
    const plan = planPasteAttachments({
      files: readableFiles.map((item) => ({
        name: item.name,
        type: item.type || item.file?.type || "",
        size: item.size,
      })),
      tooLarge: tooLargeFiles.map((item) => ({
        name: item.name,
        type: item.type || item.file?.type || "",
        size: item.size,
      })),
      uris: event.uris,
      existingImageCount: composerImages().length,
      maxImages: MAX_COMPOSER_IMAGES,
      maxBytes: MAX_COMPOSER_IMAGE_BYTES,
      workspaceRoot: root,
    });

    const images: ImageAttachment[] = [];
    for (const idx of plan.acceptedImageIndices) {
      const item = readableFiles[idx];
      if (!item?.file) continue;
      try {
        const dataUrl = await fileToDataUrl(item.file);
        images.push({ name: item.name || "dropped.png", dataUrl });
      } catch (err) {
        showToast(errorText(err), { tone: "danger" });
      }
    }

    if (images.length > 0) {
      addComposerImages(images);
      showToast(`已添加 ${images.length} 张图片`, { tone: "primary" });
    }
    if (plan.tooLargeNames.length > 0) {
      showToast(`图片 ${plan.tooLargeNames[0]} 超过 2 MiB 上限`, { tone: "danger" });
    }
    if (plan.skippedLimitCount > 0) {
      showToast(`最多可添加 ${MAX_COMPOSER_IMAGES} 张图片，已跳过 ${plan.skippedLimitCount} 张`, { tone: "danger" });
    }
    if (plan.unsupportedImageNames.length > 0) {
      showToast(`暂不支持该图片格式：${plan.unsupportedImageNames[0]}`, { tone: "danger" });
    }
    if (plan.citedPaths.length > 0) {
      const refs = plan.citedPaths.map((p) => `@${p}`).join(" ");
      const cur = composerText();
      composerText.set(cur.trim() ? `${cur.trimEnd()} ${refs} ` : `${refs} `);
      showToast(`已引用 ${plan.citedPaths.length} 个文件`);
    }
  };

  const submitLabel = () => {
    if (busySubmit() || isBusy("create")) return "发送中…";
    if (running()) return runningSubmitMode() === "steer" ? "即时插话" : "排队发送";
    return composerRunMode() === "plan" ? "提交规划" : "发送消息";
  };

  const captureKeys = () => resolveComposerCaptureKeys({
    hasActiveTray: hasActiveTray(),
    historyPopupOpen: historyOpen() && recentPrompts().length > 0,
    promptHistoryIndex: promptHistory().index,
    composerTextLength: composerText().length,
    recentPromptCount: recentPrompts().length,
  });

  const composerLayout = () => resolveComposerLayout(viewportWidth(), isRegular());
  const actionCircleSizeClass = () => (isRegular() ? "size-8 min-h-8" : "size-9 min-h-9");

  const renderContextCompactPill = () => (
    <BaseButton
      disabled={isBusy("sessionOp") || connectionState() !== "online"}
      onPress={() => {
        const id = activeSessionId();
        if (id) void compactSession(id);
      }}
      accessibilityLabel={buildAccessibleName(formatContextCompactPillLabel(ctxPercent() ?? 80), ARIA_LABELS.compactContextNow)}
      tooltip="上下文占用较高，点击压缩当前会话"
      class={`shrink-0 ${isRegular() ? "h-8 min-h-8" : "h-9 min-h-9"} flex-row items-center rounded-(--radius-lg) border border-border bg-surface-soft px-2.5 hover:bg-surface-hover active:bg-surface-pressed disabled:opacity-50 ${motionClasses.color} ${focusRingClass}`}
      style={{ boxShadow: subtleShadow() }}
    >
      <Text class="font-mono text-[12px] font-medium leading-4 text-foreground tabular-nums" style={{ numberOfLines: 1 }}>
        {formatContextCompactPillLabel(ctxPercent() ?? 80)}
      </Text>
    </BaseButton>
  );

  const renderUnconfiguredCta = () => (
    <BaseButton
      onPress={() => openSettings("provider")}
      accessibilityLabel={buildAccessibleName("未配置模型 · 去设置", ARIA_LABELS.configureProviderNow)}
      tooltip="前往配置模型来源与密钥"
      class={`shrink-0 ${isRegular() ? "h-8 min-h-8" : "h-9 min-h-9"} flex-row items-center gap-1.5 rounded-(--radius-lg) border border-border bg-surface-soft px-2.5 hover:bg-surface-hover active:bg-surface-pressed ${motionClasses.color} ${focusRingClass}`}
    >
      <Icon name="settings" size="xs" tone="muted" />
      <Text class="text-[12px] font-medium leading-4 text-foreground" style={{ numberOfLines: 1 }}>
        未配置模型 · 去设置
      </Text>
    </BaseButton>
  );

  return (
    <View class={`bg-background ${isRegular() ? "px-6 pb-5 pt-2" : "px-3 pb-3 pt-2"}`}>
      <ApprovalCard />
      <AdvisorAlertBar />
      <InputQueueBar />
      <If when={historyOpen() && recentPrompts().length > 0}>
        <View class="mx-auto mb-2 w-full max-w-[780px] gap-1 rounded-(--radius-xl) border border-border bg-surface-overlay p-2" style={{ boxShadow: elevatedShadow() }}>
          <View class="flex-row items-center justify-between px-2">
            <Text class="text-[12px] font-semibold leading-4 text-muted-foreground">近期提示词</Text>
            <Button variant="ghost" size="icon" onPress={() => historyOpen.set(false)} accessibilityLabel="关闭历史">
              <Icon name="close" size="xs" tone="muted" />
            </Button>
          </View>
          <Each of={recentPrompts().slice(0, 6)} key={(p) => p}>
            {(prompt) => (
              <BaseButton
                onPress={() => {
                  composerText.set(prompt());
                  promptHistory.set(INITIAL_PROMPT_HISTORY_STATE);
                  historyOpen.set(false);
                }}
                class={`${isRegular() ? "min-h-8" : "min-h-9"} w-full rounded-(--radius) px-2 py-1 text-left hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
              >
                <Text class="text-[12px] leading-4 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                  {oneLine(prompt(), 120)}
                </Text>
              </BaseButton>
            )}
          </Each>
        </View>
      </If>
      <SlashCommandTray
        listboxHostId={slashCombobox.listboxHostId}
        matches={slashMatches}
        activeIndex={slashIndex}
        onHighlight={(idx) => slashIndex.set(idx)}
        onPick={pickSlashCommand}
      />
      <FileMentionTray
        listboxHostId={mentionCombobox.listboxHostId}
        results={activeMentionResults}
        activeIndex={mentionIndex}
        onHighlight={(idx) => mentionIndex.set(idx)}
        onPick={pickMentionFile}
      />
      <View
        class="mx-auto w-full max-w-[780px]"
        captureKeys={captureKeys()}
        onKeyDown={handleComposerKeyDown}
      >
        <StatusLine />
        <View
          onFileDragEnter={() => draggingFiles.set(true)}
          onFileDragLeave={() => draggingFiles.set(false)}
          onFileDrop={(e) => void handleFileDrop(e)}
        >
          <View
            testID={composerInputHostId}
            class={`gap-2.5 rounded-(--radius-2xl) border bg-surface-composer px-4 pt-3.5 pb-3 ${motionClasses.color} ${
              draggingFiles() ? "border-border-strong" : "border-border"
            }`}
            style={{ boxShadow: composerShadow() }}
          >
            <If when={composerImages().length > 0}>
              <View class="flex-row flex-wrap gap-2 px-1">
                <Each of={composerImages()} key={(img, idx) => `${idx}-${img.name}`}>
                  {(img, idx) => (
                    <View class="group relative flex-row items-center gap-2 rounded-(--radius-lg) bg-surface-raised p-1 pr-2">
                      <Image
                        src={img().dataUrl}
                        accessibilityLabel={ariaImageAttachmentPreview(img().name)}
                        style={{ width: 40, height: 40, borderRadius: 8 }}
                      />
                      <Text class="max-w-[120px] font-mono text-[12px] leading-4 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                        {img().name}
                      </Text>
                      <Button
                        variant="ghost"
                        size="icon"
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
              ref={(ref) => { inputRef = ref; }}
              multiline
              value={composerText()}
              onChange={(event) => {
                if (promptHistory().index >= 0) {
                  promptHistory.set(INITIAL_PROMPT_HISTORY_STATE);
                }
                composerText.set(event.value);
              }}
              onPaste={(event) => void handleComposerPaste(event)}
              pasteMaxSize={MAX_COMPOSER_IMAGE_BYTES}
              onSubmit={handleSubmit}
              submitBehavior="submit"
              accessibilityLabel={hasSession() ? `给 ${activeSnapshot()?.title ?? "Forge"} 发消息` : ARIA_LABELS.composerFocus}
              placeholder={hasSession()
                ? running()
                  ? runningSubmitMode() === "steer"
                    ? "输入补充指令，立即插话纠偏…"
                    : "输入下一条指令，加入执行队列…"
                  : composerRunMode() === "plan"
                    ? "描述要规划的需求（支持 /命令 和 @文件）…"
                    : `给 ${activeSnapshot()?.title ?? "Forge"} 发消息`
                : showUnconfiguredCta()
                  ? "请先配置模型来源后开始对话…"
                  : "输入消息，自动新建线程并开始对话（支持 /命令 和 @文件）…"}
              class="rounded-(--radius) border-0 bg-transparent px-1 py-1.5 text-[14px] leading-6 text-foreground caret-primary placeholder:text-dim-foreground selection:bg-selection focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2"
              style={{ minHeight: 44, maxHeight: isRegular() ? 160 : 120 }}
            />

            <If when={composerLayout().statusPillsPlacement === "strip" && (showContextCompactPill() || showUnconfiguredCta())}>
              <View class="flex-row flex-wrap gap-2">
                <If when={showContextCompactPill()}>
                  {renderContextCompactPill()}
                </If>
                <If when={showUnconfiguredCta()}>
                  {renderUnconfiguredCta()}
                </If>
              </View>
            </If>

            <View class="flex-row items-center justify-between gap-2">
              <View class="min-w-0 flex-1 flex-row items-center gap-2">
                <Button
                  variant="ghost"
                  size="icon"
                  class={`shrink-0 rounded-full text-muted-foreground hover:text-foreground ${actionCircleSizeClass()}`}
                  disabled={composerImages().length >= MAX_COMPOSER_IMAGES}
                  onPress={() => void pickImages()}
                  accessibilityLabel="添加图片附件"
                  tooltip={`添加图片（最多 ${MAX_COMPOSER_IMAGES} 张，支持 ⌘V 粘贴截图）`}
                >
                  <Icon
                    name="paperclip"
                    size="sm"
                    tone="inherit"
                  />
                </Button>

                <ComposerConfigTrigger
                  canSend={canSend}
                  running={running}
                  openRequest={configOpenRequest}
                />

                <If when={composerLayout().statusPillsPlacement === "inline" && showContextCompactPill()}>
                  {renderContextCompactPill()}
                </If>

                <If when={composerLayout().statusPillsPlacement === "inline" && showUnconfiguredCta()}>
                  {renderUnconfiguredCta()}
                </If>
              </View>

              <View class="shrink-0 flex-row items-center gap-2">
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
                    tooltip={canSend() ? submitLabel() : showUnconfiguredCta() ? "请先配置模型来源" : "输入消息后发送"}
                    class={`${actionCircleSizeClass()} shrink-0 items-center justify-center rounded-full ${motionClasses.color} ${focusRingClass} ${
                      canSend()
                        ? "bg-foreground text-background hover:bg-foreground/90 active:bg-foreground/80"
                        : "border border-border-subtle bg-surface-soft text-muted-foreground"
                    }`}
                  >
                    <Icon name="arrow-up" size="sm" tone={canSend() ? "background" : "muted"} />
                  </BaseButton>
                </If>
              </View>
            </View>
          </View>
        </View>
      </View>
    </View>
  );
}
