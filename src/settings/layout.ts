export interface SourceCardLayoutState {
  readonly isRegular: boolean;
  readonly hoverCapable: boolean;
}

export interface SourceCardLayout {
  readonly inlineActions: boolean;
  readonly revealOnHover: boolean;
  readonly rowClass: string;
  readonly summaryButtonClass: string;
  readonly actionsClass: string;
}

export interface FixedWidthStyle {
  readonly width: number;
  readonly maxWidth: "100%";
}

export interface ProviderEditorLayout {
  readonly cardPaddingClass: "p-6" | "p-4";
  readonly fieldRowClass: string;
  readonly primaryFieldClass: string;
  readonly regionFieldClass: string | undefined;
  readonly regionFieldStyle: FixedWidthStyle | undefined;
  readonly protocolFieldClass: string | undefined;
  readonly protocolFieldStyle: FixedWidthStyle | undefined;
}

export interface HerdrCommandRowLayout {
  readonly rowClass: string;
  readonly inputClass: string;
  readonly buttonClass: string;
}

/**
 * Computes `SourceCard` layout classes.
 * Regular hover-capable viewports keep the inline hover-reveal action row;
 * compact or non-hover viewports stack actions below the full-width provider summary.
 */
export function resolveSourceCardLayout(state: SourceCardLayoutState): SourceCardLayout {
  const inlineActions = state.isRegular && state.hoverCapable;
  if (inlineActions) {
    return {
      inlineActions: true,
      revealOnHover: true,
      rowClass: "flex-row items-center justify-between gap-3",
      summaryButtonClass:
        "min-w-0 flex-1 items-start justify-start px-0 py-0 text-left enabled:hover:bg-transparent",
      actionsClass: "shrink-0 flex-row items-center gap-1.5",
    };
  }
  return {
    inlineActions: false,
    revealOnHover: false,
    rowClass: "flex-col gap-2.5",
    summaryButtonClass:
      "w-full min-w-0 items-start justify-start px-0 py-0 text-left enabled:hover:bg-transparent",
    actionsClass: "flex-row flex-wrap items-center gap-1.5",
  };
}

/**
 * Computes `ProviderEditor` card padding and responsive selector sizing.
 * Preserves `p-6` and fixed 220px/240px selectors on regular viewports,
 * switching to `p-4` and `w-full` stacked rows on compact viewports.
 */
export function resolveProviderEditorLayout(isRegular: boolean): ProviderEditorLayout {
  if (isRegular) {
    return {
      cardPaddingClass: "p-6",
      fieldRowClass: "flex-row flex-wrap gap-3",
      primaryFieldClass: "min-w-[180px] flex-1",
      regionFieldClass: undefined,
      regionFieldStyle: { width: 220, maxWidth: "100%" },
      protocolFieldClass: undefined,
      protocolFieldStyle: { width: 240, maxWidth: "100%" },
    };
  }
  return {
    cardPaddingClass: "p-4",
    fieldRowClass: "flex-col gap-3",
    primaryFieldClass: "w-full min-w-0",
    regionFieldClass: "w-full",
    regionFieldStyle: undefined,
    protocolFieldClass: "w-full",
    protocolFieldStyle: undefined,
  };
}

/**
 * Computes the Herdr command input + launch button row layout in `IntegrationsSettings`.
 */
export function resolveHerdrCommandRowLayout(isRegular: boolean): HerdrCommandRowLayout {
  if (isRegular) {
    return {
      rowClass: "flex-row items-center gap-2",
      inputClass: "min-w-0 flex-1 font-mono",
      buttonClass: "shrink-0",
    };
  }
  return {
    rowClass: "flex-col items-stretch gap-2",
    inputClass: "w-full min-w-0 font-mono",
    buttonClass: "w-full shrink-0",
  };
}
