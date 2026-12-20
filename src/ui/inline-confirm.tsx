import { effect, type JSX, type KeyEvent, keymap, signal, View } from "nsh";
import { Button, type ButtonSize, type ButtonVariant } from "./button";
import type { IconName } from "./icon";

export interface InlineConfirmProps {
  /** Controlled armed state (recommended in lists so only one row stays armed at a time). */
  armed?: boolean;
  onArmedChange?: (armed: boolean) => void;
  onConfirm: () => void | Promise<void>;
  onCancel?: () => void;
  label?: string;
  icon?: IconName;
  triggerChildren?: JSX.Element;
  variant?: ButtonVariant;
  size?: ButtonSize;
  confirmSize?: ButtonSize;
  confirmLabel: string;
  cancelLabel?: string;
  confirmVariant?: ButtonVariant;
  disabled?: boolean;
  busy?: boolean;
  accessibilityLabel?: string;
  confirmAccessibilityLabel?: string;
  cancelAccessibilityLabel?: string;
  tooltip?: string;
  class?: string;
  triggerClass?: string;
}

/**
 * Shared inline two-step confirmation control.
 * First press arms the control and switches in-place to adjacent Cancel and danger Confirm buttons.
 * Clicking Cancel or pressing Escape disarms without executing `onConfirm`.
 */
export function InlineConfirm(props: InlineConfirmProps) {
  const internalArmed = signal(false);
  const isControlled = () => props.armed !== undefined;
  const isArmed = () => (isControlled() ? Boolean(props.armed) : internalArmed());

  const setArmed = (next: boolean) => {
    if (!isControlled()) internalArmed.set(next);
    props.onArmedChange?.(next);
  };

  const arm = () => {
    if (props.disabled || props.busy) return;
    setArmed(true);
  };

  const disarm = () => {
    if (!isArmed()) return;
    setArmed(false);
    props.onCancel?.();
  };

  const confirm = () => {
    if (props.disabled || props.busy) return;
    setArmed(false);
    void props.onConfirm();
  };

  effect(() => {
    if (!isArmed()) return;
    const unbindEscape = keymap.bind("escape", disarm, { when: "always", overFocused: true });
    return () => {
      unbindEscape();
    };
  });

  const handleKeyDown = (event: KeyEvent) => {
    if (event.key === "Escape" || event.key === "escape") {
      disarm();
    }
  };

  const triggerSize = () => props.size ?? "xs";
  const resolvedConfirmSize = (): ButtonSize => {
    if (props.confirmSize) return props.confirmSize;
    const size = triggerSize();
    return size === "icon" ? "xs" : size;
  };

  return (
    <If
      when={isArmed()}
      else={(
        <Button
          variant={props.variant ?? "ghost"}
          size={triggerSize()}
          icon={props.icon}
          label={props.label}
          busy={props.busy}
          disabled={props.disabled || props.busy}
          accessibilityLabel={props.accessibilityLabel}
          tooltip={props.tooltip}
          class={`shrink-0 ${props.triggerClass ?? ""}`}
          onPress={arm}
        >
          {props.triggerChildren}
        </Button>
      )}
    >
      <View
        class={`flex-row flex-wrap items-center gap-1.5 ${props.class ?? ""}`}
        onKeyDown={handleKeyDown}
      >
        <Button
          variant="ghost"
          size={resolvedConfirmSize()}
          label={props.cancelLabel ?? "取消"}
          disabled={props.busy}
          accessibilityLabel={props.cancelAccessibilityLabel ?? props.cancelLabel ?? "取消"}
          class="shrink-0"
          onPress={disarm}
        />
        <Button
          variant={props.confirmVariant ?? "danger"}
          size={resolvedConfirmSize()}
          label={props.confirmLabel}
          busy={props.busy}
          disabled={props.disabled || props.busy}
          accessibilityLabel={props.confirmAccessibilityLabel ?? props.confirmLabel}
          class="shrink-0"
          onPress={confirm}
        />
      </View>
    </If>
  );
}
