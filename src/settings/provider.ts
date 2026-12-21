import { batch, computed, signal } from "nsh";
import { AlertDialog } from "nsh/base";
import { errorText } from "../format";
import type {
  ModelCatalog,
  ProviderEndpoints,
  ProviderProtocol,
  PublicProviderPreset,
  PublicProviderSource,
  PublicSettings,
} from "../protocol";
import {
  coreSettings,
  listProviderCatalog,
  listProviderPresets,
  saveSettings,
  sessions,
} from "../store";
import { endpointProblem, idleStatus, type SaveStatus } from "./common";
import { adoptGeneralSettings } from "./general";
import { adoptSuperAgentSettings } from "./super-agent";

export interface ProviderDraft {
  id: string;
  label: string;
  baseUrl: string;
  model: string;
  apiMode: ProviderProtocol;
  apiKey: string;
  clearKey: boolean;
  endpoints: ProviderEndpoints;
  preset: string;
  region: string;
  revision?: number;
  isNew: boolean;
  originalBaseUrl: string;
  originalHasApiKey: boolean;
  canEditKey: boolean;
  keyCredentialLabel?: string;
  credentialNote?: string;
}

export interface CatalogState {
  loading: boolean;
  error?: string;
  loaded: boolean;
  stale?: boolean;
  fetchedAt?: string;
}

export const providerDraft = signal<ProviderDraft | undefined>();
export const selectedProviderSourceId = signal<string | undefined>();
export const providerStatus = signal<SaveStatus>(idleStatus);
export const sourceActionStatus = signal<SaveStatus>(idleStatus);
export const providerValidation = signal<readonly string[]>([]);
export const providerCatalogs = signal<Record<string, ModelCatalog>>({});
export const providerCatalogState = signal<Record<string, CatalogState>>({});
export const providerPresets = signal<readonly PublicProviderPreset[]>([]);
export const providerPresetState = signal<CatalogState>({ loading: false, loaded: false });

const providerBaselineSignature = signal<string>("");
const pendingCatalogs = new Map<string, { promise: Promise<boolean>; forced: boolean }>();
let providerSavedTimer: number | undefined;
let actionSavedTimer: number | undefined;

export const providerSources = computed<readonly PublicProviderSource[]>(() =>
  coreSettings()?.providerSources ?? []
);

export const providerDirty = computed(() => {
  const draft = providerDraft();
  return draft !== undefined && draftSignature(draft) !== providerBaselineSignature();
});

export const providerProblems = computed<readonly string[]>(() => {
  const draft = providerDraft();
  return draft ? validateProviderDraft(draft) : [];
});

export const providerSaving = computed(() => providerStatus().state === "saving");
export const sourceActionBusy = computed(() => sourceActionStatus().state === "saving");

function protocolOf(source: PublicProviderSource): ProviderProtocol {
  return source.apiMode ?? "chat-completions";
}

function endpointFor(source: PublicProviderSource, protocol: ProviderProtocol): string {
  return source.endpoints?.[protocol] ?? source.baseUrl;
}

function keyTarget(source: PublicProviderSource): {
  editable: boolean;
  label?: string;
  note?: string;
} {
  const credentials = source.credentials ?? [];
  if (!credentials.length) return { editable: true, label: "默认凭据" };
  const target = credentials.find((item) => item.id === source.activeCredentialId) ?? credentials[0];
  if (!target) return { editable: false, note: "该来源没有可编辑的凭据。" };
  if (target.type !== "api-key") {
    return {
      editable: false,
      note: `当前活跃凭据「${target.label}」为账号认证类型，已有凭据将保留；如需修改请前往完整 Forge Web UI。`,
    };
  }
  return {
    editable: true,
    label: target.label,
    note: credentials.length > 1
      ? `此处仅更新「${target.label}」API 密钥，其余 ${credentials.length - 1} 项凭据将原样保留。`
      : undefined,
  };
}

function draftFromSource(source: PublicProviderSource): ProviderDraft {
  const protocol = protocolOf(source);
  const baseUrl = endpointFor(source, protocol);
  const key = keyTarget(source);
  return {
    id: source.id,
    label: source.label,
    baseUrl,
    model: source.model,
    apiMode: protocol,
    apiKey: "",
    clearKey: false,
    endpoints: { ...(source.endpoints ?? {}) },
    preset: source.preset ?? "",
    region: "",
    revision: source.revision,
    isNew: false,
    originalBaseUrl: baseUrl,
    originalHasApiKey: source.hasApiKey,
    canEditKey: key.editable,
    ...(key.label ? { keyCredentialLabel: key.label } : {}),
    ...(key.note ? { credentialNote: key.note } : {}),
  };
}

