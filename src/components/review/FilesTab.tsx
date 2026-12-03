import { effect, Scroll, signal, Text, View } from "nsh";
import { Button as BaseButton, Editor, Tree, type TreeItem } from "nsh/base";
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
          {fileRootPath() ? compactPath(fileRootPath(), 32) : "Files"}
        </Text>
        <View class="flex-row items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            class="size-6 min-h-6"
            onPress={() => quickOpenDialogOpen.set(true)}
            accessibilityLabel="Quick open file"
            tooltip="Quick open (⌘P)"
          >
            <Icon name="search" size="xs" tone="muted" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            class="size-6 min-h-6"
            busy={filesLoading()}
            onPress={() => {
              const current = fileRootPath();
              void loadWorkspaceDirectory(current && current !== "." ? current : undefined, true);
            }}
            accessibilityLabel="Refresh workspace files"
            tooltip="Refresh"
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
            class={`rounded-(--radius) px-2 py-0.5 ${motionClasses.color} ${focusRingClass} ${
              !fileRootPath() || fileRootPath() === "." ? "bg-primary-soft" : "bg-surface-soft hover:bg-surface-hover"
            }`}
          >
            <Text class={`text-[11px] leading-4 ${!fileRootPath() || fileRootPath() === "." ? "font-semibold text-primary" : "text-muted-foreground"}`}>
              Primary · {workspaceDisplayName(activeProject()!.primaryWorkspace)}
            </Text>
          </BaseButton>
          <Each of={activeProject()!.additionalFolders} key={(folder) => folder}>
            {(folder) => {
              const active = () => fileRootPath() === folder();
              return (
                <BaseButton
                  selected={active()}
                  onPress={() => void loadWorkspaceDirectory(folder(), true)}
                  class={`rounded-(--radius) px-2 py-0.5 ${motionClasses.color} ${focusRingClass} ${
                    active() ? "bg-primary-soft" : "bg-surface-soft hover:bg-surface-hover"
                  }`}
                >
                  <Text class={`text-[11px] leading-4 ${active() ? "font-semibold text-primary" : "text-muted-foreground"}`}>
                    {workspaceDisplayName(folder())}
                  </Text>
                </BaseButton>
              );
            }}
          </Each>
        </Scroll>
      </If>

      <View class="min-h-0 flex-1 overflow-hidden rounded-(--radius-lg) bg-background">
        <Tree
          items={treeItems()}
          expanded={[...fileExpandedDirs()]}
          selected={selectedFilePath() ?? null}
          accessibilityLabel="Workspace files"
          class="h-full w-full"
          listClass="gap-0.5 p-1"
          itemClass="rounded-(--radius) px-2 py-1 hover:bg-surface-hover selected:bg-surface-hover"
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
              class="flex-row items-center gap-1.5"
              style={{ paddingLeft: entry.depth * 12 }}
            >
              <Icon
                name={entry.folder ? "folder" : "file"}
                size="xs"
                tone={entry.folder ? "accent" : "muted"}
              />
              <Text
                class="min-w-0 flex-1 font-mono text-[11px] leading-4 text-foreground"
                style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
              >
                {entry.label}
              </Text>
            </View>
          )}
          empty={(
            <EmptyState
              icon="folder"
              title={filesLoading() ? "Loading files…" : "No files available"}
              description={filesLoading() ? undefined : "This workspace directory appears empty"}
            />
          )}
        />
      </View>

      <If when={filePreview() !== undefined}>
        <View class="min-h-0 flex-1 gap-1.5">
          <View class="flex-row items-center justify-between gap-1.5">
            <Text
              class="min-w-0 flex-1 font-mono text-[11px] font-medium leading-4 text-foreground"
              style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
            >
              {compactPath(filePreview()!.path, 26)}{isDirty() ? " •" : ""}
            </Text>
            <View class="shrink-0 flex-row items-center gap-1">
              <If when={!filePreview()!.binary && !filePreview()!.truncated && !filePreview()!.path.startsWith("/")}>
                <If
                  when={editing()}
                  else={(
                    <Button
                      variant="ghost"
                      size="xs"
                      icon="edit"
                      label="Edit"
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
                    label="Cancel"
                    onPress={() => {
                      editDraft.set(filePreview()!.content);
                      editing.set(false);
                    }}
                  />
                  <Button
                    variant="primary"
                    size="xs"
                    label="Save"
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
                label="@ Cite"
                onPress={() => insertFilePathIntoComposer(filePreview()!.path)}
                accessibilityLabel="Insert file reference into composer"
              />
            </View>
          </View>
          <If
            when={!filePreview()!.binary}
            else={(
              <View class="flex-1 items-center justify-center rounded-(--radius-lg) bg-code p-4">
                <Text class={textClasses.secondary}>Binary file ({filePreview()!.sizeBytes} bytes)</Text>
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
      </If>
    </View>
  );
}
