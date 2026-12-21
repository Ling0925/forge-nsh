import { Progress } from "nsh/base";

export type ProgressTone = "primary" | "success" | "warning" | "danger";

export interface ProgressBarProps {
  value: number;
  tone?: ProgressTone;
  size?: "xs" | "sm";
  accessibilityLabel: string;
  class?: string;
}

const indicatorToneClass: Record<ProgressTone, string> = {
  primary: "bg-primary",
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
};

/** Accessible progress bar built on `nsh/base`'s native `Progress` primitive. */
export function ProgressBar(props: ProgressBarProps) {
  const tone = () => props.tone ?? "primary";
  const heightClass = () => ((props.size ?? "xs") === "xs" ? "h-1.5" : "h-2");
  const label = () => props.accessibilityLabel.trim() || "进度";
  return (
    <Progress
      value={Math.max(0, Math.min(100, props.value))}
      accessibilityLabel={label()}
      class={props.class ?? "w-full"}
      trackClass={`${heightClass()} w-full overflow-hidden rounded-full border border-border bg-surface-inset`}
      indicatorClass={`h-full rounded-full transition-all duration-200 motion-reduce:transition-none ${indicatorToneClass[tone()]}`}
    />
  );
}
