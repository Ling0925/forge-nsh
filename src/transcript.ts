import { describeToolTitleZh } from "./copy";
import { clampText, compactPath, oneLine, shortId } from "./format";
import type {
  DiffPatch,
  DispatcherNoticePayload,
  FileChangeSummary,
  ImageAttachment,
  MessageCitation,
  SessionSnapshot,
  SessionStatus,
  ToolCall,
} from "./protocol";
import type { IconName } from "./ui/icon";

export type ToolCategory = "read" | "write" | "command" | "web" | "agent" | "other";

export interface ToolChangeItem {
  path: string;
  kind: "created" | "modified" | "deleted";
  added?: number;
  removed?: number;
  patch?: DiffPatch;
}

export interface CommandResultSummary {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  signal: string | null;
  durationMs?: number;
  timedOut?: boolean;
  spawnFailed?: boolean;
  previewTruncated?: boolean;
}

export interface ToolFileTargetArgs {
  readonly path: string;
  readonly line?: number;
}

export interface ToolExecutionItem {
  id: string;
  name: string;
  label: string;
  icon: IconName;
  category: ToolCategory;
  summary: string;
  argumentsPretty?: string;
  argumentsRaw?: string;
  fileTargetArgs?: ToolFileTargetArgs;
  command?: string;
  cwd?: string;
  commandResult?: CommandResultSummary;
  output?: string;
  status: "done" | "error" | "pending";
  durationMs?: number;
  changes?: readonly ToolChangeItem[];
}

export interface UserTranscriptItem {
  id: string;
  kind: "user";
  text: string;
  timestamp?: string;
  attachments?: number;
  optimistic?: boolean;
  animateEnter?: boolean;
}

export interface RetryTurnInput {
  prompt: string;
  images: readonly ImageAttachment[];
}

export interface AssistantTranscriptItem {
  id: string;
  kind: "assistant";
  text: string;
  timestamp?: string;
  retryInput?: RetryTurnInput;
  live?: boolean;
  settling?: boolean;
  animateEnter?: boolean;
  generationId?: string;
  model?: string;
  citations?: readonly MessageCitation[];
}

export interface TurnDividerTranscriptItem {
  id: string;
  kind: "turn_divider";
  durationMs: number;
}

export interface ReasoningTranscriptItem {
  id: string;
  kind: "reasoning";
  text: string;
  charCount: number;
  live?: boolean;
  settling?: boolean;
  animateEnter?: boolean;
  generationId?: string;
}

export interface ToolGroupTranscriptItem {
  id: string;
  kind: "tool_group";
  calls: readonly ToolExecutionItem[];
}

export interface BotDispatchTranscriptItem {
  id: string;
  kind: "bot_dispatch";
  targetKind: "forge" | "pty";
  sessionId: string;
  paneId?: string;
  runId?: string;
  title: string;
  projectId?: string;
  workspace?: string;
  action: "created" | "continued" | "steered" | "queued" | "spawned";
  preset?: string;
}

export interface DispatcherNoticeTranscriptItem {
  id: string;
  kind: "dispatcher_notice";
  timestamp: string;
  notice: DispatcherNoticePayload;
  resolvedApproved?: boolean;
}

export type TranscriptItem =
  | UserTranscriptItem
  | AssistantTranscriptItem
  | TurnDividerTranscriptItem
  | ReasoningTranscriptItem
  | ToolGroupTranscriptItem
  | BotDispatchTranscriptItem
  | DispatcherNoticeTranscriptItem;

const PATH_KEYS = ["path", "file_path", "filePath", "target", "directory", "dir"] as const;
const COMMAND_KEYS = ["command", "cmd", "argv"] as const;
const TEXT_KEYS = ["query", "pattern", "regex", "url", "prompt", "name"] as const;
const FILE_TOOL_NAMES = new Set([
  "read_file",
  "edit_file",
  "patch_file",
  "apply_patch",
  "write_file",
  "append_file",
  "delete_file",
  "lsp",
]);
const TOOL_FILE_PATH_KEYS = ["path", "file_path", "filePath", "target"] as const;
const TOOL_FILE_LINE_KEYS = ["start_line", "startLine", "line", "offset"] as const;

const TARGET_KEYS = [
  "path",
  "file_path",
  "filePath",
  "argv",
  "command",
  "query",
  "pattern",
  "url",
  "ownership",
  "id",
  "task",
  "resolution",
  "cwd",
  "skill",
  "reason",
] as const;

/** Display-only best-effort masking matching Forge Core's shared tool-activity helper. */
export function redactCommandArguments(command: readonly string[] = []): readonly string[] {
  let redactNext = false;
  return command.map((arg) => {
    if (redactNext) {
      redactNext = false;
      return "[REDACTED]";
    }
    if (/^--?(?:api[-_]?key|access[-_]?token|token|password|secret|authorization)$/i.test(arg)) {
      redactNext = true;
      return arg;
    }
    return arg
      .replace(/\b(?:sk-[\w-]{8,}|gh[pousr]_[\w]{20,}|AKIA[A-Z0-9]{16})\b/g, "[REDACTED]")
      .replace(/((?:api[-_]?key|token|password|secret|authorization)\s*[=:]\s*)\S+/gi, "$1[REDACTED]")
      .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
      .replace(/(https?:\/\/)[^/\s@]+@/gi, "$1[REDACTED]@");
  });
}

function extractToolActivityFromParsed(name: string, parsed: unknown): { name: string; target: string } {
  let target = "";
  if (typeof parsed === "object" && parsed !== null) {
    const args = parsed as Record<string, unknown>;
    if (name === "run_command" && Array.isArray(args.argv)) {
      const argv = args.argv.filter((a): a is string => typeof a === "string");
      target = oneLine(redactCommandArguments(argv).join(" "), 80);
    } else if (name === "command_task") {
      const action = typeof args.action === "string" ? args.action : "";
      const id = typeof args.id === "string" ? args.id : "";
      const shortTaskId = id ? `#${shortId(id, 8)}` : "";
      target = [action, shortTaskId].filter(Boolean).join(" · ");
    } else if (name === "web_search") {
      if (typeof args.query === "string" && args.query) {
        target = oneLine(args.query, 80);
      } else if (Array.isArray(args.queries) && args.queries.length) {
        target = oneLine(args.queries.filter((q): q is string => typeof q === "string").join("; "), 80);
      } else if (typeof args.url === "string" && args.url) {
        target = oneLine(args.url, 80);
      } else if (typeof args.pattern === "string" && args.pattern) {
        target = oneLine(args.pattern, 80);
      }
    } else {
      for (const key of TARGET_KEYS) {
        const field = args[key];
        if (typeof field === "string" && field.trim()) {
          target = key === "path" || key === "file_path" || key === "filePath" || key === "cwd"
            ? compactPath(field.trim(), 56)
            : oneLine(field.trim(), 80);
          break;
        }
        if (Array.isArray(field)) {
          const parts = field.filter((a): a is string => typeof a === "string");
          if (parts.length) {
            target = oneLine(parts.join(" "), 80);
            break;
          }
        }
      }
    }
  }
  return {
    name: name.slice(0, 256),
    target: target.slice(0, 256),
  };
}

