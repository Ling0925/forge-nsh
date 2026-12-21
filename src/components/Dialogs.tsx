import { effect, horizontalSizeClass, type InputRef, Scroll, signal, Text, View, type ViewRef } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { compactPath, errorText } from "../format";
import type { WorkspaceDirectoryPage } from "../protocol";
import { panesForThread } from "../pty-store";
import {
  browseDirectories,
  createSession,
  focusComposer,
  isBusy,
  lastError,
  registerWorkspace,
  removeWorktreeForThread,
  removeWorktreeTargetSessionId,
  renameSession,
  renameTargetSessionId,
  sessions,
  threadMetaFor,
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

export function RemoveWorktreeDialog() {
  const localError = signal<string | undefined>();
  const submitting = signal(false);
  let cancelButtonRef: ViewRef | undefined;

  const targetId = () => removeWorktreeTargetSessionId();
  const targetSession = () => {
    const id = targetId();
    return id ? sessions().find((s) => s.id === id) : undefined;
  };
  const targetMeta = () => {
    const id = targetId();
    return id ? threadMetaFor(id) : undefined;
  };
  const threadTitle = () => targetSession()?.title || targetMeta()?.title || "未命名线程";
  const worktreePath = () => targetMeta()?.worktreePath;
  const activePaneCount = () => {
    const id = targetId();
    return id ? panesForThread(id).length : 0;
  };
  const isPtyOnly = () => targetMeta()?.kind === "pty";

  effect(() => {
    targetId();
    localError.set(undefined);
    submitting.set(false);
  });

  const close = () => {
    if (submitting() || isBusy("sessionOp")) return;
    removeWorktreeTargetSessionId.set(undefined);
  };

  const confirm = async () => {
    const id = targetId();
    if (!id || !worktreePath() || submitting() || isBusy("sessionOp")) return;
    localError.set(undefined);
    submitting.set(true);
    try {
      const ok = await removeWorktreeForThread(id);
      if (ok) {
        removeWorktreeTargetSessionId.set(undefined);
      } else {
        localError.set(lastError() ?? "移除工作树失败");
      }
    } catch (error) {
      localError.set(errorText(error));
    } finally {
      submitting.set(false);
    }
  };

  return (
    <ModalDialog
      open={removeWorktreeTargetSessionId() !== undefined}
      accessibilityLabel="确认移除工作树"
      onClose={close}
      initialFocusRef={() => cancelButtonRef}
      focusScope="remove-worktree"
      fallbackFocus={focusComposer}
      layout={{
        preferredMaxWidth: 460,
        preferredTopMargin: 72,
        preferredScrollMaxHeight: 220,
        chromeHeight: 220,
      }}
    >
      {(modal) => (
        <View
          class={`w-full min-w-0 overflow-hidden rounded-(--radius-2xl) border border-border bg-surface-overlay ${modal.compact ? "gap-4 p-4" : "gap-5 p-6"}`}
          style={{ boxShadow: elevatedShadow(), maxHeight: modal.cardMaxHeight }}
        >
          <View class="gap-1.5">
            <Heading level={2} variant="heading">移除工作树</Heading>
            <Text class="text-[13px] leading-5 text-muted-foreground">
              {isPtyOnly()
                ? "确认后将关闭该线程下所有活跃终端窗格、移除 Git 工作树，并删除此独立终端线程。"
                : "确认后将关闭该线程下所有活跃终端窗格、移除 Git 工作树，并将此线程自动归档。"}
            </Text>
          </View>

          <View class="gap-2 rounded-(--radius-lg) border border-border-subtle bg-background px-3.5 py-2.5">
            <View class="flex-row items-start gap-3">
              <View style={{ width: 72, flexShrink: 0 }}>
                <Text class="text-[12px] leading-5 text-muted-foreground">目标线程</Text>
              </View>
              <Text
                class="min-w-0 flex-1 text-[13px] font-medium leading-5 text-foreground"
                style={{ numberOfLines: 2, textOverflow: "ellipsis" }}
              >
                {threadTitle()}
              </Text>
            </View>
            <View class="flex-row items-start gap-3">
              <View style={{ width: 72, flexShrink: 0 }}>
                <Text class="text-[12px] leading-5 text-muted-foreground">工作树路径</Text>
              </View>
              <Text
                class="min-w-0 flex-1 font-mono text-[12px] leading-5 text-foreground tabular-nums"
                style={{ numberOfLines: 2, textOverflow: "ellipsis" }}
              >
                {worktreePath() ? compactPath(worktreePath()!, 52) : "—"}
              </Text>
            </View>
            <View class="flex-row items-start gap-3">
              <View style={{ width: 72, flexShrink: 0 }}>
                <Text class="text-[12px] leading-5 text-muted-foreground">活跃终端</Text>
              </View>
              <Text class="min-w-0 flex-1 font-mono text-[12px] leading-5 text-foreground tabular-nums">
                {activePaneCount() > 0 ? `${activePaneCount()} 个运行中终端将被关闭` : "0 个"}
              </Text>
            </View>
            <View class="flex-row items-start gap-3">
              <View style={{ width: 72, flexShrink: 0 }}>
                <Text class="text-[12px] leading-5 text-muted-foreground">线程处理</Text>
              </View>
              <Text class="min-w-0 flex-1 text-[12px] leading-5 text-danger-foreground">
                {isPtyOnly() ? "删除独立终端线程" : "归档会话线程"}
              </Text>
            </View>
          </View>

          <If when={localError() !== undefined}>
            <Text class="text-[13px] leading-5 text-danger-foreground" role="alert">
              {localError()}
            </Text>
          </If>

          <View class="flex-row items-center justify-end gap-2">
            <Button
              ref={(el) => { cancelButtonRef = el; }}
              variant="ghost"
              size="sm"
              label="取消"
              disabled={submitting() || isBusy("sessionOp")}
              onPress={close}
            />
            <Button
              variant="danger"
              size="sm"
              icon="trash"
              label={submitting() || isBusy("sessionOp") ? "移除中…" : "确认移除"}
              busy={submitting() || isBusy("sessionOp")}
              disabled={!worktreePath() || submitting() || isBusy("sessionOp")}
              onPress={() => void confirm()}
            />
          </View>
        </View>
      )}
    </ModalDialog>
  );
}
