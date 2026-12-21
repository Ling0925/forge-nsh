import { computed, setColorScheme } from "nsh";
import { AlertDialog } from "nsh/base";
import {
  closeSettings,
  coreSettings,
  focusComposer,
  refreshCoreConfig,
  registerSettingsCloseGuard,
  type SettingsSection,
} from "../store";
import { showToast } from "../toast";
import { requestPendingFocusReturn } from "../ui/focus";
import { adoptGeneralSettings, generalDirty, resetGeneralDraft } from "./general";
import {
  adoptProviderSettings,
  providerDirty,
  refreshProviderPresets,
  resetProviderDraft,
} from "./provider";
import {
  adoptSuperAgentSettings,
  resetSuperAgentDraft,
  superAgentDirty,
} from "./super-agent";

export * from "./common";
export * from "./general";
export * from "./provider";
export * from "./super-agent";

export type EditableSettingsSection = "provider" | "general" | "superagent";

export interface DirtySettingsSection {
  readonly id: EditableSettingsSection;
  readonly title: string;
}

export interface PrepareSettingsPageOptions {
  /** User-initiated refresh that notifies when dirty drafts are skipped. */
  readonly manual?: boolean;
  /** Force-adopt authoritative settings even for dirty sections. */
  readonly force?: boolean;
}

export const SETTINGS_SECTION_TITLES: Readonly<Record<SettingsSection, string>> = {
  provider: "模型与来源",
  general: "通用设置",
  superagent: "超级代理",
  integrations: "集成与 MCP",
  security: "安全与配对",
};

const EDITABLE_SECTION_DIRTY: readonly {
  readonly id: EditableSettingsSection;
  readonly title: string;
  readonly dirty: () => boolean;
}[] = [
  { id: "provider", title: SETTINGS_SECTION_TITLES.provider, dirty: providerDirty },
  { id: "general", title: SETTINGS_SECTION_TITLES.general, dirty: generalDirty },
  { id: "superagent", title: SETTINGS_SECTION_TITLES.superagent, dirty: superAgentDirty },
];

/** Ordered list of editable settings sections that currently have unsaved local edits. */
export const dirtySettingsSections = computed<readonly DirtySettingsSection[]>(() =>
  EDITABLE_SECTION_DIRTY
    .filter((entry) => entry.dirty())
    .map(({ id, title }) => ({ id, title }))
);

/** Returns true when a specific settings tab has unsaved local edits. */
export function isSettingsSectionDirty(section: SettingsSection): boolean {
  const entry = EDITABLE_SECTION_DIRTY.find((item) => item.id === section);
  return entry ? entry.dirty() : false;
}

export function formatDirtySectionTitles(sections: readonly { readonly title: string }[]): string {
  return sections.map((section) => `「${section.title}」`).join("、");
}

/** Load the authoritative settings once when the page opens, then seed clean drafts. */
export async function prepareSettingsPage(options?: PrepareSettingsPageOptions): Promise<void> {
  const manual = options?.manual === true;
  const force = options?.force === true;
  const fresh = await refreshCoreConfig();
  if (!fresh) return;
  const settings = coreSettings();
  if (!settings) return;
  const providerAdopted = adoptProviderSettings(settings, force);
  const generalAdopted = adoptGeneralSettings(settings, force);
  const superAgentAdopted = adoptSuperAgentSettings(settings, force);
  if (force && generalAdopted) {
    setColorScheme(settings.theme ?? "system");
  }
  if (manual && !force) {
    const skipped: DirtySettingsSection[] = [];
    if (!providerAdopted && providerDirty()) {
      skipped.push({ id: "provider", title: SETTINGS_SECTION_TITLES.provider });
    }
    if (!generalAdopted && generalDirty()) {
      skipped.push({ id: "general", title: SETTINGS_SECTION_TITLES.general });
    }
    if (!superAgentAdopted && superAgentDirty()) {
      skipped.push({ id: "superagent", title: SETTINGS_SECTION_TITLES.superagent });
    }
    if (skipped.length > 0) {
      const names = formatDirtySectionTitles(skipped);
      showToast(`已刷新设置，保留了${names}中未保存的修改。`, {
        tone: "neutral",
        actionLabel: "强制刷新",
        onAction: () => prepareSettingsPage({ manual: true, force: true }),
      });
    }
  }
  // Presets are helper metadata, not a prerequisite for manual configuration.
  void refreshProviderPresets();
}

/** Seed forms immediately from an already loaded snapshot (used on remount). */
export function seedSettingsFormsFromCache(): void {
  const settings = coreSettings();
  if (!settings) return;
  adoptGeneralSettings(settings);
  adoptProviderSettings(settings);
  adoptSuperAgentSettings(settings);
}

function finalizeCloseSettings(): void {
  resetGeneralDraft();
  resetProviderDraft();
  resetSuperAgentDraft();
  closeSettings();
  setColorScheme(coreSettings()?.theme ?? "system");
  requestPendingFocusReturn("settings", focusComposer);
}

/** Reset all drafts (including write-only secrets), roll back theme preview, return focus, and close immediately. */
export function forceCloseSettings(): void {
  finalizeCloseSettings();
}

let closingSettings = false;

/** Confirm discarding unsaved edits and clear any typed write-only secrets before leaving. */
export async function requestCloseSettings(): Promise<boolean> {
  if (closingSettings) return false;
  const dirty = dirtySettingsSections();
  if (dirty.length > 0) {
    const names = formatDirtySectionTitles(dirty);
    closingSettings = true;
    try {
      const result = await AlertDialog.show({
        title: "放弃未保存的设置？",
        description: `${names}中有尚未保存的更改，离开后将会丢失。`,
        actions: [
          { id: "stay", label: "继续编辑", role: "cancel" },
          { id: "discard", label: "放弃并离开", role: "destructive" },
        ],
        closeOnEscape: true,
        closeOnBackdropPress: true,
      });
      if (result.action !== "discard") return false;
    } finally {
      closingSettings = false;
    }
  }
  finalizeCloseSettings();
  return true;
}

registerSettingsCloseGuard(requestCloseSettings);