function freshSourceId(): string {
  const taken = new Set(providerSources().map((source) => source.id));
  let id = "";
  do {
    const suffix = Array.from(crypto.getRandomValues(new Uint32Array(2)), (value) => value.toString(36)).join("");
    id = `source-${suffix}`.slice(0, 32);
  } while (taken.has(id));
  return id;
}

function newSourceDraft(): ProviderDraft {
  return {
    id: freshSourceId(),
    label: "",
    baseUrl: "",
    model: "",
    apiMode: "chat-completions",
    apiKey: "",
    clearKey: false,
    endpoints: {},
    preset: "",
    region: "",
    isNew: true,
    originalBaseUrl: "",
    originalHasApiKey: false,
    canEditKey: true,
    keyCredentialLabel: "默认凭据",
  };
}

const endpointProtocols: readonly ProviderProtocol[] = ["chat-completions", "responses", "anthropic", "gemini"];

function normalizedEndpoints(draft: ProviderDraft): ProviderEndpoints {
  const endpoints: ProviderEndpoints = {};
  // Fixed key order makes dirty signatures independent of object insertion order.
  for (const protocol of endpointProtocols) {
    const trimmed = draft.endpoints[protocol]?.trim();
    if (trimmed) endpoints[protocol] = trimmed;
  }
  endpoints[draft.apiMode] = draft.baseUrl.trim();
  return endpoints;
}

/** Deliberately omits the secret itself; presence is enough for dirty tracking. */
function draftSignature(draft: ProviderDraft): string {
  return JSON.stringify({
    label: draft.label,
    baseUrl: draft.baseUrl,
    model: draft.model,
    apiMode: draft.apiMode,
    preset: draft.preset,
    endpoints: normalizedEndpoints(draft),
    hasKeyEntry: draft.apiKey.length > 0,
    clearKey: draft.clearKey,
  });
}

function adoptDraft(draft: ProviderDraft): void {
  batch(() => {
    providerDraft.set(draft);
    selectedProviderSourceId.set(draft.id);
    providerBaselineSignature.set(draftSignature(draft));
    providerValidation.set([]);
    providerStatus.set(idleStatus);
  });
}

function validateProviderDraft(draft: ProviderDraft): readonly string[] {
  const errors: string[] = [];
  if (!/^[a-z][a-z0-9_-]{0,31}$/.test(draft.id)) errors.push("来源 ID 格式无效。");
  if (!draft.label.trim()) errors.push("来源名称：请输入名称。");
  else if (draft.label.trim().length > 80) errors.push("来源名称：长度请控制在 80 个字符以内。");
  const endpoint = endpointProblem(draft.baseUrl);
  if (endpoint) errors.push(`API 基础地址：${endpoint}`);
  for (const protocol of endpointProtocols) {
    if (protocol === draft.apiMode) continue;
    const extra = draft.endpoints[protocol]?.trim();
    if (!extra) continue;
    const problem = endpointProblem(extra);
    if (problem) errors.push(`协议端点 (${protocol})：${problem}`);
  }
  if (!draft.model.trim()) errors.push("模型 ID：请输入模型 ID 或从目录中选择。");
  else if (draft.model.trim().length > 256) errors.push("模型 ID：长度请控制在 256 个字符以内。");
  if (/[\r\n\0]/.test(draft.apiKey)) errors.push("API 密钥：不允许包含换行符或空字符。");
  if (draft.apiKey.length > 16384) errors.push("API 密钥：输入内容过长。");
  if (!draft.isNew && draft.originalHasApiKey && draft.baseUrl.trim() !== draft.originalBaseUrl && !draft.apiKey && !draft.clearKey) {
    errors.push(
      draft.canEditKey
        ? "API 密钥：由于更换了 API 地址，请输入新地址对应的密钥或勾选「清除已保存密钥」。"
        : "API 密钥：更换地址需要确认凭据，但该来源使用高级凭据配置，请在完整 Forge Web UI 中修改。",
    );
  }
  if ((draft.apiKey || draft.clearKey) && !draft.canEditKey) {
    errors.push("API 密钥：账号认证或多凭据来源在此处保持只读，无法直接编辑。");
  }
  return errors;
}

