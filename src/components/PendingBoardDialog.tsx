import { effect, horizontalSizeClass, Scroll, signal, Text, View, type ViewRef } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { ARIA_LABELS, buildAccessibleName, ptyReasonLabelZh } from "../copy";
import { attentionDotClass, workspaceDisplayName } from "../fleet";
import { errorText, oneLine } from "../format";
import { allAttentionPanes, blockedPaneForThread, focusPane, settlePaneById } from "../pty-store";
import { formatSidebarTime } from "../sidebar-model";
import {
  connectionState,
  decideOutbox,
  decideSuggestion,
  dismissAllBlockedNotices,
  focusComposer,
  inboxEntries,
  openBotSession,
  pendingBoardOpen,
  pendingOutbox,
  pendingSuggestions,
  projectById,
  selectSession,
  settleAllDone,
  settleSession,
  superAgentBusy,
  viewportHeight,
} from "../store";
import { elevatedShadow, focusRingClass, motionClasses, textClasses } from "../theme";
import { buildTriageGroups, type TriageItem } from "../triage-model";
import { Button, Heading, Icon, ModalDialog } from "../ui";

function outboxLabel(kind: string): string {
  switch (kind) {
    case "pull_request":
      return "创建 Pull Request";
    case "push":
      return "推送分支";
    case "label":
      return "更新标签";
    default:
      return "发送评论";
  }
}

