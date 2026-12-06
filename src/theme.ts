import { colorScheme, token } from "nsh";
import type { TextViewClasses } from "nsh/base";

/**
 * 极简纯色视觉令牌：90%+ 中性灰阶、单一主强调色、4px 栅格、单层表面与克制留白。
 */
export const textClasses = {
  heading: "text-[18px] font-semibold leading-7 tracking-[-0.02em] text-foreground",
  subheading: "text-[16px] font-semibold leading-6 tracking-[-0.015em] text-foreground",
  title: "text-[14px] font-semibold leading-5 tracking-[-0.01em] text-foreground",
  body: "text-[14px] font-normal leading-6 text-foreground",
  bodySm: "text-[13px] font-normal leading-5 text-foreground",
  label: "text-[12px] font-medium leading-4 text-muted-foreground",
  secondary: "text-[12px] font-normal leading-4 text-muted-foreground",
  mono: "font-mono text-[12px] font-normal leading-5 text-secondary-foreground tabular-nums",
  stat: "font-mono text-[12px] font-medium leading-4 tabular-nums",
} as const;

export const motionClasses = {
  color: "transition-colors duration-150 motion-reduce:transition-none",
  opacity: "transition-opacity duration-150 motion-reduce:transition-none",
  all: "transition-all duration-150 motion-reduce:transition-none",
} as const;

export const focusRingClass = "focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2";

export const modalScrimClass = "bg-overlay-scrim";
export const popoverScrimClass = "bg-overlay-scrim-soft";

/** 桌面端次要操作按意图显隐：默认隐藏，悬停或聚焦时无位移显示。 */
export const intentRevealClass =
  "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-150 motion-reduce:transition-none";

export const surfaceClasses = {
  panel: "rounded-(--radius-xl) border border-border-subtle bg-card",
  soft: "rounded-(--radius-xl) bg-surface-soft",
  bordered: "rounded-(--radius-xl) border border-border bg-background",
  overlay: "rounded-(--radius-xl) border border-border bg-surface-overlay",
  code: "rounded-(--radius-lg) border border-code-border bg-code",
  danger: "rounded-(--radius-lg) border border-danger-border bg-danger-soft",
} as const;

/** 极轻中性接触阴影。 */
export function subtleShadow(): string {
  colorScheme();
  return `0 1px 2px ${token("shadow-color")}`;
}

/** 卡片两层轻中性投影。 */
export function cardShadow(): string {
  colorScheme();
  return `0 1px 2px ${token("shadow-color")}, 0 4px 12px ${token("shadow-ambient")}`;
}

/** 底部输入胶囊专用两层中性投影。 */
export function composerShadow(): string {
  colorScheme();
  return `0 1px 2px ${token("shadow-color")}, 0 8px 24px ${token("shadow-ambient")}`;
}

/** 浮层与弹窗专用两层中性投影。 */
export function elevatedShadow(): string {
  colorScheme();
  return `0 2px 6px ${token("shadow-color")}, 0 16px 40px ${token("shadow-ambient")}`;
}

export const markdownClasses: TextViewClasses = {
  root: "gap-3 text-[14px] leading-6 text-foreground",
  paragraph: "leading-6 text-foreground",
  heading: "font-semibold tracking-tight text-foreground",
  heading1: "pt-2 text-[18px] font-bold leading-7 text-foreground",
  heading2: "pt-2 text-[16px] font-semibold leading-6 text-foreground",
  heading3: "pt-1 text-[14px] font-semibold leading-6 text-foreground",
  strong: "font-semibold text-foreground",
  emphasis: "italic text-foreground",
  code: "rounded-[6px] border border-border bg-surface-raised px-1.5 py-0.5 font-mono text-[12.5px] leading-5 text-code-foreground",
  keyboard: "rounded-(--radius-sm) border border-border bg-surface-soft px-1.5 py-0.5 font-mono text-[12px] text-foreground",
  codeBlock: "my-1 overflow-hidden rounded-(--radius-lg) border border-code-border bg-code",
  codeBlockHeader: "top-2 right-2 gap-1 rounded-(--radius) border border-code-border bg-surface-overlay px-1.5 py-0.5",
  codeBlockScroll: "px-4 pb-3.5 pt-10",
  codeBlockCode: "font-mono text-[13px] leading-6 text-code-foreground",
  blockquote: "border-l-2 border-border-strong py-1 pl-4 text-muted-foreground",
  alert: "gap-2 rounded-(--radius-lg) bg-surface-soft px-4 py-3 text-foreground",
  alertNote: "text-foreground",
  alertTip: "text-foreground",
  alertImportant: "text-foreground",
  alertWarning: "text-foreground",
  alertCaution: "border border-danger-border bg-danger-soft text-danger-foreground",
  list: "gap-1.5",
  listItem: "gap-2",
  listMarker: "font-medium text-muted-foreground",
  link: "text-accent-text underline",
  table: "overflow-hidden rounded-(--radius-lg) border border-border",
  tableHead: "bg-surface-soft",
  tableRow: "border-border",
  tableCell: "px-3 py-2 text-[13px] leading-5 text-foreground",
  tableHeaderCell: "px-3 py-2 text-[13px] font-semibold leading-5 text-foreground",
  rule: "my-2 border-t border-border-subtle",
};
