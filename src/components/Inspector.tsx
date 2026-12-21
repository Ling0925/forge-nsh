import { computed, effect, horizontalSizeClass, Scroll, signal, Text, View, type ViewRef } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { ariaRemoveWorktree, connectionLabelZh, describeToolTitleZh } from "../copy";
import { workspaceDisplayName } from "../fleet";
import { compactPath, formatDateTime, formatNumber, formatTime, permissionLabel, shortId, statusLabel } from "../format";
import { pageOrigin } from "../protocol";
import { panesForThread } from "../pty-store";
import {
  diagnosticsData,
  gitActionBusy,
  gitDiffData,
  gitDiffError,
  gitRepoData,
  gitStatusData,
  loadWorkspaceDirectory,
  projectContextData,
  refreshContextAndDiagnostics,
  refreshUsageStats,
  removeRepoWorktree,
  usageStats,
} from "../review-store";
import {
  activeAdvisorRequests,
  activeDiff,
  activeProject,
  activeRun,
  activeSessionId,
  activeSnapshot,
  activeThreadMeta,
  availableModels,
  childSessionsForActive,
  compactSession,
  connectInfo,
  connectionState,
  copyActiveSessionMarkdown,
  coreSettings,
  forkSession,
  inspectorOpen,
  isBusy,
  isPtyThread,
  lastCursor,
  openProjectDialog,
  openReview,
  permissionMode,
  removeWorktreeForThread,
  renameTargetSessionId,
  type ReviewTab,
  reviewTab,
  socketState,
  workspace,
} from "../store";
import { focusRingClass, motionClasses, textClasses } from "../theme";
import { Button } from "../ui/button";
import { Heading } from "../ui/heading";
import { Icon, type IconName } from "../ui/icon";
import { InlineConfirm } from "../ui/inline-confirm";
import { Tab, TabPanel, Tabs } from "../ui/tabs";
import { AgentsTab } from "./review/AgentsTab";
import { ChangesTab } from "./review/ChangesTab";
import { FilesTab } from "./review/FilesTab";

function Section(props: { title: string; children?: import("nsh").JSX.Element }) {
  return (
    <View class="gap-2" role="group">
      <Heading level={2} variant="section">
        {props.title}
      </Heading>
      <View class="gap-1.5">{props.children}</View>
    </View>
  );
}

type FactTone = "default" | "muted" | "accent" | "danger";

const factToneClasses: Record<FactTone, string> = {
  default: "text-foreground",
  muted: "text-muted-foreground",
  accent: "text-accent-text",
  danger: "text-danger-foreground",
};

function Fact(props: { label: string; value: string; tone?: FactTone; mono?: boolean }) {
  return (
    <View class="flex-row items-start gap-3">
      <View style={{ width: 76, flexShrink: 0 }}>
        <Text class="text-[12px] leading-5 text-muted-foreground" style={{ numberOfLines: 1 }}>{props.label}</Text>
      </View>
      <View class="min-w-0 flex-1">
        <Text
          class={`${props.mono ? "font-mono text-[12px]" : "text-[13px]"} leading-5 tabular-nums ${factToneClasses[props.tone ?? "default"]}`}
          style={{ numberOfLines: 2, textOverflow: "ellipsis" }}
        >
          {props.value}
        </Text>
      </View>
    </View>
  );
}

