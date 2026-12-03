import { colorScheme, token } from "nsh";
import type { TextViewClasses } from "nsh/base";

/**
 * Shared presentation tokens: compact ~12px desktop typography,
 * 90% neutral monochrome surfaces, single primary accent, crisp hairline surfaces.
 */
export const textClasses = {
  title: "text-[13px] font-medium leading-5 tracking-tight text-foreground",
  heading: "text-[14px] font-semibold leading-5 tracking-tight text-foreground",
  body: "text-[12.5px] font-normal leading-[19px] text-foreground",
  bodySm: "text-[12px] font-normal leading-4 text-foreground",
  secondary: "text-[11px] font-normal leading-4 text-muted-foreground",
  mono: "font-mono text-[11.5px] font-normal leading-4 text-secondary-foreground",
} as const;

export const motionClasses = {
  color: "transition-colors duration-150 motion-reduce:transition-none",
  opacity: "transition-opacity duration-150 motion-reduce:transition-none",
  all: "transition-all duration-150 motion-reduce:transition-none",
} as const;

export const focusRingClass = "focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2";

/** Desktop secondary-control visibility: hidden at rest, revealed on hover/focus without layout shift. */
export const intentRevealClass =
  "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-150 motion-reduce:transition-none";

export const surfaceClasses = {
  panel: "rounded-(--radius-xl) border border-border bg-card",
  soft: "rounded-(--radius-xl) border border-border-subtle bg-surface-soft",
  bordered: "rounded-(--radius-xl) border border-border bg-background",
  overlay: "rounded-(--radius-xl) border border-border bg-surface-overlay",
  code: "rounded-(--radius-lg) border border-code-border bg-code",
  danger: "rounded-(--radius-lg) border border-danger-border bg-danger-soft",
} as const;

/** Hairline tactile shadow for Linear buttons & active segmented pills. */
export function subtleShadow(): string {
  colorScheme();
  return `0 1px 2px ${token("shadow-color")}`;
}

/** Machined card elevation for Linear cards and floating command composer. */
export function cardShadow(): string {
  colorScheme();
  return `0 2px 8px ${token("shadow-color")}, 0 1px 2px ${token("shadow-color")}`;
}

/** Deep obsidian elevation reserved for dialogs, command palette, menus, and toasts. */
export function elevatedShadow(): string {
  colorScheme();
  return `0 16px 40px ${token("shadow-color")}, 0 4px 12px ${token("shadow-color")}`;
}

export const markdownClasses: TextViewClasses = {
  root: "gap-2.5 text-[12px] leading-[18px] text-foreground",
  paragraph: "leading-[18px] text-foreground",
  heading: "font-semibold tracking-tight text-foreground",
  heading1: "pt-1.5 text-[14px] font-bold leading-5 text-foreground",
  heading2: "pt-1 text-[13px] font-semibold leading-5 text-foreground",
  heading3: "text-[12px] font-semibold leading-[18px] text-foreground",
  strong: "font-semibold text-foreground",
  emphasis: "italic text-foreground",
  code: "rounded-(--radius-sm) bg-code px-1 py-0.5 font-mono text-[11px] text-foreground",
  keyboard: "rounded-(--radius-sm) border border-border bg-surface-soft px-1 py-0.5 font-mono text-[11px] text-foreground",
  codeBlock: "overflow-hidden rounded-(--radius-lg) border border-code-border bg-code",
  codeBlockHeader: "bg-surface-soft",
  codeBlockCode: "font-mono text-[11.5px] leading-[17px] text-code-foreground",
  blockquote: "border-l-2 border-border-strong py-0.5 pl-3 text-muted-foreground",
  alert: "gap-1.5 rounded-(--radius-lg) bg-surface-soft px-3 py-2 text-foreground",
  alertNote: "text-foreground",
  alertTip: "text-foreground",
  alertImportant: "text-foreground",
  alertWarning: "text-foreground",
  alertCaution: "border border-danger-border bg-danger-soft text-danger-foreground",
  list: "gap-1",
  listItem: "gap-1.5",
  listMarker: "font-medium text-muted-foreground",
  link: "text-primary underline",
  table: "overflow-hidden rounded-(--radius-lg) border border-border",
  tableHead: "bg-surface-soft",
  tableRow: "border-border",
  tableCell: "px-2 py-1 text-[11.5px] leading-4 text-foreground",
  tableHeaderCell: "px-2 py-1 text-[11.5px] font-semibold leading-4 text-foreground",
  rule: "my-1.5 border-t border-border-subtle",
};
