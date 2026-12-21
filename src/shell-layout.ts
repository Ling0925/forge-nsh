export type ShellConnectionState = "connecting" | "online" | "offline";

export interface ConnectionBannerModel {
  readonly tone: "danger" | "neutral";
  readonly message: string;
  readonly actionLabel: string;
  readonly actionDisabled: boolean;
}

export interface SettingsUnavailableActionModel {
  readonly mode: "reconnect" | "retry";
  readonly label: string;
  readonly busy: boolean;
  readonly disabled: boolean;
}

export function shouldShowConnectionBanner(state: {
  readonly connectionState: ShellConnectionState;
  readonly needsPairing: boolean;
}): boolean {
  return !state.needsPairing && state.connectionState !== "online";
}

export function resolveConnectionBannerModel(state: {
  readonly connectionState: ShellConnectionState;
  readonly reconnecting: boolean;
}): ConnectionBannerModel {
  const isOffline = state.connectionState === "offline";
  return {
    tone: isOffline ? "danger" : "neutral",
    message: isOffline ? "连接已断开" : "正在重连…",
    actionLabel: state.reconnecting ? "重连中…" : "立即重连",
    actionDisabled: state.reconnecting,
  };
}

export function resolveToastHostTopClass(state: {
  readonly isRegular: boolean;
  readonly bannerVisible: boolean;
  readonly settingsOpen: boolean;
  readonly blockedBannerVisible?: boolean;
}): string {
  if (state.settingsOpen) {
    if (state.isRegular) {
      return state.bannerVisible ? "top-24" : "top-14";
    }
    return state.bannerVisible ? "top-36" : "top-28";
  }
  if (state.blockedBannerVisible) {
    return state.bannerVisible ? "top-36" : "top-24";
  }
  return state.bannerVisible ? "top-24" : "top-14";
}

export function resolveSettingsUnavailableAction(state: {
  readonly connectionState: ShellConnectionState;
  readonly loading: boolean;
  readonly reconnecting: boolean;
}): SettingsUnavailableActionModel {
  if (state.connectionState !== "online") {
    return {
      mode: "reconnect",
      label: state.reconnecting ? "重连中…" : "立即重连",
      busy: state.reconnecting,
      disabled: state.reconnecting,
    };
  }
  return {
    mode: "retry",
    label: state.loading ? "加载中…" : "重试",
    busy: state.loading,
    disabled: state.loading,
  };
}

export function shouldAutoReloadSettingsOnReconnect(state: {
  readonly prevConnectionState: ShellConnectionState;
  readonly nextConnectionState: ShellConnectionState;
  readonly settingsOpen: boolean;
  readonly hasCoreSettings: boolean;
}): boolean {
  return (
    state.prevConnectionState !== "online" &&
    state.nextConnectionState === "online" &&
    state.settingsOpen &&
    !state.hasCoreSettings
  );
}
