import { split, Text, View } from "nsh";
import { motionClasses } from "../theme";

export type BadgeTone = "neutral" | "primary" | "danger" | "success" | "warning" | "outline";

export interface BadgeProps {
  label: string;
  tone?: BadgeTone;
  dot?: boolean;
  class?: string;
}

const surfaceToneClasses: Record<BadgeTone, string> = {
  neutral: "border-border-subtle bg-secondary",
  primary: "border-primary-border bg-primary-soft",
  danger: "border-danger-border bg-danger-soft",
  success: "border-success-border bg-success-soft",
  warning: "border-warning-border bg-warning-soft",
  outline: "border-border bg-background",
};

const textToneClasses: Record<BadgeTone, string> = {
  neutral: "text-muted-foreground",
  primary: "text-primary",
  danger: "text-danger-foreground",
  success: "text-success-foreground",
  warning: "text-warning-foreground",
  outline: "text-foreground",
};

const dotToneClasses: Record<BadgeTone, string> = {
  neutral: "bg-muted-foreground",
  primary: "bg-primary",
  danger: "bg-danger",
  success: "bg-success",
  warning: "bg-warning",
  outline: "bg-foreground",
};

/** Compact Linear-style status tag with crisp machined hairline border. */
export function Badge(props: BadgeProps) {
  const [own] = split(props, ["label", "tone", "dot", "class"]);
  const tone = () => own.tone ?? "neutral";
  return (
    <View class={`w-fit flex-row items-center gap-1.5 rounded-(--radius) border px-1.5 py-0.5 ${motionClasses.color} ${surfaceToneClasses[tone()]} ${own.class ?? ""}`}>
      {own.dot ? <View class={`size-1.5 rounded-full ${dotToneClasses[tone()]}`} /> : null}
      <Text class={`text-[10.5px] font-medium leading-3.5 ${textToneClasses[tone()]}`}>{own.label}</Text>
    </View>
  );
}
