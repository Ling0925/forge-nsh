/**
 * Pure ARIA and Web DOM synchronization helpers for `FormField` and `FormInput`.
 * Kept free of `nsh` runtime imports so Node 22 unit tests can import and verify
 * ID generation, ARIA prop construction, and DOM syncing directly.
 */

export interface FormFieldIds {
  readonly fieldId: string;
  readonly labelId: string;
  readonly errorId: string;
}

export interface FormInputAriaOptions {
  readonly id?: string;
  readonly invalid?: boolean;
  readonly required?: boolean;
  readonly labelledBy?: string;
  readonly describedBy?: string;
  readonly testID?: string;
}

export interface FormFieldDomSyncState {
  readonly hasError: boolean;
  readonly required?: boolean;
}

export interface FormInputDomSyncState {
  readonly invalid?: boolean;
  readonly required?: boolean;
  readonly labelledBy?: string;
  readonly describedBy?: string;
}

interface DomElementLike {
  id?: string;
  tagName?: string;
  getAttribute?(name: string): string | null;
  setAttribute?(name: string, value: string): void;
  removeAttribute?(name: string): void;
  querySelector?(selector: string): DomElementLike | null;
  querySelectorAll?(selector: string): Iterable<DomElementLike> | ArrayLike<DomElementLike>;
}

interface DomDocumentLike {
  querySelector?(selector: string): DomElementLike | null;
}

interface DomWindowLike {
  document?: DomDocumentLike;
  parent?: DomWindowLike;
}

export interface FormDomGlobalsLike {
  readonly window?: DomWindowLike;
  readonly document?: DomDocumentLike;
}

const FORM_CONTROL_SELECTOR = [
  "input",
  "textarea",
  "select",
  '[role="textbox"]',
  '[role="combobox"]',
  '[role="spinbutton"]',
  '[role="radiogroup"]',
].join(", ");

let nextFieldSeq = 0;
let nextInputSeq = 0;

/**
 * Generates deterministic per-instance IDs for a `FormField` container, its
 * visible label element, and its error message element.
 */
export function createFormFieldIds(prefix = "form-field", explicitId?: string): FormFieldIds {
  const base = explicitId?.trim();
  const fieldId = base && base.length > 0 ? base : `${prefix}-${++nextFieldSeq}`;
  return {
    fieldId,
    labelId: `${fieldId}-label`,
    errorId: `${fieldId}-error`,
  };
}

/** Generates a deterministic per-instance `testID` for standalone `FormInput` DOM syncing. */
export function createFormInputTestId(prefix = "form-input", explicitTestId?: string): string {
  const base = explicitTestId?.trim();
  return base && base.length > 0 ? base : `${prefix}-${++nextInputSeq}`;
}

/** Resets internal ID counters for deterministic unit tests. */
export function resetFormFieldIdCounterForTests(): void {
  nextFieldSeq = 0;
  nextInputSeq = 0;
}

/**
 * Builds the standard ARIA attributes for `FormInput`.
 * Passed to `nsh/base` `Input` when supported, and mirrored to the rendered
 * web DOM via `syncFormInputDomAttributes` in case `nsh/base` omits HTML ARIA
 * prop forwarding.
 */
export function buildFormInputAriaProps(options: FormInputAriaOptions): Record<string, string> {
  const attrs: Record<string, string> = {};
  if (options.id) attrs.id = options.id;
  if (options.testID) attrs.testID = options.testID;
  if (options.invalid === true) attrs["aria-invalid"] = "true";
  if (options.required === true) attrs["aria-required"] = "true";
  if (options.labelledBy) attrs["aria-labelledby"] = options.labelledBy;
  if (options.describedBy) attrs["aria-describedby"] = options.describedBy;
  return attrs;
}