export function extractToolActivity(call: ToolCall): { name: string; target: string } {
  try {
    const parsed: unknown = JSON.parse(call.function.arguments);
    return extractToolActivityFromParsed(call.function.name, parsed);
  } catch {
    // Malformed arguments still show the tool name.
    return {
      name: call.function.name.slice(0, 256),
      target: "",
    };
  }
}

function extractCommandActivityFromParsed(parsed: unknown): { command: string; cwd: string } {
  let command = "";
  let cwd = "";
  if (typeof parsed === "object" && parsed !== null) {
    const args = parsed as Record<string, unknown>;
    const argv = Array.isArray(args.argv)
      ? args.argv.filter((a): a is string => typeof a === "string")
      : typeof args.command === "string"
        ? [args.command]
        : [];
    command = redactCommandArguments(argv).join(" ");
    if (typeof args.cwd === "string") cwd = args.cwd;
  }
  return { command: command.slice(0, 4096), cwd: cwd.slice(0, 2048) };
}

export function extractCommandActivity(call: ToolCall): { command: string; cwd: string } {
  try {
    const parsed: unknown = JSON.parse(call.function.arguments);
    return extractCommandActivityFromParsed(parsed);
  } catch {
    // Omit malformed command evidence.
    return { command: "", cwd: "" };
  }
}

function extractFileTargetArgsFromParsed(parsed: unknown): ToolFileTargetArgs | undefined {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const record = parsed as Record<string, unknown>;
  let foundPath: string | undefined;
  for (const key of TOOL_FILE_PATH_KEYS) {
    const val = record[key];
    if (typeof val === "string" && val.trim()) {
      foundPath = val.trim();
      break;
    }
  }
  if (!foundPath) return undefined;
  let foundLine: number | undefined;
  for (const key of TOOL_FILE_LINE_KEYS) {
    const val = record[key];
    if (typeof val === "number" && Number.isFinite(val) && val > 0) {
      foundLine = Math.floor(val);
      break;
    }
  }
  return foundLine !== undefined ? { path: foundPath, line: foundLine } : { path: foundPath };
}

export function describeTool(name: string): { label: string; category: ToolCategory; icon: IconName } {
  const label = describeToolTitleZh(name);
  switch (name) {
    case "read_file":
      return { label, category: "read", icon: "file" };
    case "list_files":
    case "list_directory":
      return { label, category: "read", icon: "folder" };
    case "search_files":
    case "grep":
    case "glob":
    case "find_files":
      return { label, category: "read", icon: "search" };
    case "lsp":
      return { label, category: "read", icon: "code" };
    case "git_status":
    case "git_diff":
    case "git_log":
      return { label, category: "read", icon: "git-branch" };
    case "get_memory":
    case "search_memory":
      return { label, category: "read", icon: "brain" };
    case "edit_file":
    case "patch_file":
    case "apply_patch":
      return { label, category: "write", icon: "edit" };
    case "write_file":
    case "append_file":
      return { label, category: "write", icon: "code" };
    case "delete_file":
      return { label, category: "write", icon: "trash" };
    case "run_command":
    case "command_task":
    case "read_command_output":
      return { label, category: "command", icon: "terminal" };
    case "web_search":
      return { label, category: "web", icon: "search" };
    case "web_fetch":
    case "fetch_url":
      return { label, category: "web", icon: "arrow-up-right" };
    case "spawn_agent":
    case "async_task":
    case "bot_dispatch":
      return { label, category: "agent", icon: "bot" };
    case "bot_list_projects":
      return { label, category: "read", icon: "layers" };
    case "bot_list_sessions":
      return { label, category: "read", icon: "inbox" };
    case "bot_read_session":
      return { label, category: "read", icon: "info" };
    case "bot_answer_approval":
      return { label, category: "agent", icon: "shield" };
    case "bot_cancel_session":
      return { label, category: "agent", icon: "close" };
    case "bot_archive_session":
      return { label, category: "agent", icon: "folder" };
    case "update_plan":
      return { label, category: "agent", icon: "compass" };
    default: {
      if (name.startsWith("browser_")) {
        return { label, category: "web", icon: "compass" };
      }
      if (name.startsWith("mcp__")) {
        return { label, category: "other", icon: "layers" };
      }
      return { label, category: "other", icon: "sparkles" };
    }
  }
}

const MAX_PARSE_CACHE = 512;
const MAX_PRETTY_CACHE = 64;
const INLINE_CACHE_KEY_LIMIT = 512;
const CACHE_MISS = Symbol("cache_miss");

class LruCache<V> {
  private readonly map = new Map<string, V>();
  private readonly maxSize: number;

  constructor(maxSize: number) {
    this.maxSize = maxSize;
  }

  get(key: string): V | typeof CACHE_MISS {
    if (!this.map.has(key)) return CACHE_MISS;
    const value = this.map.get(key)!;
    this.map.delete(key);
    this.map.set(key, value);
    return value;
  }

  set(key: string, value: V): V {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxSize) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    this.map.set(key, value);
    return value;
  }
}

