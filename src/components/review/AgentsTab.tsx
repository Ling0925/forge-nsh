import { effect, horizontalSizeClass, Scroll, signal, Text, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import {
  ARIA_LABELS,
  ariaKillPane,
  ariaOpenParentThread,
  ariaOpenSubAgent,
  ptyReasonLabelZh,
  workItemStatusLabelZh,
} from "../../copy";
import { attentionDotClass } from "../../fleet";
import { clampText, compactPath, formatTime, shortId, statusLabel } from "../../format";
import { attachHerdrTerminal, herdrAvailable, herdrTerminals, integrationsBusy, refreshHerdr } from "../../integrations";
import { closePane, focusPane, isPaneBusy, panesForThread, ptyBusy, restartPaneById, settlePaneById, spawnThreadPane } from "../../pty-store";
import {
  activeAdvisorRequests,
  activeSessionId,
  activeSnapshot,
  activeThreadMeta,
  attentionFor,
  childSessionsForActive,
  liveSubAgentsForActive,
  resumeWorkItem,
  selectSession,
  sendDirectPrompt,
  sessions,
  stopWorkItem,
  superAgentBusy,
  workItems,
  workspace,
} from "../../store";
import { focusRingClass, motionClasses, textClasses } from "../../theme";
import { Badge, Button, Icon, Input } from "../../ui";
import { InlineConfirm } from "../../ui/inline-confirm";

export function AgentsTab() {
  const advisorDrafts = signal<Record<string, string>>({});
  const confirmClosePaneId = signal<string | undefined>();
  effect(() => {
    void refreshHerdr();
  });
  effect(() => {
    activeSessionId();
    confirmClosePaneId.set(undefined);
  });

  const draftFor = (reqId: string) => advisorDrafts()[reqId] ?? "";
  const setDraftFor = (reqId: string, value: string) => {
    advisorDrafts.set({ ...advisorDrafts(), [reqId]: value });
  };

  const replyAdvisor = async (reqId: string, question: string, answer: string) => {
    const trimmed = answer.trim();
    if (!trimmed) return;
    const sent = await sendDirectPrompt(`针对问题“${question}”的回复：${trimmed}`);
    if (sent) {
      const next = { ...advisorDrafts() };
      delete next[reqId];
      advisorDrafts.set(next);
    }
  };
  const parentSession = () => {
    const pid = activeSnapshot()?.parentSessionId;
    return pid ? sessions().find((s) => s.id === pid) : undefined;
  };
  const children = () => childSessionsForActive();
  const liveAgents = () => liveSubAgentsForActive();
  const advisors = () => activeAdvisorRequests();
  const worktree = () => activeSnapshot()?.agentWorktree;
  const meta = () => activeThreadMeta();

  const liveById = () => {
    const map = new Map<string, (typeof liveAgents extends () => readonly (infer T)[] ? T : never)>();
    for (const item of liveAgents()) map.set(item.childSessionId, item);
    return map;
  };

  const isRegular = () => horizontalSizeClass() === "regular";

  return (
    <Scroll class="min-h-0 flex-1" contentClass="gap-5 px-4 py-4">
      <If when={parentSession() !== undefined}>
        <View class="gap-2">
          <Text class="text-[12px] font-semibold leading-4 text-muted-foreground">父线程</Text>
          <BaseButton
            onPress={() => void selectSession(parentSession()!.id)}
            accessibilityLabel={ariaOpenParentThread(parentSession()!.title)}
            class={`w-full flex-row items-center justify-between gap-2 rounded-(--radius) border border-border-subtle bg-surface-soft px-3 py-2 ${
              isRegular() ? "min-h-8" : "min-h-9"
            } hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
          >
            <View class="min-w-0 flex-1 flex-row items-center gap-2">
              <Icon name="arrow-left" size="xs" tone="muted" />
              <Text class="min-w-0 flex-1 text-[13px] font-medium leading-5 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                {parentSession()!.title}
              </Text>
            </View>
            <Badge label={statusLabel(parentSession()!.status)} />
          </BaseButton>
        </View>
      </If>

      <If when={worktree() !== undefined || meta()?.isolation === "worktree"}>
        <View class="gap-1.5">
          <Text class="text-[12px] font-semibold leading-4 text-muted-foreground">工作树</Text>
          <Text class="font-mono text-[12px] leading-4 text-foreground tabular-nums">
            {compactPath(meta()?.worktreePath || worktree()?.worktree || "—", 38)}
          </Text>
          <Text class="font-mono text-[12px] leading-4 text-muted-foreground tabular-nums">
            {meta()?.branch ? `${meta()!.branch} · ` : ""}
            基线 {shortId(meta()?.baseRevision || worktree()?.baseRevision, 10)}
          </Text>
        </View>
      </If>

      <If when={advisors().length > 0}>
        <View class="gap-2">
          <Text class="text-[12px] font-semibold leading-4 text-foreground tabular-nums">
            待确认问题 ({advisors().length})
          </Text>
          <Each of={advisors()} key={(req) => req.id}>
            {(req) => (
              <View class="gap-2 rounded-(--radius-lg) border border-border-subtle bg-warning-soft p-3">
                <Text class="text-[13px] font-semibold leading-5 text-foreground">
                  {req().question}
                </Text>
                <If when={Boolean(req().context)}>
                  <Text class="text-[12px] leading-4 text-muted-foreground">
                    {clampText(req().context ?? "", 280)}
                  </Text>
                </If>
                <If when={Boolean(req().recommendation)}>
                  <View class="flex-row flex-wrap items-center justify-between gap-2 pt-0.5">
                    <Text class="min-w-0 flex-1 text-[12px] font-medium leading-4 text-foreground">
                      建议方案：{req().recommendation}
                    </Text>
                    <Button
                      variant="secondary"
                      size="xs"
                      label="采用建议"
                      onPress={() => void replyAdvisor(req().id, req().question, req().recommendation ?? "")}
                    />
                  </View>
                </If>
                <View class="flex-row items-center gap-2 pt-0.5">
                  <Input
                    value={draftFor(req().id)}
                    onChange={(e) => setDraftFor(req().id, e.value)}
                    onSubmit={() => void replyAdvisor(req().id, req().question, draftFor(req().id))}
                    placeholder="回复子代理问题…"
                    accessibilityLabel="回复子代理问题"
                    class="min-w-0 flex-1"
                  />
                  <Button
                    variant="primary"
                    size="xs"
                    label="发送"
                    disabled={!draftFor(req().id).trim()}
                    onPress={() => void replyAdvisor(req().id, req().question, draftFor(req().id))}
                  />
                </View>
              </View>
            )}
          </Each>
        </View>
      </If>

      <View class="gap-2">
        <View class="flex-row items-center justify-between gap-2">
          <Text class="text-[12px] font-semibold leading-4 text-foreground tabular-nums">
            终端与 CLI 窗格 ({panesForThread(activeSessionId()).length})
          </Text>
          <Button
            variant="ghost"
            size="xs"
            icon="plus"
            label="终端"
            onPress={() => {
              const cwd = activeSnapshot()?.workspace || meta()?.worktreePath || meta()?.workspace || workspace();
              void spawnThreadPane({
                threadId: activeSessionId(),
                workspace: meta()?.repoRoot || cwd,
                cwd,
                preset: "shell",
                openMode: "split",
              });
            }}
          />
        </View>
        <If
          when={panesForThread(activeSessionId()).length > 0}
          else={<Text class={textClasses.secondary}>暂无关联的持久化终端</Text>}
        >
          <View class="gap-2">
            <Each of={panesForThread(activeSessionId())} key={(p) => p.id}>
              {(pane) => (
                <View class="gap-1.5 rounded-(--radius-lg) border border-border-subtle bg-surface-soft px-3 py-2.5">
                  <View class="flex-row flex-wrap items-center justify-between gap-2">
                    <BaseButton
                      onPress={() => focusPane(pane().id, "split")}
                      class={`min-w-0 flex-1 flex-row items-center gap-2 rounded-(--radius) px-1.5 py-1 ${
                        horizontalSizeClass() === "regular" ? "min-h-8" : "min-h-9"
                      } hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
                    >
                      <View class={`size-1.5 shrink-0 rounded-full ${attentionDotClass(pane().state)}`} />
                      <Text class="min-w-0 flex-1 text-[13px] font-semibold leading-5 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                        {pane().title}
                      </Text>
                    </BaseButton>
                    <View class="flex-row flex-wrap items-center gap-1">
                      <If when={pane().exited === true}>
                        <Button
                          variant="ghost"
                          size="xs"
                          label="重启"
                          disabled={ptyBusy()}
                          onPress={() => void restartPaneById(pane().id)}
                        />
                      </If>
                      <If when={pane().state === "done" || pane().state === "blocked"}>
                        <Button
                          variant="ghost"
                          size="xs"
                          label="已处理"
                          onPress={() => void settlePaneById(pane().id)}
                        />
                      </If>
                      <InlineConfirm
                        armed={confirmClosePaneId() === pane().id}
                        onArmedChange={(armed) => confirmClosePaneId.set(armed ? pane().id : undefined)}
                        variant="ghost"
                        size="icon"
                        confirmSize="xs"
                        confirmLabel="确认关闭"
                        busy={isPaneBusy(pane().id)}
                        disabled={isPaneBusy(pane().id)}
                        accessibilityLabel={ariaKillPane(pane().title)}
                        triggerChildren={<Icon name="close" size="xs" tone="muted" />}
                        onConfirm={() => void closePane(pane().id)}
                      />
                    </View>
                  </View>
                  <Text class="font-mono text-[12px] leading-4 text-muted-foreground tabular-nums" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                    {ptyReasonLabelZh(pane().reason)} · {pane().cols}×{pane().rows}
                  </Text>
                </View>
              )}
            </Each>
          </View>
        </If>
      </View>

      <View class="gap-2">
        <Text class="text-[12px] font-semibold leading-4 text-foreground tabular-nums">
          子代理 ({children().length})
        </Text>
        <If
          when={children().length > 0 || liveAgents().length > 0}
          else={(
            <Text class={textClasses.secondary}>当前线程暂未派生子代理</Text>
          )}
        >
          <View class="gap-2">
            <Each of={children()} key={(child) => child.id}>
              {(child) => {
                const live = () => liveById().get(child().id);
                const att = () => attentionFor(child());
                return (
                  <BaseButton
                    onPress={() => void selectSession(child().id)}
                    accessibilityLabel={ariaOpenSubAgent(child().agentProfileName || child().title)}
                    class={`w-full gap-1.5 rounded-(--radius-lg) border border-border-subtle bg-surface-soft px-3 py-2.5 text-left ${
                      isRegular() ? "min-h-8" : "min-h-9"
                    } hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
                  >
                    <View class="flex-row items-center justify-between gap-2">
                      <View class="min-w-0 flex-1 flex-row items-center gap-2">
                        <View class={`size-1.5 shrink-0 rounded-full ${attentionDotClass(att().state)}`} />
                        <Text class="min-w-0 flex-1 text-[13px] font-semibold leading-5 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                          {child().agentProfileName || child().title}
                        </Text>
                      </View>
                      <Text class={`${textClasses.secondary} tabular-nums`}>{formatTime(child().updatedAt)}</Text>
                    </View>
                    <Text class="font-mono text-[12px] leading-4 text-muted-foreground tabular-nums" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                      {live()?.currentTool || live()?.summary || `${statusLabel(child().status)} · ${child().model}`}
                    </Text>
                  </BaseButton>
                );
              }}
            </Each>
          </View>
        </If>
      </View>

      <If when={herdrAvailable() && herdrTerminals().length > 0}>
        <View class="gap-2">
          <View class="flex-row items-center justify-between gap-2">
            <Text class="text-[12px] font-semibold leading-4 text-foreground tabular-nums">
              Herdr (hc) 终端 ({herdrTerminals().length})
            </Text>
            <Button variant="ghost" size="xs" icon="refresh" onPress={() => void refreshHerdr()} accessibilityLabel={ARIA_LABELS.refreshHerdr} />
          </View>
          <View class="gap-2">
            <Each of={herdrTerminals()} key={(t) => t.id}>
              {(term) => (
                <View class="flex-row items-center justify-between gap-2 rounded-(--radius-lg) border border-border-subtle bg-surface-soft px-3 py-2.5">
                  <View class="min-w-0 flex-1 gap-0.5">
                    <Text class="font-mono text-[12px] font-semibold leading-4 text-foreground tabular-nums" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                      {term().id} · {term().name}
                    </Text>
                    <Text class="font-mono text-[12px] leading-4 text-muted-foreground tabular-nums" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                      {term().machine === "local" ? "本机" : term().machine} · {term().state === "live" ? "在线" : term().state === "exited" ? "已退出" : term().state}
                    </Text>
                  </View>
                  <Button
                    variant="secondary"
                    size="xs"
                    label="连接"
                    disabled={integrationsBusy()}
                    onPress={() => void attachHerdrTerminal(term().id)}
                  />
                </View>
              )}
            </Each>
          </View>
        </View>
      </If>

      <If when={workItems().length > 0}>
        <View class="gap-2">
          <Text class="text-[12px] font-semibold leading-4 text-foreground tabular-nums">
            超级代理任务 ({workItems().length})
          </Text>
          <View class="gap-2">
            <Each of={workItems()} key={(w) => w.id}>
              {(item) => (
                <View class="gap-2 rounded-(--radius-lg) border border-border-subtle bg-surface-soft p-3">
                  <View class="flex-row items-center justify-between gap-2">
                    <Text class="min-w-0 flex-1 text-[13px] font-semibold leading-5 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                      {item().title}
                    </Text>
                    <Badge
                      tone={item().status === "blocked" || item().status === "failed" ? "warning" : item().status === "running" ? "primary" : "neutral"}
                      label={workItemStatusLabelZh(item().status)}
                    />
                  </View>
                  <If when={Boolean(item().progress)}>
                    <Text class="text-[12px] leading-4 text-muted-foreground" style={{ numberOfLines: 2 }}>
                      {item().progress}
                    </Text>
                  </If>
                  <View class="flex-row items-center justify-end gap-1.5">
                    <If when={item().workerSessionId !== null}>
                      <Button
                        variant="ghost"
                        size="xs"
                        label="打开执行线程"
                        onPress={() => {
                          const sid = item().workerSessionId;
                          if (sid) void selectSession(sid);
                        }}
                      />
                    </If>
                    <If when={item().status === "running" || item().status === "queued"}>
                      <Button
                        variant="outline"
                        size="xs"
                        label="停止"
                        disabled={superAgentBusy()}
                        onPress={() => void stopWorkItem(item().id)}
                      />
                    </If>
                    <If when={item().status === "stopped" || item().status === "blocked"}>
                      <Button
                        variant="secondary"
                        size="xs"
                        label="恢复"
                        disabled={superAgentBusy()}
                        onPress={() => void resumeWorkItem(item().id)}
                      />
                    </If>
                  </View>
                </View>
              )}
            </Each>
          </View>
        </View>
      </If>
    </Scroll>
  );
}
