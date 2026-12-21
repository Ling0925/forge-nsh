import {
  buildComboboxInputAriaProps,
  buildComboboxListboxAriaProps,
  buildComboboxOptionAriaProps,
  createComboboxId,
  createComboboxIds,
  createComboboxOptionId,
  resolveActiveComboboxPopup,
  syncComboboxDom,
  syncDomAttributes,
  syncMenuPanelItemsDom,
  syncMenuTriggerDom,
  type ComboboxAutocomplete,
  type ComboboxIds,
  type ComboboxInputAriaProps,
  type ComboboxListboxAriaProps,
  type ComboboxOptionAriaProps,
  type ComboboxOptionDescriptor,
  type ComboboxPopupState,
  type DomDocumentLike,
  type DomElementLike,
  type DomGlobalsLike,
  type DomWindowLike,
  type ResolvedActiveCombobox,
} from "./combobox-model";

export {
  buildComboboxInputAriaProps,
  buildComboboxListboxAriaProps,
  buildComboboxOptionAriaProps,
  createComboboxId,
  createComboboxIds,
  createComboboxOptionId,
  resolveActiveComboboxPopup,
  syncComboboxDom,
  syncDomAttributes,
  syncMenuPanelItemsDom,
  syncMenuTriggerDom,
  type ComboboxAutocomplete,
  type ComboboxIds,
  type ComboboxInputAriaProps,
  type ComboboxListboxAriaProps,
  type ComboboxOptionAriaProps,
  type ComboboxOptionDescriptor,
  type ComboboxPopupState,
  type DomDocumentLike,
  type DomElementLike,
  type DomGlobalsLike,
  type DomWindowLike,
  type ResolvedActiveCombobox,
};

export interface ComboboxSyncRequest {
  readonly open: boolean;
  readonly activeOptionId?: string;
  readonly listboxLabel?: string;
  readonly options: readonly ComboboxOptionDescriptor[];
  readonly inputRef?: unknown;
  readonly autocomplete?: ComboboxAutocomplete;
}

export interface ComboboxController extends ComboboxIds {
  /** Builds the input ARIA attribute map for the given expanded/active state. */
  getInputAriaProps(options: {
    readonly expanded: boolean;
    readonly activeDescendantId?: string;
    readonly autocomplete?: ComboboxAutocomplete;
  }): ComboboxInputAriaProps;
  /** Builds the listbox ARIA attribute map for this combobox. */
  getListboxAriaProps(label?: string): ComboboxListboxAriaProps;
  /** Builds the option ARIA attribute map for a given option key. */
  getOptionAriaProps(key: string, selected: boolean, disabled?: boolean): ComboboxOptionAriaProps;
  /** Builds a `ComboboxPopupState` snapshot for single- or multi-tray synchronization. */
  buildPopupState(options: {
    readonly open: boolean;
    readonly activeKey?: string;
    readonly listboxLabel?: string;
    readonly items: readonly { readonly key: string; readonly selected: boolean; readonly disabled?: boolean }[];
  }): ComboboxPopupState;
  /** Schedules a microtask DOM ARIA sync for this single-popup combobox. */
  scheduleSync(request: ComboboxSyncRequest): () => void;
}

/**
 * Shared combobox primitive controller for NSH search inputs and autocomplete
 * popups (`CommandPalette`, `QuickOpenDialog`, `SlashCommandTray`, `FileMentionTray`).
 *
 * Generates stable `inputHostId`, `listboxId`, `listboxHostId`, and option IDs,
 * exposes WAI-ARIA 1.2 prop builders, and bridges attributes onto rendered web
 * DOM elements in a cancellation-safe microtask.
 */
export function createCombobox(prefix: string, explicitBaseId?: string): ComboboxController {
  const ids = createComboboxIds(prefix, explicitBaseId);
  let syncSeq = 0;

  return {
    inputHostId: ids.inputHostId,
    listboxId: ids.listboxId,
    listboxHostId: ids.listboxHostId,
    optionId: ids.optionId,
    getInputAriaProps({ expanded, activeDescendantId, autocomplete }) {
      return buildComboboxInputAriaProps({
        expanded,
        controlsId: ids.listboxId,
        activeDescendantId,
        autocomplete,
      });
    },
    getListboxAriaProps(label?: string) {
      return buildComboboxListboxAriaProps({ id: ids.listboxId, label });
    },
    getOptionAriaProps(key: string, selected: boolean, disabled?: boolean) {
      return buildComboboxOptionAriaProps({
        id: ids.optionId(key),
        selected,
        disabled,
      });
    },
    buildPopupState({ open, activeKey, listboxLabel, items }) {
      return {
        open,
        listboxId: ids.listboxId,
        listboxHostId: ids.listboxHostId,
        listboxLabel,
        activeOptionId: activeKey !== undefined ? ids.optionId(activeKey) : undefined,
        options: items.map((item) => ({
          id: ids.optionId(item.key),
          selected: item.selected,
          disabled: item.disabled,
        })),
      };
    },
    scheduleSync(request: ComboboxSyncRequest): () => void {
      const token = ++syncSeq;
      let cancelled = false;
      queueMicrotask(() => {
        if (cancelled || token !== syncSeq) return;
        syncComboboxDom({
          inputHostId: ids.inputHostId,
          inputRef: request.inputRef,
          autocomplete: request.autocomplete ?? "list",
          popups: [
            {
              open: request.open,
              listboxId: ids.listboxId,
              listboxHostId: ids.listboxHostId,
              listboxLabel: request.listboxLabel,
              activeOptionId: request.activeOptionId,
              options: request.options,
            },
          ],
        });
      });
      return () => {
        cancelled = true;
      };
    },
  };
}

/**
 * Schedules a cancellation-safe microtask DOM ARIA sync for a combobox input
 * that dynamically switches between multiple autocomplete trays (such as
 * `Composer`'s `FileMentionTray` and `SlashCommandTray`).
 */
export function scheduleMultiTrayComboboxSync(options: {
  readonly inputHostId: string;
  readonly inputRef?: unknown;
  readonly popups: readonly ComboboxPopupState[];
  readonly autocomplete?: ComboboxAutocomplete;
}): () => void {
  let cancelled = false;
  queueMicrotask(() => {
    if (cancelled) return;
    syncComboboxDom({
      inputHostId: options.inputHostId,
      inputRef: options.inputRef,
      autocomplete: options.autocomplete ?? "list",
      popups: options.popups,
    });
  });
  return () => {
    cancelled = true;
  };
}
