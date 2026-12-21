import { batch, computed, signal } from "nsh";
import { errorText } from "../format";
import type { AgentProfile, PermissionPreference, PublicSettings } from "../protocol";
import { coreSettings, saveSettings, settingsWritable, workspace } from "../store";
import { idleStatus, parseIntegerOption, type SaveStatus } from "./common";

const ROLE_ID_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/;

export interface SuperAgentDraft {
  enabled: boolean;
  workspace: string;
  routerProfileId: string;
  workerProfileId: string;
  maxWorkers: string;
  githubLogin: string;
  githubRepos: string;
  webhookPort: string;
  webhookSecret: string;
  backend: "local" | "board";
  boardUrl: string;
  boardProjectId: string;
  boardAccountable: string;
  boardToken: string;
}

export interface SuperAgentFieldErrors {
  routerProfileId?: string;
  workerProfileId?: string;
  maxWorkers?: string;
  webhookPort?: string;
}

export interface AgentProfileDraftFields {
  id: string;
  name: string;
  description: string;
  instructions: string;
  isolation: "shared" | "worktree";
  permission: PermissionPreference;
}

export interface AgentProfileFieldErrors {
  id?: string;
}

export interface AgentProfileDraft extends AgentProfileDraftFields {
  open: boolean;
}

const EMPTY_SUPER_AGENT: SuperAgentDraft = {
  enabled: false,
  workspace: "",
  routerProfileId: "",
  workerProfileId: "",
  maxWorkers: "2",
  githubLogin: "",
  githubRepos: "",
  webhookPort: "8787",
  webhookSecret: "",
  backend: "local",
  boardUrl: "",
  boardProjectId: "",
  boardAccountable: "",
  boardToken: "",
};

const EMPTY_AGENT_PROFILE_FIELDS: AgentProfileDraftFields = {
  id: "",
  name: "",
  description: "",
  instructions: "",
  isolation: "worktree",
  permission: "workspace",
};

const EMPTY_AGENT_PROFILE: AgentProfileDraft = {
  open: false,
  ...EMPTY_AGENT_PROFILE_FIELDS,
};

const baseline = signal<SuperAgentDraft | undefined>();
const agentProfileBaseline = signal<AgentProfileDraftFields | undefined>();

export const superAgentDraft = signal<SuperAgentDraft>({ ...EMPTY_SUPER_AGENT });
export const agentProfileDraft = signal<AgentProfileDraft>({ ...EMPTY_AGENT_PROFILE });
export const superAgentBusy = signal(false);
export const superAgentConfigStatus = signal<SaveStatus>(idleStatus);
export const agentProfileStatus = signal<SaveStatus>(idleStatus);
export const superAgentValidation = signal<readonly string[]>([]);
export const superAgentFieldErrors = signal<SuperAgentFieldErrors>({});
export const agentProfileFieldErrors = signal<AgentProfileFieldErrors>({});

let configSavedTimer: ReturnType<typeof setTimeout> | undefined;
let profileSavedTimer: ReturnType<typeof setTimeout> | undefined;

function clearConfigSavedTimer(): void {
  if (configSavedTimer !== undefined) {
    clearTimeout(configSavedTimer);
    configSavedTimer = undefined;
  }
}

function clearProfileSavedTimer(): void {
  if (profileSavedTimer !== undefined) {
    clearTimeout(profileSavedTimer);
    profileSavedTimer = undefined;
  }
}

function markConfigSaved(): void {
  clearConfigSavedTimer();
  configSavedTimer = setTimeout(() => {
    configSavedTimer = undefined;
    if (superAgentConfigStatus().state === "saved") superAgentConfigStatus.set(idleStatus);
  }, 2600);
  if (typeof configSavedTimer === "object" && configSavedTimer !== null && "unref" in configSavedTimer) {
    (configSavedTimer as { unref?: () => void }).unref?.();
  }
}

function markProfileSaved(): void {
  clearProfileSavedTimer();
  profileSavedTimer = setTimeout(() => {
    profileSavedTimer = undefined;
    if (agentProfileStatus().state === "saved") agentProfileStatus.set(idleStatus);
  }, 2600);
  if (typeof profileSavedTimer === "object" && profileSavedTimer !== null && "unref" in profileSavedTimer) {
    (profileSavedTimer as { unref?: () => void }).unref?.();
  }
}

