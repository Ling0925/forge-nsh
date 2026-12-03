import { horizontalSizeClass, Scroll, Text, View } from "nsh";
import { Dialog } from "nsh/base";
import { shortcutsDialogOpen } from "../store";
import { elevatedShadow, textClasses } from "../theme";
import { Button, Icon, Kbd } from "../ui";

const SHORTCUT_GROUPS: readonly {
  title: string;
  items: readonly { keys: string; label: string }[];
}[] = [
  {
    title: "导航与视图",
    items: [
      { keys: "⌘/Ctrl K", label: "打开全局命令面板" },
      { keys: "⌘/Ctrl P", label: "快速搜索并打开文件" },
      { keys: "⌘/Ctrl J", label: "跳转到下一个待处理事项" },
      { keys: "⌘/Ctrl [ / ]", label: "切换上一条 / 下一条线程" },
      { keys: "⌘/Ctrl B", label: "展开或收起侧边栏" },
      { keys: "⌘/Ctrl ⇧ R", label: "展开或收起右侧审阅抽屉" },
      { keys: "⌘/Ctrl /", label: "查看快捷键列表" },
    ],
  },
  {
    title: "线程与输入",
    items: [
      { keys: "⌘/Ctrl N", label: "新建线程（工作树 / 终端 / 临时）" },
      { keys: "⌘/Ctrl ↵", label: "后台提交并开启新草稿" },
      { keys: "/命令", label: "触发斜杠命令面板（↑↓ 选择，Tab/Enter 执行）" },
      { keys: "@文件", label: "模糊检索并引用工作区文件" },
    ],
  },
  {
    title: "混合舞台与终端",
    items: [
      { keys: "⌘/Ctrl 1 / 2 / 3", label: "切换对话 / 分屏 / 终端视图" },
      { keys: "⌘/Ctrl `", label: "展开或收起底部终端" },
      { keys: "⌘/Ctrl D / ⇧D", label: "向右 / 向下分屏终端" },
      { keys: "⌘/Ctrl ⇧ Z", label: "放大或还原当前终端窗格" },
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
      accessibilityLabel="快捷键一览"
      onOpenChange={(event) => {
        if (!event.open) close();
      }}
      backdropClass="bg-black/35"
      class={`mx-auto w-full max-w-[500px] ${isRegular() ? "mt-16 px-4" : "mt-6 px-3"}`}
    >
      <View
        class="gap-5 rounded-(--radius-2xl) border border-border bg-surface-overlay p-6"
        style={{ boxShadow: elevatedShadow() }}
      >
        <View class="flex-row items-center justify-between gap-3">
          <Text class={textClasses.heading}>快捷键</Text>
          <Button variant="ghost" size="icon" onPress={close} accessibilityLabel="关闭快捷键窗口">
            <Icon name="close" size="sm" tone="muted" />
          </Button>
        </View>

        <Scroll style={{ maxHeight: 440 }} contentClass="gap-5">
          {SHORTCUT_GROUPS.map((group) => (
            <View class="gap-2">
              <Text class="text-[13px] font-semibold leading-5 text-muted-foreground">
                {group.title}
              </Text>
              <View class="gap-1">
                {group.items.map((item) => (
                  <View class="flex-row items-center justify-between gap-4 rounded-(--radius) px-2 py-2">
                    <Text class={textClasses.bodySm}>{item.label}</Text>
                    <Kbd>{item.keys}</Kbd>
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
