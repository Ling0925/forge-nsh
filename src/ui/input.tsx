import { split, View } from "nsh";
import type { JSX, ViewProps } from "nsh";
import { Input as BaseInput, type InputProps } from "nsh/base";
import {
  buildInputClass,
  buildSearchInputContainerClass,
  buildSearchInputFieldClass,
} from "./focus";
import { Icon, type IconSize } from "./icon";

export interface UiInputProps extends InputProps {
  invalid?: boolean;
  /** Use an inset focus-visible outline (`-outline-offset-2`) inside overflow-hidden containers. */
  insetFocus?: boolean;
}

/** Shared bordered text input with solid 2px focus-visible outline by default. */
export function Input(props: UiInputProps) {
  const [own, rest] = split(props, ["invalid", "readonly", "insetFocus", "class"]);
  return (
    <BaseInput
      {...rest}
      readonly={own.readonly}
      class={buildInputClass({
        invalid: own.invalid,
        readonly: own.readonly,
        insetFocus: own.insetFocus,
        extraClass: own.class,
      })}
    />
  );
}

export interface SearchInputProps extends InputProps {
  /** Leading search icon size (defaults to `"xs"`). */
  iconSize?: IconSize;
  /** Render the outer composite search row with the default `border border-input` boundary. */
  bordered?: boolean;
  /** Use an inset focus-within outline (`-outline-offset-2`) to prevent clipping inside overflow-hidden containers. */
  insetFocus?: boolean;
  /** Optional testID applied to the outer composite search row wrapper (e.g. `combobox.inputHostId`). */
  testID?: string;
  /** Additional classes for the outer composite search row wrapper. */
  containerClass?: string;
  /** Optional inline styles for the outer composite search row wrapper (e.g. `subtleShadow()`). */
  containerStyle?: ViewProps["style"];
  /** Additional classes for the inner transparent `Input`. */
  inputClass?: string;
  /** Optional trailing controls (e.g. clear button, match counter, close button). */
  trailing?: JSX.Element;
  children?: JSX.Element;
}

/** Composite search row with leading icon, transparent inner input, optional trailing controls, and outer focus-within ring. */
export function SearchInput(props: SearchInputProps) {
  const [own, rest] = split(props, [
    "iconSize",
    "bordered",
    "insetFocus",
    "testID",
    "containerClass",
    "containerStyle",
    "inputClass",
    "class",
    "trailing",
    "children",
  ]);
  const fieldClass = () => [own.inputClass, own.class].filter(Boolean).join(" ");
  return (
    <View
      testID={own.testID}
      class={buildSearchInputContainerClass({
        bordered: own.bordered,
        insetFocus: own.insetFocus,
        extraClass: own.containerClass,
      })}
      style={own.containerStyle}
    >
      <Icon name="search" size={own.iconSize ?? "xs"} tone="muted" />
      <BaseInput
        {...rest}
        class={buildSearchInputFieldClass(fieldClass())}
      />
      {own.trailing}
      {own.children}
    </View>
  );
}
