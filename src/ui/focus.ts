/** Structural interface satisfied by NSH ViewRef, InputRef, and testable focus mocks. */
export interface FocusableRef {
  focus(): void;
}

export type FocusFallback = (() => FocusableRef | null | undefined | void) | FocusableRef | null | undefined;

export type FocusScope =
  | "command-palette"
  | "quick-open"
  | "shortcuts"
  | "new-thread"
  | "project"
  | "workspace-browser"
  | "rename-thread"
  | "pending-board"
  | "sidebar-drawer"
  | "inspector-drawer"
  | "settings"
  | (string & {});

/** Returns true when a keyboard event occurred during active IME composition. */
export function isImeComposingEvent(event: unknown): boolean {
  if (!event || typeof event !== "object") return false;
  const candidate = event as { isComposing?: boolean; keyCode?: number };
  return candidate.isComposing === true || candidate.keyCode === 229;
}

function invokeFocus(target: FocusableRef | null | undefined): boolean {
  if (!target || typeof target.focus !== "function") return false;
  try {
    target.focus();
    return true;
  } catch {
    return false;
  }
}

function invokeFallback(fallback: FocusFallback): boolean {
  if (!fallback) return false;
  if (typeof fallback === "function") {
    const resolved = fallback();
    if (resolved && typeof resolved.focus === "function") {
      return invokeFocus(resolved);
    }
    return true;
  }
  return invokeFocus(fallback);
}

/**
 * Schedules focus placement in a microtask so newly mounted NSH views/inputs
 * receive focus after layout/mount completes.
 */
export function scheduleFocus(
  getTarget: () => FocusableRef | null | undefined,
  options?: {
    readonly fallback?: FocusFallback;
    readonly shouldFocus?: () => boolean;
  },
): void {
  queueMicrotask(() => {
    if (options?.shouldFocus && !options.shouldFocus()) return;
    if (invokeFocus(getTarget())) return;
    invokeFallback(options?.fallback);
  });
}

/**
 * Restores focus to a captured trigger ref (or fallback landmark) in a microtask,
 * following the Forge NSH focus restoration pattern.
 */
export function restoreFocus(
  target?: FocusableRef | null,
  fallback?: FocusFallback,
  options?: {
    readonly shouldRestore?: () => boolean;
  },
): void {
  queueMicrotask(() => {
    if (options?.shouldRestore && !options.shouldRestore()) return;
    if (invokeFocus(target)) return;
    invokeFallback(fallback);
  });
}

export interface FocusReturnController {
  capture(ref?: FocusableRef | null): void;
  restore(overrideFallback?: FocusFallback, options?: { readonly shouldRestore?: () => boolean }): void;
  peek(): FocusableRef | undefined;
  clear(): void;
}

/** Creates a local focus-return controller for an overlay or inline confirmation. */
export function createFocusReturnController(options?: {
  readonly fallback?: FocusFallback;
}): FocusReturnController {
  let captured: FocusableRef | undefined;
  return {
    capture(ref) {
      captured = ref ?? undefined;
    },
    restore(overrideFallback, restoreOptions) {
      const target = captured;
      captured = undefined;
      restoreFocus(target, overrideFallback ?? options?.fallback, restoreOptions);
    },
    peek() {
      return captured;
    },
    clear() {
      captured = undefined;
    },
  };
}

// ---------------------------------------------------------------------------
// Overlay stack (ensures only the topmost overlay handles Escape first)
// ---------------------------------------------------------------------------

const overlayStack: string[] = [];
let overlaySeq = 0;

/** Allocates a unique identifier for an overlay instance. */
export function createOverlayId(prefix: string): string {
  overlaySeq += 1;
  return `${prefix}:${overlaySeq}`;
}

/** Pushes an overlay onto the top of the active stack (moving it to top if already present). */
export function pushOverlay(id: string): void {
  const existing = overlayStack.indexOf(id);
  if (existing !== -1) overlayStack.splice(existing, 1);
  overlayStack.push(id);
}

/** Removes an overlay from the active stack. */
export function removeOverlay(id: string): void {
  const index = overlayStack.indexOf(id);
  if (index !== -1) overlayStack.splice(index, 1);
}

/** Returns true when `id` is the topmost active overlay. */
export function isTopOverlay(id: string): boolean {
  return overlayStack.length > 0 && overlayStack[overlayStack.length - 1] === id;
}

/** Returns the ID of the topmost active overlay, or undefined when none are open. */
export function getTopOverlayId(): string | undefined {
  return overlayStack.length > 0 ? overlayStack[overlayStack.length - 1] : undefined;
}

/** Returns true when any overlay (modal, drawer, menu, or inline confirm) is currently open. */
export function hasOpenOverlay(): boolean {
  return overlayStack.length > 0;
}