export function PendingBoardDialog() {
  const isRegular = () => horizontalSizeClass() === "regular";
  const close = () => pendingBoardOpen.set(false);
  const btnHeightClass = () => (isRegular() ? "min-h-8" : "min-h-9");
  const tight = () => !isRegular() || viewportHeight() < 760;
  let closeButtonRef: ViewRef | undefined;

  const activeAction = signal<{ kind: "suggestion" | "outbox"; id: string; decision: boolean } | undefined>(undefined);
  const actionError = signal<string | undefined>(undefined);

  effect(() => {
    if (pendingBoardOpen()) {
      actionError.set(undefined);
    }
  });

  const decisionBusy = () => superAgentBusy() || activeAction() !== undefined;
  const isActionBusy = (kind: "suggestion" | "outbox", id: string, decision: boolean) => {
    const current = activeAction();
    return current?.kind === kind && current.id === id && current.decision === decision;
  };

  const handleDecideSuggestion = async (suggestionId: string, accept: boolean) => {
    if (decisionBusy()) return;
    actionError.set(undefined);
    activeAction.set({ kind: "suggestion", id: suggestionId, decision: accept });
    try {
      await decideSuggestion(suggestionId, accept);
    } catch (error) {
      actionError.set(errorText(error));
    } finally {
      activeAction.set(undefined);
    }
  };

  const handleDecideOutbox = async (outboxId: string, approve: boolean) => {
    if (decisionBusy()) return;
    actionError.set(undefined);
    activeAction.set({ kind: "outbox", id: outboxId, decision: approve });
    try {
      await decideOutbox(outboxId, approve);
    } catch (error) {
      actionError.set(errorText(error));
    } finally {
      activeAction.set(undefined);
    }
  };

  const triage = () =>
    buildTriageGroups({
      inboxEntries: inboxEntries().map((entry) => {
        const proj = projectById(entry.session.projectId);
        const subtitle = proj ? proj.name : workspaceDisplayName(entry.session.originWorkspace || entry.session.workspace);
        const blockedPane = blockedPaneForThread(entry.session.id);
        return {
          session: entry.session,
          attention: entry.attention,
          subtitle,
          blockedPaneId: blockedPane?.id,
        };
      }),
      attentionPanes: allAttentionPanes().map((pane) => ({
        id: pane.id,
        title: pane.title,
        state: pane.state,
        reason: pane.reason,
        threadId: pane.threadId,
        workspace: pane.workspace,
        cwd: pane.cwd,
        updatedAt: pane.updatedAt,
        subtitle: workspaceDisplayName(pane.cwd || pane.workspace || ""),
      })),
      pendingSuggestionCount: pendingSuggestions().length,
      pendingOutboxCount: pendingOutbox().length,
      formatPaneReason: ptyReasonLabelZh,
    });

  const jumpToItem = (item: TriageItem) => {
    close();
    if (item.sessionId) {
      void selectSession(item.sessionId);
    }
    if (item.paneId) {
      focusPane(item.paneId, item.sessionId ? "split" : "terminal");
    }
  };

  const settleItem = (item: TriageItem) => {
    if (item.kind === "session" && item.sessionId) {
      settleSession(item.sessionId);
    } else if (item.paneId) {
      void settlePaneById(item.paneId);
    }
  };

  const handleSettleAllDone = () => {
    const doneItems = triage().done;
    settleAllDone();
    for (const item of doneItems) {
      if (item.kind === "pane" && item.paneId) {
        void settlePaneById(item.paneId);
      }
    }
  };

  const handleDismissAllBlocked = () => {
    const blockedItems = triage().blocked;
    dismissAllBlockedNotices();
    for (const item of blockedItems) {
      if (item.kind === "pane" && item.dismissable && item.paneId) {
        void settlePaneById(item.paneId);
      }
    }
  };

  return (
    <ModalDialog
      open={pendingBoardOpen()}
      accessibilityLabel={ARIA_LABELS.triageBoard}
      onClose={close}
      initialFocusRef={() => closeButtonRef}
      focusScope="pending-board"
      fallbackFocus={focusComposer}
      layout={() => ({
        preferredMaxWidth: 560,
        preferredTopMargin: 48,
        preferredScrollMaxHeight: tight() ? 380 : 460,
        chromeHeight: tight() ? 124 : 148,
      })}
    >
      {(modal) => (
      <View
        class={`w-full min-w-0 overflow-hidden rounded-(--radius-2xl) border border-border bg-surface-overlay ${tight() ? "gap-3.5 p-4" : "gap-5 p-6"}`}
        style={{ boxShadow: elevatedShadow(), maxHeight: modal.cardMaxHeight }}
      >
        <View class="flex-row items-center justify-between gap-3">
          <View class="min-w-0 flex-1 flex-row items-center gap-2">
            <Icon name="kanban" size="md" tone="muted" />
            <Heading level={2} variant="heading">待处理 / 看板</Heading>
            <If when={triage().totalCount > 0}>
              <Text class="rounded-(--radius-sm) border border-border-subtle bg-surface-soft px-2 py-0.5 font-mono text-[12px] font-medium leading-4 text-muted-foreground tabular-nums">
                {triage().totalCount}
              </Text>
            </If>
          </View>
          <View class="shrink-0 flex-row items-center gap-1.5">
            <If when={triage().hasDismissableBlocked}>
              <Button
                variant="ghost"
                size="xs"
                label="全部忽略"
                class={btnHeightClass()}
                onPress={handleDismissAllBlocked}
                accessibilityLabel={buildAccessibleName("全部忽略", "清除所有可忽略的异常通知")}
              />
            </If>
            <If when={triage().done.length > 0}>
              <Button
                variant="ghost"
                size="xs"
                icon="check"
                label="全部标为已读"
                class={btnHeightClass()}
                onPress={handleSettleAllDone}
                accessibilityLabel={buildAccessibleName("全部标为已读", "标记所有待查看事项")}
              />
            </If>
            <Button
              ref={(el) => { closeButtonRef = el; }}
              variant="ghost"
              size="icon"
              class={isRegular() ? "size-8 min-h-8" : "size-9 min-h-9"}
              onPress={close}
              accessibilityLabel="关闭待处理面板"
            >
              <Icon name="close" size="sm" tone="muted" />
            </Button>
          </View>
        </View>

        <If when={actionError() !== undefined}>
          <View class="flex-row items-start justify-between gap-2 rounded-(--radius-lg) border border-danger-border bg-danger-soft/50 px-3 py-2">
            <Text class="min-w-0 flex-1 text-[13px] leading-5 text-danger-foreground" role="alert">
              {actionError()}
            </Text>
            <Button
              variant="ghost"
              size="icon"
              class="size-6 min-h-6 shrink-0"
              onPress={() => actionError.set(undefined)}
              accessibilityLabel="关闭错误提示"
            >
              <Icon name="close" size="xs" tone="danger" />
            </Button>
          </View>
        </If>

        <Scroll class="w-full min-w-0" style={{ maxHeight: modal.scrollMaxHeight }} contentClass="gap-6 pb-2">
          {/* 等待确认 (blocked) */}
          <If when={triage().blocked.length > 0}>
            <View class="gap-1.5">
              <Heading level={3} variant="section" tone="muted" class="tabular-nums">
                等待确认 ({triage().blocked.length})
              </Heading>
              <View>
                <Each of={triage().blocked} key={(item) => item.key}>
                  {(item, index) => (
                    <View
                      class={`flex-row items-center justify-between gap-3 px-2 py-3 ${
                        index() > 0 ? "border-t border-border-subtle" : ""
                      } hover:bg-surface-hover/50 ${motionClasses.color}`}
                    >
                      <BaseButton
                        onPress={() => jumpToItem(item())}
                        accessibilityLabel={`跳转处理 ${item().title}`}
                        class={`min-w-0 flex-1 gap-0.5 rounded-(--radius) text-left ${focusRingClass}`}
                      >
                        <View class="flex-row items-center gap-2">
                          <View class={`size-1.5 shrink-0 rounded-full ${attentionDotClass("blocked")}`} />
                          <Text
                            class="min-w-0 flex-1 text-[13px] font-semibold leading-5 text-foreground"
                            style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                          >
                            {item().title}
                          </Text>
                        </View>
                        <Text
                          class="pl-3.5 text-[12px] leading-4 text-muted-foreground tabular-nums"
                          style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                        >
                          {`${item().reason}${item().subtitle ? ` · ${item().subtitle}` : ""} · ${formatSidebarTime(item().updatedAt)}`}
                        </Text>
                      </BaseButton>
                      <View class="shrink-0 flex-row items-center gap-1.5">
                        <If when={item().dismissable}>
                          <Button
                            variant="ghost"
                            size="xs"
                            label="忽略"
                            class={btnHeightClass()}
                            onPress={() => settleItem(item())}
                            accessibilityLabel={`忽略 ${item().title}`}
                          />
                        </If>
                        <Button
                          variant="monochrome"
                          size="xs"
                          label="跳转处理"
                          class={btnHeightClass()}
                          onPress={() => jumpToItem(item())}
                          accessibilityLabel={`跳转处理 ${item().title}`}
                        />
                      </View>
                    </View>
                  )}
                </Each>
              </View>
            </View>
          </If>

          {/* 待查看 (done) */}
          <If when={triage().done.length > 0}>
            <View class="gap-1.5">
              <Heading level={3} variant="section" tone="muted" class="tabular-nums">
                待查看 ({triage().done.length})
              </Heading>
              <View>
                <Each of={triage().done} key={(item) => item.key}>
                  {(item, index) => (
                    <View
                      class={`flex-row items-center justify-between gap-3 px-2 py-3 ${
                        index() > 0 ? "border-t border-border-subtle" : ""
                      } hover:bg-surface-hover/50 ${motionClasses.color}`}
                    >
                      <BaseButton
                        onPress={() => jumpToItem(item())}
                        accessibilityLabel={`查看 ${item().title}`}
                        class={`min-w-0 flex-1 gap-0.5 rounded-(--radius) text-left ${focusRingClass}`}
                      >
                        <View class="flex-row items-center gap-2">
                          <View class={`size-1.5 shrink-0 rounded-full ${attentionDotClass("done")}`} />
                          <Text
                            class="min-w-0 flex-1 text-[13px] font-medium leading-5 text-foreground"
                            style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                          >
                            {item().title}
                          </Text>
                        </View>
                        <Text
                          class="pl-3.5 text-[12px] leading-4 text-muted-foreground tabular-nums"
                          style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                        >
                          {`${item().subtitle ? `${item().subtitle} · ` : ""}${formatSidebarTime(item().updatedAt)}`}
                        </Text>
                      </BaseButton>
                      <View class="shrink-0 flex-row items-center gap-1.5">
                        <Button
                          variant="secondary"
                          size="xs"
                          icon="check"
                          label="已处理"
                          class={btnHeightClass()}
                          onPress={() => settleItem(item())}
                          accessibilityLabel={`标记 ${item().title} 为已处理`}
                        />
                      </View>
                    </View>
                  )}
                </Each>
              </View>
            </View>
          </If>

          {/* 运行中 (working) */}
          <If when={triage().working.length > 0}>
            <View class="gap-1.5">
              <Heading level={3} variant="section" tone="muted" class="tabular-nums">
                运行中 ({triage().working.length})
              </Heading>
              <View>
                <Each of={triage().working} key={(item) => item.key}>
                  {(item, index) => (
                    <View
                      class={`flex-row items-center justify-between gap-3 px-2 py-3 ${
                        index() > 0 ? "border-t border-border-subtle" : ""
                      } hover:bg-surface-hover/50 ${motionClasses.color}`}
                    >
                      <BaseButton
                        onPress={() => jumpToItem(item())}
                        accessibilityLabel={`查看运行中的 ${item().title}`}
                        class={`min-w-0 flex-1 gap-0.5 rounded-(--radius) text-left ${focusRingClass}`}
                      >
                        <View class="flex-row items-center gap-2">
                          <View class={`size-1.5 shrink-0 rounded-full ${attentionDotClass("working")}`} />
                          <Text
                            class="min-w-0 flex-1 text-[13px] font-medium leading-5 text-foreground"
                            style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                          >
                            {item().title}
                          </Text>
                        </View>
                        <Text
                          class="pl-3.5 text-[12px] leading-4 text-muted-foreground"
                          style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                        >
                          {`${item().reason}${item().subtitle ? ` · ${item().subtitle}` : ""}`}
                        </Text>
                      </BaseButton>
                      <Button
                        variant="ghost"
                        size="xs"
                        label="跳转"
                        class={`shrink-0 ${btnHeightClass()} ${motionClasses.color}`}
                        onPress={() => jumpToItem(item())}
                        accessibilityLabel={`跳转到 ${item().title}`}
                      />
                    </View>
                  )}
                </Each>
              </View>
            </View>
          </If>

          {/* 建议与外发审批 */}
          <If when={pendingSuggestions().length > 0}>
            <View class="gap-1.5">
              <Heading level={3} variant="section" tone="muted" class="tabular-nums">
                超级代理建议 ({pendingSuggestions().length})
              </Heading>
              <View>
                <Each of={pendingSuggestions()} key={(item) => item.id}>
                  {(item, index) => (
                    <View class={`gap-3 px-2 py-3 ${index() > 0 ? "border-t border-border-subtle" : ""}`}>
                      <Text class="text-[14px] leading-5 text-foreground">
                        {item().brief}
                      </Text>
                      <View class="flex-row flex-wrap items-center justify-between gap-2">
                        <Text class="font-mono text-[12px] leading-4 text-dim-foreground tabular-nums">
                          {`关联线程 ${item().threadIds.length} · 触发事件 ${item().triggerIds.length}`}
                        </Text>
                        <View class="flex-row items-center gap-2">
                          <Button
                            variant="ghost"
                            size="sm"
                            label="忽略"
                            class={btnHeightClass()}
                            busy={isActionBusy("suggestion", item().id, false)}
                            disabled={decisionBusy() || connectionState() !== "online"}
                            onPress={() => void handleDecideSuggestion(item().id, false)}
                            accessibilityLabel={`忽略建议：${oneLine(item().brief, 24)}`}
                          />
                          <Button
                            variant="monochrome"
                            size="sm"
                            icon="check"
                            label="采纳"
                            class={btnHeightClass()}
                            busy={isActionBusy("suggestion", item().id, true)}
                            disabled={decisionBusy() || connectionState() !== "online"}
                            onPress={() => void handleDecideSuggestion(item().id, true)}
                            accessibilityLabel={`采纳建议：${oneLine(item().brief, 24)}`}
                          />
                        </View>
                      </View>
                    </View>
                  )}
                </Each>
              </View>
            </View>
          </If>

          <If when={pendingOutbox().length > 0}>
            <View class="gap-1.5">
              <Heading level={3} variant="section" tone="muted" class="tabular-nums">
                待审批外发操作 ({pendingOutbox().length})
              </Heading>
              <View>
                <Each of={pendingOutbox()} key={(item) => item.id}>
                  {(item, index) => (
                    <View class={`gap-3 px-2 py-3 ${index() > 0 ? "border-t border-border-subtle" : ""}`}>
                      <View class="gap-1">
                        <Text class="text-[13px] font-semibold leading-5 text-foreground">
                          {outboxLabel(item().kind)}
                        </Text>
                        <Text class="text-[13px] leading-5 text-muted-foreground">
                          {oneLine(String(item().body.title ?? item().body.text ?? item().body.branch ?? item().id), 120)}
                        </Text>
                      </View>
                      <View class="flex-row items-center justify-end gap-2">
                        <Button
                          variant="ghost"
                          size="sm"
                          label="拒绝"
                          class={btnHeightClass()}
                          busy={isActionBusy("outbox", item().id, false)}
                          disabled={decisionBusy() || connectionState() !== "online"}
                          onPress={() => void handleDecideOutbox(item().id, false)}
                          accessibilityLabel={`拒绝外发操作 ${outboxLabel(item().kind)}`}
                        />
                        <Button
                          variant="monochrome"
                          size="sm"
                          icon="check"
                          label="批准"
                          class={btnHeightClass()}
                          busy={isActionBusy("outbox", item().id, true)}
                          disabled={decisionBusy() || connectionState() !== "online"}
                          onPress={() => void handleDecideOutbox(item().id, true)}
                          accessibilityLabel={`批准外发操作 ${outboxLabel(item().kind)}`}
                        />
                      </View>
                    </View>
                  )}
                </Each>
              </View>
            </View>
          </If>

          <If when={triage().isEmpty}>
            <View class="items-start gap-4 py-3">
              <View class="flex-row items-center gap-2">
                <Icon name="check" size="sm" tone="muted" />
                <Text class={textClasses.secondary}>全部已处理，当前无待办事项</Text>
              </View>
              <View class="flex-row items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  icon="bot"
                  label="打开调度中心"
                  class={btnHeightClass()}
                  disabled={connectionState() !== "online"}
                  onPress={() => {
                    close();
                    void openBotSession();
                  }}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  label="关闭"
                  class={btnHeightClass()}
                  onPress={close}
                />
              </View>
            </View>
          </If>
        </Scroll>
      </View>
      )}
    </ModalDialog>
  );
}
