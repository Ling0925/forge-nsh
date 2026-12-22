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

let focusGeneration = 0;

/** Returns the current monotonic focus-generation counter. */
export function getFocusGeneration(): number {
  return focusGeneration;
}

/**
 * Claims focus ownership for a newly opened view, panel, or async transition by
 * incrementing the monotonic focus-generation counter. Any previously scheduled
 * guarded `restoreFocus` call observes the generation mismatch and aborts.
 */
export function claimFocusGeneration(): number {
  focusGeneration += 1;
  return focusGeneration;
}

/** Resets the focus-generation counter (intended for unit tests). */
export function resetFocusGenerationForTests(): void {
  focusGeneration = 0;
}

export interface RestoreFocusOptions {
  readonly shouldRestore?: () => boolean;
  /**
   * Focus generation snapshot captured prior to a transition. Defaults to the
   * current focus generation when `restoreFocus` is invoked. If `scheduleFocus`
   * or `claimFocusGeneration` increments the counter before the microtask runs,
   * focus restoration is skipped.
   */
  readonly expectedGeneration?: number;
  /** When true, bypasses the focus-generation guard. */
  readonly ignoreGeneration?: boolean;
}

/**
 * Schedules focus placement in a microtask so newly mounted NSH views/inputs
 * receive focus after layout/mount completes. Increments the focus generation
 * so pending trigger focus restorations from closing overlays are cancelled.
 */
export function scheduleFocus(
  getTarget: () => FocusableRef | null | undefined,
  options?: {
    readonly fallback?: FocusFallback;
    readonly shouldFocus?: () => boolean;
  },
): void {
  claimFocusGeneration();
  queueMicrotask(() => {
    if (options?.shouldFocus && !options.shouldFocus()) return;
    if (invokeFocus(getTarget())) return;
    invokeFallback(options?.fallback);
  });
}

/**
 * Restores focus to a captured trigger ref (or fallback landmark) in a microtask,
 * following the Forge NSH focus restoration pattern. Skips restoration if a
 * newer focus claim or `scheduleFocus` incremented the focus generation.
 */
export function restoreFocus(
  target?: FocusableRef | null,
  fallback?: FocusFallback,
  options?: RestoreFocusOptions,
): void {
  const expectedGeneration = options?.expectedGeneration ?? focusGeneration;
  queueMicrotask(() => {
    if (!options?.ignoreGeneration && focusGeneration !== expectedGeneration) return;
    if (options?.shouldRestore && !options.shouldRestore()) return;
    if (invokeFocus(target)) return;
    invokeFallback(fallback);
  });
}

export interface FocusReturnController {
  capture(ref?: FocusableRef | null): void;
  restore(overrideFallback?: FocusFallback, options?: RestoreFocusOptions): void;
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
  options?: RestoreFocusOptions,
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
  resetFocusGenerationForTests();
}

export interface OverlayCloseOptions {
  /** When true, closes the overlay without restoring focus to its invoking trigger. */
  readonly skipFocusReturn?: boolean;
  /** Optional focus generation snapshot captured prior to a transition callback. */
  readonly expectedGeneration?: number;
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
  /**
   * Requests closing the overlay via `onClose`, optionally suppressing trigger
   * focus restoration or pinning a pre-transition focus generation.
   */
  close(options?: OverlayCloseOptions): void;
  /** Synchronizes overlay stack, Escape binding, initial focus, and trigger focus return. */
  sync(isOpen: boolean): (() => void) | void;
}

/**
 * Shared overlay lifecycle controller used by `ModalDialog`, `ModalDrawer`,
 * `PopoverSurface`, and `CascadeMenu`.
 * Manages overlay stack membership, topmost Escape precedence, initial focus
 * placement on open, and guarded trigger/scope/fallback focus restoration on close.
 */
