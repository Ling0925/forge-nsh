import { colorScheme, horizontalSizeClass, Text, View } from "nsh";
import { Toggle, ToggleGroup } from "nsh/base";
import { focusRingClass, motionClasses, subtleShadow } from "../theme";
import { Icon, type IconName } from "./icon";

export interface SegmentedOption<T extends string = string> {
  value: T;
  label: string;
  icon?: IconName;
  accent?: boolean;
  dotClass?: string;
  count?: number;
  tooltip?: string;
  accessibilityLabel?: string;
}

export interface SegmentedControlProps<T extends string = string> {
  value: T;
  options: readonly SegmentedOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  size?: "xs" | "sm";
  accessibilityLabel: string;
  class?: string;
}

/** 纯色分段切换控件（支持键盘导航与 Tooltip 透传）。 */
export function SegmentedControl<T extends string = string>(props: SegmentedControlProps<T>) {
  const isXs = () => (props.size ?? "sm") === "xs";
  const isRegular = () => horizontalSizeClass() === "regular";
  const isDark = () => colorScheme() === "dark";
  return (
    <ToggleGroup
      disabled={props.disabled}
      accessibilityLabel={props.accessibilityLabel}
      class={`w-fit flex-row items-center gap-1 rounded-(--radius) border border-border bg-surface-inset p-1 ${props.class ?? ""}`}
    >
      {props.options.map((option) => {
        const active = () => props.value === option.value;
        const useAccent = () => option.accent === true && active();
        return (
          <Toggle
            pressed={active()}
            disabled={props.disabled}
            tooltip={option.tooltip}
            onChange={(event) => {
              if (event.pressed || props.value !== option.value) {
                props.onChange(option.value);
              }
            }}
            accessibilityLabel={option.accessibilityLabel ?? `${props.accessibilityLabel}: ${option.label}`}
            class={`shrink-0 flex-row items-center justify-center gap-1.5 rounded-(--radius-sm) border ${
              isXs() ? "px-2 py-1" : "px-3 py-1"
            } ${motionClasses.color} ${focusRingClass} ${
              active()
                ? (useAccent()
                  ? "border-ring bg-primary-soft"
                  : isDark()
                    ? "border-border-strong bg-surface-raised"
                    : "border-border-strong bg-background")
                : "border-transparent bg-transparent hover:bg-surface-hover"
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
              <Icon
                name={option.icon!}
                size="xs"
                tone={active() ? (useAccent() ? "accent" : "default") : "muted"}
              />
            </If>
            <Text
              class={`${isXs() ? "text-[12px]" : "text-[13px]"} leading-4 tabular-nums ${
                active()
                  ? (useAccent() ? "font-semibold text-accent-text" : "font-semibold text-foreground")
                  : "font-medium text-muted-foreground"
              }`}
            >
              {option.label}
              {option.count !== undefined && option.count > 0 ? ` ${option.count}` : ""}
            </Text>
          </Toggle>
        );
      })}
    </ToggleGroup>
  );
}
