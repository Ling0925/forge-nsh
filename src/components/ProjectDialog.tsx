import { effect, horizontalSizeClass, Scroll, signal, Text, View } from "nsh";
import { Button as BaseButton, Dialog, Input } from "nsh/base";
import { workspaceDisplayName } from "../fleet";
import { compactPath, errorText } from "../format";
import type { WorkspaceDirectoryPage } from "../protocol";
import {
  allWorkspaces,
  browseDirectories,
  connectInfo,
  connectionState,
  editingProjectId,
  projectById,
  projectDialogOpen,
  projectsBusy,
  removeProject,
  saveProject,
  workspace,
} from "../store";
import { elevatedShadow, focusRingClass, motionClasses, textClasses } from "../theme";
import { showToast } from "../toast";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Icon } from "../ui/icon";

function slugifyProjectId(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64);
  return cleaned;
}

const PROJECT_ID_RE = /^[a-z][a-z0-9_-]{0,63}$/;

type BrowseTarget = "primary" | "additional" | undefined;

export function ProjectDialog() {
  const name = signal("");
  const projectId = signal("");
  const idTouched = signal(false);
  const description = signal("");
  const primaryWorkspace = signal("");
  const additionalFolders = signal<readonly string[]>([]);
  const extraInput = signal("");
  const localError = signal<string | undefined>();

  // Inline directory browser (avoids nested modal dialogs).
  const browseTarget = signal<BrowseTarget>(undefined);
  const browsePage = signal<WorkspaceDirectoryPage | undefined>();
  const browseLoading = signal(false);
  const browseError = signal<string | undefined>();

  // Two-step delete confirmation.
  const confirmDelete = signal(false);
  const deleteMemory = signal(false);

  const existingProject = () => projectById(editingProjectId());
  const isEditing = () => existingProject() !== undefined;
  const canBrowse = () => connectInfo()?.restrictWorkspace === false;

  effect(() => {
    if (!projectDialogOpen()) return;
    const existing = existingProject();
    const defaultWs = connectInfo()?.workspace || workspace() || allWorkspaces()[0] || "";
    browseTarget.set(undefined);
    browsePage.set(undefined);
    browseError.set(undefined);
    confirmDelete.set(false);
    deleteMemory.set(false);
    localError.set(undefined);
    extraInput.set("");

    if (existing) {
      name.set(existing.name);
      projectId.set(existing.id);
      idTouched.set(true);
      description.set(existing.description ?? "");
      primaryWorkspace.set(existing.primaryWorkspace);
      additionalFolders.set([...existing.additionalFolders]);
    } else {
      name.set("");
      projectId.set("");
      idTouched.set(false);
      description.set("");
      primaryWorkspace.set(defaultWs);
      additionalFolders.set([]);
    }
  });

  const close = () => {
    browseTarget.set(undefined);
    projectDialogOpen.set(false);
  };

  const openBrowser = async (target: "primary" | "additional", startPath?: string) => {
    browseTarget.set(target);
    browseLoading.set(true);
    browseError.set(undefined);
    try {
      const page = await browseDirectories(startPath || primaryWorkspace() || undefined);
      browsePage.set(page);
    } catch (error) {
      browseError.set(errorText(error));
    } finally {
      browseLoading.set(false);
    }
  };

  const loadBrowsePath = async (path?: string) => {
    browseLoading.set(true);
    browseError.set(undefined);
    try {
      const page = await browseDirectories(path);
      browsePage.set(page);
    } catch (error) {
      browseError.set(errorText(error));
    } finally {
      browseLoading.set(false);
    }
  };

  const addAdditionalFolder = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    if (!trimmed.startsWith("/")) {
      localError.set("Additional folder must be an absolute path (starting with /).");
      return;
    }
    if (trimmed === primaryWorkspace().trim()) {
      localError.set("Additional folder cannot duplicate the primary workspace.");
      return;
    }
    if (additionalFolders().includes(trimmed)) {
      extraInput.set("");
      return;
    }
    localError.set(undefined);
    additionalFolders.set([...additionalFolders(), trimmed]);
    extraInput.set("");
  };

  const removeAdditionalFolder = (folder: string) => {
    additionalFolders.set(additionalFolders().filter((item) => item !== folder));
  };

  const applyBrowsedPath = () => {
    const currentPath = browsePage()?.path;
    const target = browseTarget();
    if (!currentPath || !target) return;
    if (target === "primary") {
      primaryWorkspace.set(currentPath);
      if (additionalFolders().includes(currentPath)) {
        additionalFolders.set(additionalFolders().filter((item) => item !== currentPath));
      }
    } else {
      addAdditionalFolder(currentPath);
    }
    browseTarget.set(undefined);
  };

  const submit = async () => {
    if (projectsBusy() || connectionState() !== "online") return;
    localError.set(undefined);

    const trimmedName = name().trim();
    const trimmedId = projectId().trim();
    const trimmedPrimary = primaryWorkspace().trim();
    const trimmedDesc = description().trim();

    if (!trimmedName) {
      localError.set("Project name is required.");
      return;
    }
    if (!PROJECT_ID_RE.test(trimmedId)) {
      localError.set("Project ID must start with a lowercase letter and contain only a-z, 0-9, _ or -.");
      return;
    }
    if (!trimmedPrimary.startsWith("/")) {
      localError.set("Primary workspace must be an absolute directory path.");
      return;
    }

    const existing = existingProject();
    try {
      const saved = await saveProject({
        project: {
          id: trimmedId,
          name: trimmedName,
          ...(trimmedDesc ? { description: trimmedDesc } : {}),
          primaryWorkspace: trimmedPrimary,
          additionalFolders: additionalFolders(),
        },
        expectedRevision: existing ? existing.revision : 0,
      });
      showToast(existing ? `Saved project ${saved.name}` : `Created project ${saved.name}`, { tone: "primary" });
      close();
    } catch (error) {
      localError.set(errorText(error));
    }
  };

  const handleDelete = async () => {
    const existing = existingProject();
    if (!existing || projectsBusy() || connectionState() !== "online") return;
    localError.set(undefined);
    try {
      await removeProject({
        projectId: existing.id,
        expectedRevision: existing.revision,
        deleteMemory: deleteMemory(),
      });
      showToast(
        deleteMemory()
          ? `Deleted project ${existing.name} and its isolated memory`
          : `Removed project ${existing.name} (memory kept on disk)`,
      );
      close();
    } catch (error) {
      localError.set(errorText(error));
    }
  };

  const quickAdditionalCandidates = () => {
    const primary = primaryWorkspace().trim();
    const added = new Set(additionalFolders());
    return allWorkspaces().filter((ws) => ws !== primary && !added.has(ws));
  };

  const isRegular = () => horizontalSizeClass() === "regular";

  return (
    <Dialog
      open={projectDialogOpen()}
      animation="fade"
      accessibilityLabel={isEditing() ? "Edit project" : "New project"}
      onOpenChange={(event) => {
        if (!event.open) close();
      }}
      backdropClass="bg-black/35"
      class={`mx-auto w-full max-w-[560px] ${isRegular() ? "mt-12 px-4" : "mt-4 px-2.5"}`}
    >
      <View
        class={`gap-5 rounded-(--radius-2xl) border border-border bg-surface-overlay ${isRegular() ? "p-6" : "p-4"}`}
        style={{ boxShadow: elevatedShadow() }}
      >
        <View class="flex-row items-center justify-between gap-2">
          <View class="flex-row items-center gap-2">
            <Text class={textClasses.heading}>{isEditing() ? "编辑项目" : "新建项目"}</Text>
            <Badge tone="primary" label="独立记忆" />
          </View>
          <Button variant="ghost" size="icon" onPress={close} accessibilityLabel="关闭窗口">
            <Icon name="close" size="sm" tone="muted" />
          </Button>
        </View>

        <Scroll style={{ maxHeight: isRegular() ? 520 : 420 }} contentClass="gap-5">
          <If when={browseTarget() !== undefined}>
            <View class="gap-3 rounded-(--radius-lg) bg-surface-soft p-4">
              <View class="flex-row items-center justify-between gap-2">
                <Text class="text-[13px] font-semibold leading-5 text-foreground">
                  {browseTarget() === "primary" ? "选择主工作区目录" : "选择附加目录"}
                </Text>
                <Button
                  variant="ghost"
                  size="xs"
                  label="完成"
                  onPress={() => browseTarget.set(undefined)}
                />
              </View>
              <View class="flex-row items-center justify-between gap-2 rounded-(--radius) bg-surface-soft px-2.5 py-1.5">
                <Text
                  class="min-w-0 flex-1 font-mono text-[11px] leading-4 text-foreground"
                  style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                >
                  {browsePage()?.path ? compactPath(browsePage()!.path, 48) : "Loading…"}
                </Text>
                <If when={browsePage()?.parent !== null && browsePage()?.parent !== undefined}>
                  <Button
                    variant="ghost"
                    size="xs"
                    icon="arrow-left"
                    label="Up"
                    disabled={browseLoading()}
                    onPress={() => void loadBrowsePath(browsePage()?.parent ?? undefined)}
                  />
                </If>
              </View>
              <If when={browseError() !== undefined}>
                <Text class="text-[11.5px] leading-4 text-danger-foreground">{browseError()}</Text>
              </If>
              <Scroll style={{ maxHeight: 160 }} contentClass="gap-0.5">
                <If
                  when={(browsePage()?.directories.length ?? 0) > 0}
                  else={(
                    <View class="items-center justify-center py-4">
                      <Text class={textClasses.secondary}>
                        {browseLoading() ? "Loading directories…" : "No subdirectories"}
                      </Text>
                    </View>
                  )}
                >
                  <Each of={browsePage()?.directories ?? []} key={(d) => d.path}>
                    {(dir) => (
                      <BaseButton
                        onPress={() => void loadBrowsePath(dir().path)}
                        class={`w-full flex-row items-center justify-between gap-2 rounded-(--radius) px-2 py-1 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
                      >
                        <Text class="min-w-0 flex-1 font-mono text-[11.5px] leading-4 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                          {dir().name}
                        </Text>
                        <Icon name="chevron-right" size="xs" tone="muted" />
                      </BaseButton>
                    )}
                  </Each>
                </If>
              </Scroll>
              <View class="flex-row items-center justify-end gap-1.5">
                <Button
                  variant="primary"
                  size="xs"
                  icon="check"
                  label={browseTarget() === "primary" ? "Use as primary workspace" : "Add this folder"}
                  disabled={!browsePage()?.path || browseLoading()}
                  onPress={applyBrowsedPath}
                />
              </View>
            </View>
          </If>

          <View class={isRegular() ? "flex-row gap-3" : "flex-col gap-3"}>
            <View class="min-w-0 flex-1 gap-1.5">
              <Text class="text-[11px] font-semibold leading-4 text-muted-foreground">Name</Text>
              <Input
                value={name()}
                onChange={(event) => {
                  name.set(event.value);
                  if (!isEditing() && !idTouched()) {
                    projectId.set(slugifyProjectId(event.value));
                  }
                }}
                placeholder="e.g. Payments Platform"
                accessibilityLabel="Project name"
                class="rounded-(--radius) border border-input bg-background px-2.5 py-1.5 text-[12px] leading-4 text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              />
            </View>
            <View class="min-w-0 flex-1 gap-1.5">
              <Text class="text-[11px] font-semibold leading-4 text-muted-foreground">
                Project ID {isEditing() ? "(fixed)" : ""}
              </Text>
              <Input
                value={projectId()}
                disabled={isEditing()}
                onChange={(event) => {
                  idTouched.set(true);
                  projectId.set(event.value.toLowerCase());
                }}
                placeholder="payments-platform"
                accessibilityLabel="Project identifier"
                class="rounded-(--radius) border border-input bg-background px-2.5 py-1.5 font-mono text-[12px] leading-4 text-foreground disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-ring"
              />
            </View>
          </View>

          <View class="gap-1.5">
            <Text class="text-[11px] font-semibold leading-4 text-muted-foreground">Description (optional)</Text>
            <Input
              value={description()}
              onChange={(event) => description.set(event.value)}
              placeholder="Short summary of this project…"
              accessibilityLabel="Project description"
              class="rounded-(--radius) border border-input bg-background px-2.5 py-1.5 text-[12px] leading-4 text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            />
          </View>

          <View class="gap-1.5">
            <View class="flex-row items-center justify-between gap-2">
              <Text class="text-[11px] font-semibold leading-4 text-muted-foreground">
                Primary workspace (sole workspace root)
              </Text>
              <If when={canBrowse()}>
                <Button
                  variant="ghost"
                  size="xs"
                  label="Browse…"
                  onPress={() => void openBrowser("primary")}
                />
              </If>
            </View>
            <Input
              value={primaryWorkspace()}
              onChange={(event) => primaryWorkspace.set(event.value)}
              placeholder="/path/to/primary-repo"
              accessibilityLabel="Primary workspace path"
              class="rounded-(--radius) border border-input bg-background px-2.5 py-1.5 font-mono text-[11.5px] leading-4 text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            />
            <If when={allWorkspaces().length > 0 && canBrowse()}>
              <Scroll horizontal contentClass="flex-row gap-1">
                <Each of={allWorkspaces()} key={(ws) => `prim:${ws}`}>
                  {(ws) => {
                    const active = () => primaryWorkspace().trim() === ws();
                    return (
                      <BaseButton
                        selected={active()}
                        onPress={() => {
                          primaryWorkspace.set(ws());
                          if (additionalFolders().includes(ws())) {
                            additionalFolders.set(additionalFolders().filter((item) => item !== ws()));
                          }
                        }}
                        class={`rounded-(--radius) px-2 py-0.5 ${motionClasses.color} ${focusRingClass} ${
                          active() ? "bg-primary-soft" : "bg-surface-soft hover:bg-surface-hover"
                        }`}
                      >
                        <Text class={`text-[11px] leading-4 ${active() ? "font-semibold text-accent-text" : "text-muted-foreground"}`}>
                          {workspaceDisplayName(ws())}
                        </Text>
                      </BaseButton>
                    );
                  }}
                </Each>
              </Scroll>
            </If>
          </View>

          <View class="gap-2">
            <View class="flex-row items-center justify-between gap-2">
              <Text class="text-[11px] font-semibold leading-4 text-muted-foreground">
                Additional folders ({additionalFolders().length})
              </Text>
              <If when={canBrowse()}>
                <Button
                  variant="ghost"
                  size="xs"
                  icon="plus"
                  label="Browse folder…"
                  onPress={() => void openBrowser("additional")}
                />
              </If>
            </View>

            <If when={additionalFolders().length > 0}>
              <View class="gap-1">
                <Each of={additionalFolders()} key={(folder) => folder}>
                  {(folder) => (
                    <View class="flex-row items-center justify-between gap-2 rounded-(--radius) bg-surface-soft px-2.5 py-1.5">
                      <View class="min-w-0 flex-1 gap-0.5">
                        <Text class="text-[11.5px] font-medium leading-4 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                          {workspaceDisplayName(folder())}
                        </Text>
                        <Text class="font-mono text-[10.5px] leading-4 text-muted-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                          {compactPath(folder(), 48)}
                        </Text>
                      </View>
                      <Button
                        variant="ghost"
                        size="icon"
                        class="size-6 min-h-6"
                        onPress={() => removeAdditionalFolder(folder())}
                        accessibilityLabel={`Remove folder ${folder()}`}
                        tooltip="Remove folder"
                      >
                        <Icon name="close" size="xs" tone="muted" />
                      </Button>
                    </View>
                  )}
                </Each>
              </View>
            </If>

            <View class="flex-row items-center gap-1.5">
              <Input
                value={extraInput()}
                onChange={(event) => extraInput.set(event.value)}
                onSubmit={() => addAdditionalFolder(extraInput())}
                placeholder="/path/to/shared-lib (press Enter to add)"
                accessibilityLabel="Add additional folder path"
                class="min-w-0 flex-1 rounded-(--radius) border border-input bg-background px-2.5 py-1.5 font-mono text-[11.5px] leading-4 text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              />
              <Button
                variant="secondary"
                size="xs"
                icon="plus"
                label="Add"
                disabled={!extraInput().trim()}
                onPress={() => addAdditionalFolder(extraInput())}
              />
            </View>

            <If when={quickAdditionalCandidates().length > 0}>
              <Scroll horizontal contentClass="flex-row gap-1">
                <Each of={quickAdditionalCandidates()} key={(ws) => `extra:${ws}`}>
                  {(ws) => (
                    <BaseButton
                      onPress={() => addAdditionalFolder(ws())}
                      class={`flex-row items-center gap-1 rounded-(--radius) bg-surface-soft px-2 py-0.5 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
                    >
                      <Icon name="plus" size="xs" tone="muted" />
                      <Text class="text-[11px] leading-4 text-muted-foreground">
                        {workspaceDisplayName(ws())}
                      </Text>
                    </BaseButton>
                  )}
                </Each>
              </Scroll>
            </If>
          </View>

          <If when={isEditing()}>
            <View class="gap-3 rounded-(--radius-lg) bg-surface-soft p-4">
              <If
                when={confirmDelete()}
                else={(
                  <View class="flex-row items-center justify-between gap-3">
                    <Text class="text-[13px] font-medium leading-5 text-foreground">移除该项目</Text>
                    <Button
                      variant="danger"
                      size="xs"
                      icon="trash"
                      label="移除…"
                      onPress={() => confirmDelete.set(true)}
                    />
                  </View>
                )}
              >
                <Text class="text-[13px] font-semibold leading-5 text-danger-foreground">
                  确认移除项目“{existingProject()?.name}”？
                </Text>
                <Checkbox
                  checked={deleteMemory()}
                  label="同时永久删除该项目的独立记忆库"
                  onChange={(event) => deleteMemory.set(event.checked)}
                />
                <View class="flex-row items-center justify-end gap-2">
                  <Button variant="ghost" size="xs" label="保留项目" onPress={() => confirmDelete.set(false)} />
                  <Button
                    variant="danger"
                    size="xs"
                    icon="trash"
                    label="确认移除"
                    busy={projectsBusy()}
                    disabled={projectsBusy()}
                    onPress={() => void handleDelete()}
                  />
                </View>
              </If>
            </View>
          </If>

          <If when={localError() !== undefined}>
            <Text class="text-[13px] leading-5 text-danger-foreground" role="alert">
              {localError()}
            </Text>
          </If>
        </Scroll>

        <View class="flex-row items-center justify-end gap-2 pt-2">
          <Button variant="ghost" size="sm" label="取消" onPress={close} />
          <Button
            variant="primary"
            size="sm"
            icon="check"
            label={projectsBusy() ? "保存中…" : (isEditing() ? "保存项目" : "创建项目")}
            busy={projectsBusy()}
            disabled={projectsBusy() || connectionState() !== "online"}
            onPress={() => void submit()}
          />
        </View>
      </View>
    </Dialog>
  );
}
