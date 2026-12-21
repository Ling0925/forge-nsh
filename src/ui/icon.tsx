import { effect, Image, platform, split, Text, View } from "nsh";
import type { ImageAsset } from "nsh";
import { reactiveToken } from "../theme";
import alertIcon from "../assets/icons/alert.svg";
import arrowDownIcon from "../assets/icons/arrow-down.svg";
import arrowLeftIcon from "../assets/icons/arrow-left.svg";
import arrowUpIcon from "../assets/icons/arrow-up.svg";
import arrowUpRightIcon from "../assets/icons/arrow-up-right.svg";
import boltIcon from "../assets/icons/bolt.svg";
import botIcon from "../assets/icons/bot.svg";
import brainIcon from "../assets/icons/brain.svg";
import checkIcon from "../assets/icons/check.svg";
import chevronDownIcon from "../assets/icons/chevron-down.svg";
import chevronLeftIcon from "../assets/icons/chevron-left.svg";
import chevronRightIcon from "../assets/icons/chevron-right.svg";
import closeIcon from "../assets/icons/close.svg";
import codeIcon from "../assets/icons/code.svg";
import compassIcon from "../assets/icons/compass.svg";
import copyIcon from "../assets/icons/copy.svg";
import diffIcon from "../assets/icons/diff.svg";
import editIcon from "../assets/icons/edit.svg";
import fileIcon from "../assets/icons/file.svg";
import folderIcon from "../assets/icons/folder.svg";
import gitBranchIcon from "../assets/icons/git-branch.svg";
import inboxIcon from "../assets/icons/inbox.svg";
import infoIcon from "../assets/icons/info.svg";
import kanbanIcon from "../assets/icons/kanban.svg";
import layersIcon from "../assets/icons/layers.svg";
import menuIcon from "../assets/icons/menu.svg";
import moreIcon from "../assets/icons/more.svg";
import panelLeftIcon from "../assets/icons/panel-left.svg";
import panelRightIcon from "../assets/icons/panel-right.svg";
import paperclipIcon from "../assets/icons/paperclip.svg";
import pinIcon from "../assets/icons/pin.svg";
import plusIcon from "../assets/icons/plus.svg";
import refreshIcon from "../assets/icons/refresh.svg";
import searchIcon from "../assets/icons/search.svg";
import sendIcon from "../assets/icons/send.svg";
import settingsIcon from "../assets/icons/settings.svg";
import shieldIcon from "../assets/icons/shield.svg";
import slidersIcon from "../assets/icons/sliders.svg";
import sparklesIcon from "../assets/icons/sparkles.svg";
import stopIcon from "../assets/icons/stop.svg";
import terminalIcon from "../assets/icons/terminal.svg";
import trashIcon from "../assets/icons/trash.svg";
import {
  applyDecorativeHidden,
  createDecorativeHostId,
} from "./a11y-primitives";
import {
  createInlineIconHostId,
  INLINE_ICON_NAMES,
  type InlineIconName,
  mountInlineIcon,
} from "./inline-icon";

const ICONS = {
  alert: alertIcon,
  "arrow-down": arrowDownIcon,
  "arrow-left": arrowLeftIcon,
  "arrow-up": arrowUpIcon,
  "arrow-up-right": arrowUpRightIcon,
  bolt: boltIcon,
  bot: botIcon,
  brain: brainIcon,
  check: checkIcon,
  "chevron-down": chevronDownIcon,
  "chevron-left": chevronLeftIcon,
  "chevron-right": chevronRightIcon,
  close: closeIcon,
  code: codeIcon,
  compass: compassIcon,
  copy: copyIcon,
  diff: diffIcon,
  edit: editIcon,
  file: fileIcon,
  folder: folderIcon,
  "git-branch": gitBranchIcon,
  inbox: inboxIcon,
  info: infoIcon,
  kanban: kanbanIcon,
  layers: layersIcon,
  menu: menuIcon,
  more: moreIcon,
  "panel-left": panelLeftIcon,
  "panel-right": panelRightIcon,
  paperclip: paperclipIcon,
  pin: pinIcon,
  plus: plusIcon,
  refresh: refreshIcon,
  search: searchIcon,
  send: sendIcon,
  settings: settingsIcon,
  shield: shieldIcon,
  sliders: slidersIcon,
  sparkles: sparklesIcon,
  stop: stopIcon,
  terminal: terminalIcon,
  trash: trashIcon,
} as const satisfies Record<string, ImageAsset>;

export type IconName = keyof typeof ICONS;
export type IconTone = "inherit" | "default" | "muted" | "accent" | "inverse" | "background" | "danger" | "success" | "warning" | "disabled";
export type IconSize = "xs" | "sm" | "md" | "lg" | "xl";

const ICON_METRICS: Record<IconSize, { frameClass: string; glyphSize: number }> = {
  xs: { frameClass: "size-4", glyphSize: 14 },
  sm: { frameClass: "size-5", glyphSize: 16 },
  md: { frameClass: "size-6", glyphSize: 18 },
  lg: { frameClass: "size-6", glyphSize: 20 },
  xl: { frameClass: "size-8", glyphSize: 24 },
};

