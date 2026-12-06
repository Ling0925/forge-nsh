import { Text, View } from "nsh";
import { subtleShadow } from "../theme";

export interface KbdProps {
  children: string;
  class?: string;
}

/** Crisp Linear-style machined keyboard shortcut keycap. */
export function Kbd(props: KbdProps) {
  return (
    <View
      class={`shrink-0 items-center justify-center rounded-(--radius-sm) border border-border bg-surface-soft px-1.5 py-0.5 ${props.class ?? ""}`}
      style={{ boxShadow: subtleShadow() }}
    >
      <Text class="font-mono text-[12px] font-medium leading-4 text-muted-foreground tabular-nums">
        {props.children}
      </Text>
    </View>
  );
}
