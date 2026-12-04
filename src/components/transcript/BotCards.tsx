import { signal, Text, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { attentionDotClass, workspaceDisplayName } from "../../fleet";
import { compactPath, formatTime, oneLine } from "../../format";
import { focusPane, ptyPanes } from "../../pty-store";
import {
  answerChildApproval,
  attentionFor,
  botCounts,
  botManagedSessions,
  childApprovalBusy,
  connectionState,
  isBotSessionActive,
  openReview,
  projectById,
  runFor,
  selectSession,
  sessions,
} from "../../store";
import { focusRingClass, motionClasses, textClasses } from "../../theme";
import type { BotDispatchTranscriptItem, DispatcherNoticeTranscriptItem } from "../../transcript";
import { Badge, type BadgeTone } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";

function noticeStatusTone(kind: DispatcherNoticeTranscriptItem["notice"]["kind"]): BadgeTone {
  if (kind === "approval_requested") return "warning";
  if (kind === "completed") return "success";
  if (kind === "failed" || kind === "cancelled" || kind === "interrupted") return "danger";
  return "primary";
}

function noticeKindLabel(kind: DispatcherNoticeTranscriptItem["notice"]["kind"]): string {
  switch (kind) {
    case "approval_requested":
      return "Approval needed";
    case "completed":
      return "Completed";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Cancelled";
    case "interrupted":
      return "Interrupted";
    default:
      return "Dispatched";
  }
}

function actionLabel(action: BotDispatchTranscriptItem["action"]): string {
  switch (action) {
    case "created":
      return "New session";
    case "continued":
      return "Continued";
    case "steered":
      return "Steered";
    case "queued":
      return "Queued";
    case "spawned":
      return "CLI Terminal";
  }
}

export function BotManagedStrip() {
  const expanded = signal(false);
  const managed = () => botManagedSessions();
  const counts = () => botCounts();

  return (
    <If when={isBotSessionActive() && managed().length > 0}>
      <View class="mx-auto w-full max-w-[780px] px-4 pt-2">
        <View class="rounded-(--radius-lg) border border-border-subtle bg-surface-soft px-3 py-2">
          <BaseButton
            onPress={() => expanded.update((v) => !v)}
            accessibilityLabel="Toggle managed sessions"
            class={`w-full flex-row items-center justify-between gap-2 ${focusRingClass}`}
          >
            <View class="min-w-0 flex-1 flex-row flex-wrap items-center gap-2">
              <Icon name="bot" size="xs" tone="accent" />
              <Text class="text-[12px] font-semibold leading-4 text-foreground">
                Managed sessions ({counts().total})
              </Text>
              <If when={counts().blocked > 0}>
                <Badge dot tone="warning" label={`${counts().blocked} approval`} />
              </If>
              <If when={counts().working > 0}>
                <Badge dot tone="primary" label={`${counts().working} running`} />
              </If>
              <If when={counts().done > 0 && counts().working === 0 && counts().blocked === 0}>
                <Badge tone="success" label={`${counts().done} ready`} />
              </If>
            </View>
            <Icon name={expanded() ? "chevron-down" : "chevron-right"} size="xs" tone="muted" />
          </BaseButton>
          <If when={expanded()}>
            <View class="gap-1 pt-2">
              <Each of={managed().slice(0, 12)} key={(s) => s.id}>
                {(session) => {
                  const att = () => attentionFor(session());
                  const proj = () => projectById(session().projectId);
                  return (
                    <BaseButton
                      onPress={() => void selectSession(session().id)}
                      class={`w-full flex-row items-center justify-between gap-2 rounded-(--radius) px-2 py-1.5 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
                    >
                      <View class="min-w-0 flex-1 flex-row items-center gap-2">
                        <View class={`size-2 shrink-0 rounded-full ${attentionDotClass(att().state)}`} />
                        <Text
                          class="min-w-0 flex-1 text-[12px] font-medium leading-4 text-foreground"
                          style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                        >
                          {session().title}
                        </Text>
                        <If when={proj() !== undefined}>
                          <Badge tone="primary" label={proj()!.name} />
                        </If>
                      </View>
                      <View class="shrink-0 flex-row items-center gap-1.5">
                        <Text class={textClasses.secondary}>{att().reason || session().status}</Text>
                        <Icon name="arrow-up-right" size="xs" tone="muted" />
                      </View>
                    </BaseButton>
                  );
                }}
              </Each>
            </View>
          </If>
        </View>
      </View>
    </If>
  );
}

export function BotDispatchCard(props: { item: BotDispatchTranscriptItem }) {
  const liveSession = () => sessions().find((s) => s.id === props.item.sessionId);
  const livePane = () =>
    props.item.paneId
      ? ptyPanes().find((p) => p.id === props.item.paneId)
      : ptyPanes().find((p) => p.threadId === props.item.sessionId);
  const project = () => projectById(props.item.projectId ?? liveSession()?.projectId);

  const liveAttention = () => {
    const s = liveSession();
    if (s) return attentionFor(s);
    const p = livePane();
    if (p) return { state: p.state, reason: p.reason || p.state };
    return { state: "idle" as const, reason: props.item.action };
  };

  const openTarget = () => {
    const pane = livePane();
    if (props.item.targetKind === "pty" && pane) {
      if (liveSession()) {
        void selectSession(props.item.sessionId).then(() => focusPane(pane.id, "terminal"));
      } else {
        focusPane(pane.id, "terminal");
      }
      return;
    }
    void selectSession(props.item.sessionId);
  };

  return (
    <View class={`rounded-(--radius-xl) border border-border-subtle bg-surface-soft px-3 py-2.5 ${motionClasses.color}`}>
      <View class="flex-row items-center justify-between gap-2">
        <View class="min-w-0 flex-1 flex-row flex-wrap items-center gap-1.5">
          <View class="size-6 shrink-0 items-center justify-center rounded-(--radius) border border-primary/25 bg-primary-soft">
            <Icon
              name={props.item.targetKind === "pty" ? "terminal" : "bot"}
              size="xs"
              tone="accent"
            />
          </View>
          <View class={`size-2 shrink-0 rounded-full ${attentionDotClass(liveAttention().state)}`} />
          <Text
            class="text-[12.5px] font-semibold leading-4 text-foreground"
            style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
          >
            {liveSession()?.title ?? props.item.title}
          </Text>
          <Badge tone="neutral" label={actionLabel(props.item.action)} />
          <If when={project() !== undefined}>
            <Badge tone="primary" label={project()!.name} />
          </If>
          <If when={props.item.preset !== undefined}>
            <Badge tone="primary" label={props.item.preset!} />
          </If>
        </View>
        <Button
          variant="secondary"
          size="xs"
          icon="arrow-up-right"
          label="Open"
          onPress={openTarget}
          accessibilityLabel={`Open ${props.item.title}`}
        />
      </View>
      <If when={props.item.workspace !== undefined}>
        <View class="flex-row items-center gap-1.5 pt-1.5">
          <Icon name="folder" size="xs" tone="muted" />
          <Text
            class="min-w-0 flex-1 font-mono text-[10.5px] leading-4 text-muted-foreground"
            style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
          >
            {compactPath(props.item.workspace!, 68)} · {liveAttention().reason || liveAttention().state}
          </Text>
        </View>
      </If>
    </View>
  );
}

export function DispatcherNoticeCard(props: { item: DispatcherNoticeTranscriptItem }) {
  const notice = () => props.item.notice;
  const project = () => projectById(notice().projectId);
  const liveRun = () => runFor(notice().childSessionId);

  const isApproval = () => notice().kind === "approval_requested" && notice().approval !== undefined;
  const approvalId = () => notice().approval?.id;
  const isResolved = () => {
    if (props.item.resolvedApproved !== undefined) return true;
    const aid = approvalId();
    if (!aid) return false;
    const activeApproval = liveRun().pendingApproval;
    // If the child run finished or moved on from this approval, treat it as no longer actionable.
    if (liveRun().status !== "awaiting_approval" && activeApproval?.id !== aid) {
      const liveSummary = sessions().find((s) => s.id === notice().childSessionId);
      if (liveSummary && liveSummary.status !== "awaiting_approval") return true;
    }
    return false;
  };
  const busy = () => {
    const aid = approvalId();
    return aid ? childApprovalBusy().has(aid) : false;
  };

  const openChild = () => void selectSession(notice().childSessionId);
  const openChildDiff = () => {
    void selectSession(notice().childSessionId).then(() => openReview("changes"));
  };

  return (
    <View
      class={`gap-2 rounded-(--radius-xl) border px-3 py-2.5 ${motionClasses.color} ${
        isApproval() && !isResolved()
          ? "border-warning/40 bg-warning-soft"
          : notice().kind === "failed"
            ? "border-danger/30 bg-danger-soft"
            : "border-border-subtle bg-surface-soft"
      }`}
    >
      <View class="flex-row flex-wrap items-center justify-between gap-2">
        <View class="min-w-0 flex-1 flex-row flex-wrap items-center gap-1.5">
          <View
            class={`size-6 shrink-0 items-center justify-center rounded-(--radius) border ${
              isApproval() && !isResolved()
                ? "border-warning/40 bg-background/60"
                : notice().kind === "completed"
                  ? "border-success/30 bg-success-soft"
                  : notice().kind === "failed"
                    ? "border-danger/30 bg-background/60"
                    : "border-border-subtle bg-surface-raised"
            }`}
          >
            <Icon
              name={isApproval() ? "shield" : notice().kind === "completed" ? "check" : "alert"}
              size="xs"
              tone={isApproval() ? "warning" : notice().kind === "completed" ? "success" : notice().kind === "failed" ? "danger" : "default"}
            />
          </View>
          <Text
            class="text-[12.5px] font-semibold leading-4 text-foreground"
            style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
          >
            {notice().title}
          </Text>
          <Badge tone={noticeStatusTone(notice().kind)} label={noticeKindLabel(notice().kind)} />
          <If when={project() !== undefined}>
            <Badge tone="primary" label={project()!.name} />
          </If>
          <If when={(notice().changesCount ?? 0) > 0}>
            <Badge tone="neutral" label={`${notice().changesCount} files`} />
          </If>
        </View>
        <View class="flex-row items-center gap-1.5">
          <Text class={textClasses.secondary}>{formatTime(props.item.timestamp)}</Text>
          <Button
            variant="ghost"
            size="xs"
            icon="arrow-up-right"
            label="Open"
            onPress={openChild}
          />
          <If when={!isApproval() && (notice().changesCount ?? 0) > 0}>
            <Button
              variant="secondary"
              size="xs"
              icon="git-branch"
              label="Diff"
              onPress={openChildDiff}
            />
          </If>
        </View>
      </View>

      <If when={isApproval() && notice().approval !== undefined}>
        <View class="gap-1.5">
          <Text class="text-[12px] leading-4 text-foreground">
            {notice().approval!.toolName}: {oneLine(notice().approval!.summary, 140)}
          </Text>
          <If when={Boolean(notice().approval!.command)}>
            <View class="rounded-(--radius) bg-background/80 px-2.5 py-1.5">
              <Text
                class="font-mono text-[11px] leading-4 text-foreground"
                style={{ numberOfLines: 2, textOverflow: "ellipsis" }}
              >
                {notice().approval!.command}
              </Text>
            </View>
          </If>
          <If
            when={!isResolved()}
            else={(
              <View class="flex-row items-center gap-1.5 pt-0.5">
                <Badge
                  tone={props.item.resolvedApproved === false ? "danger" : "success"}
                  label={props.item.resolvedApproved === false ? "Rejected" : "Resolved"}
                />
              </View>
            )}
          >
            <View class="flex-row items-center justify-end gap-1.5 pt-0.5">
              <Button
                variant="outline"
                size="xs"
                label="Reject"
                disabled={busy() || connectionState() !== "online"}
                onPress={() => void answerChildApproval(notice().childSessionId, notice().runId, notice().approval!.id, false)}
              />
              <Button
                variant="monochrome"
                size="xs"
                icon="check"
                label={busy() ? "Sending…" : "Approve"}
                busy={busy()}
                disabled={busy() || connectionState() !== "online"}
                onPress={() => void answerChildApproval(notice().childSessionId, notice().runId, notice().approval!.id, true)}
              />
            </View>
          </If>
        </View>
      </If>

      <If when={!isApproval() && Boolean(notice().summary)}>
        <Text
          class="text-[12px] leading-[18px] text-muted-foreground"
          style={{ numberOfLines: 4, textOverflow: "ellipsis" }}
        >
          {notice().summary}
        </Text>
      </If>

      <If when={!isApproval() && !notice().summary}>
        <Text class="font-mono text-[10.5px] leading-4 text-muted-foreground">
          {workspaceDisplayName(notice().workspace)} · {notice().status}
        </Text>
      </If>
    </View>
  );
}