async function confirmDiscard(): Promise<boolean> {
  const result = await AlertDialog.show({
    title: "放弃未保存的来源修改？",
    description: "当前编辑器中尚未保存的模型来源更改将会丢失。",
    actions: [
      { id: "stay", label: "继续编辑", role: "cancel" },
      { id: "discard", label: "放弃修改", role: "destructive" },
    ],
    closeOnEscape: true,
    closeOnBackdropPress: true,
  });
  return result.action === "discard";
}

export async function selectProviderSource(id: string | null, ask = true): Promise<void> {
  if (ask && providerDirty() && !(await confirmDiscard())) return;
  if (id === null) {
    adoptDraft(newSourceDraft());
    return;
  }
  const source = providerSources().find((item) => item.id === id);
  if (!source) return;
  adoptDraft(draftFromSource(source));
  if (!providerCatalogs()[source.id] && !pendingCatalogs.has(source.id)) {
    void refreshProviderCatalog(source.id, false);
  }
}

export function startNewProviderSource(): void {
  void selectProviderSource(null);
}

/** Adopt source settings after a reload, without clobbering a dirty editor. */
export function adoptProviderSettings(settings: PublicSettings, force = false): boolean {
  const sources = settings.providerSources ?? [];
  const current = providerDraft();
  if (!current || (force && current.isNew) || (!current.isNew && !sources.some((source) => source.id === current.id))) {
    const preferred = sources.find((source) => source.id === settings.activeSourceId) ?? sources[0];
    if (preferred) {
      adoptDraft(draftFromSource(preferred));
      if (!providerCatalogs()[preferred.id] && !pendingCatalogs.has(preferred.id)) {
        void refreshProviderCatalog(preferred.id, false);
      }
    } else {
      batch(() => {
        if (current && (!current.isNew || force)) providerDraft.set(undefined);
        selectedProviderSourceId.set(undefined);
        providerBaselineSignature.set("");
      });
    }
    return true;
  }
  if (current.isNew) return false;
  const fresh = sources.find((source) => source.id === current.id);
  if (!fresh) return false;
  if (force || !providerDirty()) {
    adoptDraft(draftFromSource(fresh));
    return true;
  }
  // A dirty editor keeps both its text and the revision it was opened from.
  // If someone else saves meanwhile, Core rejects the later overwrite and the
  // user can reload instead of silently clobbering that other edit.
  return false;
}

export function updateProviderDraft(patch: Partial<ProviderDraft>): void {
  const current = providerDraft();
  if (!current) return;
  providerDraft.set({ ...current, ...patch });
  providerValidation.set([]);
  if (providerStatus().state === "error") providerStatus.set(idleStatus);
}

export function changeProviderBaseUrl(value: string): void {
  const current = providerDraft();
  if (!current) return;
  const endpoints = { ...current.endpoints, [current.apiMode]: value };
  updateProviderDraft({ baseUrl: value, endpoints });
}

export function changeProviderProtocol(protocol: ProviderProtocol): void {
  const current = providerDraft();
  if (!current) return;
  const endpoints = { ...current.endpoints };
  const trimmed = current.baseUrl.trim();
  if (trimmed && !endpointProblem(trimmed)) endpoints[current.apiMode] = trimmed;
  else delete endpoints[current.apiMode];
  const baseUrl = endpoints[protocol] ?? current.baseUrl;
  const nextTrimmed = baseUrl.trim();
  if (nextTrimmed && !endpointProblem(nextTrimmed)) endpoints[protocol] = nextTrimmed;
  updateProviderDraft({ apiMode: protocol, baseUrl, endpoints });
}

function presetEndpointMap(preset: PublicProviderPreset, regionId: string): ProviderEndpoints {
  const region = regionId ? preset.regions?.find((item) => item.id === regionId) : undefined;
  return { ...preset.endpoints, ...(region?.endpoints ?? {}) };
}

function preferredPresetProtocol(preset: PublicProviderPreset, endpoints: ProviderEndpoints, current: ProviderProtocol): ProviderProtocol {
  // Google's native Gemini adapter is preferred over its OpenAI-compatible shim.
  if (preset.id === "google" && endpoints.gemini?.trim()) return "gemini";
  if (endpoints[current]?.trim()) return current;
  return endpointProtocols.find((protocol) => endpoints[protocol]?.trim()) ?? current;
}

