import { UrlScheme } from "nsh";
import {
  DEFAULT_READ_TIMEOUT_MS,
  fetchWithTimeout,
  type HttpConflictInfo,
  type HttpRequestOptions,
  HttpStatusError,
  parseHttpErrorPayload,
} from "./http-client";

export { HttpStatusError, type HttpConflictInfo, type HttpRequestOptions };

export type SessionStatus =
  | "idle"
  | "running"
  | "awaiting_approval"
  | "completed"
  | "cancelled"
  | "failed"
  | "interrupted";

export interface ConnectResponse {
  workspace: string;
  restrictWorkspace: boolean;
  cursor: number;
  clientId: string;
  recovery?: unknown[];
}

export interface SessionSummary {
  version: 1;
  id: string;
  title: string;
  workspace: string;
  originWorkspace?: string;
  projectId?: string;
  model: string;
  createdAt: string;
  updatedAt: string;
  status: SessionStatus;
  providerSourceId?: string;
  parentSessionId?: string;
  dispatchedBySessionId?: string;
  agentProfileId?: string;
  agentProfileName?: string;
  agentRole?: { kind: "router" | "worker" | "dispatcher"; ownerId: string };
  archived?: boolean;
}

export type DispatcherNoticeKind =
  | "dispatched"
  | "approval_requested"
  | "approval_resolved"
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted";

export interface DispatcherApprovalInfo {
  id: string;
  toolName: string;
  summary: string;
  command?: string;
}

export interface DispatcherNoticePayload {
  noticeId: string;
  childSessionId: string;
  runId?: string;
  kind: DispatcherNoticeKind;
  title: string;
  projectId?: string;
  workspace: string;
  status: SessionStatus;
  action?: "created" | "continued" | "steered" | "queued";
  summary?: string;
  changesCount?: number;
  approval?: DispatcherApprovalInfo;
  approvalId?: string;
  approved?: boolean;
  messageIndex?: number;
}

export interface DispatcherEvent {
  type: "dispatcher_update";
  dispatcherSessionId: string;
  timestamp: string;
  notice: DispatcherNoticePayload;
}

export interface ProjectInput {
  id: string;
  name: string;
  description?: string;
  primaryWorkspace: string;
  additionalFolders: readonly string[];
}

