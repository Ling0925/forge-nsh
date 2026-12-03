import { horizontalSizeClass, Scroll, Text, View } from "nsh";
import { Dialog } from "nsh/base";
import { shortcutsDialogOpen } from "../store";
import { elevatedShadow, textClasses } from "../theme";
import { Button } from "../ui/button";
import { Icon } from "../ui/icon";

const SHORTCUT_GROUPS: readonly {
  title: string;
  items: readonly { keys: string; label: string }[];
}[] = [
  {
    title: "Navigation",
    items: [
      { keys: "⌘K", label: "Command palette" },
      { keys: "⌘P", label: "Quick open file" },
      { keys: "⌘J", label: "Jump to next blocked item" },
      { keys: "⌘[ / ⌘]", label: "Previous / next thread" },
      { keys: "⌘B", label: "Toggle sidebar" },
      { keys: "⌘⇧R", label: "Toggle review drawer" },
      { keys: "⌘/", label: "Keyboard shortcuts" },
    ],
  },
  {
    title: "Threads & Composer",
    items: [
      { keys: "⌘N", label: "New thread (Worktree / CLI / Scratch)" },
      { keys: "⌘↵", label: "Background submit & open fresh draft" },
      { keys: "/command", label: "Slash commands (/plan /compact /review…)" },
      { keys: "@file", label: "Fuzzy-search & cite workspace files" },
    ],
  },
  {
    title: "Hybrid Stage & Terminal",
    items: [
      { keys: "⌘1 / ⌘2 / ⌘3", label: "Switch Chat / Split / Terminal view" },
      { keys: "⌘`", label: "Toggle bottom terminal dock" },
      { keys: "⌘D / ⌘⇧D", label: "Split terminal right / down" },
      { keys: "⌘⇧Z", label: "Zoom / unzoom terminal pane" },
    ],
  },
];

export function ShortcutsDialog() {
  const isRegular = () => horizontalSizeClass() === "regular";
  const close = () => shortcutsDialogOpen.set(false);

  return (
    <Dialog
      open={shortcutsDialogOpen()}
      animation="fade"
      accessibilityLabel="Keyboard shortcuts"
      onOpenChange={(event) => {
        if (!event.open) close();
      }}
      backdropClass="bg-black/35"
      class={`mx-auto w-full max-w-[480px] ${isRegular() ? "mt-16 px-4" : "mt-6 px-2.5"}`}
    >
      <View
        class="gap-3 rounded-(--radius-2xl) border border-border bg-surface-overlay p-4"
        style={{ boxShadow: elevatedShadow() }}
      >
        <View class="flex-row items-center justify-between gap-2">
          <Text class={textClasses.heading}>Keyboard shortcuts</Text>
          <Button variant="ghost" size="icon" onPress={close} accessibilityLabel="Close dialog">
            <Icon name="close" size="xs" tone="muted" />
          </Button>
        </View>

        <Scroll style={{ maxHeight: 420 }} contentClass="gap-4">
          {SHORTCUT_GROUPS.map((group) => (
            <View class="gap-1.5">
              <Text class="text-[11px] font-semibold leading-4 text-muted-foreground">
                {group.title}
              </Text>
              <View class="gap-1">
                {group.items.map((item) => (
                  <View class="flex-row items-center justify-between gap-3 rounded-(--radius) px-2 py-1">
                    <Text class="text-[12px] leading-4 text-foreground">{item.label}</Text>
                    <View class="rounded-(--radius-sm) bg-surface-soft px-1.5 py-0.5">
                      <Text class="font-mono text-[11px] font-medium leading-4 text-muted-foreground">
                        {item.keys}
                      </Text>
                    </View>
                  </View>
                ))}
              </View>
            </View>
          ))}
        </Scroll>
      </View>
    </Dialog>
  );
}
