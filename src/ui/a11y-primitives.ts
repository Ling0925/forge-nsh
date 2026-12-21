import { attentionLabelZh, statusLabelZh } from "../copy";

/** Maximum duration (ms) for automatic ambient hero emblem motion (< 5000ms per WCAG 2.2 SC 2.2.2). */
export const EMBLEM_MOTION_LIMIT_MS = 4500;

interface DecorativeImageLike {
  setAttribute?(name: string, value: string): void;
}

interface DecorativeElementLike {
  setAttribute?(name: string, value: string): void;
  removeAttribute?(name: string): void;
  querySelectorAll?(selector: string): Iterable<DecorativeImageLike>;
}

interface MediaQueryListLike {
  readonly matches: boolean;
  addEventListener?(type: "change", listener: (event: { matches: boolean }) => void): void;
  removeEventListener?(type: "change", listener: (event: { matches: boolean }) => void): void;
  addListener?(listener: (event: { matches: boolean }) => void): void;
  removeListener?(listener: (event: { matches: boolean }) => void): void;
}

interface A11yDocumentLike {
  querySelector?(selector: string): DecorativeElementLike | null;
}

interface A11yWindowLike {
  document?: A11yDocumentLike;
  parent?: A11yWindowLike;
  matchMedia?(query: string): MediaQueryListLike;
}

export interface A11yGlobalsLike {
  window?: A11yWindowLike;
  document?: A11yDocumentLike;
  matchMedia?: (query: string) => MediaQueryListLike;
}

let nextDecorativeHostId = 0;

/** Generates a unique `data-testid` host identifier for decorative web nodes. */
export function createDecorativeHostId(prefix: string): string {
  nextDecorativeHostId += 1;
  return `nsh-decorative-${prefix}-${nextDecorativeHostId}`;
}

function collectDocuments(globals?: A11yGlobalsLike): A11yDocumentLike[] {
  const docs: A11yDocumentLike[] = [];
  const add = (doc: A11yDocumentLike | undefined) => {
    if (doc && !docs.includes(doc)) docs.push(doc);
  };
  if (!globals) return docs;
  const win = globals.window;
  if (win) {
    try {
      add(win.parent?.document);
    } catch {
      // Ignore cross-origin parent frame errors.
    }
    try {
      add(win.document);
    } catch {
      // Ignore restricted window document errors.
    }
  }
  add(globals.document);
  return docs;
}

function resolveReducedMotionQuery(globals?: A11yGlobalsLike): MediaQueryListLike | undefined {
  if (!globals) return undefined;
  const query = "(prefers-reduced-motion: reduce)";
  const win = globals.window;
  if (win) {
    try {
      if (typeof win.matchMedia === "function") {
        return win.matchMedia(query);
      }
    } catch {
      // Fall through to parent/global matchMedia.
    }
    try {
      if (typeof win.parent?.matchMedia === "function") {
        return win.parent.matchMedia(query);
      }
    } catch {
      // Ignore cross-origin parent frame access.
    }
  }
  if (typeof globals.matchMedia === "function") {
    try {
      return globals.matchMedia(query);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Synchronizes web decorative hiding (`aria-hidden="true"` and empty `alt=""`
 * on descendant `<img>` elements) for an NSH host identified by `testID`.
 * Safely no-ops on native runtimes or when the host is not yet mounted.
 */
export function applyDecorativeHidden(
  hostId: string,
  decorative: boolean,
  globals: A11yGlobalsLike | undefined = typeof globalThis !== "undefined"
    ? (globalThis as unknown as A11yGlobalsLike)
    : undefined,
): boolean {
  let updated = false;
  const selector = `[data-testid="${hostId}"]`;
  for (const doc of collectDocuments(globals)) {
    if (typeof doc.querySelector !== "function") continue;
    const host = doc.querySelector(selector);
    if (!host) continue;
    if (decorative) {
      host.setAttribute?.("aria-hidden", "true");
      if (typeof host.querySelectorAll === "function") {
        for (const img of host.querySelectorAll("img")) {
          img.setAttribute?.("alt", "");
          img.setAttribute?.("aria-hidden", "true");
        }
      }
    } else {
      host.removeAttribute?.("aria-hidden");
    }
    updated = true;
  }
  return updated;
}

/**
 * Returns `true` when the runtime prefers reduced motion (`prefers-reduced-motion: reduce`),
 * following WCAG 2.2 Technique C39.
 */
export function prefersReducedMotion(
  globals: A11yGlobalsLike | undefined = typeof globalThis !== "undefined"
    ? (globalThis as unknown as A11yGlobalsLike)
    : undefined,
): boolean {
  const mql = resolveReducedMotionQuery(globals);
  return mql?.matches === true;
}

/**
 * Subscribes to `prefers-reduced-motion: reduce` changes on web runtimes and
 * returns a cleanup callback. Safely no-ops on native runtimes.
 */
export function observeReducedMotion(
  onChange: (reduced: boolean) => void,
  globals: A11yGlobalsLike | undefined = typeof globalThis !== "undefined"
    ? (globalThis as unknown as A11yGlobalsLike)
    : undefined,
): () => void {
  const mql = resolveReducedMotionQuery(globals);
  if (!mql) return () => {};
  const handler = (event: { matches: boolean }) => {
    onChange(event.matches === true);
  };
  if (typeof mql.addEventListener === "function") {
    mql.addEventListener("change", handler);
    return () => {
      mql.removeEventListener?.("change", handler);
    };
  }
  if (typeof mql.addListener === "function") {
    mql.addListener(handler);
    return () => {
      mql.removeListener?.(handler);
    };
  }
  return () => {};
}

export type StatusIndicatorState =
  | "blocked"
  | "working"
  | "done"
  | "completed"
  | "pending"
  | "idle"
  | "dirty";

export type StatusIndicatorShape =
  | "square"
  | "ring"
  | "solid-circle"
  | "check"
  | "hollow-circle"
  | "dash"
  | "diamond";

export interface StatusIndicatorSpec {
  readonly shape: StatusIndicatorShape;
  readonly defaultLabel: string;
  readonly glyph?: string;
  readonly animatePulse?: boolean;
}

/**
 * Non-color visual encoding table for `StatusIndicator` (WCAG 2.2 SC 1.4.1 / G14 / G182).
 * Every state maps to a distinct geometric silhouette so deuteranopia, protanopia,
 * and grayscale views preserve full distinguishability.
 */
export const STATUS_INDICATOR_SPECS: Readonly<Record<StatusIndicatorState, StatusIndicatorSpec>> = {
  blocked: {
    shape: "square",
    defaultLabel: attentionLabelZh("blocked"),
    glyph: "!",
  },
  working: {
    shape: "ring",
    defaultLabel: attentionLabelZh("working"),
    animatePulse: true,
  },
  done: {
    shape: "solid-circle",
    defaultLabel: attentionLabelZh("done"),
  },
  completed: {
    shape: "check",
    defaultLabel: statusLabelZh("completed"),
    glyph: "✓",
  },
  pending: {
    shape: "hollow-circle",
    defaultLabel: "待开始",
  },
  idle: {
    shape: "dash",
    defaultLabel: attentionLabelZh("idle"),
  },
  dirty: {
    shape: "diamond",
    defaultLabel: "有变更",
  },
};

/** Returns the localized accessible text label for a `StatusIndicator` state. */
export function resolveStatusIndicatorLabel(
  state: StatusIndicatorState,
  customLabel?: string,
): string {
  const trimmed = customLabel?.trim();
  if (trimmed) return trimmed;
  return STATUS_INDICATOR_SPECS[state].defaultLabel;
}
