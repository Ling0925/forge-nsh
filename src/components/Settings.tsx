import { effect, horizontalSizeClass, keymap, Scroll, setColorScheme, Text, View, type ViewRef } from "nsh";
import { ARIA_LABELS, ariaOpenSettingsSection } from "../copy";
import { prepareSettingsPage, requestCloseSettings, seedSettingsFormsFromCache } from "../settings";
import { resolveSettingsUnavailableAction, shouldAutoReloadSettingsOnReconnect } from "../shell-layout";
import {
  connectionState,
  coreSettings,
  focusComposer,
  manualReconnecting,
  settingsLoadError,
  settingsLoadState,
  settingsOpen,
  settingsSection,
  triggerManualReconnect,
  type SettingsSection,
} from "../store";
import { textClasses } from "../theme";
import {
  Badge,
  type BadgeTone,
  Button,
  hasOpenOverlay,
  Heading,
  Icon,
  type IconName,
  requestPendingFocusReturn,
  scheduleFocus,
  Surface,
} from "../ui";
import { GeneralSettings } from "./settings/GeneralSettings";
import { IntegrationsSettings } from "./settings/IntegrationsSettings";
import { ProviderSettings } from "./settings/ProviderSettings";
import { SecuritySettings } from "./settings/SecuritySettings";
import { SuperAgentSettings } from "./settings/SuperAgentSettings";

const sections: readonly {
  id: SettingsSection;
  title: string;
  icon: IconName;
}[] = [
  { id: "provider", title: "模型与来源", icon: "sparkles" },
  { id: "general", title: "通用设置", icon: "settings" },
  { id: "superagent", title: "超级代理", icon: "bot" },
  { id: "integrations", title: "集成与 MCP", icon: "layers" },
  { id: "security", title: "安全与配对", icon: "shield" },
];

function NavItem(props: { item: (typeof sections)[number] }) {
  const active = () => settingsSection() === props.item.id;
  return (
    <View class="relative flex-row items-center">
      <If when={active()}>
        <View class="pointer-events-none absolute left-0.5 z-10 h-4 w-[2px] rounded-full bg-foreground" />
      </If>
      <Button
        variant="nav"
        role="tab"
        selected={active()}
        onPress={() => settingsSection.set(props.item.id)}
        accessibilityLabel={ariaOpenSettingsSection(props.item.title)}
      >
        <View class="flex-row items-center gap-2.5">
          <Icon name={props.item.icon} size="xs" tone={active() ? "default" : "muted"} />
          <Text class={`text-[13px] leading-5 ${active() ? "font-semibold text-foreground" : "font-normal text-muted-foreground"}`}>
            {props.item.title}
          </Text>
        </View>
      </Button>
    </View>
  );
}

function statusBadge(): { tone: BadgeTone; label: string } | undefined {
  if (connectionState() !== "online") return { tone: "danger", label: "离线" };
  if (settingsLoadState() === "loading" && !coreSettings()) return { tone: "neutral", label: "加载中" };
  if (settingsLoadState() === "error" && !coreSettings()) return { tone: "danger", label: "不可用" };
  if (settingsSection() !== "provider") return undefined;
  return coreSettings()?.isConfigured
    ? { tone: "neutral", label: "已配置" }
    : { tone: "neutral", label: "未配置" };
}

function SettingsUnavailable() {
  const loading = () => settingsLoadState() === "loading";
  const action = () =>
    resolveSettingsUnavailableAction({
      connectionState: connectionState(),
      loading: loading(),
      reconnecting: manualReconnecting(),
    });
  return (
    <View class="flex-1 items-center justify-center p-12">
      <View class="max-w-[460px] items-center gap-6">
        <Icon name="alert" tone="muted" />
        <Heading level={2} variant="title" style={{ textAlign: "center" }}>
          {loading() ? "正在加载设置…" : connectionState() !== "online" ? "当前离线" : "设置暂不可用"}
        </Heading>
        <If when={!loading() && settingsLoadError() !== undefined}>
          <Text class={`${textClasses.secondary} text-center`} role="alert">
            {settingsLoadError()}
          </Text>
        </If>
        <Button
          variant="primary"
          size="sm"
          icon="refresh"
          label={action().label}
          busy={action().busy}
          disabled={action().disabled}
          accessibilityLabel={action().mode === "reconnect" ? ARIA_LABELS.reconnectNow : undefined}
          onPress={() => {
            if (action().mode === "reconnect") {
              void triggerManualReconnect().then((ok) => {
                if (ok && coreSettings() === undefined && settingsLoadState() !== "loading") {
                  void prepareSettingsPage();
                }
              });
              return;
            }
            void prepareSettingsPage();
          }}
        />
      </View>
    </View>
  );
}

