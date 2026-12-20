import { effect, keymap, View, type JSX, type ViewRef } from "nsh";
import { Dialog } from "nsh/base";
import { modalScrimClass } from "../theme";
import {
  createOverlayController,
  type FocusableRef,
  type FocusFallback,
  type FocusScope,
} from "./focus";

export type DrawerSide = "left" | "right";

export interface ModalDrawerProps {
  open: boolean;
  side: DrawerSide;
  accessibilityLabel: string;
  onClose: () => void;
  /** Drawer panel width in pixels. */
  width: number;
  /** Optional maximum width in pixels (defaults to `width`). */
  maxWidth?: number;
  /** Returns the initial focusable control inside the drawer when opened. */
  initialFocusRef?: () => FocusableRef | null | undefined;
  /** Optional explicit trigger ref to restore focus to on close. */
  returnFocusTo?: () => FocusableRef | null | undefined;
  /** Optional focus scope in the shared focus registry (e.g. `"sidebar-drawer"`). */
  focusScope?: FocusScope;
  /** Fallback focus target or action when the invoking toggle button is unmounted. */
  fallbackFocus?: FocusFallback;
  backdropClass?: string;
  children?: JSX.Element;
}

/**
 * Shared accessible compact overlay drawer backed by `nsh/base` `Dialog`.
 * Provides programmatic `role="dialog"` and modal semantics (virtual cursor
 * containment across VoiceOver/NVDA), keyboard focus trapping, Escape dismissal,
 * backdrop press dismissal, initial focus placement, and focus restoration to
 * the invoking header toggle button.
 */
export function ModalDrawer(props: ModalDrawerProps) {
  let drawerContainerRef: ViewRef | undefined;

  const controller = createOverlayController({
    prefix: "modal-drawer",
    isOpen: () => props.open,
    onClose: () => props.onClose(),
    getInitialFocus: () => props.initialFocusRef?.() ?? drawerContainerRef,
    getReturnFocus: () => props.returnFocusTo?.(),
    getFocusScope: () => props.focusScope,
    getFallbackFocus: () => props.fallbackFocus,
    bindEscape: (handler) => keymap.bind("escape", handler, { when: "always", overFocused: true }),
  });

  effect(() => controller.sync(props.open));

  const resolvedMaxWidth = () => props.maxWidth ?? props.width;

  return (
    <Dialog
      open={props.open}
      animation="fade"
      closeOnEscape
      accessibilityLabel={props.accessibilityLabel}
      onCancel={controller.handleEscape}
      onOpenChange={(event) => {
        if (!event.open && props.open) {
          props.onClose();
        }
      }}
      backdropClass={props.backdropClass ?? modalScrimClass}
      class={props.side === "right" ? "ml-auto h-full" : "mr-auto h-full"}
      style={{
        width: props.width,
        maxWidth: resolvedMaxWidth(),
        height: "100%",
        marginTop: 0,
        marginBottom: 0,
      }}
    >
      <View
        ref={(el) => { drawerContainerRef = el; }}
        role="dialog"
        accessibilityLabel={props.accessibilityLabel}
        class="h-full w-full overflow-hidden"
      >
        {props.children}
      </View>
    </Dialog>
  );
}
