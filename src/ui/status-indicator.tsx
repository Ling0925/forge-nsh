import { split, Text, View } from "nsh";
import {
  resolveStatusIndicatorLabel,
  STATUS_INDICATOR_SPECS,
  type StatusIndicatorShape,
  type StatusIndicatorState,
} from "./a11y-primitives";

export type { StatusIndicatorShape, StatusIndicatorState };
export { resolveStatusIndicatorLabel, STATUS_INDICATOR_SPECS };

export type StatusIndicatorSize = "badge" | "sm" | "md";

export interface StatusIndicatorProps {
  state: StatusIndicatorState;
  size?: StatusIndicatorSize;
  /** Optional localized accessible label override; defaults to `attentionLabelZh` / status copy. */
  label?: string;
  /** When true, renders the localized label text visibly beside the shape. */
  showLabel?: boolean;
  class?: string;
}

const FRAME_CLASSES: Record<StatusIndicatorSize, string> = {
  badge: "size-2.5",
  sm: "size-3",
  md: "size-3.5",
};

const LABEL_TONE_CLASSES: Record<StatusIndicatorState, string> = {
  blocked: "text-danger-foreground",
  working: "text-accent-text",
  done: "text-foreground",
  completed: "text-muted-foreground",
  pending: "text-muted-foreground",
  idle: "text-muted-foreground",
  dirty: "text-accent-text",
};

function renderShape(state: StatusIndicatorState, size: StatusIndicatorSize) {
  const isBadge = size === "badge";
  const isMd = size === "md";

  switch (state) {
    case "blocked":
      return (
        <View
          class={`items-center justify-center rounded-[2px] bg-danger ${
            isBadge ? "size-2" : isMd ? "size-3.5" : "size-3"
          }`}
        >
          <If when={!isBadge}>
            <Text
              accessibilityLabel=""
              class="font-mono text-[9px] font-bold leading-none text-destructive-foreground"
            >
              !
            </Text>
          </If>
        </View>
      );

    case "working":
      return (
        <View
          class={`items-center justify-center rounded-full border border-primary animate-pulse motion-reduce:animate-none ${
            isBadge ? "size-2.5" : isMd ? "size-3.5" : "size-3"
          }`}
        >
          <View class={`rounded-full bg-primary ${isBadge ? "size-1" : "size-1.5"}`} />
        </View>
      );

    case "done":
      return (
        <View
          class={`rounded-full bg-foreground ${
            isBadge ? "size-2" : isMd ? "size-2.5" : "size-2"
          }`}
        />
      );

    case "completed":
      return (
        <View
          class={`items-center justify-center rounded-full border border-foreground/70 bg-surface-soft ${
            isBadge ? "size-2.5" : isMd ? "size-3.5" : "size-3"
          }`}
        >
          <Text
            accessibilityLabel=""
            class="font-mono text-[9px] font-bold leading-none text-foreground"
          >
            ✓
          </Text>
        </View>
      );

    case "pending":
      return (
        <View
          class={`rounded-full border-[1.5px] border-muted-foreground/65 bg-transparent ${
            isBadge ? "size-2" : isMd ? "size-2.5" : "size-2.5"
          }`}
        />
      );

    case "idle":
      return (
        <View
          class={`rounded-full bg-muted-foreground/50 ${
            isBadge ? "h-[2px] w-2" : isMd ? "h-[2px] w-2.5" : "h-[2px] w-2"
          }`}
        />
      );

    case "dirty":
      return (
        <View
          class={`rotate-45 rounded-[1px] bg-primary ${
            isBadge ? "size-1.5" : isMd ? "size-2" : "size-2"
          }`}
        />
      );
  }
}

/**
 * Shared accessible status indicator (WCAG 2.2 SC 1.4.1 / G14 / G182).
 * Pairs monochrome theme tokens with a distinct geometric shape/glyph per state
 * and exposes localized status text to assistive technology.
 */
export function StatusIndicator(props: StatusIndicatorProps) {
  const [own] = split(props, ["state", "size", "label", "showLabel", "class"]);
  const size = (): StatusIndicatorSize => own.size ?? "sm";
  const resolvedLabel = () => resolveStatusIndicatorLabel(own.state, own.label);

  return (
    <View
      accessibilityLabel={resolvedLabel()}
      class={`shrink-0 flex-row items-center gap-1 ${own.class ?? ""}`}
    >
      <View class={`shrink-0 items-center justify-center ${FRAME_CLASSES[size()]}`}>
        {renderShape(own.state, size())}
      </View>
      <If when={own.showLabel === true}>
        <Text class={`text-[12px] font-medium leading-4 ${LABEL_TONE_CLASSES[own.state]}`}>
          {resolvedLabel()}
        </Text>
      </If>
    </View>
  );
}
