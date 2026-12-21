import { effect, horizontalSizeClass, split, Text, View } from "nsh";
import type { JSX } from "nsh";
import { Input, type InputProps } from "nsh/base";
import { focusRingClass, motionClasses } from "../theme";
import {
  buildFormInputAriaProps,
  createFormFieldIds,
  createFormInputTestId,
  type FormFieldIds,
  syncFormFieldDomAttributes,
  syncFormInputDomAttributes,
} from "./form-field-aria";

export {
  buildFormInputAriaProps,
  createFormFieldIds,
  createFormInputTestId,
  type FormFieldIds,
  syncFormFieldDomAttributes,
  syncFormInputDomAttributes,
} from "./form-field-aria";

export type FormFieldDensity = "default" | "compact";

export interface FormFieldContext extends FormFieldIds {
  readonly label: string;
  readonly error: () => string | undefined;
  readonly invalid: () => boolean;
  readonly required: () => boolean;
  readonly describedBy: () => string | undefined;
}

export interface FormFieldProps {
  /** Optional explicit base ID for deterministic label (`${id}-label`) and error (`${id}-error`) IDs. */
  id?: string;
  /** Persistent visible field label (WCAG 2.2 SC 3.3.2 / G131). */
  label: string;
  /** Inline validation error message announced via `role="alert"` and linked via `aria-describedby`. */
  error?: string;
  /** Displays a non-color-only required indicator (`* 必填`) and sets `aria-required="true"`. */
  required?: boolean;
  /** Visual density: `"default"` (13px label) for settings forms, `"compact"` (12px label) for inline review forms. */
  density?: FormFieldDensity;
  /** Optional trailing action rendered adjacent to the label (e.g. a directory browse button). */
  headerAction?: JSX.Element;
  class?: string;
  children?: JSX.Element | ((field: FormFieldContext) => JSX.Element);
}

export interface FormInputProps extends InputProps {
  /** Marks the input invalid visually (`border-danger`) and programmatically (`aria-invalid="true"`). */
  invalid?: boolean;
  /** Marks the input required programmatically (`aria-required="true"`). */
  required?: boolean;
  /** Visual density: `"default"` for settings forms, `"compact"` for inline review forms. */
  size?: FormFieldDensity;
  /** Explicit `aria-labelledby` ID reference. */
  labelledBy?: string;
  /** Explicit `aria-describedby` ID reference. */
  describedBy?: string;
  /** Optional explicit testID for DOM ARIA synchronization. */
  testID?: string;
}

/**
 * Shared accessible text input wrapping `nsh/base` `Input`.
 *
 * Passes `aria-invalid`, `aria-required`, `aria-labelledby`, and `aria-describedby`
 * via forwarded props and mirrors them onto the rendered web DOM element via `testID`
 * so WCAG 2.2 SC 3.3.1 (ARIA21) and SC 1.3.1 (ARIA1/ARIA16) remain enforced even if
 * `nsh/base` `Input` omits standard HTML ARIA prop forwarding at runtime.
 */
export function FormInput(props: FormInputProps) {
  const [own, rest] = split(props, [
    "invalid",
    "required",
    "readonly",
    "size",
    "labelledBy",
    "describedBy",
    "testID",
    "class",
  ]);

  const inputTestId = createFormInputTestId("form-input", own.testID);

  effect(() => {
    const state = {
      invalid: own.invalid === true,
      required: own.required === true,
      labelledBy: own.labelledBy,
      describedBy: own.describedBy,
    };
    const timer = setTimeout(() => {
      syncFormInputDomAttributes(inputTestId, state);
    }, 0);
    return () => clearTimeout(timer);
  });

  const ariaProps = () =>
    buildFormInputAriaProps({
      testID: inputTestId,
      invalid: own.invalid,
      required: own.required,
      labelledBy: own.labelledBy,
      describedBy: own.describedBy,
    }) as Partial<InputProps>;

  const sizeClass = () => {
    if (own.size === "compact") {
      return "w-full rounded-(--radius) border px-2.5 py-1.5 text-[12px] leading-4 caret-foreground placeholder:text-dim-foreground selection:bg-selection";
    }
    return `${
      horizontalSizeClass() === "regular" ? "min-h-8" : "min-h-9"
    } w-full rounded-(--radius) border px-3 py-1.5 text-[13px] leading-5 caret-foreground placeholder:text-dim-foreground selection:bg-selection`;
  };

  return (
    <Input
      {...rest}
      {...ariaProps()}
      readonly={own.readonly}
      class={`${sizeClass()} ${
        own.readonly
          ? "border-border-subtle bg-control-disabled text-control-disabled-foreground"
          : `${own.invalid ? "border-danger" : "border-input"} bg-background text-foreground`
      } ${motionClasses.color} ${focusRingClass} ${own.class ?? ""}`}
    />
  );
}

/**
 * Shared accessible form-field wrapper providing a persistent visible label,
 * optional non-color-only required indicator, deterministic label/error IDs,
 * programmatic `aria-labelledby`/`aria-describedby`/`aria-invalid` linking,
 * and `role="alert"` error fallback (WCAG 2.2 SC 1.3.1, 3.3.1, 3.3.2).
 */
export function FormField(props: FormFieldProps) {
  const ids = createFormFieldIds("form-field", props.id);
  const hasError = () => typeof props.error === "string" && props.error.trim().length > 0;
  const isCompact = () => props.density === "compact";

  const context: FormFieldContext = {
    ...ids,
    label: props.label,
    error: () => props.error,
    invalid: hasError,
    required: () => props.required === true,
    describedBy: () => (hasError() ? ids.errorId : undefined),
  };

  effect(() => {
    const state = {
      hasError: hasError(),
      required: props.required === true,
    };
    const timer = setTimeout(() => {
      syncFormFieldDomAttributes(ids, state);
    }, 0);
    return () => clearTimeout(timer);
  });

  return (
    <View
      testID={ids.fieldId}
      class={`min-w-0 ${isCompact() ? "gap-1" : "gap-1.5"} ${props.class ?? ""}`}
      role="group"
    >
      <View class={props.headerAction !== undefined ? "flex-row items-center justify-between gap-2" : "flex-row items-center gap-1.5"}>
        <View class="flex-row items-center gap-1.5">
          <Text
            testID={ids.labelId}
            class={
              isCompact()
                ? "text-[12px] font-medium leading-4 text-foreground"
                : "text-[13px] font-medium leading-5 text-foreground"
            }
          >
            {props.label}
          </Text>
          <If when={props.required === true}>
            <Text
              class="text-[12px] font-medium leading-4 text-muted-foreground"
              accessibilityLabel="必填"
            >
              * 必填
            </Text>
          </If>
        </View>
        <If when={props.headerAction !== undefined}>
          {props.headerAction}
        </If>
      </View>
      {typeof props.children === "function" ? props.children(context) : props.children}
      <If when={hasError()}>
        <Text
          testID={ids.errorId}
          class="text-[12px] leading-4 text-danger-foreground"
          role="alert"
        >
          {props.error}
        </Text>
      </If>
    </View>
  );
}
