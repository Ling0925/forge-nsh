/**
 * Pure TypeScript combobox/menu ARIA helpers, stable ID generators, and safe
 * web DOM attribute bridging (zero `nsh` runtime imports so Node 22 unit tests
 * can exercise all transitions directly).
 */

export type ComboboxAutocomplete = "none" | "inline" | "list" | "both";

export interface ComboboxIds {
  readonly inputHostId: string;
  readonly listboxId: string;
  readonly listboxHostId: string;
  optionId(key: string): string;
}

export interface ComboboxInputAriaProps {
  readonly role: "combobox";
  readonly "aria-expanded": "true" | "false";
  readonly "aria-autocomplete": ComboboxAutocomplete;
  readonly "aria-controls"?: string;
  readonly "aria-activedescendant"?: string;
}

export interface ComboboxListboxAriaProps {
  readonly id: string;
  readonly role: "listbox";
  readonly "aria-label"?: string;
}

export interface ComboboxOptionAriaProps {
  readonly id: string;
  readonly role: "option";
  readonly "aria-selected": "true" | "false";
  readonly "aria-disabled"?: "true";
}

export interface ComboboxOptionDescriptor {
  readonly id: string;
  readonly selected: boolean;
  readonly disabled?: boolean;
}

export interface ComboboxPopupState {
  readonly open: boolean;
  readonly listboxId: string;
  readonly listboxHostId: string;
  readonly listboxLabel?: string;
  readonly activeOptionId?: string;
  readonly options: readonly ComboboxOptionDescriptor[];
}

export interface ResolvedActiveCombobox {
  readonly expanded: boolean;
  readonly controlsId?: string;
  readonly activeDescendantId?: string;
  readonly activePopup?: ComboboxPopupState;
}

export interface DomElementLike {
  tagName?: string;
  getAttribute?(name: string): string | null;
  setAttribute?(name: string, value: string): void;
  removeAttribute?(name: string): void;
  matches?(selector: string): boolean;
  closest?(selector: string): DomElementLike | null;
  querySelector?(selector: string): DomElementLike | null;
  querySelectorAll?(selector: string): ArrayLike<DomElementLike>;
}

export interface DomDocumentLike {
  querySelector?(selector: string): DomElementLike | null;
  querySelectorAll?(selector: string): ArrayLike<DomElementLike>;
}

export interface DomWindowLike {
  document?: DomDocumentLike;
  parent?: DomWindowLike;
}

export interface DomGlobalsLike {
  window?: DomWindowLike;
  document?: DomDocumentLike;
}

let comboboxSeq = 0;

/** Allocates a stable, unique base ID for a combobox instance. */
export function createComboboxId(prefix: string): string {
  comboboxSeq += 1;
  const normalized = prefix.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "combobox";
  return `${normalized}-${comboboxSeq}`;
}

