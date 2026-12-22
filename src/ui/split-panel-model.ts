/**
 * Pure TypeScript resize calculation, boundary clamping, preset sizing,
 * handle positioning, and localized zh-CN copy/announcement helpers for
 * `SplitPanelGroup` (zero `nsh` runtime imports so Node 22 unit tests can
 * exercise all behavior directly).
 */
import type { SplitPanelAxis, SplitPanelTone } from "./focus";

export type { SplitPanelAxis, SplitPanelTone };

export type SplitSizeUnit = "px" | "percent";
export type SplitTargetSide = "leading" | "trailing";
export type SplitPresetKey = "compact" | "balanced" | "wide";
export type SplitHandleEdge = "left" | "right" | "top" | "bottom";
export type SplitPopoverPlacement = "left" | "right" | "top" | "bottom";

export const DEFAULT_SPLIT_STEP_PX = 32;
export const DEFAULT_SPLIT_STEP_PERCENT = 10;
export const DEFAULT_FLEX_MIN_PERCENT = 20;
export const DEFAULT_FLEX_MAX_PERCENT = 80;
export const DEFAULT_FLEX_INITIAL_PERCENT = 50;

export const SPLIT_PANEL_COPY = {
  shrink: "缩小",
  expand: "扩大",
  reset: "重置",
  close: "关闭",
  popoverTitleHorizontal: "调整分栏宽度",
  popoverTitleVertical: "调整分栏高度",
  popoverTitleRatio: "调整分栏比例",
  presets: {
    compact: "紧凑",
    balanced: "均衡",
    wide: "宽敞",
  },
} as const;

export interface SplitPanelDescriptor {
  readonly index: number;
  readonly fixed: boolean;
  readonly visible?: boolean;
  readonly size?: number;
  readonly defaultSize?: number;
  readonly minSize?: number;
  readonly maxSize?: number;
  readonly controlled?: boolean;
  readonly label?: string;
}

export interface SplitHandleDescriptor {
  readonly id: string;
  readonly handleIndex: number;
  readonly leadingPanelIndex: number;
  readonly trailingPanelIndex: number;
  readonly targetPanelIndex: number;
  readonly targetSide: SplitTargetSide;
  readonly unit: SplitSizeUnit;
  readonly currentSize: number;
  readonly defaultSize: number;
  readonly minSize: number;
  readonly maxSize: number;
  readonly step: number;
  readonly controlled: boolean;
  readonly targetPanelLabel?: string;
}

export interface SplitPresetOption {
  readonly key: SplitPresetKey;
  readonly label: string;
  readonly size: number;
}

export interface SplitResizeActionState {
  readonly currentSize: number;
  readonly minSize: number;
  readonly maxSize: number;
  readonly defaultSize: number;
  readonly unit: SplitSizeUnit;
  readonly canShrink: boolean;
  readonly canExpand: boolean;
  readonly canReset: boolean;
  readonly shrinkSize: number;
  readonly expandSize: number;
  readonly resetSize: number;
  readonly presets: readonly SplitPresetOption[];
  readonly activePreset: SplitPresetKey | null;
}

export interface SplitHandlePosition {
  readonly edge: SplitHandleEdge;
  readonly offset: number;
  readonly unit: SplitSizeUnit;
}

export interface ResolveActiveHandlesOptions {
  readonly localSizes?: Readonly<Record<number, number>>;
  readonly defaultSizes?: Readonly<Record<number, number>>;
  readonly containerSize?: number;
  readonly stepPx?: number;
  readonly stepPercent?: number;
}

/**
 * Clamps a numeric size to `[minSize, maxSize]` and rounds to the nearest integer.
 * Safely handles non-finite inputs and inverted bounds.
 */
export function clampSplitSize(size: number, minSize: number, maxSize: number): number {
  const lo = Number.isFinite(minSize) ? Math.round(minSize) : 0;
  const rawHi = Number.isFinite(maxSize) ? Math.round(maxSize) : lo;
  const hi = Math.max(lo, rawHi);
  if (!Number.isFinite(size)) return lo;
  return Math.max(lo, Math.min(hi, Math.round(size)));
}