function cacheKeyForString(input: string, prefix = ""): string {
  const len = input.length;
  if (len <= INLINE_CACHE_KEY_LIMIT) {
    return prefix ? `${prefix}\0s:${input}` : `s:${input}`;
  }
  // Bounded-time dual 32-bit FNV-1a / Murmur-mix fingerprint over head (256 chars),
  // ~128 evenly-spaced middle samples, tail (256 chars), and exact length so large
  // payloads (> 16 KB) are cached in O(1) time without retaining raw string references.
  let h1 = 0x811c9dc5 ^ len;
  let h2 = 0x9e3779b1 ^ len;
  for (let i = 0; i < 256; i += 1) {
    const code = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193);
    h2 = Math.imul(h2 ^ (code + i), 0x85ebca6b);
  }
  const middleEnd = len - 256;
  const step = Math.max(1, (middleEnd - 256) >> 7);
  for (let i = 256; i < middleEnd; i += step) {
    const code = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193);
    h2 = Math.imul(h2 ^ (code + i), 0x85ebca6b);
  }
  for (let i = middleEnd; i < len; i += 1) {
    const code = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193);
    h2 = Math.imul(h2 ^ (code + i), 0x85ebca6b);
  }
  h1 ^= h1 >>> 16;
  h2 ^= h2 >>> 13;
  const hashPart = `h:${len}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
  return prefix ? `${prefix}\0${hashPart}` : hashPart;
}

interface AnalyzedToolCallArguments {
  readonly summary: string;
  readonly hasPretty: boolean;
  readonly command?: string;
  readonly cwd?: string;
  readonly fileTargetArgs?: ToolFileTargetArgs;
}

const commandResultCache = new LruCache<CommandResultSummary | undefined>(MAX_PARSE_CACHE);
const toolArgsCache = new LruCache<{ summary: string; pretty?: string }>(MAX_PARSE_CACHE);
const analyzedToolCallCache = new LruCache<AnalyzedToolCallArguments>(MAX_PARSE_CACHE);
const prettyArgsCache = new LruCache<string | undefined>(MAX_PRETTY_CACHE);

export function parseCommandResult(rawOutput: string | undefined): CommandResultSummary | undefined {
  if (!rawOutput) return undefined;
  const cacheKey = cacheKeyForString(rawOutput);
  const cached = commandResultCache.get(cacheKey);
  if (cached !== CACHE_MISS) {
    return cached;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawOutput);
  } catch {
    return commandResultCache.set(cacheKey, undefined);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return commandResultCache.set(cacheKey, undefined);
  }
  const record = parsed as Record<string, unknown>;
  const hasCommandShape = "stdout" in record || "stderr" in record || "exit_code" in record;
  if (!hasCommandShape) {
    return commandResultCache.set(cacheKey, undefined);
  }
  const result: CommandResultSummary = {
    stdout: typeof record.stdout === "string" ? clampText(record.stdout, 4000) : "",
    stderr: typeof record.stderr === "string" ? clampText(record.stderr, 4000) : "",
    exitCode: typeof record.exit_code === "number" ? record.exit_code : null,
    signal: typeof record.signal === "string" ? record.signal : null,
    ...(typeof record.duration_ms === "number" ? { durationMs: record.duration_ms } : {}),
    ...(typeof record.timed_out === "boolean" ? { timedOut: record.timed_out } : {}),
    ...(typeof record.spawn_failed === "boolean" ? { spawnFailed: record.spawn_failed } : {}),
    ...(typeof record.preview_truncated === "boolean" ? { previewTruncated: record.preview_truncated } : {}),
  };
  return commandResultCache.set(cacheKey, result);
}

function summarizeParsedToolArguments(
  trimmed: string,
  parseOk: boolean,
  parsed: unknown,
): { summary: string; hasPretty: boolean } {
  if (!trimmed) return { summary: "", hasPretty: false };
  if (!parseOk) {
    return { summary: oneLine(trimmed, 64), hasPretty: true };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      summary: oneLine(typeof parsed === "string" ? parsed : trimmed, 64),
      hasPretty: true,
    };
  }
  const record = parsed as Record<string, unknown>;

  for (const key of PATH_KEYS) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) {
      return { summary: compactPath(value.trim(), 56), hasPretty: true };
    }
  }
  for (const key of COMMAND_KEYS) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) {
      return { summary: oneLine(value.trim(), 72), hasPretty: true };
    }
    if (Array.isArray(value) && value.length > 0) {
      const joined = value.filter((item): item is string => typeof item === "string").join(" ");
      if (joined.trim()) {
        return {
          summary: oneLine(redactCommandArguments(joined.trim().split(/\s+/)).join(" "), 72),
          hasPretty: true,
        };
      }
    }
  }
  for (const key of TEXT_KEYS) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) {
      return { summary: oneLine(value.trim(), 64), hasPretty: true };
    }
  }

  const firstKey = Object.keys(record)[0];
  if (!firstKey) return { summary: "", hasPretty: false };
  const firstValue = record[firstKey];
  const compactValue = typeof firstValue === "string"
    ? oneLine(firstValue, 48)
    : oneLine(JSON.stringify(firstValue) ?? "", 48);
  return {
    summary: compactValue ? `${firstKey}: ${compactValue}` : firstKey,
    hasPretty: true,
  };
}

function formatPrettyFromParsed(
  trimmed: string,
  parseOk: boolean,
  parsed: unknown,
  hasPretty: boolean,
): string | undefined {
  if (!trimmed || !hasPretty) return undefined;
  if (!parseOk) return clampText(trimmed, 4000);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return clampText(JSON.stringify(parsed, null, 2) ?? trimmed, 4000);
  }
  return clampText(JSON.stringify(parsed, null, 2), 4000);
}

/**
 * Lazily formats tool call arguments into pretty-printed JSON clamped at 4,000 characters.
 * Returns `call.argumentsPretty` directly if already supplied (backward compatibility).
 */
export function formatToolArgumentsPretty(
  call: Pick<ToolExecutionItem, "argumentsPretty" | "argumentsRaw">,
): string | undefined {
  if (call.argumentsPretty !== undefined) return call.argumentsPretty;
  if (call.argumentsRaw === undefined) return undefined;
  const trimmed = call.argumentsRaw.trim();
  if (!trimmed) return undefined;
  const cacheKey = cacheKeyForString(trimmed);
  const cached = prettyArgsCache.get(cacheKey);
  if (cached !== CACHE_MISS) return cached;

  let parsed: unknown;
  let parseOk = true;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    parseOk = false;
  }
  if (!parseOk) {
    return prettyArgsCache.set(cacheKey, clampText(trimmed, 4000));
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return prettyArgsCache.set(cacheKey, clampText(JSON.stringify(parsed, null, 2) ?? trimmed, 4000));
  }
  const record = parsed as Record<string, unknown>;
  if (Object.keys(record).length === 0) {
    return prettyArgsCache.set(cacheKey, undefined);
  }
  return prettyArgsCache.set(cacheKey, clampText(JSON.stringify(record, null, 2), 4000));
}

function analyzeToolCallArguments(
  name: string,
  rawArgs: string,
  category: ToolCategory,
): AnalyzedToolCallArguments {
  const trimmed = rawArgs.trim();
  if (!trimmed) {
    return { summary: "", hasPretty: false };
  }
  const cacheKey = cacheKeyForString(trimmed, name);
  const cached = analyzedToolCallCache.get(cacheKey);
  if (cached !== CACHE_MISS) {
    return cached;
  }

  let parsed: unknown;
  let parseOk = true;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    parseOk = false;
  }

  const activity = parseOk
    ? extractToolActivityFromParsed(name, parsed)
    : { name: name.slice(0, 256), target: "" };
  const { summary: argSummary, hasPretty } = summarizeParsedToolArguments(trimmed, parseOk, parsed);
  const summary = activity.target || argSummary;
  const cmd = category === "command" && parseOk
    ? extractCommandActivityFromParsed(parsed)
    : undefined;
  const fileTargetArgs = FILE_TOOL_NAMES.has(name) && parseOk
    ? extractFileTargetArgsFromParsed(parsed)
    : undefined;

  return analyzedToolCallCache.set(cacheKey, {
    summary,
    hasPretty,
    ...(cmd?.command ? { command: cmd.command } : {}),
    ...(cmd?.cwd ? { cwd: cmd.cwd } : {}),
    ...(fileTargetArgs ? { fileTargetArgs } : {}),
  });
}

export function summarizeToolArguments(name: string, rawArgs: string): { summary: string; pretty?: string } {
  const trimmed = rawArgs.trim();
  if (!trimmed) return { summary: "" };
  const cacheKey = cacheKeyForString(trimmed, name);
  const cached = toolArgsCache.get(cacheKey);
  if (cached !== CACHE_MISS) {
    return cached;
  }

  let parsed: unknown;
  let parseOk = true;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    parseOk = false;
  }

  const { summary, hasPretty } = summarizeParsedToolArguments(trimmed, parseOk, parsed);
  const pretty = formatPrettyFromParsed(trimmed, parseOk, parsed, hasPretty);
  return toolArgsCache.set(cacheKey, pretty !== undefined ? { summary, pretty } : { summary });
}

export function formatDuration(ms: number | undefined): string | undefined {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return undefined;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const totalSeconds = ms / 1000;
  if (totalSeconds < 60) return `${totalSeconds.toFixed(1).replace(/\.0$/, "")}s`;
  const roundedSeconds = Math.round(totalSeconds);
  const minutes = Math.floor(roundedSeconds / 60);
  const seconds = roundedSeconds % 60;
  return `${minutes}m ${seconds}s`;
}

export function formatCharCount(chars: number): string {
  if (chars >= 1000) return `${(chars / 1000).toFixed(1).replace(/\.0$/, "")}k 字`;
  return `${chars} 字`;
}

function mapChanges(changes: readonly FileChangeSummary[] | undefined): readonly ToolChangeItem[] | undefined {
  if (!changes?.length) return undefined;
  return changes.map((change) => ({
    path: change.path,
    kind: change.kind,
    ...(typeof change.patch?.added === "number" ? { added: change.patch.added } : {}),
    ...(typeof change.patch?.removed === "number" ? { removed: change.patch.removed } : {}),
    ...(change.patch ? { patch: change.patch } : {}),
  }));
}

interface ToolEventMeta {
  startedAt?: number;
  finishedAt?: number;
  isError?: boolean;
  changes?: readonly FileChangeSummary[];
}

function parseBotDispatchCard(
  call: ToolCall,
  rawOutput: string | undefined,
): BotDispatchTranscriptItem | undefined {
  if (!rawOutput) return undefined;
  const name = call.function.name;
  const isForgeDispatch = name === "bot_dispatch";
  const isPaneSpawn = name === "forge_pane_spawn" || name.endsWith("__forge_pane_spawn");
  if (!isForgeDispatch && !isPaneSpawn) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawOutput);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const record = parsed as Record<string, unknown>;
  if (isForgeDispatch) {
    const sessionId = typeof record.sessionId === "string" ? record.sessionId : undefined;
    if (!sessionId) return undefined;
    const action = record.action === "continued" || record.action === "steered" || record.action === "queued"
      ? record.action
      : "created";
    return {
      id: `dispatch:${call.id}`,
      kind: "bot_dispatch",
      targetKind: "forge",
      sessionId,
      ...(typeof record.runId === "string" ? { runId: record.runId } : {}),
      title: typeof record.title === "string" && record.title ? record.title : shortId(sessionId),
      ...(typeof record.projectId === "string" ? { projectId: record.projectId } : {}),
      ...(typeof record.workspace === "string" ? { workspace: record.workspace } : {}),
      action,
    };
  }
  const pane = record.pane && typeof record.pane === "object" && !Array.isArray(record.pane)
    ? (record.pane as Record<string, unknown>)
    : undefined;
  const threadId = typeof record.threadId === "string"
    ? record.threadId
    : (typeof pane?.threadId === "string" ? pane.threadId : undefined);
  const paneId = typeof pane?.id === "string" ? pane.id : undefined;
  if (!threadId && !paneId) return undefined;
  return {
    id: `dispatch:${call.id}`,
    kind: "bot_dispatch",
    targetKind: "pty",
    sessionId: threadId || `pty-${paneId}`,
    ...(paneId ? { paneId } : {}),
    title: typeof pane?.title === "string" && pane.title
      ? pane.title
      : (typeof pane?.preset === "string" ? pane.preset : "CLI Terminal"),
    ...(typeof pane?.cwd === "string" ? { workspace: pane.cwd } : {}),
    ...(typeof pane?.preset === "string" ? { preset: pane.preset } : {}),
    action: "spawned",
  };
}

function validTimestampString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return Number.isFinite(Date.parse(trimmed)) ? trimmed : undefined;
}

function parseTimestampMs(iso: string | undefined): number | undefined {
  if (!iso) return undefined;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : undefined;
}

interface TurnBoundaryMeta {
  startTimestamp?: string;
  finishTimestamp?: string;
  allowRetry: boolean;
}

interface RunStartMarker {
  eventIndex: number;
  timestamp?: string;
  messageIndex?: number;
  turn?: number;
  runId?: string;
}

export interface RunAttemptInputState {
  readonly runId?: string;
  readonly input?: RetryTurnInput;
  readonly journaled: boolean;
  readonly baselineMessages?: number;
}

export interface RunAttemptLifecycleState {
  readonly runId?: string;
  readonly status?: SessionStatus;
  readonly activity?: string;
  readonly error?: string;
  readonly lastAttempt?: RunAttemptInputState;
}

function isTerminalRunStatus(status: SessionStatus | undefined): boolean {
  return status === "completed" || status === "failed" || status === "cancelled" || status === "interrupted";
}

export function reconcileRunFinishedState<T extends RunAttemptLifecycleState>(
  current: T,
  input: {
    readonly runId: string;
    readonly status: SessionStatus;
  },
): T {
  const prevAttempt = current.lastAttempt;
  const nextAttempt: RunAttemptInputState | undefined =
    input.status === "completed"
      ? undefined
      : prevAttempt && (prevAttempt.runId === undefined || prevAttempt.runId === input.runId)
        ? { ...prevAttempt, runId: input.runId }
        : { runId: input.runId, journaled: false };
  return {
    ...current,
    runId: current.runId ?? input.runId,
    status: input.status,
    activity: undefined,
    lastAttempt: nextAttempt,
  };
}

export function reconcileStartRunAck<T extends RunAttemptLifecycleState>(
  current: T,
  input: {
    readonly runId: string;
    readonly attemptInput: RetryTurnInput;
    readonly baselineMessages: number;
    readonly acceptedActivity: string;
  },
): T {
  const matchesAckRun =
    current.runId === input.runId || current.lastAttempt?.runId === input.runId;
  if (matchesAckRun && isTerminalRunStatus(current.status)) {
    return {
      ...current,
      runId: current.runId ?? input.runId,
      activity: undefined,
    };
  }
  const nextAttempt: RunAttemptInputState =
    current.lastAttempt?.runId === input.runId
      ? current.lastAttempt
      : {
          runId: input.runId,
          input: current.lastAttempt?.input ?? input.attemptInput,
          journaled: current.lastAttempt?.journaled ?? false,
          baselineMessages: current.lastAttempt?.baselineMessages ?? input.baselineMessages,
        };
  if (matchesAckRun && current.status === "awaiting_approval") {
    return {
      ...current,
      runId: current.runId ?? input.runId,
      lastAttempt: nextAttempt,
    };
  }
  return {
    ...current,
    runId: input.runId,
    status: "running",
    activity: matchesAckRun && current.activity ? current.activity : input.acceptedActivity,
    lastAttempt: nextAttempt,
  };
}

interface ActiveTurnState {
  startAbsIndex: number;
  startIso?: string;
  startMs?: number;
  finishIso?: string;
  finishMs?: number;
  retryInput?: RetryTurnInput;
  toolDurationMs: number;
  lastActivityIso?: string;
  lastActivityMs?: number;
  hasOutput: boolean;
}

function computeTurnDurationMs(turn: ActiveTurnState, nextTurnStartMs?: number): number | undefined {
  if (turn.startMs !== undefined && turn.finishMs !== undefined && turn.finishMs > turn.startMs) {
    return turn.finishMs - turn.startMs;
  }
  if (turn.startMs !== undefined && turn.lastActivityMs !== undefined && turn.lastActivityMs > turn.startMs) {
    return turn.lastActivityMs - turn.startMs;
  }
  if (turn.toolDurationMs > 0) {
    return turn.toolDurationMs;
  }
  if (turn.startMs !== undefined && nextTurnStartMs !== undefined && nextTurnStartMs > turn.startMs) {
    return nextTurnStartMs - turn.startMs;
  }
  return undefined;
}

function eventRunId(event: { readonly [key: string]: unknown } | undefined): string | undefined {
  if (!event) return undefined;
  return typeof event.runId === "string" && event.runId ? event.runId : undefined;
}

function collectRunStartMarkers(snapshot: SessionSnapshot): RunStartMarker[] {
  const starts: RunStartMarker[] = [];
  for (const [eventIndex, event] of snapshot.events.entries()) {
    if (event.type !== "run_started") continue;
    const timestamp = validTimestampString(event.timestamp);
    const runId = eventRunId(event);
    starts.push({
      eventIndex,
      ...(timestamp ? { timestamp } : {}),
      messageIndex: event.messageIndex,
      ...(typeof event.turn === "number" ? { turn: event.turn } : {}),
      ...(runId ? { runId } : {}),
    });
  }
  return starts;
}

function findMatchingRunFinishEventIndex(
  snapshot: SessionSnapshot,
  start: RunStartMarker,
  nextStartEventIndex: number,
): number | undefined {
  let fallbackIndex: number | undefined;
  for (let i = start.eventIndex + 1; i < nextStartEventIndex; i += 1) {
    const event = snapshot.events[i];
    if (!event || event.type !== "run_finished" || event.status === "superseded") continue;
    if (start.turn !== undefined && typeof event.turn === "number" && event.turn !== start.turn) {
      continue;
    }
    const finishRunId = eventRunId(event);
    if (start.runId !== undefined) {
      if (finishRunId === start.runId) {
        return i;
      }
      if (finishRunId === undefined && fallbackIndex === undefined) {
        fallbackIndex = i;
      }
      continue;
    }
    return i;
  }
  return fallbackIndex;
}

/** Mirror Core's execution-turn anchors: explicit run starts plus aligned legacy turns. */
function executionTurnBoundaries(
  snapshot: SessionSnapshot,
  runStarts: readonly RunStartMarker[],
): Map<number, TurnBoundaryMeta> {
  const messageOffset = snapshot.transcript?.messageOffset ?? 0;
  const firstTurn = snapshot.transcript?.firstTurn ?? 1;
  const isCompleteLegacyPrefix = messageOffset === 0 && firstTurn === 1;
  const boundaries = new Map<number, TurnBoundaryMeta>();
  const firstExplicitAnchor =
    (runStarts.find((start) => start.messageIndex !== undefined)?.messageIndex ?? messageOffset + snapshot.messages.length) -
    messageOffset;
  const legacyUserIndices: number[] = [];
  for (const [index, message] of snapshot.messages.entries()) {
    if (message.role === "user" && index < firstExplicitAnchor && message.origin !== "agent_reconciliation") {
      legacyUserIndices.push(index);
    }
  }
  const legacyStarts = runStarts.filter((start) => start.messageIndex === undefined);
  const attachTurnBoundary = (localUserIdx: number, startIdxInStarts: number, allowRetry: boolean) => {
    const start = runStarts[startIdxInStarts];
    if (!start || localUserIdx < 0 || localUserIdx >= snapshot.messages.length) return;
    const nextStartEventIndex = runStarts[startIdxInStarts + 1]?.eventIndex ?? snapshot.events.length;
    const finishIdx = findMatchingRunFinishEventIndex(snapshot, start, nextStartEventIndex);
    const finishTs = finishIdx !== undefined ? validTimestampString(snapshot.events[finishIdx]?.timestamp) : undefined;
    boundaries.set(localUserIdx, {
      ...(start.timestamp ? { startTimestamp: start.timestamp } : {}),
      ...(finishTs ? { finishTimestamp: finishTs } : {}),
      allowRetry,
    });
  };
  if (legacyStarts.length > 0 && legacyUserIndices.length === legacyStarts.length) {
    let legacyOrdinal = 0;
    for (let i = 0; i < runStarts.length; i += 1) {
      if (runStarts[i]?.messageIndex === undefined) {
        const localUserIdx = legacyUserIndices[legacyOrdinal];
        if (localUserIdx !== undefined) {
          attachTurnBoundary(localUserIdx, i, isCompleteLegacyPrefix);
        }
        legacyOrdinal += 1;
      }
    }
  } else if (legacyStarts.length === 1 && legacyUserIndices.length > 1 && isCompleteLegacyPrefix) {
    const firstStartIndex = runStarts.findIndex((start) => start.messageIndex === undefined);
    const firstUserIndex = legacyUserIndices[0];
    if (firstStartIndex >= 0 && firstUserIndex !== undefined) {
      // Complete legacy single-run prefix: user[0] is the proven original run input; later rows are steering.
      attachTurnBoundary(firstUserIndex, firstStartIndex, true);
    }
  } else if (legacyStarts.length === 0 && legacyUserIndices.length === 1) {
    const onlyUserIdx = legacyUserIndices[0];
    if (onlyUserIdx !== undefined) {
      boundaries.set(onlyUserIdx, { allowRetry: false });
    }
  }
  for (let i = 0; i < runStarts.length; i += 1) {
    const start = runStarts[i]!;
    if (start.messageIndex !== undefined) {
      attachTurnBoundary(start.messageIndex - messageOffset, i, true);
    }
  }
  return boundaries;
}

function replayableTurnInput(message: {
  content: string;
  images?: unknown[];
  origin?: string;
}): RetryTurnInput | undefined {
  if (message.origin === "agent_reconciliation") return undefined;
  const images: ImageAttachment[] = [];
  for (const raw of message.images ?? []) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
    const candidate = raw as Record<string, unknown>;
    if (
      typeof candidate.name !== "string" ||
      !candidate.name.trim() ||
      typeof candidate.dataUrl !== "string" ||
      !/^data:image\/(?:png|jpeg|webp|gif);base64,[a-z0-9+/]+={0,2}$/i.test(candidate.dataUrl)
    ) {
      return undefined;
    }
    images.push({ name: candidate.name, dataUrl: candidate.dataUrl });
  }
  const prompt = message.content.trim();
  if (!prompt && images.length === 0) return undefined;
  return { prompt, images };
}

export function findLatestReplayableTurnInput(snapshot: SessionSnapshot): RetryTurnInput | undefined {
  const boundaries = executionTurnBoundaries(snapshot, collectRunStartMarkers(snapshot));
  let latestIndex = -1;
  for (const [index, meta] of boundaries.entries()) {
    if (meta.allowRetry) latestIndex = Math.max(latestIndex, index);
  }
  const message = latestIndex >= 0 ? snapshot.messages[latestIndex] : undefined;
  return message?.role === "user" ? replayableTurnInput(message) : undefined;
}

function hasUnanchoredTrailingFinish(snapshot: SessionSnapshot, runStarts: readonly RunStartMarker[]): boolean {
  let lastFinishIndex = -1;
  for (let i = snapshot.events.length - 1; i >= 0; i -= 1) {
    const event = snapshot.events[i];
    if (event?.type === "run_finished" && event.status !== "superseded") {
      lastFinishIndex = i;
      break;
    }
  }
  if (lastFinishIndex < 0) {
    return (
      runStarts.length === 0 &&
      (snapshot.status === "failed" || snapshot.status === "cancelled" || snapshot.status === "interrupted")
    );
  }
  let startIdx = -1;
  for (let i = runStarts.length - 1; i >= 0; i -= 1) {
    if (runStarts[i]!.eventIndex < lastFinishIndex) {
      startIdx = i;
      break;
    }
  }
  if (startIdx < 0) return true;
  const start = runStarts[startIdx]!;
  const nextStartEventIndex = runStarts[startIdx + 1]?.eventIndex ?? snapshot.events.length;
  const matchedFinishIndex = findMatchingRunFinishEventIndex(snapshot, start, nextStartEventIndex);
  return matchedFinishIndex !== lastFinishIndex;
}

export function resolveFailureRetryInput(
  snapshot: SessionSnapshot | undefined,
  lastAttempt?: RunAttemptInputState,
): RetryTurnInput | undefined {
  if (!snapshot) return undefined;
  const runStarts = collectRunStartMarkers(snapshot);
  const snapshotTotal = (snapshot.transcript?.messageOffset ?? 0) + snapshot.messages.length;
  if (lastAttempt !== undefined) {
    if (!lastAttempt.journaled) {
      return lastAttempt.input;
    }
    if (lastAttempt.baselineMessages !== undefined && snapshotTotal <= lastAttempt.baselineMessages) {
      return lastAttempt.input;
    }
    if (hasUnanchoredTrailingFinish(snapshot, runStarts)) {
      return undefined;
    }
    return findLatestReplayableTurnInput(snapshot);
  }
  if (hasUnanchoredTrailingFinish(snapshot, runStarts)) {
    return undefined;
  }
  return findLatestReplayableTurnInput(snapshot);
}

export function buildTranscriptItems(
  snapshot: SessionSnapshot,
  extraNotices: readonly { timestamp: string; notice: DispatcherNoticePayload }[] = [],
): readonly TranscriptItem[] {
  const toolMessages = new Map<string, { index: number; content: string }>();
  for (const [index, message] of snapshot.messages.entries()) {
    if (message.role === "tool") {
      toolMessages.set(message.tool_call_id, { index, content: message.content });
    }
  }

  const messageOffset = snapshot.transcript?.messageOffset ?? 0;
  const eventMeta = new Map<string, ToolEventMeta>();
  const generationTimestamps = new Map<string, string>();
  const stepTimestampsByLocalIndex = new Map<number, string>();
  const runStarts = collectRunStartMarkers(snapshot);
  const rawNotices: Array<{ timestamp: string; notice: DispatcherNoticePayload }> = [];
  const seenNoticeIds = new Set<string>();
  const resolvedApprovals = new Map<string, boolean>();

  const ingestNotice = (timestamp: string, notice: DispatcherNoticePayload) => {
    if (seenNoticeIds.has(notice.noticeId)) return;
    seenNoticeIds.add(notice.noticeId);
    if (notice.kind === "approval_resolved" && notice.approvalId && notice.approved !== undefined) {
      resolvedApprovals.set(notice.approvalId, notice.approved);
      return;
    }
    if (notice.kind === "dispatched") return;
    rawNotices.push({ timestamp, notice });
  };

  for (const [eventIndex, event] of snapshot.events.entries()) {
    if (event.type === "generation_started" && event.generationId) {
      const ts = validTimestampString(event.timestamp);
      if (ts && !generationTimestamps.has(event.generationId)) {
        generationTimestamps.set(event.generationId, ts);
      }
    } else if (event.type === "generation_finished" && event.generationId) {
      const ts = validTimestampString(event.timestamp);
      if (ts) {
        generationTimestamps.set(event.generationId, ts);
      }
    } else if (event.type === "step_finished" && typeof event.messageIndex === "number") {
      const ts = validTimestampString(event.timestamp);
      const localIdx = event.messageIndex - messageOffset - 1;
      if (ts && localIdx >= 0) {
        stepTimestampsByLocalIndex.set(localIdx, ts);
      }
    } else if (event.type === "tool_started" && event.call?.id) {
      const ts = Date.parse(event.timestamp);
      const prev = eventMeta.get(event.call.id) ?? {};
      eventMeta.set(event.call.id, {
        ...prev,
        ...(Number.isFinite(ts) ? { startedAt: ts } : {}),
      });
    } else if (event.type === "tool_finished" && event.toolCallId) {
      const ts = Date.parse(event.timestamp);
      const prev = eventMeta.get(event.toolCallId) ?? {};
      eventMeta.set(event.toolCallId, {
        ...prev,
        ...(Number.isFinite(ts) ? { finishedAt: ts } : {}),
        isError: event.result?.isError === true,
        ...(event.result?.changes ? { changes: event.result.changes } : {}),
      });
    } else if (event.type === "dispatcher_notice" && event.notice) {
      ingestNotice(event.timestamp, event.notice);
    }
  }
  for (const extra of extraNotices) {
    ingestNotice(extra.timestamp, extra.notice);
  }

  const turnBoundaryByLocalUserIndex = executionTurnBoundaries(snapshot, runStarts);

  const noticesByIndex = new Map<number, DispatcherNoticeTranscriptItem[]>();
  for (const entry of rawNotices) {
    if (entry.notice.messageIndex !== undefined && entry.notice.messageIndex < messageOffset) {
      continue;
    }
    const idx = entry.notice.messageIndex !== undefined
      ? Math.max(0, Math.min(snapshot.messages.length, entry.notice.messageIndex - messageOffset))
      : snapshot.messages.length;
    const approvalId = entry.notice.approval?.id;
    const resolvedApproved = approvalId !== undefined ? resolvedApprovals.get(approvalId) : undefined;
    const bucket = noticesByIndex.get(idx) ?? [];
    bucket.push({
      id: `notice:${entry.notice.noticeId}`,
      kind: "dispatcher_notice",
      timestamp: entry.timestamp,
      notice: entry.notice,
      ...(resolvedApproved !== undefined ? { resolvedApproved } : {}),
    });
    noticesByIndex.set(idx, bucket);
  }

  const pairedToolIndices = new Set<number>();
  const items: TranscriptItem[] = [];
  let lastToolGroup: { id: string; kind: "tool_group"; calls: ToolExecutionItem[] } | undefined;
  let activeTurn: ActiveTurnState | undefined;
  const flushNoticesAt = (messageIndex: number) => {
    const list = noticesByIndex.get(messageIndex);
    if (list?.length) items.push(...list);
  };
  const recordTurnActivity = (iso: string | undefined, ms?: number) => {
    if (!activeTurn) return;
    const resolvedMs = ms ?? parseTimestampMs(iso);
    if (resolvedMs !== undefined && (activeTurn.lastActivityMs === undefined || resolvedMs >= activeTurn.lastActivityMs)) {
      activeTurn.lastActivityMs = resolvedMs;
      activeTurn.lastActivityIso = iso ?? new Date(resolvedMs).toISOString();
    }
  };
  const flushTurnDivider = (nextTurnStartMs?: number) => {
    if (!activeTurn || !activeTurn.hasOutput) return;
    const durationMs = computeTurnDurationMs(activeTurn, nextTurnStartMs);
    if (durationMs !== undefined && durationMs > 0) {
      items.push({
        id: `${snapshot.id}:turn-divider-${activeTurn.startAbsIndex}`,
        kind: "turn_divider",
        durationMs,
      });
    }
  };

  for (const [index, message] of snapshot.messages.entries()) {
    const absIndex = messageOffset + index;
    flushNoticesAt(index);
    if (message.role === "system") continue;

    if (message.role === "user") {
      const msgTs = validTimestampString((message as { timestamp?: unknown }).timestamp);
      const boundary = turnBoundaryByLocalUserIndex.get(index);
      const userTimestamp = msgTs ?? boundary?.startTimestamp;
      const userMs = parseTimestampMs(userTimestamp);

      if (boundary !== undefined) {
        flushTurnDivider(userMs);
        const retryInput = boundary.allowRetry ? replayableTurnInput(message) : undefined;
        activeTurn = {
          startAbsIndex: absIndex,
          startIso: userTimestamp,
          startMs: userMs,
          finishIso: boundary.finishTimestamp,
          finishMs: parseTimestampMs(boundary.finishTimestamp),
          ...(retryInput ? { retryInput } : {}),
          toolDurationMs: 0,
          hasOutput: false,
        };
      } else {
        // Steering and synthetic reconciliation rows remain visible inside the active run.
        recordTurnActivity(msgTs);
      }

      items.push({
        id: `${snapshot.id}:user-${absIndex}`,
        kind: "user",
        text: message.content,
        ...(userTimestamp ? { timestamp: userTimestamp } : {}),
        ...(message.images?.length ? { attachments: message.images.length } : {}),
      });
      continue;
    }

    if (message.role === "assistant") {
      const reasoning = message.reasoning?.trim();
      const content = message.content?.trim();
      const genId = message.generationId;
      const msgTs = validTimestampString((message as { timestamp?: unknown }).timestamp);
      const genTs = genId ? generationTimestamps.get(genId) : undefined;
      const stepTs = stepTimestampsByLocalIndex.get(index);
      const explicitAssistantTs = msgTs ?? genTs ?? stepTs;
      if (explicitAssistantTs) {
        recordTurnActivity(explicitAssistantTs);
      }

      if (reasoning) {
        if (activeTurn) activeTurn.hasOutput = true;
        items.push({
          id: genId ? `${snapshot.id}:reasoning-gen:${genId}` : `${snapshot.id}:reasoning-${absIndex}`,
          kind: "reasoning",
          text: clampText(reasoning, 8000),
          charCount: reasoning.length,
          ...(genId ? { generationId: genId } : {}),
        });
      }
      if (content) {
        if (activeTurn) activeTurn.hasOutput = true;
        const assistantTimestamp =
          explicitAssistantTs ?? activeTurn?.finishIso ?? activeTurn?.lastActivityIso ?? activeTurn?.startIso;
        items.push({
          id: genId ? `${snapshot.id}:assistant-gen:${genId}` : `${snapshot.id}:assistant-${absIndex}`,
          kind: "assistant",
          text: message.content ?? content,
          ...(assistantTimestamp ? { timestamp: assistantTimestamp } : {}),
          ...(activeTurn?.retryInput ? { retryInput: activeTurn.retryInput } : {}),
          model: snapshot.model,
          ...(genId ? { generationId: genId } : {}),
          ...(message.citations?.length ? { citations: message.citations } : {}),
        });
      }
      if (message.tool_calls?.length) {
        if (activeTurn) activeTurn.hasOutput = true;
        const dispatchCards: BotDispatchTranscriptItem[] = [];
        const calls: ToolExecutionItem[] = message.tool_calls.map((call) => {
          const resultMessage = toolMessages.get(call.id);
          if (resultMessage) pairedToolIndices.add(resultMessage.index);
          const meta = eventMeta.get(call.id);
          const descriptor = describeTool(call.function.name);
          const analyzed = analyzeToolCallArguments(
            call.function.name,
            call.function.arguments,
            descriptor.category,
          );
          const commandResult = descriptor.category === "command"
            ? parseCommandResult(resultMessage?.content)
            : undefined;
          const durationMs =
            meta?.startedAt !== undefined && meta?.finishedAt !== undefined && meta.finishedAt >= meta.startedAt
              ? meta.finishedAt - meta.startedAt
              : commandResult?.durationMs;
          if (activeTurn && durationMs !== undefined && Number.isFinite(durationMs) && durationMs > 0) {
            activeTurn.toolDurationMs += durationMs;
          }
          if (meta?.finishedAt !== undefined) {
            recordTurnActivity(undefined, meta.finishedAt);
          }
          const status: ToolExecutionItem["status"] = meta?.isError
            ? "error"
            : resultMessage !== undefined || meta?.finishedAt !== undefined
              ? "done"
              : "pending";
          if (status === "done") {
            const card = parseBotDispatchCard(call, resultMessage?.content);
            if (card) dispatchCards.push(card);
          }
          return {
            id: call.id,
            name: call.function.name,
            label: descriptor.label,
            icon: descriptor.icon,
            category: descriptor.category,
            summary: analyzed.summary,
            ...(analyzed.hasPretty ? { argumentsRaw: call.function.arguments } : {}),
            ...(analyzed.fileTargetArgs ? { fileTargetArgs: analyzed.fileTargetArgs } : {}),
            ...(analyzed.command ? { command: analyzed.command } : {}),
            ...(analyzed.cwd ? { cwd: analyzed.cwd } : {}),
            ...(commandResult ? { commandResult } : {}),
            ...(resultMessage ? { output: clampText(resultMessage.content, 4000) } : {}),
            status,
            ...(durationMs !== undefined ? { durationMs } : {}),
            ...(meta?.changes ? { changes: mapChanges(meta.changes) } : {}),
          };
        });

        // Coalesce consecutive tool-only assistant steps into one continuous Forge-web activity trace.
        const previous = items[items.length - 1];
        if (!reasoning && !content && previous?.kind === "tool_group" && previous === lastToolGroup && dispatchCards.length === 0) {
          lastToolGroup.calls.push(...calls);
        } else {
          const group = {
            id: `${snapshot.id}:tools-${absIndex}`,
            kind: "tool_group" as const,
            calls,
          };
          items.push(group);
          lastToolGroup = group;
        }
        if (dispatchCards.length > 0) {
          items.push(...dispatchCards);
        }
      }
      continue;
    }

    if (pairedToolIndices.has(index)) continue;
    if (activeTurn) activeTurn.hasOutput = true;
    const orphanDescriptor = describeTool("tool");
    const orphanItem: ToolExecutionItem = {
      id: message.tool_call_id,
      name: "tool",
      label: orphanDescriptor.label,
      icon: orphanDescriptor.icon,
      category: orphanDescriptor.category,
      summary: shortId(message.tool_call_id),
      output: clampText(message.content, 4000),
      status: "done",
    };
    const previous = items[items.length - 1];
    if (previous?.kind === "tool_group" && previous === lastToolGroup) {
      lastToolGroup.calls.push(orphanItem);
    } else {
      const group = {
        id: `${snapshot.id}:tool-orphan-${absIndex}`,
        kind: "tool_group" as const,
        calls: [orphanItem],
      };
      items.push(group);
      lastToolGroup = group;
    }
  }

  flushNoticesAt(snapshot.messages.length);
  if (
    activeTurn &&
    activeTurn.hasOutput &&
    (activeTurn.finishIso !== undefined || (snapshot.status !== "running" && snapshot.status !== "awaiting_approval"))
  ) {
    flushTurnDivider();
  }
  return items;
}