/** Deterministic 32-bit FNV-1a hash encoded in base36 for collision-free option IDs. */
function fnv1a36(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/**
 * Generates a deterministic, whitespace-free, collision-resistant DOM ID for a
 * combobox option belonging to `listboxId`.
 */
export function createComboboxOptionId(listboxId: string, key: string): string {
  const slug = key
    .replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  const hash = fnv1a36(key);
  return slug ? `${listboxId}-opt-${slug}-${hash}` : `${listboxId}-opt-${hash}`;
}

/** Creates a bundle of stable host/listbox/option IDs for one combobox popup. */
export function createComboboxIds(prefix: string, explicitBaseId?: string): ComboboxIds {
  const baseId = explicitBaseId ?? createComboboxId(prefix);
  const listboxId = `${baseId}-listbox`;
  return {
    inputHostId: `${baseId}-input-host`,
    listboxId,
    listboxHostId: `${baseId}-listbox-host`,
    optionId(key: string): string {
      return createComboboxOptionId(listboxId, key);
    },
  };
}

/**
 * Builds WAI-ARIA 1.2 combobox input attributes (WCAG 2.2 SC 4.1.2 / G108 / G135).
 * Automatically omits `aria-activedescendant` whenever `expanded` is false or
 * no active option ID is present.
 */
export function buildComboboxInputAriaProps(options: {
  readonly expanded: boolean;
  readonly controlsId?: string;
  readonly activeDescendantId?: string;
  readonly autocomplete?: ComboboxAutocomplete;
}): ComboboxInputAriaProps {
  const expanded = options.expanded === true;
  const controlsId = expanded && options.controlsId ? options.controlsId : undefined;
  const activeDescendantId =
    expanded && options.activeDescendantId ? options.activeDescendantId : undefined;
  return {
    role: "combobox",
    "aria-expanded": expanded ? "true" : "false",
    "aria-autocomplete": options.autocomplete ?? "list",
    ...(controlsId ? { "aria-controls": controlsId } : {}),
    ...(activeDescendantId ? { "aria-activedescendant": activeDescendantId } : {}),
  };
}

/** Builds WAI-ARIA listbox attributes for the popup container. */
export function buildComboboxListboxAriaProps(options: {
  readonly id: string;
  readonly label?: string;
}): ComboboxListboxAriaProps {
  return {
    id: options.id,
    role: "listbox",
    ...(options.label ? { "aria-label": options.label } : {}),
  };
}

/** Builds WAI-ARIA option attributes for an individual listbox row. */
export function buildComboboxOptionAriaProps(options: {
  readonly id: string;
  readonly selected: boolean;
  readonly disabled?: boolean;
}): ComboboxOptionAriaProps {
  return {
    id: options.id,
    role: "option",
    "aria-selected": options.selected ? "true" : "false",
    ...(options.disabled ? { "aria-disabled": "true" } : {}),
  };
}

/**
 * Resolves the active popup among one or more candidate combobox trays (e.g.
 * `FileMentionTray` and `SlashCommandTray` in `Composer`). Guarantees that
 * `activeDescendantId` is only returned when it matches an enabled option in
 * the active open popup.
 */
export function resolveActiveComboboxPopup(
  popups: readonly ComboboxPopupState[],
): ResolvedActiveCombobox {
  const activePopup = popups.find((popup) => popup.open);
  if (!activePopup) {
    return {
      expanded: false,
      controlsId: undefined,
      activeDescendantId: undefined,
      activePopup: undefined,
    };
  }

  const validActive =
    activePopup.activeOptionId &&
    activePopup.options.some((opt) => opt.id === activePopup.activeOptionId && !opt.disabled)
      ? activePopup.activeOptionId
      : undefined;

  return {
    expanded: true,
    controlsId: activePopup.listboxId,
    activeDescendantId: validActive,
    activePopup,
  };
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

function defaultDomGlobals(): DomGlobalsLike | undefined {
  return typeof globalThis !== "undefined"
    ? (globalThis as unknown as DomGlobalsLike)
    : undefined;
}

/** Applies a map of HTML/ARIA attributes onto a DOM element, removing undefined entries. */
export function syncDomAttributes(
  element: DomElementLike | null | undefined,
  attributes: Readonly<Record<string, string | undefined>>,
): boolean {
  if (!element || typeof element.setAttribute !== "function") return false;
  for (const [name, value] of Object.entries(attributes)) {
    if (value === undefined) {
      if (typeof element.removeAttribute === "function") {
        element.removeAttribute(name);
      }
    } else if (typeof element.getAttribute !== "function" || element.getAttribute(name) !== value) {
      element.setAttribute(name, value);
    }
  }
  return true;
}

function resolveElementFromRef(ref: unknown): DomElementLike | undefined {
  if (!ref || typeof ref !== "object") return undefined;
  const candidate = ref as {
    setAttribute?: unknown;
    element?: DomElementLike;
    domNode?: DomElementLike;
  };
  if (typeof candidate.setAttribute === "function") return candidate as DomElementLike;
  if (candidate.element && typeof candidate.element.setAttribute === "function") return candidate.element;
  if (candidate.domNode && typeof candidate.domNode.setAttribute === "function") return candidate.domNode;
  return undefined;
}

function findHostElement(
  testId: string | undefined,
  globals: DomGlobalsLike | undefined,
): DomElementLike | undefined {
  if (!testId) return undefined;
  const selector = `[data-testid="${testId}"]`;
  for (const doc of collectReachableDocuments(globals)) {
    if (typeof doc.querySelector !== "function") continue;
    const found = doc.querySelector(selector);
    if (found) return found;
  }
  return undefined;
}

function resolveInputTarget(host: DomElementLike | undefined): DomElementLike | undefined {
  if (!host) return undefined;
  const tag = host.tagName?.toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA") return host;
  if (typeof host.matches === "function" && host.matches("input, textarea, [contenteditable='true']")) {
    return host;
  }
  if (typeof host.querySelector === "function") {
    const inner = host.querySelector("input, textarea, [contenteditable='true']");
    if (inner) return inner;
  }
  return host;
}

function resolveListboxTarget(host: DomElementLike | undefined): DomElementLike | undefined {
  if (!host) return undefined;
  if (typeof host.getAttribute === "function" && host.getAttribute("role") === "listbox") {
    return host;
  }
  if (typeof host.querySelector === "function") {
    const inner = host.querySelector('[role="listbox"]');
    if (inner) return inner;
  }
  return host;
}

function resolveButtonTarget(host: DomElementLike | undefined): DomElementLike | undefined {
  if (!host) return undefined;
  const tag = host.tagName?.toUpperCase();
  if (tag === "BUTTON") return host;
  if (typeof host.getAttribute === "function" && host.getAttribute("role") === "button") {
    return host;
  }
  if (typeof host.querySelector === "function") {
    const inner = host.querySelector('button, [role="button"]');
    if (inner) return inner;
  }
  return host;
}

/**
 * Synchronizes combobox ARIA attributes onto the rendered input, active listbox,
 * and option elements in the web DOM (bridging NSH/nsh-base prop filtering).
 */
export function syncComboboxDom(options: {
  readonly inputHostId: string;
  readonly inputRef?: unknown;
  readonly popups: readonly ComboboxPopupState[];
  readonly autocomplete?: ComboboxAutocomplete;
  readonly globals?: DomGlobalsLike;
}): {
  readonly inputSynced: boolean;
  readonly listboxSynced: boolean;
  readonly optionsSynced: number;
  readonly inputAria: ComboboxInputAriaProps;
} {
  const globals = options.globals ?? defaultDomGlobals();
  const resolved = resolveActiveComboboxPopup(options.popups);
  const inputAria = buildComboboxInputAriaProps({
    expanded: resolved.expanded,
    controlsId: resolved.controlsId,
    activeDescendantId: resolved.activeDescendantId,
    autocomplete: options.autocomplete ?? "list",
  });

  const inputEl =
    resolveInputTarget(resolveElementFromRef(options.inputRef)) ??
    resolveInputTarget(findHostElement(options.inputHostId, globals));

  const inputSynced = syncDomAttributes(inputEl, {
    role: inputAria.role,
    "aria-expanded": inputAria["aria-expanded"],
    "aria-autocomplete": inputAria["aria-autocomplete"],
    "aria-controls": inputAria["aria-controls"],
    "aria-activedescendant": inputAria["aria-activedescendant"],
  });

  let listboxSynced = false;
  let optionsSynced = 0;

  const popup = resolved.activePopup;
  if (popup) {
    const listboxHost = findHostElement(popup.listboxHostId, globals);
    const listboxEl = resolveListboxTarget(listboxHost);
    if (listboxEl) {
      const listboxAria = buildComboboxListboxAriaProps({
        id: popup.listboxId,
        label: popup.listboxLabel,
      });
      listboxSynced = syncDomAttributes(listboxEl, {
        id: listboxAria.id,
        role: listboxAria.role,
        ...(listboxAria["aria-label"] ? { "aria-label": listboxAria["aria-label"] } : {}),
      });

      if (typeof listboxEl.querySelectorAll === "function") {
        const optionNodes = Array.from(listboxEl.querySelectorAll('[role="option"]'));
        const count = Math.min(optionNodes.length, popup.options.length);
        for (let i = 0; i < count; i += 1) {
          const opt = popup.options[i]!;
          const optAria = buildComboboxOptionAriaProps(opt);
          if (
            syncDomAttributes(optionNodes[i], {
              id: optAria.id,
              role: optAria.role,
              "aria-selected": optAria["aria-selected"],
              "aria-disabled": optAria["aria-disabled"],
            })
          ) {
            optionsSynced += 1;
          }
        }
      }
    }
  }

  return { inputSynced, listboxSynced, optionsSynced, inputAria };
}

/**
 * Synchronizes `aria-haspopup="menu"` and `aria-expanded` onto a `CascadeMenu`
 * root trigger button in the web DOM.
 */
export function syncMenuTriggerDom(options: {
  readonly triggerHostId: string;
  readonly triggerRef?: unknown;
  readonly open: boolean;
  readonly globals?: DomGlobalsLike;
}): boolean {
  const globals = options.globals ?? defaultDomGlobals();
  const triggerEl =
    resolveButtonTarget(resolveElementFromRef(options.triggerRef)) ??
    resolveButtonTarget(findHostElement(options.triggerHostId, globals));
  return syncDomAttributes(triggerEl, {
    "aria-haspopup": "menu",
    "aria-expanded": options.open ? "true" : "false",
  });
}

/**
 * Synchronizes `aria-haspopup="menu"` and `aria-expanded` onto submenu parent
 * `menuitem` rows inside a `MenuPanel` (and clears them on leaf rows).
 */
export function syncMenuPanelItemsDom(options: {
  readonly panelTestId: string;
  readonly items: readonly { readonly hasChildren: boolean; readonly isOpen: boolean }[];
  readonly globals?: DomGlobalsLike;
}): number {
  const globals = options.globals ?? defaultDomGlobals();
  const panelEl = findHostElement(options.panelTestId, globals);
  if (!panelEl || typeof panelEl.querySelectorAll !== "function") return 0;

  const allItems = Array.from(panelEl.querySelectorAll('[role="menuitem"]'));
  const directItems = allItems.filter((node) => {
    if (typeof node.closest !== "function") return true;
    const ownerMenu = node.closest('[role="menu"]');
    return ownerMenu === null || ownerMenu === panelEl;
  });

  const count = Math.min(directItems.length, options.items.length);
  let synced = 0;
  for (let i = 0; i < count; i += 1) {
    const desc = options.items[i]!;
    const ok = syncDomAttributes(directItems[i], {
      "aria-haspopup": desc.hasChildren ? "menu" : undefined,
      "aria-expanded": desc.hasChildren ? (desc.isOpen ? "true" : "false") : undefined,
    });
    if (ok) synced += 1;
  }
  return synced;
}
