import { createMotion, horizontalSizeClass, type KeyEvent, Text, View } from "nsh";
import { resolveToastHostTopClass } from "../shell-layout";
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
  let focusedControls = 0;
  let blurTimer: ReturnType<typeof setTimeout> | undefined;

  const handleControlFocus = () => {
    if (blurTimer !== undefined) {
      clearTimeout(blurTimer);
      blurTimer = undefined;
    }
    focusedControls += 1;
    pauseToast(props.item.id, "focus");
  };

  const handleControlBlur = () => {
    focusedControls = Math.max(0, focusedControls - 1);
    if (focusedControls === 0) {
      if (blurTimer !== undefined) clearTimeout(blurTimer);
      const id = props.item.id;
      blurTimer = setTimeout(() => {
        blurTimer = undefined;
        if (focusedControls === 0) {
          resumeToast(id, "focus");
        }
      }, 0);
    }
  };

  const handleKeyDown = (event: KeyEvent) => {
    if (event.key === "Escape" || event.key === "escape") {
      dismissToast(props.item.id);
    }
  };

  return (
    <View
      role={props.item.tone === "danger" ? "alert" : "status"}
      onMouseEnter={() => pauseToast(props.item.id, "hover")}
      onMouseLeave={() => resumeToast(props.item.id, "hover")}
      onKeyDown={handleKeyDown}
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
            onFocus={handleControlFocus}
            onBlur={handleControlBlur}
            onPress={() => {
              const result = props.item.onAction?.();
              if (result && typeof (result as Promise<unknown>).then === "function") {
                void (result as Promise<unknown>).then((outcome) => {
                  if (outcome !== false) dismissToast(props.item.id);
                });
              } else if (result !== false) {
                dismissToast(props.item.id);
              }
            }}
          />
        </If>
        <Button
          variant="ghost"
          size="icon"
          onFocus={handleControlFocus}
          onBlur={handleControlBlur}
          onPress={() => dismissToast(props.item.id)}
          accessibilityLabel="关闭通知"
        >
          <Icon name="close" size="xs" tone="muted" />
        </Button>
      </View>
    </View>
  );
}

export function ToastHost(props: {
  bannerVisible?: boolean;
  blockedBannerVisible?: boolean;
  settingsOpen?: boolean;
}) {
  const isRegular = () => horizontalSizeClass() === "regular";
  const topClass = () =>
    resolveToastHostTopClass({
      isRegular: isRegular(),
      bannerVisible: Boolean(props.bannerVisible),
      blockedBannerVisible: Boolean(props.blockedBannerVisible),
      settingsOpen: Boolean(props.settingsOpen),
    });
  return (
    <View
      role="status"
      accessibilityLabel="通知"
      class={`pointer-events-none fixed z-40 gap-2 ${topClass()} ${
        isRegular() ? "right-5 max-w-[380px]" : "left-3 right-3"
      }`}
    >
      <Each of={toasts()} key={(item) => item.id}>
        {(item) => <ToastRow item={item()} />}
      </Each>
    </View>
  );
}
