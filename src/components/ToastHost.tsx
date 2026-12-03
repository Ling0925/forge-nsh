import { createMotion, horizontalSizeClass, Text, View } from "nsh";
import { elevatedShadow } from "../theme";
import { dismissToast, pauseToast, resumeToast, toasts, type ToastItem, type ToastTone } from "../toast";
import { Button, Icon, type IconName, type IconTone } from "../ui";

const iconForTone: Record<ToastTone, { name: IconName; tone: IconTone }> = {
  neutral: { name: "check", tone: "default" },
  primary: { name: "sparkles", tone: "accent" },
  danger: { name: "alert", tone: "danger" },
};

function ToastRow(props: { item: ToastItem }) {
  const enterMotion = createMotion({ enter: "fadeInUp", duration: 160 });
  const iconMeta = () => iconForTone[props.item.tone];

  return (
    <View
      role={props.item.tone === "danger" ? "alert" : undefined}
      onMouseEnter={() => pauseToast(props.item.id)}
      onMouseLeave={() => resumeToast(props.item.id)}
      class="pointer-events-auto flex-row items-center justify-between gap-3 rounded-(--radius-xl) border border-border bg-surface-overlay px-4 py-3"
      style={{ ...enterMotion.style, boxShadow: elevatedShadow() }}
    >
      <View class="min-w-0 flex-1 flex-row items-center gap-2">
        <Icon name={iconMeta().name} size="sm" tone={iconMeta().tone} />
        <Text
          class={`min-w-0 flex-1 text-[13px] font-medium leading-5 ${
            props.item.tone === "danger" ? "text-danger-foreground" : "text-foreground"
          }`}
          style={{ numberOfLines: 2, textOverflow: "ellipsis" }}
        >
          {props.item.message}
        </Text>
      </View>
      <View class="shrink-0 flex-row items-center gap-1">
        <If when={Boolean(props.item.actionLabel && props.item.onAction)}>
          <Button
            variant="secondary"
            size="xs"
            label={props.item.actionLabel!}
            onPress={() => {
              props.item.onAction?.();
              dismissToast(props.item.id);
            }}
          />
        </If>
        <Button
          variant="ghost"
          size="icon"
          onPress={() => dismissToast(props.item.id)}
          accessibilityLabel="关闭通知"
        >
          <Icon name="close" size="xs" tone="muted" />
        </Button>
      </View>
    </View>
  );
}

export function ToastHost() {
  const isRegular = () => horizontalSizeClass() === "regular";
  return (
    <If when={toasts().length > 0}>
      <View
        class={`pointer-events-none fixed z-40 gap-2 ${
          isRegular() ? "bottom-4 right-4 max-w-[380px]" : "top-14 left-3 right-3"
        }`}
      >
        <Each of={toasts()} key={(item) => item.id}>
          {(item) => <ToastRow item={item()} />}
        </Each>
      </View>
    </If>
  );
}
