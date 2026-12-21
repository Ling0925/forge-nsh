import { effect, type JSX, type ViewRef, View } from "nsh";
import { Button as BaseButton, Collapsible } from "nsh/base";
import { createAriaId, syncAriaAttributes } from "./aria";

export interface DisclosureProps {
  /** Whether the collapsible content panel is currently expanded. */
  open: boolean;
  /** Called when the user activates the disclosure trigger button. */
  onToggle: () => void;
  /** Accessible label for the disclosure trigger and controlled panel. */
  accessibilityLabel: string;
  /** Optional tooltip for the trigger button. */
  tooltip?: string;
  /** Optional disabled state for the trigger button. */
  disabled?: boolean;
  /** Whether to animate reveal on `nsh/base` `Collapsible` (defaults to `true`). */
  reveal?: boolean;
  /** Optional explicit panel ID (auto-generated when omitted). */
  panelId?: string;
  /** Class applied to the trigger button. */
  triggerClass?: string;
  /** Inline style applied to the trigger button. */
  triggerStyle?: Record<string, unknown>;
  /** Optional class applied to the collapsible content wrapper. */
  contentClass?: string;
  /** Optional ref forwarded to the trigger button. */
  triggerRef?: (el: ViewRef) => void;
  /** Collapsible content rendered when expanded. */
  content: JSX.Element;
  /** Trigger button inner contents. */
  children?: JSX.Element;
}

/**
 * Shared accessible disclosure primitive built on `nsh/base` `Collapsible`.
 * Binds `aria-expanded` and `aria-controls` on the trigger button to its
 * collapsible content panel so screen readers announce expanded/collapsed state.
 */
export function Disclosure(props: DisclosureProps) {
  const autoPanelId = createAriaId("disclosure-panel");
  const triggerTestId = createAriaId("disclosure-trigger");
  const panelTestId = createAriaId("disclosure-content");

  const resolvedPanelId = () => props.panelId ?? autoPanelId;

  effect(() => {
    const isOpen = props.open;
    const pid = resolvedPanelId();
    const timer = setTimeout(() => {
      syncAriaAttributes(triggerTestId, {
        "aria-expanded": isOpen,
        "aria-controls": pid,
      });
      syncAriaAttributes(panelTestId, {
        id: pid,
      });
    }, 0);
    return () => clearTimeout(timer);
  });

  return (
    <Collapsible
      open={props.open}
      reveal={props.reveal ?? true}
      content={(
        <View
          testID={panelTestId}
          role="region"
          accessibilityLabel={props.accessibilityLabel}
          class={props.contentClass}
        >
          {props.content}
        </View>
      )}
    >
      <BaseButton
        ref={props.triggerRef}
        testID={triggerTestId}
        selected={props.open}
        disabled={props.disabled}
        tooltip={props.tooltip}
        onPress={props.onToggle}
        accessibilityLabel={props.accessibilityLabel}
        class={props.triggerClass}
        style={props.triggerStyle}
      >
        {props.children}
      </BaseButton>
    </Collapsible>
  );
}
