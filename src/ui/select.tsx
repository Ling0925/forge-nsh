import { horizontalSizeClass, Text, View } from "nsh";
import { Select as BaseSelect } from "nsh/base";
import { ARIA_LABELS, ariaSearchSelect } from "../copy";
import { elevatedShadow, focusRingClass, motionClasses, popoverScrimClass } from "../theme";
import { Icon } from "./icon";

export interface SelectOption {
  value: string;
  title: string;
  disabled?: boolean;
  group?: string;
}

export interface OptionSelectProps {
  items: readonly SelectOption[];
  value: string | null;
  onChange: (value: string | null) => void;
  placeholder?: string;
  disabled?: boolean;
  searchable?: boolean;
  accessibilityLabel: string;
  class?: string;
}

/** Compact single-select layer on a 4px grid with Reicon chevron. */
export function OptionSelect(props: OptionSelectProps) {
  const title = () => props.items.find((item) => item.value === props.value)?.title;
  return (
    <BaseSelect
      class={props.class ?? "w-full"}
      items={[...props.items]}
      value={props.value}
      disabled={props.disabled}
      searchable={props.searchable}
      searchPlaceholder={ARIA_LABELS.selectSearchPlaceholder}
      searchAccessibilityLabel={ariaSearchSelect(props.accessibilityLabel)}
      accessibilityLabel={props.accessibilityLabel}
      offset={6}
      onChange={(event) => props.onChange(event.value)}
      popupClass="max-h-72 rounded-(--radius-xl) border border-border bg-popover p-1.5 text-popover-foreground"
      popupStyle={{ boxShadow: elevatedShadow() }}
      backdropClass={popoverScrimClass}
      popupStartingClass="opacity-0 -translate-y-1"
      popupEndingClass="opacity-0"
      listClass="gap-0.5"
      itemClass={`min-h-8 rounded-(--radius) px-2.5 py-1.5 text-[12px] leading-4 text-popover-foreground focus:bg-surface-hover focus:text-foreground selected:bg-surface-hover selected:font-semibold selected:text-foreground disabled:text-control-disabled-foreground ${focusRingClass}`}
      groupClass="px-2.5 pb-1 pt-1.5 text-[12px] font-semibold leading-4 text-muted-foreground"
      searchClass="mx-1 mb-1 rounded-(--radius) border border-input bg-surface-inset px-2.5 py-1.5 text-[12px] text-foreground placeholder:text-dim-foreground"
      empty={(
        <View class="px-2 py-3">
          <Text class="text-[12px] leading-4 text-dim-foreground">{ARIA_LABELS.selectEmpty}</Text>
        </View>
      )}
      trigger={(
        <View
          class={`${horizontalSizeClass() === "regular" ? "min-h-8" : "min-h-9"} w-full flex-row items-center justify-between gap-2 rounded-(--radius) border border-input bg-background px-2.5 py-1 hover:border-border-strong hover:bg-surface-hover disabled:bg-control-disabled ${motionClasses.color} ${focusRingClass}`}
        >
          <Text
            class={`text-[12px] leading-4 ${title() ? "text-foreground" : "text-dim-foreground"}`}
            style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
          >
            {title() ?? props.placeholder ?? ARIA_LABELS.selectPlaceholder}
          </Text>
          <Icon name="chevron-down" size="xs" tone="muted" />
        </View>
      )}
    />
  );
}