function validateSuperAgentDraft(draft: SuperAgentDraft) {
  const routerId = draft.routerProfileId.trim().toLowerCase();
  const workerId = draft.workerProfileId.trim().toLowerCase();
  const routerError = routerId && !ROLE_ID_PATTERN.test(routerId)
    ? "Router 角色 ID 必须以小写字母开头，仅允许小写字母、数字、下划线或连字符（最多 64 个字符）。"
    : undefined;
  const workerError = workerId && !ROLE_ID_PATTERN.test(workerId)
    ? "Worker 角色 ID 必须以小写字母开头，仅允许小写字母、数字、下划线或连字符（最多 64 个字符）。"
    : undefined;
  const maxWorkers = parseIntegerOption(draft.maxWorkers, "最大并发数", 1, 64);
  const webhookPort = parseIntegerOption(draft.webhookPort, "Webhook 端口", 1, 65535);
  const fieldErrors: SuperAgentFieldErrors = {
    ...(routerError ? { routerProfileId: routerError } : {}),
    ...(workerError ? { workerProfileId: workerError } : {}),
    ...(maxWorkers.error ? { maxWorkers: maxWorkers.error } : {}),
    ...(webhookPort.error ? { webhookPort: webhookPort.error } : {}),
  };
  const errors = [routerError, workerError, maxWorkers.error, webhookPort.error].filter(
    (error): error is string => !!error,
  );
  return { routerId, workerId, maxWorkers, webhookPort, fieldErrors, errors };
}

function draftFrom(settings: PublicSettings): SuperAgentDraft {
  const sa = settings.superAgent;
  return {
    enabled: sa?.enabled === true,
    workspace: sa?.workspace ?? workspace() ?? "",
    routerProfileId: sa?.routerProfileId ?? "",
    workerProfileId: sa?.workerProfileId ?? "",
    maxWorkers: String(sa?.maxWorkers ?? 2),
    githubLogin: sa?.github?.login ?? "",
    githubRepos: (sa?.github?.repos ?? []).join(", "),
    webhookPort: String(sa?.github?.webhook?.port ?? 8787),
    webhookSecret: "",
    backend: sa?.workItems?.backend ?? "local",
    boardUrl: sa?.board?.url ?? "",
    boardProjectId: sa?.board?.projectId ?? "",
    boardAccountable: sa?.board?.accountable ?? "",
    boardToken: "",
  };
}

/** Deliberately omits write-only secrets; presence is enough for dirty tracking. */
function superAgentSignature(draft: SuperAgentDraft): string {
  return JSON.stringify({
    enabled: draft.enabled,
    workspace: draft.workspace,
    routerProfileId: draft.routerProfileId,
    workerProfileId: draft.workerProfileId,
    maxWorkers: draft.maxWorkers,
    githubLogin: draft.githubLogin,
    githubRepos: draft.githubRepos,
    webhookPort: draft.webhookPort,
    hasWebhookSecret: draft.webhookSecret.length > 0,
    backend: draft.backend,
    boardUrl: draft.boardUrl,
    boardProjectId: draft.boardProjectId,
    boardAccountable: draft.boardAccountable,
    hasBoardToken: draft.boardToken.length > 0,
  });
}

function profileFieldsSignature(fields: AgentProfileDraftFields): string {
  return JSON.stringify({
    id: fields.id,
    name: fields.name,
    description: fields.description,
    instructions: fields.instructions,
    isolation: fields.isolation,
    permission: fields.permission,
  });
}

export const superAgentLoaded = computed(() => baseline() !== undefined);

export const superAgentConfigDirty = computed(() => {
  const base = baseline();
  return base !== undefined && superAgentSignature(superAgentDraft()) !== superAgentSignature(base);
});

export const agentProfileDirty = computed(() => {
  const draft = agentProfileDraft();
  const base = agentProfileBaseline() ?? EMPTY_AGENT_PROFILE_FIELDS;
  return profileFieldsSignature(draft) !== profileFieldsSignature(base);
});

export const superAgentDirty = computed(() => superAgentConfigDirty() || agentProfileDirty());

/** Adopt authoritative super-agent settings unless the user has local unsaved config edits. */
export function adoptSuperAgentSettings(settings: PublicSettings, force = false): boolean {
  if (!force && superAgentConfigDirty()) return false;
  const next = draftFrom(settings);
  batch(() => {
    baseline.set(next);
    superAgentDraft.set({ ...next });
    superAgentValidation.set([]);
    superAgentFieldErrors.set({});
  });
  return true;
}

export function updateSuperAgentDraft(patch: Partial<SuperAgentDraft>): void {
  batch(() => {
    if (!baseline()) {
      const current = coreSettings();
      if (current) {
        const seeded = draftFrom(current);
        baseline.set(seeded);
        superAgentDraft.set({ ...seeded, ...patch });
      } else {
        superAgentDraft.set({ ...superAgentDraft(), ...patch });
      }
    } else {
      superAgentDraft.set({ ...superAgentDraft(), ...patch });
    }
    superAgentValidation.set([]);
    superAgentFieldErrors.set({});
    if (superAgentConfigStatus().state === "error") superAgentConfigStatus.set(idleStatus);
  });
}

