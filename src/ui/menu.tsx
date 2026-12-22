import { effect, horizontalSizeClass, keymap, Overlay, Scroll, signal, Text, View } from "nsh";
import type { Bounds, JSX, KeyEvent, Point, ViewRef } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { ARIA_LABELS } from "../copy";
import { elevatedShadow, focusRingClass, motionClasses } from "../theme";
import { syncMenuPanelItemsDom, syncMenuTriggerDom } from "./combobox";
import {
  createOverlayController,
  createOverlayId,
  getFocusGeneration,
  type OverlayCloseOptions,
  scheduleFocus,
} from "./focus";
import { Icon, type IconName } from "./icon";
import {
  findNextEnabledMenuIndex,
  resolveMenuArrowTarget,
} from "./menu-model";

export const MENU_OPEN_DELAY_MS = 120;
export const MENU_CLOSE_DELAY_MS = 220;

export interface CascadeMenuItem {
  id: string;
  label: string;
  icon?: IconName;
  selected?: boolean;
  disabled?: boolean;
  danger?: boolean;
  onSelect?: () => void;
  children?: readonly CascadeMenuItem[];
}

function crossSign(p1: Point, p2: Point, p3: Point): number {
  return (p1.x - p3.x) * (p2.y - p3.y) - (p2.x - p3.x) * (p1.y - p3.y);
}

