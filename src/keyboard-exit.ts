/**
 * Pure keyboard shortcut & WCAG 2.1.2 focus-exit helpers shared by Composer,
 * TerminalPane, and FilesTab. Kept free of `nsh` runtime imports so unit tests
 * can import and verify it directly in Node.
 */

export interface KeyboardShortcutModifiers {
  readonly shift: boolean;
  readonly control: boolean;
  readonly alt: boolean;
  readonly platform: boolean;
}

export interface KeyboardShortcutEvent {
  readonly key: string;
  readonly modifiers: KeyboardShortcutModifiers;
}

export const FOCUS_EXIT_ESCAPE_WINDOW_MS = 1200;

export const TERMINAL_EXIT_HINT_ZH = "按 Ctrl+Shift+Esc 或先按 Esc 再按 Tab 移出终端焦点";
export const EDITOR_EXIT_HINT_ZH = "按 Ctrl+Shift+Esc 或先按 Esc 再按 Tab 移出编辑器焦点";

/**
 * Matches Mod+Shift+M (Cmd+Shift+M on macOS, Ctrl+Shift+M on Windows/Linux)
 * used to toggle Composer Build <-> Plan mode without intercepting Shift+Tab.
 */
export function isComposerModeToggleShortcut(event: KeyboardShortcutEvent): boolean {
  return (
    (event.key === "m" || event.key === "M")
    && event.modifiers.shift
    && (event.modifiers.platform || event.modifiers.control)
    && !event.modifiers.alt
  );
}

/**
 * Returns the captureKeys list for embedded keyboard-heavy widgets (Terminal,
 * Editor). Always captures `ctrl+shift+escape`; only captures `tab` during the
 * brief armed window right after a bare `Escape` keypress so normal Tab and Esc
 * inside shells, Vim, and code editors remain unaffected.
 */
export function resolveFocusExitCaptureKeys(escapeArmed: boolean): readonly string[] {
  return escapeArmed ? ["ctrl+shift+escape", "tab"] : ["ctrl+shift+escape"];
}

/**
 * Primary WCAG 2.1.2 / G21 exit hatch: Ctrl+Shift+Esc.
 */
export function isPrimaryFocusExitShortcut(event: KeyboardShortcutEvent): boolean {
  return (
    event.key === "Escape"
    && event.modifiers.control
    && event.modifiers.shift
    && !event.modifiers.alt
    && !event.modifiers.platform
  );
}

/**
 * Detects a bare Escape keypress (no modifiers) that arms the secondary
 * `Esc` -> `Tab` exit sequence for Windows keyboard/screen-reader users.
 */
export function isBareEscapeKey(event: KeyboardShortcutEvent): boolean {
  return (
    event.key === "Escape"
    && !event.modifiers.shift
    && !event.modifiers.control
    && !event.modifiers.alt
    && !event.modifiers.platform
  );
}

/**
 * Secondary WCAG 2.1.2 / G21 exit hatch: Tab pressed immediately after Esc.
 */
export function isSecondaryFocusExitTab(
  event: KeyboardShortcutEvent,
  escapeArmed: boolean,
): boolean {
  return (
    escapeArmed
    && event.key === "Tab"
    && !event.modifiers.control
    && !event.modifiers.alt
    && !event.modifiers.platform
  );
}

export function formatTerminalAccessibilityLabel(title?: string): string {
  const base = title?.trim() || "交互式终端";
  return `${base}（${TERMINAL_EXIT_HINT_ZH}）`;
}

export function formatEditorAccessibilityLabel(filePath: string | undefined, editing: boolean): string {
  const name = filePath?.trim() || "文件";
  const mode = editing ? "代码编辑器" : "代码预览";
  return `${name} ${mode}（${EDITOR_EXIT_HINT_ZH}）`;
}
