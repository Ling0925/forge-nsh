import { effect, horizontalSizeClass, Scroll, signal, Text, View } from "nsh";
import { Button as BaseButton, Dialog, Input } from "nsh/base";
import { gatewaySearchFiles } from "../git-client";
import { insertFilePathIntoComposer, openWorkspaceFile } from "../review-store";
import {
  activeSnapshot,
  activeThreadMeta,
  openReview,
  quickOpenDialogOpen,
  workspace,
} from "../store";
import { elevatedShadow, focusRingClass, motionClasses, textClasses } from "../theme";
import { showToast } from "../toast";
import { Button } from "../ui/button";
import { Icon } from "../ui/icon";

export function QuickOpenDialog() {
  const isRegular = () => horizontalSizeClass() === "regular";
  const query = signal("");
  const results = signal<readonly string[]>([]);
  const totalCount = signal(0);
  const loading = signal(false);
  let searchSeq = 0;

  const activeRoot = () =>
    activeSnapshot()?.workspace ||
    activeThreadMeta()?.worktreePath ||
    activeThreadMeta()?.workspace ||
    workspace();

  const runSearch = async (q: string) => {
    const root = activeRoot();
    if (!root) {
      results.set([]);
      return;
    }
    const seq = ++searchSeq;
    loading.set(true);
    try {
      const res = await gatewaySearchFiles({ rootPath: root, query: q, limit: 40 });
      if (seq !== searchSeq) return;
      results.set(res.files);
      totalCount.set(res.total);
    } catch {
      if (seq === searchSeq) results.set([]);
    } finally {
      if (seq === searchSeq) loading.set(false);
    }
  };

  effect(() => {
    if (!quickOpenDialogOpen()) return;
    void runSearch(query());
  });

  const close = () => {
    quickOpenDialogOpen.set(false);
    query.set("");
  };

  const openFile = (relPath: string) => {
    const root = activeRoot();
    close();
    openReview("files");
    if (root) {
      const full = relPath.startsWith("/") ? relPath : `${root.replace(/\/$/, "")}/${relPath}`;
      void openWorkspaceFile(full);
    }
  };

  const citeFile = (relPath: string) => {
    insertFilePathIntoComposer(relPath);
    close();
    showToast(`Cited @${relPath}`);
  };

  return (
    <Dialog
      open={quickOpenDialogOpen()}
      animation="fade"
      accessibilityLabel="Quick open file"
      onOpenChange={(event) => {
        if (!event.open) close();
      }}
      backdropClass="bg-black/35"
      class={`mx-auto w-full max-w-[540px] ${isRegular() ? "mt-20 px-4" : "mt-6 px-2.5"}`}
    >
      <View
        class="overflow-hidden rounded-(--radius-2xl) border border-border bg-surface-overlay"
        style={{ boxShadow: elevatedShadow() }}
      >
        <View class="flex-row items-center gap-2 border-b border-border-subtle px-3 py-2.5">
          <Icon name="search" size="sm" tone="muted" />
          <Input
            autoFocus
            value={query()}
            onChange={(e) => query.set(e.value)}
            onSubmit={() => {
              const first = results()[0];
              if (first) openFile(first);
            }}
            placeholder="Quick open file in workspace…"
            accessibilityLabel="Search workspace files"
            class="min-w-0 flex-1 bg-transparent text-[13px] leading-5 text-foreground placeholder:text-muted-foreground"
          />
          <Text class="font-mono text-[10.5px] leading-4 text-muted-foreground">
            {loading() ? "…" : `${totalCount()}`}
          </Text>
          <Button variant="ghost" size="icon" class="size-6 min-h-6" onPress={close} accessibilityLabel="Close quick open">
            <Icon name="close" size="xs" tone="muted" />
          </Button>
        </View>

        <Scroll style={{ maxHeight: isRegular() ? 340 : 260 }} contentClass="gap-0.5 p-1.5">
          <If
            when={results().length > 0}
            else={(
              <View class="items-center justify-center py-8">
                <Text class={textClasses.secondary}>
                  {loading() ? "Searching files…" : "No matching files"}
                </Text>
              </View>
            )}
          >
            <Each of={results()} key={(path) => path}>
              {(relPath) => (
                <View class="group flex-row items-center gap-1">
                  <BaseButton
                    onPress={() => openFile(relPath())}
                    accessibilityLabel={`Open ${relPath()}`}
                    class={`min-w-0 flex-1 flex-row items-center gap-2 rounded-(--radius) px-2.5 py-1.5 hover:bg-surface-hover ${motionClasses.color} ${focusRingClass}`}
                  >
                    <Icon name="file" size="xs" tone="muted" />
                    <Text
                      class="min-w-0 flex-1 font-mono text-[12px] leading-4 text-foreground"
                      style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                    >
                      {relPath()}
                    </Text>
                  </BaseButton>
                  <Button
                    variant="ghost"
                    size="xs"
                    label="@ Cite"
                    onPress={() => citeFile(relPath())}
                    accessibilityLabel={`Cite ${relPath()} in composer`}
                  />
                </View>
              )}
            </Each>
          </If>
        </Scroll>
      </View>
    </Dialog>
  );
}
