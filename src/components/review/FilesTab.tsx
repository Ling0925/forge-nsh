import { effect, horizontalSizeClass, Scroll, signal, Text, View } from "nsh";
import { Button as BaseButton, Editor, ResizablePanel, ResizablePanelGroup, Tree, type TreeItem } from "nsh/base";
import { ARIA_LABELS } from "../../copy";
import { workspaceDisplayName } from "../../fleet";
import { compactPath } from "../../format";
import {
  fileEntriesByDir,
  fileExpandedDirs,
  filePreview,
  fileRootPath,
  filesLoading,
  insertFilePathIntoComposer,
  loadWorkspaceDirectory,
  openWorkspaceFile,
  saveEditedWorkspaceFile,
  selectedFilePath,
} from "../../review-store";
import { activeProject, activeSessionId, inspectorOpen, quickOpenDialogOpen, reviewTab } from "../../store";
import { focusRingClass, motionClasses, textClasses } from "../../theme";
import { Button, EmptyState, Icon } from "../../ui";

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
  const editing = signal(false);
  const editDraft = signal("");
  const isRegular = () => horizontalSizeClass() === "regular";

  effect(() => {
    const id = activeSessionId();
    if (inspectorOpen() && reviewTab() === "files" && id && !fileRootPath()) {
      void loadWorkspaceDirectory();
    }
  });

  effect(() => {
    const preview = filePreview();
    editing.set(false);
    editDraft.set(preview?.content ?? "");
  });

  const isDirty = () => editing() && editDraft() !== (filePreview()?.content ?? "");

  const treeItems = (): TreeItem[] => {
    const root = fileRootPath();
    return root ? buildTreeItems(root) : [];
  };

  return (
    <View class="min-h-0 flex-1 gap-3 px-3 py-3">
      <View class="flex-row items-center justify-between gap-2">
        <Text class="min-w-0 flex-1 text-[11.5px] font-semibold leading-4 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
          {fileRootPath() ? compactPath(fileRootPath(), 32) : "文件"}
        </Text>
        <View class="flex-row items-center gap-1">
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

      <If when={(activeProject()?.additionalFolders.length ?? 0) > 0}>
        <Scroll horizontal contentClass="flex-row items-center gap-1">
          <BaseButton
            selected={!fileRootPath() || fileRootPath() === "."}
            onPress={() => void loadWorkspaceDirectory(undefined, true)}
            class={`rounded-(--radius) px-2.5 py-1 ${isRegular() ? "min-h-8" : "min-h-9"} ${motionClasses.color} ${focusRingClass} ${
              !fileRootPath() || fileRootPath() === "." ? "bg-primary-soft" : "bg-surface-soft hover:bg-surface-hover"
            }`}
          >
            <Text class={`text-[11px] leading-4 ${!fileRootPath() || fileRootPath() === "." ? "font-semibold text-accent-text" : "text-muted-foreground"}`}>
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
                  <Text class={`text-[11px] leading-4 ${active() ? "font-semibold text-accent-text" : "text-muted-foreground"}`}>
                    {workspaceDisplayName(folder())}
                  </Text>
                </BaseButton>
              );
            }}
          </Each>
        </Scroll>
      </If>

      <If
        when={filePreview() !== undefined}
        else={(
          <View class="min-h-0 flex-1 overflow-hidden rounded-(--radius-lg) bg-background">
            <Tree
              items={treeItems()}
              expanded={[...fileExpandedDirs()]}
              selected={selectedFilePath() ?? null}
              accessibilityLabel="工作区文件树"
              class="h-full w-full"
              listClass="gap-1 p-2"
              itemClass="rounded-(--radius) px-2 py-1.5 hover:bg-surface-hover selected:bg-surface-hover"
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
                    tone={entry.folder ? "accent" : "muted"}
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
        )}
      >
        <ResizablePanelGroup
          axis="vertical"
          class="min-h-0 flex-1"
          handleClass="bg-border-subtle group-hover:bg-border-strong group-active:bg-primary transition-colors"
        >
          <ResizablePanel minSize={120}>
            <View class="h-full min-h-0 overflow-hidden rounded-(--radius-lg) bg-background">
              <Tree
                items={treeItems()}
                expanded={[...fileExpandedDirs()]}
                selected={selectedFilePath() ?? null}
                accessibilityLabel="工作区文件树"
                class="h-full w-full"
                listClass="gap-1 p-2"
                itemClass="rounded-(--radius) px-2 py-1.5 hover:bg-surface-hover selected:bg-surface-hover"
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
                      tone={entry.folder ? "accent" : "muted"}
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
          </ResizablePanel>
          <ResizablePanel minSize={160}>
            <View class="h-full min-h-0 flex-1 gap-2 pt-2">
              <View class="flex-row items-center justify-between gap-2">
                <Text
                  class="min-w-0 flex-1 font-mono text-[12px] font-medium leading-4 text-foreground"
                  style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                >
                  {compactPath(filePreview()!.path, 26)}{isDirty() ? " •" : ""}
                </Text>
                <View class="shrink-0 flex-row items-center gap-1">
                  <If when={!filePreview()!.binary && !filePreview()!.truncated && Boolean(filePreview()!.path)}>
                    <If
                      when={editing()}
                      else={(
                        <Button
                          variant="ghost"
                          size="xs"
                          icon="edit"
                          label="编辑"
                          onPress={() => {
                            editDraft.set(filePreview()!.content);
                            editing.set(true);
                          }}
                        />
                      )}
                    >
                      <Button
                        variant="ghost"
                        size="xs"
                        label="取消"
                        onPress={() => {
                          editDraft.set(filePreview()!.content);
                          editing.set(false);
                        }}
                      />
                      <Button
                        variant="primary"
                        size="xs"
                        label="保存"
                        disabled={!isDirty() || filesLoading()}
                        onPress={() => {
                          const path = selectedFilePath() || filePreview()!.path;
                          void saveEditedWorkspaceFile(path, editDraft()).then((ok) => {
                            if (ok) editing.set(false);
                          });
                        }}
                      />
                    </If>
                  </If>
                  <Button
                    variant="secondary"
                    size="xs"
                    label="@ 引用"
                    onPress={() => insertFilePathIntoComposer(filePreview()!.path)}
                    accessibilityLabel="在输入框引用此文件"
                  />
                  <Button
                    variant="ghost"
                    size="icon"
                    onPress={() => {
                      editing.set(false);
                      selectedFilePath.set(undefined);
                      filePreview.set(undefined);
                    }}
                    accessibilityLabel="关闭文件预览"
                    tooltip="关闭预览"
                  >
                    <Icon name="close" size="xs" tone="muted" />
                  </Button>
                </View>
              </View>
              <If
                when={!filePreview()!.binary}
                else={(
                  <View class="flex-1 items-center justify-center rounded-(--radius-lg) bg-code p-4">
                    <Text class={textClasses.secondary}>二进制文件（{filePreview()!.sizeBytes} 字节）</Text>
                  </View>
                )}
              >
                <View class="min-h-0 flex-1 overflow-hidden rounded-(--radius-lg) bg-code">
                  <Editor
                    value={editing() ? editDraft() : filePreview()!.content}
                    language={filePreview()!.path}
                    readOnly={!editing()}
                    softWrap
                    onChange={(e) => {
                      if (editing()) editDraft.set(e.value);
                    }}
                    class="h-full w-full"
                  />
                </View>
              </If>
            </View>
          </ResizablePanel>
        </ResizablePanelGroup>
      </If>
    </View>
  );
}
