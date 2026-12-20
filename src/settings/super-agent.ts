import { batch, computed, signal } from "nsh";
import { errorText } from "../format";
import type { AgentProfile, PermissionPreference, PublicSettings } from "../protocol";
import { coreSettings, saveSettings, settingsWritable, workspace } from "../store";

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

export interface AgentProfileDraftFields {
  id: string;
  name: string;
  description: string;
  instructions: string;
  isolation: "shared" | "worktree";
  permission: PermissionPreference;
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
export const superAgentError = signal<string | undefined>();
export const superAgentNotice = signal<string | undefined>();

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
  });
  return true;
}

export function updateSuperAgentDraft(patch: Partial<SuperAgentDraft>): void {
  if (!baseline()) {
    const current = coreSettings();
    if (current) {
      const seeded = draftFrom(current);
      batch(() => {
        baseline.set(seeded);
        superAgentDraft.set({ ...seeded, ...patch });
      });
      return;
    }
  }
  superAgentDraft.set({ ...superAgentDraft(), ...patch });
}

export function resetSuperAgentDraft(): void {
  const base = baseline();
  batch(() => {
    superAgentDraft.set(base ? { ...base, webhookSecret: "", boardToken: "" } : { ...EMPTY_SUPER_AGENT });
    agentProfileBaseline.set(undefined);
    agentProfileDraft.set({ ...EMPTY_AGENT_PROFILE });
    superAgentError.set(undefined);
    superAgentNotice.set(undefined);
  });
}

export function toggleAgentProfileDraft(): void {
  const current = agentProfileDraft();
  agentProfileDraft.set({ ...current, open: !current.open });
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
  });
}

export function updateAgentProfileDraft(patch: Partial<AgentProfileDraftFields>): void {
  agentProfileDraft.set({ ...agentProfileDraft(), ...patch });
}

export function resetAgentProfileDraft(): void {
  batch(() => {
    agentProfileBaseline.set(undefined);
    agentProfileDraft.set({ ...EMPTY_AGENT_PROFILE });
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
  if (!/^[a-z][a-z0-9_-]{0,63}$/.test(normalizedId)) {
    superAgentError.set("角色 ID 必须以小写字母开头，仅允许小写字母、数字、下划线或连字符（最多 64 个字符）。");
    return false;
  }
  superAgentBusy.set(true);
  superAgentError.set(undefined);
  superAgentNotice.set(undefined);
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
      superAgentNotice.set(`已保存角色「${input.name.trim()}」`);
      agentProfileBaseline.set(undefined);
      agentProfileDraft.set({ ...EMPTY_AGENT_PROFILE });
    });
    return true;
  } catch (err) {
    superAgentError.set(errorText(err));
    return false;
  } finally {
    superAgentBusy.set(false);
  }
}

export async function removeAgentProfile(id: string): Promise<boolean> {
  if (!settingsWritable() || superAgentBusy()) return false;
  const existing = (coreSettings()?.agentProfiles ?? []).find((p) => p.id === id);
  if (!existing) return false;
  superAgentBusy.set(true);
  superAgentError.set(undefined);
  superAgentNotice.set(undefined);
  try {
    const updated = await saveSettings({
      agent: {
        type: "remove",
        id: existing.id,
        expectedRevision: existing.revision,
      },
    });
    adoptSuperAgentSettings(updated);
    superAgentNotice.set(`已删除角色「${existing.name}」`);
    return true;
  } catch (err) {
    superAgentError.set(errorText(err));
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
  superAgentNotice.set("已创建 sa-router 与 sa-worker 默认角色");
  return true;
}

export async function saveSuperAgentConfig(): Promise<boolean> {
  if (!settingsWritable() || superAgentBusy()) return false;
  const draft = superAgentDraft();
  superAgentBusy.set(true);
  superAgentError.set(undefined);
  superAgentNotice.set(undefined);
  try {
    const repos = draft.githubRepos
      .split(/[,\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const portNum = Number(draft.webhookPort);
    const workersNum = Number(draft.maxWorkers);
    const routerId = draft.routerProfileId.trim().toLowerCase();
    const workerId = draft.workerProfileId.trim().toLowerCase();
    if (routerId && !/^[a-z][a-z0-9_-]{0,63}$/.test(routerId)) {
      superAgentError.set("Router 角色 ID 必须符合 ^[a-z][a-z0-9_-]{0,63}$ 格式。");
      return false;
    }
    if (workerId && !/^[a-z][a-z0-9_-]{0,63}$/.test(workerId)) {
      superAgentError.set("Worker 角色 ID 必须符合 ^[a-z][a-z0-9_-]{0,63}$ 格式。");
      return false;
    }
    const githubConfig = {
      ...(draft.githubLogin.trim() ? { login: draft.githubLogin.trim() } : {}),
      ...(repos.length ? { repos } : {}),
      ...(Number.isInteger(portNum) && portNum > 0 ? { webhook: { port: portNum } } : {}),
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
          ...(Number.isInteger(workersNum) && workersNum > 0 ? { maxWorkers: workersNum } : {}),
          workItems: { backend: draft.backend },
          ...(Object.keys(githubConfig).length > 0 ? { github: githubConfig } : {}),
          ...(draft.backend === "board" && Object.keys(boardConfig).length > 0 ? { board: boardConfig } : {}),
        },
      },
    });
    adoptSuperAgentSettings(updated, true);
    superAgentNotice.set("超级代理配置已保存（重启服务后生效）。");
    return true;
  } catch (err) {
    superAgentError.set(errorText(err));
    return false;
  } finally {
    superAgentBusy.set(false);
  }
}
