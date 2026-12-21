import {
  effect,
  horizontalSizeClass,
  type InputRef,
  type KeyEvent,
  Scroll,
  type ScrollEvent,
  type ScrollRef,
  signal,
  Text,
  View,
} from "nsh";
import { Button as BaseButton, Input } from "nsh/base";
import { computeScrollIntoViewOffset } from "../header-model";
import { isAbortError } from "../http-client";
import {
  citeFileSelectionIntoComposer,
  gitDiffData,
  openWorkspaceFile,
  searchWorkspaceFilesFast,
} from "../review-store";
import {
  activeSnapshot,
  activeThreadMeta,
  canHover,
  connectInfo,
  focusComposer,
  openReview,
  quickOpenDialogOpen,
  viewportHeight,
  workspace,
} from "../store";
import { elevatedShadow, focusRingClass, intentRevealClassFor, motionClasses, textClasses } from "../theme";
import { showToast } from "../toast";
import { Button, createCombobox, Icon, isImeComposingEvent, ModalDialog } from "../ui";

export function QuickOpenDialog() {
  const combobox = createCombobox("quick-open");
  const isRegular = () => horizontalSizeClass() === "regular";
  const query = signal("");
  const results = signal<readonly string[]>([]);
  const selectedIndex = signal(0);
  const totalCount = signal(0);
  const loading = signal(false);
  let searchInputRef: InputRef | undefined;
  let scrollRef: ScrollRef | undefined;
  let scrollOffsetY = 0;
  let scrollViewportHeight = 0;
  let fallbackViewportHeight = 316;
  const rowBounds = new Map<string, { y: number; height: number }>();
  let searchSeq = 0;
  let searchAbort: AbortController | undefined;
  let loadingTimer: ReturnType<typeof setTimeout> | undefined;

  const activeRoot = () =>
    activeSnapshot()?.workspace ||
    activeThreadMeta()?.worktreePath ||
    activeThreadMeta()?.workspace ||
    workspace() ||
    connectInfo()?.workspace ||
    "";

  const modifiedPathsSet = () => new Set((gitDiffData()?.files ?? []).map((f) => f.path));

  const clearPendingSearch = () => {
    if (loadingTimer !== undefined) {
      clearTimeout(loadingTimer);
      loadingTimer = undefined;
    }
    if (searchAbort) {
      searchAbort.abort();
      searchAbort = undefined;
    }
  };

  const runSearch = async (q: string) => {
    clearPendingSearch();
    const root = activeRoot();
    if (!root) {
      results.set([]);
      selectedIndex.set(0);
      totalCount.set(0);
      loading.set(false);
      return;
    }
    const seq = ++searchSeq;
    const controller = new AbortController();
    searchAbort = controller;

    // Avoid loading-indicator flicker on instant (<1ms) client-side fuzzy cache hits.
    loadingTimer = setTimeout(() => {
      loadingTimer = undefined;
      if (seq === searchSeq) loading.set(true);
    }, 60);

    try {
      const res = await searchWorkspaceFilesFast(root, q, {
        limit: 40,
        signal: controller.signal,
      });
      if (seq !== searchSeq) return;
      results.set(res.files);
      selectedIndex.set(0);
      totalCount.set(res.total);
      scrollOffsetY = 0;
      scrollRef?.scrollTo({ y: 0, animated: false });
    } catch (error) {
      if (isAbortError(error)) return;
      if (seq === searchSeq) {
        results.set([]);
        selectedIndex.set(0);
      }
    } finally {
      if (loadingTimer !== undefined) {
        clearTimeout(loadingTimer);
        loadingTimer = undefined;
      }
      if (seq === searchSeq) loading.set(false);
    }
  };

  const close = () => {
    clearPendingSearch();
    quickOpenDialogOpen.set(false);
    query.set("");
    selectedIndex.set(0);
    loading.set(false);
    scrollOffsetY = 0;
    rowBounds.clear();
  };

  // Instant (0ms debounce) client fuzzy search backed by searchWorkspaceFilesFast SWR cache.
  effect(() => {
    if (!quickOpenDialogOpen()) {
      clearPendingSearch();
      return;
    }
    const q = query();
    void runSearch(q);
  });

  effect(() => {
    const open = quickOpenDialogOpen();
    const list = results();
    const idx = selectedIndex();
    const activeIdx = open && list.length > 0 ? (idx >= 0 && idx < list.length ? idx : 0) : -1;
    const activePath = activeIdx >= 0 ? list[activeIdx] : undefined;
    return combobox.scheduleSync({
      open,
      inputRef: searchInputRef,
      listboxLabel: "搜索工作区文件",
      activeOptionId: activePath ? combobox.optionId(activePath) : undefined,
      options: list.map((relPath, i) => ({
        id: combobox.optionId(relPath),
        selected: i === activeIdx,
      })),
    });
  });

  const openFile = (relPath: string) => {
    close();
    void openWorkspaceFile(relPath).then((opened) => {
      if (opened) openReview("files");
    });
  };

  const citeFile = (relPath: string) => {
    citeFileSelectionIntoComposer(relPath);
    close();
    showToast(`已引用 @${relPath}`);
  };

  const scrollRowIntoView = (index: number, list: readonly string[]) => {
    const relPath = list[index];
    if (!relPath) return;
    const measured = rowBounds.get(relPath);
    const itemTop = measured ? measured.y : index * 40;
    const itemHeight = measured ? measured.height : 36;
    const viewportHeightPx = scrollViewportHeight > 0 ? scrollViewportHeight : fallbackViewportHeight;
    const nextY = computeScrollIntoViewOffset({
      itemTop,
      itemHeight,
      scrollOffsetY,
      viewportHeight: viewportHeightPx,
      padding: 4,
    });
    if (nextY !== undefined) {
      scrollOffsetY = nextY;
      scrollRef?.scrollTo({ y: nextY, animated: false });
    }
  };

  const handleKeyDown = (event: KeyEvent) => {
    const list = results();
    if ((event.key === "Escape" || event.key === "escape") && !isImeComposingEvent(event)) {
      close();
      return;
    }
    if (list.length === 0) return;
    if (event.key === "ArrowDown") {
      const nextIndex = (selectedIndex() + 1) % list.length;
      selectedIndex.set(nextIndex);
      scrollRowIntoView(nextIndex, list);
      return;
    }
    if (event.key === "ArrowUp") {
      const nextIndex = (selectedIndex() - 1 + list.length) % list.length;
      selectedIndex.set(nextIndex);
      scrollRowIntoView(nextIndex, list);
      return;
    }
    if (event.key === "Enter" && event.modifiers.shift) {
      const chosen = list[selectedIndex()] ?? list[0];
      if (chosen) citeFile(chosen);
    }
  };

  const tight = () => !isRegular() || viewportHeight() < 760;

  return (
    <ModalDialog
      open={quickOpenDialogOpen()}
      accessibilityLabel="快速打开文件"
      onClose={close}
      initialFocusRef={() => searchInputRef}
      focusScope="quick-open"
      fallbackFocus={focusComposer}
      layout={() => ({
        preferredMaxWidth: 540,
        preferredTopMargin: 64,
        preferredScrollMaxHeight: tight() ? 244 : 316,
        chromeHeight: 140,
      })}
    >
      {(modal) => {
        fallbackViewportHeight = modal.scrollMaxHeight;
        return (
      <View
        captureKeys={["up", "down", "shift+enter", "escape"]}
        onKeyDown={handleKeyDown}
        class="w-full min-w-0 overflow-hidden rounded-(--radius-2xl) border border-border bg-surface-overlay"
        style={{ boxShadow: elevatedShadow(), maxHeight: modal.cardMaxHeight }}
      >
        <View testID={combobox.inputHostId} class="flex-row items-center gap-2.5 border-b border-border-subtle px-4 py-3">
          <Icon name="search" size="sm" tone="muted" />
          <Input
            ref={(el) => { searchInputRef = el; }}
            autoFocus
            value={query()}
            onChange={(e) => query.set(e.value)}
            onKeyPress={(event) => {
              if (event.key === "Escape" && !isImeComposingEvent(event)) close();
            }}
            onSubmit={() => {
              const list = results();
              const chosen = list[selectedIndex()] ?? list[0];
              if (chosen) openFile(chosen);
            }}
            placeholder="搜索并打开工作区文件（Shift+Enter 直接引用）…"
            accessibilityLabel="搜索工作区文件"
            class="min-w-0 flex-1 bg-transparent text-[14px] leading-5 text-foreground placeholder:text-dim-foreground"
          />
          <Text class={`${textClasses.stat} text-muted-foreground`}>
            {loading() ? "…" : `${totalCount()}`}
          </Text>
          <Button variant="ghost" size="icon" class="shrink-0" onPress={close} accessibilityLabel="关闭快速打开">
            <Icon name="close" size="xs" tone="muted" />
          </Button>
        </View>

        <View testID={combobox.listboxHostId} class="p-2">
          <Scroll
            ref={(ref) => { scrollRef = ref; }}
            role="listbox"
            accessibilityLabel="搜索工作区文件"
            class="w-full min-w-0"
            style={{ maxHeight: modal.scrollMaxHeight }}
            contentClass="gap-1"
            scrollEventThrottle={16}
            onLayout={(event) => {
              scrollViewportHeight = event.bounds.size.height;
            }}
            onScroll={(event: ScrollEvent) => {
              scrollOffsetY = event.offset.y;
              if (event.size.height > 0) scrollViewportHeight = event.size.height;
            }}
            onScrollEnd={(event) => {
              scrollOffsetY = event.offset.y;
            }}
          >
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
                  const isModified = () => modifiedPathsSet().has(relPath());
                  return (
                    <View
                      onLayout={(event) => {
                        rowBounds.set(relPath(), {
                          y: event.bounds.origin.y,
                          height: event.bounds.size.height,
                        });
                      }}
                      onMouseEnter={() => selectedIndex.set(index())}
                      class={`group flex-row items-center gap-1 rounded-(--radius) ${
                        active() ? "bg-surface-hover" : "bg-transparent"
                      } ${motionClasses.color}`}
                    >
                      <BaseButton
                        role="option"
                        selected={active()}
                        onPress={() => openFile(relPath())}
                        accessibilityLabel={`打开 ${relPath()}`}
                        class={`h-9 min-w-0 flex-1 flex-row items-center gap-2 rounded-(--radius) px-2.5 ${motionClasses.color} ${focusRingClass}`}
                      >
                        <Icon name="file" size="xs" tone={active() ? "accent" : "muted"} />
                        <Text
                          class="min-w-0 flex-1 font-mono text-[13px] leading-5 text-foreground"
                          style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
                        >
                          {relPath()}
                        </Text>
                        <If when={isModified()}>
                          <View class="shrink-0 flex-row items-center gap-1.5 rounded-(--radius-sm) border border-border bg-surface-soft px-2 py-0.5">
                            <View class="size-1.5 rounded-full bg-primary" />
                            <Text class="text-[12px] font-medium leading-4 text-muted-foreground">已修改</Text>
                          </View>
                        </If>
                      </BaseButton>
                      <View class={intentRevealClassFor(canHover() && !active())}>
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
      </View>
        );
      }}
    </ModalDialog>
  );
}
