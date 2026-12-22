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
  /** Optional wrapper class used when rendering a split header (`middleAction` / `trailingTrigger`). */
  headerClass?: string;
  /** Optional wrapper inline style used when rendering a split header. */
  headerStyle?: Record<string, unknown>;
  /** Optional sibling interactive element rendered between the primary and trailing disclosure triggers. */
  middleAction?: JSX.Element;
  /** Optional trailing disclosure trigger contents (rendered as a sibling button sharing `aria-controls`). */
  trailingTrigger?: JSX.Element;
  /** Optional class applied to the trailing trigger button (defaults to `triggerClass`). */
  trailingTriggerClass?: string;
  /** Optional inline style applied to the trailing trigger button (defaults to `triggerStyle`). */
  trailingTriggerStyle?: Record<string, unknown>;
  /** Collapsible content rendered when expanded. */
  content: JSX.Element;
  /** Trigger button inner contents. */
  children?: JSX.Element;
}

/**
 * Shared accessible disclosure primitive built on `nsh/base` `Collapsible`.
 * Binds `aria-expanded` and `aria-controls` on the trigger button(s) to its
 * collapsible content panel so screen readers announce expanded/collapsed state.
 */
export function Disclosure(props: DisclosureProps) {
  const autoPanelId = createAriaId("disclosure-panel");
  const triggerTestId = createAriaId("disclosure-trigger");
  const trailingTriggerTestId = createAriaId("disclosure-trailing-trigger");
  const panelTestId = createAriaId("disclosure-content");

  const resolvedPanelId = () => props.panelId ?? autoPanelId;
  const isSplitHeader = () =>
    props.middleAction !== undefined || props.trailingTrigger !== undefined;

  effect(() => {
    const isOpen = props.open;
    const pid = resolvedPanelId();
    const hasTrailing = props.trailingTrigger !== undefined;
    const timer = setTimeout(() => {
      syncAriaAttributes(triggerTestId, {
        "aria-expanded": isOpen,
        "aria-controls": pid,
      });
      if (hasTrailing) {
        syncAriaAttributes(trailingTriggerTestId, {
          "aria-expanded": isOpen,
          "aria-controls": pid,
        });
      }
      syncAriaAttributes(panelTestId, {
        id: pid,
      });
    }, 0);
    return () => clearTimeout(timer);
  });

  const renderPrimaryTrigger = () => (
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
  );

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
      <If when={isSplitHeader()} else={renderPrimaryTrigger()}>
        <View class={props.headerClass} style={props.headerStyle}>
          {renderPrimaryTrigger()}
          {props.middleAction}
          <If when={props.trailingTrigger !== undefined}>
            <BaseButton
              testID={trailingTriggerTestId}
              selected={props.open}
              disabled={props.disabled}
              tooltip={props.tooltip}
              onPress={props.onToggle}
              accessibilityLabel={props.accessibilityLabel}
              class={props.trailingTriggerClass ?? props.triggerClass}
              style={props.trailingTriggerStyle ?? props.triggerStyle}
            >
              {props.trailingTrigger}
            </BaseButton>
          </If>
        </View>
      </If>
    </Collapsible>
  );
}
