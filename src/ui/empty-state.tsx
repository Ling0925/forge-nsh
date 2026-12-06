import { Text, View } from "nsh";
import type { JSX } from "nsh";
import { textClasses } from "../theme";
import { Icon, type IconName, type IconTone } from "./icon";

export interface EmptyStateProps {
  icon: IconName;
  iconTone?: IconTone;
  title: string;
  description?: string;
  action?: JSX.Element;
  class?: string;
}

/** Standardized centered empty state with icon frame, title, description, and optional CTA. */
export function EmptyState(props: EmptyStateProps) {
  return (
    <View class={`flex-1 items-center justify-center gap-3 px-6 py-10 ${props.class ?? ""}`}>
      <View class="size-12 items-center justify-center rounded-(--radius-xl) border border-border-subtle bg-surface-soft">
        <Icon name={props.icon} size="md" tone={props.iconTone ?? "muted"} />
      </View>
      <View class="max-w-[280px] items-center gap-1">
        <Text class="text-[14px] font-semibold leading-5 text-foreground" style={{ textAlign: "center" }}>
          {props.title}
        </Text>
        <If when={props.description !== undefined}>
          <Text class={textClasses.secondary} style={{ textAlign: "center" }}>
            {props.description}
          </Text>
        </If>
      </View>
      <If when={props.action !== undefined}>
        <View class="pt-1">{props.action}</View>
      </If>
    </View>
  );
}
