import { Clipboard, computed, effect, horizontalSizeClass, openUrl, Scroll, signal, Text, View } from "nsh";
import { Button as BaseButton, DiffView, type DiffLineRange, type DiffViewClasses, type DiffViewRef, type DiffViewStyles } from "nsh/base";
import {
  ARIA_LABELS,
  ariaCiteLines,
  ariaInspectCommit,
  ariaInspectDiff,
  ariaOpenFileAtLine,
  ariaToggleStagePath,
  ariaViewCheckpoint,
  fileStageBadgeZh,
} from "../../copy";
import { compactPath, errorText, formatTime, oneLine } from "../../format";
import {
  computeChangesFooterBudget,
  gitOverflowBusyLabel,
  isGitActionBusy,
  needsDiffPatchUpgrade,
  resolveEffectiveDiffLayout,
  resolveNextFooterForms,
} from "../../header-model";
import {
  diffLineRangeToOneBased,
  formatCitationLabel,
  formatDiffLineCounts,
  trimCitationSnippet,
} from "../../review-citation";
import {
  activeGitAction,
  changesSourceMode,
  checkpointBusy,
  checkpointDiffText,
  checkpoints,
  checkpointsLoading,
  citeFileSelectionIntoComposer,
  commitActiveGit,
  commitAndPushActiveGit,
  createActiveGitBranch,
  createActiveGitPr,
  diffLayoutMode,
  discardActiveGitFile,
  gitActionBusy,
  gitActionError,
  gitActionMessage,
  gitCommitsData,
  gitDiffData,
  gitDiffError,
  gitDiffPatchesLoaded,
  gitLoading,
  gitStatusData,
  lastCreatedPrUrl,
  openWorkspaceFileAtLine,
  prStatusData,
  pullActiveGit,
  pushActiveGit,
  refreshCheckpoints,
  refreshGitForActive,
  restoreCheckpoint,
  selectCheckpoint,
  selectCommitForDiff,
  selectedCheckpointId,
  selectedCommitHash,
  selectedCommitPatch,
  selectedDiffPath,
  selectedStagePaths,
  stashActiveGit,
  stashEntries,
  suggestCommitMessage,
  toggleStagePath,
} from "../../review-store";
import { showToast } from "../../toast";
import {
  activeDiff,
  activeSessionId,
  activeSnapshot,
  activeThreadMeta,
  decideOutbox,
  inspectorOpen,
  pendingOutbox,
  reviewTab,
  reviewWidth,
  superAgentBusy,
} from "../../store";
import { focusRingClass, motionClasses, reactiveToken, textClasses } from "../../theme";
import { parseSafeHttpUrl } from "../../transcript-actions";
import { Badge, Button, CascadeMenu, type CascadeMenuItem, EmptyState, FormField, FormInput, Icon, InlineConfirm, SegmentedControl, type SegmentedOption, StatusMessage } from "../../ui";

function outboxKindLabel(kind: string): string {
  switch (kind) {
    case "pull_request":
      return "PR";
    case "push":
      return "推送";
    case "label":
      return "标签";
    default:
      return "评论";
  }
}

function outboxSummary(item: ReturnType<typeof pendingOutbox>[number]): string {
  if (item.kind === "pull_request") return String(item.body.title ?? "创建 Pull Request");
  if (item.kind === "push") return `推送 ${String(item.body.branch ?? "")}`;
  if (item.kind === "label") return `标签：${Array.isArray(item.body.labels) ? item.body.labels.join(", ") : ""}`;
  return oneLine(String(item.body.text ?? ""), 80);
}

const MONOCHROME_DIFF_CLASSES: DiffViewClasses = {
  lineAdded: "bg-surface-hover",
  wordAdded: "bg-surface-pressed",
  indicatorAdded: "bg-muted-foreground text-foreground",
  lineNumberAdded: "text-foreground",
  lineDeleted: "bg-danger-soft",
  wordDeleted: "bg-danger-hover",
  indicatorDeleted: "bg-danger text-danger-foreground",
  lineNumberDeleted: "text-danger-foreground",
  separator: "bg-surface-soft text-muted-foreground",
};

function monochromeDiffStyles(): DiffViewStyles {
  return {
    lineAdded: { backgroundColor: reactiveToken("diff-line-added") },
    wordAdded: { backgroundColor: reactiveToken("diff-word-added") },
    indicatorAdded: { backgroundColor: reactiveToken("diff-indicator-added") },
    lineNumberAdded: { color: reactiveToken("foreground") },
    lineDeleted: { backgroundColor: reactiveToken("danger-soft") },
    wordDeleted: { backgroundColor: reactiveToken("diff-word-deleted") },
    indicatorDeleted: { backgroundColor: reactiveToken("danger") },
    lineNumberDeleted: { color: reactiveToken("danger-foreground") },
    separator: { backgroundColor: reactiveToken("surface-soft"), color: reactiveToken("muted-foreground") },
  };
}