export function selectProviderPreset(presetId: string): void {
  const current = providerDraft();
  if (!current) return;
  if (!presetId) {
    updateProviderDraft({ preset: "", region: "" });
    return;
  }
  const preset = providerPresets().find((item) => item.id === presetId);
  if (!preset) return;
  const endpoints = presetEndpointMap(preset, "");
  const protocol = preferredPresetProtocol(preset, endpoints, current.apiMode);
  updateProviderDraft({
    preset: preset.id,
    region: "",
    endpoints,
    label: current.label.trim() ? current.label : preset.name,
    ...(endpoints[protocol] !== undefined || preset.id === "azure"
      ? { apiMode: protocol, baseUrl: endpoints[protocol] ?? "" }
      : {}),
  });
}

export function selectProviderPresetRegion(regionId: string): void {
  const current = providerDraft();
  const preset = providerPresets().find((item) => item.id === current?.preset);
  if (!current || !preset) return;
  const endpoints = presetEndpointMap(preset, regionId);
  const baseUrl = endpoints[current.apiMode] ?? current.baseUrl;
  if (baseUrl.trim()) endpoints[current.apiMode] = baseUrl;
  updateProviderDraft({ region: regionId, endpoints, baseUrl });
}

let presetRequest: Promise<boolean> | undefined;

export function refreshProviderPresets(refresh = false): Promise<boolean> {
  if (presetRequest) return presetRequest;
  if (!refresh && providerPresetState().loaded) return Promise.resolve(true);
  providerPresetState.set({ ...providerPresetState(), loading: true, error: undefined });
  presetRequest = (async () => {
    try {
      const presets = await listProviderPresets();
      batch(() => {
        providerPresets.set(presets);
        providerPresetState.set({ loading: false, loaded: true });
      });
      return true;
    } catch (error) {
      providerPresetState.set({
        loading: false,
        loaded: providerPresetState().loaded,
        error: errorText(error),
      });
      return false;
    } finally {
      presetRequest = undefined;
    }
  })();
  return presetRequest;
}

export function resetProviderDraft(): void {
  const current = providerDraft();
  if (!current) return;
  if (current.isNew) {
    adoptDraft(newSourceDraft());
    return;
  }
  const source = providerSources().find((item) => item.id === current.id);
  if (source) adoptDraft(draftFromSource(source));
}

function markProviderSaved(): void {
  if (providerSavedTimer !== undefined) clearTimeout(providerSavedTimer);
  providerSavedTimer = setTimeout(() => {
    providerSavedTimer = undefined;
    if (providerStatus().state === "saved") providerStatus.set(idleStatus);
  }, 3000);
}

function markActionSaved(): void {
  if (actionSavedTimer !== undefined) clearTimeout(actionSavedTimer);
  actionSavedTimer = setTimeout(() => {
    actionSavedTimer = undefined;
    if (sourceActionStatus().state === "saved") sourceActionStatus.set(idleStatus);
  }, 3000);
}

function adoptAuthoritativeSettings(settings: PublicSettings, savedSourceId?: string): void {
  adoptGeneralSettings(settings);
  adoptSuperAgentSettings(settings);
  if (savedSourceId) {
    const source = settings.providerSources?.find((item) => item.id === savedSourceId);
    if (source) {
      adoptDraft(draftFromSource(source));
      return;
    }
  }
  adoptProviderSettings(settings);
}

/** Save the visible fields only. Core merges the operation into the stored source,
 * so credentials, connection options, model selection, aliases and routing metadata
 * that this compact editor does not expose remain intact.
 */
export async function saveProviderSource(): Promise<boolean> {
  const draft = providerDraft();
  if (!draft || providerStatus().state === "saving") return false;
  const errors = validateProviderDraft(draft);
  if (errors.length) {
    providerValidation.set(errors);
    providerStatus.set({ state: "error", message: "请检查模型来源配置。" });
    return false;
  }
  const endpoints = normalizedEndpoints(draft);
  const operation = {
    type: "save" as const,
    source: {
      id: draft.id,
      label: draft.label.trim(),
      baseUrl: draft.baseUrl.trim(),
      model: draft.model.trim(),
      apiMode: draft.apiMode,
      ...(draft.preset ? { preset: draft.preset } : {}),
      endpoints,
    },
    ...(draft.revision === undefined ? {} : { expectedRevision: draft.revision }),
    ...(draft.canEditKey && (draft.apiKey || draft.clearKey)
      ? { apiKey: draft.clearKey ? "" : draft.apiKey }
      : {}),
  };
  providerStatus.set({ state: "saving" });
  providerValidation.set([]);
  try {
    const settings = await saveSettings({ source: operation });
    adoptAuthoritativeSettings(settings, draft.id);
    providerStatus.set({ state: "saved", message: "模型来源已保存。" });
    markProviderSaved();
    void refreshProviderCatalog(draft.id, true);
    return true;
  } catch (error) {
    providerStatus.set({
      state: "error",
      message: `保存失败，当前修改仍保留：${errorText(error)}`,
    });
    return false;
  }
}

