import { computed, effect, horizontalSizeClass, type KeyEvent, Scroll, signal, Text, untracked, View, type ViewRef } from "nsh";
import {
  Button as BaseButton,
  Editor,
  type EditorRef,
  type EditorSearchResult,
  ResizablePanel,
  Tree,
  type TreeItem,
} from "nsh/base";
import { ARIA_LABELS, ariaCiteLines, buildAccessibleName } from "../../copy";
import { workspaceDisplayName } from "../../fleet";
import { compactPath } from "../../format";
import {
  EDITOR_EXIT_HINT_ZH,
  FOCUS_EXIT_ESCAPE_WINDOW_MS,
  formatEditorAccessibilityLabel,
  isBareEscapeKey,
  isPrimaryFocusExitShortcut,
  isSecondaryFocusExitTab,
  resolveFocusExitCaptureKeys,
} from "../../keyboard-exit";
import {
  ancestorDirectoriesForFile,
  editorSelectionToLineRange,
  formatCitationLabel,
  formatCompactCiteButtonLabel,
  type OneBasedLineRange,
  resolveTreeFileId,
  trimCitationSnippet,
} from "../../review-citation";
import {
  citeFileSelectionIntoComposer,
  fileEditDraft,
  fileEditing,
  fileEditorDirty,
  fileEntriesByDir,
  fileExpandedDirs,
  filePreview,
  fileRootPath,
  filesLoading,
  loadWorkspaceDirectories,
  loadWorkspaceDirectory,
  openWorkspaceFile,
  pendingJumpLine,
  requestCancelFileEdit,
  requestCloseFilePreview,
  saveEditedWorkspaceFile,
  selectedFilePath,
  startEditingWorkspaceFile,
  updateFileEditDraft,
} from "../../review-store";
import { activeProject, activeSessionId, inspectorOpen, quickOpenDialogOpen, reviewTab, workspace } from "../../store";
import { focusRingClass, motionClasses, textClasses } from "../../theme";
import { showToast } from "../../toast";
import { Button, EmptyState, Icon, SearchInput, SplitPanelGroup, StatusMessage } from "../../ui";

function buildTreeItems(dirPath: string): TreeItem[] {
  const entries = fileEntriesByDir()[dirPath];
  if (!entries) return [];
  return entries.map((entry) => {
    if (entry.kind === "directory") {
      const children = fileEntriesByDir()[entry.path];
      return {
        id: entry.path,
        label: entry.name,
        children: children ? buildTreeItems(entry.path) : [{ id: `${entry.path}/__loading`, label: "…", disabled: true }],
      };
    }
    return {
      id: entry.path,
      label: entry.name,
    };
  });
}

