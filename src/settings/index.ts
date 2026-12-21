import { AlertDialog } from "nsh/base";
import { closeSettings, coreSettings, refreshCoreConfig, registerSettingsCloseGuard } from "../store";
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

/** Load the authoritative settings once when the page opens, then seed clean drafts. */
export async function prepareSettingsPage(): Promise<void> {
  const fresh = await refreshCoreConfig();
  if (!fresh) return;
  const settings = coreSettings();
  if (!settings) return;
  adoptGeneralSettings(settings);
  adoptProviderSettings(settings);
  adoptSuperAgentSettings(settings);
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

let closingSettings = false;

/** Confirm discarding unsaved edits and clear any typed write-only secrets before leaving. */
export async function requestCloseSettings(): Promise<boolean> {
  if (closingSettings) return false;
  if (providerDirty() || generalDirty() || superAgentDirty()) {
    closingSettings = true;
    try {
      const result = await AlertDialog.show({
        title: "放弃未保存的设置？",
        description: "当前页面中尚未保存的更改将会丢失。",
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
  resetGeneralDraft();
  resetProviderDraft();
  resetSuperAgentDraft();
  closeSettings();
  return true;
}

registerSettingsCloseGuard(requestCloseSettings);