function resolveFlexPercentBounds(
  leading: SplitPanelDescriptor,
  trailing: SplitPanelDescriptor,
  containerSize: number | undefined,
): { minSize: number; maxSize: number } {
  if (typeof containerSize === "number" && Number.isFinite(containerSize) && containerSize > 0) {
    const leadingMinPx = typeof leading.minSize === "number" && Number.isFinite(leading.minSize)
      ? Math.max(0, leading.minSize)
      : 0;
    const trailingMinPx = typeof trailing.minSize === "number" && Number.isFinite(trailing.minSize)
      ? Math.max(0, trailing.minSize)
      : 0;
    const minFromPx = Math.ceil((leadingMinPx / containerSize) * 100);
    const maxFromPx = Math.floor(((containerSize - trailingMinPx) / containerSize) * 100);
    if (maxFromPx > minFromPx) {
      return {
        minSize: Math.max(10, Math.min(45, Math.max(DEFAULT_FLEX_MIN_PERCENT, minFromPx))),
        maxSize: Math.min(90, Math.max(55, Math.min(DEFAULT_FLEX_MAX_PERCENT, maxFromPx))),
      };
    }
  }
  return {
    minSize: DEFAULT_FLEX_MIN_PERCENT,
    maxSize: DEFAULT_FLEX_MAX_PERCENT,
  };
}

function resolveFixedBounds(
  target: SplitPanelDescriptor,
  other: SplitPanelDescriptor,
  containerSize: number | undefined,
  fallbackSize: number,
): { minSize: number; maxSize: number } {
  const minSize = typeof target.minSize === "number" && Number.isFinite(target.minSize)
    ? Math.max(0, Math.round(target.minSize))
    : Math.max(80, Math.round(fallbackSize * 0.5));

  let maxSize: number;
  if (typeof target.maxSize === "number" && Number.isFinite(target.maxSize)) {
    maxSize = Math.round(target.maxSize);
  } else if (typeof containerSize === "number" && Number.isFinite(containerSize) && containerSize > 0) {
    const otherMin = typeof other.minSize === "number" && Number.isFinite(other.minSize)
      ? Math.max(0, Math.round(other.minSize))
      : 120;
    maxSize = Math.max(minSize, Math.round(containerSize - otherMin));
  } else {
    maxSize = Math.max(minSize, Math.round(fallbackSize * 2));
  }

  return { minSize, maxSize: Math.max(minSize, maxSize) };
}

/**
 * Resolves all active splitter handles between adjacent visible panels.
 * Handles both controlled fixed panels (e.g. `App.tsx`), uncontrolled fixed panels
 * (e.g. `FilesTab.tsx`), and uncontrolled flexible panel pairs (e.g. `TerminalDock.tsx`).
 */
