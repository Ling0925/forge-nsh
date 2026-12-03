import { View } from "nsh";

export interface SeparatorProps {
  orientation?: "horizontal" | "vertical";
  class?: string;
}

/** Hairline semantic divider. */
export function Separator(props: SeparatorProps) {
  const vertical = () => props.orientation === "vertical";
  return (
    <View
      class={vertical()
        ? `h-full w-px shrink-0 bg-border-subtle ${props.class ?? ""}`
        : `h-px w-full shrink-0 bg-border-subtle ${props.class ?? ""}`}
    />
  );
}
