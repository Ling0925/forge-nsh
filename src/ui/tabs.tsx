import { effect, type JSX, type KeyEvent, type ViewRef, View } from "nsh";
import { Tab as BaseTab, Tabs as BaseTabs } from "nsh/base";
import {
  createAriaId,
  resolveTabKeyIndex,
  syncAriaAttributes,
  type TabNavigationItem,
  type TabOrientation,
} from "./aria";
import { type FocusableRef, scheduleFocus } from "./focus";

export interface TabsProps<T extends string = string> {
  /** Tab items in visual order for arrow-key, Home, and End navigation. */
  items: readonly (TabNavigationItem & { readonly id: T })[];
  /** Currently selected tab ID. */
  activeId: T;
  /** Called when keyboard navigation activates another tab. */
  onSelect: (id: T) => void;
  /** Layout orientation determining arrow-key axis (`horizontal` or `vertical`). */
  orientation?: TabOrientation;
  /** Accessible name for the `tablist`. */
  accessibilityLabel: string;
  /** Optional class applied to the outer keyboard-capture wrapper. */
  containerClass?: string;
  /** Class applied directly to the `nsh/base` `Tabs` (`role="tablist"`). */
  class?: string;
  /** Optional active indicator class forwarded to `nsh/base` `Tabs`. */
  indicatorClass?: string;
  /** Optional lookup returning the focusable ref for a tab ID. */
  getTabRef?: (id: T) => FocusableRef | null | undefined;
  /** Direct `<Tab>` children (no unroled `<View>` wrappers between `Tabs` and `Tab`). */
  children?: JSX.Element;
}

/**
 * Shared accessible tablist primitive built on `nsh/base` `Tabs`.
 * Enforces direct `tablist` → `tab` ownership and provides WCAG APG
 * arrow-key, `Home`, and `End` keyboard navigation.
 */
export function Tabs<T extends string = string>(props: TabsProps<T>) {
  const orientation = (): TabOrientation => props.orientation ?? "horizontal";

  const handleKeyDown = (event: KeyEvent) => {
    const items = props.items;
    const currentIndex = items.findIndex((item) => item.id === props.activeId);
    const nextIndex = resolveTabKeyIndex({
      key: event.key,
      orientation: orientation(),
      currentIndex,
      items,
      isComposing: (event as unknown as { isComposing?: boolean }).isComposing,
      keyCode: (event as unknown as { keyCode?: number }).keyCode,
    });
    if (nextIndex === null) return;
    const nextItem = items[nextIndex];
    if (!nextItem) return;
    if (nextItem.id !== props.activeId) {
      props.onSelect(nextItem.id);
    }
    if (props.getTabRef) {
      scheduleFocus(() => props.getTabRef?.(nextItem.id));
    }
  };

  return (
    <View onKeyDown={handleKeyDown} class={props.containerClass}>
      <BaseTabs
        orientation={orientation()}
        accessibilityLabel={props.accessibilityLabel}
        class={props.class}
        indicatorClass={props.indicatorClass}
      >
        {props.children}
      </BaseTabs>
    </View>
  );
}

export interface TabProps {
  selected: boolean;
  disabled?: boolean;
  accessibilityLabel: string;
  tooltip?: string;
  /** Optional DOM ID for pairing with `TabPanel`'s `aria-labelledby`. */
  tabId?: string;
  /** Optional DOM ID of the controlled `TabPanel` (`aria-controls`). */
  controls?: string;
  testID?: string;
  onPress: () => void;
  ref?: (el: ViewRef) => void;
  class?: string;
  style?: Record<string, unknown>;
  children?: JSX.Element;
}

/**
 * Shared accessible tab primitive built on `nsh/base` `Tab`.
 * Must be rendered as a direct child of `Tabs` (`role="tablist"`).
 */
export function Tab(props: TabProps) {
  const autoTestId = createAriaId("tab-el");
  const resolvedTestId = () => props.testID ?? (props.tabId || props.controls ? autoTestId : undefined);

  effect(() => {
    const tid = resolvedTestId();
    if (!tid) return;
    const attrs = {
      id: props.tabId,
      "aria-controls": props.controls,
    };
    const timer = setTimeout(() => {
      syncAriaAttributes(tid, attrs);
    }, 0);
    return () => clearTimeout(timer);
  });

  return (
    <BaseTab
      ref={props.ref}
      testID={resolvedTestId()}
      selected={props.selected}
      disabled={props.disabled}
      tooltip={props.tooltip}
      accessibilityLabel={props.accessibilityLabel}
      onPress={props.onPress}
      class={props.class}
      style={props.style}
    >
      {props.children}
    </BaseTab>
  );
}

export interface TabPanelProps {
  /** Accessible name for the `tabpanel` region. */
  accessibilityLabel: string;
  /** Optional DOM ID referenced by the active tab's `aria-controls`. */
  panelId?: string;
  /** Optional DOM ID of the active tab (`aria-labelledby`). */
  labelledBy?: string;
  testID?: string;
  class?: string;
  style?: Record<string, unknown>;
  children?: JSX.Element;
}

/**
 * Shared accessible `role="tabpanel"` container paired with `Tabs` / `Tab`.
 */
export function TabPanel(props: TabPanelProps) {
  const autoTestId = createAriaId("tabpanel-el");
  const resolvedTestId = () => props.testID ?? (props.panelId || props.labelledBy ? autoTestId : undefined);

  effect(() => {
    const tid = resolvedTestId();
    if (!tid) return;
    const attrs = {
      id: props.panelId,
      "aria-labelledby": props.labelledBy,
    };
    const timer = setTimeout(() => {
      syncAriaAttributes(tid, attrs);
    }, 0);
    return () => clearTimeout(timer);
  });

  return (
    <View
      testID={resolvedTestId()}
      role="tabpanel"
      accessibilityLabel={props.accessibilityLabel}
      class={props.class}
      style={props.style}
    >
      {props.children}
    </View>
  );
}
