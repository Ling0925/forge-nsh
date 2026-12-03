import { Text, View } from "nsh";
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

/**
 * shadcn-style segmented control built over `nsh/base`'s keyboard-navigable
 * `ToggleGroup` + `Toggle` primitives with tactile active pill contrast.
 */
export function SegmentedControl<T extends string = string>(props: SegmentedControlProps<T>) {
  const isXs = () => (props.size ?? "sm") === "xs";
  return (
    <ToggleGroup
      disabled={props.disabled}
      class={`w-fit flex-row items-center gap-0.5 rounded-(--radius) border border-border-subtle bg-surface-inset p-0.5 ${props.class ?? ""}`}
    >
      {props.options.map((option) => {
        const active = () => props.value === option.value;
        const useAccent = () => option.accent === true && active();
        return (
          <Toggle
            pressed={active()}
            disabled={props.disabled}
            onChange={(event) => {
              if (event.pressed || props.value !== option.value) {
                props.onChange(option.value);
              }
            }}
            accessibilityLabel={option.accessibilityLabel ?? `${props.accessibilityLabel}: ${option.label}`}
            class={`shrink-0 flex-row items-center justify-center gap-1 rounded-(--radius-sm) border ${
              isXs() ? "px-1.5 py-0.5" : "px-2 py-0.5"
            } ${motionClasses.color} ${focusRingClass} ${
              active()
                ? (useAccent()
                  ? "border-primary-border bg-primary-soft"
                  : "border-border bg-surface-raised")
                : "border-transparent bg-transparent hover:bg-surface-hover"
            } disabled:opacity-50`}
            style={{
              minHeight: isXs() ? 20 : 22,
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
              class={`${isXs() ? "text-[10.5px]" : "text-[11px]"} leading-4 ${
                active()
                  ? (useAccent() ? "font-semibold text-primary" : "font-semibold text-foreground")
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
