import { horizontalSizeClass, keymap, Scroll, Text, View } from "nsh";
import { prepareSettingsPage, requestCloseSettings, seedSettingsFormsFromCache } from "../settings";
import {
  connectionState,
  coreSettings,
  settingsLoadError,
  settingsLoadState,
  settingsSection,
  type SettingsSection,
} from "../store";
import { textClasses } from "../theme";
import { Badge, type BadgeTone } from "../ui/badge";
import { Button } from "../ui/button";
import { Icon, type IconName } from "../ui/icon";
import { Surface } from "../ui/surface";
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
  { id: "provider", title: "Providers", icon: "sparkles" },
  { id: "general", title: "General", icon: "settings" },
  { id: "superagent", title: "Super-agent", icon: "bot" },
  { id: "integrations", title: "Integrations", icon: "layers" },
  { id: "security", title: "Security", icon: "shield" },
];

function NavItem(props: { item: (typeof sections)[number] }) {
  const active = () => settingsSection() === props.item.id;
  return (
    <View class="relative flex-row items-center">
      <If when={active()}>
        <View class="pointer-events-none absolute left-0.5 z-10 h-4 w-[2px] rounded-full bg-primary" />
      </If>
      <Button
        variant="nav"
        selected={active()}
        onPress={() => settingsSection.set(props.item.id)}
        accessibilityLabel={`Open ${props.item.title} settings`}
      >
        <View class="flex-row items-center gap-2">
          <Icon name={props.item.icon} size="xs" tone={active() ? "accent" : "muted"} />
          <Text class={`text-[12px] leading-4 ${active() ? "font-semibold text-foreground" : "font-normal text-muted-foreground"}`}>
            {props.item.title}
          </Text>
        </View>
      </Button>
    </View>
  );
}

function statusBadge(): { tone: BadgeTone; label: string } {
  if (connectionState() !== "online") return { tone: "danger", label: "Offline" };
  if (settingsLoadState() === "loading" && !coreSettings()) return { tone: "neutral", label: "Loading" };
  if (settingsLoadState() === "error" && !coreSettings()) return { tone: "danger", label: "Unavailable" };
  return coreSettings()?.isConfigured
    ? { tone: "neutral", label: "Configured" }
    : { tone: "neutral", label: "Unconfigured" };
}

function SettingsUnavailable() {
  const loading = () => settingsLoadState() === "loading";
  return (
    <View class="flex-1 items-center justify-center p-12">
      <View class="max-w-[460px] items-center gap-6">
        <Icon name="alert" tone="muted" />
        <Text class={textClasses.title} style={{ textAlign: "center" }}>
          {loading() ? "Loading…" : connectionState() !== "online" ? "Offline" : "Settings unavailable"}
        </Text>
        <If when={!loading() && settingsLoadError() !== undefined}>
          <Text class={`${textClasses.secondary} text-center`} role="alert">
            {settingsLoadError()}
          </Text>
        </If>
        <Button
          variant="primary"
          size="sm"
          icon="refresh"
          label={loading() ? "Loading…" : "Retry"}
          busy={loading()}
          disabled={loading() || connectionState() !== "online"}
          onPress={() => void prepareSettingsPage()}
        />
      </View>
    </View>
  );
}

function SettingsRail() {
  return (
    <View
      class="h-full border-r border-border-subtle bg-sidebar py-3"
      style={{ width: 200, flexShrink: 0 }}
      role="navigation"
      accessibilityLabel="Settings navigation"
    >
      <View class="gap-3 px-3">
        <Button
          variant="ghost"
          size="xs"
          icon="arrow-left"
          class="w-fit px-1.5"
          label="Back"
          onPress={() => void requestCloseSettings()}
          accessibilityLabel="Back to workbench"
        />
        <View class="flex-row items-center gap-2 px-1">
          <Icon name="settings" size="sm" />
          <Text class={textClasses.title}>Settings</Text>
        </View>
      </View>

      <View class="gap-0.5 px-2 pt-4">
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
      class="flex-row flex-wrap items-center justify-between gap-3 border-b border-border-subtle bg-background px-5 py-2.5"
      style={{ minHeight: 44 }}
    >
      <View class="min-w-0 flex-row items-center gap-2">
        <Icon name={current().icon} size="sm" tone="accent" />
        <Text class={textClasses.title}>{current().title}</Text>
        <Badge dot tone={badge().tone} label={badge().label} />
      </View>
      <Button
        variant="ghost"
        size="icon"
        busy={settingsLoadState() === "loading"}
        disabled={settingsLoadState() === "loading" || connectionState() !== "online"}
        onPress={() => void prepareSettingsPage()}
        accessibilityLabel="Refresh settings"
        tooltip="Refresh"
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

function CompactSettingsHeader() {
  const badge = () => statusBadge();
  return (
    <View class="gap-2 border-b border-border-subtle bg-background px-3 py-2">
      <View class="flex-row items-center justify-between gap-2">
        <Button
          variant="ghost"
          size="xs"
          icon="arrow-left"
          label="Back"
          onPress={() => void requestCloseSettings()}
          accessibilityLabel="Back to workbench"
        />
        <View class="flex-row items-center gap-2">
          <Text class={textClasses.title}>Settings</Text>
          <Badge dot tone={badge().tone} label={badge().label} />
        </View>
        <Button
          variant="ghost"
          size="icon"
          busy={settingsLoadState() === "loading"}
          disabled={settingsLoadState() === "loading" || connectionState() !== "online"}
          onPress={() => void prepareSettingsPage()}
          accessibilityLabel="Refresh settings"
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
          accessibilityLabel="Settings sections"
        >
          <Each of={sections} key={(item) => item.id}>
            {(item) => {
              const active = () => settingsSection() === item().id;
              return (
                <Button
                  variant={active() ? "secondary" : "ghost"}
                  size="xs"
                  icon={item().icon}
                  class={`shrink-0 px-2.5 ${active() ? "bg-surface-raised font-semibold" : ""}`}
                  label={item().title}
                  selected={active()}
                  onPress={() => settingsSection.set(item().id)}
                  accessibilityLabel={`Open ${item().title} settings`}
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
  queueMicrotask(() => {
    seedSettingsFormsFromCache();
    void prepareSettingsPage();
  });
  keymap.bind("escape", () => void requestCloseSettings());
  const isRegular = () => horizontalSizeClass() === "regular";
  return (
    <View class={`h-full w-full overflow-hidden bg-background ${isRegular() ? "flex-row" : "flex-col"}`}>
      <If when={isRegular()} else={<CompactSettingsHeader />}>
        <SettingsRail />
      </If>

      <View class="min-h-0 min-w-0 flex-1 bg-background">
        <If when={isRegular()}>
          <SettingsContentHeader />
        </If>

        <If when={coreSettings() !== undefined} else={<SettingsUnavailable />}>
          <Scroll class="min-h-0 flex-1" contentClass={isRegular() ? "px-5 py-4" : "px-3 py-3"}>
            <View class="mx-auto w-full max-w-[740px] gap-6">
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