export function resolveActiveHandles(
  panels: readonly SplitPanelDescriptor[],
  options: ResolveActiveHandlesOptions = {},
): SplitHandleDescriptor[] {
  const visiblePanels = panels.filter((panel) => panel.visible !== false);
  if (visiblePanels.length < 2) return [];

  const localSizes = options.localSizes ?? {};
  const defaultSizes = options.defaultSizes ?? {};
  const stepPx = typeof options.stepPx === "number" && options.stepPx > 0
    ? Math.round(options.stepPx)
    : DEFAULT_SPLIT_STEP_PX;
  const stepPercent = typeof options.stepPercent === "number" && options.stepPercent > 0
    ? Math.round(options.stepPercent)
    : DEFAULT_SPLIT_STEP_PERCENT;

  const handles: SplitHandleDescriptor[] = [];

  for (let i = 0; i < visiblePanels.length - 1; i += 1) {
    const leading = visiblePanels[i]!;
    const trailing = visiblePanels[i + 1]!;

    if (leading.fixed || trailing.fixed) {
      const targetSide: SplitTargetSide = leading.fixed ? "leading" : "trailing";
      const target = targetSide === "leading" ? leading : trailing;
      const other = targetSide === "leading" ? trailing : leading;
      const controlled = target.controlled === true;

      const rawDefault = target.defaultSize
        ?? defaultSizes[target.index]
        ?? target.size
        ?? target.minSize
        ?? 240;
      const { minSize, maxSize } = resolveFixedBounds(target, other, options.containerSize, rawDefault);
      const defaultSize = clampSplitSize(rawDefault, minSize, maxSize);
      const rawCurrent = controlled
        ? (target.size ?? defaultSize)
        : (localSizes[target.index] ?? target.size ?? defaultSize);
      const currentSize = clampSplitSize(rawCurrent, minSize, maxSize);

      handles.push({
        id: `handle-${leading.index}-${trailing.index}`,
        handleIndex: i,
        leadingPanelIndex: leading.index,
        trailingPanelIndex: trailing.index,
        targetPanelIndex: target.index,
        targetSide,
        unit: "px",
        currentSize,
        defaultSize,
        minSize,
        maxSize,
        step: stepPx,
        controlled,
        targetPanelLabel: target.label,
      });
    } else {
      const { minSize, maxSize } = resolveFlexPercentBounds(leading, trailing, options.containerSize);
      const defaultSize = clampSplitSize(
        leading.defaultSize ?? defaultSizes[leading.index] ?? DEFAULT_FLEX_INITIAL_PERCENT,
        minSize,
        maxSize,
      );
      const rawCurrent = localSizes[leading.index] ?? leading.size ?? defaultSize;
      const currentSize = clampSplitSize(rawCurrent, minSize, maxSize);

      handles.push({
        id: `handle-${leading.index}-${trailing.index}`,
        handleIndex: i,
        leadingPanelIndex: leading.index,
        trailingPanelIndex: trailing.index,
        targetPanelIndex: leading.index,
        targetSide: "leading",
        unit: "percent",
        currentSize,
        defaultSize,
        minSize,
        maxSize,
        step: stepPercent,
        controlled: leading.controlled === true,
        targetPanelLabel: leading.label,
      });
    }
  }

  return handles;
}

/**
 * Computes Shrink/Expand/Reset target sizes, boundary disabled flags, and
 * three clamped proportion presets (`compact`, `balanced`, `wide`) for a handle.
 */
export function computeSplitActionState(handle: SplitHandleDescriptor): SplitResizeActionState {
  const currentSize = clampSplitSize(handle.currentSize, handle.minSize, handle.maxSize);
  const defaultSize = clampSplitSize(handle.defaultSize, handle.minSize, handle.maxSize);
  const shrinkSize = clampSplitSize(currentSize - handle.step, handle.minSize, handle.maxSize);
  const expandSize = clampSplitSize(currentSize + handle.step, handle.minSize, handle.maxSize);

  const range = Math.max(0, handle.maxSize - handle.minSize);
  const compactSize = handle.unit === "percent"
    ? clampSplitSize(30, handle.minSize, handle.maxSize)
    : clampSplitSize(Math.round(handle.minSize + range * 0.15), handle.minSize, handle.maxSize);
  const balancedSize = handle.unit === "percent"
    ? clampSplitSize(50, handle.minSize, handle.maxSize)
    : clampSplitSize(Math.round(handle.minSize + range * 0.5), handle.minSize, handle.maxSize);
  const wideSize = handle.unit === "percent"
    ? clampSplitSize(70, handle.minSize, handle.maxSize)
    : clampSplitSize(Math.round(handle.minSize + range * 0.85), handle.minSize, handle.maxSize);

  const presets: readonly SplitPresetOption[] = [
    { key: "compact", label: SPLIT_PANEL_COPY.presets.compact, size: compactSize },
    { key: "balanced", label: SPLIT_PANEL_COPY.presets.balanced, size: balancedSize },
    { key: "wide", label: SPLIT_PANEL_COPY.presets.wide, size: wideSize },
  ];

  let activePreset: SplitPresetKey | null = null;
  let bestDelta = Infinity;
  for (const preset of presets) {
    const delta = Math.abs(currentSize - preset.size);
    if (delta <= 2 && delta < bestDelta) {
      bestDelta = delta;
      activePreset = preset.key;
    }
  }

  return {
    currentSize,
    minSize: handle.minSize,
    maxSize: handle.maxSize,
    defaultSize,
    unit: handle.unit,
    canShrink: currentSize > handle.minSize,
    canExpand: currentSize < handle.maxSize,
    canReset: currentSize !== defaultSize,
    shrinkSize,
    expandSize,
    resetSize: defaultSize,
    presets,
    activePreset,
  };
}