const INLINE_TONE_CLASSES: Record<IconTone, string> = {
  inherit: "text-muted-foreground group-hover:text-foreground group-disabled:text-control-disabled-foreground",
  default: "text-foreground group-disabled:text-control-disabled-foreground",
  muted: "text-muted-foreground group-hover:text-foreground group-disabled:text-control-disabled-foreground",
  accent: "text-accent-text group-disabled:text-control-disabled-foreground",
  inverse: "text-primary-foreground group-disabled:text-control-disabled-foreground",
  background: "text-background group-disabled:text-control-disabled-foreground",
  danger: "text-danger-foreground group-disabled:text-control-disabled-foreground",
  success: "text-foreground group-disabled:text-control-disabled-foreground",
  warning: "text-accent-text group-disabled:text-control-disabled-foreground",
  disabled: "text-control-disabled-foreground",
};

function toneColor(tone: IconTone): string {
  // 响应式订阅主题切换，图标保持纯色单色系（不引入额外杂色）。
  switch (tone) {
    case "muted":
      return reactiveToken("muted-foreground");
    case "accent":
      return reactiveToken("accent-text");
    case "inverse":
      return reactiveToken("primary-foreground");
    case "background":
      return reactiveToken("background");
    case "danger":
      return reactiveToken("danger-foreground");
    case "success":
      return reactiveToken("foreground");
    case "warning":
      return reactiveToken("accent-text");
    case "disabled":
      return reactiveToken("control-disabled-foreground");
    default:
      return reactiveToken("foreground");
  }
}

export interface IconProps {
  name: IconName;
  tone?: IconTone;
  size?: IconSize;
  class?: string;
  /** Optional accessible label for standalone informative icons. Defaults to decorative (hidden). */
  accessibilityLabel?: string;
}

function isInlineIcon(name: IconName): name is InlineIconName {
  return (INLINE_ICON_NAMES as readonly string[]).includes(name);
}

interface InlineWebIconProps {
  name: InlineIconName;
  tone?: IconTone;
  size?: IconSize;
  class?: string;
  accessibilityLabel?: string;
}

function InlineWebIcon(props: InlineWebIconProps) {
  const [own] = split(props, ["name", "tone", "size", "class", "accessibilityLabel"]);
  const hostId = createInlineIconHostId(own.name);
  const metrics = () => ICON_METRICS[own.size ?? "sm"];
  const toneClass = () => INLINE_TONE_CLASSES[own.tone ?? "inherit"];
  const resolvedLabel = () => own.accessibilityLabel?.trim() ?? "";
  const isDecorative = () => resolvedLabel().length === 0;
  effect(() => {
    const name = own.name;
    if (!isInlineIcon(name)) return;
    const glyphSize = metrics().glyphSize;
    const decorative = isDecorative();
    const timer = setTimeout(() => {
      mountInlineIcon(hostId, name, glyphSize);
      applyDecorativeHidden(hostId, decorative);
    }, 0);
    return () => clearTimeout(timer);
  });
  return (
    <View class={`pointer-events-none shrink-0 items-center justify-center ${metrics().frameClass} ${own.class ?? ""}`}>
      <Text
        testID={hostId}
        accessibilityLabel={resolvedLabel()}
        onLayout={() => {
          const name = own.name;
          if (isInlineIcon(name)) {
            mountInlineIcon(hostId, name, metrics().glyphSize);
            applyDecorativeHidden(hostId, isDecorative());
          }
        }}
        style={{ width: metrics().glyphSize, height: metrics().glyphSize }}
        class={`shrink-0 ${toneClass()}`}
      >
        {"\u200B"}
      </Text>
    </View>
  );
}

/** Reicon icon inside a compact transparent frame. */
export function Icon(props: IconProps) {
  const [own] = split(props, ["name", "tone", "size", "class", "accessibilityLabel"]);
  const imageHostId = createDecorativeHostId("icon");
  const metrics = () => ICON_METRICS[own.size ?? "sm"];
  const useInlineWeb = () => platform.os === "web" && isInlineIcon(own.name);
  const resolvedLabel = () => own.accessibilityLabel?.trim() ?? "";
  const isDecorative = () => resolvedLabel().length === 0;

  effect(() => {
    if (useInlineWeb()) return;
    const decorative = isDecorative();
    const timer = setTimeout(() => applyDecorativeHidden(imageHostId, decorative), 0);
    return () => clearTimeout(timer);
  });

  return (
    <If
      when={useInlineWeb()}
      else={(
        <View
          testID={imageHostId}
          accessibilityLabel={resolvedLabel()}
          onLayout={() => applyDecorativeHidden(imageHostId, isDecorative())}
          class={`shrink-0 items-center justify-center ${metrics().frameClass} ${own.class ?? ""}`}
        >
          <Image
            accessibilityLabel={resolvedLabel()}
            src={ICONS[own.name]}
            style={{
              width: metrics().glyphSize,
              height: metrics().glyphSize,
              tintColor: toneColor(own.tone ?? "default"),
            }}
          />
        </View>
      )}
    >
      <InlineWebIcon
        name={own.name as InlineIconName}
        tone={own.tone}
        size={own.size}
        class={own.class}
        accessibilityLabel={own.accessibilityLabel}
      />
    </If>
  );
}
