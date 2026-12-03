import { Clipboard, effect, horizontalSizeClass, Scroll, signal, Text, View } from "nsh";
import { Button as BaseButton, DiffView, type DiffViewRef, Input } from "nsh/base";
import { compactPath, formatTime, oneLine } from "../../format";
import {
  changesSourceMode,
  checkpointBusy,
  checkpointDiffText,
  checkpoints,
  checkpointsLoading,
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
  gitLoading,
  gitStatusData,
  lastCreatedPrUrl,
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
  superAgentBusy,
} from "../../store";
import { focusRingClass, motionClasses, textClasses } from "../../theme";
import { Badge, Button, EmptyState, Icon, SegmentedControl, type SegmentedOption } from "../../ui";

function outboxSummary(item: ReturnType<typeof pendingOutbox>[number]): string {
  if (item.kind === "pull_request") return String(item.body.title ?? "Pull request");
  if (item.kind === "push") return `push ${String(item.body.branch ?? "")}`;
  if (item.kind === "label") return `labels: ${Array.isArray(item.body.labels) ? item.body.labels.join(", ") : ""}`;
  return oneLine(String(item.body.text ?? ""), 80);
}

export function ChangesTab() {
  let diffRef: DiffViewRef | undefined;
  const commitMsg = signal("");
  const prFormOpen = signal(false);
  const prTitle = signal("");
  const prBase = signal("");
  const prDraft = signal(false);
  const newBranchOpen = signal(false);
  const newBranchName = signal("");
  const hunkIndex = signal(0);
  const confirmDiscardPath = signal<string | undefined>();

  effect(() => {
    const id = activeSessionId();
    const mode = changesSourceMode();
    if (inspectorOpen() && reviewTab() === "changes" && id) {
      if (mode === "checkpoints") {
        void refreshCheckpoints(id);
      } else {
        void refreshGitForActive();
        void refreshCheckpoints(id);
      }
    }
  });

  const isRegular = () => horizontalSizeClass() === "regular";
  const isScratch = () => activeThreadMeta()?.isolation === "scratch";
  const isGit = () => !isScratch() && gitStatusData()?.isGitRepo === true;
  const hasBaseRef = () => Boolean(activeThreadMeta()?.baseRevision || activeSnapshot()?.agentWorktree?.baseRevision);

  const fileList = () => {
    if (isGit() && changesSourceMode() !== "checkpoints") {
      return (gitDiffData()?.files ?? []).map((f) => ({
        path: f.path,
        kind: f.kind,
        added: f.added,
        removed: f.removed,
        patchText: f.patch,
      }));
    }
    return activeDiff().files;
  };

  const activeFile = () => {
    const chosen = selectedDiffPath();
    const list = fileList();
    if (chosen) return list.find((f) => f.path === chosen) ?? list[0];
    return list[0];
  };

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

  const hunkCount = () => {
    const patch = activePatch();
    if (!patch) return 0;
    const matches = patch.match(/^@@ /gm);
    return matches ? matches.length : 0;
  };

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
    if (confirmDiscardPath() !== file.path) {
      confirmDiscardPath.set(file.path);
      return;
    }
    confirmDiscardPath.set(undefined);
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
      base: prBase().trim() || undefined,
      draft: prDraft(),
    });
    if (url) {
      prFormOpen.set(false);
      prTitle.set("");
    }
  };

  return (
    <View class="min-h-0 flex-1 gap-2.5 px-3 py-3">
      <View class="flex-row items-center justify-between gap-1.5">
        <Scroll horizontal class="min-w-0 flex-1" contentClass="flex-row items-center">
          <SegmentedControl
            size="xs"
            accessibilityLabel="Changes source"
            value={!isGit() ? "checkpoints" : changesSourceMode()}
            options={(() => {
              const opts: SegmentedOption<"working" | "branch" | "history" | "checkpoints">[] = [];
              if (isGit()) {
                opts.push({ value: "working", label: "Working" });
                if (hasBaseRef()) opts.push({ value: "branch", label: "Base", accessibilityLabel: "Compare against base branch" });
                opts.push({ value: "history", label: "Log", accessibilityLabel: "Commit history" });
              }
              opts.push({ value: "checkpoints", label: "Saved", accessibilityLabel: "File checkpoints" });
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
          <If when={isRegular()}>
            <BaseButton
              onPress={() => diffLayoutMode.set(diffLayoutMode() === "unified" ? "split" : "unified")}
              accessibilityLabel="Toggle unified or split diff"
              class={`rounded-(--radius) border border-border-subtle bg-background px-2 py-0.5 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
            >
              <Text class="text-[10.5px] font-medium leading-4 text-muted-foreground">
                {diffLayoutMode() === "unified" ? "Unified" : "Split"}
              </Text>
            </BaseButton>
          </If>
          <Button
            variant="ghost"
            size="icon"
            class="size-6 min-h-6 shrink-0"
            busy={gitLoading() || checkpointsLoading()}
            onPress={() => {
              void refreshGitForActive({ forceNetwork: true });
              void refreshCheckpoints();
            }}
            accessibilityLabel="Refresh diff"
            tooltip="Refresh"
          >
            <Icon name="refresh" size="xs" tone="muted" />
          </Button>
        </View>
      </View>

      <If when={pendingOutbox().length > 0}>
        <View class="gap-1.5 rounded-(--radius-lg) bg-warning-soft p-2.5">
          <Text class="text-[11px] font-semibold leading-4 text-foreground">
            Outbox approvals ({pendingOutbox().length})
          </Text>
          <Each of={pendingOutbox()} key={(item) => item.id}>
            {(item) => (
              <View class="gap-1">
                <View class="flex-row items-center justify-between gap-2">
                  <Badge tone="warning" label={item().kind} />
                  <View class="flex-row items-center gap-1">
                    <Button
                      variant="ghost"
                      size="xs"
                      label="Reject"
                      disabled={superAgentBusy()}
                      onPress={() => void decideOutbox(item().id, false)}
                    />
                    <Button
                      variant="primary"
                      size="xs"
                      label="Approve"
                      disabled={superAgentBusy()}
                      onPress={() => void decideOutbox(item().id, true)}
                    />
                  </View>
                </View>
                <Text class="text-[11px] leading-4 text-foreground" style={{ numberOfLines: 2 }}>
                  {outboxSummary(item())}
                </Text>
              </View>
            )}
          </Each>
        </View>
      </If>

      <If when={(changesSourceMode() === "working" || changesSourceMode() === "branch") && fileList().length > 0}>
        <Scroll style={{ maxHeight: 132 }} contentClass="gap-0.5">
          <Each of={fileList()} key={(file) => file.path}>
            {(file) => {
              const selected = () => !selectedCheckpointId() && activeFile()?.path === file().path;
              const staged = () => selectedStagePaths().includes(file().path);
              return (
                <View class="flex-row items-center gap-1">
                  <If when={isGit() && changesSourceMode() === "working"}>
                    <BaseButton
                      selected={staged()}
                      onPress={() => toggleStagePath(file().path)}
                      accessibilityLabel={`Toggle commit selection for ${file().path}`}
                      class={`size-5 shrink-0 items-center justify-center rounded-(--radius-sm) ${motionClasses.color} ${focusRingClass} ${
                        staged() ? "bg-primary-soft" : "bg-surface-soft hover:bg-surface-hover"
                      }`}
                    >
                      <If when={staged()}>
                        <Icon name="check" size="xs" tone="accent" />
                      </If>
                    </BaseButton>
                  </If>
                  <BaseButton
                    selected={selected()}
                    onPress={() => {
                      selectedCheckpointId.set(undefined);
                      selectedDiffPath.set(file().path);
                    }}
                    accessibilityLabel={`Inspect diff for ${file().path}`}
                    class={`min-w-0 flex-1 flex-row items-center justify-between gap-2 rounded-(--radius) px-2 py-1 ${motionClasses.color} ${focusRingClass} ${
                      selected() ? "bg-surface-hover" : "bg-transparent hover:bg-surface-hover"
                    }`}
                  >
                    <Text
                      class={`min-w-0 flex-1 font-mono text-[11px] leading-4 ${selected() ? "font-semibold text-foreground" : "text-foreground"}`}
                      style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                    >
                      {compactPath(file().path, 30)}
                    </Text>
                    <View class="flex-row items-center gap-1.5">
                      <Text class="font-mono text-[10.5px] leading-4 text-success-foreground">+{file().added}</Text>
                      <Text class="font-mono text-[10.5px] leading-4 text-danger-foreground">-{file().removed}</Text>
                    </View>
                  </BaseButton>
                </View>
              );
            }}
          </Each>
        </Scroll>
      </If>

      <If when={changesSourceMode() === "history" && gitCommitsData().length > 0}>
        <Scroll style={{ maxHeight: 132 }} contentClass="gap-0.5">
          <Each of={gitCommitsData()} key={(c) => c.hash}>
            {(commit) => {
              const selected = () => selectedCommitHash() === commit().hash;
              return (
                <BaseButton
                  selected={selected()}
                  onPress={() => void selectCommitForDiff(commit().hash)}
                  accessibilityLabel={`Inspect commit ${commit().shortHash}: ${commit().subject}`}
                  class={`w-full flex-row items-center justify-between gap-2 rounded-(--radius) px-2 py-1 ${motionClasses.color} ${focusRingClass} ${
                    selected() ? "bg-surface-hover" : "bg-transparent hover:bg-surface-hover"
                  }`}
                >
                  <Text class="shrink-0 font-mono text-[10.5px] leading-4 text-primary">
                    {commit().shortHash}
                  </Text>
                  <Text
                    class={`min-w-0 flex-1 text-[11px] leading-4 ${selected() ? "font-semibold text-foreground" : "text-foreground"}`}
                    style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                  >
                    {commit().subject}
                  </Text>
                  <Text class="shrink-0 text-[10px] leading-4 text-muted-foreground">
                    {commit().relativeDate}
                  </Text>
                </BaseButton>
              );
            }}
          </Each>
        </Scroll>
      </If>

      <If when={(changesSourceMode() === "checkpoints" || !isGit()) && checkpoints().length > 0}>
        <Scroll style={{ maxHeight: 132 }} contentClass="gap-0.5">
          <Each of={checkpoints()} key={(cp) => cp.id}>
            {(cp) => {
              const selected = () => selectedCheckpointId() === cp().id;
              return (
                <BaseButton
                  selected={selected()}
                  onPress={() => void selectCheckpoint(cp().id)}
                  accessibilityLabel={`View checkpoint for ${cp().path}`}
                  class={`w-full flex-row items-center justify-between gap-2 rounded-(--radius) px-2 py-1 ${motionClasses.color} ${focusRingClass} ${
                    selected() ? "bg-surface-hover" : "bg-transparent hover:bg-surface-hover"
                  }`}
                >
                  <Text
                    class="min-w-0 flex-1 font-mono text-[11px] leading-4 text-foreground"
                    style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                  >
                    {compactPath(cp().path, 26)}
                  </Text>
                  <Badge
                    tone={cp().state === "restored" ? "primary" : "neutral"}
                    label={cp().state === "restored" ? "Restored" : formatTime(cp().createdAt)}
                  />
                </BaseButton>
              );
            }}
          </Each>
        </Scroll>
      </If>

      <If when={selectedCheckpoint() !== undefined}>
        <View class="flex-row items-center justify-between gap-2">
          <Text class="min-w-0 flex-1 font-mono text-[11px] leading-4 text-muted-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
            {selectedCheckpoint()!.path}
          </Text>
          <If when={selectedCheckpoint()!.state === "completed"}>
            <Button
              variant="secondary"
              size="xs"
              label={checkpointBusy() ? "Restoring…" : "Restore"}
              busy={checkpointBusy()}
              disabled={checkpointBusy()}
              onPress={() => void restoreCheckpoint(selectedCheckpoint()!.id)}
            />
          </If>
        </View>
      </If>

      <If
        when={activePatch().trim().length > 0}
        else={(
          <EmptyState
            icon={fileList().length === 0 && checkpoints().length === 0 ? "check" : "git-branch"}
            iconTone={fileList().length === 0 && checkpoints().length === 0 ? "success" : "muted"}
            title={fileList().length === 0 && checkpoints().length === 0
              ? "Clean working tree"
              : checkpointBusy() || gitLoading()
                ? "Loading diff…"
                : "Select a file or checkpoint"}
            description={fileList().length === 0 && checkpoints().length === 0
              ? "No uncommitted changes on this branch"
              : undefined}
          />
        )}
      >
        <View class="min-h-0 flex-1 gap-1.5">
          <If when={hunkCount() > 1 || (isGit() && changesSourceMode() === "working" && activeFile() !== undefined)}>
            <View class="flex-row items-center justify-between gap-2">
              <If when={hunkCount() > 1} else={<View />}>
                <View class="flex-row items-center gap-1">
                  <Button
                    variant="ghost"
                    size="xs"
                    label="Prev"
                    onPress={() => jumpHunk(-1)}
                    accessibilityLabel="Previous diff hunk"
                  />
                  <Text class="font-mono text-[10.5px] leading-4 text-muted-foreground">
                    {(hunkIndex() % Math.max(1, hunkCount())) + 1}/{hunkCount()}
                  </Text>
                  <Button
                    variant="ghost"
                    size="xs"
                    label="Next"
                    onPress={() => jumpHunk(1)}
                    accessibilityLabel="Next diff hunk"
                  />
                </View>
              </If>
              <If when={isGit() && changesSourceMode() === "working" && activeFile() !== undefined}>
                <Button
                  variant={confirmDiscardPath() === activeFile()?.path ? "danger" : "ghost"}
                  size="xs"
                  label={confirmDiscardPath() === activeFile()?.path ? "Confirm discard" : "Discard"}
                  disabled={gitActionBusy()}
                  onPress={() => void handleDiscardSelected()}
                  accessibilityLabel="Discard working tree changes for selected file"
                />
              </If>
            </View>
          </If>
          <View class="min-h-0 flex-1 overflow-hidden rounded-(--radius-lg) bg-code">
            <DiffView
              ref={(ref) => { diffRef = ref; }}
              patch={activePatch()}
              language={activeLanguage()}
              layout={isRegular() ? diffLayoutMode() : "unified"}
              fontSize={11}
              lineHeight={17}
              class="h-full w-full"
            />
          </View>
        </View>
      </If>

      <If when={isGit()}>
        <View class="gap-2 pt-1">
          <If when={prStatusData()?.hasPr === true}>
            <View class="flex-row items-center justify-between gap-2 rounded-(--radius-lg) bg-surface-soft px-2.5 py-1.5">
              <View class="min-w-0 flex-1 gap-0.5">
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
                <Text class="text-[11px] leading-4 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                  {prStatusData()?.title ?? ""}
                </Text>
              </View>
              <Button
                variant="ghost"
                size="xs"
                icon="copy"
                label="URL"
                onPress={() => {
                  const url = prStatusData()?.url;
                  if (url) {
                    void Clipboard.writeText(url);
                    showToast("Copied PR URL");
                  }
                }}
              />
            </View>
          </If>

          <If when={gitActionError() !== undefined}>
            <Text class="text-[11px] leading-4 text-danger-foreground" role="alert">
              {gitActionError()}
            </Text>
          </If>
          <If when={gitActionMessage() !== undefined}>
            <View class="flex-row items-center justify-between gap-2">
              <Text class="min-w-0 flex-1 text-[11px] leading-4 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                {gitActionMessage()}
              </Text>
              <If when={lastCreatedPrUrl() !== undefined}>
                <Button
                  variant="ghost"
                  size="xs"
                  icon="copy"
                  label="Copy URL"
                  onPress={() => {
                    const url = lastCreatedPrUrl();
                    if (url) void Clipboard.writeText(url);
                  }}
                />
              </If>
            </View>
          </If>

          <If when={prFormOpen()}>
            <View class="gap-1.5 rounded-(--radius-lg) bg-surface-soft p-2.5">
              <Input
                value={prTitle()}
                onChange={(e) => prTitle.set(e.value)}
                placeholder={activeSnapshot()?.title || "PR title"}
                accessibilityLabel="Pull request title"
                class="rounded-(--radius) border border-input bg-background px-2 py-1 text-[11.5px] leading-4 text-foreground"
              />
              <View class="flex-row items-center gap-1.5">
                <Input
                  value={prBase()}
                  onChange={(e) => prBase.set(e.value)}
                  placeholder="Base branch (default)"
                  accessibilityLabel="PR base branch"
                  class="min-w-0 flex-1 rounded-(--radius) border border-input bg-background px-2 py-1 font-mono text-[11px] leading-4 text-foreground"
                />
                <Button
                  variant={prDraft() ? "secondary" : "ghost"}
                  size="xs"
                  label="Draft"
                  onPress={() => prDraft.update((v) => !v)}
                />
                <Button
                  variant="primary"
                  size="xs"
                  label="Create"
                  busy={gitActionBusy()}
                  disabled={gitActionBusy()}
                  onPress={() => void submitPr()}
                />
              </View>
            </View>
          </If>

          <If when={newBranchOpen()}>
            <View class="flex-row items-center gap-1.5 rounded-(--radius-lg) bg-surface-soft p-2">
              <Input
                value={newBranchName()}
                onChange={(e) => newBranchName.set(e.value)}
                onSubmit={() => { if (newBranchName().trim()) void submitNewBranch(); }}
                placeholder="feat/new-branch"
                accessibilityLabel="New branch name"
                class="min-w-0 flex-1 rounded-(--radius) border border-input bg-background px-2 py-1 font-mono text-[11px] leading-4 text-foreground"
              />
              <Button
                variant="primary"
                size="xs"
                label="Create"
                disabled={!newBranchName().trim() || gitActionBusy()}
                onPress={() => void submitNewBranch()}
              />
            </View>
          </If>

          <View class="flex-row items-center gap-1.5">
            <Input
              value={commitMsg()}
              onChange={(event) => commitMsg.set(event.value)}
              onSubmit={() => { if (commitMsg().trim()) void submitCommit(); }}
              placeholder="Commit message…"
              accessibilityLabel="Commit message"
              class="min-w-0 flex-1 rounded-(--radius) border border-input bg-background px-2 py-1 text-[11.5px] leading-4 text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            />
            <Button
              variant="ghost"
              size="icon"
              class="size-6 min-h-6 shrink-0"
              disabled={(gitStatusData()?.totalChanged ?? 0) === 0}
              onPress={() => commitMsg.set(suggestCommitMessage())}
              accessibilityLabel="Suggest commit message"
              tooltip="Auto-generate commit message"
            >
              <Icon name="sparkles" size="xs" tone="muted" />
            </Button>
            <Button
              variant="primary"
              size="xs"
              label={selectedStagePaths().length > 0 ? `Commit (${selectedStagePaths().length})` : "Commit"}
              disabled={!commitMsg().trim() || gitActionBusy() || (gitStatusData()?.totalChanged ?? 0) === 0}
              busy={gitActionBusy()}
              onPress={() => void submitCommit()}
            />
          </View>

          <View class="flex-row flex-wrap items-center justify-between gap-1.5">
            <View class="min-w-0 flex-1 flex-row items-center gap-1">
              <Text class="min-w-0 flex-1 font-mono text-[10.5px] leading-4 text-muted-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                {gitStatusData()?.branch ?? "HEAD"}
                {(gitStatusData()?.ahead ?? 0) > 0 ? ` · ↑${gitStatusData()!.ahead}` : ""}
                {(gitStatusData()?.behind ?? 0) > 0 ? ` ↓${gitStatusData()!.behind}` : ""}
              </Text>
              <Button
                variant="ghost"
                size="xs"
                label="+ Branch"
                onPress={() => newBranchOpen.update((v) => !v)}
              />
            </View>
            <View class="flex-row flex-wrap items-center gap-1">
              <If when={commitMsg().trim().length > 0 && (gitStatusData()?.totalChanged ?? 0) > 0}>
                <Button
                  variant="secondary"
                  size="xs"
                  label="Commit & Push"
                  disabled={gitActionBusy()}
                  onPress={() => void submitCommitAndPush()}
                />
              </If>
              <Button
                variant="ghost"
                size="xs"
                label="Pull"
                disabled={gitActionBusy()}
                onPress={() => void pullActiveGit()}
              />
              <If when={(gitStatusData()?.totalChanged ?? 0) > 0}>
                <Button
                  variant="ghost"
                  size="xs"
                  label="Stash"
                  disabled={gitActionBusy()}
                  onPress={() => void stashActiveGit("push")}
                />
              </If>
              <If when={stashEntries().length > 0}>
                <Button
                  variant="ghost"
                  size="xs"
                  label={`Pop (${stashEntries().length})`}
                  disabled={gitActionBusy()}
                  onPress={() => void stashActiveGit("pop")}
                />
              </If>
              <Button
                variant="secondary"
                size="xs"
                label="Push"
                disabled={gitActionBusy()}
                onPress={() => void pushActiveGit()}
              />
              <Button
                variant={prFormOpen() ? "secondary" : "outline"}
                size="xs"
                icon="arrow-up-right"
                label="PR"
                disabled={gitActionBusy()}
                onPress={() => {
                  if (!prTitle().trim() && activeSnapshot()?.title) prTitle.set(activeSnapshot()!.title);
                  prFormOpen.update((v) => !v);
                }}
              />
            </View>
          </View>
        </View>
      </If>
    </View>
  );
}
