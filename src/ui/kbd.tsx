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
      class={`shrink-0 items-center justify-center rounded-(--radius-sm) border border-border bg-surface-raised px-1.5 py-0.5 ${props.class ?? ""}`}
      style={{ boxShadow: subtleShadow() }}
    >
      <Text class="font-mono text-[10px] font-medium leading-3 text-muted-foreground">
        {props.children}
      </Text>
    </View>
  );
}
