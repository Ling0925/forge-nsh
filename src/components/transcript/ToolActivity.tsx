import { horizontalSizeClass, Scroll, signal, Text, View } from "nsh";
import { Button as BaseButton, Collapsible } from "nsh/base";
import {
  ARIA_LABELS,
  ariaCopyToolInput,
  ariaCopyToolOutput,
  ariaOpenDiffFor,
  ariaOpenFileAtLine,
  fileChangeKindLabelZh,
} from "../../copy";
import { compactPath } from "../../format";
import type { DiffHunk } from "../../protocol";
import { openWorkspaceFileAtLine, selectedDiffPath } from "../../review-store";
import { activeRun, openReview } from "../../store";
import { focusRingClass, intentRevealClass, motionClasses, textClasses } from "../../theme";
import {
  describeTool,
  formatDuration,
  formatToolArgumentsPretty,
  type ToolChangeItem,
  type ToolExecutionItem,
  type ToolGroupTranscriptItem,
} from "../../transcript";
import {
  extractToolFileTarget,
  isFailedCommandTool,
  type ToolFileTarget,
} from "../../transcript-actions";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { CopyButton, runCommandInSplitTerminal } from "./MessageRows";

function diffSummary(changes: readonly ToolChangeItem[] | undefined): { added: number; removed: number } | undefined {
  if (!changes?.length) return undefined;
  let added = 0;
  let removed = 0;
  let hasCounts = false;
  for (const change of changes) {
    if (change.added !== undefined) {
      added += change.added;
      hasCounts = true;
    }
    if (change.removed !== undefined) {
      removed += change.removed;
      hasCounts = true;
    }
  }
  return hasCounts ? { added, removed } : undefined;
}

function groupSummary(calls: readonly ToolExecutionItem[]) {
  let added = 0;
  let removed = 0;
  let hasDiff = false;
  let totalMs = 0;
  let hasDuration = false;
  let errors = 0;
  let pending = 0;
  const files = new Set<string>();

  for (const call of calls) {
    if (call.status === "error") errors += 1;
    else if (call.status === "pending") pending += 1;
    if (call.durationMs !== undefined && Number.isFinite(call.durationMs)) {
      totalMs += call.durationMs;
      hasDuration = true;
    }
    for (const change of call.changes ?? []) {
      files.add(change.path);
      if (change.added !== undefined) {
        added += change.added;
        hasDiff = true;
      }
      if (change.removed !== undefined) {
        removed += change.removed;
        hasDiff = true;
      }
    }
  }

  return {
    errors,
    pending,
    fileCount: files.size,
    added,
    removed,
    hasDiff,
    duration: hasDuration ? formatDuration(totalMs) : undefined,
  };
}

function statusDotClass(status: ToolExecutionItem["status"]): string {
  if (status === "error") return "bg-danger";
  if (status === "pending") return "bg-foreground animate-pulse motion-reduce:animate-none";
  return "bg-muted-foreground";
}