function collectReachableDocuments(globals: FormDomGlobalsLike | undefined): DomDocumentLike[] {
  if (!globals) return [];
  const docs: DomDocumentLike[] = [];
  const add = (doc: DomDocumentLike | undefined) => {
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

function splitIdTokens(value: string | null | undefined): string[] {
  if (!value) return [];
  return value.trim().split(/\s+/).filter(Boolean);
}

function addIdToken(el: DomElementLike, attr: string, token: string): void {
  if (typeof el.setAttribute !== "function") return;
  const tokens = splitIdTokens(el.getAttribute?.(attr));
  if (!tokens.includes(token)) {
    tokens.push(token);
  }
  el.setAttribute(attr, tokens.join(" "));
}

function removeIdToken(el: DomElementLike, attr: string, token: string): void {
  const current = splitIdTokens(el.getAttribute?.(attr));
  if (!current.includes(token)) return;
  const next = current.filter((item) => item !== token);
  if (next.length > 0) {
    el.setAttribute?.(attr, next.join(" "));
  } else {
    el.removeAttribute?.(attr);
  }
}

function toArray(list: Iterable<DomElementLike> | ArrayLike<DomElementLike> | undefined): DomElementLike[] {
  if (!list) return [];
  return Array.from(list);
}

function isNativeOrAriaControl(el: DomElementLike): boolean {
  const tag = el.tagName?.toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") return true;
  const role = el.getAttribute?.("role");
  return role === "textbox" || role === "combobox" || role === "spinbutton" || role === "radiogroup";
}

/**
 * Synchronizes `id`, `aria-labelledby`, `aria-describedby`, `aria-invalid`, and
 * `aria-required` on the rendered web DOM nodes inside a `FormField` container.
 * Safely no-ops in non-DOM/native runtimes.
 */
export function syncFormFieldDomAttributes(
  ids: FormFieldIds,
  state: FormFieldDomSyncState,
  globals: FormDomGlobalsLike | undefined = typeof globalThis !== "undefined"
    ? (globalThis as unknown as FormDomGlobalsLike)
    : undefined,
): boolean {
  let synced = false;
  for (const doc of collectReachableDocuments(globals)) {
    if (typeof doc.querySelector !== "function") continue;
    const container = doc.querySelector(`[data-testid="${ids.fieldId}"]`);
    if (!container) continue;

    const labelEl = container.querySelector?.(`[data-testid="${ids.labelId}"]`)
      ?? doc.querySelector(`[data-testid="${ids.labelId}"]`);
    if (labelEl) {
      if (typeof labelEl.setAttribute === "function") {
        labelEl.setAttribute("id", ids.labelId);
      } else {
        labelEl.id = ids.labelId;
      }
    }

    const errorEl = state.hasError
      ? (container.querySelector?.(`[data-testid="${ids.errorId}"]`)
        ?? doc.querySelector(`[data-testid="${ids.errorId}"]`))
      : null;
    if (errorEl) {
      if (typeof errorEl.setAttribute === "function") {
        errorEl.setAttribute("id", ids.errorId);
      } else {
        errorEl.id = ids.errorId;
      }
    }

    const controls = toArray(container.querySelectorAll?.(FORM_CONTROL_SELECTOR));
    for (const control of controls) {
      if (labelEl) {
        addIdToken(control, "aria-labelledby", ids.labelId);
      }
      if (state.hasError) {
        addIdToken(control, "aria-describedby", ids.errorId);
        control.setAttribute?.("aria-invalid", "true");
      } else {
        removeIdToken(control, "aria-describedby", ids.errorId);
        if (control.getAttribute?.("data-form-invalid") !== "true") {
          control.removeAttribute?.("aria-invalid");
        }
      }
      if (state.required === true) {
        control.setAttribute?.("aria-required", "true");
      } else if (control.getAttribute?.("data-form-required") !== "true") {
        control.removeAttribute?.("aria-required");
      }
    }

    synced = true;
  }
  return synced;
}

/**
 * Synchronizes `aria-invalid`, `aria-required`, `aria-labelledby`, and
 * `aria-describedby` onto rendered `FormInput` / `OtpCodeInput` DOM controls on
 * web runtimes when `nsh/base` omits HTML ARIA prop forwarding directly.
 */
export function syncFormInputDomAttributes(
  testId: string,
  state: FormInputDomSyncState,
  globals: FormDomGlobalsLike | undefined = typeof globalThis !== "undefined"
    ? (globalThis as unknown as FormDomGlobalsLike)
    : undefined,
): boolean {
  let synced = false;
  for (const doc of collectReachableDocuments(globals)) {
    if (typeof doc.querySelector !== "function") continue;
    const host = doc.querySelector(`[data-testid="${testId}"]`);
    if (!host) continue;

    if (state.describedBy) {
      for (const token of splitIdTokens(state.describedBy)) {
        const describedEl = doc.querySelector(`[data-testid="${token}"]`);
        if (describedEl) {
          if (typeof describedEl.setAttribute === "function") {
            describedEl.setAttribute("id", token);
          } else {
            describedEl.id = token;
          }
        }
      }
    }

    const targets = isNativeOrAriaControl(host)
      ? [host]
      : (() => {
          const nested = toArray(host.querySelectorAll?.(FORM_CONTROL_SELECTOR));
          if (nested.length > 0) return nested;
          const single = host.querySelector?.("input, textarea, [role='textbox']");
          return single ? [single] : [host];
        })();

    for (const target of targets) {
      if (state.invalid === true) {
        target.setAttribute?.("data-form-invalid", "true");
        target.setAttribute?.("aria-invalid", "true");
      } else {
        target.removeAttribute?.("data-form-invalid");
        target.removeAttribute?.("aria-invalid");
      }

      if (state.required === true) {
        target.setAttribute?.("data-form-required", "true");
        target.setAttribute?.("aria-required", "true");
      } else {
        target.removeAttribute?.("data-form-required");
        target.removeAttribute?.("aria-required");
      }

      const prevLabelledBy = splitIdTokens(target.getAttribute?.("data-form-labelledby"));
      const nextLabelledBy = splitIdTokens(state.labelledBy);
      for (const token of prevLabelledBy) {
        if (!nextLabelledBy.includes(token)) {
          removeIdToken(target, "aria-labelledby", token);
        }
      }
      if (nextLabelledBy.length > 0) {
        for (const token of nextLabelledBy) {
          addIdToken(target, "aria-labelledby", token);
        }
        target.setAttribute?.("data-form-labelledby", nextLabelledBy.join(" "));
      } else {
        target.removeAttribute?.("data-form-labelledby");
      }

      const prevDescribedBy = splitIdTokens(target.getAttribute?.("data-form-describedby"));
      const nextDescribedBy = splitIdTokens(state.describedBy);
      for (const token of prevDescribedBy) {
        if (!nextDescribedBy.includes(token)) {
          removeIdToken(target, "aria-describedby", token);
        }
      }
      if (nextDescribedBy.length > 0) {
        for (const token of nextDescribedBy) {
          addIdToken(target, "aria-describedby", token);
        }
        target.setAttribute?.("data-form-describedby", nextDescribedBy.join(" "));
      } else {
        target.removeAttribute?.("data-form-describedby");
      }
    }

    synced = true;
  }
  return synced;
}