function InfoTab() {
  const exported = signal(false);
  let exportTimer: ReturnType<typeof setTimeout> | undefined;
  const confirmAction = signal<string | undefined>();
  const infoWorkspace = computed(() => activeSnapshot()?.workspace || workspace() || "");
  effect(() => {
    activeSessionId();
    confirmAction.set(undefined);
  });
  effect(() => {
    const id = activeSessionId();
    if (inspectorOpen() && reviewTab() === "info" && connectionState() === "online") {
      const ws = infoWorkspace();
      void refreshUsageStats(ws || undefined);
      if (id) void refreshContextAndDiagnostics(id);
    }
  });

  const endpointText = () => {
    try {
      return new URL(pageOrigin()).host;
    } catch {
      return "—";
    }
  };
  const connectionText = () => connectionState() === "online"
    ? connectionLabelZh(socketState() === "live" ? "live" : "connecting")
    : connectionLabelZh("offline");
  const connectionTone = (): FactTone => connectionState() === "online" && socketState() === "live"
    ? "default"
    : connectionState() === "online" ? "muted" : "danger";
  const statusTone = (): FactTone => {
    const status = activeRun().status ?? activeSnapshot()?.status;
    if (status === "running" || status === "awaiting_approval") return "accent";
    if (status === "failed" || status === "cancelled" || status === "interrupted") return "danger";
    return "default";
  };
  const activePerm = () => activeRun().permission ?? permissionMode();
  const stats = () => usageStats();

  return (
    <Scroll class="min-h-0 flex-1" contentClass="gap-5 px-4 py-4">
      <If when={activeSessionId() !== undefined}>
        <View class="flex-row flex-wrap gap-1.5">
          <Button
            variant="secondary"
            size="xs"
            icon="edit"
            label="重命名"
            onPress={() => renameTargetSessionId.set(activeSessionId())}
          />
          <If when={!isPtyThread(activeSessionId())}>
            <Button
              variant="secondary"
              size="xs"
              icon="plus"
              label="分支会话"
              disabled={isBusy("sessionOp")}
              onPress={() => {
                const id = activeSessionId();
                if (id) void forkSession(id);
              }}
            />
            <Button
              variant="secondary"
              size="xs"
              label="压缩上下文"
              disabled={isBusy("sessionOp")}
              onPress={() => {
                const id = activeSessionId();
                if (id) void compactSession(id);
              }}
            />
            <Button
              variant="secondary"
              size="xs"
              icon="copy"
              label={exported() ? "已复制 MD" : "导出 MD"}
              onPress={() => {
                void copyActiveSessionMarkdown().then((copied) => {
                  if (!copied) return;
                  exported.set(true);
                  if (exportTimer !== undefined) clearTimeout(exportTimer);
                  exportTimer = setTimeout(() => {
                    exportTimer = undefined;
                    exported.set(false);
                  }, 1800);
                });
              }}
            />
          </If>
          <If when={activeThreadMeta()?.worktreePath !== undefined}>
            <InlineConfirm
              armed={confirmAction() === `thread:${activeSessionId()}`}
              onArmedChange={(armed) => confirmAction.set(armed ? `thread:${activeSessionId()}` : undefined)}
              variant="danger"
              size="xs"
              icon="trash"
              label="移除工作树"
              confirmLabel="确认移除"
              busy={isBusy("sessionOp")}
              disabled={isBusy("sessionOp")}
              onConfirm={() => {
                const id = activeSessionId();
                if (id) void removeWorktreeForThread(id);
              }}
            />
          </If>
        </View>
      </If>

      <Section title="会话">
        <Fact label="标题" value={activeSnapshot()?.title ?? "—"} />
        <Fact label="标识" value={shortId(activeSessionId(), 12)} mono />
        <Fact label="模型" value={activeRun().model || activeSnapshot()?.model || coreSettings()?.model || availableModels()[0] || "—"} mono />
        <Fact
          label="状态"
          value={statusLabel(activeRun().status ?? activeSnapshot()?.status)}
          tone={statusTone()}
        />
        <Fact label="更新时间" value={formatDateTime(activeSnapshot()?.updatedAt)} />
      </Section>

      <Section title="当前运行">
        <Fact label="运行 ID" value={shortId(activeRun().runId, 12)} mono />
        <Fact
          label="权限模式"
          value={permissionLabel(activePerm())}
          tone={activePerm() === "unrestricted" ? "accent" : "default"}
        />
        <Fact label="当前工具" value={activeRun().currentTool ? describeToolTitleZh(activeRun().currentTool!) : "—"} mono />
        <Fact label="上下文" value={activeRun().contextLabel ?? "—"} mono />
        <Fact label="用量" value={activeRun().usageLabel ?? "—"} />
        <Fact label="最近事件" value={formatTime(activeRun().lastEventAt ?? activeSnapshot()?.updatedAt)} />
      </Section>

      <If when={projectContextData() !== undefined}>
        <Section title="项目上下文">
          <Fact label="指令文件" value={String(projectContextData()!.counts.instructions)} mono />
          <Fact label="技能数" value={String(projectContextData()!.counts.skills)} mono />
          <If when={projectContextData()!.skills.length > 0}>
            <Fact
              label="已加载"
              value={projectContextData()!.skills.slice(0, 6).map((s) => s.name).join(", ")}
              mono
            />
          </If>
        </Section>
      </If>

      <If when={diagnosticsData() !== undefined}>
        <Section title="诊断信息">
          <Fact label="消息数" value={String(diagnosticsData()!.messageCount)} mono />
          <Fact label="对话原文" value={`${formatNumber(diagnosticsData()!.transcriptChars)} 字符`} mono />
          <Fact label="上下文投影" value={`${formatNumber(diagnosticsData()!.projectedChars)} 字符`} mono />
        </Section>
      </If>

      <If when={stats() !== undefined}>
        <Section title="近 30 天用量">
          <Fact label="总 Token" value={formatNumber(stats()!.totalTokens)} mono />
          <Fact label="运行次数" value={String(stats()!.totalRuns)} mono />
          <Fact label="会话数" value={String(stats()!.totalSessions)} mono />
          <Fact label="缓存命中" value={`${Math.round(stats()!.averageCacheRate * 100)}%`} mono />
          <If when={stats()!.models.some((m) => typeof m.estimatedCostUsd === "number" && m.estimatedCostUsd > 0)}>
            <Fact
              label="预估费用"
              value={`$${stats()!.models.reduce((sum, m) => sum + (m.estimatedCostUsd ?? 0), 0).toFixed(2)}`}
              mono
            />
          </If>
        </Section>
      </If>

      <If when={activeProject() !== undefined || activeSnapshot()?.projectId !== undefined}>
        <Section title="所属项目">
          <If when={activeProject() !== undefined}>
            <View class="flex-row items-center justify-between gap-2 pb-0.5">
              <Text class="min-w-0 flex-1 text-[13px] font-semibold leading-5 text-accent-text" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                {activeProject()!.name}
              </Text>
              <Button
                variant="secondary"
                size="xs"
                icon="settings"
                label="编辑"
                onPress={() => openProjectDialog(activeProject()!.id)}
              />
            </View>
          </If>
          <Fact label="标识" value={activeProject()?.id ?? activeSnapshot()?.projectId ?? "—"} mono />
          <Fact label="记忆" value="项目隔离" tone="accent" />
          <Fact
            label="主目录"
            value={compactPath(activeProject()?.primaryWorkspace || activeSnapshot()?.workspace || "—", 36)}
            mono
          />
          <If when={(activeProject()?.additionalFolders.length ?? 0) > 0}>
            <View class="gap-1.5 pt-1">
              <Text class={`${textClasses.secondary} tabular-nums`}>
                附加目录 ({activeProject()!.additionalFolders.length})
              </Text>
              <Each of={activeProject()!.additionalFolders} key={(folder) => folder}>
                {(folder) => (
                  <BaseButton
                    onPress={() => {
                      openReview("files");
                      void loadWorkspaceDirectory(folder(), true);
                    }}
                    class={`flex-row items-center justify-between gap-2 rounded-(--radius) border border-border-subtle bg-surface-soft px-3 py-2 ${
                      horizontalSizeClass() === "regular" ? "min-h-8" : "min-h-9"
                    } hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
                  >
                    <View class="min-w-0 flex-1 gap-0.5">
                      <Text class="text-[13px] font-medium leading-5 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                        {workspaceDisplayName(folder())}
                      </Text>
                      <Text class="font-mono text-[12px] leading-4 text-muted-foreground tabular-nums" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                        {compactPath(folder(), 34)}
                      </Text>
                    </View>
                    <Icon name="chevron-right" size="xs" tone="muted" />
                  </BaseButton>
                )}
              </Each>
            </View>
          </If>
        </Section>
      </If>

      <Section title="工作区">
        <Fact label="路径" value={compactPath(activeSnapshot()?.workspace || workspace() || "—", 36)} mono />
        <Fact
          label="记忆"
          value={activeSnapshot()?.projectId ? `项目 (${activeSnapshot()!.projectId})` : "全局"}
          tone={activeSnapshot()?.projectId ? "accent" : "muted"}
        />
        <Fact
          label="模式"
          value={connectInfo()?.restrictWorkspace === false ? "多工作区" : "单工作区"}
        />
      </Section>

      <If when={(gitRepoData()?.worktrees?.length ?? 0) > 1}>
        <Section title={`工作树 (${gitRepoData()?.worktrees.length ?? 0})`}>
          <Each of={gitRepoData()?.worktrees ?? []} key={(wt) => wt.path}>
            {(wt) => {
              const isPrimary = () => wt().path === gitRepoData()?.repoRoot;
              return (
                <View class="flex-row items-center justify-between gap-2 rounded-(--radius) border border-border-subtle bg-surface-soft px-3 py-2">
                  <View class="min-w-0 flex-1 gap-0.5">
                    <Text class="font-mono text-[12px] font-medium leading-4 text-foreground tabular-nums" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                      {wt().branch || "游离 HEAD"}{isPrimary() ? " (主目录)" : ""}
                    </Text>
                    <Text class="font-mono text-[12px] leading-4 text-muted-foreground tabular-nums" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                      {compactPath(wt().path, 34)}
                    </Text>
                  </View>
                  <If when={!isPrimary()}>
                    <InlineConfirm
                      armed={confirmAction() === `worktree:${wt().path}`}
                      onArmedChange={(armed) => confirmAction.set(armed ? `worktree:${wt().path}` : undefined)}
                      variant="ghost"
                      size="icon"
                      confirmSize="xs"
                      confirmLabel="确认移除"
                      busy={gitActionBusy()}
                      disabled={gitActionBusy()}
                      accessibilityLabel={ariaRemoveWorktree(wt().branch || wt().path)}
                      tooltip="移除工作树"
                      triggerChildren={<Icon name="trash" size="xs" tone="danger" />}
                      onConfirm={() => void removeRepoWorktree(wt().path)}
                    />
                  </If>
                </View>
              );
            }}
          </Each>
        </Section>
      </If>

      <Section title="连接状态">
        <Fact label="状态" value={connectionText()} tone={connectionTone()} />
        <Fact label="客户端" value={shortId(connectInfo()?.clientId)} mono />
        <Fact label="游标" value={String(lastCursor())} mono />
        <Fact label="服务地址" value={endpointText()} mono />
        <Fact
          label="模型来源"
          value={coreSettings()?.isConfigured ? "已配置" : "未配置"}
          tone={coreSettings()?.isConfigured ? "default" : "muted"}
        />
        <Fact label="可用模型" value={String(availableModels().length)} mono />
      </Section>
    </Scroll>
  );
}

const REVIEW_TABS: readonly { id: ReviewTab; label: string; icon: IconName }[] = [
  { id: "changes", label: "变更", icon: "diff" },
  { id: "files", label: "文件", icon: "folder" },
  { id: "agents", label: "代理", icon: "bot" },
  { id: "info", label: "信息", icon: "info" },
];

export function Inspector(props: { compact?: boolean; closeButtonRef?: (ref: ViewRef) => void }) {
  const isRegular = () => horizontalSizeClass() === "regular";

  const tabCountLabel = (id: ReviewTab): string => {
    if (id === "changes") {
      const gitCount = gitDiffData()?.files.length ?? (gitDiffError() !== undefined ? gitStatusData()?.totalChanged : undefined);
      const n = gitCount !== undefined ? gitCount : activeDiff().files.length;
      return n > 0 ? `变更 ${n}` : "变更";
    }
    if (id === "agents") {
      const n =
        childSessionsForActive().length +
        panesForThread(activeSessionId()).length +
        activeAdvisorRequests().length;
      return n > 0 ? `代理 ${n}` : "代理";
    }
    return REVIEW_TABS.find((t) => t.id === id)?.label ?? id;
  };

  const tabRefs = new Map<ReviewTab, ViewRef>();

  return (
    <If when={inspectorOpen()}>
      <View class={props.compact ? "h-full w-full border-l border-border-subtle bg-sidebar" : "h-full w-full bg-sidebar"}>
        <View class={`h-11 shrink-0 flex-row items-center justify-between gap-1 border-b border-border-subtle ${props.compact ? "px-2" : "px-3"}`} style={{ minHeight: 44 }}>
          <Scroll horizontal class="min-w-0 flex-1" contentClass="flex-row items-center">
            <Tabs
              items={REVIEW_TABS}
              activeId={reviewTab()}
              onSelect={(id) => reviewTab.set(id)}
              orientation="horizontal"
              accessibilityLabel="审阅标签页"
              getTabRef={(id) => tabRefs.get(id)}
              containerClass="min-w-full flex-row items-center"
              class="min-w-full flex-row items-center gap-0.5"
              indicatorClass="bottom-0 h-[2px] bg-foreground"
            >
              {REVIEW_TABS.map((tab) => {
                const active = () => reviewTab() === tab.id;
                return (
                  <Tab
                    ref={(el) => { tabRefs.set(tab.id, el); }}
                    selected={active()}
                    tabId={`review-tab-${tab.id}`}
                    controls={`review-panel-${tab.id}`}
                    accessibilityLabel={tabCountLabel(tab.id)}
                    onPress={() => reviewTab.set(tab.id)}
                    class={`group shrink-0 flex-row items-center rounded-(--radius) py-1 ${
                      props.compact ? "gap-1 px-2" : "gap-1.5 px-2.5"
                    } ${
                      isRegular() ? "min-h-8" : "min-h-9"
                    } ${motionClasses.color} ${focusRingClass} hover:bg-surface-hover`}
                  >
                    <Icon
                      name={tab.icon}
                      size="xs"
                      tone={active() ? "default" : tab.icon === "diff" ? "inherit" : "muted"}
                    />
                    <Text
                      class={`text-[12px] leading-4 tabular-nums ${
                        active() ? "font-semibold text-foreground" : "font-medium text-muted-foreground"
                      }`}
                      style={{ numberOfLines: 1 }}
                    >
                      {tabCountLabel(tab.id)}
                    </Text>
                  </Tab>
                );
              })}
            </Tabs>
          </Scroll>
          <Button
            ref={(el) => props.closeButtonRef?.(el)}
            variant="ghost"
            size="icon"
            class={isRegular() ? "size-8 min-h-8 shrink-0" : "size-9 min-h-9 shrink-0"}
            onPress={() => inspectorOpen.set(false)}
            accessibilityLabel="关闭审阅抽屉"
          >
            <Icon name="close" size="sm" tone="muted" />
          </Button>
        </View>

        <TabPanel
          panelId={`review-panel-${reviewTab()}`}
          labelledBy={`review-tab-${reviewTab()}`}
          accessibilityLabel={tabCountLabel(reviewTab())}
          class="min-h-0 flex-1"
        >
          <If when={reviewTab() === "changes"}>
            <ChangesTab compact={props.compact} />
          </If>
          <If when={reviewTab() === "files"}>
            <FilesTab />
          </If>
          <If when={reviewTab() === "agents"}>
            <AgentsTab />
          </If>
          <If when={reviewTab() === "info"}>
            <InfoTab />
          </If>
        </TabPanel>
      </View>
    </If>
  );
}
