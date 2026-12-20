import { horizontalSizeClass, Scroll, Text, View } from "nsh";
import { Dialog } from "nsh/base";
import { computeModalLayout } from "../header-model";
import { shortcutsDialogOpen, viewportHeight, viewportWidth } from "../store";
import { elevatedShadow, modalScrimClass, textClasses } from "../theme";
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
      { keys: "⌘/Ctrl ⇧ P", label: "打开待处理看板" },
      { keys: "⌘/Ctrl ⇧ F", label: "对话内搜索" },
      { keys: "⌘/Ctrl J", label: "跳转到下一个待处理事项" },
      { keys: "⌘/Ctrl [ / ]", label: "切换上一条 / 下一条线程" },
      { keys: "Alt [ / ]", label: "浏览历史后退 / 前进" },
      { keys: "⌘/Ctrl B", label: "展开或收起侧边栏" },
      { keys: "⌘/Ctrl ⇧ R", label: "展开或收起右侧审阅抽屉" },
      { keys: "⌘/Ctrl /", label: "查看快捷键列表" },
    ],
  },
  {
    title: "输入与线程",
    items: [
      { keys: "⌘/Ctrl L", label: "聚焦输入框" },
      { keys: "⌘/Ctrl N", label: "新建线程（工作树 / 终端 / 临时）" },
      { keys: "⌘/Ctrl ↵", label: "后台提交并开启新草稿" },
      { keys: "⌘/Ctrl ⇧ M", label: "切换构建 / 规划模式" },
      { keys: "↑ / ↓", label: "回溯历史提示" },
      { keys: "⌘/Ctrl V", label: "粘贴截图或图片附件" },
      { keys: "/命令", label: "斜杠命令（支持 /plan 消息、/model、/effort 等行内参数）" },
      { keys: "@文件", label: "模糊检索并引用工作区文件" },
    ],
  },
  {
    title: "快捷审批",
    items: [
      { keys: "⌘/Ctrl ⇧ Y / N", label: "快捷允许本次 / 拒绝当前审批" },
    ],
  },
  {
    title: "混合舞台与终端",
    items: [
      { keys: "⌘/Ctrl 1 / 2 / 3", label: "切换对话 / 分屏 / 终端视图" },
      { keys: "⌘/Ctrl `", label: "展开或收起底部终端" },
      { keys: "⌘/Ctrl D / ⇧D", label: "向右 / 向下分屏终端" },
      { keys: "⌘/Ctrl ⇧ Z", label: "放大或还原当前终端窗格" },
      { keys: "Ctrl+Shift+Esc", label: "退出终端或编辑器焦点（备用：Esc 后按 Tab）" },
    ],
  },
];

export function ShortcutsDialog() {
  const isRegular = () => horizontalSizeClass() === "regular";
  const close = () => shortcutsDialogOpen.set(false);
  const tight = () => !isRegular() || viewportHeight() < 760;
  const modal = () => computeModalLayout(viewportWidth(), viewportHeight(), {
    preferredMaxWidth: 520,
    preferredTopMargin: 48,
    preferredScrollMaxHeight: tight() ? 380 : 460,
    chromeHeight: tight() ? 116 : 140,
  });

  return (
    <Dialog
      open={shortcutsDialogOpen()}
      animation="fade"
      accessibilityLabel="快捷键一览"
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
          <Text class={textClasses.heading}>快捷键</Text>
          <Button variant="ghost" size="icon" onPress={close} accessibilityLabel="关闭快捷键窗口">
            <Icon name="close" size="sm" tone="muted" />
          </Button>
        </View>

        <Scroll class="w-full min-w-0" style={{ maxHeight: modal().scrollMaxHeight }} contentClass="gap-5 pb-2">
          {SHORTCUT_GROUPS.map((group) => (
            <View class="gap-2">
              <Text class="text-[12px] font-semibold leading-4 text-muted-foreground">
                {group.title}
              </Text>
              <View class="gap-0.5">
                {group.items.map((item) => (
                  <View class="flex-row items-center justify-between gap-4 rounded-(--radius) px-2.5 py-2">
                    <Text class={`min-w-0 flex-1 ${textClasses.bodySm}`}>{item.label}</Text>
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