export interface Project extends ProjectInput {
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface SaveProjectInput {
  project: ProjectInput;
  expectedRevision?: number;
}

export interface RemoveProjectInput {
  projectId: string;
  expectedRevision?: number;
  deleteMemory?: boolean;
}

export interface TaskPlanStep {
  step: string;
  status: "pending" | "in_progress" | "completed";
}

export interface TaskPlan {
  id?: string;
  title?: string;
  explanation: string;
  steps: readonly TaskPlanStep[];
}

export interface AdvisorRequest {
  id: string;
  parentSessionId: string;
  parentRunId: string;
  childSessionId: string;
  toolCallId: string;
  question: string;
  context?: string;
  options?: readonly string[];
  recommendation?: string;
  status: "pending" | "answered" | "cancelled" | "expired" | "interrupted";
  createdAt: string;
  updatedAt: string;
  deadlineAt: string;
  answer?: string;
  nextInstruction?: string;
}

export interface AgentWorktreeInfo {
  repository: string;
  worktree: string;
  baseRevision: string;
}

export interface QueuedInput {
  inputId: string;
  sessionId: string;
  origin?: "background_task" | "superagent";
  sequence: number;
  state: "queued" | "bound" | "consumed" | "cancelled" | "uncertain" | "blocked";
  acceptedAt: string;
  updatedAt: string;
  runId: string | null;
  input: {
    sessionId: string;
    prompt: string;
    mode?: "build" | "plan";
    permission?: PermissionPreference;
    model?: string;
  } | null;
  reason?: string;
}

export interface InputQueueSnapshot {
  sessionId: string;
  paused: boolean;
  reason?: string;
  items: readonly QueuedInput[];
}

export interface CheckpointDto {
  id: string;
  sessionId: string;
  toolCallId: string;
  path: string;
  kind: "created" | "modified";
  state: "pending" | "completed" | "restored";
  createdAt: string;
  completedAt?: string;
  restoredAt?: string;
}

export interface WorkspaceFileEntryDto {
  name: string;
  path: string;
  kind: "directory" | "file";
  sizeBytes?: number;
  updatedAt?: string;
}

export interface WorkspaceDirectoryListingDto {
  workspace: string;
  path: string;
  parentPath: string | null;
  entries: readonly WorkspaceFileEntryDto[];
  truncated: boolean;
}

export interface WorkspaceFilePreviewDto {
  path: string;
  sizeBytes: number;
  content: string;
  truncated: boolean;
  binary: boolean;
}

export interface WorkspaceDirectoryPage {
  path: string;
  parent: string | null;
  directories: readonly { name: string; path: string }[];
  truncated: boolean;
}

export interface UsageStatsDto {
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalCachedTokens: number;
  totalTokens: number;
  totalSessions: number;
  totalRuns: number;
  averageCacheRate: number;
  models: readonly {
    model: string;
    totalTokens: number;
    runCount: number;
    sessionCount: number;
    estimatedCostUsd?: number;
  }[];
}

export interface HostRunState {
  runId: string;
  sessionId: string;
  status: SessionStatus;
  stopping: boolean;
  permission?: PermissionPreference;
  pendingApprovals: readonly ApprovalRequest[];
}

export interface HostState {
  hostId: string;
  protocolVersion: number;
  runs: readonly HostRunState[];
}

export interface SuperAgentState {
  enabled: true;
  workspace: string;
  routerSessionId: string | null;
}

export type WorkItemStatus =
  | "queued"
  | "running"
  | "waiting"
  | "ready"
  | "blocked"
  | "failed"
  | "stopped"
  | "done";

export interface WorkItem {
  id: string;
  status: WorkItemStatus;
  pendingStatus: WorkItemStatus | null;
  title: string;
  brief: string;
  threadIds: readonly string[];
  workerSessionId: string | null;
  routerSessionId: string;
  profileId: string;
  worktree: string | null;
  progress: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Suggestion {
  id: string;
  threadIds: readonly string[];
  brief: string;
  triggerIds: readonly string[];
  state: "pending" | "accepted" | "rejected";
  workId: string | null;
}

export interface OutboxItem {
  id: string;
  workId: string;
  kind: "comment" | "label" | "push" | "pull_request";
  target: Record<string, unknown>;
  body: Record<string, unknown>;
  state: "pending" | "approved" | "rejected" | "sent" | "failed";
  error: string | null;
  createdAt: string;
  decidedAt: string | null;
  sentAt: string | null;
}

export interface ToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface DiffLine {
  op: "equal" | "delete" | "insert";
  text: string;
}

export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: readonly DiffLine[];
}

export interface DiffPatch {
  version?: number;
  status?: "complete" | "truncated" | "unavailable";
  reason?: string;
  added?: number;
  removed?: number;
  omittedLines?: number;
  omittedHunks?: number;
  hunks?: readonly DiffHunk[];
}

export interface FileChangeSummary {
  path: string;
  kind: "created" | "modified" | "deleted";
  patch?: DiffPatch;
}

export interface MessageCitation {
  title?: string;
  url: string;
}

export type Message =
  | { role: "system"; content: string }
  | {
      role: "user";
      content: string;
      images?: unknown[];
      origin?: string;
    }
  | {
      role: "assistant";
      content: string | null;
      reasoning?: string;
      generationId?: string;
      citations?: readonly MessageCitation[];
      tool_calls?: ToolCall[];
    }
  | { role: "tool"; content: string; tool_call_id: string };

export interface SessionSnapshot extends SessionSummary {
  messages: Message[];
  events: AgentEvent[];
  changes?: readonly FileChangeSummary[];
  pendingTool?: ToolCall;
  plan?: TaskPlan;
  plans?: readonly TaskPlan[];
  advisorRequests?: readonly AdvisorRequest[];
  agentWorktree?: AgentWorktreeInfo;
  agentTask?: string;
  forkedFrom?: string;
  /** Renderer-only paging metadata; present when the transcript is a window into the durable log. */
  readonly transcript?: SessionPageInfo;
}

/** Cursor into a paged transcript; `before` and `from` are mutually exclusive execution-turn boundaries. */
export interface SessionPageRequest {
  readonly before?: number;
  readonly from?: number;
}

export interface SessionPageInfo {
  readonly messageOffset: number;
  readonly eventOffset: number;
  readonly messageEnd: number;
  readonly eventEnd: number;
  readonly totalMessages: number;
  readonly firstTurn: number;
  readonly hasMore: boolean;
  readonly usageBefore?: unknown;
}

export interface SessionPage {
  readonly snapshot: SessionSnapshot;
  readonly page: SessionPageInfo;
}

export interface ApprovalRequest {
  id: string;
  sessionId: string;
  toolCallId: string;
  toolName: string;
  childSessionId?: string;
  description: string;
  command?: readonly string[];
}

export interface Usage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedPromptTokens?: number;
}