/** Resets overlay stack state (intended for unit tests). */
export function resetOverlayStackForTests(): void {
  overlayStack.length = 0;
}

// ---------------------------------------------------------------------------
// Scoped focus target & return registry (for modals, drawers, and remounting views)
// ---------------------------------------------------------------------------

const registeredTargets = new Map<FocusScope, FocusableRef>();
const registeredFallbacks = new Map<FocusScope, FocusableRef>();
const capturedReturns = new Map<FocusScope, FocusableRef>();
const pendingReturns = new Set<FocusScope>();

/**
 * Registers a persistent landmark or trigger control ref for a focus scope
 * (e.g., sidebar/inspector toggle buttons in CenterHeader, or Settings trigger in Sidebar).
 * If a deferred focus return is pending for this scope (e.g., after Workbench remounts
 * when closing SettingsScreen), focus is immediately scheduled onto the newly mounted ref.
 */
export function registerFocusTarget(
  scope: FocusScope,
  ref: FocusableRef | null | undefined,
  options?: { readonly fallback?: boolean },
): void {
  const map = options?.fallback ? registeredFallbacks : registeredTargets;
  if (ref) {
    map.set(scope, ref);
    if (pendingReturns.has(scope) && (!options?.fallback || !registeredTargets.has(scope))) {
      pendingReturns.delete(scope);
      restoreFocus(ref, undefined, { shouldRestore: () => !hasOpenOverlay() });
    }
  } else {
    map.delete(scope);
  }
}

/** Captures the invoking trigger control before opening a scoped modal or view. */
export function captureFocusReturn(scope: FocusScope, ref?: FocusableRef | null): void {
  if (ref) {
    capturedReturns.set(scope, ref);
  }
}

/** Resolves the best available return target for a scope (captured trigger -> registered target -> registered fallback). */
export function resolveFocusReturnTarget(scope: FocusScope): FocusableRef | undefined {
  return capturedReturns.get(scope) ?? registeredTargets.get(scope) ?? registeredFallbacks.get(scope);
}

/**
 * Consumes and restores focus for a scope via `queueMicrotask`.
 * Returns true if a target or fallback was scheduled.
 */
export function restoreScopedFocus(
  scope: FocusScope,
  fallback?: FocusFallback,
  options?: { readonly shouldRestore?: () => boolean },
): void {
  const target = capturedReturns.get(scope) ?? registeredTargets.get(scope) ?? registeredFallbacks.get(scope);
  capturedReturns.delete(scope);
  restoreFocus(target, fallback, options);
}

/**
 * Marks a scope as awaiting focus restoration after a view swap/remount
 * (e.g. closing SettingsScreen and remounting Workbench).
 * If a target is already registered, restores it immediately; otherwise
 * focuses the target as soon as it registers on remount, falling back if needed.
 */
export function requestPendingFocusReturn(scope: FocusScope, fallback?: FocusFallback): void {
  pendingReturns.add(scope);
  queueMicrotask(() => {
    if (!pendingReturns.has(scope)) return;
    const target = registeredTargets.get(scope) ?? registeredFallbacks.get(scope);
    if (target) {
      pendingReturns.delete(scope);
      if (!hasOpenOverlay()) invokeFocus(target);
      return;
    }
    if (fallback && !hasOpenOverlay()) {
      pendingReturns.delete(scope);
      invokeFallback(fallback);
    }
  });
}

/** Clears all focus registry state (intended for unit tests). */
export function clearFocusRegistryForTests(): void {
  registeredTargets.clear();
  registeredFallbacks.clear();
  capturedReturns.clear();
  pendingReturns.clear();
}

export interface OverlayControllerOptions {
  readonly prefix: string;
  readonly isOpen: () => boolean;
  readonly onClose: () => void;
  readonly onEscape?: () => boolean | void;
  readonly getInitialFocus?: () => FocusableRef | null | undefined;
  readonly getReturnFocus?: () => FocusableRef | null | undefined;
  readonly getFocusScope?: () => FocusScope | undefined;
  readonly getFallbackFocus?: () => FocusFallback;
  readonly bindEscape: (handler: () => void) => () => void;
}

export interface OverlayController {
  readonly overlayId: string;
  handleEscape(): void;
  /** Synchronizes overlay stack, Escape binding, initial focus, and trigger focus return. */
  sync(isOpen: boolean): (() => void) | void;
}

/**
 * Shared overlay lifecycle controller used by `ModalDialog` and `ModalDrawer`.
 * Manages overlay stack membership, topmost Escape precedence, initial focus
 * placement on open, and trigger/scope/fallback focus restoration on close.
 */
