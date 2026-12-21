let nextAriaId = 0;

/** Generates a deterministic unique ID for linking ARIA controls and panels. */
export function createAriaId(prefix: string): string {
  nextAriaId += 1;
  return `nsh-${prefix}-${nextAriaId}`;
}

/** Resets the ARIA ID counter (intended for deterministic unit tests). */
export function resetAriaIdCounterForTests(): void {
  nextAriaId = 0;
}

export interface AriaElementLike {
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
}

export interface AriaDocumentLike {
  querySelector(selector: string): AriaElementLike | null;
}

interface AriaWindowLike {
  document?: AriaDocumentLike;
  parent?: AriaWindowLike;
}

export interface AriaSyncAttributes {
  readonly id?: string;
  readonly "aria-expanded"?: boolean;
  readonly "aria-pressed"?: boolean;
  readonly "aria-controls"?: string;
  readonly "aria-labelledby"?: string;
}

function resolveAriaDocument(explicitDoc?: AriaDocumentLike | null): AriaDocumentLike | null {
  if (explicitDoc !== undefined) return explicitDoc;
  const globals = globalThis as unknown as { window?: AriaWindowLike; document?: AriaDocumentLike };
  const webWindow = globals.window;
  return webWindow?.parent?.document ?? webWindow?.document ?? globals.document ?? null;
}

/**
 * Synchronizes web DOM ARIA attributes (`id`, `aria-expanded`, `aria-pressed`,
 * `aria-controls`, `aria-labelledby`) onto an NSH element identified by `testID`.
 * Safely no-ops when running outside a DOM environment or before mount.
 */
export function syncAriaAttributes(
  testId: string | undefined,
  attrs: AriaSyncAttributes,
  doc?: AriaDocumentLike | null,
): boolean {
  if (!testId) return false;
  const targetDoc = resolveAriaDocument(doc);
  if (!targetDoc) return false;
  const element = targetDoc.querySelector(`[data-testid="${testId}"]`);
  if (!element) return false;

  if (attrs.id !== undefined) {
    element.setAttribute("id", attrs.id);
  }
  if (attrs["aria-expanded"] !== undefined) {
    element.setAttribute("aria-expanded", attrs["aria-expanded"] ? "true" : "false");
  }
  if (attrs["aria-pressed"] !== undefined) {
    element.setAttribute("aria-pressed", attrs["aria-pressed"] ? "true" : "false");
  }
  if (attrs["aria-controls"] !== undefined) {
    element.setAttribute("aria-controls", attrs["aria-controls"]);
  }
  if (attrs["aria-labelledby"] !== undefined) {
    element.setAttribute("aria-labelledby", attrs["aria-labelledby"]);
  }
  return true;
}

export type TabOrientation = "horizontal" | "vertical";

export interface TabNavigationItem {
  readonly id: string;
  readonly disabled?: boolean;
}

export interface ResolveTabKeyOptions {
  readonly key: string;
  readonly orientation: TabOrientation;
  readonly currentIndex: number;
  readonly items: readonly TabNavigationItem[];
  readonly isComposing?: boolean;
  readonly keyCode?: number;
}

function findEnabledIndex(
  items: readonly TabNavigationItem[],
  startIndex: number,
  step: 1 | -1,
): number | null {
  const len = items.length;
  if (len === 0) return null;
  for (let offset = 0; offset < len; offset += 1) {
    const idx = ((startIndex + step * offset) % len + len) % len;
    if (!items[idx]?.disabled) return idx;
  }
  return null;
}

/**
 * Resolves the target tab index for WCAG APG tablist keyboard navigation:
 * - Horizontal: `ArrowRight` / `ArrowLeft`
 * - Vertical: `ArrowDown` / `ArrowUp`
 * - Both orientations: `Home` (first enabled) and `End` (last enabled)
 * Wraps at boundaries, skips disabled tabs, and ignores IME composition events.
 */
export function resolveTabKeyIndex(options: ResolveTabKeyOptions): number | null {
  if (options.isComposing === true || options.keyCode === 229) {
    return null;
  }
  const { key, orientation, currentIndex, items } = options;
  const len = items.length;
  if (len === 0) return null;

  const normalizedKey = key.toLowerCase();
  const nextKey = orientation === "vertical" ? "arrowdown" : "arrowright";
  const prevKey = orientation === "vertical" ? "arrowup" : "arrowleft";

  if (normalizedKey === "home") {
    return findEnabledIndex(items, 0, 1);
  }
  if (normalizedKey === "end") {
    return findEnabledIndex(items, len - 1, -1);
  }
  if (normalizedKey === nextKey) {
    const start = currentIndex < 0 ? 0 : (currentIndex + 1) % len;
    return findEnabledIndex(items, start, 1);
  }
  if (normalizedKey === prevKey) {
    const start = currentIndex < 0 ? len - 1 : (currentIndex - 1 + len) % len;
    return findEnabledIndex(items, start, -1);
  }
  return null;
}

export type SplitPaneSide = "primary" | "secondary";

/**
 * Resolves the next focused split terminal pane side for keyboard pane switching.
 */
export function resolveSplitPaneFocusSide(
  current: SplitPaneSide,
  direction: "toggle" | "primary" | "secondary",
): SplitPaneSide {
  if (direction === "primary") return "primary";
  if (direction === "secondary") return "secondary";
  return current === "primary" ? "secondary" : "primary";
}
