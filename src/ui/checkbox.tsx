import { horizontalSizeClass, split, Text, View } from "nsh";
import type { JSX } from "nsh";
import { Checkbox as BaseCheckbox, type CheckboxProps } from "nsh/base";
import { focusRingClass, motionClasses } from "../theme";
import { Icon } from "./icon";

export interface UiCheckboxProps extends CheckboxProps {
  label?: string;
  children?: JSX.Element;
}

/** Styled checkbox using Reicon check glyph on a compact 4px grid. */
export function Checkbox(props: UiCheckboxProps) {
  const [own, rest] = split(props, ["label", "class", "children"]);
  const hasLabel = () => own.label !== undefined && own.label.length > 0;
  const hasContent = () => own.children !== undefined || hasLabel();
  return (
    <BaseCheckbox
      {...rest}
      accessibilityLabel={rest.accessibilityLabel ?? own.label}
      class={`flex-row items-center ${hasContent() ? "gap-2" : "justify-center"} rounded-(--radius) ${
        horizontalSizeClass() === "regular" ? "min-h-8" : "min-h-9"
      } ${motionClasses.color} ${focusRingClass} ${own.class ?? ""}`}
      indicatorClass="size-4 items-center justify-center rounded-[4px] border-[1.5px] border-muted-foreground bg-background hover:border-foreground checked:border-primary checked:bg-primary disabled:border-border-strong disabled:bg-control-disabled"
      indicator={(
        <If when={props.checked === true}>
          <Icon name="check" size="xs" tone="inverse" />
        </If>
      )}
    >
      {own.children ?? (
        hasLabel() ? (
          <View class="min-w-0 flex-1">
            <Text class="text-[12px] font-medium leading-4 text-foreground">{own.label}</Text>
          </View>
        ) : undefined
      )}
    </BaseCheckbox>
  );
}
