import { effect, horizontalSizeClass, split, Text } from "nsh";
import type { JSX } from "nsh";
import { Button as BaseButton, type ButtonProps } from "nsh/base";
import { focusRingClass, motionClasses } from "../theme";
import { createAriaId, syncAriaAttributes } from "./aria";
import { Icon, type IconName, type IconSize, type IconTone } from "./icon";

export type ButtonVariant = "primary" | "monochrome" | "secondary" | "outline" | "ghost" | "danger" | "nav";
export type ButtonSize = "xs" | "sm" | "md" | "icon";

export interface UiButtonProps extends ButtonProps {
  variant?: ButtonVariant;
  size?: ButtonSize;
  label?: string;
  labelClass?: string;
  icon?: IconName;
  /** Programmatically exposes `aria-expanded` on drawer/disclosure triggers. */
  expanded?: boolean;
  /** Programmatically exposes `aria-pressed` on toggle buttons. */
  pressed?: boolean;
  /** Associates the button with a controlled element ID (`aria-controls`). */
  controls?: string;
  children?: JSX.Element;
}

const baseClass = `group flex-row items-center justify-center gap-2 rounded-(--radius) font-medium ${motionClasses.color} ${focusRingClass} disabled:text-control-disabled-foreground`;

const variantClasses: Record<ButtonVariant, string> = {
  primary: "border border-transparent bg-primary text-primary-foreground enabled:hover:bg-primary-hover enabled:active:bg-primary-active disabled:bg-control-disabled",
  monochrome: "border border-transparent bg-foreground text-background enabled:hover:bg-foreground/90 enabled:active:bg-foreground/80 disabled:bg-control-disabled",
  secondary: "border border-border bg-secondary text-secondary-foreground enabled:hover:border-border-strong enabled:hover:bg-surface-hover enabled:active:bg-surface-pressed disabled:border-transparent disabled:bg-control-disabled",
  outline: "border border-border bg-transparent text-foreground enabled:hover:border-border-strong enabled:hover:bg-surface-soft enabled:active:bg-surface-hover disabled:border-border-subtle disabled:bg-transparent",
  ghost: "border border-transparent bg-transparent text-muted-foreground enabled:hover:bg-surface-hover enabled:hover:text-foreground enabled:active:bg-surface-pressed enabled:active:text-foreground",
  danger: "border border-danger-border bg-danger-soft text-danger-foreground enabled:hover:bg-danger-hover disabled:border-border-subtle disabled:bg-control-disabled",
  nav: "w-full items-stretch justify-start border border-transparent bg-transparent px-3 py-2 text-left enabled:hover:bg-surface-hover enabled:active:bg-surface-pressed selected:bg-sidebar-accent selected:hover:bg-sidebar-accent",
};

const sizeClasses: Record<ButtonSize, string> = {
  xs: "min-h-8 px-2.5 py-1",
  sm: "min-h-8 px-3 py-1",
  md: "min-h-9 px-4 py-2",
  icon: "size-8 min-h-8 p-0",
};

const compactSizeClasses: Record<ButtonSize, string> = {
  xs: "min-h-9 px-3 py-1.5",
  sm: "min-h-9 px-3.5 py-1.5",
  md: "min-h-9 px-4 py-2",
  icon: "size-9 min-h-9 p-0",
};

const labelSizeClasses: Record<ButtonSize, string> = {
  xs: "text-[12px] leading-4",
  sm: "text-[13px] leading-4",
  md: "text-[14px] leading-5",
  icon: "text-[13px] leading-4",
};

const iconSizeMap: Record<ButtonSize, IconSize> = {
  xs: "xs",
  sm: "sm",
  md: "md",
  icon: "sm",
};

const labelVariantClasses: Record<ButtonVariant, string> = {
  primary: "text-primary-foreground group-disabled:text-control-disabled-foreground",
  monochrome: "text-background group-disabled:text-control-disabled-foreground",
  secondary: "text-secondary-foreground group-disabled:text-control-disabled-foreground",
  outline: "text-foreground group-disabled:text-control-disabled-foreground",
  ghost: "text-muted-foreground group-hover:text-foreground group-active:text-foreground group-disabled:text-control-disabled-foreground",
  danger: "text-danger-foreground group-disabled:text-control-disabled-foreground",
  nav: "text-foreground group-disabled:text-control-disabled-foreground",
};

function iconToneFor(variant: ButtonVariant, disabled: boolean | undefined): IconTone {
  if (disabled) return "disabled";
  if (variant === "primary") return "inverse";
  if (variant === "monochrome") return "background";
  if (variant === "danger") return "danger";
  if (variant === "ghost") return "muted";
  return "default";
}

function sizeClass(size: ButtonSize | undefined): string {
  const resolved = size ?? "md";
  return horizontalSizeClass() === "regular" ? sizeClasses[resolved] : compactSizeClasses[resolved];
}

function textClass(variant: ButtonVariant | undefined, size: ButtonSize | undefined): string {
  return `font-medium ${labelSizeClasses[size ?? "md"]} ${labelVariantClasses[variant ?? "primary"]}`;
}

/** 遵循 4px 栅格与无障碍触控尺寸的纯色极简按钮。 */
export function Button(props: UiButtonProps) {
  const [own, rest] = split(props, [
    "variant",
    "size",
    "label",
    "labelClass",
    "icon",
    "expanded",
    "pressed",
    "controls",
    "class",
    "children",
  ]);
  const variant = () => own.variant ?? "primary";
  const size = () => own.size ?? "md";
  const autoTestId = createAriaId("button-aria");
  const hasAriaState = () =>
    own.expanded !== undefined || own.pressed !== undefined || own.controls !== undefined;
  const resolvedTestId = () => rest.testID ?? (hasAriaState() ? autoTestId : undefined);

  effect(() => {
    const tid = resolvedTestId();
    if (!tid || !hasAriaState()) return;
    const attrs = {
      "aria-expanded": own.expanded,
      "aria-pressed": own.pressed,
      "aria-controls": own.controls,
    };
    const timer = setTimeout(() => {
      syncAriaAttributes(tid, attrs);
    }, 0);
    return () => clearTimeout(timer);
  });

  return (
    <BaseButton
      {...rest}
      testID={resolvedTestId()}
      class={`${baseClass} ${sizeClass(size())} ${variantClasses[variant()]} ${own.class ?? ""}`}
    >
      <If when={own.icon !== undefined}>
        <Icon name={own.icon!} size={iconSizeMap[size()]} tone={iconToneFor(variant(), rest.disabled)} />
      </If>
      {own.label !== undefined
        ? <Text class={`${textClass(variant(), size())} ${own.labelClass ?? ""}`}>{own.label}</Text>
        : own.children}
    </BaseButton>
  );
}