export function ChangesTab(props: { compact?: boolean } = {}) {
  let diffRef: DiffViewRef | undefined;
  const commitMsg = signal("");
  const diffSoftWrap = signal(true);
  const prFormOpen = signal(false);
  const prTitle = signal("");
  const prBody = signal("");
  const prBase = signal("");
  const prDraft = signal(false);
  const newBranchOpen = signal(false);
  const newBranchName = signal("");
  const hunkIndex = signal(0);
  const confirmAction = signal<string | undefined>();
  const selectedDiffRange = signal<DiffLineRange | null>(null);
  const containerHeight = signal(0);
  let lastGitFetchKey = "";
  let lastPatchUpgradeKey = "";
  let lastCheckpointSessionId = "";

  // 切换会话时重置本地 Git 表单草稿，避免旧会话的提交/PR/分支草稿带入新仓库
  effect(() => {
    activeSessionId();
    commitMsg.set("");
    prFormOpen.set(false);
    prTitle.set("");
    prBody.set("");
    prBase.set("");
    prDraft.set(false);
    newBranchOpen.set(false);
    newBranchName.set("");
  });

  // 切换文件、提交或检查点时重置局部状态，避免旧编号或确认态残留
  effect(() => {
    activeSessionId();
    selectedDiffPath();
    selectedCommitHash();
    selectedCheckpointId();
    changesSourceMode();
    hunkIndex.set(0);
    confirmAction.set(undefined);
    selectedDiffRange.set(null);
  });

  effect(() => {
    const open = inspectorOpen();
    const tab = reviewTab();
    const id = activeSessionId() ?? "";
    const mode = changesSourceMode();
    if (!open || tab !== "changes") {
      lastGitFetchKey = "";
      lastPatchUpgradeKey = "";
      return;
    }
    if (mode === "checkpoints") {
      lastGitFetchKey = "";
      lastPatchUpgradeKey = "";
      if (id && lastCheckpointSessionId !== id) {
        lastCheckpointSessionId = id;
        void refreshCheckpoints(id);
      }
      return;
    }
    const needsPatchUpgrade = needsDiffPatchUpgrade({
      isGitRepo: gitDiffData()?.isGitRepo,
      patchesLoaded: gitDiffPatchesLoaded(),
    });
    const diffMode = mode === "branch" ? "branch" : "working";
    const gitKey = `${id}:${diffMode}`;
    if (gitKey !== lastGitFetchKey) {
      lastGitFetchKey = gitKey;
      lastPatchUpgradeKey = needsPatchUpgrade ? gitKey : "";
      void refreshGitForActive({ includeDeferred: true });
    } else if (needsPatchUpgrade && lastPatchUpgradeKey !== gitKey) {
      lastPatchUpgradeKey = gitKey;
      void refreshGitForActive({ includeDeferred: true });
    } else if (!needsPatchUpgrade) {
      lastPatchUpgradeKey = "";
    }
    if (id && lastCheckpointSessionId !== id) {
      lastCheckpointSessionId = id;
      void refreshCheckpoints(id);
    }
  });

  const isRegular = () => horizontalSizeClass() === "regular";
  const isScratch = () => activeThreadMeta()?.isolation === "scratch";
  const isGit = () => !isScratch() && gitStatusData()?.isGitRepo === true;
  const hasBaseRef = () => Boolean(activeThreadMeta()?.baseRevision || activeSnapshot()?.agentWorktree?.baseRevision);
  const diffUnavailable = () => isGit() && (gitDiffError() !== undefined || gitDiffData() === undefined);
  const showingGitComparison = () => isGit() && (changesSourceMode() === "working" || changesSourceMode() === "branch");
  const diffCompareError = () => (showingGitComparison() ? gitDiffError() : undefined);
  const dirtyWithoutDiff = () =>
    showingGitComparison() && fileList().length === 0 && (gitStatusData()?.totalChanged ?? 0) > 0;
  const isCleanEmpty = () =>
    fileList().length === 0 && checkpoints().length === 0 && !diffCompareError() && !dirtyWithoutDiff();

  const fileList = computed(() => {
    if (isGit() && changesSourceMode() !== "checkpoints") {
      return (gitDiffData()?.files ?? []).map((f) => ({
        path: f.path,
        kind: f.kind,
        added: f.added,
        removed: f.removed,
        patchText: f.patch ?? "",
        staged: f.staged,
        unstaged: f.unstaged,
        untracked: f.untracked,
      }));
    }
    return activeDiff().files.map((f) => ({
      ...f,
      staged: undefined as boolean | undefined,
      unstaged: undefined as boolean | undefined,
      untracked: undefined as boolean | undefined,
    }));
  });

  const activeFile = computed(() => {
    const chosen = selectedDiffPath();
    const list = fileList();
    if (chosen) return list.find((f) => f.path === chosen) ?? list[0];
    return list[0];
  });

  const selectedStageSet = computed(() => new Set(selectedStagePaths()));

  const selectedCheckpoint = () => {
    const cid = selectedCheckpointId();
    return cid ? checkpoints().find((c) => c.id === cid) : undefined;
  };

  const activePatch = () => {
    if (changesSourceMode() === "history") {
      return selectedCommitPatch();
    }
    if (changesSourceMode() === "checkpoints" || selectedCheckpointId()) {
      return checkpointDiffText();
    }
    return activeFile()?.patchText ?? "";
  };

  const activeLanguage = () =>
    changesSourceMode() === "history"
      ? null
      : (selectedCheckpoint()?.path ?? activeFile()?.path ?? null);

  const activeTargetFilePath = () =>
    changesSourceMode() === "history"
      ? undefined
      : (selectedCheckpoint()?.path ?? activeFile()?.path);

  const selectedOneBasedRange = () => diffLineRangeToOneBased(selectedDiffRange());

  const citeDiffLines = async (range?: DiffLineRange | null) => {
    const targetPath = activeTargetFilePath();
    if (!targetPath) return;
    const oneBased = diffLineRangeToOneBased(range);
    let snippet: string | undefined;
    if (range && diffRef) {
      const raw = await diffRef.selectedText().catch(() => "");
      snippet = trimCitationSnippet(raw);
    }
    citeFileSelectionIntoComposer(
      targetPath,
      oneBased ? { startLine: oneBased.startLine, endLine: oneBased.endLine } : undefined,
      snippet,
    );
    showToast(`已引用 ${formatCitationLabel(targetPath, oneBased)}`);
  };

  const openDiffTargetInFiles = (line?: number) => {
    const targetPath = activeTargetFilePath();
    if (!targetPath) return;
    void openWorkspaceFileAtLine(targetPath, line);
  };

  const hunkCount = computed(() => {
    const patch = activePatch();
    if (!patch) return 0;
    const matches = patch.match(/^@@ /gm);
    return matches ? matches.length : 0;
  });

  const jumpHunk = (delta: number) => {
    const count = hunkCount();
    if (count <= 0 || !diffRef) return;
    const next = (hunkIndex() + delta + count) % count;
    hunkIndex.set(next);
    diffRef.goToHunk(next);
  };

  const handleDiscardSelected = async () => {
    const file = activeFile();
    if (!file) return;
    confirmAction.set(undefined);
    await discardActiveGitFile(file.path);
  };

  const submitCommit = async () => {
    const ok = await commitActiveGit(commitMsg());
    if (ok) commitMsg.set("");
  };

  const submitCommitAndPush = async () => {
    const ok = await commitAndPushActiveGit(commitMsg());
    if (ok) commitMsg.set("");
  };

  const submitNewBranch = async () => {
    const ok = await createActiveGitBranch(newBranchName());
    if (ok) {
      newBranchName.set("");
      newBranchOpen.set(false);
    }
  };

  const submitPr = async () => {
    const title = prTitle().trim() || activeSnapshot()?.title || "";
    const url = await createActiveGitPr({
      title,
      body: prBody().trim() || undefined,
      base: prBase().trim() || undefined,
      draft: prDraft(),
    });
    if (url) {
      prFormOpen.set(false);
      prTitle.set("");
      prBody.set("");
    }
  };

  const effectiveDiffLayout = () =>
    resolveEffectiveDiffLayout({
      requested: diffLayoutMode(),
      isRegular: isRegular(),
      reviewWidth: reviewWidth(),
      compact: props.compact,
    });
  const canSplitDiff = () => effectiveDiffLayout().canSplitDiff;
  const footerBudget = () =>
    computeChangesFooterBudget({
      isRegular: isRegular(),
      containerHeight: containerHeight(),
    });
  const overflowBusyLabel = () => gitOverflowBusyLabel(activeGitAction());
  const toggleFooterForm = (target: "pr" | "branch") => {
    const next = resolveNextFooterForms(
      { prFormOpen: prFormOpen(), newBranchOpen: newBranchOpen() },
      target,
    );
    prFormOpen.set(next.prFormOpen);
    newBranchOpen.set(next.newBranchOpen);
  };

  const gitExtraMenuItems = (): readonly CascadeMenuItem[] => {
    const items: CascadeMenuItem[] = [
      {
        id: "git-branch",
        label: "新建分支…",
        icon: "git-branch",
        onSelect: () => toggleFooterForm("branch"),
      },
      {
        id: "git-pull",
        label: "拉取远端 (Pull)",
        icon: "refresh",
        disabled: gitActionBusy(),
        onSelect: () => void pullActiveGit(),
      },
    ];
    if ((gitStatusData()?.totalChanged ?? 0) > 0) {
      items.push({
        id: "git-stash",
        label: "暂存改动 (Stash)",
        disabled: gitActionBusy(),
        onSelect: () => void stashActiveGit("push"),
      });
    }
    if (stashEntries().length > 0) {
      items.push({
        id: "git-pop",
        label: `恢复暂存 (${stashEntries().length})`,
        disabled: gitActionBusy(),
        onSelect: () => void stashActiveGit("pop"),
      });
    }
    return items;
  };

  const activeFileStageBadge = () => {
    const file = activeFile();
    if (!isGit() || changesSourceMode() !== "working" || !file || selectedCheckpointId()) return undefined;
    return fileStageBadgeZh({
      staged: file.staged,
      unstaged: file.unstaged,
      untracked: file.untracked,
    });
  };

  return (
    <View
      class="min-h-0 flex-1 gap-3 px-4 py-4"
      onLayout={(event) => containerHeight.set(event.bounds.size.height)}
    >
      <View class="flex-row items-center justify-between gap-2">
        <Scroll horizontal class="min-w-0 flex-1" contentClass="flex-row items-center">
          <SegmentedControl
            size="xs"
            accessibilityLabel="变更来源"
            value={!isGit() ? "checkpoints" : changesSourceMode()}
            options={(() => {
              const opts: SegmentedOption<"working" | "branch" | "history" | "checkpoints">[] = [];
              if (isGit()) {
                opts.push({ value: "working", label: "工作区" });
                if (hasBaseRef()) opts.push({ value: "branch", label: "基线", accessibilityLabel: "对比基线分支" });
                opts.push({ value: "history", label: "提交", accessibilityLabel: "提交历史" });
              }
              opts.push({ value: "checkpoints", label: "检查点", accessibilityLabel: "文件检查点" });
              return opts;
            })()}
            onChange={(next) => {
              if (next !== "checkpoints") selectedCheckpointId.set(undefined);
              changesSourceMode.set(next);
              if (next === "history") {
                const first = gitCommitsData()[0];
                if (first && !selectedCommitHash()) void selectCommitForDiff(first.hash);
              }
            }}
          />
        </Scroll>

        <View class="shrink-0 flex-row items-center gap-1">
          <If when={canSplitDiff()}>
            <Button
              variant="ghost"
              size="xs"
              label={diffLayoutMode() === "unified" ? "单栏" : "分栏"}
              onPress={() => diffLayoutMode.set(diffLayoutMode() === "unified" ? "split" : "unified")}
              accessibilityLabel="切换统一或分栏 Diff"
            />
          </If>
          <Button
            variant={diffSoftWrap() ? "secondary" : "ghost"}
            size="xs"
            label={diffSoftWrap() ? "折行" : "滚动"}
            onPress={() => diffSoftWrap.update((v) => !v)}
            accessibilityLabel="切换代码差异自动换行"
            tooltip={diffSoftWrap() ? "已开启自动换行，点击切换为横向滚动" : "已关闭自动换行，点击开启自动换行"}
          />
          <Button
            variant="ghost"
            size="icon"
            class="shrink-0"
            busy={gitLoading() || checkpointsLoading()}
            onPress={() => {
              void refreshGitForActive({ forceNetwork: true });
              void refreshCheckpoints();
            }}
            accessibilityLabel="刷新变更"
            tooltip="刷新"
          >
            <Icon name="refresh" size="xs" tone="muted" />
          </Button>
        </View>
      </View>

      <If when={pendingOutbox().length > 0}>
        <View class="gap-2 rounded-(--radius-lg) border border-border-subtle bg-warning-soft p-3">
          <Text class="text-[12px] font-semibold leading-4 text-foreground tabular-nums">
            待审批外发操作 ({pendingOutbox().length})
          </Text>
          <Each of={pendingOutbox()} key={(item) => item.id}>
            {(item) => (
              <View class="gap-1.5">
                <View class="flex-row items-center justify-between gap-2">
                  <Badge tone="warning" label={outboxKindLabel(item().kind)} />
                  <View class="flex-row items-center gap-1">
                    <Button
                      variant="ghost"
                      size="xs"
                      label="拒绝"
                      disabled={superAgentBusy()}
                      onPress={() => {
                        void decideOutbox(item().id, false).catch((error) => {
                          showToast(errorText(error), { tone: "danger" });
                        });
                      }}
                    />
                    <Button
                      variant="primary"
                      size="xs"
                      label="批准"
                      disabled={superAgentBusy()}
                      onPress={() => {
                        void decideOutbox(item().id, true).catch((error) => {
                          showToast(errorText(error), { tone: "danger" });
                        });
                      }}
                    />
                  </View>
                </View>
                <Text class="text-[12px] leading-4 text-foreground" style={{ numberOfLines: 2 }}>
                  {outboxSummary(item())}
                </Text>
              </View>
            )}
          </Each>
        </View>
      </If>

      <If when={(changesSourceMode() === "working" || changesSourceMode() === "branch") && fileList().length > 0}>
        <Scroll style={{ maxHeight: 140 }} contentClass="gap-0.5">
          <Each of={fileList()} key={(file) => file.path}>
            {(file) => {
              const selected = () => !selectedCheckpointId() && activeFile()?.path === file().path;
              const staged = () => selectedStageSet().has(file().path);
              const stageBadge = () =>
                changesSourceMode() === "working"
                  ? fileStageBadgeZh({
                      staged: file().staged,
                      unstaged: file().unstaged,
                      untracked: file().untracked,
                    })
                  : undefined;
              const counts = () => formatDiffLineCounts(file().added, file().removed);
              return (
                <View class="flex-row items-center gap-1">
                  <If when={isGit() && changesSourceMode() === "working"}>
                    <BaseButton
                      selected={staged()}
                      onPress={() => toggleStagePath(file().path)}
                      accessibilityLabel={ariaToggleStagePath(file().path)}
                      class={`group ${isRegular() ? "size-8 min-h-8" : "size-9 min-h-9"} shrink-0 items-center justify-center rounded-(--radius-sm) hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
                    >
                      <View
                        class={`size-4 items-center justify-center rounded-[4px] border-[1.5px] ${motionClasses.color} ${
                          staged()
                            ? "border-primary bg-primary"
                            : "border-muted-foreground bg-background group-hover:border-foreground"
                        }`}
                      >
                        <If when={staged()}>
                          <Icon name="check" size="xs" tone="inverse" />
                        </If>
                      </View>
                    </BaseButton>
                  </If>
                  <BaseButton
                    selected={selected()}
                    onPress={() => {
                      selectedCheckpointId.set(undefined);
                      selectedDiffPath.set(file().path);
                    }}
                    accessibilityLabel={ariaInspectDiff(file().path)}
                    class={`min-w-0 flex-1 flex-row items-center justify-between gap-2 rounded-(--radius) px-2.5 py-1 ${
                      isRegular() ? "min-h-8" : "min-h-9"
                    } ${motionClasses.color} ${focusRingClass} ${
                      selected() ? "bg-surface-hover" : "bg-transparent hover:bg-surface-hover"
                    }`}
                  >
                    <Text
                      class={`min-w-0 flex-1 font-mono text-[12px] leading-4 ${selected() ? "font-semibold text-foreground" : "text-foreground"}`}
                      style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                    >
                      {compactPath(file().path, 28)}
                    </Text>
                    <View class="shrink-0 flex-row items-center gap-1.5">
                      <If when={stageBadge() !== undefined}>
                        <View
                          class={`rounded-[4px] border px-1.5 py-0.5 ${
                            stageBadge() === "已暂存"
                              ? "border-border-strong bg-surface-raised"
                              : stageBadge() === "未暂存"
                                ? "border-border bg-surface-soft"
                                : "border-border bg-background"
                          }`}
                        >
                          <Text
                            class={`text-[12px] font-medium leading-4 ${
                              stageBadge() === "已暂存" ? "text-foreground" : "text-muted-foreground"
                            }`}
                          >
                            {stageBadge()}
                          </Text>
                        </View>
                      </If>
                      <If when={counts().showAdded}>
                        <Text class="font-mono text-[12px] leading-4 text-success-foreground tabular-nums">{counts().addedText}</Text>
                      </If>
                      <If when={counts().showRemoved}>
                        <Text class="font-mono text-[12px] leading-4 text-danger-foreground tabular-nums">{counts().removedText}</Text>
                      </If>
                      <If when={counts().mutedZero}>
                        <Text class="font-mono text-[12px] leading-4 text-muted-foreground tabular-nums">0</Text>
                      </If>
                    </View>
                  </BaseButton>
                </View>
              );
            }}
          </Each>
        </Scroll>
      </If>

      <If when={changesSourceMode() === "history" && gitCommitsData().length > 0}>
        <Scroll style={{ maxHeight: 140 }} contentClass="gap-0.5">
          <Each of={gitCommitsData()} key={(c) => c.hash}>
            {(commit) => {
              const selected = () => selectedCommitHash() === commit().hash;
              return (
                <BaseButton
                  selected={selected()}
                  onPress={() => void selectCommitForDiff(commit().hash)}
                  accessibilityLabel={ariaInspectCommit(commit().shortHash, commit().subject)}
                  class={`w-full flex-row items-center justify-between gap-2 rounded-(--radius) px-2.5 py-1 ${
                    isRegular() ? "min-h-8" : "min-h-9"
                  } ${motionClasses.color} ${focusRingClass} ${
                    selected() ? "bg-surface-hover" : "bg-transparent hover:bg-surface-hover"
                  }`}
                >
                  <Text class="shrink-0 font-mono text-[12px] leading-4 text-accent-text tabular-nums">
                    {commit().shortHash}
                  </Text>
                  <Text
                    class={`min-w-0 flex-1 text-[13px] leading-5 ${selected() ? "font-semibold text-foreground" : "text-foreground"}`}
                    style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                  >
                    {commit().subject}
                  </Text>
                  <Text class="shrink-0 text-[12px] leading-4 text-muted-foreground tabular-nums">
                    {commit().relativeDate}
                  </Text>
                </BaseButton>
              );
            }}
          </Each>
        </Scroll>
      </If>

      <If when={(changesSourceMode() === "checkpoints" || !isGit()) && checkpoints().length > 0}>
        <Scroll style={{ maxHeight: 140 }} contentClass="gap-0.5">
          <Each of={checkpoints()} key={(cp) => cp.id}>
            {(cp) => {
              const selected = () => selectedCheckpointId() === cp().id;
              return (
                <BaseButton
                  selected={selected()}
                  onPress={() => void selectCheckpoint(cp().id)}
                  accessibilityLabel={ariaViewCheckpoint(cp().path)}
                  class={`w-full flex-row items-center justify-between gap-2 rounded-(--radius) px-2.5 py-1 ${
                    isRegular() ? "min-h-8" : "min-h-9"
                  } ${motionClasses.color} ${focusRingClass} ${
                    selected() ? "bg-surface-hover" : "bg-transparent hover:bg-surface-hover"
                  }`}
                >
                  <Text
                    class="min-w-0 flex-1 font-mono text-[12px] leading-4 text-foreground"
                    style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                  >
                    {compactPath(cp().path, 26)}
                  </Text>
                  <Badge
                    tone={cp().state === "restored" ? "primary" : "neutral"}
                    label={cp().state === "restored" ? "已恢复" : formatTime(cp().createdAt)}
                  />
                </BaseButton>
              );
            }}
          </Each>
        </Scroll>
      </If>

      <If when={selectedCheckpoint() !== undefined && activePatch().trim().length === 0}>
        <View class="flex-row flex-wrap items-center justify-between gap-2 rounded-(--radius-lg) border border-border-subtle bg-surface-soft px-3 py-2">
          <Text class="min-w-0 flex-1 font-mono text-[12px] leading-4 text-muted-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
            {selectedCheckpoint()!.path}
          </Text>
          <If when={selectedCheckpoint()!.state === "completed"}>
            <InlineConfirm
              armed={confirmAction() === `restore:${selectedCheckpoint()!.id}`}
              onArmedChange={(armed) => confirmAction.set(armed ? `restore:${selectedCheckpoint()!.id}` : undefined)}
              variant="secondary"
              size="xs"
              label={checkpointBusy() ? "正在恢复…" : "恢复"}
              confirmLabel="确认恢复"
              busy={checkpointBusy()}
              disabled={checkpointBusy()}
              onConfirm={() => void restoreCheckpoint(selectedCheckpoint()!.id)}
            />
          </If>
        </View>
      </If>

      <If
        when={activePatch().trim().length > 0}
        else={(
          <EmptyState
            icon={diffCompareError() ? "alert" : isCleanEmpty() ? "check" : "git-branch"}
            iconTone={diffCompareError() ? "warning" : isCleanEmpty() ? "success" : "muted"}
            title={
              diffCompareError()
                ? "无法加载对比 Diff"
                : dirtyWithoutDiff()
                  ? (gitLoading() ? "正在加载对比…" : "当前对比无差异")
                  : isCleanEmpty()
                    ? "工作区干净"
                    : checkpointBusy() || gitLoading()
                      ? "正在加载 Diff…"
                      : "请选择文件或检查点"
            }
            description={
              diffCompareError()
                ? diffCompareError()
                : dirtyWithoutDiff() && !gitLoading()
                  ? "工作区仍有未提交变更，可切回「工作区」查看"
                  : isCleanEmpty()
                    ? "当前分支没有未提交变更"
                    : undefined
            }
          />
        )}
      >
        <View
          class="min-h-0 flex-1 overflow-hidden rounded-(--radius-xl) border border-code-border bg-code"
          style={{ minHeight: footerBudget().diffMinHeight }}
        >
          <View
            class="flex-row flex-wrap items-center justify-between gap-x-2 gap-y-1.5 border-b border-code-border bg-surface-soft px-3 py-1.5"
            style={{ minHeight: isRegular() ? 36 : 40 }}
          >
            <View class="min-w-[120px] flex-1 flex-row items-center gap-2">
              <Text
                class="min-w-0 shrink font-mono text-[12px] font-medium leading-4 text-foreground"
                style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
              >
                {activeTargetFilePath()
                  ? compactPath(activeTargetFilePath()!, 28)
                  : (selectedCommitHash() ? `提交 ${selectedCommitHash()!.slice(0, 7)}` : "变更详情")}
              </Text>
              <If when={activeFileStageBadge() !== undefined}>
                <Badge
                  tone={activeFileStageBadge() === "已暂存" ? "outline" : "neutral"}
                  label={activeFileStageBadge()!}
                />
              </If>
            </View>
            <View class="flex-row flex-wrap items-center gap-1">
              <If when={selectedCheckpoint()?.state === "completed"}>
                <InlineConfirm
                  armed={confirmAction() === `restore:${selectedCheckpoint()!.id}`}
                  onArmedChange={(armed) => confirmAction.set(armed ? `restore:${selectedCheckpoint()!.id}` : undefined)}
                  variant="secondary"
                  size="xs"
                  label={checkpointBusy() ? "正在恢复…" : "恢复"}
                  confirmLabel="确认恢复"
                  busy={checkpointBusy()}
                  disabled={checkpointBusy()}
                  onConfirm={() => void restoreCheckpoint(selectedCheckpoint()!.id)}
                />
              </If>
              <If when={hunkCount() > 1}>
                <View class="flex-row items-center gap-0.5">
                  <Button
                    variant="ghost"
                    size="xs"
                    label="上一段"
                    onPress={() => jumpHunk(-1)}
                    accessibilityLabel={ARIA_LABELS.prevHunk}
                  />
                  <Text class="px-1 font-mono text-[12px] leading-4 text-muted-foreground tabular-nums">
                    {(hunkIndex() % Math.max(1, hunkCount())) + 1}/{hunkCount()}
                  </Text>
                  <Button
                    variant="ghost"
                    size="xs"
                    label="下一段"
                    onPress={() => jumpHunk(1)}
                    accessibilityLabel={ARIA_LABELS.nextHunk}
                  />
                </View>
              </If>
              <If when={activeTargetFilePath() !== undefined && selectedOneBasedRange() === undefined}>
                <Button
                  variant="ghost"
                  size="xs"
                  label="在文件中打开"
                  onPress={() => openDiffTargetInFiles()}
                  accessibilityLabel={ariaOpenFileAtLine(activeTargetFilePath()!, undefined, "在文件中打开")}
                />
              </If>
              <If when={isGit() && changesSourceMode() === "working" && activeFile() !== undefined && !selectedCheckpointId()}>
                <InlineConfirm
                  armed={confirmAction() === `discard:${activeFile()!.path}`}
                  onArmedChange={(armed) => confirmAction.set(armed ? `discard:${activeFile()!.path}` : undefined)}
                  variant="ghost"
                  size="xs"
                  label="丢弃变更"
                  confirmLabel="确认丢弃"
                  busy={isGitActionBusy(activeGitAction(), "discard")}
                  disabled={gitActionBusy()}
                  accessibilityLabel={ARIA_LABELS.discardFileChanges}
                  onConfirm={() => void handleDiscardSelected()}
                />
              </If>
            </View>
          </View>
          <If when={selectedOneBasedRange() !== undefined && activeTargetFilePath() !== undefined}>
            <View class="flex-row items-center justify-between gap-2 border-b border-code-border bg-surface-soft px-3 py-1.5">
              <Button
                variant="secondary"
                size="xs"
                class="min-w-0 shrink"
                label={`引用到对话 (${formatCitationLabel(compactPath(activeTargetFilePath()!, 20), selectedOneBasedRange())})`}
                onPress={() => void citeDiffLines(selectedDiffRange())}
                accessibilityLabel={ariaCiteLines(
                  activeTargetFilePath()!,
                  selectedOneBasedRange()?.startLine,
                  selectedOneBasedRange()?.endLine,
                  `引用到对话 (${formatCitationLabel(compactPath(activeTargetFilePath()!, 20), selectedOneBasedRange())})`,
                )}
              />
              <View class="shrink-0 flex-row items-center gap-1">
                <Button
                  variant="ghost"
                  size="xs"
                  label="在文件中打开"
                  onPress={() => openDiffTargetInFiles(selectedOneBasedRange()?.startLine)}
                  accessibilityLabel={ariaOpenFileAtLine(
                    activeTargetFilePath()!,
                    selectedOneBasedRange()?.startLine,
                    "在文件中打开",
                  )}
                />
                <Button
                  variant="ghost"
                  size="icon"
                  onPress={() => {
                    diffRef?.setSelectedLines(null);
                    selectedDiffRange.set(null);
                  }}
                  accessibilityLabel="取消选区"
                  tooltip="取消选区"
                >
                  <Icon name="close" size="xs" tone="muted" />
                </Button>
              </View>
            </View>
          </If>
          <View class="min-h-0 flex-1" style={{ minHeight: footerBudget().diffViewMinHeight }}>
            <DiffView
              ref={(ref) => { diffRef = ref; }}
              patch={activePatch()}
              language={activeLanguage()}
              layout={effectiveDiffLayout().layout}
              background={false}
              softWrap={diffSoftWrap()}
              classes={MONOCHROME_DIFF_CLASSES}
              styles={monochromeDiffStyles()}
              fontSize={12}
              lineHeight={19}
              onLineSelectionChange={(event) => selectedDiffRange.set(event.range)}
              renderAddAnnotation={(range) => {
                const targetPath = activeTargetFilePath();
                const oneBased = diffLineRangeToOneBased(range);
                return (
                  <BaseButton
                    onPress={() => void citeDiffLines(range)}
                    accessibilityLabel={
                      targetPath
                        ? ariaCiteLines(targetPath, oneBased?.startLine, oneBased?.endLine)
                        : ARIA_LABELS.citeDiffSelection
                    }
                    tooltip="引用此行到对话"
                    class={`group size-6 min-h-6 min-w-6 items-center justify-center rounded-[6px] bg-transparent ${motionClasses.color} ${focusRingClass}`}
                  >
                    <View class={`size-4 items-center justify-center rounded-[4px] bg-foreground group-hover:bg-foreground/85 ${motionClasses.color}`}>
                      <Text class="font-mono text-[12px] font-semibold leading-none text-background">+</Text>
                    </View>
                  </BaseButton>
                );
              }}
              class="h-full w-full"
            />
          </View>
        </View>
      </If>

      <If when={isGit()}>
        <View class="shrink-0 gap-2.5 border-t border-border-subtle pt-3">
          <If when={prStatusData()?.hasPr === true}>
            <View class="flex-row items-center justify-between gap-2 rounded-(--radius-lg) border border-border-subtle bg-surface-soft px-3 py-2">
              <View class="min-w-0 flex-1 gap-1">
                <View class="flex-row items-center gap-1.5">
                  <Badge
                    tone={prStatusData()?.state === "OPEN" ? "primary" : prStatusData()?.state === "MERGED" ? "success" : "neutral"}
                    label={`PR #${prStatusData()?.number ?? ""}`}
                  />
                  <If when={(prStatusData()?.checks?.total ?? 0) > 0}>
                    <Badge
                      tone={
                        (prStatusData()?.checks?.failed ?? 0) > 0
                          ? "danger"
                          : (prStatusData()?.checks?.pending ?? 0) > 0
                            ? "warning"
                            : "success"
                      }
                      label={`CI ${prStatusData()!.checks!.passed}/${prStatusData()!.checks!.total}`}
                    />
                  </If>
                </View>
                <Text class="text-[12px] leading-4 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                  {prStatusData()?.title ?? ""}
                </Text>
              </View>
              <Button
                variant="ghost"
                size="xs"
                icon="copy"
                label="复制链接"
                onPress={() => {
                  const url = prStatusData()?.url;
                  if (url) {
                    void Clipboard.writeText(url);
                    showToast("已复制 PR 链接");
                  }
                }}
              />
            </View>
          </If>

          <If when={gitActionError() !== undefined}>
            <Text class="text-[12px] leading-4 text-danger-foreground" role="alert">
              {gitActionError()}
            </Text>
          </If>
          <StatusMessage
            politeness="polite"
            when={gitActionMessage() !== undefined}
            class={gitActionMessage() !== undefined ? undefined : "sr-only"}
          >
            <View class="flex-row items-center justify-between gap-2">
              <Text class="min-w-0 flex-1 text-[12px] leading-4 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                {gitActionMessage()}
              </Text>
              <If when={lastCreatedPrUrl() !== undefined}>
                <Button
                  variant="ghost"
                  size="xs"
                  icon="copy"
                  label="复制链接"
                  onPress={() => {
                    const url = lastCreatedPrUrl();
                    if (url) void Clipboard.writeText(url);
                  }}
                />
              </If>
            </View>
          </StatusMessage>

          <If when={overflowBusyLabel() !== undefined}>
            <View role="status" class="flex-row items-center gap-2">
              <View class="size-1.5 shrink-0 rounded-full bg-primary animate-pulse motion-reduce:animate-none" />
              <Text
                class="min-w-0 flex-1 text-[12px] leading-4 text-muted-foreground"
                style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
              >
                {overflowBusyLabel()}
              </Text>
            </View>
          </If>

          <If when={prFormOpen() || newBranchOpen()}>
            <Scroll
              class="min-h-0"
              style={{ maxHeight: footerBudget().expandableMaxHeight }}
              contentClass="gap-2.5"
            >
              <If when={prFormOpen()}>
                <View class="gap-2 rounded-(--radius-lg) border border-border-subtle bg-surface-soft p-3">
                  <FormField label="PR 标题" density="compact">
                    <FormInput
                      size="compact"
                      value={prTitle()}
                      onChange={(e) => prTitle.set(e.value)}
                      placeholder={activeSnapshot()?.title || "PR 标题"}
                      accessibilityLabel="PR 标题"
                      class="text-[13px]"
                    />
                  </FormField>
                  <FormField label="PR 描述" density="compact">
                    <FormInput
                      size="compact"
                      multiline
                      value={prBody()}
                      onChange={(e) => prBody.set(e.value)}
                      placeholder="PR 变更说明（可选）…"
                      accessibilityLabel="PR 描述"
                      style={{ minHeight: 56, maxHeight: 110 }}
                    />
                  </FormField>
                  <View class="flex-row items-end gap-2">
                    <FormField label="PR 目标分支" density="compact" class="min-w-0 flex-1">
                      <FormInput
                        size="compact"
                        value={prBase()}
                        onChange={(e) => prBase.set(e.value)}
                        placeholder="目标分支（默认）"
                        accessibilityLabel="PR 目标分支"
                        class="font-mono"
                      />
                    </FormField>
                    <Button
                      variant={prDraft() ? "secondary" : "ghost"}
                      size="xs"
                      label="草稿"
                      onPress={() => prDraft.update((v) => !v)}
                    />
                    <Button
                      variant="primary"
                      size="xs"
                      label="创建 PR"
                      busy={isGitActionBusy(activeGitAction(), "create-pr")}
                      disabled={gitActionBusy()}
                      onPress={() => void submitPr()}
                    />
                  </View>
                </View>
              </If>

              <If when={newBranchOpen()}>
                <View class="flex-row items-end gap-2 rounded-(--radius-lg) border border-border-subtle bg-surface-soft p-2.5">
                  <FormField label="新分支名称" density="compact" class="min-w-0 flex-1">
                    <FormInput
                      size="compact"
                      value={newBranchName()}
                      onChange={(e) => newBranchName.set(e.value)}
                      onSubmit={() => { if (newBranchName().trim()) void submitNewBranch(); }}
                      placeholder="输入新分支名，例如 feat/xxx"
                      accessibilityLabel="新分支名称"
                      class="font-mono"
                    />
                  </FormField>
                  <Button
                    variant="primary"
                    size="xs"
                    label="创建"
                    busy={isGitActionBusy(activeGitAction(), "create-branch")}
                    disabled={!newBranchName().trim() || gitActionBusy()}
                    onPress={() => void submitNewBranch()}
                  />
                </View>
              </If>
            </Scroll>
          </If>

          <View class="flex-row items-end gap-2">
            <FormField label="提交信息" density="compact" class="min-w-0 flex-1">
              <FormInput
                size="compact"
                value={commitMsg()}
                onChange={(event) => commitMsg.set(event.value)}
                onSubmit={() => { if (commitMsg().trim()) void submitCommit(); }}
                placeholder="输入提交信息…"
                accessibilityLabel="提交信息"
                class="text-[13px]"
                style={{ minHeight: isRegular() ? 32 : 36 }}
              />
            </FormField>
            <Button
              variant="ghost"
              size="icon"
              class="shrink-0"
              disabled={(gitStatusData()?.totalChanged ?? 0) === 0 || diffUnavailable()}
              onPress={() => commitMsg.set(suggestCommitMessage())}
              accessibilityLabel="生成建议提交信息"
              tooltip="自动生成提交信息"
            >
              <Icon name="sparkles" size="xs" tone="muted" />
            </Button>
            <Button
              variant="primary"
              size="sm"
              label={selectedStagePaths().length > 0 ? `提交 (${selectedStagePaths().length})` : "提交"}
              disabled={!commitMsg().trim() || gitActionBusy() || (gitStatusData()?.totalChanged ?? 0) === 0 || diffUnavailable()}
              busy={isGitActionBusy(activeGitAction(), "commit")}
              onPress={() => void submitCommit()}
            />
          </View>

          <View class="flex-row flex-wrap items-center justify-between gap-2">
            <View class="min-w-0 flex-1 flex-row items-center gap-1.5">
              <Text class="min-w-0 flex-1 font-mono text-[12px] leading-4 text-muted-foreground tabular-nums" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                {gitStatusData()?.branch ?? "HEAD"}
                {(gitStatusData()?.ahead ?? 0) > 0 ? ` · 领先 ${gitStatusData()!.ahead}` : ""}
                {(gitStatusData()?.behind ?? 0) > 0 ? ` · 落后 ${gitStatusData()!.behind}` : ""}
              </Text>
            </View>
            <View class="flex-row items-center gap-1.5">
              <If when={isGitActionBusy(activeGitAction(), "commit-and-push") || (commitMsg().trim().length > 0 && (gitStatusData()?.totalChanged ?? 0) > 0 && !diffUnavailable())}>
                <Button
                  variant="secondary"
                  size="sm"
                  label="提交并推送"
                  busy={isGitActionBusy(activeGitAction(), "commit-and-push")}
                  disabled={gitActionBusy()}
                  onPress={() => void submitCommitAndPush()}
                />
              </If>
              <Button
                variant="secondary"
                size="sm"
                label="推送"
                busy={isGitActionBusy(activeGitAction(), "push")}
                disabled={gitActionBusy()}
                onPress={() => void pushActiveGit()}
              />
              <Button
                variant={prFormOpen() ? "secondary" : "outline"}
                size="sm"
                icon="arrow-up-right"
                label={prStatusData()?.hasPr ? `PR #${prStatusData()!.number ?? ""}` : "创建 PR"}
                disabled={gitActionBusy()}
                onPress={() => {
                  const existingUrl = prStatusData()?.url;
                  if (prStatusData()?.hasPr && existingUrl) {
                    const safeUrl = parseSafeHttpUrl(existingUrl);
                    if (!safeUrl) {
                      showToast("不支持打开该 PR 链接协议", { tone: "danger" });
                      return;
                    }
                    void openUrl(safeUrl).catch(() => {
                      void Clipboard.writeText(safeUrl);
                      showToast("已复制 PR 链接");
                    });
                    return;
                  }
                  if (!prTitle().trim() && activeSnapshot()?.title) prTitle.set(activeSnapshot()!.title);
                  toggleFooterForm("pr");
                }}
              />
              <CascadeMenu
                items={gitExtraMenuItems()}
                placement="top"
                align="end"
                accessibilityLabel="更多 Git 操作"
                trigger={<Icon name="more" size="xs" tone="muted" />}
              />
            </View>
          </View>
        </View>
      </If>
    </View>
  );
}
