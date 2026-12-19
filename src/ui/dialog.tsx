import { effect, keymap, type JSX } from "nsh";
import { Dialog } from "nsh/base";
import { computeModalLayout, type ModalLayout, type ModalLayoutOptions } from "../header-model";
import { viewportHeight, viewportWidth } from "../store";
import { modalScrimClass } from "../theme";
import {
  createOverlayController,
  type FocusableRef,
  type FocusFallback,
  type FocusScope,
} from "./focus";

export interface ModalDialogProps {
  open: boolean;
  accessibilityLabel: string;
  onClose: () => void;
  /**
   * Optional Escape override. Return `true` to indicate Escape was handled
   * (e.g. closing a nested inline browser) and prevent dismissing the dialog.
   */
  onEscape?: () => boolean | void;
  /** Defaults to `true`. Set to `false` when a nested sub-view owns Escape first. */
  closeOnEscape?: boolean;
  /** Layout options passed to `computeModalLayout` or a getter returning them. */
  layout: ModalLayoutOptions | (() => ModalLayoutOptions);
  /** Returns the primary focusable element inside the dialog to focus on open. */
  initialFocusRef?: () => FocusableRef | null | undefined;
  /** Optional explicit trigger ref to restore focus to on close. */
  returnFocusTo?: () => FocusableRef | null | undefined;
  /** Optional focus scope in the shared focus registry for trigger capture/return. */
  focusScope?: FocusScope;
  /** Fallback focus target or action (e.g. `focusComposer`) when trigger is unavailable. */
  fallbackFocus?: FocusFallback;
  animation?: "fade" | "none" | "slide";
  backdropClass?: string;
  class?: string;
  children?: JSX.Element | ((layout: ModalLayout) => JSX.Element);
}

/**
 * Shared accessible modal dialog primitive wrapping `nsh/base` `Dialog`.
 * Centralizes `computeModalLayout` sizing, `closeOnEscape`, Escape keymap binding
 * (even when an `Input` holds focus), overlay stack precedence, initial focus
 * placement on open, and trigger focus restoration on close.
 */
export function ModalDialog(props: ModalDialogProps) {
  const resolveLayout = (): ModalLayout => {
    const opts = typeof props.layout === "function" ? props.layout() : props.layout;
    return computeModalLayout(viewportWidth(), viewportHeight(), opts);
  };

  const controller = createOverlayController({
    prefix: "modal-dialog",
    isOpen: () => props.open,
    onClose: () => props.onClose(),
    onEscape: () => props.onEscape?.(),
    getInitialFocus: () => props.initialFocusRef?.(),
    getReturnFocus: () => props.returnFocusTo?.(),
    getFocusScope: () => props.focusScope,
    getFallbackFocus: () => props.fallbackFocus,
    bindEscape: (handler) => keymap.bind("escape", handler, { when: "always", overFocused: true }),
  });

  effect(() => controller.sync(props.open));

  const modal = () => resolveLayout();

  return (
    <Dialog
      open={props.open}
      animation={props.animation ?? "fade"}
      closeOnEscape={props.closeOnEscape ?? true}
      accessibilityLabel={props.accessibilityLabel}
      onCancel={controller.handleEscape}
      onOpenChange={(event) => {
        if (!event.open && props.open) {
          props.onClose();
        }
      }}
      backdropClass={props.backdropClass ?? modalScrimClass}
      class={props.class ?? "mx-auto"}
      style={{
        width: modal().dialogWidth,
        maxWidth: modal().dialogWidth,
        marginTop: modal().marginTop,
        marginBottom: modal().marginBottom,
      }}
    >
      {typeof props.children === "function" ? props.children(modal()) : props.children}
    </Dialog>
  );
}
