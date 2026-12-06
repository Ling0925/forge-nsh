import { split, Text, View } from "nsh";
import { motionClasses } from "../theme";

export type BadgeTone = "neutral" | "primary" | "danger" | "success" | "warning" | "outline";

export interface BadgeProps {
  label: string;
  tone?: BadgeTone;
  dot?: boolean;
  class?: string;
}

/** 严格收敛为中性灰阶 + 主强调色 + 极少危险色，禁止多色杂乱标签。 */
const surfaceToneClasses: Record<BadgeTone, string> = {
  neutral: "border-transparent bg-secondary",
  primary: "border-primary-border bg-primary-soft",
  danger: "border-danger-border bg-danger-soft",
  success: "border-transparent bg-secondary",
  warning: "border-primary-border bg-primary-soft",
  outline: "border-border bg-background",
};

const textToneClasses: Record<BadgeTone, string> = {
  neutral: "text-muted-foreground",
  primary: "text-accent-text",
  danger: "text-danger-foreground",
  success: "text-foreground",
  warning: "text-accent-text",
  outline: "text-foreground",
};

const dotToneClasses: Record<BadgeTone, string> = {
  neutral: "bg-muted-foreground",
  primary: "bg-primary",
  danger: "bg-danger",
  success: "bg-foreground",
  warning: "bg-primary",
  outline: "bg-foreground",
};

export function Badge(props: BadgeProps) {
  const [own] = split(props, ["label", "tone", "dot", "class"]);
  const tone = () => own.tone ?? "neutral";
  return (
    <View class={`w-fit flex-row items-center gap-1.5 rounded-(--radius) border px-2 py-0.5 ${motionClasses.color} ${surfaceToneClasses[tone()]} ${own.class ?? ""}`}>
      {own.dot ? <View class={`size-1.5 rounded-full ${dotToneClasses[tone()]}`} /> : null}
      <Text class={`text-[12px] font-medium leading-4 tabular-nums ${textToneClasses[tone()]}`}>{own.label}</Text>
    </View>
  );
}
