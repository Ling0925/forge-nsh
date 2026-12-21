import type {
  AssistantTranscriptItem,
  ReasoningTranscriptItem,
  ToolExecutionItem,
  TranscriptItem,
} from "./transcript";

export type ClassifiedLinkTarget =
  | { readonly kind: "external"; readonly url: string }
  | { readonly kind: "anchor"; readonly anchor: string }
  | {
      readonly kind: "file";
      readonly path: string;
      readonly line?: number;
      readonly endLine?: number;
      readonly column?: number;
    }
  | { readonly kind: "unknown"; readonly raw: string };

const EXTERNAL_SCHEME_RE = /^(?:https?:\/\/|mailto:)/i;
const DISALLOWED_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;
const KNOWN_EXTENSIONLESS_FILES = new Set([
  "Makefile",
  "Dockerfile",
  "Procfile",
  "Gemfile",
  "Rakefile",
  "Justfile",
  "LICENSE",
  "README",
  "CHANGELOG",
  "AGENTS",
]);

function parsePositiveInt(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function looksLikeWorkspacePath(path: string): boolean {
  if (!path || /\s/.test(path)) return false;
  if (path.includes("://")) return false;
  if (path.startsWith("…/") || path.includes("\0")) return false;
  // Reject bare domains like "example.com" when they have no slash and a common TLD-only suffix?
  // Note: filenames like "package.json", "App.tsx", "README.md" are valid workspace paths.
  const base = path.split("/").pop() ?? "";
  if (!base || base === "." || base === "..") return false;
  if (path.includes("/")) return true;
  if (KNOWN_EXTENSIONLESS_FILES.has(base)) return true;
  // Single-segment filename with extension (e.g. App.tsx, package.json, tsconfig.json, .env.local)
  return /^[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,12}$/.test(base);
}

/**
 * Validates that a URL uses an explicit `http:` or `https:` scheme and returns
 * the normalized URL string, or `undefined` when empty, malformed, or disallowed.
 */
export function parseSafeHttpUrl(rawUrl: string | undefined): string | undefined {
  if (typeof rawUrl !== "string") return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return undefined;
    }
    return parsed.href;
  } catch {
    return undefined;
  }
}

/**
 * Classifies a Markdown link target into:
 * - `external`: `http://`, `https://`, or `mailto:`
 * - `anchor`: `#...` in-document anchor
 * - `file`: workspace file reference with optional `:line`, `:line:col`, `:L12-L24`, or `#L12-L24`
 * - `unknown`: empty, disallowed scheme (`javascript:`, `data:`), or non-path token
 */
