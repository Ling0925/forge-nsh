import { horizontalSizeClass, split, Text, View } from "nsh";
import type { JSX } from "nsh";
import { Input, type InputProps } from "nsh/base";
import type { SaveStatus } from "../../settings/common";
import { focusRingClass } from "../../theme";
import { Heading, type HeadingLevel } from "../../ui/heading";
import { Icon } from "../../ui/icon";
import { StatusMessage } from "../../ui/live-region";
import { Surface } from "../../ui/surface";

export function SettingsInput(props: InputProps & { invalid?: boolean }) {
  const [own, rest] = split(props, ["invalid", "readonly", "class"]);
  return (
    <Input
      {...rest}
      readonly={own.readonly}
      class={`${horizontalSizeClass() === "regular" ? "min-h-8" : "min-h-9"} w-full rounded-(--radius) border px-3 py-1.5 text-[13px] leading-5 caret-foreground placeholder:text-dim-foreground selection:bg-selection ${
        own.readonly
          ? "border-border-subtle bg-control-disabled text-control-disabled-foreground"
          : `${own.invalid ? "border-danger" : "border-input"} bg-background text-foreground`
      } ${focusRingClass} ${own.class ?? ""}`}
    />
  );
}

export function Field(props: {
  label: string;
  error?: string;
  children?: JSX.Element;
}) {
  return (
    <View class="min-w-0 gap-1.5" role="group">
      <Text class="text-[13px] font-medium leading-5 text-foreground">{props.label}</Text>
      {props.children}
      <If when={props.error !== undefined}>
        <Text class="text-[12px] leading-4 text-danger-foreground" role="alert">
          {props.error}
        </Text>
      </If>
    </View>
  );
}

/** Borderless single-layer settings section separated by clean spacing. */
export function SettingsGroup(props: {
  title: string;
  level?: HeadingLevel;
  actions?: JSX.Element;
  children?: JSX.Element;
}) {
  return (
    <View class="gap-4">
      <View class="flex-row flex-wrap items-center justify-between gap-3">
        <Heading level={props.level ?? 2} variant="subheading">{props.title}</Heading>
        {props.actions}
      </View>
      <View class="gap-4">{props.children}</View>
    </View>
  );
}

const statusDot: Record<SaveStatus["state"], string> = {
  idle: "bg-muted-foreground",
  saving: "bg-foreground animate-pulse motion-reduce:animate-none",
  saved: "bg-foreground",
  error: "bg-danger",
};

const statusText: Record<SaveStatus["state"], string> = {
  idle: "text-muted-foreground",
  saving: "text-foreground",
  saved: "text-foreground",
  error: "text-danger-foreground",
};

export function SaveStatusLine(props: { status: SaveStatus; idleText?: string }) {
  const text = () => props.status.message ?? (
    props.status.state === "saving"
      ? "正在保存…"
      : props.status.state === "saved"
        ? "已保存"
        : props.status.state === "error"
          ? "未保存"
          : props.idleText ?? ""
  );
  return (
    <StatusMessage
      politeness={props.status.state === "error" ? "assertive" : "polite"}
      when={text().length > 0}
    >
      <View class="min-h-5 flex-row items-center gap-1.5">
        <View class={`size-1.5 rounded-full ${statusDot[props.status.state]}`} />
        <Text class={`text-[12px] leading-4 ${statusText[props.status.state]}`}>{text()}</Text>
      </View>
    </StatusMessage>
  );
}

export function ValidationList(props: { errors: readonly string[] }) {
  return (
    <If when={props.errors.length > 0}>
      <Surface variant="danger" class="gap-1.5 p-3" role="alert">
        <View class="flex-row items-center gap-1.5">
          <Icon name="alert" size="xs" tone="danger" />
          <Text class="text-[12px] font-semibold leading-4 text-danger-foreground">
            请检查以下配置项
          </Text>
        </View>
        <Each of={props.errors} key={(error) => error}>
          {(error) => <Text class="text-[12px] leading-4 text-danger-foreground">• {error()}</Text>}
        </Each>
      </Surface>
    </If>
  );
}
