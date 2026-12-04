import { horizontalSizeClass, Scroll, Text, View } from "nsh";
import { Dialog } from "nsh/base";
import { oneLine } from "../format";
import {
  connectionState,
  decideOutbox,
  decideSuggestion,
  openBotSession,
  pendingBoardOpen,
  pendingOutbox,
  pendingSuggestions,
  superAgentBusy,
} from "../store";
import { elevatedShadow, textClasses } from "../theme";
import { Button, Icon } from "../ui";

function outboxLabel(kind: string): string {
  switch (kind) {
    case "pull_request":
      return "创建 Pull Request";
    case "push":
      return "推送分支";
    case "label":
      return "更新标签";
    default:
      return "发送评论";
  }
}

export function PendingBoardDialog() {
  const isRegular = () => horizontalSizeClass() === "regular";
  const close = () => pendingBoardOpen.set(false);
  const hasItems = () => pendingSuggestions().length > 0 || pendingOutbox().length > 0;

  return (
    <Dialog
      open={pendingBoardOpen()}
      animation="fade"
      accessibilityLabel="待处理建议与看板"
      onOpenChange={(event) => {
        if (!event.open) close();
      }}
      backdropClass="bg-black/35"
      class={`mx-auto w-full max-w-[520px] ${isRegular() ? "mt-16 px-4" : "mt-6 px-3"}`}
    >
      <View
        class="gap-5 rounded-(--radius-2xl) border border-border bg-surface-overlay p-6"
        style={{ boxShadow: elevatedShadow() }}
      >
        <View class="flex-row items-center justify-between gap-3">
          <View class="min-w-0 flex-1 flex-row items-center gap-2">
            <Icon name="kanban" size="md" tone="muted" />
            <Text class={textClasses.heading}>待处理 / 看板</Text>
          </View>
          <Button
            variant="ghost"
            size="icon"
            class={isRegular() ? "size-8 min-h-8" : "size-9 min-h-9"}
            onPress={close}
            accessibilityLabel="关闭待处理面板"
          >
            <Icon name="close" size="sm" tone="muted" />
          </Button>
        </View>

        <Scroll style={{ maxHeight: 440 }} contentClass="gap-4">
          <If when={pendingSuggestions().length > 0}>
            <View class="gap-3">
              <Text class="text-[13px] font-semibold leading-5 text-muted-foreground">
                超级代理建议 ({pendingSuggestions().length})
              </Text>
              <Each of={pendingSuggestions()} key={(item) => item.id}>
                {(item) => (
                  <View class="gap-3 rounded-(--radius-lg) bg-surface-soft p-4">
                    <Text class="text-[14px] leading-5 text-foreground">
                      {item().brief}
                    </Text>
                    <View class="flex-row flex-wrap items-center justify-between gap-2">
                      <Text class="font-mono text-[12px] leading-4 text-dim-foreground">
                        {`关联线程 ${item().threadIds.length} · 触发事件 ${item().triggerIds.length}`}
                      </Text>
                      <View class="flex-row items-center gap-2">
                        <Button
                          variant="ghost"
                          size="sm"
                          label="忽略"
                          class={isRegular() ? "min-h-8" : "min-h-9"}
                          disabled={superAgentBusy() || connectionState() !== "online"}
                          onPress={() => void decideSuggestion(item().id, false)}
                          accessibilityLabel={`忽略建议：${oneLine(item().brief, 24)}`}
                        />
                        <Button
                          variant="primary"
                          size="sm"
                          icon="check"
                          label="采纳"
                          class={isRegular() ? "min-h-8" : "min-h-9"}
                          disabled={superAgentBusy() || connectionState() !== "online"}
                          onPress={() => void decideSuggestion(item().id, true)}
                          accessibilityLabel={`采纳建议：${oneLine(item().brief, 24)}`}
                        />
                      </View>
                    </View>
                  </View>
                )}
              </Each>
            </View>
          </If>

          <If when={pendingOutbox().length > 0}>
            <View class="gap-3">
              <Text class="text-[13px] font-semibold leading-5 text-muted-foreground">
                待审批外发操作 ({pendingOutbox().length})
              </Text>
              <Each of={pendingOutbox()} key={(item) => item.id}>
                {(item) => (
                  <View class="gap-3 rounded-(--radius-lg) bg-surface-soft p-4">
                    <View class="gap-1">
                      <Text class="text-[13px] font-semibold leading-5 text-foreground">
                        {outboxLabel(item().kind)}
                      </Text>
                      <Text class="text-[13px] leading-5 text-muted-foreground">
                        {oneLine(String(item().body.title ?? item().body.text ?? item().body.branch ?? item().id), 120)}
                      </Text>
                    </View>
                    <View class="flex-row items-center justify-end gap-2">
                      <Button
                        variant="ghost"
                        size="sm"
                        label="拒绝"
                        class={isRegular() ? "min-h-8" : "min-h-9"}
                        disabled={superAgentBusy() || connectionState() !== "online"}
                        onPress={() => void decideOutbox(item().id, false)}
                        accessibilityLabel={`拒绝外发操作 ${outboxLabel(item().kind)}`}
                      />
                      <Button
                        variant="primary"
                        size="sm"
                        icon="check"
                        label="批准"
                        class={isRegular() ? "min-h-8" : "min-h-9"}
                        disabled={superAgentBusy() || connectionState() !== "online"}
                        onPress={() => void decideOutbox(item().id, true)}
                        accessibilityLabel={`批准外发操作 ${outboxLabel(item().kind)}`}
                      />
                    </View>
                  </View>
                )}
              </Each>
            </View>
          </If>

          <If when={!hasItems()}>
            <View class="items-start gap-4 py-2">
              <Text class={textClasses.secondary}>暂无待处理的超级代理建议</Text>
              <View class="flex-row items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  icon="bot"
                  label="打开调度中心"
                  class={isRegular() ? "min-h-8" : "min-h-9"}
                  disabled={connectionState() !== "online"}
                  onPress={() => {
                    close();
                    void openBotSession();
                  }}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  label="关闭"
                  class={isRegular() ? "min-h-8" : "min-h-9"}
                  onPress={close}
                />
              </View>
            </View>
          </If>
        </Scroll>
      </View>
    </Dialog>
  );
}