/** Returns true when pointer `p` lies inside (or on the edge of) triangle (a, b, c). */
export function pointInTriangle(p: Point, a: Point, b: Point, c: Point): boolean {
  const d1 = crossSign(p, a, b);
  const d2 = crossSign(p, b, c);
  const d3 = crossSign(p, c, a);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

/** Builds the safe triangle between the pointer exit point and the submenu's near vertical edge. */
export function buildSafeTriangle(
  exitPoint: Point,
  bounds: Bounds,
  placement: "left" | "right",
): [Point, Point, Point] {
  const edgeX = placement === "left" ? bounds.origin.x + bounds.size.width : bounds.origin.x;
  const topEdge: Point = { x: edgeX, y: bounds.origin.y };
  const bottomEdge: Point = { x: edgeX, y: bounds.origin.y + bounds.size.height };
  return [exitPoint, topEdge, bottomEdge];
}

function MenuPanel(props: {
  items: readonly CascadeMenuItem[];
  accessibilityLabel: string;
  onCloseAll: (options?: OverlayCloseOptions) => void;
  onCloseSelf?: () => void;
  onEnterSubmenu?: () => void;
  onLeaveSubmenu?: () => void;
  autoFocusFirst?: boolean;
}) {
  const panelTestId = createOverlayId("cascade-menu-panel");
  const activeIndex = signal<number | null>(null);
  const pointerIndex = signal<number | null>(null);
  const openIndex = signal<number | null>(null);
  const submenuFocusOnOpen = signal(false);
  const submenuMeta = signal<{ bounds: Bounds; placement: "left" | "right" } | undefined>(undefined);
  const itemRefs: (ViewRef | undefined)[] = [];
  let panelRef: ViewRef | undefined;
  let exitPoint: Point | undefined;
  let openTimer: number | undefined;
  let closeTimer: number | undefined;

  const focusItem = (index: number | null) => {
    activeIndex.set(index);
    if (index !== null) {
      queueMicrotask(() => itemRefs[index]?.focus());
    }
  };

  effect(() => {
    if (!props.autoFocusFirst) return;
    const first = findNextEnabledMenuIndex(props.items, 0, 1);
    if (first !== null) {
      activeIndex.set(first);
      scheduleFocus(() => itemRefs[first], { fallback: () => panelRef });
    } else {
      scheduleFocus(() => panelRef);
    }
  });

  const clearTimers = () => {
    if (openTimer !== undefined) {
      clearTimeout(openTimer);
      openTimer = undefined;
    }
    if (closeTimer !== undefined) {
      clearTimeout(closeTimer);
      closeTimer = undefined;
    }
  };

  effect(() => () => {
    clearTimers();
  });

  const closeSubmenu = () => {
    openIndex.set(null);
    submenuFocusOnOpen.set(false);
    submenuMeta.set(undefined);
    exitPoint = undefined;
  };

  const openSubmenu = (index: number, focusFirst: boolean) => {
    exitPoint = undefined;
    submenuMeta.set(undefined);
    submenuFocusOnOpen.set(focusFirst);
    openIndex.set(index);
  };

  effect(() => {
    const activeOpen = openIndex();
    const descriptors = props.items.map((item, idx) => ({
      hasChildren: (item.children?.length ?? 0) > 0,
      isOpen: activeOpen === idx,
    }));
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      syncMenuPanelItemsDom({
        panelTestId,
        items: descriptors,
      });
    });
    return () => {
      cancelled = true;
    };
  });

  const inSafeTriangle = (point: Point): boolean => {
    const meta = submenuMeta();
    if (openIndex() === null || !exitPoint || !meta) return false;
    const tri = buildSafeTriangle(exitPoint, meta.bounds, meta.placement);
    return pointInTriangle(point, tri[0], tri[1], tri[2]);
  };

  const scheduleClose = () => {
    clearTimers();
    if (openIndex() === null) return;
    closeTimer = setTimeout(() => {
      closeTimer = undefined;
      closeSubmenu();
    }, MENU_CLOSE_DELAY_MS);
  };

  const activateRowTarget = (index: number, item: CascadeMenuItem) => {
    const active = openIndex();
    clearTimers();
    if (item.disabled) {
      if (active !== null) scheduleClose();
      return;
    }
    if (item.children?.length) {
      if (active !== index) {
        openTimer = setTimeout(() => {
          openTimer = undefined;
          // Hover-opened submenus must not steal keyboard focus (WCAG 2.2 SC 3.2.1 / G107).
          openSubmenu(index, false);
        }, MENU_OPEN_DELAY_MS);
      }
    } else if (active !== null) {
      scheduleClose();
    }
  };

  const handleRowEnter = (index: number, item: CascadeMenuItem, pagePoint: Point) => {
    pointerIndex.set(index);
    activeIndex.set(index);
    const active = openIndex();
    if (active !== null && active !== index && inSafeTriangle(pagePoint)) {
      return;
    }
    activateRowTarget(index, item);
  };

  const handleRowLeave = (index: number, pagePoint: Point) => {
    if (pointerIndex() === index) pointerIndex.set(null);
    if (openIndex() === index) {
      exitPoint = pagePoint;
    }
  };

  const handleRowFocus = (index: number) => {
    activeIndex.set(index);
  };

  const handleRowPress = (index: number, item: CascadeMenuItem) => {
    if (item.disabled) return;
    if (item.children?.length) {
      clearTimers();
      if (openIndex() === index && submenuFocusOnOpen()) {
        closeSubmenu();
      } else {
        openSubmenu(index, true);
      }
      return;
    }
    const onSelect = item.onSelect;
    const expectedGeneration = getFocusGeneration();
    props.onCloseAll({ expectedGeneration });
    onSelect?.();
  };

  const handleKeyDown = (event: KeyEvent) => {
    const len = props.items.length;
    if (len === 0) return;

    if (event.key === "Escape") {
      props.onCloseAll();
      return;
    }
    if (event.key === "ArrowLeft") {
      if (openIndex() !== null) {
        clearTimers();
        const prev = openIndex();
        closeSubmenu();
        if (prev !== null) focusItem(prev);
      } else {
        props.onCloseSelf?.();
      }
      return;
    }
    if (event.key === "ArrowDown") {
      const next = resolveMenuArrowTarget(props.items, activeIndex(), "ArrowDown");
      if (next !== null) focusItem(next);
      return;
    }
    if (event.key === "ArrowUp") {
      const next = resolveMenuArrowTarget(props.items, activeIndex(), "ArrowUp");
      if (next !== null) focusItem(next);
      return;
    }
    if (event.key === "Home") {
      const first = resolveMenuArrowTarget(props.items, activeIndex(), "Home");
      if (first !== null) focusItem(first);
      return;
    }
    if (event.key === "End") {
      const last = resolveMenuArrowTarget(props.items, activeIndex(), "End");
      if (last !== null) focusItem(last);
      return;
    }
    const idx = activeIndex();
    if (idx === null) return;
    const item = props.items[idx];
    if (!item || item.disabled) return;

    if (event.key === "ArrowRight") {
      if (item.children?.length) {
        clearTimers();
        openSubmenu(idx, true);
      }
      return;
    }
  };

  const activeChildItem = () => {
    const idx = openIndex();
    return idx !== null ? props.items[idx] : undefined;
  };

  const activeChildRef = () => {
    const idx = openIndex();
    return idx !== null ? (itemRefs[idx] ?? null) : null;
  };

  const renderRows = () => (
    <Each of={props.items} key={(item) => item.id}>
      {(item, index) => {
        const isOpen = () => openIndex() === index();
        const hasChildren = () => (item().children?.length ?? 0) > 0;
        const isHighlighted = () => activeIndex() === index() || isOpen();
        return (
          <BaseButton
            ref={(ref) => { itemRefs[index()] = ref; }}
            role="menuitem"
            disabled={item().disabled}
            selected={item().selected === true || isOpen()}
            accessibilityLabel={item().label}
            onFocus={() => handleRowFocus(index())}
            onMouseEnter={(event) => handleRowEnter(index(), item(), event.pagePosition)}
            onMouseLeave={(event) => handleRowLeave(index(), event.pagePosition)}
            onPress={() => handleRowPress(index(), item())}
            class={`min-h-8 flex-row items-center justify-between gap-2 rounded-(--radius) px-2.5 py-1.5 ${motionClasses.color} ${focusRingClass} ${
              isHighlighted() ? "bg-surface-hover" : "bg-transparent"
            } disabled:opacity-50`}
          >
            <View class="min-w-0 flex-1 flex-row items-center gap-2">
              <If when={item().icon !== undefined}>
                <Icon
                  name={item().icon!}
                  size="sm"
                  tone={item().danger ? "danger" : item().selected ? "accent" : "muted"}
                />
              </If>
              <Text
                class={`min-w-0 flex-1 text-[12px] leading-4 ${
                  item().danger
                    ? "text-danger-foreground"
                    : item().selected
                      ? "font-semibold text-foreground"
                      : "font-normal text-foreground"
                }`}
                style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
              >
                {item().label}
              </Text>
            </View>
            <If when={item().selected === true && !hasChildren()}>
              <Icon name="check" size="xs" tone="accent" />
            </If>
            <If when={hasChildren()}>
              <Icon name="chevron-right" size="xs" tone="muted" />
            </If>
          </BaseButton>
        );
      }}
    </Each>
  );

  return (
    <View
      ref={(ref) => { panelRef = ref; }}
      role="menu"
      testID={panelTestId}
      focusable
      captureKeys={["up", "down", "left", "right", "home", "end", "escape"]}
      onKeyDown={handleKeyDown}
      accessibilityLabel={props.accessibilityLabel}
      class="min-w-[168px] max-w-[280px] gap-0.5 rounded-(--radius-xl) border border-border bg-popover p-1.5"
      style={{ boxShadow: elevatedShadow() }}
      onMouseEnter={() => {
        clearTimers();
        props.onEnterSubmenu?.();
      }}
      onMouseMove={(event) => {
        if (inSafeTriangle(event.pagePosition)) {
          clearTimers();
          return;
        }
        const idx = pointerIndex();
        const active = openIndex();
        if (active !== null && idx !== null && idx !== active && openTimer === undefined && closeTimer === undefined) {
          const item = props.items[idx];
          if (item) {
            exitPoint = undefined;
            activateRowTarget(idx, item);
          }
        }
      }}
      onMouseLeave={() => {
        props.onLeaveSubmenu?.();
        scheduleClose();
      }}
    >
      <If when={props.items.length > 8} else={renderRows()}>
        <Scroll style={{ maxHeight: 280 }} contentClass="gap-0.5">
          {renderRows()}
        </Scroll>
      </If>

      <If when={(activeChildItem()?.children?.length ?? 0) > 0 && activeChildRef() !== null}>
        <Overlay
          anchor={activeChildRef()}
          placement="right"
          align="start"
          offset={12}
          margin={12}
          onPosition={(event) => {
            submenuMeta.set({
              bounds: event.bounds,
              placement: event.placement === "left" ? "left" : "right",
            });
          }}
        >
          <MenuPanel
            items={activeChildItem()?.children ?? []}
            accessibilityLabel={activeChildItem()?.label ?? ARIA_LABELS.submenu}
            autoFocusFirst={submenuFocusOnOpen()}
            onCloseAll={props.onCloseAll}
            onCloseSelf={() => {
              const prev = openIndex();
              clearTimers();
              closeSubmenu();
              if (prev !== null) focusItem(prev);
            }}
            onEnterSubmenu={() => {
              clearTimers();
              exitPoint = undefined;
              props.onEnterSubmenu?.();
            }}
            onLeaveSubmenu={() => {
              scheduleClose();
              props.onLeaveSubmenu?.();
            }}
          />
        </Overlay>
      </If>
    </View>
  );
}