export async function activateProviderSource(id: string): Promise<boolean> {
  if (sourceActionStatus().state === "saving") return false;
  sourceActionStatus.set({ state: "saving", message: "正在切换默认来源…" });
  try {
    const settings = await saveSettings({ source: { type: "activate", id } });
    adoptAuthoritativeSettings(settings);
    sourceActionStatus.set({ state: "saved", message: "已切换默认模型来源。" });
    markActionSaved();
    return true;
  } catch (error) {
    sourceActionStatus.set({ state: "error", message: errorText(error) });
    return false;
  }
}

export async function removeProviderSource(id: string): Promise<boolean> {
  const target = providerSources().find((item) => item.id === id);
  if (!target || sourceActionStatus().state === "saving") return false;
  const pinned = sessions().filter((session) => session.providerSourceId === id).map((session) => session.id);
  const confirmation = await AlertDialog.show({
    title: `删除模型来源「${target.label}」？`,
    description: pinned.length
      ? `仍有 ${pinned.length} 个会话关联到此来源。删除后无法撤销，这些会话需要重新选择模型来源。`
      : "该来源的 API 地址、已保存密钥和模型配置将被永久移除，且无法撤销。",
    actions: [
      { id: "cancel", label: "取消", role: "cancel" },
      { id: "delete", label: "确认删除", role: "destructive" },
    ],
    closeOnEscape: true,
    closeOnBackdropPress: true,
  });
  if (confirmation.action !== "delete") return false;
  sourceActionStatus.set({ state: "saving", message: "正在删除来源…" });
  try {
    const settings = await saveSettings({
      source: {
        type: "remove",
        id,
        ...(pinned.length ? { forgottenSessionIds: pinned } : {}),
      },
    });
    batch(() => {
      if (selectedProviderSourceId() === id) selectedProviderSourceId.set(undefined);
      if (providerDraft()?.id === id) providerDraft.set(undefined);
    });
    adoptAuthoritativeSettings(settings);
    sourceActionStatus.set({ state: "saved", message: "模型来源已删除。" });
    markActionSaved();
    return true;
  } catch (error) {
    sourceActionStatus.set({ state: "error", message: errorText(error) });
    return false;
  }
}

/** Load or refresh a source model catalog. Errors never include the API key. */
export function refreshProviderCatalog(sourceId: string, refresh = true): Promise<boolean> {
  const pending = pendingCatalogs.get(sourceId);
  if (pending && (!refresh || pending.forced)) return pending.promise;
  providerCatalogState.set({
    ...providerCatalogState(),
    [sourceId]: { ...(providerCatalogState()[sourceId] ?? { loaded: false }), loading: true, error: undefined },
  });
  const entry: { promise: Promise<boolean>; forced: boolean } = {
    promise: Promise.resolve(false),
    forced: refresh,
  };
  const request = (async () => {
    try {
      const result = await listProviderCatalog(sourceId, refresh);
      batch(() => {
        providerCatalogs.set({ ...providerCatalogs(), [sourceId]: result.models });
        providerCatalogState.set({
          ...providerCatalogState(),
          [sourceId]: {
            loading: false,
            loaded: true,
            stale: result.stale === true,
            ...(result.fetchedAt ? { fetchedAt: result.fetchedAt } : {}),
            ...(result.error ? { error: result.error } : {}),
          },
        });
      });
      return !result.error;
    } catch (error) {
      const cached = providerCatalogs()[sourceId] !== undefined;
      providerCatalogState.set({
        ...providerCatalogState(),
        [sourceId]: {
          loading: false,
          loaded: cached,
          stale: cached,
          error: errorText(error),
        },
      });
      return false;
    } finally {
      if (pendingCatalogs.get(sourceId) === entry) {
        pendingCatalogs.delete(sourceId);
      }
    }
  })();
  entry.promise = request;
  pendingCatalogs.set(sourceId, entry);
  return request;
}