/**
 * The event union is large; the workbench consumes a deliberately small,
 * display-oriented subset and keeps the rest opaque.
 */
export interface AgentEvent {
  type: string;
  sessionId: string;
  timestamp: string;
  turn?: number;
  step?: number;
  generationId?: string;
  messageIndex?: number;
  text?: string;
  status?: SessionStatus | "superseded";
  model?: string;
  permission?: "readonly" | "workspace" | "unrestricted";
  title?: string;
  request?: ApprovalRequest | AdvisorRequest;
  approvalId?: string;
  approved?: boolean;
  plan?: TaskPlan;
  childSessionId?: string;
  summary?: string;
  currentTool?: { name: string; target: string };
  call?: ToolCall;
  toolCallId?: string;
  previewId?: string;
  name?: string;
  argumentsChars?: number;
  linesAdded?: number;
  linesRemoved?: number;
  attempt?: number;
  maxAttempts?: number;
  reason?: string;
  error?: { code?: string; message: string; retryable?: boolean };
  usage?: Usage | {
    windowTokens?: number | null;
    usedTokens?: number;
    estimated?: boolean;
  };
  result?: { content?: string; isError?: boolean; changes?: readonly FileChangeSummary[] };
  notice?: DispatcherNoticePayload;
  [key: string]: unknown;
}

export type HostEvent =
  | { runId: string; event: AgentEvent }
  | DispatcherEvent
  | { type: string; [key: string]: unknown };

export interface EventBatch {
  cursor: number;
  events: HostEvent[];
}

export interface RunHandle {
  runId: string;
  sessionId: string;
}

export type ProviderProtocol = "chat-completions" | "responses" | "anthropic" | "gemini";
export type ReasoningEffort = "default" | "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export type ThemePreference = "system" | "light" | "dark";
export type PermissionPreference = "readonly" | "workspace" | "unrestricted";
export type ProviderEndpoints = Partial<Record<ProviderProtocol, string | undefined>>;

/** Public, normalized model metadata. Missing capabilities are unknown, never secrets. */
export interface ModelCatalogEntry {
  id: string;
  contextWindowTokens: number | null;
  displayName?: string;
  maxOutputTokens?: number | null;
  inputModalities?: readonly string[];
  outputModalities?: readonly string[];
  reasoningEffort?: ReasoningEffort;
  reasoningEfforts?: readonly string[];
  tools?: boolean;
  vision?: boolean;
  protocols?: readonly ProviderProtocol[];
  pricing?: {
    input?: number;
    output?: number;
    cacheRead?: number;
    currency?: string;
    source?: string;
    updatedAt?: string;
  };
  provenance?: Readonly<Record<string, "upstream" | "reference" | "user">>;
}

