import { createMotion, horizontalSizeClass, Text, View } from "nsh";
import { elevatedShadow } from "../theme";
import { dismissToast, toasts, type ToastItem, type ToastTone } from "../toast";
import { Button, Icon, type IconName, type IconTone } from "../ui";

const iconForTone: Record<ToastTone, { name: IconName; tone: IconTone; boxClass: string }> = {
  neutral: { name: "check", tone: "default", boxClass: "border-border-subtle bg-secondary" },
  primary: { name: "sparkles", tone: "accent", boxClass: "border-primary-border bg-primary-soft" },
  danger: { name: "alert", tone: "danger", boxClass: "border-danger-border bg-danger-soft" },
};

function ToastRow(props: { item: ToastItem }) {
  const enterMotion = createMotion({ enter: "fadeInUp", duration: 180 });
  const iconMeta = () => iconForTone[props.item.tone];

  return (
    <View
      role={props.item.tone === "danger" ? "alert" : undefined}
      class="pointer-events-auto flex-row items-center justify-between gap-2.5 rounded-(--radius-xl) border border-border bg-surface-overlay px-3 py-2.5"
      style={{ ...enterMotion.style, boxShadow: elevatedShadow() }}
    >
      <View class="min-w-0 flex-1 flex-row items-center gap-2">
        <View class={`size-6 shrink-0 items-center justify-center rounded-(--radius) border ${iconMeta().boxClass}`}>
          <Icon name={iconMeta().name} size="xs" tone={iconMeta().tone} />
        </View>
        <Text
          class={`min-w-0 flex-1 text-[12px] font-medium leading-4 ${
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
          class="size-5 min-h-5"
          onPress={() => dismissToast(props.item.id)}
          accessibilityLabel="Dismiss notification"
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
          isRegular() ? "bottom-4 right-4 max-w-[360px]" : "bottom-20 left-3 right-3"
        }`}
      >
        <Each of={toasts()} key={(item) => item.id}>
          {(item) => <ToastRow item={item()} />}
        </Each>
      </View>
    </If>
  );
}
