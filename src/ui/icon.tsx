import { colorScheme, Image, split, token, View } from "nsh";
import type { ImageAsset } from "nsh";
import alertIcon from "../assets/icons/alert.svg";
import arrowDownIcon from "../assets/icons/arrow-down.svg";
import arrowLeftIcon from "../assets/icons/arrow-left.svg";
import arrowUpRightIcon from "../assets/icons/arrow-up-right.svg";
import boltIcon from "../assets/icons/bolt.svg";
import botIcon from "../assets/icons/bot.svg";
import brainIcon from "../assets/icons/brain.svg";
import checkIcon from "../assets/icons/check.svg";
import chevronDownIcon from "../assets/icons/chevron-down.svg";
import chevronRightIcon from "../assets/icons/chevron-right.svg";
import closeIcon from "../assets/icons/close.svg";
import codeIcon from "../assets/icons/code.svg";
import compassIcon from "../assets/icons/compass.svg";
import copyIcon from "../assets/icons/copy.svg";
import editIcon from "../assets/icons/edit.svg";
import fileIcon from "../assets/icons/file.svg";
import folderIcon from "../assets/icons/folder.svg";
import gitBranchIcon from "../assets/icons/git-branch.svg";
import inboxIcon from "../assets/icons/inbox.svg";
import infoIcon from "../assets/icons/info.svg";
import layersIcon from "../assets/icons/layers.svg";
import menuIcon from "../assets/icons/menu.svg";
import moreIcon from "../assets/icons/more.svg";
import panelRightIcon from "../assets/icons/panel-right.svg";
import pinIcon from "../assets/icons/pin.svg";
import plusIcon from "../assets/icons/plus.svg";
import refreshIcon from "../assets/icons/refresh.svg";
import searchIcon from "../assets/icons/search.svg";
import sendIcon from "../assets/icons/send.svg";
import settingsIcon from "../assets/icons/settings.svg";
import shieldIcon from "../assets/icons/shield.svg";
import sparklesIcon from "../assets/icons/sparkles.svg";
import stopIcon from "../assets/icons/stop.svg";
import terminalIcon from "../assets/icons/terminal.svg";
import trashIcon from "../assets/icons/trash.svg";

const ICONS = {
  alert: alertIcon,
  "arrow-down": arrowDownIcon,
  "arrow-left": arrowLeftIcon,
  "arrow-up-right": arrowUpRightIcon,
  bolt: boltIcon,
  bot: botIcon,
  brain: brainIcon,
  check: checkIcon,
  "chevron-down": chevronDownIcon,
  "chevron-right": chevronRightIcon,
  close: closeIcon,
  code: codeIcon,
  compass: compassIcon,
  copy: copyIcon,
  edit: editIcon,
  file: fileIcon,
  folder: folderIcon,
  "git-branch": gitBranchIcon,
  inbox: inboxIcon,
  info: infoIcon,
  layers: layersIcon,
  menu: menuIcon,
  more: moreIcon,
  "panel-right": panelRightIcon,
  pin: pinIcon,
  plus: plusIcon,
  refresh: refreshIcon,
  search: searchIcon,
  send: sendIcon,
  settings: settingsIcon,
  shield: shieldIcon,
  sparkles: sparklesIcon,
  stop: stopIcon,
  terminal: terminalIcon,
  trash: trashIcon,
} as const satisfies Record<string, ImageAsset>;

export type IconName = keyof typeof ICONS;
export type IconTone = "default" | "muted" | "accent" | "inverse" | "danger" | "success" | "warning" | "disabled";
export type IconSize = "xs" | "sm" | "md" | "lg" | "xl";

const ICON_METRICS: Record<IconSize, { frameClass: string; glyphSize: number }> = {
  xs: { frameClass: "size-3.5", glyphSize: 12 },
  sm: { frameClass: "size-4", glyphSize: 14 },
  md: { frameClass: "size-5", glyphSize: 16 },
  lg: { frameClass: "size-6", glyphSize: 20 },
  xl: { frameClass: "size-7", glyphSize: 24 },
};

function toneColor(tone: IconTone): string {
  // Read colorScheme reactively so icon tint updates on light/dark switches.
  colorScheme();
  switch (tone) {
    case "muted":
      return token("muted-foreground");
    case "accent":
      return token("primary");
    case "inverse":
      return token("primary-foreground");
    case "danger":
      return token("danger-foreground");
    case "success":
      return token("success-foreground");
    case "warning":
      return token("warning-foreground");
    case "disabled":
      return token("control-disabled-foreground");
    default:
      return token("foreground");
  }
}

export interface IconProps {
  name: IconName;
  tone?: IconTone;
  size?: IconSize;
  class?: string;
}

/** Reicon icon inside a compact transparent frame. */
export function Icon(props: IconProps) {
  const [own] = split(props, ["name", "tone", "size", "class"]);
  const metrics = () => ICON_METRICS[own.size ?? "sm"];
  return (
    <View class={`shrink-0 items-center justify-center ${metrics().frameClass} ${own.class ?? ""}`}>
      <Image
        src={ICONS[own.name]}
        style={{
          width: metrics().glyphSize,
          height: metrics().glyphSize,
          tintColor: toneColor(own.tone ?? "default"),
        }}
      />
    </View>
  );
}