export interface CascadeMenuProps {
  items: readonly CascadeMenuItem[];
  accessibilityLabel: string;
  trigger: JSX.Element;
  triggerClass?: string;
  triggerRef?: (ref: ViewRef) => void;
  placement?: "top" | "bottom";
  align?: "start" | "center" | "end";
  onOpenChange?: (open: boolean) => void;
}

/** Desktop cascading menu with open/close delays and safe-triangle pointer protection. */
export function CascadeMenu(props: CascadeMenuProps) {
  const open = signal(false);
  let triggerRef: ViewRef | undefined;

  const setOpen = (next: boolean) => {
    open.set(next);
    props.onOpenChange?.(next);
  };

  const controller = createOverlayController({
    prefix: "cascade-menu",
    isOpen: () => open(),
    onClose: () => setOpen(false),
    getReturnFocus: () => triggerRef,
    bindEscape: (handler) => keymap.bind("escape", handler, { when: "always", overFocused: true }),
  });

  const triggerHostId = `${controller.overlayId}-trigger-host`;

  effect(() => {
    const isOpen = open();
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      syncMenuTriggerDom({
        triggerHostId,
        triggerRef,
        open: isOpen,
      });
    });
    return () => {
      cancelled = true;
    };
  });

  effect(() => controller.sync(open()));

  const closeAll = (closeOptions?: OverlayCloseOptions) => {
    controller.close(closeOptions);
  };
  return (
    <View testID={triggerHostId}>
      <BaseButton
        ref={(ref) => {
          triggerRef = ref;
          props.triggerRef?.(ref);
        }}
        selected={open()}
        onPress={() => setOpen(!open())}
        accessibilityLabel={props.accessibilityLabel}
        class={props.triggerClass ?? `${
          horizontalSizeClass() === "regular" ? "size-8 min-h-8" : "size-9 min-h-9"
        } items-center justify-center rounded-(--radius) border border-border bg-transparent hover:bg-surface-hover active:bg-surface-pressed ${motionClasses.color} ${focusRingClass}`}
      >
        {props.trigger}
      </BaseButton>
      <If when={open() && triggerRef !== undefined}>
        <Overlay
          anchor={triggerRef}
          placement={props.placement ?? "bottom"}
          align={props.align ?? "end"}
          offset={8}
          margin={12}
          onPressOutside={() => closeAll()}
          onCancel={controller.handleEscape}
        >
          <MenuPanel
            items={props.items}
            accessibilityLabel={props.accessibilityLabel}
            autoFocusFirst
            onCloseAll={closeAll}
          />
        </Overlay>
      </If>
    </View>
  );
}
