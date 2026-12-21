import { colorScheme, horizontalSizeClass, Scroll, Text, View } from "nsh";
import { Toggle, ToggleGroup } from "nsh/base";
import { focusRingClass, motionClasses, subtleShadow } from "../theme";
import { Icon, type IconName } from "./icon";
import {
  resolveSegmentedControlLayout,
  type SegmentedControlOverflow,
} from "./segmented-control-layout";
import { StatusIndicator, type StatusIndicatorState } from "./status-indicator";

export { resolveSegmentedControlLayout, type SegmentedControlOverflow };

export interface SegmentedOption<T extends string = string> {
  value: T;
  label: string;
  icon?: IconName;
  iconBadgeClass?: string;
  iconStatus?: StatusIndicatorState;
  accent?: boolean;
  dotClass?: string;
  count?: number;
  disabled?: boolean;
  tooltip?: string;
  accessibilityLabel?: string;
}

export interface SegmentedControlProps<T extends string = string> {
  value: T;
  options: readonly SegmentedOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  fullWidth?: boolean;
  compact?: boolean;
  overflow?: SegmentedControlOverflow;
  size?: "xs" | "sm";
  accessibilityLabel: string;
  class?: string;
}

/** 纯色分段切换控件（支持键盘导航、溢出适配与 Tooltip 透传）。 */
export function SegmentedControl<T extends string = string>(props: SegmentedControlProps<T>) {
  const isXs = () => (props.size ?? "sm") === "xs";
  const isRegular = () => !props.compact && horizontalSizeClass() === "regular";
  const isDark = () => colorScheme() === "dark";
  const layout = () =>
    resolveSegmentedControlLayout({
      fullWidth: props.fullWidth,
      overflow: props.overflow,
      className: props.class,
    });
  const renderGroup = () => (
    <ToggleGroup
      disabled={props.disabled}
      accessibilityLabel={props.accessibilityLabel}
      class={layout().groupClass}
    >
      {props.options.map((option) => {
        const active = () => props.value === option.value;
        const useAccent = () => option.accent === true && active();
        const optionDisabled = () => Boolean(props.disabled || option.disabled);
        return (
          <Toggle
            pressed={active()}
            disabled={optionDisabled()}
            tooltip={option.tooltip}
            onChange={(event) => {
              if (optionDisabled()) return;
              if (event.pressed || props.value !== option.value) {
                props.onChange(option.value);
              }
            }}
            accessibilityLabel={option.accessibilityLabel ?? `${props.accessibilityLabel}: ${option.label}`}
            class={`${layout().stretchItems ? "min-w-0 flex-1" : "shrink-0"} flex-row items-center justify-center ${
              layout().stretchItems && isXs() ? "gap-1 px-1.5 py-1" : isXs() ? "gap-1.5 px-2 py-1" : "gap-1.5 px-3 py-1"
            } rounded-(--radius-sm) border ${motionClasses.color} ${focusRingClass} ${
              active()
                ? (useAccent()
                  ? "border-ring bg-primary-soft"
                  : isDark()
                    ? "border-border-strong bg-surface-raised"
                    : "border-border-strong bg-background")
                : "border-transparent bg-transparent enabled:hover:bg-surface-hover"
            } disabled:opacity-50`}
            style={{
              minHeight: isRegular() ? 32 : 36,
              ...(active() ? { boxShadow: subtleShadow() } : {}),
            }}
          >
            <If when={option.dotClass !== undefined}>
              <View class={`size-1.5 shrink-0 rounded-full ${option.dotClass!}`} />
            </If>
            <If when={option.icon !== undefined}>
              <View class="relative shrink-0">
                <Icon
                  name={option.icon!}
                  size="xs"
                  tone={active() ? (useAccent() ? "accent" : "default") : "muted"}
                />
                <If when={option.iconStatus !== undefined}>
                  <StatusIndicator
                    state={option.iconStatus!}
                    size="badge"
                    class="pointer-events-none absolute -right-1 -top-1"
                  />
                </If>
                <If when={option.iconStatus === undefined && option.iconBadgeClass !== undefined}>
                  <View class={`absolute -right-0.5 -top-0.5 size-1.5 rounded-full ${option.iconBadgeClass!}`} />
                </If>
              </View>
            </If>
            <Text
              class={`${isXs() ? "text-[12px]" : "text-[13px]"} leading-4 tabular-nums ${
                active()
                  ? (useAccent() ? "font-semibold text-accent-text" : "font-semibold text-foreground")
                  : "font-medium text-muted-foreground"
              }`}
              style={{ numberOfLines: 1 }}
            >
              {option.label}
              {option.count !== undefined && option.count > 0 ? ` ${option.count}` : ""}
            </Text>
          </Toggle>
        );
      })}
    </ToggleGroup>
  );
  return (
    <If when={layout().wrapInScroll} else={renderGroup()}>
      <Scroll horizontal class="w-full min-w-0" contentClass="w-fit flex-row items-center">
        {renderGroup()}
      </Scroll>
    </If>
  );
}