export type ModelCatalog = readonly ModelCatalogEntry[];

export interface ModelSelection {
  mode: "all" | "selected" | "none";
  models?: readonly string[];
  manual?: ModelCatalog;
  overrides?: Readonly<Record<string, Partial<Omit<ModelCatalogEntry, "id">> & { apiMode?: ProviderProtocol }>>;
}

export interface PublicProviderPreset {
  id: string;
  name: string;
  kind: "vendor" | "relay" | "local" | "custom";
  endpoints: ProviderEndpoints;
  regionLabel?: string;
  regions?: readonly {
    id: string;
    name: string;
    endpoints: ProviderEndpoints;
    website?: string;
    keysUrl?: string;
  }[];
  website?: string;
  keysUrl?: string;
  noKey?: boolean;
}

export type ModelAccessResult =
  | { type: "presets"; presets: readonly PublicProviderPreset[] }
  | {
      type: "catalog";
      sourceId: string;
      models: ModelCatalog;
      stale?: boolean;
      fetchedAt?: string;
      error?: string;
    };

export interface PublicCredential {
  id: string;
  label: string;
  enabled: boolean;
  type: "api-key" | "account";
  status: "ready" | "disabled" | "expired" | "signed-out";
  platform?: string;
  expiresAt?: number;
  protocol?: ProviderProtocol;
}

/** Public projection of a Forge provider source: it never contains secrets. */
export interface PublicProviderSource {
  id: string;
  label: string;
  baseUrl: string;
  model: string;
  apiMode?: ProviderProtocol;
  revision: number;
  hasApiKey: boolean;
  preset?: string;
  endpoints?: ProviderEndpoints;
  activeCredentialId?: string;
  credentials?: readonly PublicCredential[];
  connection?: {
    headerNames?: readonly string[];
    hasExtraBody?: boolean;
    hasProxy?: boolean;
    hasVertex?: boolean;
    auth?: { type?: "auto" | "bearer" | "api-key" | "none" | "header"; header?: string };
  };
  credentialRouting?: "order" | "rotate" | "usage" | "smart" | "pace";
  sticky?: boolean;
  modelSelection?: ModelSelection;
  modelAliases?: Readonly<Record<string, string>>;
}

export interface ImageAttachment {
  name: string;
  dataUrl: string;
}

export interface ProjectContextDto {
  workspace: string;
  instructionSources: readonly { path: string; order: number; bytes: number }[];
  skills: readonly {
    id: string;
    name: string;
    description: string;
    version: string | null;
    sourceDirectory: string;
    provenance: "workspace-forge" | "workspace-agents" | "user";
  }[];
  warnings: readonly string[];
  counts: { instructions: number; skills: number; warnings: number };
}

export interface SessionDiagnosticsDto {
  transcriptChars: number;
  projectedChars: number;
  messageCount: number;
  summaryFallback: boolean;
}

export type AgentToolGroup = "read" | "edit" | "command" | "web" | "browser" | "mcp" | "memory";

export interface AgentProfile {
  id: string;
  name: string;
  description: string;
  whenToUse: string;
  instructions: string;
  enabled: boolean;
  model: { mode: "inherit" } | { mode: "fixed"; providerSourceId: string; model: string };
  permission: PermissionPreference;
  tools: { mode: "inherit" } | { mode: "restricted"; groups: readonly AgentToolGroup[]; mcpServers: readonly string[] };
  isolation: "shared" | "worktree";
  revision: number;
}

export interface PublicSuperAgentSettings {
  enabled?: boolean;
  workspace?: string;
  routerProfileId?: string;
  workerProfileId?: string;
  maxWorkers?: number;
  workItems?: { backend?: "local" | "board" };
  github?: {
    login?: string;
    repos?: readonly string[];
    webhook?: { host?: string; port?: number; maxBodyBytes?: number };
    hasWebhookSecret?: boolean;
  };
  board?: {
    url?: string;
    projectId?: string;
    accountable?: string;
    hasToken?: boolean;
  };
}

