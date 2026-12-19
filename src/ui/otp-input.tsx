import { OtpInput } from "nsh/base";
import { ARIA_LABELS } from "../copy";
import { motionClasses } from "../theme";

export interface OtpCodeInputProps {
  value: string;
  length?: number;
  groups?: number;
  disabled?: boolean;
  accessibilityLabel?: string;
  onChange: (value: string) => void;
  onComplete?: (value: string) => void;
}

/**
 * shadcn-style segmented OTP / pairing code input backed by `nsh/base`'s
 * native `OtpInput` primitive (default 3 + 3 cells for 6-digit pairing codes).
 */
export function OtpCodeInput(props: OtpCodeInputProps) {
  return (
    <OtpInput
      length={props.length ?? 6}
      groups={props.groups ?? 2}
      value={props.value}
      disabled={props.disabled}
      accessibilityLabel={props.accessibilityLabel ?? ARIA_LABELS.otpCodeInput}
      class="w-full flex-row items-center justify-center gap-3"
      groupClass="flex-row items-center gap-1.5"
      cellClass={`h-11 w-10 items-center justify-center rounded-(--radius-lg) border border-input bg-surface-inset font-mono text-[18px] font-semibold leading-6 text-foreground tabular-nums ${motionClasses.color} hover:border-border-strong data-filled:border-primary data-filled:bg-primary-soft/50 focus:border-primary focus:outline-2 focus:outline-ring focus:outline-offset-2 disabled:opacity-50`}
      caretClass="h-5 w-0.5 rounded-full bg-primary"
      onChange={(event) => props.onChange(event.value)}
      onComplete={(event) => props.onComplete?.(event.value)}
    />
  );
}
