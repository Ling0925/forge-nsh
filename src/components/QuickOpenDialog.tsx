import { effect, horizontalSizeClass, type KeyEvent, Scroll, signal, Text, View } from "nsh";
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
import { elevatedShadow, focusRingClass, intentRevealClass, motionClasses, textClasses } from "../theme";
import { showToast } from "../toast";
import { Button } from "../ui/button";
import { Icon } from "../ui/icon";

export function QuickOpenDialog() {
  const isRegular = () => horizontalSizeClass() === "regular";
  const query = signal("");
  const results = signal<readonly string[]>([]);
  const selectedIndex = signal(0);
  const totalCount = signal(0);
  const loading = signal(false);
  let searchSeq = 0;
  let searchTimer: ReturnType<typeof setTimeout> | undefined;

  const activeRoot = () =>
    activeSnapshot()?.workspace ||
    activeThreadMeta()?.worktreePath ||
    activeThreadMeta()?.workspace ||
    workspace();

  const runSearch = async (q: string) => {
    const root = activeRoot();
    if (!root) {
      results.set([]);
      selectedIndex.set(0);
      totalCount.set(0);
      return;
    }
    const seq = ++searchSeq;
    loading.set(true);
    try {
      const res = await gatewaySearchFiles({ rootPath: root, query: q, limit: 40 });
      if (seq !== searchSeq) return;
      results.set(res.files);
      selectedIndex.set(0);
      totalCount.set(res.total);
    } catch {
      if (seq === searchSeq) {
        results.set([]);
        selectedIndex.set(0);
      }
    } finally {
      if (seq === searchSeq) loading.set(false);
    }
  };

  effect(() => {
    if (searchTimer !== undefined) {
      clearTimeout(searchTimer);
      searchTimer = undefined;
    }
    if (!quickOpenDialogOpen()) return;
    const q = query();
    const delay = q.trim() === "" ? 0 : 100;
    searchTimer = setTimeout(() => {
      searchTimer = undefined;
      void runSearch(q);
    }, delay);
  });

  const close = () => {
    if (searchTimer !== undefined) {
      clearTimeout(searchTimer);
      searchTimer = undefined;
    }
    quickOpenDialogOpen.set(false);
    query.set("");
    selectedIndex.set(0);
  };

  const openFile = (relPath: string) => {
    close();
    openReview("files");
    void openWorkspaceFile(relPath);
  };

  const citeFile = (relPath: string) => {
    insertFilePathIntoComposer(relPath);
    close();
    showToast(`已引用 @${relPath}`);
  };

  const handleKeyDown = (event: KeyEvent) => {
    const list = results();
    if (event.key === "Escape" || event.key === "escape") {
      close();
      return;
    }
    if (list.length === 0) return;
    if (event.key === "ArrowDown") {
      selectedIndex.set((selectedIndex() + 1) % list.length);
      return;
    }
    if (event.key === "ArrowUp") {
      selectedIndex.set((selectedIndex() - 1 + list.length) % list.length);
      return;
    }
    if (event.key === "Enter" && event.modifiers.shift) {
      const chosen = list[selectedIndex()] ?? list[0];
      if (chosen) citeFile(chosen);
    }
  };

  return (
    <Dialog
      open={quickOpenDialogOpen()}
      animation="fade"
      accessibilityLabel="快速打开文件"
      onOpenChange={(event) => {
        if (!event.open) close();
      }}
      backdropClass="bg-black/35"
      class={`mx-auto w-full max-w-[540px] ${isRegular() ? "mt-20 px-4" : "mt-6 px-2.5"}`}
    >
      <View
        captureKeys={["up", "down", "shift+enter"]}
        onKeyDown={handleKeyDown}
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
              const list = results();
              const chosen = list[selectedIndex()] ?? list[0];
              if (chosen) openFile(chosen);
            }}
            placeholder="搜索并打开工作区文件（Shift+Enter 直接引用）…"
            accessibilityLabel="搜索工作区文件"
            class="min-w-0 flex-1 bg-transparent text-[13px] leading-5 text-foreground placeholder:text-muted-foreground"
          />
          <Text class="font-mono text-[10.5px] leading-4 text-muted-foreground">
            {loading() ? "…" : `${totalCount()}`}
          </Text>
          <Button variant="ghost" size="icon" class="shrink-0" onPress={close} accessibilityLabel="关闭快速打开">
            <Icon name="close" size="xs" tone="muted" />
          </Button>
        </View>

        <Scroll style={{ maxHeight: isRegular() ? 340 : 260 }} contentClass="gap-0.5 p-1.5">
          <If
            when={results().length > 0}
            else={(
              <View class="items-center justify-center py-8">
                <Text class={textClasses.secondary}>
                  {loading() ? "正在搜索文件…" : "未找到匹配文件"}
                </Text>
              </View>
            )}
          >
            <Each of={results()} key={(path) => path}>
              {(relPath, index) => {
                const active = () => selectedIndex() === index();
                return (
                  <View
                    onMouseEnter={() => selectedIndex.set(index())}
                    class={`group flex-row items-center gap-1 rounded-(--radius) ${
                      active() ? "bg-surface-hover" : "bg-transparent"
                    } ${motionClasses.color}`}
                  >
                    <BaseButton
                      selected={active()}
                      onPress={() => openFile(relPath())}
                      accessibilityLabel={`打开 ${relPath()}`}
                      class={`min-w-0 flex-1 flex-row items-center gap-2 rounded-(--radius) px-2.5 py-1.5 ${
                        isRegular() ? "min-h-8" : "min-h-9"
                      } ${motionClasses.color} ${focusRingClass}`}
                    >
                      <Icon name="file" size="xs" tone={active() ? "accent" : "muted"} />
                      <Text
                        class="min-w-0 flex-1 font-mono text-[12px] leading-4 text-foreground"
                        style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                      >
                        {relPath()}
                      </Text>
                    </BaseButton>
                    <View class={isRegular() && !active() ? intentRevealClass : ""}>
                      <Button
                        variant="ghost"
                        size="xs"
                        label="@ 引用"
                        onPress={() => citeFile(relPath())}
                        accessibilityLabel={`在输入框引用 ${relPath()}`}
                      />
                    </View>
                  </View>
                );
              }}
            </Each>
          </If>
        </Scroll>
      </View>
    </Dialog>
  );
}
