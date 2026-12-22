import { effect, horizontalSizeClass, type InputRef, Scroll, type ScrollRef, signal, Text, View, type ViewRef } from "nsh";
import { Button as BaseButton, Toggle, ToggleGroup } from "nsh/base";
import { ARIA_LABELS, ariaRemoveFolder } from "../copy";
import { workspaceDisplayName } from "../fleet";
import { compactPath, errorText } from "../format";
import type { WorkspaceDirectoryPage } from "../protocol";
import {
  allWorkspaces,
  browseDirectories,
  connectInfo,
  connectionState,
  editingProjectId,
  focusComposer,
  projectById,
  projectDialogOpen,
  projectsBusy,
  removeProject,
  saveProject,
  viewportHeight,
  workspace,
} from "../store";
import { elevatedShadow, focusRingClass, motionClasses, textClasses } from "../theme";
import { showToast } from "../toast";
import { Badge, Button, Checkbox, FormField, FormInput, Heading, Icon, ModalDialog, restoreFocus, scheduleFocus } from "../ui";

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
type ProjectFieldErrorKey = "name" | "projectId" | "primaryWorkspace" | "additionalFolder";
type ProjectFieldErrors = Partial<Record<ProjectFieldErrorKey, string>>;

export function ProjectDialog() {
  const name = signal("");
  const projectId = signal("");
  const idTouched = signal(false);
  const description = signal("");
  const primaryWorkspace = signal("");
  const additionalFolders = signal<readonly string[]>([]);
  const extraInput = signal("");
  const localError = signal<string | undefined>();
  const fieldErrors = signal<ProjectFieldErrors>({});

  const clearFieldError = (field: ProjectFieldErrorKey) => {
    const current = fieldErrors();
    if (current[field] !== undefined) {
      const next = { ...current };
      delete next[field];
      fieldErrors.set(next);
    }
  };

  // Inline directory browser (avoids nested modal dialogs).
  const browseTarget = signal<BrowseTarget>(undefined);
  const browsePage = signal<WorkspaceDirectoryPage | undefined>();
  const browseLoading = signal(false);
  const browseError = signal<string | undefined>();

  // Two-step delete confirmation.
  const confirmDelete = signal(false);
  const deleteMemory = signal(false);
  let nameInputRef: InputRef | undefined;
  let scrollRef: ScrollRef | undefined;
  let browseDoneButtonRef: ViewRef | undefined;
  let primaryBrowseButtonRef: ViewRef | undefined;
  let additionalBrowseButtonRef: ViewRef | undefined;
  let browseRequestSeq = 0;

  const existingProject = () => projectById(editingProjectId());
  const isEditing = () => existingProject() !== undefined;
  const canBrowse = () => connectInfo()?.restrictWorkspace === false;

  effect(() => {
    if (!projectDialogOpen()) {
      browseRequestSeq += 1;
      browseLoading.set(false);
      return;
    }
    browseRequestSeq += 1;
    const existing = existingProject();
    const defaultWs = connectInfo()?.workspace || workspace() || allWorkspaces()[0] || "";
    browseTarget.set(undefined);
    browsePage.set(undefined);
    browseLoading.set(false);
    browseError.set(undefined);
    confirmDelete.set(false);
    deleteMemory.set(false);
    localError.set(undefined);
    fieldErrors.set({});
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
    browseRequestSeq += 1;
    browseTarget.set(undefined);
    browseLoading.set(false);
    projectDialogOpen.set(false);
  };

  const closeBrowser = () => {
    browseRequestSeq += 1;
    const previousTarget = browseTarget();
    browseTarget.set(undefined);
    browseLoading.set(false);
    const returnRef = previousTarget === "primary" ? primaryBrowseButtonRef : additionalBrowseButtonRef;
    restoreFocus(returnRef, nameInputRef, { shouldRestore: () => projectDialogOpen() });
  };

  const openBrowser = async (target: "primary" | "additional", startPath?: string) => {
    const requestSeq = ++browseRequestSeq;
    browseTarget.set(target);
    scrollRef?.scrollTo({ y: 0, animated: false });
    scheduleFocus(() => browseDoneButtonRef, { shouldFocus: () => browseTarget() !== undefined });
    browseLoading.set(true);
    browseError.set(undefined);
    try {
      const page = await browseDirectories(startPath || primaryWorkspace() || undefined);
      if (requestSeq !== browseRequestSeq || !projectDialogOpen() || browseTarget() === undefined) return;
      browsePage.set(page);
    } catch (error) {
      if (requestSeq !== browseRequestSeq || !projectDialogOpen() || browseTarget() === undefined) return;
      browseError.set(errorText(error));
    } finally {
      if (requestSeq === browseRequestSeq && projectDialogOpen() && browseTarget() !== undefined) {
        browseLoading.set(false);
      }
    }
  };

  const loadBrowsePath = async (path?: string) => {
    const requestSeq = ++browseRequestSeq;
    browseLoading.set(true);
    browseError.set(undefined);
    try {
      const page = await browseDirectories(path);
      if (requestSeq !== browseRequestSeq || !projectDialogOpen() || browseTarget() === undefined) return;
      browsePage.set(page);
    } catch (error) {
      if (requestSeq !== browseRequestSeq || !projectDialogOpen() || browseTarget() === undefined) return;
      browseError.set(errorText(error));
    } finally {
      if (requestSeq === browseRequestSeq && projectDialogOpen() && browseTarget() !== undefined) {
        browseLoading.set(false);
      }
    }
  };

  const addAdditionalFolder = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    if (!trimmed.startsWith("/")) {
      fieldErrors.set({ ...fieldErrors(), additionalFolder: "附加目录必须为绝对路径（以 / 开头）。" });
      return;
    }
    if (trimmed === primaryWorkspace().trim()) {
      fieldErrors.set({ ...fieldErrors(), additionalFolder: "附加目录不能与主工作区重复。" });
      return;
    }
    if (additionalFolders().includes(trimmed)) {
      clearFieldError("additionalFolder");
      extraInput.set("");
      return;
    }
    clearFieldError("additionalFolder");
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
      clearFieldError("primaryWorkspace");
      if (additionalFolders().includes(currentPath)) {
        additionalFolders.set(additionalFolders().filter((item) => item !== currentPath));
      }
    } else {
      addAdditionalFolder(currentPath);
    }
    closeBrowser();
  };

  const submit = async () => {
    if (projectsBusy() || connectionState() !== "online") return;
    localError.set(undefined);

    const trimmedName = name().trim();
    const trimmedId = projectId().trim();
    const trimmedPrimary = primaryWorkspace().trim();
    const trimmedDesc = description().trim();

    const nextErrors: ProjectFieldErrors = {};
    if (!trimmedName) {
      nextErrors.name = "请输入项目名称。";
    }
    if (!PROJECT_ID_RE.test(trimmedId)) {
      nextErrors.projectId = "项目标识必须以小写字母开头，仅允许小写字母、数字、下划线或连字符。";
    }
    if (!trimmedPrimary.startsWith("/")) {
      nextErrors.primaryWorkspace = "主工作区路径必须为绝对目录路径。";
    }
    if (Object.keys(nextErrors).length > 0) {
      fieldErrors.set(nextErrors);
      return;
    }
    fieldErrors.set({});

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
      showToast(existing ? `已保存项目 ${saved.name}` : `已创建项目 ${saved.name}`, { tone: "primary" });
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
          ? `已删除项目 ${existing.name} 及其独立记忆库`
          : `已移除项目 ${existing.name}（记忆库已保留在磁盘）`,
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
  const controlHeightClass = () => (isRegular() ? "min-h-8" : "min-h-9");
  const tight = () => !isRegular() || viewportHeight() < 760;

  return (
    <ModalDialog
      open={projectDialogOpen()}
      accessibilityLabel={isEditing() ? ARIA_LABELS.editProjectDialog : ARIA_LABELS.newProjectDialog}
      onClose={close}
      closeOnEscape={browseTarget() === undefined}
      onEscape={() => {
        if (browseTarget() !== undefined) {
          closeBrowser();
          return true;
        }
        return false;
      }}
      initialFocusRef={() => nameInputRef}
      focusScope="project"
      fallbackFocus={focusComposer}
      layout={() => ({
        preferredMaxWidth: 560,
        preferredTopMargin: 40,
        preferredScrollMaxHeight: tight() ? 420 : 520,
        chromeHeight: (tight() ? 172 : 200) + (localError() !== undefined ? (tight() ? 64 : 72) : 0),
      })}
    >
      {(modal) => (
      <View
        class={`w-full min-w-0 overflow-hidden rounded-(--radius-2xl) border border-border bg-surface-overlay ${tight() ? "gap-3.5 p-4" : "gap-5 p-6"}`}
        style={{ boxShadow: elevatedShadow(), maxHeight: modal.cardMaxHeight }}
      >
        <View class="flex-row items-center justify-between gap-2">
          <View class="flex-row items-center gap-2">
            <Heading level={2} variant="heading">{isEditing() ? "编辑项目" : "新建项目"}</Heading>
            <Badge tone="outline" label="独立记忆" />
          </View>
          <Button variant="ghost" size="icon" onPress={close} accessibilityLabel="关闭窗口">
            <Icon name="close" size="sm" tone="muted" />
          </Button>
        </View>

        <If when={localError() !== undefined}>
          <View class="flex-row items-start justify-between gap-2 rounded-(--radius-lg) border border-danger-border bg-danger-soft/50 px-3 py-2">
            <Text class="min-w-0 flex-1 text-[13px] leading-5 text-danger-foreground" role="alert">
              {localError()}
            </Text>
            <Button
              variant="ghost"
              size="icon"
              class="size-6 min-h-6 shrink-0"
              onPress={() => localError.set(undefined)}
              accessibilityLabel="关闭错误提示"
            >
              <Icon name="close" size="xs" tone="danger" />
            </Button>
          </View>
        </If>

        <Scroll ref={(ref) => { scrollRef = ref; }} class="w-full min-w-0" style={{ maxHeight: modal.scrollMaxHeight }} contentClass="gap-5 px-0.5 pb-2 pt-0.5">
          <If when={browseTarget() !== undefined}>
            <View class="gap-3 rounded-(--radius-xl) border border-border bg-background p-4">
              <View class="flex-row items-center justify-between gap-2">
                <Heading level={3} variant="title" class="text-[13px] tracking-normal">
                  {browseTarget() === "primary" ? "选择主工作区目录" : "选择附加目录"}
                </Heading>
                <Button
                  ref={(el) => { browseDoneButtonRef = el; }}
                  variant="ghost"
                  size="xs"
                  label="完成"
                  onPress={closeBrowser}
                />
              </View>
              <View class="flex-row items-center justify-between gap-2 border-b border-border-subtle pb-2">
                <Text
                  class="min-w-0 flex-1 font-mono text-[12px] leading-4 text-foreground"
                  style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                >
                  {browsePage()?.path ? compactPath(browsePage()!.path, 48) : "正在读取目录…"}
                </Text>
                <If when={browsePage()?.parent !== null && browsePage()?.parent !== undefined}>
                  <Button
                    variant="ghost"
                    size="xs"
                    icon="arrow-left"
                    label="上一级"
                    disabled={browseLoading()}
                    onPress={() => void loadBrowsePath(browsePage()?.parent ?? undefined)}
                  />
                </If>
              </View>
              <If when={browseError() !== undefined}>
                <Text class="text-[12px] leading-4 text-danger-foreground" role="alert">{browseError()}</Text>
              </If>
              <Scroll style={{ maxHeight: 160 }} contentClass="gap-0.5">
                <If
                  when={(browsePage()?.directories.length ?? 0) > 0}
                  else={(
                    <View class="items-center justify-center py-4">
                      <Text class={textClasses.secondary}>
                        {browseLoading() ? "正在加载目录…" : "暂无子目录"}
                      </Text>
                    </View>
                  )}
                >
                  <Each of={browsePage()?.directories ?? []} key={(d) => d.path}>
                    {(dir) => (
                      <BaseButton
                        disabled={browseLoading()}
                        onPress={() => void loadBrowsePath(dir().path)}
                        class={`w-full flex-row items-center justify-between gap-2 rounded-(--radius) px-2.5 py-1.5 ${controlHeightClass()} hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
                      >
                        <Text class="min-w-0 flex-1 font-mono text-[12px] leading-4 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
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
                  label={browseTarget() === "primary" ? "设为主工作区" : "添加此目录"}
                  disabled={!browsePage()?.path || browseLoading()}
                  onPress={applyBrowsedPath}
                />
              </View>
            </View>
          </If>

          <View class={isRegular() ? "flex-row gap-3" : "flex-col gap-3"}>
            <FormField
              id="project-name"
              label="项目名称"
              required
              error={fieldErrors().name}
              class="min-w-0 flex-1"
            >
              {(field) => (
                <FormInput
                  ref={(el) => { nameInputRef = el; }}
                  autoFocus
                  value={name()}
                  invalid={field.invalid()}
                  required={field.required()}
                  labelledBy={field.labelId}
                  describedBy={field.describedBy()}
                  onChange={(event) => {
                    name.set(event.value);
                    clearFieldError("name");
                    if (!isEditing() && !idTouched()) {
                      projectId.set(slugifyProjectId(event.value));
                      clearFieldError("projectId");
                    }
                  }}
                  placeholder="例如：支付平台"
                  accessibilityLabel={ARIA_LABELS.projectName}
                />
              )}
            </FormField>
            <FormField
              id="project-id"
              label={`项目标识${isEditing() ? "（不可修改）" : ""}`}
              required={!isEditing()}
              error={fieldErrors().projectId}
              class="min-w-0 flex-1"
            >
              {(field) => (
                <FormInput
                  value={projectId()}
                  disabled={isEditing()}
                  invalid={field.invalid()}
                  required={field.required()}
                  labelledBy={field.labelId}
                  describedBy={field.describedBy()}
                  onChange={(event) => {
                    idTouched.set(true);
                    projectId.set(event.value.toLowerCase());
                    clearFieldError("projectId");
                  }}
                  placeholder="例如 payments-platform"
                  accessibilityLabel={ARIA_LABELS.projectId}
                  class="font-mono disabled:opacity-60"
                />
              )}
            </FormField>
          </View>

          <FormField id="project-description" label="项目简介（可选）">
            {(field) => (
              <FormInput
                value={description()}
                labelledBy={field.labelId}
                describedBy={field.describedBy()}
                onChange={(event) => description.set(event.value)}
                placeholder="简要描述该项目的职责范围…"
                accessibilityLabel={ARIA_LABELS.projectDescription}
              />
            )}
          </FormField>

          <View class="gap-1.5">
            <FormField
              id="project-primary-workspace"
              label="主工作区（核心仓库根目录）"
              required
              error={fieldErrors().primaryWorkspace}
              headerAction={canBrowse() ? (
                <Button
                  ref={(el) => { primaryBrowseButtonRef = el; }}
                  variant="ghost"
                  size="xs"
                  label="浏览…"
                  onPress={() => void openBrowser("primary")}
                />
              ) : undefined}
            >
              {(field) => (
                <FormInput
                  value={primaryWorkspace()}
                  invalid={field.invalid()}
                  required={field.required()}
                  labelledBy={field.labelId}
                  describedBy={field.describedBy()}
                  onChange={(event) => {
                    primaryWorkspace.set(event.value);
                    clearFieldError("primaryWorkspace");
                  }}
                  placeholder="/workspace/primary-repo"
                  accessibilityLabel={ARIA_LABELS.primaryWorkspace}
                  class="font-mono text-[12px] leading-4"
                />
              )}
            </FormField>
            <If when={allWorkspaces().length > 0 && canBrowse()}>
              <Scroll horizontal contentClass="flex-row gap-1.5">
                <ToggleGroup accessibilityLabel="主工作区目录" class="flex-row gap-1.5">
                  <Each of={allWorkspaces()} key={(ws) => `prim:${ws}`}>
                    {(ws) => {
                      const active = () => primaryWorkspace().trim() === ws();
                      return (
                        <Toggle
                          pressed={active()}
                          accessibilityLabel={`主工作区目录：${workspaceDisplayName(ws())}`}
                          onChange={(event) => {
                            if (event.pressed || !active()) {
                              primaryWorkspace.set(ws());
                              clearFieldError("primaryWorkspace");
                              if (additionalFolders().includes(ws())) {
                                additionalFolders.set(additionalFolders().filter((item) => item !== ws()));
                              }
                            }
                          }}
                          class={`items-center justify-center rounded-(--radius) px-2.5 py-1 ${controlHeightClass()} ${motionClasses.color} ${focusRingClass} ${
                            active() ? "bg-primary-soft" : "bg-surface-soft hover:bg-surface-hover"
                          }`}
                        >
                          <Text class={`text-[12px] leading-4 ${active() ? "font-semibold text-accent-text" : "text-muted-foreground"}`}>
                            {workspaceDisplayName(ws())}
                          </Text>
                        </Toggle>
                      );
                    }}
                  </Each>
                </ToggleGroup>
              </Scroll>
            </If>
          </View>

          <View class="gap-2">
            <FormField
              id="project-additional-folder"
              label={`附加目录 (${additionalFolders().length})`}
              error={fieldErrors().additionalFolder}
              class="gap-2"
              headerAction={canBrowse() ? (
                <Button
                  ref={(el) => { additionalBrowseButtonRef = el; }}
                  variant="ghost"
                  size="xs"
                  icon="plus"
                  label="浏览目录…"
                  onPress={() => void openBrowser("additional")}
                />
              ) : undefined}
            >
              {(field) => (
                <View class="gap-2">
                  <If when={additionalFolders().length > 0}>
                    <View>
                      <Each of={additionalFolders()} key={(folder) => folder}>
                        {(folder, index) => (
                          <View class={`flex-row items-center justify-between gap-2 px-1 py-2 ${index() > 0 ? "border-t border-border-subtle" : ""}`}>
                            <View class="min-w-0 flex-1 gap-0.5">
                              <Text class="text-[12px] font-medium leading-4 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                                {workspaceDisplayName(folder())}
                              </Text>
                              <Text class="font-mono text-[12px] leading-4 text-muted-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                                {compactPath(folder(), 48)}
                              </Text>
                            </View>
                            <Button
                              variant="ghost"
                              size="icon"
                              class="shrink-0"
                              onPress={() => removeAdditionalFolder(folder())}
                              accessibilityLabel={ariaRemoveFolder(folder())}
                              tooltip="移除目录"
                            >
                              <Icon name="close" size="xs" tone="muted" />
                            </Button>
                          </View>
                        )}
                      </Each>
                    </View>
                  </If>

                  <View class="flex-row items-center gap-2">
                    <FormInput
                      value={extraInput()}
                      invalid={field.invalid()}
                      labelledBy={field.labelId}
                      describedBy={field.describedBy()}
                      onChange={(event) => {
                        extraInput.set(event.value);
                        clearFieldError("additionalFolder");
                      }}
                      onSubmit={() => addAdditionalFolder(extraInput())}
                      placeholder="输入绝对路径（按 Enter 添加）"
                      accessibilityLabel={ARIA_LABELS.addFolder}
                      class="min-w-0 flex-1 font-mono text-[12px] leading-4"
                    />
                    <Button
                      variant="secondary"
                      size="xs"
                      icon="plus"
                      label="添加"
                      disabled={!extraInput().trim()}
                      onPress={() => addAdditionalFolder(extraInput())}
                    />
                  </View>
                </View>
              )}
            </FormField>

            <If when={quickAdditionalCandidates().length > 0}>
              <Scroll horizontal contentClass="flex-row gap-1.5">
                <Each of={quickAdditionalCandidates()} key={(ws) => `extra:${ws}`}>
                  {(ws) => (
                    <BaseButton
                      onPress={() => addAdditionalFolder(ws())}
                      class={`flex-row items-center gap-1 rounded-(--radius) bg-surface-soft px-2.5 py-1 ${controlHeightClass()} hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
                    >
                      <Icon name="plus" size="xs" tone="muted" />
                      <Text class="text-[12px] leading-4 text-muted-foreground">
                        {workspaceDisplayName(ws())}
                      </Text>
                    </BaseButton>
                  )}
                </Each>
              </Scroll>
            </If>
          </View>

          <If when={isEditing()}>
            <View class={`gap-3 rounded-(--radius-xl) border p-4 ${confirmDelete() ? "border-danger-border bg-danger-soft/50" : "border-border-subtle bg-background"}`}>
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

        </Scroll>

        <View class={`flex-row items-center justify-end gap-2 border-t border-border-subtle ${tight() ? "pt-3" : "pt-4"}`}>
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
      )}
    </ModalDialog>
  );
}
