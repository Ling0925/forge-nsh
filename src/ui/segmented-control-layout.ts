export type SegmentedControlOverflow = "none" | "wrap" | "scroll";

export interface SegmentedControlLayoutOptions {
  readonly fullWidth?: boolean;
  readonly overflow?: SegmentedControlOverflow;
  readonly className?: string;
}

export interface SegmentedControlLayout {
  readonly wrapInScroll: boolean;
  readonly stretchItems: boolean;
  readonly groupClass: string;
}

const BASE_TRACK_CLASS =
  "flex-row items-center gap-1 rounded-(--radius) border border-border bg-surface-inset p-1";

/**
 * Resolves track and overflow layout classes for `SegmentedControl`.
 * Defaults to `"none"` (`w-fit`, non-wrapping) so existing callers keep their exact sizing.
 */
export function resolveSegmentedControlLayout(
  options: SegmentedControlLayoutOptions = {},
): SegmentedControlLayout {
  const overflow = options.overflow ?? "none";
  const extraClass = options.className?.trim() ?? "";

  if (overflow === "scroll") {
    return {
      wrapInScroll: true,
      stretchItems: false,
      groupClass: `w-fit ${BASE_TRACK_CLASS}${extraClass ? ` ${extraClass}` : ""}`,
    };
  }

  if (overflow === "wrap") {
    const widthClass = options.fullWidth ? "w-full" : "w-fit max-w-full";
    return {
      wrapInScroll: false,
      stretchItems: Boolean(options.fullWidth),
      groupClass: `${widthClass} flex-wrap ${BASE_TRACK_CLASS}${extraClass ? ` ${extraClass}` : ""}`,
    };
  }

  const widthClass = options.fullWidth ? "w-full" : "w-fit";
  return {
    wrapInScroll: false,
    stretchItems: Boolean(options.fullWidth),
    groupClass: `${widthClass} ${BASE_TRACK_CLASS}${extraClass ? ` ${extraClass}` : ""}`,
  };
}
