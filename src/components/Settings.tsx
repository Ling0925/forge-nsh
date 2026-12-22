import { effect, horizontalSizeClass, keymap, Scroll, Text, View, type ViewRef } from "nsh";
import { ARIA_LABELS, ariaOpenSettingsSection } from "../copy";
import {
  isSettingsSectionDirty,
  prepareSettingsPage,
  requestCloseSettings,
  seedSettingsFormsFromCache,
  SETTINGS_SECTION_TITLES,
} from "../settings";
import { resolveSettingsUnavailableAction, shouldAutoReloadSettingsOnReconnect } from "../shell-layout";
import {
  connectionState,
  coreSettings,
  manualReconnecting,
  settingsLoadError,
  settingsLoadState,
  settingsOpen,
  settingsSection,
  triggerManualReconnect,
  type SettingsSection,
} from "../store";
import { focusRingClass, motionClasses, textClasses } from "../theme";
import {
  Badge,
  type BadgeTone,
  Button,
  hasOpenOverlay,
  Heading,
  Icon,
  type IconName,
  scheduleFocus,
  StatusMessage,
  Surface,
  Tab,
  TabPanel,
  Tabs,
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
  { id: "provider", title: SETTINGS_SECTION_TITLES.provider, icon: "sparkles" },
  { id: "general", title: SETTINGS_SECTION_TITLES.general, icon: "settings" },
  { id: "superagent", title: SETTINGS_SECTION_TITLES.superagent, icon: "bot" },
  { id: "integrations", title: SETTINGS_SECTION_TITLES.integrations, icon: "layers" },
  { id: "security", title: SETTINGS_SECTION_TITLES.security, icon: "shield" },
];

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
        <StatusMessage politeness="polite">
          <Heading level={2} variant="title" style={{ textAlign: "center" }}>
            {loading() ? "正在加载设置…" : connectionState() !== "online" ? "当前离线" : "设置暂不可用"}
          </Heading>
        </StatusMessage>
        <StatusMessage
          politeness="assertive"
          when={!loading() && settingsLoadError() !== undefined}
          class={!loading() && settingsLoadError() !== undefined ? undefined : "sr-only"}
          textClass={`${textClasses.secondary} text-center`}
          message={!loading() ? settingsLoadError() : ""}
        />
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
}

function SettingsRail(props: { backButtonRef?: (ref: ViewRef) => void }) {
  const tabRefs = new Map<SettingsSection, ViewRef>();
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

      <Tabs
        items={sections}
        activeId={settingsSection()}
        onSelect={(id) => settingsSection.set(id)}
        orientation="vertical"
        accessibilityLabel={ARIA_LABELS.settingsSections}
        getTabRef={(id) => tabRefs.get(id)}
        class="gap-1 px-2 pt-4"
      >
        <Each of={sections} key={(item) => item.id}>
          {(item) => {
            const active = () => settingsSection() === item().id;
            const dirty = () => isSettingsSectionDirty(item().id);
            return (
              <Tab
                ref={(el) => { tabRefs.set(item().id, el); }}
                selected={active()}
                tabId={`settings-tab-${item().id}`}
                controls={`settings-panel-${item().id}`}
                onPress={() => settingsSection.set(item().id)}
                accessibilityLabel={ariaOpenSettingsSection(item().title, dirty())}
                class={`relative w-full min-h-9 flex-row items-center justify-between gap-2 rounded-(--radius) border border-transparent bg-transparent px-3 py-2 text-left ${motionClasses.color} ${focusRingClass} hover:bg-surface-hover active:bg-surface-pressed selected:bg-sidebar-accent selected:hover:bg-sidebar-accent`}
              >
                <If when={active()}>
                  <View class="pointer-events-none absolute left-0.5 z-10 h-4 w-[2px] rounded-full bg-foreground" />
                </If>
                <View class="min-w-0 flex-1 flex-row items-center gap-2.5">
                  <Icon name={item().icon} size="xs" tone={active() ? "default" : "muted"} />
                  <Text class={`text-[13px] leading-5 ${active() ? "font-semibold text-foreground" : "font-normal text-muted-foreground"}`}>
                    {item().title}
                  </Text>
                </View>
                <If when={dirty()}>
                  <View class="size-1.5 shrink-0 rounded-full bg-primary" />
                </If>
              </Tab>
            );
          }}
        </Each>
      </Tabs>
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
        onPress={() => void prepareSettingsPage({ manual: true })}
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
  const tabRefs = new Map<SettingsSection, ViewRef>();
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
          onPress={() => void prepareSettingsPage({ manual: true })}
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
        <Tabs
          items={sections}
          activeId={settingsSection()}
          onSelect={(id) => settingsSection.set(id)}
          orientation="horizontal"
          accessibilityLabel={ARIA_LABELS.settingsSections}
          getTabRef={(id) => tabRefs.get(id)}
          class="flex-row items-center gap-1"
        >
          <Each of={sections} key={(item) => item.id}>
            {(item) => {
              const active = () => settingsSection() === item().id;
              const dirty = () => isSettingsSectionDirty(item().id);
              return (
                <Tab
                  ref={(el) => { tabRefs.set(item().id, el); }}
                  selected={active()}
                  tabId={`settings-tab-${item().id}`}
                  controls={`settings-panel-${item().id}`}
                  onPress={() => settingsSection.set(item().id)}
                  accessibilityLabel={ariaOpenSettingsSection(item().title, dirty())}
                  class={`shrink-0 min-h-9 flex-row items-center justify-center gap-2 rounded-(--radius) border px-2.5 py-1.5 ${motionClasses.color} ${focusRingClass} ${
                    active()
                      ? "border-border bg-surface-raised text-secondary-foreground font-semibold"
                      : "border-transparent bg-transparent text-muted-foreground hover:bg-surface-hover hover:text-foreground"
                  }`}
                >
                  <Icon name={item().icon} size="xs" tone={active() ? "default" : "muted"} />
                  <Text class={`text-[12px] leading-4 ${active() ? "font-semibold text-foreground" : "font-medium text-muted-foreground"}`}>
                    {item().title}
                  </Text>
                  <If when={dirty()}>
                    <View class="size-1.5 shrink-0 rounded-full bg-primary" />
                  </If>
                </Tab>
              );
            }}
          </Each>
        </Tabs>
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
  const currentSection = () => sections.find((item) => item.id === settingsSection()) ?? sections[0]!;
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
            <TabPanel
              panelId={`settings-panel-${settingsSection()}`}
              labelledBy={`settings-tab-${settingsSection()}`}
              accessibilityLabel={currentSection().title}
              class="mx-auto w-full max-w-[740px] gap-8"
            >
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
            </TabPanel>
          </Scroll>
        </If>
      </View>
    </View>
  );
}