/** Computes the synchronized overlay edge and offset for a handle's trigger button. */
export function computeSplitHandlePosition(
  handle: SplitHandleDescriptor,
  axis: SplitPanelAxis,
): SplitHandlePosition {
  if (axis === "vertical") {
    return {
      edge: handle.targetSide === "trailing" ? "bottom" : "top",
      offset: handle.currentSize,
      unit: handle.unit,
    };
  }
  return {
    edge: handle.targetSide === "trailing" ? "right" : "left",
    offset: handle.currentSize,
    unit: handle.unit,
  };
}

/** Chooses popover placement away from the nearest viewport edge. */
export function computeSplitPopoverPlacement(
  handle: SplitHandleDescriptor,
  axis: SplitPanelAxis,
): SplitPopoverPlacement {
  if (axis === "vertical") {
    return handle.targetSide === "trailing" ? "top" : "bottom";
  }
  return handle.targetSide === "trailing" ? "left" : "right";
}

/** Formats a panel size or ratio for display and announcements. */
export function formatSplitSizeValue(size: number, unit: SplitSizeUnit): string {
  const rounded = Math.round(size);
  if (unit === "percent") {
    return `${rounded}% / ${100 - rounded}%`;
  }
  return `${rounded}px`;
}

/** Formats a localized `zh-CN` accessible label for a splitter handle trigger button. */
export function formatSplitHandleLabel(
  handle: SplitHandleDescriptor,
  axis: SplitPanelAxis,
  totalHandles: number,
): string {
  const dimension = handle.unit === "percent" ? "比例" : axis === "vertical" ? "高度" : "宽度";
  if (handle.targetPanelLabel) {
    return `调整${handle.targetPanelLabel}${dimension}`;
  }
  if (totalHandles > 1) {
    if (axis === "vertical") {
      return handle.targetSide === "trailing" ? `调整下方面板${dimension}` : `调整上方面板${dimension}`;
    }
    return handle.targetSide === "trailing" ? `调整右侧面板${dimension}` : `调整左侧面板${dimension}`;
  }
  if (handle.unit === "percent") {
    return SPLIT_PANEL_COPY.popoverTitleRatio;
  }
  return axis === "vertical"
    ? SPLIT_PANEL_COPY.popoverTitleVertical
    : SPLIT_PANEL_COPY.popoverTitleHorizontal;
}

/** Formats a localized `zh-CN` accessible label for Shrink / Expand / Reset buttons. */
export function formatSplitActionLabel(
  action: "shrink" | "expand" | "reset",
  axis: SplitPanelAxis,
  unit: SplitSizeUnit,
): string {
  const dimension = unit === "percent" ? "比例" : axis === "vertical" ? "高度" : "宽度";
  if (action === "shrink") return `缩小面板${dimension}`;
  if (action === "expand") return `扩大面板${dimension}`;
  return `重置面板${dimension}`;
}

/** Formats a polite `zh-CN` live-region announcement after resizing a pane. */
export function formatSplitResizeAnnouncement(
  handle: SplitHandleDescriptor,
  nextSize: number,
  axis: SplitPanelAxis,
  totalHandles: number,
): string {
  const clamped = clampSplitSize(nextSize, handle.minSize, handle.maxSize);
  const valueText = formatSplitSizeValue(clamped, handle.unit);
  const subject = formatSplitHandleLabel(handle, axis, totalHandles).replace(/^调整/, "");
  return `${subject}已调整为 ${valueText}`;
}