function DiffHunkView(props: { hunk: DiffHunk }) {
  return (
    <View class="gap-0">
      <View class="bg-surface-soft px-2.5 py-1">
        <Text class={`${textClasses.stat} text-dim-foreground`}>
          {`@@ -${props.hunk.oldStart},${props.hunk.oldLines} +${props.hunk.newStart},${props.hunk.newLines} @@`}
        </Text>
      </View>
      {props.hunk.lines.map((line) => {
        const isInsert = line.op === "insert";
        const isDelete = line.op === "delete";
        const prefix = isInsert ? "+ " : isDelete ? "- " : "  ";
        const rowClass = isInsert
          ? "bg-success-soft text-success-foreground"
          : isDelete
            ? "bg-danger-soft text-danger-foreground"
            : "text-muted-foreground";
        return (
          <View class={`px-2.5 py-0 ${isInsert ? "bg-success-soft" : isDelete ? "bg-danger-soft" : ""}`}>
            <Text class={`font-mono text-[12px] leading-5 selection:bg-selection ${rowClass}`}>
              {prefix + line.text.replace(/\r?\n$/, "")}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

function FileChangeEvidence(props: { change: ToolChangeItem }) {
  const hunks = () => props.change.patch?.hunks ?? [];
  const omitted = () => props.change.patch?.omittedLines ?? 0;
  return (
    <View class="gap-1.5">
      <BaseButton
        onPress={() => {
          selectedDiffPath.set(props.change.path);
          openReview("changes");
        }}
        accessibilityLabel={ariaOpenDiffFor(props.change.path)}
        class={`w-full flex-row items-center justify-between gap-2 rounded-(--radius) px-1.5 py-1 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
        style={{ minHeight: horizontalSizeClass() === "regular" ? 32 : 36 }}
      >
        <View class="min-w-0 flex-1 flex-row items-center gap-2">
          <Badge
            tone={props.change.kind === "deleted" ? "danger" : props.change.kind === "created" ? "success" : "neutral"}
            label={fileChangeKindLabelZh(props.change.kind)}
          />
          <Text
            class="min-w-0 flex-1 font-mono text-[12px] leading-4 text-foreground"
            style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
          >
            {compactPath(props.change.path, 56)}
          </Text>
        </View>
        <If when={props.change.added !== undefined || props.change.removed !== undefined}>
          <View class="flex-row items-center gap-1.5">
            <If when={props.change.added !== undefined}>
              <Text class={`${textClasses.stat} text-success-foreground`}>+{props.change.added}</Text>
            </If>
            <If when={props.change.removed !== undefined}>
              <Text class={`${textClasses.stat} text-danger-foreground`}>-{props.change.removed}</Text>
            </If>
          </View>
        </If>
      </BaseButton>

      <If when={hunks().length > 0}>
        <View class="overflow-hidden rounded-(--radius-lg) border border-code-border bg-code">
          <Scroll style={{ maxHeight: 240 }}>
            <View>
              {hunks().map((hunk) => <DiffHunkView hunk={hunk} />)}
              <If when={omitted() > 0}>
                <View class="bg-surface-soft px-2.5 py-1">
                  <Text class={`${textClasses.stat} text-dim-foreground`}>
                    … 省略 {omitted()} 行
                  </Text>
                </View>
              </If>
            </View>
          </Scroll>
        </View>
      </If>
    </View>
  );
}

function CommandEvidence(props: { call: ToolExecutionItem; isRegular: boolean }) {
  const result = () => props.call.commandResult;
  const statusLine = () => {
    const res = result();
    if (!res) return "";
    const parts: string[] = [];
    if (res.exitCode !== null) parts.push(`退出 ${res.exitCode}`);
    else if (res.signal) parts.push(`信号 ${res.signal}`);
    if (res.timedOut) parts.push("已超时");
    if (res.spawnFailed) parts.push("启动失败");
    if (res.previewTruncated) parts.push("已截断");
    return parts.join(" · ");
  };
  return (
    <View class="gap-2">
      <If when={props.call.command !== undefined && props.call.command.length > 0}>
        <View class="group gap-1 rounded-(--radius) border border-code-border bg-code px-2.5 py-1.5">
          <View class="flex-row items-center justify-between gap-2">
            <View selectable class="min-w-0 flex-1">
              <Text class="font-mono text-[12px] leading-5 text-foreground selection:bg-selection">
                $ {props.call.command}
              </Text>
            </View>
            <View class={`min-h-6 ${props.isRegular ? intentRevealClass : ""}`}>
              <CopyButton text={props.call.command ?? ""} accessibilityLabel={ARIA_LABELS.copyCommand} />
            </View>
          </View>
          <If when={props.call.cwd !== undefined && props.call.cwd.length > 0}>
            <Text class="font-mono text-[12px] leading-4 text-dim-foreground">
              工作目录: {compactPath(props.call.cwd ?? "", 60)}
            </Text>
          </If>
        </View>
      </If>

      <If when={result() !== undefined && result()!.stdout.length > 0}>
        <View class="group gap-1">
          <View class="flex-row items-center justify-between gap-2">
            <Text class={textClasses.label}>标准输出</Text>
            <View class={`min-h-6 ${props.isRegular ? intentRevealClass : ""}`}>
              <CopyButton text={result()!.stdout} accessibilityLabel={ARIA_LABELS.copyStdout} />
            </View>
          </View>
          <View class="overflow-hidden rounded-(--radius) border border-code-border bg-code">
            <Scroll style={{ maxHeight: 240 }} contentClass="px-2.5 py-1.5">
              <View selectable>
                <Text class="font-mono text-[12px] leading-5 text-code-foreground selection:bg-selection">
                  {result()!.stdout}
                </Text>
              </View>
            </Scroll>
          </View>
        </View>
      </If>

      <If when={result() !== undefined && result()!.stderr.length > 0}>
        <View class="group gap-1">
          <View class="flex-row items-center justify-between gap-2">
            <Text class="text-[12px] font-medium leading-4 text-danger-foreground">标准错误</Text>
            <View class={`min-h-6 ${props.isRegular ? intentRevealClass : ""}`}>
              <CopyButton text={result()!.stderr} accessibilityLabel={ARIA_LABELS.copyStderr} />
            </View>
          </View>
          <View class="overflow-hidden rounded-(--radius) border border-danger-border bg-danger-soft">
            <Scroll style={{ maxHeight: 240 }} contentClass="px-2.5 py-1.5">
              <View selectable>
                <Text class="font-mono text-[12px] leading-5 text-danger-foreground selection:bg-selection">
                  {result()!.stderr}
                </Text>
              </View>
            </Scroll>
          </View>
        </View>
      </If>

      <If when={statusLine().length > 0 || isFailedCommandTool(props.call)}>
        <View class="flex-row flex-wrap items-center justify-between gap-2 pt-0.5">
          <If when={statusLine().length > 0} else={<View />}>
            <Text class={`${textClasses.stat} text-dim-foreground`}>{statusLine()}</Text>
          </If>
          <If when={isFailedCommandTool(props.call)}>
            <Button
              variant="secondary"
              size="xs"
              icon="terminal"
              label="在终端复现"
              accessibilityLabel={ARIA_LABELS.reproCommandInTerminal}
              onPress={() => {
                const cmd = props.call.command;
                if (cmd) void runCommandInSplitTerminal(cmd, { cwd: props.call.cwd });
              }}
            />
          </If>
        </View>
      </If>
    </View>
  );
}

function ToolRow(props: { call: ToolExecutionItem; indented?: boolean; forceOpen?: boolean }) {
  const manualExpanded = signal(false);
  const expanded = () => manualExpanded() || props.forceOpen === true;
  const isError = () => props.call.status === "error";
  const isRegular = () => horizontalSizeClass() === "regular";
  const hasCommandEvidence = () =>
    (props.call.command !== undefined && props.call.command.length > 0) ||
    props.call.commandResult !== undefined;
  const hasChanges = () => (props.call.changes?.length ?? 0) > 0;
  const hasArguments = () =>
    props.call.argumentsPretty !== undefined || props.call.argumentsRaw !== undefined;
  const hasDetails = () =>
    hasCommandEvidence() ||
    hasChanges() ||
    hasArguments() ||
    props.call.output !== undefined;
  const duration = () => formatDuration(props.call.durationMs);
  const totals = () => diffSummary(props.call.changes);
  const exitCode = () => props.call.commandResult?.exitCode;
  const showGenericInput = () =>
    hasArguments() && !hasCommandEvidence();
  const formattedArguments = () =>
    expanded() ? formatToolArgumentsPretty(props.call) : undefined;
  const showGenericOutput = () =>
    props.call.output !== undefined && props.call.commandResult === undefined;
  const fileTarget = () => extractToolFileTarget(props.call);
  const rowMinHeight = () => (isRegular() ? 32 : 36);
  const openFileTarget = (target: ToolFileTarget) => {
    if (target.openTab === "changes") {
      selectedDiffPath.set(target.path);
      openReview("changes");
      return;
    }
    void openWorkspaceFileAtLine(target.path, target.line);
  };

  return (
    <View>
      <Collapsible
        open={expanded()}
        reveal
        content={(
          <If when={hasDetails()}>
            <View class="mb-2 ml-4 mr-2.5 gap-2 border-l-2 border-border-subtle pl-3 pt-1">
              <If when={hasCommandEvidence()}>
                <CommandEvidence call={props.call} isRegular={isRegular()} />
              </If>

              <If when={hasChanges()}>
                <View class="gap-1.5">
                  <Each of={props.call.changes ?? []} key={(change) => change.path}>
                    {(change) => <FileChangeEvidence change={change()} />}
                  </Each>
                </View>
              </If>

              <If when={expanded() && showGenericInput()}>
                <View class="group gap-1">
                  <View class="flex-row items-center justify-between gap-2">
                    <Text class={textClasses.label}>输入参数</Text>
                    <View class={`min-h-6 ${isRegular() ? intentRevealClass : ""}`}>
                      <CopyButton text={formattedArguments() ?? ""} accessibilityLabel={ariaCopyToolInput(props.call.label)} />
                    </View>
                  </View>
                  <View class="overflow-hidden rounded-(--radius) border border-code-border bg-code">
                    <Scroll style={{ maxHeight: 240 }} contentClass="px-2.5 py-1.5">
                      <View selectable>
                        <Text class="font-mono text-[12px] leading-5 text-muted-foreground selection:bg-selection">
                          {formattedArguments()}
                        </Text>
                      </View>
                    </Scroll>
                  </View>
                </View>
              </If>

              <If when={showGenericOutput()}>
                <View class="group gap-1">
                  <View class="flex-row items-center justify-between gap-2">
                    <Text class={`text-[12px] font-medium leading-4 ${isError() ? "text-danger-foreground" : "text-muted-foreground"}`}>
                      {isError() ? "错误信息" : "输出结果"}
                    </Text>
                    <View class={`min-h-6 ${isRegular() ? intentRevealClass : ""}`}>
                      <CopyButton text={props.call.output ?? ""} accessibilityLabel={ariaCopyToolOutput(props.call.label)} />
                    </View>
                  </View>
                  <View
                    class={`overflow-hidden rounded-(--radius) border ${
                      isError() ? "border-danger-border bg-danger-soft" : "border-code-border bg-code"
                    }`}
                  >
                    <Scroll style={{ maxHeight: 240 }} contentClass="px-2.5 py-1.5">
                      <View selectable>
                        <Text class={`font-mono text-[12px] leading-5 selection:bg-selection ${isError() ? "text-danger-foreground" : "text-code-foreground"}`}>
                          {props.call.output}
                        </Text>
                      </View>
                    </Scroll>
                  </View>
                </View>
              </If>
            </View>
          </If>
        )}
      >
        <If
          when={fileTarget() !== undefined}
          else={(
            <BaseButton
              selected={expanded()}
              disabled={!hasDetails()}
              onPress={() => manualExpanded.update((value) => !value)}
              accessibilityLabel={`展开或收起 ${props.call.label} 详情`}
              class={`w-full flex-row items-center gap-2 ${props.indented ? "rounded-(--radius) px-2.5" : "px-3"} py-1.5 ${motionClasses.color} ${focusRingClass} ${
                isError() ? "enabled:hover:bg-danger-soft/60" : "enabled:hover:bg-surface-hover"
              }`}
              style={{ minHeight: rowMinHeight() }}
            >
              <View class={`size-1.5 shrink-0 rounded-full ${statusDotClass(props.call.status)}`} />
              <Icon name={props.call.icon} size="xs" tone={isError() ? "danger" : "muted"} />
              <Text class={`text-[12px] font-medium leading-4 ${isError() ? "text-danger-foreground" : "text-foreground"}`}>
                {props.call.label}
              </Text>
              <Text
                class="min-w-0 flex-1 font-mono text-[12px] leading-4 text-muted-foreground"
                style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
              >
                {props.call.summary}
              </Text>
              <If when={totals() !== undefined}>
                <View class="flex-row items-center gap-1.5">
                  <Text class={`${textClasses.stat} text-foreground`}>+{totals()?.added ?? 0}</Text>
                  <Text class={`${textClasses.stat} text-danger-foreground`}>-{totals()?.removed ?? 0}</Text>
                </View>
              </If>
              <If when={exitCode() !== undefined && exitCode() !== null && exitCode() !== 0}>
                <Badge tone="danger" label={`退出 ${exitCode()}`} />
              </If>
              <If when={duration() !== undefined}>
                <Text class={`${textClasses.stat} text-dim-foreground`}>{duration()}</Text>
              </If>
              <If when={hasDetails()}>
                <Icon name={expanded() ? "chevron-down" : "chevron-right"} size="xs" tone="muted" />
              </If>
            </BaseButton>
          )}
        >
          <View
            class={`w-full flex-row items-center gap-1 ${props.indented ? "rounded-(--radius) px-1.5" : "px-2"} ${motionClasses.color} ${
              isError() ? "hover:bg-danger-soft/60" : "hover:bg-surface-hover"
            }`}
            style={{ minHeight: rowMinHeight() }}
          >
            <BaseButton
              selected={expanded()}
              disabled={!hasDetails()}
              onPress={() => manualExpanded.update((value) => !value)}
              accessibilityLabel={`展开或收起 ${props.call.label} 详情`}
              class={`shrink-0 flex-row items-center gap-2 rounded-(--radius-sm) px-1 py-1 ${focusRingClass}`}
              style={{ minHeight: rowMinHeight() }}
            >
              <View class={`size-1.5 shrink-0 rounded-full ${statusDotClass(props.call.status)}`} />
              <Icon name={props.call.icon} size="xs" tone={isError() ? "danger" : "muted"} />
              <Text class={`text-[12px] font-medium leading-4 ${isError() ? "text-danger-foreground" : "text-foreground"}`}>
                {props.call.label}
              </Text>
            </BaseButton>
            <BaseButton
              onPress={() => {
                const target = fileTarget();
                if (target) openFileTarget(target);
              }}
              accessibilityLabel={
                fileTarget()?.openTab === "changes"
                  ? ariaOpenDiffFor(fileTarget()!.path)
                  : ariaOpenFileAtLine(fileTarget()?.path ?? props.call.summary, fileTarget()?.line)
              }
              tooltip={
                fileTarget()?.openTab === "changes"
                  ? `查看差异：${fileTarget()!.path}`
                  : `在文件预览中打开：${fileTarget()?.path ?? props.call.summary}`
              }
              class={`min-w-0 flex-1 flex-row items-center gap-1 rounded-(--radius-sm) px-1.5 py-1 hover:bg-surface-pressed/60 ${motionClasses.color} ${focusRingClass}`}
              style={{ minHeight: rowMinHeight() }}
            >
              <Text
                class="min-w-0 flex-1 font-mono text-[12px] leading-4 text-foreground underline decoration-border-strong"
                style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
              >
                {props.call.summary || compactPath(fileTarget()?.path ?? "", 56)}
              </Text>
            </BaseButton>
            <BaseButton
              selected={expanded()}
              disabled={!hasDetails()}
              onPress={() => manualExpanded.update((value) => !value)}
              accessibilityLabel={`展开或收起 ${props.call.label} 详情`}
              class={`shrink-0 flex-row items-center gap-2 rounded-(--radius-sm) px-1 py-1 ${focusRingClass}`}
              style={{ minHeight: rowMinHeight() }}
            >
              <If when={totals() !== undefined}>
                <View class="flex-row items-center gap-1.5">
                  <Text class={`${textClasses.stat} text-foreground`}>+{totals()?.added ?? 0}</Text>
                  <Text class={`${textClasses.stat} text-danger-foreground`}>-{totals()?.removed ?? 0}</Text>
                </View>
              </If>
              <If when={exitCode() !== undefined && exitCode() !== null && exitCode() !== 0}>
                <Badge tone="danger" label={`退出 ${exitCode()}`} />
              </If>
              <If when={duration() !== undefined}>
                <Text class={`${textClasses.stat} text-dim-foreground`}>{duration()}</Text>
              </If>
              <If when={hasDetails()}>
                <Icon name={expanded() ? "chevron-down" : "chevron-right"} size="xs" tone="muted" />
              </If>
            </BaseButton>
          </View>
        </If>
      </Collapsible>
    </View>
  );
}

export function ToolGroupRow(props: {
  item: ToolGroupTranscriptItem;
  embedded?: boolean;
  forceOpen?: boolean;
  matchedCallIds?: readonly string[];
}) {
  const isSingle = () => props.item.calls.length === 1;
  const stats = () => groupSummary(props.item.calls);
  const groupOpen = signal(
    props.item.calls.some((call) => call.status === "pending" || call.status === "error"),
  );
  const isGroupOpen = () => groupOpen() || props.forceOpen === true;
  const dotClass = () => stats().errors > 0
    ? "bg-danger"
    : stats().pending > 0
      ? "bg-foreground animate-pulse motion-reduce:animate-none"
      : "bg-muted-foreground";

  return (
    <View
      class={props.embedded
        ? `overflow-hidden ${motionClasses.color} bg-transparent`
        : `overflow-hidden rounded-(--radius-xl) border bg-surface-soft/50 ${motionClasses.color} ${
            stats().errors > 0
              ? "border-danger-border"
              : stats().pending > 0
                ? "border-border-strong"
                : "border-border-subtle/70"
          }`}
    >
      <If
        when={!isSingle()}
        else={(
          <ToolRow
            call={props.item.calls[0]!}
            forceOpen={props.matchedCallIds?.includes(props.item.calls[0]!.id) === true}
          />
        )}
      >
        <Collapsible
          open={isGroupOpen()}
          reveal
          content={(
            <View class="mb-1.5 ml-4 mr-2 gap-0.5 border-l-2 border-border-subtle pl-2 pt-0.5">
              <Each of={props.item.calls} key={(call) => call.id}>
                {(call) => (
                  <ToolRow
                    call={call()}
                    indented
                    forceOpen={props.matchedCallIds?.includes(call().id) === true}
                  />
                )}
              </Each>
            </View>
          )}
        >
          <BaseButton
            selected={isGroupOpen()}
            onPress={() => groupOpen.update((value) => !value)}
            accessibilityLabel={`展开或收起 ${props.item.calls.length} 个工具步骤`}
            class={`w-full flex-row items-center justify-between gap-2 px-3 py-1.5 hover:bg-surface-hover/70 ${motionClasses.color} ${focusRingClass}`}
            style={{ minHeight: horizontalSizeClass() === "regular" ? 32 : 36 }}
          >
            <View class="min-w-0 flex-1 flex-row items-center gap-2">
              <View class={`size-1.5 shrink-0 rounded-full ${dotClass()}`} />
              <Icon name="layers" size="xs" tone="muted" />
              <Text class="text-[12px] font-medium leading-4 text-foreground tabular-nums">
                {props.item.calls.length} 个步骤
                {stats().errors > 0 ? ` · ${stats().errors} 项失败` : ""}
              </Text>
              <If when={stats().fileCount > 0}>
                <Text class="text-[12px] leading-4 text-muted-foreground tabular-nums">
                  {stats().fileCount} 个文件
                </Text>
              </If>
            </View>
            <View class="flex-row items-center gap-2">
              <If when={stats().hasDiff}>
                <View class="flex-row items-center gap-1.5">
                  <Text class={`${textClasses.stat} text-foreground`}>+{stats().added}</Text>
                  <Text class={`${textClasses.stat} text-danger-foreground`}>-{stats().removed}</Text>
                </View>
              </If>
              <If when={stats().duration !== undefined}>
                <Text class={`${textClasses.stat} text-dim-foreground`}>{stats().duration}</Text>
              </If>
              <Icon name={isGroupOpen() ? "chevron-down" : "chevron-right"} size="xs" tone="muted" />
            </View>
          </BaseButton>
        </Collapsible>
      </If>
    </View>
  );
}

export function LiveToolRow() {
  const run = () => activeRun();
  const toolName = () => run().currentTool ?? "tool";
  const descriptor = () => describeTool(toolName());
  const previewBadge = () => {
    const stats = run().toolPreviewStats;
    if (!stats) return undefined;
    if (stats.linesAdded !== undefined || stats.linesRemoved !== undefined) {
      return `+${stats.linesAdded ?? 0} -${stats.linesRemoved ?? 0}`;
    }
    if (stats.argsChars !== undefined && stats.argsChars > 0) {
      return `${stats.argsChars} 字符`;
    }
    return undefined;
  };
  const isPreparing = () => run().toolPreviewStats !== undefined;
  return (
    <View
      class={`flex-row items-center gap-2 rounded-(--radius-lg) border border-border-subtle/70 bg-surface-soft/50 px-3 py-1.5 ${motionClasses.color}`}
      style={{ minHeight: horizontalSizeClass() === "regular" ? 32 : 36 }}
    >
      <View class="size-1.5 shrink-0 rounded-full bg-foreground animate-pulse motion-reduce:animate-none" />
      <Icon name={descriptor().icon} size="xs" tone="muted" />
      <Text class="text-[12px] font-medium leading-4 text-foreground">{descriptor().label}</Text>
      <Text
        class="min-w-0 flex-1 font-mono text-[12px] leading-4 text-muted-foreground"
        style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
      >
        {run().currentToolTarget ?? (isPreparing() ? "准备中…" : "执行中…")}
      </Text>
      <If when={previewBadge() !== undefined}>
        <Text class={`${textClasses.stat} text-dim-foreground`}>{previewBadge()}</Text>
      </If>
    </View>
  );
}
