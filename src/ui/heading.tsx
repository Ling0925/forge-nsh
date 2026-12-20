import { split, Text } from "nsh";
import { textClasses } from "../theme";

export type HeadingLevel = 1 | 2 | 3 | 4;
export type HeadingVariant = "heading" | "subheading" | "title" | "section";
export type HeadingTone = "default" | "muted";

type BaseTextProps = Parameters<typeof Text>[0];

export type HeadingProps = Omit<BaseTextProps, "role" | "accessibilityLevel"> & {
  /** Semantic heading outline level (1–4), mapped to `accessibilityLevel`. Defaults to 2. */
  level?: HeadingLevel;
  /** Visual typography token from `textClasses`. Defaults according to `level`. */
  variant?: HeadingVariant;
  /** Optional text color tone for compact section headings (`section` variant). */
  tone?: HeadingTone;
};

const defaultVariantForLevel: Record<HeadingLevel, HeadingVariant> = {
  1: "heading",
  2: "subheading",
  3: "title",
  4: "section",
};

const variantClasses: Record<HeadingVariant, string> = {
  heading: textClasses.heading,
  subheading: textClasses.subheading,
  title: textClasses.title,
  section: "text-[12px] font-semibold leading-4 tracking-[-0.01em] text-foreground",
};

const mutedSectionClass = "text-[12px] font-semibold leading-4 text-muted-foreground";

/**
 * Shared semantic heading primitive wrapping NSH `Text` with `role="header"` and
 * `accessibilityLevel` (WCAG 2.2 SC 1.3.1 / ARIA12 / H69).
 * Visual typography is decoupled from outline level via `variant`.
 */
export function Heading(props: HeadingProps) {
  const [own, rest] = split(props, ["level", "variant", "tone", "class", "children"]);
  const level = (): HeadingLevel => own.level ?? 2;
  const variant = (): HeadingVariant => own.variant ?? defaultVariantForLevel[level()];
  const baseClass = () =>
    variant() === "section" && own.tone === "muted"
      ? mutedSectionClass
      : variantClasses[variant()];

  return (
    <Text
      {...rest}
      role="header"
      accessibilityLevel={level()}
      class={`${baseClass()} ${own.class ?? ""}`}
    >
      {own.children}
    </Text>
  );
}
