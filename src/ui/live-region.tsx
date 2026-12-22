import { effect, signal, split, Text, View } from "nsh";
import type { JSX, TextProps, ViewProps } from "nsh";

export type StatusPoliteness = "polite" | "assertive";
export type StatusRole = "status" | "alert";

/**
 * Maps live-region politeness to the corresponding ARIA role:
 * - `"polite"` -> `"status"` (WCAG 2.2 SC 4.1.3 / ARIA22)
 * - `"assertive"` -> `"alert"` (WCAG 2.2 SC 4.1.3 / ARIA19)
 */
export function resolveStatusRole(politeness: StatusPoliteness = "polite"): StatusRole {
  return politeness === "assertive" ? "alert" : "status";
}

export interface StatusAnnouncer {
  /** Reactive getter returning the current deduplicated/debounced text. */
  readonly value: () => string;
  /** Feed a new candidate message; duplicates are ignored and rapid updates can be debounced. */
  update(next: string | undefined, options?: { immediate?: boolean }): void;
  /** Cancel any pending debounce timer. */
  dispose(): void;
}

/**
 * Deduplicates consecutive identical status messages and optionally debounces
 * rapid updates so assistive technologies do not queue stale announcements.
 */
export function createStatusAnnouncer(options?: {
  debounceMs?: number;
  initial?: string;
}): StatusAnnouncer {
  const debounceMs = Math.max(0, options?.debounceMs ?? 0);
  const current = signal(options?.initial ?? "");
  let lastCommitted = options?.initial ?? "";
  let pendingText: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const clearPending = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    pendingText = undefined;
  };

  const commit = (text: string) => {
    if (text === lastCommitted) return;
    lastCommitted = text;
    current.set(text);
  };

  return {
    value: () => current(),
    update(next: string | undefined, updateOptions?: { immediate?: boolean }) {
      const normalized = next ?? "";
      const immediate = updateOptions?.immediate === true || debounceMs <= 0 || normalized.length === 0;
      if (immediate) {
        clearPending();
        commit(normalized);
        return;
      }
      if (normalized === lastCommitted && timer === undefined) return;
      if (normalized === pendingText) return;
      if (timer !== undefined) clearTimeout(timer);
      pendingText = normalized;
      timer = setTimeout(() => {
        timer = undefined;
        const toCommit = pendingText ?? "";
        pendingText = undefined;
        commit(toCommit);
      }, debounceMs);
    },
    dispose() {
      clearPending();
    },
  };
}

/**
 * Resolves the outer live-region container class, adding `sr-only` when
 * `visuallyHidden` is enabled so the persistent `role="status"` / `role="alert"`
 * node remains mounted for assistive technologies while clipped visually.
 */
export function resolveStatusContainerClass(
  visuallyHidden?: boolean,
  extraClass?: string,
): string | undefined {
  const trimmed = extraClass?.trim() ?? "";
  if (visuallyHidden) {
    return trimmed.length > 0 ? `sr-only ${trimmed}` : "sr-only";
  }
  return trimmed.length > 0 ? trimmed : undefined;
}

export interface StatusMessageProps extends Omit<ViewProps, "role" | "children"> {
  /** Live-region politeness: `"polite"` (`role="status"`) or `"assertive"` (`role="alert"`). */
  politeness?: StatusPoliteness;
  /**
   * Controls whether inner content is rendered while keeping the outer live
   * container persistently mounted in the DOM. Defaults to `true` when `children`
   * are provided, or `Boolean(message)` when `message` is provided.
   */
  when?: boolean;
  /** Simple text status message rendered inside `<Text>`. */
  message?: string;
  /** Optional debounce window (ms) for rapid `message` updates. */
  debounceMs?: number;
  /** Visually clips the outer live-region container (`sr-only`) while keeping it mounted for screen readers. */
  visuallyHidden?: boolean;
  /** Class applied to the `<Text>` element when rendering `message`. */
  textClass?: string;
  /** Style applied to the `<Text>` element when rendering `message`. */
  textStyle?: TextProps["style"];
  /** Custom inner content toggled inside the persistent live container. */
  children?: JSX.Element;
}

/**
 * Shared accessible live-region primitive built on NSH `View` and `Text`.
 * Always keeps its outer `role="status"` or `role="alert"` container mounted
 * in the DOM while toggling inner content so screen readers reliably announce
 * updates on first appearance without moving keyboard focus.
 */
export function StatusMessage(props: StatusMessageProps) {
  const [own, rest] = split(props, [
    "politeness",
    "when",
    "message",
    "debounceMs",
    "visuallyHidden",
    "class",
    "textClass",
    "textStyle",
    "children",
  ]);

  const announcer = createStatusAnnouncer({
    debounceMs: own.debounceMs,
    initial: own.message ?? "",
  });

  effect(() => {
    if (own.message === undefined) {
      announcer.update("", { immediate: true });
    } else {
      announcer.update(own.message);
    }
    return () => announcer.dispose();
  });

  const hasCustomChildren = () => own.children !== undefined;
  const isVisible = () => {
    if (own.when !== undefined) return own.when;
    if (hasCustomChildren()) return true;
    return announcer.value().length > 0;
  };
  const containerClass = () => resolveStatusContainerClass(own.visuallyHidden, own.class);

  return (
    <View {...rest} class={containerClass()} role={resolveStatusRole(own.politeness)}>
      <If when={isVisible()}>
        {hasCustomChildren()
          ? own.children
          : (
            <Text class={own.textClass} style={own.textStyle}>
              {announcer.value()}
            </Text>
          )}
      </If>
    </View>
  );
}
