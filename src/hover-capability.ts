export const HOVER_CAPABILITY_QUERY = "(hover: hover) and (pointer: fine)";

export interface HoverMediaQueryListEventLike {
  readonly matches?: boolean;
}

export interface HoverMediaQueryListLike {
  readonly matches: boolean;
  addEventListener?: (type: "change", listener: (event: HoverMediaQueryListEventLike) => void) => void;
  removeEventListener?: (type: "change", listener: (event: HoverMediaQueryListEventLike) => void) => void;
  addListener?: (listener: (event: HoverMediaQueryListEventLike) => void) => void;
  removeListener?: (listener: (event: HoverMediaQueryListEventLike) => void) => void;
}

export interface HoverPointerEventLike {
  readonly pointerType?: string;
}

export interface HoverWindowLike {
  matchMedia?: (query: string) => HoverMediaQueryListLike | undefined;
  addEventListener?: (
    type: string,
    listener: (event: HoverPointerEventLike) => void,
    options?: { passive?: boolean },
  ) => void;
  removeEventListener?: (
    type: string,
    listener: (event: HoverPointerEventLike) => void,
  ) => void;
}

/**
 * Safely detects initial fine-pointer hover capability.
 * Defaults to `false` when `window.matchMedia` is unavailable (non-DOM / unit tests)
 * so secondary controls remain visible and accessible rather than trapped behind hover.
 */
export function readInitialHoverCapability(win?: HoverWindowLike): boolean {
  if (typeof win?.matchMedia !== "function") return false;
  try {
    const mql = win.matchMedia(HOVER_CAPABILITY_QUERY);
    return mql?.matches === true;
  } catch {
    return false;
  }
}

/**
 * Maps a DOM PointerEvent `pointerType` to a hover capability update for hybrid devices.
 * Returns `undefined` when the pointer type does not imply a definite hover capability change.
 */
export function resolveHoverCapabilityFromPointerType(pointerType: string | undefined): boolean | undefined {
  if (pointerType === "touch") return false;
  if (pointerType === "mouse") return true;
  return undefined;
}

/**
 * Subscribes to `(hover: hover) and (pointer: fine)` media query changes and
 * `pointerdown` / `pointermove` events so hybrid touch+mouse devices transition
 * within a single interaction. Returns a cleanup function.
 */
export function bindHoverCapability(
  win: HoverWindowLike | undefined,
  onChange: (canHover: boolean) => void,
): () => void {
  if (!win) return () => {};
  const cleanups: (() => void)[] = [];

  if (typeof win.matchMedia === "function") {
    try {
      const mql = win.matchMedia(HOVER_CAPABILITY_QUERY);
      if (mql) {
        const onMediaChange = (event?: HoverMediaQueryListEventLike) => {
          const next = typeof event?.matches === "boolean" ? event.matches : mql.matches === true;
          onChange(next);
        };
        if (typeof mql.addEventListener === "function") {
          mql.addEventListener("change", onMediaChange);
          cleanups.push(() => mql.removeEventListener?.("change", onMediaChange));
        } else if (typeof mql.addListener === "function") {
          mql.addListener(onMediaChange);
          cleanups.push(() => mql.removeListener?.(onMediaChange));
        }
      }
    } catch {
      // Ignore matchMedia failures in restricted host environments.
    }
  }

  if (typeof win.addEventListener === "function") {
    const onPointer = (event: HoverPointerEventLike) => {
      const next = resolveHoverCapabilityFromPointerType(event?.pointerType);
      if (next !== undefined) onChange(next);
    };
    win.addEventListener("pointerdown", onPointer, { passive: true });
    win.addEventListener("pointermove", onPointer, { passive: true });
    cleanups.push(() => {
      win.removeEventListener?.("pointerdown", onPointer);
      win.removeEventListener?.("pointermove", onPointer);
    });
  }

  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