/** Reset only the super-agent configuration draft without clearing an open role draft. */
export function resetSuperAgentConfigDraft(): void {
  clearConfigSavedTimer();
  const base = baseline();
  batch(() => {
    superAgentDraft.set(base ? { ...base, webhookSecret: "", boardToken: "" } : { ...EMPTY_SUPER_AGENT });
    superAgentValidation.set([]);
    superAgentFieldErrors.set({});
    superAgentConfigStatus.set(idleStatus);
  });
}

/** Reset both super-agent configuration and role drafts (used on settings close). */
export function resetSuperAgentDraft(): void {
  clearConfigSavedTimer();
  clearProfileSavedTimer();
  const base = baseline();
  batch(() => {
    superAgentDraft.set(base ? { ...base, webhookSecret: "", boardToken: "" } : { ...EMPTY_SUPER_AGENT });
    superAgentValidation.set([]);
    superAgentFieldErrors.set({});
    superAgentConfigStatus.set(idleStatus);
    agentProfileBaseline.set(undefined);
    agentProfileDraft.set({ ...EMPTY_AGENT_PROFILE });
    agentProfileFieldErrors.set({});
    agentProfileStatus.set(idleStatus);
  });
}

export function toggleAgentProfileDraft(): void {
  const current = agentProfileDraft();
  if (current.open) {
    resetAgentProfileDraft();
    if (agentProfileStatus().state === "error") agentProfileStatus.set(idleStatus);
    return;
  }
  agentProfileDraft.set({ ...current, open: true });
}

export function startEditingAgentProfile(profile: AgentProfile): void {
  const fields: AgentProfileDraftFields = {
    id: profile.id,
    name: profile.name,
    description: profile.description,
    instructions: profile.instructions,
    isolation: profile.isolation,
    permission: profile.permission,
  };
  batch(() => {
    agentProfileBaseline.set(fields);
    agentProfileDraft.set({ open: true, ...fields });
    agentProfileFieldErrors.set({});
    if (agentProfileStatus().state === "error") agentProfileStatus.set(idleStatus);
  });
}

export function updateAgentProfileDraft(patch: Partial<AgentProfileDraftFields>): void {
  batch(() => {
    agentProfileDraft.set({ ...agentProfileDraft(), ...patch });
    agentProfileFieldErrors.set({});
    if (agentProfileStatus().state === "error") agentProfileStatus.set(idleStatus);
  });
}

export function resetAgentProfileDraft(): void {
  batch(() => {
    agentProfileBaseline.set(undefined);
    agentProfileDraft.set({ ...EMPTY_AGENT_PROFILE });
    agentProfileFieldErrors.set({});
  });
}

export async function saveAgentProfile(input: {
  id: string;
  name: string;
  description: string;
  whenToUse: string;
  instructions: string;
  isolation: "shared" | "worktree";
  permission: PermissionPreference;
}): Promise<boolean> {
  if (!settingsWritable() || superAgentBusy()) return false;
  const normalizedId = input.id.trim().toLowerCase();
  if (!ROLE_ID_PATTERN.test(normalizedId)) {
    const message = "角色 ID 必须以小写字母开头，仅允许小写字母、数字、下划线或连字符（最多 64 个字符）。";
    batch(() => {
      agentProfileFieldErrors.set({ id: message });
      agentProfileStatus.set({ state: "error", message });
    });
    return false;
  }
  clearProfileSavedTimer();
  batch(() => {
    superAgentBusy.set(true);
    agentProfileFieldErrors.set({});
    agentProfileStatus.set({ state: "saving" });
  });
  try {
    const existing = (coreSettings()?.agentProfiles ?? []).find((p) => p.id === normalizedId);
    const updated = await saveSettings({
      agent: {
        type: "save",
        profile: {
          id: normalizedId,
          name: input.name.trim(),
          description: input.description.trim() || input.name.trim(),
          whenToUse: input.whenToUse.trim() || input.description.trim() || input.name.trim(),
          instructions: input.instructions.trim(),
          enabled: true,
          model: { mode: "inherit" },
          permission: input.permission,
          tools: { mode: "inherit" },
          isolation: input.isolation,
        },
        expectedRevision: existing ? existing.revision : 0,
      },
    });
    adoptSuperAgentSettings(updated);
    batch(() => {
      agentProfileStatus.set({ state: "saved", message: `已保存角色「${input.name.trim()}」` });
      agentProfileBaseline.set(undefined);
      agentProfileDraft.set({ ...EMPTY_AGENT_PROFILE });
      agentProfileFieldErrors.set({});
    });
    markProfileSaved();
    return true;
  } catch (err) {
    agentProfileStatus.set({ state: "error", message: errorText(err) });
    return false;
  } finally {
    superAgentBusy.set(false);
  }
}

