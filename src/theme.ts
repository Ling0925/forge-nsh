import { batch, colorScheme, setTheme, signal, token } from "nsh";
import type { TextViewClasses } from "nsh/base";
import { normalizeThemePreset, resolveRuntimeTheme, type ThemePreset } from "./theme-presets";
import {
  buildResizeHandleClass,
  buildResizeHandleThumbClass,
  FOCUS_INSET_RING_CLASS,
  FOCUS_RING_CLASS,
  FOCUS_WITHIN_INSET_RING_CLASS,
  FOCUS_WITHIN_RING_CLASS,
  MOTION_ALL_CLASS,
  MOTION_COLOR_CLASS,
  MOTION_OPACITY_CLASS,
} from "./ui/focus";

export const themePreset = signal<ThemePreset>("default");
const themePresetRevision = signal(0);

/**
 * 统一同步运行时主题预设：先调用 setTheme() 更新底层 CSS 变量，再通知响应式订阅方，
 * 确保 reactiveToken() 在重算时始终读取到最新的运行时色板。
 */
export function syncRuntimeThemePreset(preset: ThemePreset): ThemePreset {
  const next = normalizeThemePreset(preset);
  let applied = false;
  try {
    setTheme(resolveRuntimeTheme(next));
    applied = true;
  } catch {
    // Keep current runtime theme if setTheme is unavailable before mount or in test hosts.
  }
  batch(() => {
    themePreset.set(next);
    if (applied) {
      themePresetRevision.update((rev) => rev + 1);
    }
  });
  return next;
}

/**
 * 响应式读取运行时主题令牌：同时订阅明暗模式（colorScheme）与主题预设（themePreset），
 * 确保切换 Default / Claude 预设或切换亮暗模式时立即同步更新。
 */
export function reactiveToken(name: string): string {
  colorScheme();
  themePreset();
  themePresetRevision();
  return token(name);
}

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
  color: MOTION_COLOR_CLASS,
  opacity: MOTION_OPACITY_CLASS,
  all: MOTION_ALL_CLASS,
} as const;

export const focusRingClass = FOCUS_RING_CLASS;
export const focusInsetRingClass = FOCUS_INSET_RING_CLASS;
export const focusWithinRingClass = FOCUS_WITHIN_RING_CLASS;
export const focusWithinInsetRingClass = FOCUS_WITHIN_INSET_RING_CLASS;
export const resizeHandleClass = buildResizeHandleClass();
export const resizeHandleThumbClass = buildResizeHandleThumbClass();

export const modalScrimClass = "bg-overlay-scrim";
export const popoverScrimClass = "bg-overlay-scrim-soft";

/** 支持细指针悬停时次要操作按意图显隐：默认隐藏，悬停或聚焦时无位移显示。 */
export const intentRevealClass =
  "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-150 motion-reduce:transition-none";

/** 根据悬停能力返回显隐类名：无悬停能力（触控设备）时常显，支持悬停时按意图显隐。 */
export function intentRevealClassFor(hoverCapable: boolean): string {
  return hoverCapable ? intentRevealClass : "";
}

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
  return `0 1px 2px ${reactiveToken("shadow-color")}`;
}

/** 卡片两层轻中性投影。 */
export function cardShadow(): string {
  return `0 1px 2px ${reactiveToken("shadow-color")}, 0 4px 12px ${reactiveToken("shadow-ambient")}`;
}

/** 底部输入胶囊专用两层中性投影。 */
export function composerShadow(): string {
  return `0 1px 2px ${reactiveToken("shadow-color")}, 0 8px 24px ${reactiveToken("shadow-ambient")}`;
}

/** 浮层与弹窗专用两层中性投影。 */
export function elevatedShadow(): string {
  return `0 2px 6px ${reactiveToken("shadow-color")}, 0 16px 40px ${reactiveToken("shadow-ambient")}`;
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
