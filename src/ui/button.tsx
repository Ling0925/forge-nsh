import { split, Text } from "nsh";
import type { JSX } from "nsh";
import { Button as BaseButton, type ButtonProps } from "nsh/base";
import { focusRingClass, motionClasses } from "../theme";
import { Icon, type IconName, type IconSize, type IconTone } from "./icon";

export type ButtonVariant = "primary" | "secondary" | "outline" | "ghost" | "danger" | "nav";
export type ButtonSize = "xs" | "sm" | "md" | "icon";

export interface UiButtonProps extends ButtonProps {
  variant?: ButtonVariant;
  size?: ButtonSize;
  label?: string;
  icon?: IconName;
  children?: JSX.Element;
}

const baseClass = `group flex-row items-center justify-center gap-1.5 rounded-(--radius) font-medium ${motionClasses.color} ${focusRingClass} disabled:text-control-disabled-foreground`;

const variantClasses: Record<ButtonVariant, string> = {
  primary: "border border-primary-hover/40 bg-primary text-primary-foreground enabled:hover:bg-primary-hover enabled:active:bg-primary-active disabled:border-transparent disabled:bg-control-disabled",
  secondary: "border border-border bg-secondary text-secondary-foreground enabled:hover:border-border-strong enabled:hover:bg-surface-hover enabled:active:bg-surface-pressed disabled:border-transparent disabled:bg-control-disabled",
  outline: "border border-border bg-transparent text-foreground enabled:hover:border-border-strong enabled:hover:bg-surface-hover enabled:active:bg-surface-pressed disabled:border-border-subtle disabled:bg-transparent",
  ghost: "border border-transparent bg-transparent text-muted-foreground enabled:hover:bg-surface-hover enabled:hover:text-foreground enabled:active:bg-surface-pressed",
  danger: "border border-danger-border bg-danger-soft text-danger-foreground enabled:hover:bg-danger-hover disabled:border-border-subtle disabled:bg-control-disabled",
  nav: "w-full items-stretch justify-start border border-transparent bg-transparent px-2 py-1.5 text-left enabled:hover:bg-surface-hover enabled:active:bg-surface-pressed selected:border-border-subtle selected:bg-sidebar-accent selected:hover:bg-sidebar-accent",
};

const sizeClasses: Record<ButtonSize, string> = {
  xs: "min-h-6 px-2 py-0.5",
  sm: "min-h-7 px-2.5 py-1",
  md: "min-h-8 px-3 py-1",
  icon: "size-7 min-h-7 p-0",
};

const labelSizeClasses: Record<ButtonSize, string> = {
  xs: "text-[11px] leading-4",
  sm: "text-[12px] leading-4",
  md: "text-[12px] leading-4",
  icon: "text-[12px] leading-4",
};

const iconSizeMap: Record<ButtonSize, IconSize> = {
  xs: "xs",
  sm: "sm",
  md: "sm",
  icon: "sm",
};

const labelVariantClasses: Record<ButtonVariant, string> = {
  primary: "text-primary-foreground group-disabled:text-control-disabled-foreground",
  secondary: "text-secondary-foreground group-disabled:text-control-disabled-foreground",
  outline: "text-foreground group-disabled:text-control-disabled-foreground",
  ghost: "text-muted-foreground group-hover:text-foreground group-disabled:text-control-disabled-foreground",
  danger: "text-danger-foreground group-disabled:text-control-disabled-foreground",
  nav: "text-foreground group-disabled:text-control-disabled-foreground",
};

function iconToneFor(variant: ButtonVariant, disabled: boolean | undefined): IconTone {
  if (disabled) return "disabled";
  if (variant === "primary") return "inverse";
  if (variant === "danger") return "danger";
  if (variant === "ghost") return "muted";
  return "default";
}

function sizeClass(size: ButtonSize | undefined): string {
  return sizeClasses[size ?? "md"];
}

function textClass(variant: ButtonVariant | undefined, size: ButtonSize | undefined): string {
  return `font-medium ${labelSizeClasses[size ?? "md"]} ${labelVariantClasses[variant ?? "primary"]}`;
}

/** Styled button over `nsh/base`'s Button on a compact 4px grid with Reicon support. */
export function Button(props: UiButtonProps) {
  const [own, rest] = split(props, ["variant", "size", "label", "icon", "class", "children"]);
  const variant = () => own.variant ?? "primary";
  const size = () => own.size ?? "md";
  return (
    <BaseButton
      {...rest}
      class={`${baseClass} ${sizeClass(size())} ${variantClasses[variant()]} ${own.class ?? ""}`}
    >
      <If when={own.icon !== undefined}>
        <Icon name={own.icon!} size={iconSizeMap[size()]} tone={iconToneFor(variant(), rest.disabled)} />
      </If>
      {own.label !== undefined
        ? <Text class={textClass(variant(), size())}>{own.label}</Text>
        : own.children}
    </BaseButton>
  );
}