export interface SuperAgentSettingsInput {
  enabled?: boolean;
  workspace?: string;
  routerProfileId?: string;
  workerProfileId?: string;
  maxWorkers?: number;
  workItems?: { backend?: "local" | "board" };
  github?: {
    login?: string;
    repos?: readonly string[];
    webhook?: { host?: string; port?: number };
    webhookSecret?: string;
  };
  board?: {
    url?: string;
    projectId?: string;
    accountable?: string;
    token?: string;
  };
}

export type AgentProfileOperation =
  | {
      type: "save";
      profile: Omit<AgentProfile, "revision">;
      expectedRevision: number;
    }
  | { type: "remove"; id: string; expectedRevision: number };

export interface PublicSettings {
  baseUrl: string;
  model: string;
  apiMode?: ProviderProtocol;
  theme: ThemePreference;
  defaultPermission: PermissionPreference;
  requestTimeoutMs: number;
  contextBudgetChars: number;
  contextBudgetTokens?: number | null;
  reasoningEffort?: ReasoningEffort;
  hasApiKey: boolean;
  isConfigured: boolean;
  providerSources?: readonly PublicProviderSource[];
  activeSourceId?: string;
  environmentOverride?: boolean;
  agentProfiles?: readonly AgentProfile[];
  superAgent?: PublicSuperAgentSettings;
}

export interface ProviderSourceSave {
  id: string;
  label: string;
  baseUrl: string;
  model: string;
  apiMode?: ProviderProtocol;
  preset?: string;
  endpoints?: ProviderEndpoints;
  modelSelection?: ModelSelection;
  modelAliases?: Readonly<Record<string, string>>;
  credentialRouting?: "order" | "rotate" | "usage" | "smart" | "pace";
  sticky?: boolean;
  activeCredentialId?: string;
}

export type ProviderSourceOperation =
  | {
      type: "save";
      source: ProviderSourceSave;
      apiKey?: string;
      expectedRevision?: number;
    }
  | { type: "activate"; id: string }
  | { type: "remove"; id: string; forgottenSessionIds?: readonly string[] };

export interface SettingsPatch {
  theme?: ThemePreference;
  defaultPermission?: PermissionPreference;
  reasoningEffort?: ReasoningEffort;
  requestTimeoutMs?: number;
  contextBudgetChars?: number;
  contextBudgetTokens?: number | null;
  superAgent?: SuperAgentSettingsInput;
}

/** The subset of Forge Core's ConfigureInput written by this workbench. */
export interface ConfigureInput {
  apiKey?: string;
  source?: ProviderSourceOperation;
  agent?: AgentProfileOperation;
  settings?: SettingsPatch;
}

interface RpcSuccess<T> {
  id: string;
  ok: true;
  method: string;
  result: T;
}

interface RpcFailure {
  id: string;
  ok: false;
  method: string;
  error?: { code?: string; message?: string; retryable?: boolean };
}

type RpcEnvelope<T> = RpcSuccess<T> | RpcFailure;

/** RFC 4122 version 4, without depending on a secure-context randomUUID. */
export function requestId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function pageOrigin(): string {
  try {
    const page = UrlScheme.url();
    if (page) return new URL(page).origin;
  } catch {
    // UrlScheme is optional on non-web hosts; import.meta.url is same-origin here.
  }
  return new URL(import.meta.url).origin;
}

const IDEMPOTENT_RPC_METHODS = new Set<string>([
  "getSettings",
  "listModels",
  "modelAccess",
  "listSessions",
  "getSessionPage",
  "listInputs",
  "getHostState",
  "listProjects",
  "listCheckpoints",
  "getCheckpointDiff",
  "listWorkspaceEntries",
  "readWorkspaceFile",
  "getProjectContext",
  "getDiagnostics",
  "getUsageStats",
  "getSuperAgentState",
  "listWorkItems",
  "listSuggestions",
  "listOutbox",
  "getDispatcherSession",
]);