async function handleCloseSettings(): Promise<void> {
  await requestCloseSettings();
  if (!settingsOpen()) {
    setColorScheme(coreSettings()?.theme ?? "system");
    requestPendingFocusReturn("settings", focusComposer);
  }
}

function SettingsRail(props: { backButtonRef?: (ref: ViewRef) => void }) {
  return (
    <View
      class="h-full border-r border-border-subtle bg-sidebar py-4"
      style={{ width: 224, flexShrink: 0 }}
      role="navigation"
      accessibilityLabel={ARIA_LABELS.settingsNav}
    >
      <View class="gap-3 px-4">
        <Button
          ref={(el) => props.backButtonRef?.(el)}
          variant="ghost"
          size="xs"
          icon="arrow-left"
          class="w-fit px-2"
          label="返回工作台"
          onPress={() => void handleCloseSettings()}
          accessibilityLabel={ARIA_LABELS.backToWorkbench}
        />
        <View class="flex-row items-center gap-2 px-1">
          <Icon name="settings" size="sm" />
          <Heading level={1} variant="title">系统设置</Heading>
        </View>
      </View>

      <View class="gap-1 px-2 pt-4" role="tablist" accessibilityLabel={ARIA_LABELS.settingsSections}>
        <Each of={sections} key={(item) => item.id}>
          {(item) => <NavItem item={item()} />}
        </Each>
      </View>
    </View>
  );
}

function SettingsContentHeader() {
  const current = () => sections.find((item) => item.id === settingsSection()) ?? sections[0];
  const badge = () => statusBadge();
  return (
    <View
      class="flex-row flex-wrap items-center justify-between gap-3 border-b border-border-subtle bg-background px-6 py-3"
      style={{ minHeight: 52 }}
    >
      <View class="min-w-0 flex-row items-center gap-2">
        <Icon name={current().icon} size="sm" tone="muted" />
        <Heading level={2} variant="title">{current().title}</Heading>
        <If when={badge() !== undefined}>
          <Badge dot tone={badge()!.tone} label={badge()!.label} />
        </If>
      </View>
      <Button
        variant="ghost"
        size="icon"
        busy={settingsLoadState() === "loading"}
        disabled={settingsLoadState() === "loading" || connectionState() !== "online"}
        onPress={() => void prepareSettingsPage()}
        accessibilityLabel={ARIA_LABELS.refreshSettings}
        tooltip="刷新"
      >
        <Icon
          name="refresh"
          size="sm"
          tone={settingsLoadState() === "loading" || connectionState() !== "online" ? "disabled" : "muted"}
        />
      </Button>
    </View>
  );
}

