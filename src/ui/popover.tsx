import { effect, keymap, Overlay, View, type JSX, type KeyEvent, type ViewProps, type ViewRef } from "nsh";
import { elevatedShadow } from "../theme";
import {
  createOverlayController,
  type FocusableRef,
  type FocusFallback,
  type FocusScope,
  type OverlayCloseOptions,
} from "./focus";

export type PopoverPlacement = "top" | "bottom" | "left" | "right";
export type PopoverAlign = "start" | "center" | "end";

export interface PopoverSurfaceControls {
  /** Closes the popover, optionally suppressing trigger focus restoration. */
  readonly close: (options?: OverlayCloseOptions) => void;
}

export interface PopoverSurfaceProps {
  open: boolean;
  anchor: ViewRef | null | undefined;
  accessibilityLabel: string;
  onClose: () => void;
  /**
   * Optional Escape override. Return `true` to indicate Escape was handled
   * (e.g. closing a nested expanded list) and prevent dismissing the popover.
   */
  onEscape?: () => boolean | void;
  /** Returns the primary focusable element inside the popover to focus on open. */
  initialFocusRef?: () => FocusableRef | null | undefined;
  /** Optional explicit trigger ref to restore focus to on close (defaults to `anchor`). */
  returnFocusTo?: () => FocusableRef | null | undefined;
  /** Optional focus scope in the shared focus registry for trigger capture/return. */
  focusScope?: FocusScope;
  /** Fallback focus target or action when the trigger is unavailable. */
  fallbackFocus?: FocusFallback;
  placement?: PopoverPlacement;
  align?: PopoverAlign;
  offset?: number;
  margin?: number;
  testID?: string;
  class?: string;
  style?: ViewProps["style"];
  children?: JSX.Element | ((controls: PopoverSurfaceControls) => JSX.Element);
}

/**
 * Shared accessible popover surface built on `Overlay` and `createOverlayController`.
 * Centralizes `overlayStack` membership, topmost Escape keymap precedence,
 * initial focus entry (`initialFocusRef` falling back to the `role="dialog"`
 * container), and guarded trigger focus restoration with opt-out support for
 * navigation or async transitions.
 */
export function PopoverSurface(props: PopoverSurfaceProps) {
  let dialogRef: ViewRef | undefined;

  const isOverlayOpen = () => Boolean(props.open && props.anchor);

  const controller = createOverlayController({
    prefix: "popover-surface",
    isOpen: isOverlayOpen,
    onClose: () => props.onClose(),
    onEscape: () => props.onEscape?.(),
    getInitialFocus: () => props.initialFocusRef?.() ?? dialogRef,
    getReturnFocus: () => props.returnFocusTo?.() ?? (props.focusScope ? undefined : props.anchor),
    getFocusScope: () => props.focusScope,
    getFallbackFocus: () => props.fallbackFocus ?? (props.focusScope ? props.anchor : undefined),
    bindEscape: (handler) => keymap.bind("escape", handler, { when: "always", overFocused: true }),
  });

  effect(() => controller.sync(isOverlayOpen()));

  const controls: PopoverSurfaceControls = {
    close: (closeOptions) => controller.close(closeOptions),
  };

  const handleKeyDown = (event: KeyEvent) => {
    if (event.key === "Escape" || event.key === "escape") {
      controller.handleEscape();
    }
  };

  const resolvedStyle = () => ({
    boxShadow: elevatedShadow(),
    ...(typeof props.style === "object" && props.style ? props.style : {}),
  });

  return (
    <If when={isOverlayOpen()}>
      <Overlay
        anchor={props.anchor!}
        placement={props.placement ?? "bottom"}
        align={props.align ?? "start"}
        offset={props.offset ?? 8}
        margin={props.margin ?? 12}
        onPressOutside={() => controller.close()}
        onCancel={controller.handleEscape}
      >
        <View
          ref={(el) => { dialogRef = el; }}
          role="dialog"
          testID={props.testID}
          focusable
          captureKeys={["escape"]}
          onKeyDown={handleKeyDown}
          accessibilityLabel={props.accessibilityLabel}
          class={props.class ?? "rounded-(--radius-xl) border border-border bg-surface-overlay p-4"}
          style={resolvedStyle()}
        >
          {typeof props.children === "function" ? props.children(controls) : props.children}
        </View>
      </Overlay>
    </If>
  );
}
