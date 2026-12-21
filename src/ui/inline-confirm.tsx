import { effect, type JSX, type KeyEvent, keymap, signal, View, type ViewRef } from "nsh";
import { Button, type ButtonSize, type ButtonVariant } from "./button";
import {
  createOverlayId,
  isTopOverlay,
  pushOverlay,
  removeOverlay,
  scheduleFocus,
} from "./focus";
import { Icon, type IconName, type IconTone } from "./icon";

export interface InlineConfirmProps {
  /** Controlled armed/confirming state (recommended in lists so only one row stays armed at a time). */
  armed?: boolean;
  onArmedChange?: (armed: boolean) => void;
  /** Alias for `armed`. */
  confirming?: boolean;
  /** Alias for `onArmedChange`. */
  onConfirmingChange?: (next: boolean) => void;
  onConfirm: () => void | Promise<void>;
  onCancel?: () => void;
  label?: string;
  triggerLabel?: string;
  icon?: IconName;
  triggerIcon?: IconName;
  triggerIconTone?: IconTone;
  triggerChildren?: JSX.Element;
  variant?: ButtonVariant;
  triggerVariant?: ButtonVariant;
  size?: ButtonSize;
  triggerSize?: ButtonSize;
  confirmSize?: ButtonSize;
  actionSize?: ButtonSize;
  confirmLabel: string;
  cancelLabel?: string;
  confirmVariant?: ButtonVariant;
  disabled?: boolean;
  busy?: boolean;
  accessibilityLabel?: string;
  triggerAccessibilityLabel?: string;
  confirmAccessibilityLabel?: string;
  cancelAccessibilityLabel?: string;
  tooltip?: string;
  triggerTooltip?: string;
  surface?: "default" | "terminal";
  class?: string;
  triggerClass?: string;
}

/**
 * Shared inline two-step confirmation control.
 * First press arms the control and switches in-place to adjacent Cancel and danger Confirm buttons,
 * moving focus to the safe Cancel button, supporting Escape to disarm via the overlay stack,
 * and restoring focus to the original trigger button on cancel.
 */
export function InlineConfirm(props: InlineConfirmProps) {
  const overlayId = createOverlayId("inline-confirm");
  const internalArmed = signal(false);
  let triggerRef: ViewRef | undefined;
  let cancelRef: ViewRef | undefined;
  let wasArmed = false;
  let pendingRestoreTrigger = false;

  const isControlled = () => props.armed !== undefined || props.confirming !== undefined;
  const isArmed = () =>
    props.armed !== undefined
      ? Boolean(props.armed)
      : props.confirming !== undefined
        ? Boolean(props.confirming)
        : internalArmed();

  const isDisabled = () => Boolean(props.disabled || props.busy);

  const setArmed = (next: boolean) => {
    if (!isControlled()) internalArmed.set(next);
    props.onArmedChange?.(next);
    props.onConfirmingChange?.(next);
  };

  const arm = () => {
    if (isDisabled()) return;
    pendingRestoreTrigger = false;
    setArmed(true);
  };

  const handleCancel = () => {
    if (!isArmed()) return;
    pendingRestoreTrigger = true;
    setArmed(false);
    props.onCancel?.();
  };

  const disarm = () => {
    if (!isTopOverlay(overlayId)) return;
    handleCancel();
  };

  const confirm = () => {
    if (isDisabled()) return;
    pendingRestoreTrigger = false;
    setArmed(false);
    void props.onConfirm();
  };

  effect(() => {
    const active = isArmed();
    if (!active) {
      if (wasArmed) {
        wasArmed = false;
        if (pendingRestoreTrigger) {
          pendingRestoreTrigger = false;
          scheduleFocus(() => triggerRef, {
            shouldFocus: () => !isArmed(),
          });
        }
      }
      return;
    }
    wasArmed = true;
    pushOverlay(overlayId);
    const unbindEscape = keymap.bind("escape", disarm, { when: "always", overFocused: true });
    scheduleFocus(() => cancelRef, {
      shouldFocus: () => isArmed() && isTopOverlay(overlayId),
    });
    return () => {
      unbindEscape();
      removeOverlay(overlayId);
    };
  });

  const handleKeyDown = (event: KeyEvent) => {
    if (event.key === "Escape" || event.key === "escape") {
      disarm();
    }
  };

  const resolvedTriggerLabel = () => props.triggerLabel ?? props.label;
  const triggerSize = (): ButtonSize =>
    props.triggerSize
    ?? props.size
    ?? (props.triggerIcon !== undefined && resolvedTriggerLabel() === undefined ? "icon" : "xs");
  const resolvedConfirmSize = (): ButtonSize => {
    if (props.actionSize) return props.actionSize;
    if (props.confirmSize) return props.confirmSize;
    const size = triggerSize();
    return size === "icon" ? "xs" : size;
  };

  const isTerminalSurface = () => props.surface === "terminal";

  return (
    <If
      when={isArmed()}
      else={(
        <Button
          ref={(el) => { triggerRef = el; }}
          variant={props.triggerVariant ?? props.variant ?? "ghost"}
          size={triggerSize()}
          icon={props.icon}
          label={resolvedTriggerLabel()}
          busy={props.busy}
          disabled={isDisabled()}
          accessibilityLabel={props.triggerAccessibilityLabel ?? props.accessibilityLabel}
          tooltip={props.triggerTooltip ?? props.tooltip}
          class={`shrink-0 ${
            isTerminalSurface()
              ? "enabled:hover:bg-terminal-border enabled:active:bg-terminal-border"
              : ""
          } ${props.triggerClass ?? ""}`}
          onPress={arm}
        >
          {props.triggerChildren !== undefined
            ? props.triggerChildren
            : props.triggerIcon !== undefined && resolvedTriggerLabel() === undefined
              ? <Icon name={props.triggerIcon} size="xs" tone={props.triggerIconTone ?? "danger"} />
              : undefined}
        </Button>
      )}
    >
      <View
        class={`flex-row flex-wrap items-center gap-1.5 ${props.class ?? ""}`}
        onKeyDown={handleKeyDown}
      >
        <Button
          ref={(el) => { cancelRef = el; }}
          variant="ghost"
          size={resolvedConfirmSize()}
          label={props.cancelLabel ?? "取消"}
          labelClass={isTerminalSurface() ? "text-terminal-fg group-hover:text-terminal-fg group-active:text-terminal-fg" : undefined}
          disabled={props.busy}
          accessibilityLabel={props.cancelAccessibilityLabel ?? props.cancelLabel ?? "取消"}
          class={
            isTerminalSurface()
              ? "shrink-0 border border-terminal-border bg-terminal-border/60 enabled:hover:bg-terminal-border enabled:active:bg-terminal-border"
              : "shrink-0"
          }
          onPress={handleCancel}
        />
        <Button
          variant={props.confirmVariant ?? "danger"}
          size={resolvedConfirmSize()}
          label={props.confirmLabel}
          labelClass={isTerminalSurface() ? "text-primary-foreground" : undefined}
          busy={props.busy}
          disabled={isDisabled()}
          accessibilityLabel={props.confirmAccessibilityLabel ?? props.confirmLabel}
          class={
            isTerminalSurface()
              ? "shrink-0 border border-danger bg-danger enabled:hover:bg-danger/90 enabled:active:bg-danger/80"
              : "shrink-0"
          }
          onPress={confirm}
        />
      </View>
    </If>
  );
}