function CompactSettingsHeader(props: { backButtonRef?: (ref: ViewRef) => void }) {
  const badge = () => statusBadge();
  return (
    <View
      role="banner"
      accessibilityLabel="系统设置顶栏"
      class="gap-2 border-b border-border-subtle bg-background px-3 py-2"
    >
      <View class="flex-row items-center justify-between gap-2">
        <Button
          ref={(el) => props.backButtonRef?.(el)}
          variant="ghost"
          size="xs"
          icon="arrow-left"
          label="返回"
          onPress={() => void handleCloseSettings()}
          accessibilityLabel={ARIA_LABELS.backToWorkbench}
        />
        <View class="flex-row items-center gap-2">
          <Heading level={1} variant="title">系统设置</Heading>
          <If when={badge() !== undefined}>
            <Badge dot tone={badge()!.tone} label={badge()!.label} />
          </If>
        </View>
        <Button
          variant="ghost"
          size="icon"
          busy={settingsLoadState() === "loading"}
          disabled={settingsLoadState() === "loading" || connectionState() !== "online"}
          onPress={() => void prepareSettingsPage()}
          accessibilityLabel={ARIA_LABELS.refreshSettings}
        >
          <Icon
            name="refresh"
            size="sm"
            tone={settingsLoadState() === "loading" || connectionState() !== "online" ? "disabled" : "muted"}
          />
        </Button>
      </View>
      <Scroll
        horizontal
        class="w-full rounded-(--radius-lg) bg-surface-soft p-0.5"
        contentClass="flex-row items-center gap-1"
      >
        <View
          class="flex-row items-center gap-1"
          role="tablist"
          accessibilityLabel={ARIA_LABELS.settingsSections}
        >
          <Each of={sections} key={(item) => item.id}>
            {(item) => {
              const active = () => settingsSection() === item().id;
              return (
                <Button
                  variant={active() ? "secondary" : "ghost"}
                  size="xs"
                  role="tab"
                  icon={item().icon}
                  class={`shrink-0 px-2.5 ${active() ? "bg-surface-raised font-semibold" : ""}`}
                  label={item().title}
                  selected={active()}
                  onPress={() => settingsSection.set(item().id)}
                  accessibilityLabel={ariaOpenSettingsSection(item().title)}
                />
              );
            }}
          </Each>
        </View>
      </Scroll>
    </View>
  );
}

export function SettingsScreen() {
  let backButtonRef: ViewRef | undefined;
  queueMicrotask(() => {
    seedSettingsFormsFromCache();
    void prepareSettingsPage();
  });
  let prevConnectionState = connectionState();
  effect(() => {
    const next = connectionState();
    const shouldReload = shouldAutoReloadSettingsOnReconnect({
      prevConnectionState,
      nextConnectionState: next,
      settingsOpen: settingsOpen(),
      hasCoreSettings: coreSettings() !== undefined,
    });
    prevConnectionState = next;
    if (!shouldReload) return;
    queueMicrotask(() => {
      if (!settingsOpen() || connectionState() !== "online") return;
      if (coreSettings() === undefined) {
        void prepareSettingsPage();
      } else {
        seedSettingsFormsFromCache();
      }
    });
  });
  scheduleFocus(() => backButtonRef, { shouldFocus: () => settingsOpen() });
  keymap.bind("escape", () => {
    if (hasOpenOverlay()) return;
    void handleCloseSettings();
  });
  const isRegular = () => horizontalSizeClass() === "regular";
  return (
    <View class={`h-full w-full overflow-hidden bg-background ${isRegular() ? "flex-row" : "flex-col"}`}>
      <If
        when={isRegular()}
        else={<CompactSettingsHeader backButtonRef={(ref) => { backButtonRef = ref; }} />}
      >
        <SettingsRail backButtonRef={(ref) => { backButtonRef = ref; }} />
      </If>

      <View
        role="main"
        accessibilityLabel="系统设置内容"
        class="min-h-0 min-w-0 flex-1 bg-background"
      >
        <If when={isRegular()}>
          <SettingsContentHeader />
        </If>

        <If when={coreSettings() !== undefined} else={<SettingsUnavailable />}>
          <Scroll class="min-h-0 flex-1" contentClass={isRegular() ? "p-6" : "p-4"}>
            <View class="mx-auto w-full max-w-[740px] gap-8">
              <If when={settingsLoadState() === "error" && settingsLoadError() !== undefined}>
                <Surface variant="danger" class="flex-row items-center gap-2 p-3" role="alert">
                  <Icon name="alert" size="sm" tone="danger" />
                  <Text class="flex-1 text-[12px] leading-4 text-danger-foreground">
                    {settingsLoadError()}
                  </Text>
                </Surface>
              </If>
              <If when={settingsSection() === "provider"}>
                <ProviderSettings />
              </If>
              <If when={settingsSection() === "general"}>
                <GeneralSettings />
              </If>
              <If when={settingsSection() === "superagent"}>
                <SuperAgentSettings />
              </If>
              <If when={settingsSection() === "integrations"}>
                <IntegrationsSettings />
              </If>
              <If when={settingsSection() === "security"}>
                <SecuritySettings />
              </If>
            </View>
          </Scroll>
        </If>
      </View>
    </View>
  );
}