export function createOverlayController(options: OverlayControllerOptions): OverlayController {
  const overlayId = createOverlayId(options.prefix);
  let wasOpen = false;
  let pendingSkipFocusReturn = false;
  let pendingExpectedGeneration: number | undefined;

  const close = (closeOptions?: OverlayCloseOptions) => {
    if (!options.isOpen()) return;
    if (closeOptions?.skipFocusReturn) {
      pendingSkipFocusReturn = true;
    }
    if (closeOptions?.expectedGeneration !== undefined) {
      pendingExpectedGeneration = closeOptions.expectedGeneration;
    }
    options.onClose();
  };

  const handleEscape = () => {
    if (!options.isOpen() || !isTopOverlay(overlayId)) return;
    if (options.onEscape?.() === true) return;
    close();
  };

  const restoreTriggerFocus = (expectedGeneration?: number) => {
    const restoreOptions: RestoreFocusOptions = {
      shouldRestore: () => !hasOpenOverlay(),
      expectedGeneration: expectedGeneration ?? getFocusGeneration(),
    };
    const fallback = options.getFallbackFocus?.();
    const explicit = options.getReturnFocus?.();
    if (explicit) {
      restoreFocus(explicit, fallback, restoreOptions);
      return;
    }
    const scope = options.getFocusScope?.();
    if (scope) {
      restoreScopedFocus(scope, fallback, restoreOptions);
      return;
    }
    restoreFocus(undefined, fallback, restoreOptions);
  };

  const sync = (isOpen: boolean): (() => void) | void => {
    if (!isOpen) {
      if (wasOpen) {
        wasOpen = false;
        const skipReturn = pendingSkipFocusReturn;
        const expectedGeneration = pendingExpectedGeneration;
        pendingSkipFocusReturn = false;
        pendingExpectedGeneration = undefined;
        if (!skipReturn) {
          restoreTriggerFocus(expectedGeneration);
        }
      } else {
        pendingSkipFocusReturn = false;
        pendingExpectedGeneration = undefined;
      }
      return;
    }
    pendingSkipFocusReturn = false;
    pendingExpectedGeneration = undefined;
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

  return { overlayId, handleEscape, close, sync };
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

/** Shared motion transition tokens respecting prefers-reduced-motion. */
export const MOTION_COLOR_CLASS = "transition-colors duration-150 motion-reduce:transition-none";
export const MOTION_OPACITY_CLASS = "transition-opacity duration-150 motion-reduce:transition-none";
export const MOTION_ALL_CLASS = "transition-all duration-150 motion-reduce:transition-none";

/** Shared WCAG 2.2 SC 2.4.7 focus-visible and focus-within solid 2px outline tokens. */
export const FOCUS_RING_CLASS = "focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2";
export const FOCUS_INSET_RING_CLASS = "focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-2";
export const FOCUS_WITHIN_RING_CLASS = "focus-within:outline-2 focus-within:outline-ring focus-within:outline-offset-2";
export const FOCUS_WITHIN_INSET_RING_CLASS = "focus-within:outline-2 focus-within:outline-ring focus-within:-outline-offset-2";

function joinClasses(...parts: ReadonlyArray<string | undefined | false>): string {
  return parts.filter((part): part is string => typeof part === "string" && part.trim().length > 0).join(" ");
}

export interface InputClassOptions {
  readonly invalid?: boolean;
  readonly readonly?: boolean;
  readonly insetFocus?: boolean;
  readonly extraClass?: string;
}

/** Builds the class list for the shared bordered `Input` primitive. */
export function buildInputClass(options: InputClassOptions = {}): string {
  const stateClass = options.readonly
    ? "border-border-subtle bg-control-disabled text-control-disabled-foreground"
    : `${options.invalid ? "border-danger" : "border-input"} bg-background text-foreground`;
  const ringClass = options.insetFocus ? FOCUS_INSET_RING_CLASS : FOCUS_RING_CLASS;
  return joinClasses(
    "rounded-(--radius) border px-2.5 py-1.5 text-[13px] leading-4 caret-foreground placeholder:text-dim-foreground selection:bg-selection",
    stateClass,
    MOTION_COLOR_CLASS,
    ringClass,
    options.extraClass,
  );
}

export interface SearchInputContainerClassOptions {
  readonly insetFocus?: boolean;
  readonly bordered?: boolean;
  readonly extraClass?: string;
}

const SEARCH_BORDER_COLOR_TOKEN_RE =
  /^border-(?!0$|2$|4$|8$|x$|y$|t$|r$|b$|l$|s$|e$|solid$|dashed$|dotted$|double$|hidden$|none$|collapse$|separate$|spacing-)/;

/** Builds the outer wrapper class list for composite `SearchInput` bars. */
export function buildSearchInputContainerClass(options: SearchInputContainerClassOptions = {}): string {
  const ringClass = options.insetFocus ? FOCUS_WITHIN_INSET_RING_CLASS : FOCUS_WITHIN_RING_CLASS;
  const extraTokens = options.extraClass?.trim().split(/\s+/).filter(Boolean) ?? [];
  const hasStandaloneBorder = extraTokens.includes("border");
  const hasExplicitBorderColor = extraTokens.some((token) => SEARCH_BORDER_COLOR_TOKEN_RE.test(token));
  const borderClass = options.bordered === true
    ? (hasExplicitBorderColor ? "border" : "border border-input")
    : (options.bordered !== false && hasStandaloneBorder && !hasExplicitBorderColor ? "border-input" : undefined);
  return joinClasses(
    "flex-row items-center",
    borderClass,
    MOTION_COLOR_CLASS,
    ringClass,
    options.extraClass,
  );
}

/** Builds the inner transparent input class list for composite `SearchInput` bars. */
export function buildSearchInputFieldClass(extraClass?: string): string {
  return joinClasses(
    "min-w-0 flex-1 bg-transparent caret-foreground text-foreground placeholder:text-dim-foreground selection:bg-selection focus:outline-none focus-visible:outline-none",
    extraClass,
  );
}

/** Builds the `OptionSelect` search field class list with an inset focus-visible ring. */
export function buildSelectSearchClass(extraClass?: string): string {
  return joinClasses(
    "mx-1 mb-1 rounded-(--radius) border border-input bg-surface-inset px-2.5 py-1.5 text-[12px] text-foreground placeholder:text-dim-foreground",
    MOTION_COLOR_CLASS,
    FOCUS_INSET_RING_CLASS,
    extraClass,
  );
}

export type SplitPanelAxis = "horizontal" | "vertical";
export type SplitPanelTone = "default" | "terminal";

export interface ResizeHandleClassOptions {
  readonly tone?: SplitPanelTone;
  readonly extraClass?: string;
}

export interface ResizeHandleThumbClassOptions {
  readonly axis?: SplitPanelAxis;
  readonly tone?: SplitPanelTone;
  readonly extraClass?: string;
}

/** Builds the `ResizablePanelGroup` splitter handle track class list with focus-visible affordance. */
export function buildResizeHandleClass(options?: string | ResizeHandleClassOptions): string {
  const normalized: ResizeHandleClassOptions =
    typeof options === "string" ? { extraClass: options } : (options ?? {});
  const trackClass = normalized.tone === "terminal"
    ? "bg-terminal-border group-hover:bg-terminal-muted group-active:bg-primary focus-visible:bg-ring"
    : "bg-border-subtle group-hover:bg-border-strong group-active:bg-primary focus-visible:bg-ring";
  return joinClasses(
    trackClass,
    MOTION_COLOR_CLASS,
    FOCUS_RING_CLASS,
    normalized.extraClass,
  );
}

/** Builds the `ResizablePanelGroup` splitter thumb class list that reveals on hover or keyboard focus. */
export function buildResizeHandleThumbClass(options?: string | ResizeHandleThumbClassOptions): string {
  const normalized: ResizeHandleThumbClassOptions =
    typeof options === "string" ? { extraClass: options } : (options ?? {});
  const sizeClass = normalized.axis === "vertical" ? "w-6 h-[3px]" : "h-6 w-[3px]";
  const colorClass = normalized.tone === "terminal" ? "bg-terminal-muted" : "bg-muted-foreground";
  return joinClasses(
    sizeClass,
    "rounded-full",
    colorClass,
    "opacity-0 group-hover:opacity-40 group-focus-visible:opacity-100",
    MOTION_OPACITY_CLASS,
    normalized.extraClass,
  );
}

export interface SplitResizeTriggerClassOptions {
  readonly axis?: SplitPanelAxis;
  readonly tone?: SplitPanelTone;
  readonly open?: boolean;
  readonly extraClass?: string;
}

export interface SplitResizePopoverClassOptions {
  readonly tone?: SplitPanelTone;
  readonly extraClass?: string;
}

export interface SplitResizeActionButtonClassOptions {
  readonly tone?: SplitPanelTone;
  readonly active?: boolean;
  readonly extraClass?: string;
}

/**
 * Builds the compact single-pointer resize popover trigger button class list.
 * Guarantees >= 24x24 CSS px target size (WCAG 2.2 SC 2.5.8) and `FOCUS_RING_CLASS` (SC 2.4.7).
 */
export function buildSplitResizeTriggerClass(options: SplitResizeTriggerClassOptions = {}): string {
  const isTerminal = options.tone === "terminal";
  const surfaceClass = options.open
    ? (isTerminal
      ? "border-ring bg-terminal-border text-terminal-fg"
      : "border-ring bg-surface-hover text-foreground")
    : (isTerminal
      ? "border-terminal-border bg-terminal-bg text-terminal-muted hover:border-terminal-muted hover:text-terminal-fg active:bg-terminal-border"
      : "border-border bg-surface-overlay text-muted-foreground hover:border-border-strong hover:bg-surface-hover hover:text-foreground active:bg-surface-pressed");
  const orientationClass = options.axis === "vertical" ? "flex-row" : "flex-col";
  return joinClasses(
    "pointer-events-auto size-6 min-h-6 min-w-6 items-center justify-center rounded-full border",
    orientationClass,
    surfaceClass,
    MOTION_COLOR_CLASS,
    FOCUS_RING_CLASS,
    options.extraClass,
  );
}

/** Builds the anchored resize popover panel class list matching the active tone. */
export function buildSplitResizePopoverClass(options: SplitResizePopoverClassOptions = {}): string {
  const surfaceClass = options.tone === "terminal"
    ? "border-terminal-border bg-terminal-bg text-terminal-fg"
    : "border-border bg-surface-overlay text-popover-foreground";
  return joinClasses(
    "w-[224px] gap-2.5 rounded-(--radius-xl) border p-3",
    surfaceClass,
    options.extraClass,
  );
}

/**
 * Builds the class list for Shrink/Expand/Preset/Reset buttons inside the resize popover.
 * Guarantees >= 24x24 CSS px target size (WCAG 2.2 SC 2.5.8) and `FOCUS_RING_CLASS` (SC 2.4.7).
 */
export function buildSplitResizeActionButtonClass(options: SplitResizeActionButtonClassOptions = {}): string {
  const isTerminal = options.tone === "terminal";
  const stateClass = options.active
    ? "border-transparent bg-primary text-primary-foreground enabled:hover:bg-primary-hover enabled:active:bg-primary-active"
    : isTerminal
      ? "border-terminal-border bg-transparent text-terminal-fg enabled:hover:bg-terminal-border enabled:active:bg-terminal-border disabled:opacity-45"
      : "border-border bg-surface-soft text-foreground enabled:hover:border-border-strong enabled:hover:bg-surface-hover enabled:active:bg-surface-pressed disabled:border-border-subtle disabled:bg-control-disabled disabled:text-control-disabled-foreground";
  return joinClasses(
    "min-h-7 min-w-7 flex-row items-center justify-center gap-1 rounded-(--radius) border px-2.5 py-1 text-[12px] font-medium leading-4",
    stateClass,
    MOTION_COLOR_CLASS,
    FOCUS_RING_CLASS,
    options.extraClass,
  );
}



