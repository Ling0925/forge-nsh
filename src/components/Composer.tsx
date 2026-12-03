import { effect, horizontalSizeClass, type KeyEvent, Picker, signal, Text, View } from "nsh";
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
import { Button, CascadeMenu, type CascadeMenuItem, Icon, type IconName, ProgressBar, SegmentedControl, Surface } from "../ui";

const PERMISSION_MODES: readonly {
  value: PermissionPreference;
  label: string;
  icon?: IconName;
  tooltip: string;
}[] = [
  { value: "unrestricted", label: "Auto", icon: "bolt", tooltip: "Auto mode: run commands without per-call approval" },
  { value: "workspace", label: "Ask", icon: "shield", tooltip: "Ask mode: prompt before commands execute" },
  { value: "readonly", label: "Read", icon: "file", tooltip: "Read-only mode: disallow file mutations and commands" },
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
        lastError.set(`Image ${item.file.name} exceeds 2 MiB limit`);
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

function PermissionSwitcher() {
  const isRegular = () => horizontalSizeClass() === "regular";
  const current = () => effectivePermission();
  const disabled = () => connectionState() !== "online" || isBusy("permission");
  const activeOption = () => PERMISSION_MODES.find((item) => item.value === current()) ?? PERMISSION_MODES[1]!;

  const menuItems = (): readonly CascadeMenuItem[] =>
    PERMISSION_MODES.map((option) => ({
      id: `perm:${option.value}`,
      label: option.label,
      icon: option.icon,
      selected: current() === option.value,
      disabled: disabled(),
      onSelect: () => void setPermissionMode(option.value),
    }));

  return (
    <If
      when={isRegular()}
      else={(
        <CascadeMenu
          items={menuItems()}
          placement="top"
          align="start"
          accessibilityLabel="Execution mode"
          triggerClass={`h-7 flex-row items-center gap-1 rounded-(--radius) px-2 ${motionClasses.color} ${focusRingClass} ${
            current() === "unrestricted"
              ? "bg-primary-soft hover:bg-primary-soft"
              : "bg-surface-soft hover:bg-surface-hover"
          }`}
          trigger={(
            <View class="flex-row items-center gap-1">
              <If when={activeOption().icon !== undefined}>
                <Icon
                  name={activeOption().icon!}
                  size="xs"
                  tone={current() === "unrestricted" ? "accent" : "default"}
                />
              </If>
              <Text class={`text-[11.5px] font-semibold leading-4 ${current() === "unrestricted" ? "text-primary" : "text-foreground"}`}>
                {activeOption().label}
              </Text>
              <Icon name="chevron-down" size="xs" tone={current() === "unrestricted" ? "accent" : "muted"} />
            </View>
          )}
        />
      )}
    >
      <SegmentedControl
        accessibilityLabel="Execution mode"
        value={current()}
        disabled={disabled()}
        options={PERMISSION_MODES.map((option) => ({
          value: option.value,
          label: option.label,
          icon: option.icon,
          accent: option.value === "unrestricted",
          accessibilityLabel: `Execution mode: ${option.label}`,
        }))}
        onChange={(next) => void setPermissionMode(next)}
      />
    </If>
  );
}

function RunModeSwitcher() {
  const isRegular = () => horizontalSizeClass() === "regular";
  const mode = () => composerRunMode();
  return (
    <If
      when={isRegular()}
      else={(
        <BaseButton
          onPress={() => composerRunMode.set(mode() === "build" ? "plan" : "build")}
          accessibilityLabel={`Switch run mode (current: ${mode()})`}
          class={`h-7 flex-row items-center gap-1 rounded-(--radius) px-2.5 ${motionClasses.color} ${focusRingClass} ${
            mode() === "plan" ? "bg-primary-soft" : "bg-surface-soft hover:bg-surface-hover"
          }`}
        >
          <Icon name={mode() === "build" ? "code" : "compass"} size="xs" tone={mode() === "plan" ? "accent" : "default"} />
          <Text class={`text-[11.5px] font-semibold leading-4 ${mode() === "plan" ? "text-primary" : "text-foreground"}`}>
            {mode() === "build" ? "Build" : "Plan"}
          </Text>
        </BaseButton>
      )}
    >
      <SegmentedControl
        accessibilityLabel="Run mode"
        value={mode()}
        options={[
          { value: "build", label: "Build", icon: "code", accessibilityLabel: "Build mode" },
          { value: "plan", label: "Plan", icon: "compass", accent: true, accessibilityLabel: "Plan mode" },
        ]}
        onChange={(next) => composerRunMode.set(next)}
      />
    </If>
  );
}

function ModelPicker() {
  const isRegular = () => horizontalSizeClass() === "regular";
  const models = () => selectableModels();
  const activeModel = () =>
    composerModelOverride() || activeRun().model || activeSnapshot()?.model || coreSettings()?.model || models()[0];
  const shortModel = () => {
    const full = activeModel();
    if (!full) return "No model";
    const parts = full.split("/");
    const tail = parts[parts.length - 1] || full;
    const limit = isRegular() ? 28 : 20;
    return tail.length > limit ? `${tail.slice(0, limit - 1)}…` : tail;
  };
  const items = (): readonly CascadeMenuItem[] =>
    models().slice(0, 24).map((m) => ({
      id: `model:${m}`,
      label: m,
      selected: m === activeModel(),
      onSelect: () => composerModelOverride.set(m),
    }));

  return (
    <If
      when={models().length > 1}
      else={(
        <BaseButton
          onPress={() => openSettings("provider")}
          accessibilityLabel={`Current model: ${activeModel() ?? "Unconfigured"}`}
          tooltip="Configure provider & models"
          class={`h-6 flex-row items-center gap-1 rounded-(--radius) px-1.5 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
        >
          <Icon name="sparkles" size="xs" tone="muted" />
          <Text class="font-mono text-[11px] leading-4 text-muted-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
            {shortModel()}
          </Text>
        </BaseButton>
      )}
    >
      <CascadeMenu
        items={items()}
        placement="top"
        align="start"
        accessibilityLabel="Select model for next run"
        triggerClass={`h-6 flex-row items-center gap-1 rounded-(--radius) px-1.5 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
        trigger={(
          <View class="flex-row items-center gap-1">
            <Icon name="sparkles" size="xs" tone={composerModelOverride() ? "accent" : "muted"} />
            <Text
              class={`font-mono text-[11px] leading-4 ${composerModelOverride() ? "font-semibold text-foreground" : "text-muted-foreground"}`}
              style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
            >
              {shortModel()}
            </Text>
            <Icon name="chevron-down" size="xs" tone="muted" />
          </View>
        )}
      />
    </If>
  );
}

const EFFORT_OPTIONS: readonly { value: ReasoningEffort; label: string }[] = [
  { value: "default", label: "Auto" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Med" },
  { value: "high", label: "High" },
  { value: "max", label: "Max" },
];

function EffortPicker() {
  const current = (): ReasoningEffort => coreSettings()?.reasoningEffort ?? "default";
  const currentLabel = () => EFFORT_OPTIONS.find((o) => o.value === current())?.label ?? "Auto";

  const setEffort = async (effort: ReasoningEffort) => {
    try {
      await saveSettings({ settings: { reasoningEffort: effort } });
      showToast(`Reasoning effort: ${effort}`);
    } catch (err) {
      showToast(errorText(err), { tone: "danger" });
    }
  };

  const items = (): readonly CascadeMenuItem[] =>
    EFFORT_OPTIONS.map((opt) => ({
      id: `effort:${opt.value}`,
      label: `Reasoning: ${opt.label}`,
      selected: opt.value === current(),
      onSelect: () => void setEffort(opt.value),
    }));

  return (
    <CascadeMenu
      items={items()}
      placement="top"
      align="start"
      accessibilityLabel="Select reasoning effort"
      triggerClass={`h-6 flex-row items-center gap-1 rounded-(--radius) px-1.5 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
      trigger={(
        <View class="flex-row items-center gap-1">
          <Icon name="brain" size="xs" tone={current() !== "default" ? "accent" : "muted"} />
          <Text class="font-mono text-[10.5px] leading-4 text-muted-foreground" style={{ numberOfLines: 1 }}>
            {currentLabel()}
          </Text>
        </View>
      )}
    />
  );
}

function ContextMeter() {
  const ctxLabel = () => activeRun().contextLabel;
  const ctxPercent = () => activeRun().contextPercent;
  const usage = () => activeRun().usageLabel;
  const msgCount = () => activeSnapshot()?.messages.length ?? 0;

  const displayText = () => {
    const ctx = ctxLabel();
    if (ctx) {
      const pct = ctxPercent();
      return pct !== undefined ? `Ctx ${ctx} (${pct}%)` : `Ctx ${ctx}`;
    }
    const u = usage();
    if (u) return u;
    const count = msgCount();
    return count > 0 ? `Ctx · ${count} msgs` : "Ctx 0%";
  };

  const toneClass = () => {
    const pct = ctxPercent();
    if (pct !== undefined && pct >= 90) return "text-danger-foreground font-semibold";
    if (pct !== undefined && pct >= 75) return "text-warning-foreground font-medium";
    return "text-muted-foreground";
  };

  const barTone = () => {
    const pct = ctxPercent();
    if (pct !== undefined && pct >= 90) return "danger" as const;
    if (pct !== undefined && pct >= 75) return "warning" as const;
    return "primary" as const;
  };

  return (
    <BaseButton
      onPress={() => openReview("info")}
      accessibilityLabel={`Context usage: ${displayText()}`}
      tooltip="Inspect context & diagnostics"
      class={`h-6 shrink-0 flex-row items-center gap-1.5 rounded-(--radius) px-1.5 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
    >
      <If when={ctxPercent() !== undefined}>
        <ProgressBar
          value={ctxPercent() ?? 0}
          tone={barTone()}
          size="xs"
          class="w-7"
          accessibilityLabel={`Context ${ctxPercent()}%`}
        />
      </If>
      <Text class={`font-mono text-[10.5px] leading-4 ${toneClass()}`} style={{ numberOfLines: 1 }}>
        {displayText()}
      </Text>
    </BaseButton>
  );
}

function RunningModeSwitcher() {
  const isRegular = () => horizontalSizeClass() === "regular";
  const mode = () => runningSubmitMode();
  return (
    <If
      when={isRegular()}
      else={(
        <BaseButton
          onPress={() => runningSubmitMode.set(mode() === "steer" ? "queue" : "steer")}
          accessibilityLabel={`Switch running input mode (current: ${mode()})`}
          class={`h-7 flex-row items-center gap-1 rounded-(--radius) bg-surface-soft px-2.5 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
        >
          <Text class="text-[11.5px] font-semibold leading-4 text-foreground">
            {mode() === "steer" ? "Steer" : "Queue"}
          </Text>
        </BaseButton>
      )}
    >
      <SegmentedControl
        accessibilityLabel="Running input mode"
        value={mode()}
        options={[
          { value: "steer", label: "Steer", accessibilityLabel: "Steer active run" },
          { value: "queue", label: "Queue", accessibilityLabel: "Queue follow-up" },
        ]}
        onChange={(next) => runningSubmitMode.set(next)}
      />
    </If>
  );
}

function ApprovalCard() {
  const approval = () => activeRun().pendingApproval;
  const busy = () => isBusy("approval") || isBusy("permission");
  return (
    <If when={approval() !== undefined}>
      <View class="mx-auto mb-2 w-full max-w-[780px]">
        <Surface variant="bordered" class="gap-2 border-warning-border bg-warning-soft p-3">
          <View class="flex-row items-center gap-2">
            <Icon name="alert" size="sm" tone="warning" />
            <Text class="flex-1 text-[12px] font-semibold leading-4 text-foreground">
              {approval()?.toolName ?? "Tool"} approval
            </Text>
          </View>
          <Text class="text-[11.5px] leading-4 text-muted-foreground">
            {clampText(approval()?.description ?? "", 500)}
          </Text>
          <If when={(approval()?.command?.length ?? 0) > 0}>
            <View class="rounded-(--radius-sm) bg-background px-2 py-1">
              <Text class="font-mono text-[11px] leading-4 text-foreground">
                {oneLine(approval()?.command?.join(" ") ?? "", 220)}
              </Text>
            </View>
          </If>
          <View class="flex-row flex-wrap items-center justify-end gap-1.5">
            <Button
              variant="outline"
              size="xs"
              label="Deny"
              onPress={() => void answerApproval(false)}
              disabled={busy()}
            />
            <Button
              variant="secondary"
              size="xs"
              label="Approve once"
              busy={isBusy("approval")}
              onPress={() => void answerApproval(true)}
              disabled={busy()}
            />
            <Button
              variant="primary"
              size="xs"
              icon="bolt"
              label="Auto mode"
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
      <View class="mx-auto mb-2 w-full max-w-[780px]">
        <View class="flex-row items-center justify-between gap-2 rounded-(--radius-lg) bg-warning-soft px-3 py-2">
          <View class="min-w-0 flex-1 flex-row items-center gap-2">
            <Icon name="alert" size="xs" tone="warning" />
            <Text class="min-w-0 flex-1 text-[12px] font-medium leading-4 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
              Sub-agent question: {first()!.question}
            </Text>
          </View>
          <Button
            variant="secondary"
            size="xs"
            label="Inspect"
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
      <View class="mx-auto mb-2 w-full max-w-[780px] gap-1 rounded-(--radius-lg) bg-surface-soft px-3 py-2">
        <View class="flex-row items-center justify-between gap-2">
          <Text class="text-[11.5px] font-semibold leading-4 text-foreground">
            Queue ({items().length}){paused() ? " · Paused" : ""}
          </Text>
          <If when={sessionId() !== undefined}>
            <Button
              variant="ghost"
              size="xs"
              label={paused() ? "Resume" : "Pause"}
              onPress={() => void toggleInputQueuePause(sessionId()!)}
            />
          </If>
        </View>
        <Each of={items()} key={(item) => item.inputId}>
          {(item) => (
            <View class="flex-row items-center justify-between gap-2">
              <Text
                class="min-w-0 flex-1 text-[11.5px] leading-4 text-muted-foreground"
                style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
              >
                {oneLine(item().input?.prompt ?? "(attachment)", 100)}
              </Text>
              <Button
                variant="ghost"
                size="icon"
                class="size-5 min-h-5"
                onPress={() => {
                  const id = sessionId();
                  if (id) void cancelQueuedInput(id, item().inputId);
                }}
                accessibilityLabel="Remove queued prompt"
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
    if (connectionState() !== "online") return "Reconnecting…";
    if (socketState() !== "live") return "Connecting events…";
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
    { cmd: "/plan", label: "Switch to Plan mode", run: () => composerRunMode.set("plan") },
    { cmd: "/build", label: "Switch to Build mode", run: () => composerRunMode.set("build") },
    { cmd: "/history", label: "Insert from recent prompts", run: openHistory },
    { cmd: "/open", label: "Quick open file (⌘P)", run: () => quickOpenDialogOpen.set(true) },
    {
      cmd: "/compact",
      label: "Compact session context",
      run: () => {
        const id = activeSessionId();
        if (id) void compactSession(id);
      },
    },
    {
      cmd: "/fork",
      label: "Fork current thread",
      run: () => {
        const id = activeSessionId();
        if (id) void forkSession(id);
      },
    },
    { cmd: "/review", label: "Open Changes & Diff drawer", run: () => openReview("changes") },
    { cmd: "/files", label: "Open Workspace Files drawer", run: () => openReview("files") },
    { cmd: "/agents", label: "Open Agents drawer", run: () => openReview("agents") },
    {
      cmd: "/term",
      label: "Toggle Terminal view",
      run: () => stageMode.set(stageMode() === "chat" ? "split" : "chat"),
    },
    { cmd: "/new", label: "Create new thread…", run: () => openNewThreadDialog() },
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
              <Text class="font-mono text-[12px] font-semibold leading-4 text-primary">{item().cmd}</Text>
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
  const canSend = () => hasSession()
    && (composerText().trim().length > 0 || composerImages().length > 0)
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
        showToast(`${item.name} exceeds size limit`, { tone: "danger" });
        continue;
      }
      if (item.file && /^image\/(png|jpeg|webp|gif)$/i.test(item.type || item.file.type)) {
        if (item.size <= 2 * 1024 * 1024) {
          const dataUrl = await fileToDataUrl(item.file);
          images.push({ name: item.name || "dropped.png", dataUrl });
        } else {
          showToast(`Image ${item.name} exceeds 2 MiB limit`, { tone: "danger" });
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
      showToast(`Attached ${images.length} ${images.length === 1 ? "image" : "images"}`, { tone: "primary" });
    }
    if (citedPaths.length > 0) {
      const refs = citedPaths.map((p) => `@${p}`).join(" ");
      const cur = composerText();
      composerText.set(cur.trim() ? `${cur.trimEnd()} ${refs} ` : `${refs} `);
      showToast(`Cited ${citedPaths.length} ${citedPaths.length === 1 ? "file" : "files"}`);
    }
  };

  const submitLabel = () => {
    if (busySubmit()) return "Sending…";
    if (running()) return runningSubmitMode() === "steer" ? "Steer" : "Queue";
    return composerRunMode() === "plan" ? "Plan" : "Send";
  };

  return (
    <View class={`bg-background ${isRegular() ? "px-4 pb-4 pt-2" : "px-2.5 pb-2.5 pt-1.5"}`}>
      <ApprovalCard />
      <AdvisorAlertBar />
      <InputQueueBar />
      <If when={historyOpen() && recentPrompts().length > 0}>
        <View class="mx-auto mb-1.5 w-full max-w-[780px] gap-1 rounded-(--radius-lg) border border-border bg-popover p-1.5" style={{ boxShadow: elevatedShadow() }}>
          <View class="flex-row items-center justify-between px-1.5">
            <Text class="text-[11px] font-semibold leading-4 text-muted-foreground">Recent prompts</Text>
            <Button variant="ghost" size="icon" class="size-5 min-h-5" onPress={() => historyOpen.set(false)} accessibilityLabel="Close history">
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
          variant="overlay"
          class={`${isRegular() ? "gap-2 px-3 pb-2.5 pt-2" : "gap-1.5 p-2"} ${draggingFiles() ? "border-primary" : ""}`}
          style={{ boxShadow: cardShadow() }}
        >
          <If when={hasSession()}>
            <View class="flex-row items-center justify-between gap-2 border-b border-border-subtle/70 pb-1.5">
              <View class="min-w-0 flex-1 flex-row items-center gap-1">
                <ModelPicker />
                <If when={isRegular()}>
                  <EffortPicker />
                </If>
              </View>
              <ContextMeter />
            </View>
          </If>
          <If when={composerImages().length > 0}>
            <View class="flex-row flex-wrap gap-1.5 px-1">
              <Each of={composerImages()} key={(img, idx) => `${idx}-${img.name}`}>
                {(img, idx) => (
                  <View class="flex-row items-center gap-1 rounded-(--radius) bg-surface-soft px-2 py-0.5">
                    <Icon name="file" size="xs" tone="muted" />
                    <Text class="font-mono text-[11px] leading-4 text-foreground" style={{ numberOfLines: 1 }}>
                      {img().name}
                    </Text>
                    <Button
                      variant="ghost"
                      size="icon"
                      class="size-4 min-h-4"
                      onPress={() => removeComposerImage(idx())}
                      accessibilityLabel={`Remove ${img().name}`}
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
            accessibilityLabel={hasSession() ? `Message ${activeSnapshot()?.title ?? "Forge"}` : "Message Forge"}
            placeholder={hasSession()
              ? running()
                ? runningSubmitMode() === "steer"
                  ? "Steer active run…"
                  : "Queue follow-up message…"
                : composerRunMode() === "plan"
                  ? "Describe what to plan…"
                  : `Message ${activeSnapshot()?.title ?? "Forge"}…`
              : "Create a thread…"}
            class={`rounded-(--radius) px-2 py-1 text-foreground caret-primary placeholder:text-dim-foreground selection:bg-selection focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2 ${
              isRegular() ? "text-[12px] leading-[18px]" : "text-[13px] leading-[19px]"
            }`}
            classList={{
              "bg-transparent": hasSession(),
              "bg-surface-soft": !hasSession(),
            }}
            style={{ minHeight: isRegular() ? 38 : 36, maxHeight: isRegular() ? 140 : 108 }}
          />
          <View class="flex-row items-center justify-between gap-2">
            <View class="min-w-0 flex-1 flex-row items-center gap-1.5">
              <Button
                variant="ghost"
                size="icon"
                class={isRegular() ? "size-6 min-h-6 shrink-0" : "size-7 min-h-7 shrink-0 rounded-(--radius) bg-surface-soft"}
                disabled={!hasSession() || composerImages().length >= 4}
                onPress={() => void pickImages()}
                accessibilityLabel="Attach images"
                tooltip="Attach images (up to 4)"
              >
                <Icon name="plus" size="xs" tone="muted" />
              </Button>
              <PermissionSwitcher />
              <If when={!running()}>
                <RunModeSwitcher />
              </If>
              <If when={running()}>
                <RunningModeSwitcher />
              </If>
            </View>
            <View class="shrink-0 flex-row items-center gap-1.5">
              <If when={isRegular() && !running() && canSend()}>
                <Button
                  variant="ghost"
                  size="xs"
                  label="Send & New"
                  tooltip="Submit in background and open a fresh thread (⌘↵)"
                  onPress={() => void backgroundSubmitAndNew()}
                  disabled={!canSend() || isBusy("create")}
                />
              </If>
              <If when={running()}>
                <Button
                  variant="danger"
                  size={isRegular() ? "xs" : "icon"}
                  class={isRegular() ? undefined : "size-9 min-h-9"}
                  icon={isRegular() ? "stop" : undefined}
                  label={isRegular() ? (isBusy("cancel") ? "正在停止…" : "停止") : undefined}
                  busy={isBusy("cancel")}
                  onPress={() => void cancelActive()}
                  disabled={isBusy("cancel")}
                  accessibilityLabel="停止当前执行"
                >
                  <If when={!isRegular()}>
                    <Icon name="stop" size="sm" tone="danger" />
                  </If>
                </Button>
              </If>
              <Button
                variant="primary"
                size="sm"
                icon="send"
                label={submitLabel()}
                busy={busySubmit()}
                onPress={handleSubmit}
                disabled={!canSend()}
                accessibilityLabel={submitLabel()}
              />
            </View>
          </View>
        </Surface>
        </View>
      </View>
    </View>
  );
}
