/**
 * Pure TypeScript state & ARIA helpers for `CascadeMenu` / `MenuPanel`
 * (zero `nsh` imports so keyboard focus, pointer hover decoupling, and
 * submenu autoFocusFirst gating can be unit-tested directly in Node 22).
 */

export interface MenuTriggerAriaProps {
  readonly "aria-haspopup": "menu";
  readonly "aria-expanded": "true" | "false";
}

export interface MenuItemAriaProps {
  readonly role: "menuitem";
  readonly "aria-haspopup"?: "menu";
  readonly "aria-expanded"?: "true" | "false";
}

export interface MenuItemShape {
  readonly id: string;
  readonly disabled?: boolean;
  readonly children?: readonly MenuItemShape[];
}

/** Builds WAI-ARIA attributes for the `CascadeMenu` root trigger button. */
export function buildMenuTriggerAriaProps(open: boolean): MenuTriggerAriaProps {
  return {
    "aria-haspopup": "menu",
    "aria-expanded": open ? "true" : "false",
  };
}

/** Builds WAI-ARIA attributes for a `menuitem` row (adding popup state only when it has children). */
export function buildMenuItemAriaProps(hasChildren: boolean, isOpen: boolean): MenuItemAriaProps {
  if (!hasChildren) {
    return { role: "menuitem" };
  }
  return {
    role: "menuitem",
    "aria-haspopup": "menu",
    "aria-expanded": isOpen ? "true" : "false",
  };
}

/** Finds the next non-disabled menu item index wrapping around `items`. */
export function findNextEnabledMenuIndex(
  items: readonly MenuItemShape[],
  start: number,
  delta: 1 | -1,
): number | null {
  const len = items.length;
  if (len === 0) return null;
  for (let step = 0; step < len; step += 1) {
    const idx = (start + delta * step + len) % len;
    if (!items[idx]?.disabled) return idx;
  }
  return null;
}

export interface MenuPanelFocusState {
  activeIndex: number | null;
  pointerIndex: number | null;
  openIndex: number | null;
  submenuFocusOnOpen: boolean;
}

/**
 * Pure state transition helper verifying the WCAG 2.1.1 / 3.2.1 invariants:
 * - `pointerEnter` updates both `pointerIndex` and `activeIndex`.
 * - `pointerLeave` clears ONLY `pointerIndex`, keeping `activeIndex` intact for keyboard navigation.
 * - `rowFocus` synchronizes `activeIndex` to the focused `menuitem`.
 * - `openSubmenuByHover` sets `openIndex` with `submenuFocusOnOpen = false` (never steals focus).
 * - `openSubmenuByKeyboard` sets `openIndex` with `submenuFocusOnOpen = true` (focuses first enabled child).
 * - `closeSubmenu` clears `openIndex` and resets `submenuFocusOnOpen = false`.
 */
export function createMenuPanelFocusState(): MenuPanelFocusState {
  return {
    activeIndex: null,
    pointerIndex: null,
    openIndex: null,
    submenuFocusOnOpen: false,
  };
}

export function applyMenuRowEnter(state: MenuPanelFocusState, index: number): void {
  state.pointerIndex = index;
  state.activeIndex = index;
}

export function applyMenuRowLeave(state: MenuPanelFocusState, index: number): void {
  if (state.pointerIndex === index) {
    state.pointerIndex = null;
  }
}

export function applyMenuRowFocus(state: MenuPanelFocusState, index: number): void {
  state.activeIndex = index;
}

export function applyMenuOpenSubmenu(
  state: MenuPanelFocusState,
  index: number,
  focusFirst: boolean,
): void {
  state.openIndex = index;
  state.submenuFocusOnOpen = focusFirst;
}

export function applyMenuCloseSubmenu(state: MenuPanelFocusState): number | null {
  const prev = state.openIndex;
  state.openIndex = null;
  state.submenuFocusOnOpen = false;
  return prev;
}

export function resolveMenuArrowTarget(
  items: readonly MenuItemShape[],
  activeIndex: number | null,
  key: "ArrowDown" | "ArrowUp" | "Home" | "End",
): number | null {
  const len = items.length;
  if (len === 0) return null;
  if (key === "ArrowDown") {
    return findNextEnabledMenuIndex(items, activeIndex === null ? 0 : (activeIndex + 1) % len, 1);
  }
  if (key === "ArrowUp") {
    return findNextEnabledMenuIndex(
      items,
      activeIndex === null ? len - 1 : (activeIndex - 1 + len) % len,
      -1,
    );
  }
  if (key === "Home") {
    return findNextEnabledMenuIndex(items, 0, 1);
  }
  return findNextEnabledMenuIndex(items, len - 1, -1);
}