export function isIdempotentRpcMethod(method: string): boolean {
  return IDEMPOTENT_RPC_METHODS.has(method);
}

export class RpcError extends Error {
  readonly code?: string;
  readonly retryable?: boolean;

  constructor(message: string, code?: string, retryable?: boolean) {
    super(message);
    this.name = "RpcError";
    if (code !== undefined) this.code = code;
    if (retryable !== undefined) this.retryable = retryable;
  }
}

export function isAuthFailureError(error: unknown): boolean {
  if (error instanceof HttpStatusError && error.status === 401) return true;
  if (error instanceof Error && /\b401\b|pairing required|authentication required/i.test(error.message)) {
    return true;
  }
  return false;
}

export interface EventStreamCallbacks {
  onOpen?: () => void;
  onEvents?: (events: HostEvent[], cursor: number) => void;
  onClose?: (code: number, reason: string) => void;
  onError?: () => void;
}

/** Small protocol client for the trusted-LAN Forge Web host. */
export class ForgeApiClient {
  private clientId: string | undefined;
  private socket: WebSocket | undefined;
  private leaseRecoveryPromise: Promise<boolean> | undefined;
  onLeaseExpired?: () => Promise<boolean>;

  get connectedClientId(): string | undefined {
    return this.clientId;
  }

  private async recoverExpiredLease(): Promise<boolean> {
    if (!this.onLeaseExpired) return false;
    if (!this.leaseRecoveryPromise) {
      this.leaseRecoveryPromise = this.onLeaseExpired()
        .catch(() => false)
        .finally(() => {
          this.leaseRecoveryPromise = undefined;
        });
    }
    return this.leaseRecoveryPromise;
  }

