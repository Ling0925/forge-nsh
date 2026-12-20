import { Text, View } from "nsh";
import type { JSX } from "nsh";
import { ContextMenu, MenuItem, MenuSeparator } from "nsh/base";
import { elevatedShadow, focusRingClass, motionClasses } from "../theme";
import { Icon } from "./icon";
import type { CascadeMenuItem } from "./menu";

export interface RowContextMenuProps {
  items: readonly CascadeMenuItem[];
  disabled?: boolean;
  trigger: JSX.Element;
}

/**
 * Native right-click / long-press context menu built on `nsh/base`'s
 * `ContextMenu`, `MenuItem`, and `MenuSeparator` primitives.
 */
export function RowContextMenu(props: RowContextMenuProps) {
  const normalItems = () => props.items.filter((i) => !i.danger);
  const dangerItems = () => props.items.filter((i) => i.danger);

  return (
    <ContextMenu
      disabled={props.disabled}
      trigger={props.trigger}
      popupClass="min-w-[172px] gap-0.5 rounded-(--radius-xl) border border-border bg-popover p-1.5 text-popover-foreground transition-opacity duration-120 motion-reduce:transition-none"
      popupStyle={{ boxShadow: elevatedShadow() }}
      popupStartingClass="opacity-0"
      popupEndingClass="opacity-0"
    >
      <View class="gap-0.5">
        <Each of={normalItems()} key={(item) => item.id}>
          {(item) => (
            <MenuItem
              disabled={item().disabled}
              onSelect={() => item().onSelect?.()}
              class={`min-h-8 flex-row items-center gap-2 rounded-(--radius) px-2.5 py-1.5 ${motionClasses.color} ${focusRingClass} hover:bg-surface-hover focus:bg-surface-hover disabled:opacity-45`}
            >
              <If when={item().icon !== undefined} else={<View class="size-3.5 shrink-0" />}>
                <Icon name={item().icon!} size="xs" tone="muted" />
              </If>
              <Text class="text-[12px] font-medium leading-4 text-popover-foreground">
                {item().label}
              </Text>
            </MenuItem>
          )}
        </Each>
        <If when={normalItems().length > 0 && dangerItems().length > 0}>
          <MenuSeparator class="my-1 h-px bg-border-subtle" />
        </If>
        <Each of={dangerItems()} key={(item) => item.id}>
          {(item) => (
            <MenuItem
              disabled={item().disabled}
              onSelect={() => item().onSelect?.()}
              class={`min-h-8 flex-row items-center gap-2 rounded-(--radius) px-2.5 py-1.5 ${motionClasses.color} ${focusRingClass} hover:bg-danger-soft focus:bg-danger-soft disabled:opacity-45`}
            >
              <If when={item().icon !== undefined} else={<View class="size-3.5 shrink-0" />}>
                <Icon name={item().icon!} size="xs" tone="danger" />
              </If>
              <Text class="text-[12px] font-medium leading-4 text-danger-foreground">
                {item().label}
              </Text>
            </MenuItem>
          )}
        </Each>
      </View>
    </ContextMenu>
  );
}
