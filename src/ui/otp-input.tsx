import { effect, horizontalSizeClass, View } from "nsh";
import { OtpInput } from "nsh/base";
import { ARIA_LABELS } from "../copy";
import { focusRingClass, motionClasses } from "../theme";
import {
  buildFormInputAriaProps,
  createFormInputTestId,
  syncFormInputDomAttributes,
} from "./form-field-aria";

export interface OtpCodeInputProps {
  value: string;
  length?: number;
  groups?: number;
  disabled?: boolean;
  autoFocus?: boolean;
  /** Marks the OTP input invalid visually (`border-danger`) and programmatically (`aria-invalid="true"`). */
  invalid?: boolean;
  /** Explicit `aria-describedby` ID reference (e.g. pairing error alert node). */
  describedBy?: string;
  /** Optional explicit testID for DOM ARIA synchronization. */
  testID?: string;
  accessibilityLabel?: string;
  onChange: (value: string) => void;
  onComplete?: (value: string) => void;
}

/**
 * shadcn-style segmented OTP / pairing code input backed by `nsh/base`'s
 * native `OtpInput` primitive (default 3 + 3 cells for 6-digit pairing codes).
 * Mirrors `aria-invalid` and `aria-describedby` onto rendered web DOM controls
 * via `syncFormInputDomAttributes` so WCAG 2.2 SC 3.3.1 (ARIA21) and SC 1.3.1 (ARIA1)
 * remain enforced across all segmented cells.
 */
export function OtpCodeInput(props: OtpCodeInputProps) {
  const isRegular = () => horizontalSizeClass() === "regular";
  const otpTestId = createFormInputTestId("otp-input", props.testID);

  effect(() => {
    const state = {
      invalid: props.invalid === true,
      describedBy: props.describedBy,
    };
    const timer = setTimeout(() => {
      syncFormInputDomAttributes(otpTestId, state);
    }, 0);
    return () => clearTimeout(timer);
  });

  const ariaProps = () =>
    buildFormInputAriaProps({
      invalid: props.invalid,
      describedBy: props.describedBy,
    }) as Record<string, string>;

  return (
    <View testID={otpTestId} class="w-full min-w-0">
      <OtpInput
        {...ariaProps()}
        length={props.length ?? 6}
        groups={props.groups ?? 2}
        value={props.value}
        disabled={props.disabled}
        autoFocus={props.autoFocus}
        accessibilityLabel={props.accessibilityLabel ?? ARIA_LABELS.otpCodeInput}
        class={`w-full min-w-0 flex-row items-center justify-center ${isRegular() ? "gap-3" : "gap-2"}`}
        groupClass="min-w-0 flex-1 max-w-[132px] flex-row items-center justify-center gap-1.5"
        cellClass={`h-11 min-w-0 flex-1 max-w-10 items-center justify-center rounded-(--radius-lg) border ${
          props.invalid ? "border-danger" : "border-input"
        } bg-surface-inset font-mono text-[18px] font-semibold leading-6 text-foreground tabular-nums ${motionClasses.color} ${focusRingClass} hover:border-border-strong data-filled:border-primary data-filled:bg-primary-soft/50 focus:border-primary disabled:opacity-50`}
        caretClass="h-5 w-0.5 rounded-full bg-primary"
        onChange={(event) => props.onChange(event.value)}
        onComplete={(event) => props.onComplete?.(event.value)}
      />
    </View>
  );
}