export function createOverlayController(options: OverlayControllerOptions): OverlayController {
  const overlayId = createOverlayId(options.prefix);
  let wasOpen = false;

  const handleEscape = () => {
    if (!options.isOpen() || !isTopOverlay(overlayId)) return;
    if (options.onEscape?.() === true) return;
    options.onClose();
  };

  const restoreTriggerFocus = () => {
    const shouldRestore = () => !hasOpenOverlay();
    const fallback = options.getFallbackFocus?.();
    const explicit = options.getReturnFocus?.();
    if (explicit) {
      restoreFocus(explicit, fallback, { shouldRestore });
      return;
    }
    const scope = options.getFocusScope?.();
    if (scope) {
      restoreScopedFocus(scope, fallback, { shouldRestore });
      return;
    }
    restoreFocus(undefined, fallback, { shouldRestore });
  };

  const sync = (isOpen: boolean): (() => void) | void => {
    if (!isOpen) {
      if (wasOpen) {
        wasOpen = false;
        restoreTriggerFocus();
      }
      return;
    }
    wasOpen = true;
    pushOverlay(overlayId);
    const unbindEscape = options.bindEscape(handleEscape);
    if (options.getInitialFocus) {
      scheduleFocus(() => options.getInitialFocus?.(), {
        shouldFocus: () => options.isOpen() && isTopOverlay(overlayId),
      });
    }
    return () => {
      unbindEscape();
      removeOverlay(overlayId);
    };
  };

  return { overlayId, handleEscape, sync };
}

// ---------------------------------------------------------------------------
// Web document language & programmatic landmark focus helpers (WCAG 3.1.1 / 2.4.1)
// ---------------------------------------------------------------------------

interface DomElementLike {
  tabIndex?: number;
  getAttribute?(name: string): string | null;
  setAttribute?(name: string, value: string): void;
  focus?(options?: { preventScroll?: boolean }): void;
}

interface DomDocumentLike {
  documentElement?: { lang: string } | null;
  querySelector?(selector: string): DomElementLike | null;
}

interface DomWindowLike {
  document?: DomDocumentLike;
  parent?: DomWindowLike;
}

interface DomGlobalsLike {
  window?: DomWindowLike;
  document?: DomDocumentLike;
}

function collectReachableDocuments(globals: DomGlobalsLike | undefined): DomDocumentLike[] {
  if (!globals) return [];
  const docs: DomDocumentLike[] = [];
  const add = (doc: DomDocumentLike | undefined | null) => {
    if (doc && !docs.includes(doc)) docs.push(doc);
  };
  const win = globals.window;
  if (win) {
    try {
      add(win.parent?.document);
    } catch {
      // Ignore cross-origin parent frame access errors.
    }
    try {
      add(win.document);
    } catch {
      // Ignore restricted window document access.
    }
  }
  add(globals.document);
  return docs;
}

/**
 * Sets `document.documentElement.lang` on all reachable same-origin documents
 * (covering both direct web mounts and iframe-hosted NSH web shells) to satisfy
 * WCAG 2.2 SC 3.1.1 / H57. Safely no-ops in non-DOM/native runtimes.
 */
export function applyDocumentLanguage(
  lang = "zh-CN",
  globals: DomGlobalsLike | undefined = typeof globalThis !== "undefined" ? (globalThis as unknown as DomGlobalsLike) : undefined,
): boolean {
  let applied = false;
  for (const doc of collectReachableDocuments(globals)) {
    if (doc.documentElement) {
      doc.documentElement.lang = lang;
      applied = true;
    }
  }
  return applied;
}

/**
 * Moves programmatic focus to a landmark container (such as `role="main"`).
 * On web runtimes, ensures `tabindex="-1"` on the resolved DOM element so screen
 * readers announce the jump target reliably without adding the container to the
 * natural Tab order; falls back to the NSH `ViewRef` when DOM lookup is unavailable.
 */
export function focusLandmarkTarget(
  ref?: FocusableRef | null,
  testId?: string,
  globals: DomGlobalsLike | undefined = typeof globalThis !== "undefined" ? (globalThis as unknown as DomGlobalsLike) : undefined,
): boolean {
  const selectors = testId ? [`[data-testid="${testId}"]`, '[role="main"]'] : ['[role="main"]'];
  for (const doc of collectReachableDocuments(globals)) {
    if (typeof doc.querySelector !== "function") continue;
    for (const selector of selectors) {
      const el = doc.querySelector(selector);
      if (!el || typeof el.focus !== "function") continue;
      if (typeof el.getAttribute === "function" && el.getAttribute("tabindex") === null && typeof el.setAttribute === "function") {
        el.setAttribute("tabindex", "-1");
      } else if (typeof el.tabIndex === "number" && el.tabIndex < -1) {
        el.tabIndex = -1;
      }
      try {
        el.focus();
        return true;
      } catch {
        // Fall through to ViewRef fallback.
      }
    }
  }
  return invokeFocus(ref);
}