export function classifyLinkTarget(rawUrl: string): ClassifiedLinkTarget {
  const trimmed = rawUrl.trim().replace(/^`|`$/g, "").trim();
  if (!trimmed) return { kind: "unknown", raw: rawUrl };

  if (EXTERNAL_SCHEME_RE.test(trimmed)) {
    return { kind: "external", url: trimmed };
  }

  if (trimmed.startsWith("#")) {
    const anchor = trimmed.slice(1).trim();
    return anchor ? { kind: "anchor", anchor } : { kind: "unknown", raw: rawUrl };
  }

  let candidate = trimmed;
  if (/^file:\/\//i.test(candidate)) {
    candidate = candidate.replace(/^file:\/\//i, "");
    try {
      candidate = decodeURIComponent(candidate);
    } catch {
      // Keep original path if malformed percent-encoding.
    }
  } else if (DISALLOWED_SCHEME_RE.test(candidate)) {
    // Allow Windows-style or file:line forms only when NOT a disallowed URI scheme.
    // Anything like `javascript:alert(1)`, `data:...`, `vbscript:...`, `foo:bar` is rejected
    // unless the part after `:` is strictly a line/range suffix on a valid filename (`App.tsx:42`).
    const colonIdx = candidate.indexOf(":");
    const afterColon = candidate.slice(colonIdx + 1);
    const beforeColon = candidate.slice(0, colonIdx);
    const isLineSuffix = /^L?\d+(?:(?:-L?\d+)|(?::\d+))?$/i.test(afterColon);
    if (!isLineSuffix || !looksLikeWorkspacePath(beforeColon.replace(/^@/, "").replace(/^\.\//, ""))) {
      return { kind: "unknown", raw: rawUrl };
    }
  }

  if (candidate.startsWith("@")) {
    candidate = candidate.slice(1);
  }
  if (candidate.startsWith("./")) {
    candidate = candidate.slice(2);
  }

  let line: number | undefined;
  let endLine: number | undefined;
  let column: number | undefined;

  // Match `#L12-L24` or `#L12` suffix
  const hashRange = candidate.match(/#L(\d+)(?:-L?(\d+))?$/i);
  if (hashRange) {
    line = parsePositiveInt(hashRange[1]);
    endLine = parsePositiveInt(hashRange[2]);
    candidate = candidate.slice(0, hashRange.index);
  } else {
    // Match `:L12-L24` or `:12-24` or `:12:5` or `:12`
    const colonRange = candidate.match(/:L?(\d+)(?:-L?(\d+)|:(\d+))?$/i);
    if (colonRange) {
      line = parsePositiveInt(colonRange[1]);
      endLine = parsePositiveInt(colonRange[2]);
      column = parsePositiveInt(colonRange[3]);
      candidate = candidate.slice(0, colonRange.index);
    }
  }

  if (endLine !== undefined && line !== undefined && endLine < line) {
    endLine = line;
  }

  if (!looksLikeWorkspacePath(candidate)) {
    return { kind: "unknown", raw: rawUrl };
  }

  return {
    kind: "file",
    path: candidate,
    ...(line !== undefined ? { line } : {}),
    ...(endLine !== undefined ? { endLine } : {}),
    ...(column !== undefined ? { column } : {}),
  };
}

const RUNNABLE_SHELL_LANGS = new Set([
  "sh",
  "bash",
  "zsh",
  "shell",
  "shellscript",
]);

/** Returns true when a fenced code block language is an executable POSIX/shell language. */
export function isRunnableShellLanguage(lang: string | undefined): boolean {
  if (!lang) return false;
  const firstToken = lang.trim().toLowerCase().split(/\s+/)[0] ?? "";
  return RUNNABLE_SHELL_LANGS.has(firstToken);
}

/** Detects whether a Markdown string contains at least one fenced shell code block. */
export function hasRunnableShellBlock(markdown: string | undefined): boolean {
  if (!markdown) return false;
  const fenceRe = /^[ \t]*(?:```|~~~)[ \t]*([A-Za-z0-9_+-]+)/gm;
  let match: RegExpExecArray | null;
  while ((match = fenceRe.exec(markdown)) !== null) {
    if (isRunnableShellLanguage(match[1])) return true;
  }
  return false;
}

const LANGUAGE_LABELS: Readonly<Record<string, string>> = {
  ts: "TypeScript",
  typescript: "TypeScript",
  tsx: "TSX",
  js: "JavaScript",
  javascript: "JavaScript",
  jsx: "JSX",
  sh: "Shell",
  bash: "Bash",
  zsh: "Zsh",
  shell: "Shell",
  shellscript: "Shell",
  json: "JSON",
  md: "Markdown",
  markdown: "Markdown",
  py: "Python",
  python: "Python",
  rs: "Rust",
  rust: "Rust",
  go: "Go",
  css: "CSS",
  html: "HTML",
  sql: "SQL",
  yaml: "YAML",
  yml: "YAML",
  toml: "TOML",
  diff: "Diff",
};

export function formatCodeLanguageLabel(lang: string | undefined): string {
  const token = lang?.trim().split(/\s+/)[0] ?? "";
  if (!token) return "代码";
  return LANGUAGE_LABELS[token.toLowerCase()] ?? token;
}

/**
 * Strips cosmetic `$ ` shell prompts from pasted snippet lines while preserving real commands.
 */
export function normalizeRunnableCommand(code: string): string {
  const lines = code
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.replace(/^\s*\$\s+/, ""));
  while (lines.length > 0 && lines[0]!.trim() === "") lines.shift();
  while (lines.length > 0 && lines[lines.length - 1]!.trim() === "") lines.pop();
  return lines.join("\n").trim();
}

/** Formats a code block as a Markdown fenced snippet suitable for inserting into Composer. */
export function formatCodeQuote(code: string, lang?: string): string {
  const cleaned = code.replace(/\r\n/g, "\n").replace(/\n+$/, "");
  if (!cleaned.trim()) return "";
  const safeLang = (lang ?? "").trim().split(/\s+/)[0] ?? "";
  let fence = "```";
  while (cleaned.includes(fence)) {
    fence += "`";
  }
  return `${fence}${safeLang}\n${cleaned}\n${fence}\n`;
}

/** Formats selected reply text as a Markdown blockquote ready for follow-up in Composer. */
export function formatSelectionQuote(text: string): string {
  const cleaned = text.replace(/\r\n/g, "\n").trim();
  if (!cleaned) return "";
  const quoted = cleaned
    .split("\n")
    .map((line) => (line.trim().length > 0 ? `> ${line}` : ">"))
    .join("\n");
  return `${quoted}\n\n`;
}

export interface ToolFileTarget {
  readonly path: string;
  readonly line?: number;
  readonly openTab: "files" | "changes";
}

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

const TOOL_PATH_KEYS = ["path", "file_path", "filePath", "target"] as const;
const TOOL_LINE_KEYS = ["start_line", "startLine", "line", "offset"] as const;

/**
 * Extracts a clickable workspace file target from a tool execution record.
 * Prefers full uncompacted paths from `changes`, `fileTargetArgs`, `argumentsPretty`, or `argumentsRaw`, falling back to `summary`.
 */
export function extractToolFileTarget(
  call: Pick<
    ToolExecutionItem,
    "name" | "summary" | "argumentsPretty" | "argumentsRaw" | "fileTargetArgs" | "changes"
  >,
): ToolFileTarget | undefined {
  if (call.changes && call.changes.length > 0) {
    const primary = call.changes[0]!;
    const trimmed = primary.path.trim();
    if (trimmed) {
      return { path: trimmed, openTab: "changes" };
    }
  }

  if (!FILE_TOOL_NAMES.has(call.name)) return undefined;

  let foundPath = call.fileTargetArgs?.path;
  let foundLine = call.fileTargetArgs?.line;

  if (!foundPath) {
    const rawJson = call.argumentsPretty ?? call.argumentsRaw;
    if (rawJson) {
      try {
        const parsed: unknown = JSON.parse(rawJson);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          const record = parsed as Record<string, unknown>;
          for (const key of TOOL_PATH_KEYS) {
            const val = record[key];
            if (typeof val === "string" && val.trim()) {
              foundPath = val.trim();
              break;
            }
          }
          for (const key of TOOL_LINE_KEYS) {
            const val = record[key];
            if (typeof val === "number" && Number.isFinite(val) && val > 0) {
              foundLine = Math.floor(val);
              break;
            }
          }
        }
      } catch {
        // Fall back to summary below.
      }
    }
  }

  if (foundPath) {
    const classified = classifyLinkTarget(foundPath);
    if (classified.kind === "file") {
      return {
        path: classified.path,
        ...((foundLine ?? classified.line) !== undefined ? { line: foundLine ?? classified.line } : {}),
        openTab: "files",
      };
    }
    if (looksLikeWorkspacePath(foundPath.replace(/^\.\//, ""))) {
      return {
        path: foundPath.replace(/^\.\//, ""),
        ...(foundLine !== undefined ? { line: foundLine } : {}),
        openTab: "files",
      };
    }
  }

  const fromSummary = classifyLinkTarget(call.summary);
  if (fromSummary.kind === "file") {
    return {
      path: fromSummary.path,
      ...(fromSummary.line !== undefined ? { line: fromSummary.line } : {}),
      openTab: "files",
    };
  }
  return undefined;
}

/** Returns true when a command tool execution failed and has a reproducible command string. */
export function isFailedCommandTool(
  call: Pick<ToolExecutionItem, "status" | "command" | "commandResult">,
): boolean {
  if (!call.command || !call.command.trim()) return false;
  if (call.status === "error") return true;
  const res = call.commandResult;
  if (!res) return false;
  if (res.timedOut === true || res.spawnFailed === true) return true;
  if (res.exitCode !== null && res.exitCode !== 0) return true;
  return false;
}

export type TraceStep = Extract<TranscriptItem, { kind: "reasoning" | "tool_group" }>;

export type GroupedTranscriptEntry =
  | { readonly id: string; readonly kind: "single"; readonly item: TranscriptItem }
  | { readonly id: string; readonly kind: "trace"; readonly steps: readonly TraceStep[] };

export interface HistoryMetadataIndex {
  readonly itemIds: ReadonlySet<string>;
  readonly lastAssistant: AssistantTranscriptItem | undefined;
  readonly lastReasoning: ReasoningTranscriptItem | undefined;
  readonly lastUserText: string | undefined;
}

/**
 * Builds an O(1)-lookup metadata index over committed history items so live
 * streaming updates avoid reverse-scanning history on every flush.
 */
export function buildHistoryMetadataIndex(history: readonly TranscriptItem[]): HistoryMetadataIndex {
  const itemIds = new Set<string>();
  let lastAssistant: AssistantTranscriptItem | undefined;
  let lastReasoning: ReasoningTranscriptItem | undefined;
  let lastUserText: string | undefined;
  for (let i = 0; i < history.length; i += 1) {
    const item = history[i];
    if (!item) continue;
    itemIds.add(item.id);
    if (item.kind === "assistant") {
      lastAssistant = item;
    } else if (item.kind === "reasoning") {
      lastReasoning = item;
    } else if (item.kind === "user") {
      lastUserText = item.text;
    }
  }
  return { itemIds, lastAssistant, lastReasoning, lastUserText };
}

/**
 * Groups consecutive reasoning/tool_group items into trace blocks using a
 * stable `trace:<firstId>` key.
 */
export function groupTranscriptEntries(items: readonly TranscriptItem[]): readonly GroupedTranscriptEntry[] {
  const entries: GroupedTranscriptEntry[] = [];
  let traceBuffer: TraceStep[] = [];

  const flushTrace = () => {
    if (traceBuffer.length === 0) return;
    // Always use a stable `trace:<firstId>` key so adding a 2nd step after a live
    // reasoning/tool item never remounts the existing step.
    entries.push({
      id: `trace:${traceBuffer[0]!.id}`,
      kind: "trace",
      steps: traceBuffer,
    });
    traceBuffer = [];
  };

  for (const item of items) {
    if (item.kind === "reasoning" || item.kind === "tool_group") {
      traceBuffer.push(item);
    } else {
      flushTrace();
      entries.push({ id: item.id, kind: "single", item });
    }
  }
  flushTrace();
  return entries;
}

/**
 * Merges only trailing live items onto pre-grouped committed history entries,
 * preserving object identity for unchanged history entries and keeping the
 * exact `trace:<firstId>` key when a live reasoning/trace step appends to a
 * trailing history trace block.
 */
export function mergeGroupedTranscriptTail(
  historyEntries: readonly GroupedTranscriptEntry[],
  liveTail: readonly TranscriptItem[],
): readonly GroupedTranscriptEntry[] {
  if (liveTail.length === 0) return historyEntries;
  const tailEntries = groupTranscriptEntries(liveTail);
  if (tailEntries.length === 0) return historyEntries;
  const lastHistory = historyEntries[historyEntries.length - 1];
  const firstTail = tailEntries[0]!;
  if (lastHistory && lastHistory.kind === "trace" && firstTail.kind === "trace") {
    const merged = historyEntries.slice(0, -1);
    merged.push({
      id: lastHistory.id,
      kind: "trace",
      steps: [...lastHistory.steps, ...firstTail.steps],
    });
    for (let i = 1; i < tailEntries.length; i += 1) {
      merged.push(tailEntries[i]!);
    }
    return merged;
  }
  return [...historyEntries, ...tailEntries];
}

export interface SearchableTranscriptEntry {
  readonly id: string;
  readonly kind: "single" | "trace";
  readonly item?: TranscriptItem;
  readonly steps?: readonly TranscriptItem[];
}

export interface TranscriptSearchMatch {
  readonly entryId: string;
  readonly matchCount: number;
  readonly preview: string;
  readonly matchedStepIds?: readonly string[];
  readonly matchedCallIds?: readonly string[];
}

function collectToolCallText(call: {
  readonly label: string;
  readonly summary: string;
  readonly command?: string;
  readonly output?: string;
  readonly commandResult?: { readonly stdout: string; readonly stderr: string };
  readonly changes?: readonly { readonly path: string }[];
}): string {
  return [
    call.label,
    call.summary,
    call.command ?? "",
    call.output ?? "",
    call.commandResult?.stdout ?? "",
    call.commandResult?.stderr ?? "",
    ...(call.changes?.map((c) => c.path) ?? []),
  ]
    .filter(Boolean)
    .join("\n");
}

export function collectTranscriptItemText(item: TranscriptItem): string {
  switch (item.kind) {
    case "user":
    case "assistant":
    case "reasoning":
      return item.text;
    case "tool_group":
      return item.calls
        .map((call) => collectToolCallText(call))
        .filter(Boolean)
        .join("\n");
    case "bot_dispatch":
      return [item.title, item.workspace ?? "", item.preset ?? ""].filter(Boolean).join(" ");
    case "dispatcher_notice":
      return [item.notice.title ?? "", item.notice.summary ?? ""].filter(Boolean).join(" ");
    case "turn_divider":
      return "";
  }
}

function buildMatchPreview(haystack: string, matchIndex: number, queryLength: number): string {
  const start = Math.max(0, matchIndex - 24);
  const end = Math.min(haystack.length, matchIndex + queryLength + 36);
  const slice = haystack.slice(start, end).replace(/\s+/g, " ").trim();
  const prefix = start > 0 ? "…" : "";
  const suffix = end < haystack.length ? "…" : "";
  return `${prefix}${slice}${suffix}`;
}

interface CachedCallSearchText {
  readonly callId: string;
  readonly lower: string;
}

interface CachedStepSearchText {
  readonly stepId: string;
  readonly kind: "reasoning" | "tool_group";
  readonly lower: string;
  readonly calls?: readonly CachedCallSearchText[];
}

interface CachedSearchableText {
  readonly text: string;
  readonly lower: string;
  readonly disclosureSteps?: readonly CachedStepSearchText[];
}

const searchableEntryTextCache = new WeakMap<SearchableTranscriptEntry, CachedSearchableText>();

function extractItemSearchableText(
  item: TranscriptItem,
  disclosureSteps: CachedStepSearchText[],
): string {
  if (item.kind === "reasoning") {
    const text = item.text;
    disclosureSteps.push({
      stepId: item.id,
      kind: "reasoning",
      lower: text.toLowerCase(),
    });
    return text;
  }
  if (item.kind === "tool_group") {
    const callTexts: string[] = [];
    const calls: CachedCallSearchText[] = [];
    for (const call of item.calls) {
      const callText = collectToolCallText(call);
      if (callText) callTexts.push(callText);
      calls.push({
        callId: call.id,
        lower: callText.toLowerCase(),
      });
    }
    const groupText = callTexts.join("\n");
    disclosureSteps.push({
      stepId: item.id,
      kind: "tool_group",
      lower: groupText.toLowerCase(),
      calls,
    });
    return groupText;
  }
  return collectTranscriptItemText(item);
}

function getSearchableEntryText(entry: SearchableTranscriptEntry): CachedSearchableText {
  const cached = searchableEntryTextCache.get(entry);
  if (cached !== undefined) return cached;
  const disclosureSteps: CachedStepSearchText[] = [];
  const text = entry.kind === "trace"
    ? (entry.steps ?? [])
        .map((step) => extractItemSearchableText(step, disclosureSteps))
        .filter(Boolean)
        .join("\n")
    : (entry.item ? extractItemSearchableText(entry.item, disclosureSteps) : "");
  const extracted: CachedSearchableText = {
    text,
    lower: text.toLowerCase(),
    ...(disclosureSteps.length > 0 ? { disclosureSteps } : {}),
  };
  searchableEntryTextCache.set(entry, extracted);
  return extracted;
}

/**
 * Matches an in-transcript search query across grouped transcript entries
 * (user messages, assistant replies, reasoning disclosures, tool groups, and cards).
 */
export function findTranscriptMatches(
  entries: readonly SearchableTranscriptEntry[],
  query: string,
): readonly TranscriptSearchMatch[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];

  const matches: TranscriptSearchMatch[] = [];
  for (const entry of entries) {
    const { text, lower, disclosureSteps } = getSearchableEntryText(entry);
    if (!text) continue;
    const firstIndex = lower.indexOf(needle);
    if (firstIndex < 0) continue;

    let count = 0;
    let cursor = firstIndex;
    while (cursor >= 0) {
      count += 1;
      cursor = lower.indexOf(needle, cursor + needle.length);
    }

    let matchedStepIds: string[] | undefined;
    let matchedCallIds: string[] | undefined;
    if (disclosureSteps) {
      for (const step of disclosureSteps) {
        if (!step.lower.includes(needle)) continue;
        (matchedStepIds ??= []).push(step.stepId);
        if (step.calls) {
          for (const call of step.calls) {
            if (call.lower.includes(needle)) {
              (matchedCallIds ??= []).push(call.callId);
            }
          }
        }
      }
    }

    matches.push({
      entryId: entry.id,
      matchCount: count,
      preview: buildMatchPreview(text, firstIndex, needle.length),
      ...(matchedStepIds ? { matchedStepIds } : {}),
      ...(matchedCallIds ? { matchedCallIds } : {}),
    });
  }
  return matches;
}

/** Formats the transcript search counter, distinguishing empty query from zero matches. */
export function formatTranscriptSearchStatus(
  query: string,
  matchIndex: number,
  matchCount: number,
): string {
  if (query.trim().length === 0) return "";
  if (matchCount <= 0) return "无匹配";
  const clamped = Math.max(1, Math.min(matchIndex + 1, matchCount));
  return `${clamped}/${matchCount}`;
}

/** Cyclic search index stepper for previous/next transcript jump controls. */
export function stepSearchIndex(current: number, total: number, delta: 1 | -1): number {
  if (total <= 0) return -1;
  if (current < 0 || current >= total) {
    return delta > 0 ? 0 : total - 1;
  }
  return (current + delta + total) % total;
}

const APPROVAL_COMMAND_EXPAND_CHARS = 120;

/**
 * Returns true when an approval command spans multiple lines or is long enough
 * to wrap beyond two lines of preview text.
 */
export function isExpandableApprovalCommand(command: string | undefined): boolean {
  if (!command) return false;
  const trimmed = command.trim();
  if (!trimmed) return false;
  return /\r?\n/.test(trimmed) || trimmed.length > APPROVAL_COMMAND_EXPAND_CHARS;
}
