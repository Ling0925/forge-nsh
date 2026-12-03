import { effect, horizontalSizeClass, Scroll, signal, Text, View } from "nsh";
import { Button as BaseButton, Dialog, Input } from "nsh/base";
import { compactPath, errorText } from "../format";
import type { WorkspaceDirectoryPage } from "../protocol";
import {
  browseDirectories,
  createSession,
  registerWorkspace,
  renameSession,
  renameTargetSessionId,
  sessions,
  workspaceBrowserOpen,
} from "../store";
import { elevatedShadow, focusRingClass, motionClasses, textClasses } from "../theme";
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

  return (
    <Dialog
      open={workspaceBrowserOpen()}
      animation="fade"
      accessibilityLabel="Add workspace directory"
      onOpenChange={(event) => {
        if (!event.open) close();
      }}
      backdropClass="bg-black/35"
      class={`mx-auto w-full max-w-[520px] ${isRegular() ? "mt-16 px-4" : "mt-6 px-2.5"}`}
    >
      <View
        class="gap-3 rounded-(--radius-2xl) border border-border bg-surface-overlay p-4"
        style={{ boxShadow: elevatedShadow() }}
      >
        <View class="flex-row items-center justify-between gap-2">
          <Text class={textClasses.heading}>Add workspace</Text>
          <Button variant="ghost" size="icon" onPress={close} accessibilityLabel="Close dialog">
            <Icon name="close" size="xs" tone="muted" />
          </Button>
        </View>

        <View class="flex-row items-center justify-between gap-2 rounded-(--radius) bg-surface-soft px-3 py-2">
          <Text
            class="min-w-0 flex-1 font-mono text-[11.5px] leading-4 text-foreground"
            style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
          >
            {page()?.path ? compactPath(page()!.path, 52) : "Loading…"}
          </Text>
          <If when={page()?.parent !== null && page()?.parent !== undefined}>
            <Button
              variant="ghost"
              size="xs"
              icon="arrow-left"
              label="Up"
              disabled={loading()}
              onPress={() => void loadPath(page()?.parent ?? undefined)}
            />
          </If>
        </View>

        <If when={error() !== undefined}>
          <Text class="text-[12px] leading-4 text-danger-foreground" role="alert">
            {error()}
          </Text>
        </If>

        <Scroll style={{ maxHeight: 280 }} contentClass="gap-0.5">
          <If
            when={(page()?.directories.length ?? 0) > 0}
            else={(
              <EmptyState
                icon="folder"
                title={loading() ? "Loading directories…" : "No subdirectories"}
              />
            )}
          >
            <Each of={page()?.directories ?? []} key={(dir) => dir.path}>
              {(dir) => (
                <BaseButton
                  onPress={() => void loadPath(dir().path)}
                  accessibilityLabel={`Open directory ${dir().name}`}
                  class={`w-full flex-row items-center justify-between gap-2 rounded-(--radius) px-2.5 py-1.5 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
                >
                  <View class="min-w-0 flex-1 flex-row items-center gap-2">
                    <Icon name="folder" size="xs" tone="accent" />
                    <Text class="min-w-0 flex-1 font-mono text-[12px] leading-4 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
                      {dir().name}
                    </Text>
                  </View>
                  <Icon name="chevron-right" size="xs" tone="muted" />
                </BaseButton>
              )}
            </Each>
          </If>
        </Scroll>

        <View class="flex-row flex-wrap items-center justify-end gap-2 border-t border-border-subtle pt-3">
          <Button variant="ghost" size="sm" label="Cancel" onPress={close} />
          <Button
            variant="secondary"
            size="sm"
            label="Add workspace"
            disabled={!page()?.path || loading()}
            onPress={() => void selectCurrent(false)}
          />
          <Button
            variant="primary"
            size="sm"
            icon="plus"
            label="Add & New thread"
            disabled={!page()?.path || loading()}
            onPress={() => void selectCurrent(true)}
          />
        </View>
      </View>
    </Dialog>
  );
}

export function RenameThreadDialog() {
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

  return (
    <Dialog
      open={renameTargetSessionId() !== undefined}
      animation="fade"
      accessibilityLabel="Rename thread"
      onOpenChange={(event) => {
        if (!event.open) close();
      }}
      backdropClass="bg-black/35"
      class="mx-auto mt-24 w-full max-w-[420px] px-4"
    >
      <View
        class="gap-3 rounded-(--radius-2xl) border border-border bg-surface-overlay p-4"
        style={{ boxShadow: elevatedShadow() }}
      >
        <Text class={textClasses.heading}>Rename thread</Text>
        <Input
          autoFocus
          value={draft()}
          onChange={(event) => draft.set(event.value)}
          onSubmit={() => void submit()}
          placeholder="Thread title"
          accessibilityLabel="Thread title"
          class="rounded-(--radius) border border-input bg-background px-3 py-2 text-[13px] leading-5 text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        />
        <View class="flex-row items-center justify-end gap-2">
          <Button variant="ghost" size="sm" label="Cancel" onPress={close} />
          <Button
            variant="primary"
            size="sm"
            label="Save"
            disabled={!draft().trim()}
            onPress={() => void submit()}
          />
        </View>
      </View>
    </Dialog>
  );
}
