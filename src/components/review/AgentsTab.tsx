import { effect, Scroll, signal, Text, View } from "nsh";
import { Button as BaseButton, Input } from "nsh/base";
import { attentionDotClass } from "../../fleet";
import { clampText, compactPath, formatTime, shortId, statusLabel } from "../../format";
import { attachHerdrTerminal, herdrAvailable, herdrTerminals, integrationsBusy, refreshHerdr } from "../../integrations";
import { closePane, focusPane, panesForThread, ptyBusy, restartPaneById, settlePaneById, spawnThreadPane } from "../../pty-store";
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
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";

export function AgentsTab() {
  const advisorDrafts = signal<Record<string, string>>({});
  effect(() => {
    void refreshHerdr();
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

  return (
    <Scroll class="min-h-0 flex-1" contentClass="gap-4 px-3 py-3">
      <If when={parentSession() !== undefined}>
        <View class="gap-1.5">
          <Text class="text-[11px] font-semibold leading-4 text-muted-foreground">Parent thread</Text>
          <BaseButton
            onPress={() => void selectSession(parentSession()!.id)}
            accessibilityLabel={`Open parent thread ${parentSession()!.title}`}
            class={`w-full flex-row items-center justify-between gap-2 rounded-(--radius) bg-surface-soft px-2.5 py-2 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
          >
            <View class="min-w-0 flex-1 flex-row items-center gap-2">
              <Icon name="arrow-left" size="xs" tone="muted" />
              <Text class="min-w-0 flex-1 text-[12px] font-medium leading-4 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                {parentSession()!.title}
              </Text>
            </View>
            <Badge label={statusLabel(parentSession()!.status)} />
          </BaseButton>
        </View>
      </If>

      <If when={worktree() !== undefined || meta()?.isolation === "worktree"}>
        <View class="gap-1">
          <Text class="text-[11px] font-semibold leading-4 text-muted-foreground">Worktree</Text>
          <Text class="font-mono text-[11px] leading-4 text-foreground">
            {compactPath(meta()?.worktreePath || worktree()?.worktree || "—", 38)}
          </Text>
          <Text class="font-mono text-[10.5px] leading-4 text-muted-foreground">
            {meta()?.branch ? `${meta()!.branch} · ` : ""}
            base {shortId(meta()?.baseRevision || worktree()?.baseRevision, 10)}
          </Text>
        </View>
      </If>

      <If when={advisors().length > 0}>
        <View class="gap-2">
          <Text class="text-[11px] font-semibold leading-4 text-foreground">
            Pending questions ({advisors().length})
          </Text>
          <Each of={advisors()} key={(req) => req.id}>
            {(req) => (
              <View class="gap-1.5 rounded-(--radius-lg) bg-warning-soft p-2.5">
                <Text class="text-[12px] font-semibold leading-4 text-foreground">
                  {req().question}
                </Text>
                <If when={Boolean(req().context)}>
                  <Text class="text-[11px] leading-4 text-muted-foreground">
                    {clampText(req().context ?? "", 280)}
                  </Text>
                </If>
                <If when={Boolean(req().recommendation)}>
                  <View class="flex-row flex-wrap items-center justify-between gap-2 pt-0.5">
                    <Text class="min-w-0 flex-1 text-[11px] font-medium leading-4 text-foreground">
                      Recommendation: {req().recommendation}
                    </Text>
                    <Button
                      variant="secondary"
                      size="xs"
                      label="采用建议"
                      onPress={() => void replyAdvisor(req().id, req().question, req().recommendation ?? "")}
                    />
                  </View>
                </If>
                <View class="flex-row items-center gap-1.5 pt-1">
                  <Input
                    value={draftFor(req().id)}
                    onChange={(e) => setDraftFor(req().id, e.value)}
                    onSubmit={() => void replyAdvisor(req().id, req().question, draftFor(req().id))}
                    placeholder="回复子代理问题…"
                    accessibilityLabel="回复子代理问题"
                    class="min-w-0 flex-1 rounded-(--radius) border border-input bg-background px-2 py-1 text-[11.5px] leading-4 text-foreground"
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
          <Text class="text-[11px] font-semibold leading-4 text-foreground">
            Terminals & CLI panes ({panesForThread(activeSessionId()).length})
          </Text>
          <Button
            variant="ghost"
            size="xs"
            icon="plus"
            label="Shell"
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
          else={<Text class={textClasses.secondary}>No persistent terminals attached</Text>}
        >
          <View class="gap-1.5">
            <Each of={panesForThread(activeSessionId())} key={(p) => p.id}>
              {(pane) => (
                <View class="gap-1 rounded-(--radius-lg) bg-surface-soft px-2.5 py-2">
                  <View class="flex-row items-center justify-between gap-2">
                    <BaseButton
                      onPress={() => focusPane(pane().id, "split")}
                      class="min-w-0 flex-1 flex-row items-center gap-1.5"
                    >
                      <View class={`size-1.5 shrink-0 rounded-full ${attentionDotClass(pane().state)}`} />
                      <Text class="min-w-0 flex-1 text-[12px] font-semibold leading-4 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                        {pane().title}
                      </Text>
                    </BaseButton>
                    <View class="flex-row items-center gap-1">
                      <If when={pane().exited === true}>
                        <Button
                          variant="ghost"
                          size="xs"
                          label="Restart"
                          disabled={ptyBusy()}
                          onPress={() => void restartPaneById(pane().id)}
                        />
                      </If>
                      <If when={pane().state === "done" || pane().state === "blocked"}>
                        <Button
                          variant="ghost"
                          size="xs"
                          label="Settle"
                          onPress={() => void settlePaneById(pane().id)}
                        />
                      </If>
                      <Button
                        variant="ghost"
                        size="icon"
                        class="size-5 min-h-5"
                        onPress={() => void closePane(pane().id)}
                        accessibilityLabel={`Kill ${pane().title}`}
                      >
                        <Icon name="close" size="xs" tone="muted" />
                      </Button>
                    </View>
                  </View>
                  <Text class="font-mono text-[10.5px] leading-4 text-muted-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                    {pane().reason} · {pane().cols}×{pane().rows}
                  </Text>
                </View>
              )}
            </Each>
          </View>
        </If>
      </View>

      <View class="gap-2">
        <Text class="text-[11px] font-semibold leading-4 text-foreground">
          Sub-agents ({children().length})
        </Text>
        <If
          when={children().length > 0 || liveAgents().length > 0}
          else={(
            <Text class={textClasses.secondary}>No child agents spawned in this thread</Text>
          )}
        >
          <View class="gap-1.5">
            <Each of={children()} key={(child) => child.id}>
              {(child) => {
                const live = () => liveById().get(child().id);
                const att = () => attentionFor(child());
                return (
                  <BaseButton
                    onPress={() => void selectSession(child().id)}
                    accessibilityLabel={`Open sub-agent ${child().title}`}
                    class={`w-full gap-1 rounded-(--radius-lg) bg-surface-soft px-2.5 py-2 text-left hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
                  >
                    <View class="flex-row items-center justify-between gap-2">
                      <View class="min-w-0 flex-1 flex-row items-center gap-1.5">
                        <View class={`size-1.5 shrink-0 rounded-full ${attentionDotClass(att().state)}`} />
                        <Text class="min-w-0 flex-1 text-[12px] font-semibold leading-4 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                          {child().agentProfileName || child().title}
                        </Text>
                      </View>
                      <Text class={textClasses.secondary}>{formatTime(child().updatedAt)}</Text>
                    </View>
                    <Text class="font-mono text-[10.5px] leading-4 text-muted-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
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
            <Text class="text-[11px] font-semibold leading-4 text-foreground">
              Herdr (hc) terminals ({herdrTerminals().length})
            </Text>
            <Button variant="ghost" size="xs" icon="refresh" onPress={() => void refreshHerdr()} accessibilityLabel="Refresh Herdr terminals" />
          </View>
          <View class="gap-1.5">
            <Each of={herdrTerminals()} key={(t) => t.id}>
              {(term) => (
                <View class="flex-row items-center justify-between gap-2 rounded-(--radius-lg) bg-surface-soft px-2.5 py-2">
                  <View class="min-w-0 flex-1 gap-0.5">
                    <Text class="font-mono text-[11.5px] font-semibold leading-4 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                      {term().id} · {term().name}
                    </Text>
                    <Text class="font-mono text-[10.5px] leading-4 text-muted-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                      {term().machine} · {term().state}
                    </Text>
                  </View>
                  <Button
                    variant="secondary"
                    size="xs"
                    label="Attach"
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
          <Text class="text-[11px] font-semibold leading-4 text-foreground">
            Super-agent work items ({workItems().length})
          </Text>
          <View class="gap-1.5">
            <Each of={workItems()} key={(w) => w.id}>
              {(item) => (
                <View class="gap-1.5 rounded-(--radius-lg) bg-surface-soft p-2.5">
                  <View class="flex-row items-center justify-between gap-2">
                    <Text class="min-w-0 flex-1 text-[12px] font-semibold leading-4 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                      {item().title}
                    </Text>
                    <Badge
                      tone={item().status === "blocked" || item().status === "failed" ? "warning" : item().status === "running" ? "primary" : "neutral"}
                      label={item().status}
                    />
                  </View>
                  <If when={Boolean(item().progress)}>
                    <Text class="text-[11px] leading-4 text-muted-foreground" style={{ numberOfLines: 2 }}>
                      {item().progress}
                    </Text>
                  </If>
                  <View class="flex-row items-center justify-end gap-1.5">
                    <If when={item().workerSessionId !== null}>
                      <Button
                        variant="ghost"
                        size="xs"
                        label="Open worker"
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
                        label="Stop"
                        disabled={superAgentBusy()}
                        onPress={() => void stopWorkItem(item().id)}
                      />
                    </If>
                    <If when={item().status === "stopped" || item().status === "blocked"}>
                      <Button
                        variant="secondary"
                        size="xs"
                        label="Resume"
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
