import { effect, horizontalSizeClass, type InputRef, Scroll, signal, Text, View, type ViewRef } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { compactPath, errorText } from "../format";
import type { WorkspaceDirectoryPage } from "../protocol";
import {
  browseDirectories,
  createSession,
  focusComposer,
  isBusy,
  registerWorkspace,
  renameSession,
  renameTargetSessionId,
  sessions,
  viewportHeight,
  workspaceBrowserOpen,
} from "../store";
import { elevatedShadow, focusRingClass, motionClasses } from "../theme";
import { Button, EmptyState, FormField, FormInput, Heading, Icon, ModalDialog } from "../ui";

export function WorkspaceBrowserDialog() {
  const page = signal<WorkspaceDirectoryPage | undefined>();
  const loading = signal(false);
  const submitting = signal(false);
  const error = signal<string | undefined>();
  let closeButtonRef: ViewRef | undefined;
  let loadRequestSeq = 0;

  const loadPath = async (targetPath?: string) => {
    const requestSeq = ++loadRequestSeq;
    loading.set(true);
    error.set(undefined);
    try {
      const next = await browseDirectories(targetPath);
      if (requestSeq !== loadRequestSeq || !workspaceBrowserOpen()) return;
      page.set(next);
    } catch (err) {
      if (requestSeq !== loadRequestSeq || !workspaceBrowserOpen()) return;
      error.set(errorText(err));
    } finally {
      if (requestSeq === loadRequestSeq && workspaceBrowserOpen()) {
        loading.set(false);
      }
    }
  };

  effect(() => {
    if (!workspaceBrowserOpen()) {
      loadRequestSeq += 1;
      loading.set(false);
      return;
    }
    submitting.set(false);
    void loadPath();
  });

  const close = () => {
    loadRequestSeq += 1;
    loading.set(false);
    workspaceBrowserOpen.set(false);
  };

  const selectCurrent = async (createNow: boolean) => {
    const currentPath = page()?.path;
    if (!currentPath || submitting() || (createNow && isBusy("create"))) return;
    error.set(undefined);
    if (!createNow) {
      registerWorkspace(currentPath);
      close();
      return;
    }
    submitting.set(true);
    try {
      await createSession(currentPath);
      registerWorkspace(currentPath);
      close();
    } catch (err) {
      error.set(errorText(err));
    } finally {
      submitting.set(false);
    }
  };

  const isRegular = () => horizontalSizeClass() === "regular";
  const tight = () => !isRegular() || viewportHeight() < 760;

  return (
    <ModalDialog
      open={workspaceBrowserOpen()}
      accessibilityLabel="添加工作区目录"
      onClose={close}
      initialFocusRef={() => closeButtonRef}
      focusScope="workspace-browser"
      fallbackFocus={focusComposer}
      layout={() => ({
        preferredMaxWidth: 540,
        preferredTopMargin: 48,
        preferredScrollMaxHeight: 280,
        chromeHeight: tight() ? 204 : 236,
      })}
    >
      {(modal) => (
      <View
        class={`w-full min-w-0 overflow-hidden rounded-(--radius-2xl) border border-border bg-surface-overlay ${tight() ? "gap-3.5 p-4" : "gap-5 p-6"}`}
        style={{ boxShadow: elevatedShadow(), maxHeight: modal.cardMaxHeight }}
      >
        <View class="flex-row items-center justify-between gap-3">
          <Heading level={2} variant="heading">添加工作区</Heading>
          <Button
            ref={(el) => { closeButtonRef = el; }}
            variant="ghost"
            size="icon"
            onPress={close}
            accessibilityLabel="关闭窗口"
          >
            <Icon name="close" size="sm" tone="muted" />
          </Button>
        </View>

        <View class="flex-row items-center justify-between gap-3 rounded-(--radius-lg) border border-border-subtle bg-background px-3.5 py-2.5">
          <Text
            class="min-w-0 flex-1 font-mono text-[13px] leading-5 text-foreground"
            style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
          >
            {page()?.path ? compactPath(page()!.path, 52) : "正在读取目录…"}
          </Text>
          <If when={page()?.parent !== null && page()?.parent !== undefined}>
            <Button
              variant="ghost"
              size="xs"
              icon="arrow-left"
              label="上一级"
              disabled={loading() || submitting()}
              onPress={() => void loadPath(page()?.parent ?? undefined)}
            />
          </If>
        </View>

        <If when={error() !== undefined}>
          <Text class="text-[13px] leading-5 text-danger-foreground" role="alert">
            {error()}
          </Text>
        </If>

        <Scroll class="w-full min-w-0" style={{ maxHeight: modal.scrollMaxHeight }} contentClass="gap-1 pb-2">
          <If
            when={(page()?.directories.length ?? 0) > 0}
            else={(
              <EmptyState
                icon="folder"
                headingLevel={3}
                title={loading() ? "正在加载目录…" : "暂无子目录"}
              />
            )}
          >
            <Each of={page()?.directories ?? []} key={(dir) => dir.path}>
              {(dir) => (
                <BaseButton
                  disabled={loading() || submitting()}
                  onPress={() => {
                    if (!submitting()) void loadPath(dir().path);
                  }}
                  accessibilityLabel={`打开目录 ${dir().name}`}
                  class={`w-full flex-row items-center justify-between gap-3 rounded-(--radius) px-3 py-2 ${
                    isRegular() ? "min-h-8" : "min-h-9"
                  } hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
                >
                  <View class="min-w-0 flex-1 flex-row items-center gap-2">
                    <Icon name="folder" size="sm" tone="muted" />
                    <Text class="min-w-0 flex-1 font-mono text-[13px] leading-5 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                      {dir().name}
                    </Text>
                  </View>
                  <Icon name="chevron-right" size="xs" tone="muted" />
                </BaseButton>
              )}
            </Each>
          </If>
        </Scroll>

        <View class="flex-row flex-wrap items-center justify-end gap-2 pt-2">
          <Button variant="ghost" size="sm" label="取消" onPress={close} />
          <Button
            variant="secondary"
            size="sm"
            label="仅添加"
            disabled={!page()?.path || loading() || submitting()}
            onPress={() => void selectCurrent(false)}
          />
          <Button
            variant="primary"
            size="sm"
            icon="plus"
            label={submitting() || isBusy("create") ? "创建中…" : "添加并新建线程"}
            busy={submitting() || isBusy("create")}
            disabled={!page()?.path || loading() || submitting() || isBusy("create")}
            onPress={() => void selectCurrent(true)}
          />
        </View>
      </View>
      )}
    </ModalDialog>
  );
}

export function RenameThreadDialog() {
  const draft = signal("");
  const localError = signal<string | undefined>();
  const submitting = signal(false);
  let inputRef: InputRef | undefined;

  effect(() => {
    const id = renameTargetSessionId();
    if (!id) return;
    const target = sessions().find((s) => s.id === id);
    draft.set(target?.title ?? "");
    localError.set(undefined);
    submitting.set(false);
  });

  const close = () => renameTargetSessionId.set(undefined);

  const submit = async () => {
    const id = renameTargetSessionId();
    if (!id || submitting() || isBusy("sessionOp")) return;
    const title = draft().trim();
    if (!title) {
      localError.set("请输入线程名称。");
      return;
    }
    localError.set(undefined);
    submitting.set(true);
    try {
      await renameSession(id, title);
      close();
    } catch (error) {
      localError.set(errorText(error));
    } finally {
      submitting.set(false);
    }
  };

  return (
    <ModalDialog
      open={renameTargetSessionId() !== undefined}
      accessibilityLabel="重命名线程"
      onClose={close}
      initialFocusRef={() => inputRef}
      focusScope="rename-thread"
      fallbackFocus={focusComposer}
      layout={{
        preferredMaxWidth: 440,
        preferredTopMargin: 72,
        preferredScrollMaxHeight: 160,
        chromeHeight: 180,
      }}
    >
      {(modal) => (
      <View
        class={`w-full min-w-0 overflow-hidden rounded-(--radius-2xl) border border-border bg-surface-overlay ${modal.compact ? "gap-4 p-4" : "gap-5 p-6"}`}
        style={{ boxShadow: elevatedShadow(), maxHeight: modal.cardMaxHeight }}
      >
        <Heading level={2} variant="heading">重命名线程</Heading>
        <FormField
          id="rename-thread-title"
          label="线程名称"
          required
          error={localError()}
        >
          {(field) => (
            <FormInput
              ref={(el) => { inputRef = el; }}
              autoFocus
              value={draft()}
              invalid={field.invalid()}
              required={field.required()}
              labelledBy={field.labelId}
              describedBy={field.describedBy()}
              onChange={(event) => {
                draft.set(event.value);
                if (localError() !== undefined) localError.set(undefined);
              }}
              onSubmit={() => void submit()}
              placeholder="输入线程名称"
              accessibilityLabel="线程名称"
              class="py-2 text-[14px]"
            />
          )}
        </FormField>
        <View class="flex-row items-center justify-end gap-2">
          <Button variant="ghost" size="sm" label="取消" onPress={close} />
          <Button
            variant="primary"
            size="sm"
            label={submitting() || isBusy("sessionOp") ? "保存中…" : "保存"}
            busy={submitting() || isBusy("sessionOp")}
            disabled={!draft().trim() || submitting() || isBusy("sessionOp")}
            onPress={() => void submit()}
          />
        </View>
      </View>
      )}
    </ModalDialog>
  );
}
