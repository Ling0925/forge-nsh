import { effect, horizontalSizeClass, Scroll, signal, Text, View } from "nsh";
import { Button as BaseButton, Dialog, Input } from "nsh/base";
import { compactPath, errorText } from "../format";
import { computeModalLayout } from "../header-model";
import type { WorkspaceDirectoryPage } from "../protocol";
import {
  browseDirectories,
  createSession,
  registerWorkspace,
  renameSession,
  renameTargetSessionId,
  sessions,
  viewportHeight,
  viewportWidth,
  workspaceBrowserOpen,
} from "../store";
import { elevatedShadow, focusRingClass, modalScrimClass, motionClasses, textClasses } from "../theme";
import { Button, EmptyState, Icon } from "../ui";

export function WorkspaceBrowserDialog() {
  const page = signal<WorkspaceDirectoryPage | undefined>();
  const loading = signal(false);
  const error = signal<string | undefined>();

  const loadPath = async (targetPath?: string) => {
    loading.set(true);
    error.set(undefined);
    try {
      const next = await browseDirectories(targetPath);
      page.set(next);
    } catch (err) {
      error.set(errorText(err));
    } finally {
      loading.set(false);
    }
  };

  effect(() => {
    if (workspaceBrowserOpen()) {
      void loadPath();
    }
  });

  const close = () => workspaceBrowserOpen.set(false);

  const selectCurrent = async (createNow: boolean) => {
    const currentPath = page()?.path;
    if (!currentPath) return;
    registerWorkspace(currentPath);
    close();
    if (createNow) {
      await createSession(currentPath);
    }
  };

  const isRegular = () => horizontalSizeClass() === "regular";
  const tight = () => !isRegular() || viewportHeight() < 760;
  const modal = () => computeModalLayout(viewportWidth(), viewportHeight(), {
    preferredMaxWidth: 540,
    preferredTopMargin: 48,
    preferredScrollMaxHeight: 280,
    chromeHeight: tight() ? 204 : 236,
  });

  return (
    <Dialog
      open={workspaceBrowserOpen()}
      animation="fade"
      accessibilityLabel="添加工作区目录"
      onOpenChange={(event) => {
        if (!event.open) close();
      }}
      backdropClass={modalScrimClass}
      class="mx-auto"
      style={{
        width: modal().dialogWidth,
        maxWidth: modal().dialogWidth,
        marginTop: modal().marginTop,
        marginBottom: modal().marginBottom,
      }}
    >
      <View
        class={`w-full min-w-0 overflow-hidden rounded-(--radius-2xl) border border-border bg-surface-overlay ${tight() ? "gap-3.5 p-4" : "gap-5 p-6"}`}
        style={{ boxShadow: elevatedShadow(), maxHeight: modal().cardMaxHeight }}
      >
        <View class="flex-row items-center justify-between gap-3">
          <Text class={textClasses.heading}>添加工作区</Text>
          <Button variant="ghost" size="icon" onPress={close} accessibilityLabel="关闭窗口">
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
              disabled={loading()}
              onPress={() => void loadPath(page()?.parent ?? undefined)}
            />
          </If>
        </View>

        <If when={error() !== undefined}>
          <Text class="text-[13px] leading-5 text-danger-foreground" role="alert">
            {error()}
          </Text>
        </If>

        <Scroll class="w-full min-w-0" style={{ maxHeight: modal().scrollMaxHeight }} contentClass="gap-1 pb-2">
          <If
            when={(page()?.directories.length ?? 0) > 0}
            else={(
              <EmptyState
                icon="folder"
                title={loading() ? "正在加载目录…" : "暂无子目录"}
              />
            )}
          >
            <Each of={page()?.directories ?? []} key={(dir) => dir.path}>
              {(dir) => (
                <BaseButton
                  onPress={() => void loadPath(dir().path)}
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
            disabled={!page()?.path || loading()}
            onPress={() => void selectCurrent(false)}
          />
          <Button
            variant="primary"
            size="sm"
            icon="plus"
            label="添加并新建线程"
            disabled={!page()?.path || loading()}
            onPress={() => void selectCurrent(true)}
          />
        </View>
      </View>
    </Dialog>
  );
}

export function RenameThreadDialog() {
  const isRegular = () => horizontalSizeClass() === "regular";
  const draft = signal("");

  effect(() => {
    const id = renameTargetSessionId();
    if (!id) return;
    const target = sessions().find((s) => s.id === id);
    draft.set(target?.title ?? "");
  });

  const close = () => renameTargetSessionId.set(undefined);

  const submit = async () => {
    const id = renameTargetSessionId();
    const title = draft().trim();
    if (!id || !title) return;
    close();
    await renameSession(id, title);
  };

  const modal = () => computeModalLayout(viewportWidth(), viewportHeight(), {
    preferredMaxWidth: 440,
    preferredTopMargin: 72,
    preferredScrollMaxHeight: 160,
    chromeHeight: 180,
  });

  return (
    <Dialog
      open={renameTargetSessionId() !== undefined}
      animation="fade"
      accessibilityLabel="重命名线程"
      onOpenChange={(event) => {
        if (!event.open) close();
      }}
      backdropClass={modalScrimClass}
      class="mx-auto"
      style={{
        width: modal().dialogWidth,
        maxWidth: modal().dialogWidth,
        marginTop: modal().marginTop,
        marginBottom: modal().marginBottom,
      }}
    >
      <View
        class={`w-full min-w-0 overflow-hidden rounded-(--radius-2xl) border border-border bg-surface-overlay ${modal().compact ? "gap-4 p-4" : "gap-5 p-6"}`}
        style={{ boxShadow: elevatedShadow(), maxHeight: modal().cardMaxHeight }}
      >
        <Text class={textClasses.heading}>重命名线程</Text>
        <Input
          autoFocus
          value={draft()}
          onChange={(event) => draft.set(event.value)}
          onSubmit={() => void submit()}
          placeholder="输入线程名称"
          accessibilityLabel="线程名称"
          class={`${isRegular() ? "min-h-8" : "min-h-9"} rounded-(--radius) border border-input bg-background px-3 py-2 text-[14px] leading-5 text-foreground placeholder:text-dim-foreground focus-visible:outline-2 focus-visible:outline-ring`}
        />
        <View class="flex-row items-center justify-end gap-2">
          <Button variant="ghost" size="sm" label="取消" onPress={close} />
          <Button
            variant="primary"
            size="sm"
            label="保存"
            disabled={!draft().trim()}
            onPress={() => void submit()}
          />
        </View>
      </View>
    </Dialog>
  );
}