export async function removeAgentProfile(id: string): Promise<boolean> {
  if (!settingsWritable() || superAgentBusy()) return false;
  const existing = (coreSettings()?.agentProfiles ?? []).find((p) => p.id === id);
  if (!existing) return false;
  clearProfileSavedTimer();
  batch(() => {
    superAgentBusy.set(true);
    agentProfileStatus.set({ state: "saving" });
  });
  try {
    const updated = await saveSettings({
      agent: {
        type: "remove",
        id: existing.id,
        expectedRevision: existing.revision,
      },
    });
    adoptSuperAgentSettings(updated);
    agentProfileStatus.set({ state: "saved", message: `已删除角色「${existing.name}」` });
    markProfileSaved();
    return true;
  } catch (err) {
    agentProfileStatus.set({ state: "error", message: errorText(err) });
    return false;
  } finally {
    superAgentBusy.set(false);
  }
}

export async function bootstrapDefaultAgentProfiles(): Promise<boolean> {
  const okRouter = await saveAgentProfile({
    id: "sa-router",
    name: "超级代理路由 (Router)",
    description: "分诊 GitHub 事件与触发器，转化为工作项或建议。",
    whenToUse: "路由外部 Issue、PR 与 @提及事件。",
    instructions: "仔细分类每条 GitHub 触发事件，为 Worker 生成简明任务简报，忽略无关噪音。",
    isolation: "shared",
    permission: "workspace",
  });
  if (!okRouter) return false;
  const okWorker = await saveAgentProfile({
    id: "sa-worker",
    name: "超级代理执行 (Worker)",
    description: "在独立 Git 工作树中执行代码修改与测试任务。",
    whenToUse: "在隔离工作树中实现修复、补充测试并发起 PR 提案。",
    instructions: "在分配的工作树中保持变更整洁、运行验证测试，并通过 superagent_send 提交外发审批。",
    isolation: "worktree",
    permission: "workspace",
  });
  if (!okWorker) return false;
  updateSuperAgentDraft({
    routerProfileId: "sa-router",
    workerProfileId: "sa-worker",
  });
  agentProfileStatus.set({ state: "saved", message: "已创建 sa-router 与 sa-worker 默认角色" });
  markProfileSaved();
  return true;
}

export async function saveSuperAgentConfig(): Promise<boolean> {
  if (!settingsWritable() || superAgentBusy()) return false;
  const draft = superAgentDraft();
  const { routerId, workerId, maxWorkers, webhookPort, fieldErrors, errors } = validateSuperAgentDraft(draft);
  if (errors.length) {
    clearConfigSavedTimer();
    batch(() => {
      superAgentValidation.set(errors);
      superAgentFieldErrors.set(fieldErrors);
      superAgentConfigStatus.set({ state: "error", message: "请检查高亮标记的参数值。" });
    });
    return false;
  }
  clearConfigSavedTimer();
  batch(() => {
    superAgentBusy.set(true);
    superAgentValidation.set([]);
    superAgentFieldErrors.set({});
    superAgentConfigStatus.set({ state: "saving" });
  });
  try {
    const repos = draft.githubRepos
      .split(/[,\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const githubConfig = {
      ...(draft.githubLogin.trim() ? { login: draft.githubLogin.trim() } : {}),
      ...(repos.length ? { repos } : {}),
      webhook: { port: webhookPort.value! },
      ...(draft.webhookSecret.trim() ? { webhookSecret: draft.webhookSecret.trim() } : {}),
    };
    const boardConfig = {
      ...(draft.boardUrl.trim() ? { url: draft.boardUrl.trim() } : {}),
      ...(draft.boardProjectId.trim() ? { projectId: draft.boardProjectId.trim() } : {}),
      ...(draft.boardAccountable.trim() ? { accountable: draft.boardAccountable.trim() } : {}),
      ...(draft.boardToken.trim() ? { token: draft.boardToken.trim() } : {}),
    };
    const updated = await saveSettings({
      settings: {
        superAgent: {
          enabled: draft.enabled,
          ...(draft.workspace.trim() ? { workspace: draft.workspace.trim() } : {}),
          ...(routerId ? { routerProfileId: routerId } : {}),
          ...(workerId ? { workerProfileId: workerId } : {}),
          maxWorkers: maxWorkers.value!,
          workItems: { backend: draft.backend },
          ...(Object.keys(githubConfig).length > 0 ? { github: githubConfig } : {}),
          ...(draft.backend === "board" && Object.keys(boardConfig).length > 0 ? { board: boardConfig } : {}),
        },
      },
    });
    adoptSuperAgentSettings(updated, true);
    superAgentConfigStatus.set({ state: "saved", message: "超级代理配置已保存（重启服务后生效）。" });
    markConfigSaved();
    return true;
  } catch (err) {
    superAgentConfigStatus.set({
      state: "error",
      message: `保存失败，当前修改仍保留：${errorText(err)}`,
    });
    return false;
  } finally {
    superAgentBusy.set(false);
  }
}
