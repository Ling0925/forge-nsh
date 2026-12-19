import { effect, keymap, signal, View, type JSX, type ViewRef } from "nsh";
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
  /** Controlled confirmation state; omit to manage state internally. */
  confirming?: boolean;
  onConfirmingChange?: (next: boolean) => void;
  onConfirm: () => void;
  onCancel?: () => void;
  disabled?: boolean;
  triggerVariant?: ButtonVariant;
  triggerSize?: ButtonSize;
  triggerLabel?: string;
  triggerIcon?: IconName;
  triggerIconTone?: IconTone;
  triggerChildren?: JSX.Element;
  triggerClass?: string;
  triggerAccessibilityLabel?: string;
  triggerTooltip?: string;
  cancelLabel?: string;
  confirmLabel: string;
  confirmVariant?: ButtonVariant;
  actionSize?: ButtonSize;
  class?: string;
}

/**
 * Shared inline destructive confirmation primitive.
 * Swaps the invoking trigger button for Cancel + Confirm buttons while
 * moving focus to the safe Cancel button, supporting Escape to cancel,
 * and restoring focus to the original trigger button on cancel.
 */
export function InlineConfirm(props: InlineConfirmProps) {
  const overlayId = createOverlayId("inline-confirm");
  const internalOpen = signal(false);
  let triggerRef: ViewRef | undefined;
  let cancelRef: ViewRef | undefined;
  let wasConfirming = false;
  let pendingRestoreTrigger = false;

  const isConfirming = () => (props.confirming !== undefined ? props.confirming : internalOpen());

  const setConfirming = (next: boolean) => {
    if (props.confirming === undefined) {
      internalOpen.set(next);
    }
    props.onConfirmingChange?.(next);
  };

  const handleOpen = () => {
    if (props.disabled) return;
    pendingRestoreTrigger = false;
    setConfirming(true);
  };

  const handleCancel = () => {
    if (!isConfirming()) return;
    pendingRestoreTrigger = true;
    setConfirming(false);
    props.onCancel?.();
  };

  const handleConfirm = () => {
    pendingRestoreTrigger = false;
    setConfirming(false);
    props.onConfirm();
  };

  effect(() => {
    const active = isConfirming();
    if (!active) {
      if (wasConfirming) {
        wasConfirming = false;
        if (pendingRestoreTrigger) {
          pendingRestoreTrigger = false;
          scheduleFocus(() => triggerRef, {
            shouldFocus: () => !isConfirming(),
          });
        }
      }
      return;
    }
    wasConfirming = true;
    pushOverlay(overlayId);
    const unbindEscape = keymap.bind(
      "escape",
      () => {
        if (!isTopOverlay(overlayId)) return;
        handleCancel();
      },
      { when: "always", overFocused: true },
    );
    scheduleFocus(() => cancelRef, {
      shouldFocus: () => isConfirming() && isTopOverlay(overlayId),
    });
    return () => {
      unbindEscape();
      removeOverlay(overlayId);
    };
  });

  const actionSize = () => props.actionSize ?? "xs";

  return (
    <If
      when={isConfirming()}
      else={(
        <Button
          ref={(el) => { triggerRef = el; }}
          variant={props.triggerVariant ?? "ghost"}
          size={props.triggerSize ?? "icon"}
          class={props.triggerClass}
          label={props.triggerLabel}
          disabled={props.disabled}
          onPress={handleOpen}
          accessibilityLabel={props.triggerAccessibilityLabel}
          tooltip={props.triggerTooltip}
        >
          {props.triggerChildren !== undefined
            ? props.triggerChildren
            : props.triggerIcon !== undefined && props.triggerLabel === undefined
              ? <Icon name={props.triggerIcon} size="xs" tone={props.triggerIconTone ?? "danger"} />
              : undefined}
        </Button>
      )}
    >
      <View class={props.class ?? "flex-row items-center gap-1.5"}>
        <Button
          ref={(el) => { cancelRef = el; }}
          variant="ghost"
          size={actionSize()}
          label={props.cancelLabel ?? "取消"}
          onPress={handleCancel}
        />
        <Button
          variant={props.confirmVariant ?? "danger"}
          size={actionSize()}
          label={props.confirmLabel}
          disabled={props.disabled}
          onPress={handleConfirm}
        />
      </View>
    </If>
  );
}
