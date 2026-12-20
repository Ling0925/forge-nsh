import { horizontalSizeClass, Text, View } from "nsh";
import { Switch as BaseSwitch } from "nsh/base";
import { focusRingClass, motionClasses, subtleShadow, textClasses } from "../theme";

export interface UiSwitchProps {
  checked: boolean;
  disabled?: boolean;
  label?: string;
  description?: string;
  accessibilityLabel?: string;
  onChange: (checked: boolean) => void;
  class?: string;
}

/** Tactile shadcn-style switch built on `nsh/base`'s native `Switch`. */
export function Switch(props: UiSwitchProps) {
  return (
    <BaseSwitch
      checked={props.checked}
      disabled={props.disabled}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      onChange={(event) => props.onChange(event.checked)}
      class={`flex-row items-center gap-2.5 rounded-(--radius) ${
        horizontalSizeClass() === "regular" ? "min-h-8" : "min-h-9"
      } ${focusRingClass} ${props.class ?? ""}`}
      trackClass={`h-5 w-9 shrink-0 flex-row items-center rounded-full border border-border-strong bg-input p-0.5 ${motionClasses.color} checked:border-primary checked:bg-primary disabled:opacity-50`}
      thumbClass="size-4 rounded-full bg-primary-foreground transition-transform duration-150 motion-reduce:transition-none checked:translate-x-4"
      thumbStyle={{ boxShadow: subtleShadow() }}
    >
      <If when={props.label !== undefined || props.description !== undefined}>
        <View class="min-w-0 flex-1 gap-0.5">
          <If when={props.label !== undefined}>
            <Text class="text-[12px] font-medium leading-4 text-foreground">{props.label}</Text>
          </If>
          <If when={props.description !== undefined}>
            <Text class={textClasses.secondary}>{props.description}</Text>
          </If>
        </View>
      </If>
    </BaseSwitch>
  );
}
