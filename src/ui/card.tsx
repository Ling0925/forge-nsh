import { split, Text, View } from "nsh";
import type { JSX, ViewProps } from "nsh";
import { cardShadow, textClasses } from "../theme";
import { Heading, type HeadingLevel, type HeadingVariant } from "./heading";

export interface CardProps extends ViewProps {
  elevated?: boolean;
  soft?: boolean;
}

/** 单层表面卡片：用清晰留白替代多余分割线与嵌套框。 */
export function Card(props: CardProps) {
  const [own, rest] = split(props, ["elevated", "soft", "class", "style", "children"]);
  return (
    <View
      {...rest}
      class={`rounded-(--radius-xl) ${
        own.soft
          ? "bg-surface-soft"
          : own.elevated
            ? "border border-border bg-card"
            : "border border-border-subtle bg-card"
      } ${own.class ?? ""}`}
      style={own.elevated ? { boxShadow: cardShadow(), ...(typeof own.style === "object" && own.style ? own.style : {}) } : own.style}
    >
      {own.children}
    </View>
  );
}

export function CardHeader(props: ViewProps) {
  const [own, rest] = split(props, ["class", "children"]);
  return (
    <View {...rest} class={`gap-1.5 px-6 pt-6 pb-2 ${own.class ?? ""}`}>
      {own.children}
    </View>
  );
}

export function CardTitle(props: {
  children?: JSX.Element | string;
  class?: string;
  level?: HeadingLevel;
  variant?: HeadingVariant;
}) {
  return (
    <Heading level={props.level ?? 3} variant={props.variant ?? "title"} class={props.class}>
      {props.children}
    </Heading>
  );
}

export function CardDescription(props: { children?: JSX.Element | string; class?: string }) {
  return <Text class={`${textClasses.secondary} ${props.class ?? ""}`}>{props.children}</Text>;
}

export function CardContent(props: ViewProps) {
  const [own, rest] = split(props, ["class", "children"]);
  return (
    <View {...rest} class={`gap-4 px-6 py-4 ${own.class ?? ""}`}>
      {own.children}
    </View>
  );
}

export function CardFooter(props: ViewProps) {
  const [own, rest] = split(props, ["class", "children"]);
  return (
    <View {...rest} class={`flex-row flex-wrap items-center justify-between gap-3 px-6 pt-2 pb-6 ${own.class ?? ""}`}>
      {own.children}
    </View>
  );
}
