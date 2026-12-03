import { split, Text, View } from "nsh";
import type { JSX, ViewProps } from "nsh";
import { cardShadow, textClasses } from "../theme";

export interface CardProps extends ViewProps {
  elevated?: boolean;
  soft?: boolean;
}

export function Card(props: CardProps) {
  const [own, rest] = split(props, ["elevated", "soft", "class", "style", "children"]);
  return (
    <View
      {...rest}
      class={`rounded-(--radius-xl) border ${
        own.soft ? "border-border-subtle bg-surface-soft" : "border-border bg-card"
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
    <View {...rest} class={`gap-1 border-b border-border-subtle px-4 py-3 ${own.class ?? ""}`}>
      {own.children}
    </View>
  );
}

export function CardTitle(props: { children?: JSX.Element | string; class?: string }) {
  return <Text class={`${textClasses.title} ${props.class ?? ""}`}>{props.children}</Text>;
}

export function CardDescription(props: { children?: JSX.Element | string; class?: string }) {
  return <Text class={`${textClasses.secondary} ${props.class ?? ""}`}>{props.children}</Text>;
}

export function CardContent(props: ViewProps) {
  const [own, rest] = split(props, ["class", "children"]);
  return (
    <View {...rest} class={`gap-3.5 p-4 ${own.class ?? ""}`}>
      {own.children}
    </View>
  );
}

export function CardFooter(props: ViewProps) {
  const [own, rest] = split(props, ["class", "children"]);
  return (
    <View {...rest} class={`flex-row flex-wrap items-center justify-between gap-3 border-t border-border-subtle px-4 py-3 ${own.class ?? ""}`}>
      {own.children}
    </View>
  );
}
