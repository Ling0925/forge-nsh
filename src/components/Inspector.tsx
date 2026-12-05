import { Clipboard, effect, horizontalSizeClass, Scroll, signal, Text, View } from "nsh";
import { Button as BaseButton, Tab, Tabs } from "nsh/base";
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
  coreSettings,
  exportActiveSessionMarkdown,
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
import { Icon, type IconName } from "../ui/icon";
import { AgentsTab } from "./review/AgentsTab";
import { ChangesTab } from "./review/ChangesTab";
import { FilesTab } from "./review/FilesTab";

function Section(props: { title: string; children?: import("nsh").JSX.Element }) {
  return (
    <View class="gap-1.5" role="group">
      <Text class="text-[11.5px] font-semibold leading-4 text-foreground" role="header" accessibilityLevel={2}>
        {props.title}
      </Text>
      <View class="gap-1">{props.children}</View>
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
    <View class="flex-row items-start gap-2">
      <View style={{ width: 68, flexShrink: 0 }}>
        <Text class={textClasses.secondary} style={{ numberOfLines: 1 }}>{props.label}</Text>
      </View>
      <View class="min-w-0 flex-1">
        <Text
          class={`text-[11.5px] leading-4 ${props.mono ? "font-mono " : ""}${factToneClasses[props.tone ?? "default"]}`}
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
  effect(() => {
    const id = activeSessionId();
    if (inspectorOpen() && reviewTab() === "info" && connectionState() === "online") {
      void refreshUsageStats(activeSnapshot()?.workspace || workspace() || undefined);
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
    ? socketState() === "live" ? "Live" : "Connecting"
    : "Offline";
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
    <Scroll class="min-h-0 flex-1" contentClass="gap-5 px-3 py-3">
      <If when={activeSessionId() !== undefined}>
        <View class="flex-row flex-wrap gap-1.5">
          <Button
            variant="secondary"
            size="xs"
            icon="edit"
            label="Rename"
            onPress={() => renameTargetSessionId.set(activeSessionId())}
          />
          <If when={!isPtyThread(activeSessionId())}>
            <Button
              variant="secondary"
              size="xs"
              icon="plus"
              label="Fork"
              disabled={isBusy("sessionOp")}
              onPress={() => {
                const id = activeSessionId();
                if (id) void forkSession(id);
              }}
            />
            <Button
              variant="secondary"
              size="xs"
              label="Compact"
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
              label={exported() ? "Copied MD" : "Export MD"}
              onPress={() => {
                const md = exportActiveSessionMarkdown();
                if (!md) return;
                void Clipboard.writeText(md);
                exported.set(true);
                setTimeout(() => exported.set(false), 1800);
              }}
            />
          </If>
          <If when={activeThreadMeta()?.worktreePath !== undefined}>
            <Button
              variant="danger"
              size="xs"
              icon="trash"
              label="Remove worktree"
              disabled={isBusy("sessionOp")}
              onPress={() => {
                const id = activeSessionId();
                if (id) void removeWorktreeForThread(id);
              }}
            />
          </If>
        </View>
      </If>

      <Section title="Session">
        <Fact label="Title" value={activeSnapshot()?.title ?? "—"} />
        <Fact label="ID" value={shortId(activeSessionId(), 12)} mono />
        <Fact label="Model" value={activeRun().model || activeSnapshot()?.model || coreSettings()?.model || availableModels()[0] || "—"} mono />
        <Fact
          label="Status"
          value={statusLabel(activeRun().status ?? activeSnapshot()?.status)}
          tone={statusTone()}
        />
        <Fact label="Updated" value={formatDateTime(activeSnapshot()?.updatedAt)} />
      </Section>

      <Section title="Run">
        <Fact label="Run ID" value={shortId(activeRun().runId, 12)} mono />
        <Fact
          label="Mode"
          value={permissionLabel(activePerm())}
          tone={activePerm() === "unrestricted" ? "accent" : "default"}
        />
        <Fact label="Tool" value={activeRun().currentTool ?? "—"} mono />
        <Fact label="Context" value={activeRun().contextLabel ?? "—"} mono />
        <Fact label="Usage" value={activeRun().usageLabel ?? "—"} />
        <Fact label="Last event" value={formatTime(activeRun().lastEventAt ?? activeSnapshot()?.updatedAt)} />
      </Section>

      <If when={projectContextData() !== undefined}>
        <Section title="Project Context">
          <Fact label="Instructions" value={String(projectContextData()!.counts.instructions)} mono />
          <Fact label="Skills" value={String(projectContextData()!.counts.skills)} mono />
          <If when={projectContextData()!.skills.length > 0}>
            <Fact
              label="Loaded"
              value={projectContextData()!.skills.slice(0, 6).map((s) => s.name).join(", ")}
              mono
            />
          </If>
        </Section>
      </If>

      <If when={diagnosticsData() !== undefined}>
        <Section title="Diagnostics">
          <Fact label="Messages" value={String(diagnosticsData()!.messageCount)} mono />
          <Fact label="Transcript" value={`${formatNumber(diagnosticsData()!.transcriptChars)} chars`} mono />
          <Fact label="Projected" value={`${formatNumber(diagnosticsData()!.projectedChars)} chars`} mono />
        </Section>
      </If>

      <If when={stats() !== undefined}>
        <Section title="30d Usage">
          <Fact label="Tokens" value={formatNumber(stats()!.totalTokens)} mono />
          <Fact label="Runs" value={String(stats()!.totalRuns)} mono />
          <Fact label="Sessions" value={String(stats()!.totalSessions)} mono />
          <Fact label="Cache" value={`${Math.round(stats()!.averageCacheRate * 100)}%`} mono />
          <If when={stats()!.models.some((m) => typeof m.estimatedCostUsd === "number" && m.estimatedCostUsd > 0)}>
            <Fact
              label="Est. Cost"
              value={`$${stats()!.models.reduce((sum, m) => sum + (m.estimatedCostUsd ?? 0), 0).toFixed(2)}`}
              mono
            />
          </If>
        </Section>
      </If>

      <If when={activeProject() !== undefined || activeSnapshot()?.projectId !== undefined}>
        <Section title="Project">
          <If when={activeProject() !== undefined}>
            <View class="flex-row items-center justify-between gap-2 pb-0.5">
              <Text class="min-w-0 flex-1 text-[12px] font-semibold leading-4 text-accent-text" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                {activeProject()!.name}
              </Text>
              <Button
                variant="secondary"
                size="xs"
                icon="settings"
                label="Edit"
                onPress={() => openProjectDialog(activeProject()!.id)}
              />
            </View>
          </If>
          <Fact label="ID" value={activeProject()?.id ?? activeSnapshot()?.projectId ?? "—"} mono />
          <Fact label="Memory" value="Isolated (project-scoped)" tone="accent" />
          <Fact
            label="Primary"
            value={compactPath(activeProject()?.primaryWorkspace || activeSnapshot()?.workspace || "—", 36)}
            mono
          />
          <If when={(activeProject()?.additionalFolders.length ?? 0) > 0}>
            <View class="gap-1 pt-1">
              <Text class={textClasses.secondary}>
                Additional folders ({activeProject()!.additionalFolders.length})
              </Text>
              <Each of={activeProject()!.additionalFolders} key={(folder) => folder}>
                {(folder) => (
                  <BaseButton
                    onPress={() => {
                      openReview("files");
                      void loadWorkspaceDirectory(folder(), true);
                    }}
                    class={`flex-row items-center justify-between gap-2 rounded-(--radius) bg-surface-soft px-2 py-1 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
                  >
                    <View class="min-w-0 flex-1 gap-0.5">
                      <Text class="text-[11px] font-medium leading-4 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                        {workspaceDisplayName(folder())}
                      </Text>
                      <Text class="font-mono text-[10px] leading-4 text-muted-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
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

      <Section title="Workspace">
        <Fact label="Path" value={compactPath(activeSnapshot()?.workspace || workspace() || "—", 36)} mono />
        <Fact
          label="Memory"
          value={activeSnapshot()?.projectId ? `Project (${activeSnapshot()!.projectId})` : "Global"}
          tone={activeSnapshot()?.projectId ? "accent" : "muted"}
        />
        <Fact
          label="Mode"
          value={connectInfo()?.restrictWorkspace === false ? "Multi-workspace" : "Single"}
        />
      </Section>

      <If when={(gitRepoData()?.worktrees?.length ?? 0) > 1}>
        <Section title={`Worktrees (${gitRepoData()?.worktrees.length ?? 0})`}>
          <Each of={gitRepoData()?.worktrees ?? []} key={(wt) => wt.path}>
            {(wt) => {
              const isPrimary = () => wt().path === gitRepoData()?.repoRoot;
              return (
                <View class="flex-row items-center justify-between gap-2 rounded-(--radius) bg-surface-soft px-2 py-1.5">
                  <View class="min-w-0 flex-1 gap-0.5">
                    <Text class="font-mono text-[11px] font-medium leading-4 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                      {wt().branch || "detached"}{isPrimary() ? " (main)" : ""}
                    </Text>
                    <Text class="font-mono text-[10px] leading-4 text-muted-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                      {compactPath(wt().path, 34)}
                    </Text>
                  </View>
                  <If when={!isPrimary()}>
                    <Button
                      variant="ghost"
                      size="icon"
                      class="size-6 min-h-6"
                      disabled={gitActionBusy()}
                      onPress={() => void removeRepoWorktree(wt().path)}
                      accessibilityLabel={`Remove worktree ${wt().branch || wt().path}`}
                      tooltip="Remove worktree"
                    >
                      <Icon name="trash" size="xs" tone="danger" />
                    </Button>
                  </If>
                </View>
              );
            }}
          </Each>
        </Section>
      </If>

      <Section title="Connection">
        <Fact label="State" value={connectionText()} tone={connectionTone()} />
        <Fact label="Client" value={shortId(connectInfo()?.clientId)} mono />
        <Fact label="Cursor" value={String(lastCursor())} mono />
        <Fact label="Endpoint" value={endpointText()} mono />
        <Fact
          label="Provider"
          value={coreSettings()?.isConfigured ? "Configured" : "Unconfigured"}
          tone={coreSettings()?.isConfigured ? "default" : "muted"}
        />
        <Fact label="Models" value={String(availableModels().length)} mono />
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

export function Inspector(props: { compact?: boolean }) {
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

  return (
    <If when={inspectorOpen()}>
      <View class={props.compact ? "h-full w-[92%] max-w-[400px] border-l border-border-subtle bg-sidebar" : "h-full w-full bg-sidebar"}>
        <View class="h-11 shrink-0 flex-row items-center justify-between gap-1 border-b border-border-subtle px-2" style={{ minHeight: 44 }}>
          <View class="min-w-0 flex-1 flex-row items-center">
            <Tabs
              orientation="horizontal"
              accessibilityLabel="审阅标签页"
              class="w-full flex-row items-center gap-0"
              indicatorClass="bottom-0 h-[2px] bg-foreground"
            >
              {REVIEW_TABS.map((tab) => {
                const active = () => reviewTab() === tab.id;
                return (
                  <Tab
                    selected={active()}
                    accessibilityLabel={tabCountLabel(tab.id)}
                    onPress={() => reviewTab.set(tab.id)}
                    class={`group shrink-0 flex-row items-center gap-1 rounded-(--radius) px-2 py-1 min-h-8 ${motionClasses.color} ${focusRingClass} hover:bg-surface-hover`}
                  >
                    <Icon
                      name={tab.icon}
                      size={tab.icon === "diff" ? "md" : "xs"}
                      tone={active() ? "default" : tab.icon === "diff" ? "inherit" : "muted"}
                    />
                    <Text
                      class={`text-[12px] leading-4 ${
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
          </View>
          <Button
            variant="ghost"
            size="icon"
            class={isRegular() ? "size-8 min-h-8 shrink-0" : "size-9 min-h-9 shrink-0"}
            onPress={() => inspectorOpen.set(false)}
            accessibilityLabel="关闭审阅抽屉"
          >
            <Icon name="close" size="sm" tone="muted" />
          </Button>
        </View>

        <If when={reviewTab() === "changes"}>
          <ChangesTab />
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
      </View>
    </If>
  );
}