export function FilesTab() {
  let editorRef: EditorRef | undefined;
  let toolbarFocusRef: ViewRef | undefined;
  let cancelEditBtnRef: ViewRef | undefined;
  let escapeArmTimer: ReturnType<typeof setTimeout> | undefined;
  let queuedJumpZeroBased: number | undefined;
  let lastSyncedRoot = "";
  let ancestorSyncSeq = 0;
  const requestedAncestorDirs = new Set<string>();

  const treeDrawerOpen = signal(false);
  const editorSoftWrap = signal(false);
  const editorSelectionRange = signal<OneBasedLineRange | undefined>(undefined);
  const findOpen = signal(false);
  const findQuery = signal("");
  const findResult = signal<EditorSearchResult>({ count: 0, current: null });
  const escapeExitArmed = signal(false);
  const isRegular = () => horizontalSizeClass() === "regular";

  const clearEscapeArm = () => {
    if (escapeArmTimer !== undefined) {
      clearTimeout(escapeArmTimer);
      escapeArmTimer = undefined;
    }
    if (escapeExitArmed()) escapeExitArmed.set(false);
  };

  const exitEditorFocus = () => {
    clearEscapeArm();
    (editorRef as { blur?: () => void } | undefined)?.blur?.();
    if (fileEditing() && cancelEditBtnRef) {
      cancelEditBtnRef.focus();
    } else if (toolbarFocusRef) {
      toolbarFocusRef.focus();
    }
  };

  const editorCaptureKeys = () => resolveFocusExitCaptureKeys(escapeExitArmed());

  const handleEditorKeyDown = (event: KeyEvent) => {
    if (isPrimaryFocusExitShortcut(event) || isSecondaryFocusExitTab(event, escapeExitArmed())) {
      exitEditorFocus();
      return;
    }
    if (isBareEscapeKey(event)) {
      if (escapeArmTimer !== undefined) clearTimeout(escapeArmTimer);
      escapeExitArmed.set(true);
      escapeArmTimer = setTimeout(() => {
        escapeArmTimer = undefined;
        escapeExitArmed.set(false);
      }, FOCUS_EXIT_ESCAPE_WINDOW_MS);
      return;
    }
    if (escapeExitArmed()) {
      clearEscapeArm();
    }
  };

  effect(() => () => {
    clearEscapeArm();
  });

  const flushQueuedJumpLine = () => {
    if (!editorRef || queuedJumpZeroBased === undefined) return;
    const target = queuedJumpZeroBased;
    queuedJumpZeroBased = undefined;
    requestAnimationFrame(() => {
      editorRef?.goToLine(target);
    });
  };

  effect(() => {
    const id = activeSessionId();
    if (inspectorOpen() && reviewTab() === "files" && (id || selectedFilePath()) && !fileRootPath()) {
      queueMicrotask(() => {
        if (!fileRootPath()) void loadWorkspaceDirectory();
      });
    }
  });

  effect(() => {
    const preview = filePreview();
    editorSelectionRange.set(undefined);
    findResult.set({ count: 0, current: null });
    if (!preview) {
      findOpen.set(false);
      findQuery.set("");
    }
  });

  // Consume pendingJumpLine once the target file preview is ready.
  effect(() => {
    const line = pendingJumpLine();
    const preview = filePreview();
    if (!line || !preview || preview.binary) return;
    queuedJumpZeroBased = Math.max(0, Math.floor(line) - 1);
    pendingJumpLine.set(undefined);
    flushQueuedJumpLine();
  });

  const treeUsesAbsolutePaths = () => {
    const root = fileRootPath();
    if (!root || root === ".") return false;
    const rootEntries = fileEntriesByDir()[root];
    if (rootEntries && rootEntries.length > 0) {
      return rootEntries[0]!.path.startsWith(`${root.replace(/\/+$/, "")}/`) || rootEntries[0]!.path.startsWith("/");
    }
    return root.startsWith("/");
  };

  // Sync-expand ancestor directories in parallel when a file is opened via Ctrl+P or openWorkspaceFileAtLine.
  effect(() => {
    const open = inspectorOpen();
    const tab = reviewTab();
    const sel = selectedFilePath();
    const root = fileRootPath();
    if (root !== lastSyncedRoot) {
      lastSyncedRoot = root;
      requestedAncestorDirs.clear();
      ancestorSyncSeq += 1;
    }
    if (!open || tab !== "files" || !sel) return;
    if (!root) {
      queueMicrotask(() => {
        if (!fileRootPath()) void loadWorkspaceDirectory();
      });
      return;
    }
    const missingDirs = untracked(() => {
      const entriesMap = fileEntriesByDir();
      const ancestors = ancestorDirectoriesForFile(sel, root, treeUsesAbsolutePaths());
      if (ancestors.length === 0) return [];

      const currentExpanded = fileExpandedDirs();
      const missingExpanded = ancestors.filter((dir) => !currentExpanded.includes(dir));
      if (missingExpanded.length > 0) {
        fileExpandedDirs.set([...currentExpanded, ...missingExpanded]);
      }
      return ancestors.filter((dir) => !entriesMap[dir] && !requestedAncestorDirs.has(dir));
    });
    if (missingDirs.length === 0) return;

    for (const dir of missingDirs) {
      requestedAncestorDirs.add(dir);
    }
    const syncSeq = ancestorSyncSeq;
    queueMicrotask(() => {
      void (async () => {
        if (syncSeq !== ancestorSyncSeq) return;
        const toLoad = missingDirs.filter((dir) => !untracked(() => fileEntriesByDir())[dir]);
        if (toLoad.length === 0) return;
        try {
          await loadWorkspaceDirectories(toLoad);
        } finally {
          if (syncSeq === ancestorSyncSeq) {
            const latestEntries = untracked(() => fileEntriesByDir());
            for (const dir of missingDirs) {
              if (!latestEntries[dir]) requestedAncestorDirs.delete(dir);
            }
          }
        }
      })();
    });
  });

  const isDirty = () => fileEditorDirty();

  const treeItems = computed<TreeItem[]>(() => {
    const root = fileRootPath();
    return root ? buildTreeItems(root) : [];
  });

  const resolvedTreeSelectedPath = () =>
    resolveTreeFileId(selectedFilePath(), fileRootPath(), treeUsesAbsolutePaths());

  const citeActiveFileSelection = async () => {
    const preview = filePreview();
    if (!preview?.path) return;
    const range = editorSelectionRange();
    let snippet: string | undefined;
    if (range && editorRef) {
      const raw = await editorRef.selectedText().catch(() => "");
      snippet = trimCitationSnippet(raw);
    }
    citeFileSelectionIntoComposer(preview.path, range, snippet);
    showToast(`已引用 ${formatCitationLabel(preview.path, range)}`);
  };

  const rootDisplayLabel = () => {
    const root = fileRootPath();
    if (!root || root === ".") {
      const ws = activeProject()?.primaryWorkspace || workspace();
      return ws ? workspaceDisplayName(ws) : "工作区";
    }
    return compactPath(root, 28);
  };

  const renderTree = () => (
    <View class="h-full min-h-0 flex-1 overflow-hidden rounded-(--radius-xl) border border-code-border bg-background">
      <Tree
        items={treeItems()}
        expanded={[...fileExpandedDirs()]}
        selected={resolvedTreeSelectedPath() ?? null}
        accessibilityLabel="工作区文件树"
        class="h-full w-full"
        listClass="gap-1 p-2.5"
        itemClass="rounded-(--radius) px-2.5 py-1.5 hover:bg-surface-hover selected:bg-surface-hover"
        onExpandedChange={(event) => fileExpandedDirs.set(event.expanded)}
        onExpand={(event) => {
          if (!fileEntriesByDir()[event.id]) {
            void loadWorkspaceDirectory(event.id);
          }
        }}
        onSelectedChange={(event) => {
          const entries = Object.values(fileEntriesByDir()).flat();
          const match = entries.find((item) => item.path === event.selected);
          if (match?.kind === "file") {
            void openWorkspaceFile(match.path);
          }
        }}
        onAction={(event) => {
          const entries = Object.values(fileEntriesByDir()).flat();
          const match = entries.find((item) => item.path === event.id);
          if (match?.kind === "file") {
            void openWorkspaceFile(match.path);
          }
        }}
        renderItem={(entry) => (
          <View
            class="flex-row items-center gap-2"
            style={{ paddingLeft: entry.depth * 12 }}
          >
            <Icon
              name={entry.folder ? "folder" : "file"}
              size="xs"
              tone="muted"
            />
            <Text
              class="min-w-0 flex-1 font-mono text-[12px] leading-4 text-foreground"
              style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
            >
              {entry.label}
            </Text>
          </View>
        )}
        empty={(
          <EmptyState
            icon="folder"
            title={filesLoading() ? "正在加载文件…" : "目录为空"}
          />
        )}
      />
    </View>
  );

  const renderPreview = () => (
    <View class="min-h-0 flex-1 overflow-hidden rounded-(--radius-xl) border border-code-border bg-code">
      <If when={findOpen() && !filePreview()!.binary}>
        <SearchInput
          iconSize="xs"
          insetFocus
          autoFocus
          value={findQuery()}
          onChange={(e) => findQuery.set(e.value)}
          onSubmit={() => editorRef?.run("findNext")}
          placeholder="在当前文件中搜索…"
          accessibilityLabel={ARIA_LABELS.inFileSearch}
          containerClass="gap-1.5 border-b border-code-border bg-surface-soft px-3 py-1.5"
          inputClass="font-mono text-[12px] leading-4"
          style={{ minHeight: isRegular() ? 24 : 28 }}
        >
          <StatusMessage
            politeness="polite"
            debounceMs={250}
            class="shrink-0"
            textClass="font-mono text-[12px] leading-4 text-muted-foreground tabular-nums"
            message={
              findQuery().length > 0
                ? (findResult().count > 0
                  ? `${(findResult().current ?? 0) + 1}/${findResult().count}`
                  : "0/0")
                : ""
            }
          />
          <Button
            variant="ghost"
            size="icon"
            disabled={findResult().count === 0}
            onPress={() => editorRef?.run("findPrevious")}
            accessibilityLabel={ARIA_LABELS.inFileSearchPrev}
            tooltip="上一处匹配"
          >
            <Icon name="arrow-up" size="xs" tone={findResult().count > 0 ? "default" : "disabled"} />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            disabled={findResult().count === 0}
            onPress={() => editorRef?.run("findNext")}
            accessibilityLabel={ARIA_LABELS.inFileSearchNext}
            tooltip="下一处匹配"
          >
            <Icon name="arrow-down" size="xs" tone={findResult().count > 0 ? "default" : "disabled"} />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onPress={() => {
              findOpen.set(false);
              findQuery.set("");
              findResult.set({ count: 0, current: null });
            }}
            accessibilityLabel="关闭文件内查找"
            tooltip="关闭查找"
          >
            <Icon name="close" size="xs" tone="muted" />
          </Button>
        </SearchInput>
      </If>

      <If
        when={!filePreview()!.binary}
        else={(
          <View class="flex-1 items-center justify-center p-4">
            <Text class={textClasses.secondary}>二进制文件（{filePreview()!.sizeBytes} 字节）</Text>
          </View>
        )}
      >
        <View
          class="min-h-0 flex-1"
          accessibilityLabel={formatEditorAccessibilityLabel(filePreview()!.path, fileEditing())}
          captureKeys={editorCaptureKeys()}
          onKeyDown={handleEditorKeyDown}
        >
          <Editor
            ref={(ref) => {
              editorRef = ref;
              flushQueuedJumpLine();
            }}
            accessibilityLabel={formatEditorAccessibilityLabel(filePreview()!.path, fileEditing())}
            value={fileEditing() ? fileEditDraft() : filePreview()!.content}
            language={filePreview()!.path}
            readOnly={!fileEditing()}
            softWrap={editorSoftWrap()}
            fontSize={12}
            lineHeight={19}
            search={findOpen() && findQuery().length > 0 ? { query: findQuery() } : null}
            onSearchChange={(event) => findResult.set(event.result)}
            onFindWithSelection={(event) => {
              findOpen.set(true);
              if (event.query) findQuery.set(event.query);
            }}
            onSelectionChange={(event) => {
              const primary = event.selections[event.selections.length - 1];
              editorSelectionRange.set(editorSelectionToLineRange(primary));
            }}
            onChange={(e) => {
              updateFileEditDraft(e.value);
            }}
            class="h-full w-full"
          />
        </View>
      </If>
    </View>
  );

  return (
    <View class="min-h-0 flex-1 gap-3 px-4 py-4">
      <If
        when={filePreview() !== undefined}
        else={(
          <View class="flex-row items-center justify-between gap-2">
            <Text class="min-w-0 flex-1 text-[13px] font-semibold leading-5 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
              {rootDisplayLabel()}
            </Text>
            <View class="shrink-0 flex-row items-center gap-1">
              <Button
                variant="ghost"
                size="icon"
                onPress={() => quickOpenDialogOpen.set(true)}
                accessibilityLabel={ARIA_LABELS.quickOpenFile}
                tooltip="快速打开 (⌘P)"
              >
                <Icon name="search" size="xs" tone="muted" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                busy={filesLoading()}
                onPress={() => {
                  const current = fileRootPath();
                  void loadWorkspaceDirectory(current && current !== "." ? current : undefined, true);
                }}
                accessibilityLabel={ARIA_LABELS.refreshFiles}
                tooltip="刷新"
              >
                <Icon name="refresh" size="xs" tone="muted" />
              </Button>
            </View>
          </View>
        )}
      >
        <View class="flex-row flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
          <View class="min-w-[140px] flex-1 flex-row items-center gap-1.5">
            <Button
              ref={(ref) => { toolbarFocusRef = ref; }}
              variant="ghost"
              size="icon"
              onPress={() => {
                void requestCloseFilePreview().then((closed) => {
                  if (!closed) return;
                  findOpen.set(false);
                  findQuery.set("");
                  findResult.set({ count: 0, current: null });
                  editorSelectionRange.set(undefined);
                });
              }}
              accessibilityLabel="返回文件列表"
              tooltip="返回文件列表"
            >
              <Icon name="arrow-left" size="xs" tone="muted" />
            </Button>
            <Text
              class="min-w-0 flex-1 font-mono text-[12px] font-medium leading-4 text-foreground tabular-nums"
              style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
            >
              {compactPath(filePreview()!.path, 30)}{isDirty() ? " •" : ""}
            </Text>
          </View>
          <View class="shrink-0 flex-row flex-wrap items-center gap-1">
            <Button
              variant={treeDrawerOpen() ? "secondary" : "ghost"}
              size="xs"
              icon="folder"
              expanded={treeDrawerOpen()}
              label="目录树"
              onPress={() => treeDrawerOpen.update((v) => !v)}
              accessibilityLabel={treeDrawerOpen() ? "收起目录树" : "展开目录树"}
              tooltip={treeDrawerOpen() ? "收起目录树" : "展开目录树"}
            />
            <If when={!filePreview()!.binary}>
              <Button
                variant={findOpen() ? "secondary" : "ghost"}
                size="icon"
                expanded={findOpen()}
                onPress={() => {
                  const next = !findOpen();
                  findOpen.set(next);
                  if (!next) {
                    findQuery.set("");
                    findResult.set({ count: 0, current: null });
                  }
                }}
                accessibilityLabel={ARIA_LABELS.inFileSearch}
                tooltip="在当前文件中搜索"
              >
                <Icon name="search" size="xs" tone={findOpen() ? "default" : "muted"} />
              </Button>
              <Button
                variant={editorSoftWrap() ? "secondary" : "ghost"}
                size="xs"
                pressed={editorSoftWrap()}
                label={editorSoftWrap() ? "折行" : "滚动"}
                onPress={() => editorSoftWrap.update((v) => !v)}
                accessibilityLabel={buildAccessibleName(editorSoftWrap() ? "折行" : "滚动", "切换代码预览自动换行")}
                tooltip={editorSoftWrap() ? "已开启折行，点击切换为横向滚动" : "横向滚动，点击开启自动折行"}
              />
            </If>
            <If when={!filePreview()!.binary && !filePreview()!.truncated && Boolean(filePreview()!.path)}>
              <If
                when={fileEditing()}
                else={(
                  <Button
                    variant="ghost"
                    size="xs"
                    icon="edit"
                    label="编辑"
                    onPress={() => startEditingWorkspaceFile()}
                  />
                )}
              >
                <Button
                  ref={(ref) => { cancelEditBtnRef = ref; }}
                  variant="ghost"
                  size="xs"
                  label="取消"
                  onPress={() => void requestCancelFileEdit()}
                />
                <Button
                  variant="primary"
                  size="xs"
                  label="保存"
                  disabled={!isDirty() || filesLoading()}
                  onPress={() => {
                    const path = selectedFilePath() || filePreview()!.path;
                    void saveEditedWorkspaceFile(path, fileEditDraft());
                  }}
                />
              </If>
            </If>
            <Button
              variant="secondary"
              size="xs"
              label={formatCompactCiteButtonLabel(editorSelectionRange())}
              onPress={() => void citeActiveFileSelection()}
              accessibilityLabel={ariaCiteLines(
                filePreview()!.path,
                editorSelectionRange()?.startLine,
                editorSelectionRange()?.endLine,
                formatCompactCiteButtonLabel(editorSelectionRange()),
              )}
            />
          </View>
          <If when={fileEditing()}>
            <Text class="w-full text-[11px] leading-4 text-muted-foreground">
              {EDITOR_EXIT_HINT_ZH}
            </Text>
          </If>
        </View>
      </If>

      <If when={(activeProject()?.additionalFolders.length ?? 0) > 0}>
        <Scroll horizontal contentClass="flex-row items-center gap-1">
          <BaseButton
            selected={!fileRootPath() || fileRootPath() === "."}
            onPress={() => void loadWorkspaceDirectory(undefined, true)}
            class={`rounded-(--radius) px-2.5 py-1 ${isRegular() ? "min-h-8" : "min-h-9"} ${motionClasses.color} ${focusRingClass} ${
              !fileRootPath() || fileRootPath() === "." ? "bg-primary-soft" : "bg-surface-soft hover:bg-surface-hover"
            }`}
          >
            <Text class={`text-[12px] leading-4 ${!fileRootPath() || fileRootPath() === "." ? "font-semibold text-accent-text" : "text-muted-foreground"}`}>
              主目录 · {workspaceDisplayName(activeProject()!.primaryWorkspace)}
            </Text>
          </BaseButton>
          <Each of={activeProject()!.additionalFolders} key={(folder) => folder}>
            {(folder) => {
              const active = () => fileRootPath() === folder();
              return (
                <BaseButton
                  selected={active()}
                  onPress={() => void loadWorkspaceDirectory(folder(), true)}
                  class={`rounded-(--radius) px-2.5 py-1 ${isRegular() ? "min-h-8" : "min-h-9"} ${motionClasses.color} ${focusRingClass} ${
                    active() ? "bg-primary-soft" : "bg-surface-soft hover:bg-surface-hover"
                  }`}
                >
                  <Text class={`text-[12px] leading-4 ${active() ? "font-semibold text-accent-text" : "text-muted-foreground"}`}>
                    {workspaceDisplayName(folder())}
                  </Text>
                </BaseButton>
              );
            }}
          </Each>
        </Scroll>
      </If>

      <If when={filePreview() !== undefined} else={renderTree()}>
        <If
          when={treeDrawerOpen()}
          else={renderPreview()}
        >
          <SplitPanelGroup
            axis="vertical"
            class="min-h-0 flex-1"
          >
            <ResizablePanel fixed size={172} minSize={100} maxSize={280}>
              {renderTree()}
            </ResizablePanel>
            <ResizablePanel minSize={200}>
              <View class="h-full min-h-0 flex-1 pt-2">
                {renderPreview()}
              </View>
            </ResizablePanel>
          </SplitPanelGroup>
        </If>
      </If>
    </View>
  );
}