  async connect(options?: HttpRequestOptions): Promise<ConnectResponse> {
    const response = await fetchWithTimeout("/api/connect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      timeoutMs: options?.timeoutMs ?? DEFAULT_READ_TIMEOUT_MS,
      ...(options?.signal ? { signal: options.signal } : {}),
    });
    if (!response.ok) {
      const payload = await parseHttpErrorPayload(response);
      throw new HttpStatusError(response.status, payload.message, payload);
    }
    const value = await response.json() as ConnectResponse;
    if (!value.clientId || !Number.isSafeInteger(value.cursor)) {
      throw new Error("Forge Core returned an invalid connection response.");
    }
    this.clientId = value.clientId;
    return value;
  }

  async connectionResumable(cursor: number, options?: HttpRequestOptions): Promise<boolean> {
    if (!this.clientId) return false;
    const response = await fetchWithTimeout("/api/connection", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forge-Client": this.clientId,
      },
      body: JSON.stringify({ cursor }),
      timeoutMs: options?.timeoutMs ?? 10_000,
      ...(options?.signal ? { signal: options.signal } : {}),
    });
    if (!response.ok) return false;
    const value = await response.json() as { resumable?: boolean };
    return value.resumable === true;
  }

  async rpc<T>(
    method: string,
    fields: Record<string, unknown> = {},
    options?: HttpRequestOptions,
  ): Promise<T> {
    if (!this.clientId) throw new Error("Forge Core is not connected.");
    const execute = async (): Promise<Response> => {
      if (!this.clientId) throw new Error("Forge Core is not connected.");
      const id = requestId();
      const timeoutMs = options?.timeoutMs ?? (isIdempotentRpcMethod(method) ? DEFAULT_READ_TIMEOUT_MS : 30_000);
      const response = await fetchWithTimeout("/api/rpc", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forge-Client": this.clientId,
        },
        body: JSON.stringify({ id, method, ...fields }),
        timeoutMs,
        ...(options?.signal ? { signal: options.signal } : {}),
      });
      (response as Response & { __rpcId?: string }).__rpcId = id;
      return response;
    };

    let response = await execute();
    if (response.status === 410) {
      const recovered = await this.recoverExpiredLease();
      if (recovered && isIdempotentRpcMethod(method)) {
        response = await execute();
      } else if (recovered) {
        throw new HttpStatusError(410, "连接会话已自动刷新，请重新执行刚才的操作。");
      }
    }

    if (!response.ok) {
      const payload = await parseHttpErrorPayload(response);
      throw new HttpStatusError(response.status, payload.message, payload);
    }
    const expectedId = (response as Response & { __rpcId?: string }).__rpcId;
    const envelope = await response.json() as RpcEnvelope<T>;
    if ((expectedId && envelope.id !== expectedId) || envelope.method !== method) {
      throw new Error("Forge Core returned a mismatched RPC response.");
    }
    if (!envelope.ok) {
      throw new RpcError(
        envelope.error?.message ?? `Forge RPC ${method} failed.`,
        envelope.error?.code,
        envelope.error?.retryable,
      );
    }
    return envelope.result;
  }

  async browseWorkspaces(path?: string, options?: HttpRequestOptions): Promise<WorkspaceDirectoryPage> {
    if (!this.clientId) throw new Error("Forge Core is not connected.");
    const execute = () => {
      if (!this.clientId) throw new Error("Forge Core is not connected.");
      return fetchWithTimeout("/api/workspaces/browse", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forge-Client": this.clientId,
        },
        body: JSON.stringify(path ? { path } : {}),
        timeoutMs: options?.timeoutMs ?? DEFAULT_READ_TIMEOUT_MS,
        ...(options?.signal ? { signal: options.signal } : {}),
      });
    };
    let response = await execute();
    if (response.status === 410 && await this.recoverExpiredLease()) {
      response = await execute();
    }
    if (!response.ok) {
      const payload = await parseHttpErrorPayload(response);
      throw new HttpStatusError(response.status, payload.message, payload);
    }
    return await response.json() as WorkspaceDirectoryPage;
  }

  openEvents(cursor: number, callbacks: EventStreamCallbacks): void {
    if (!this.clientId) throw new Error("Forge Core is not connected.");
    this.closeEvents();
    const origin = pageOrigin();
    const socketOrigin = origin.replace(/^http:/, "ws:").replace(/^https:/, "wss:");
    const query = `clientId=${encodeURIComponent(this.clientId)}&cursor=${encodeURIComponent(String(cursor))}`;
    const socket = new WebSocket(`${socketOrigin}/api/events?${query}`);
    this.socket = socket;
    socket.onopen = () => {
      if (this.socket !== socket) return;
      callbacks.onOpen?.();
    };
    socket.onerror = () => {
      if (this.socket !== socket) return;
      callbacks.onError?.();
    };
    socket.onclose = (event) => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      callbacks.onClose?.(event.code, event.reason);
    };
    socket.onmessage = (event) => {
      if (this.socket !== socket) return;
      if (typeof event.data !== "string") return;
      let batch: EventBatch;
      try {
        batch = JSON.parse(event.data) as EventBatch;
      } catch {
        return;
      }
      if (!Number.isSafeInteger(batch.cursor) || !Array.isArray(batch.events)) return;
      try {
        callbacks.onEvents?.(batch.events, batch.cursor);
        // Core's lease and replay logic expect explicit cursor acknowledgements.
        if (this.socket === socket && socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ cursor: batch.cursor }));
        }
      } catch (error) {
        console.error("event handling failed", error);
      }
    };
  }

  closeEvents(): void {
    const socket = this.socket;
    this.socket = undefined;
    if (!socket) return;
    socket.onopen = null;
    socket.onerror = null;
    socket.onclose = null;
    socket.onmessage = null;
    if (socket.readyState !== WebSocket.CLOSED) socket.close();
  }

  close(): void {
    this.closeEvents();
    this.clientId = undefined;
  }
}
