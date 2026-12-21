import type { PermissionPreference, ReasoningEffort } from "./protocol";

export const MAX_COMPOSER_IMAGES = 4;
export const MAX_COMPOSER_IMAGE_BYTES = 2 * 1024 * 1024;
export const CONTEXT_COMPACT_THRESHOLD_PERCENT = 80;

const SUPPORTED_IMAGE_MIME_RE = /^image\/(png|jpeg|webp|gif)$/i;
const SUPPORTED_IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif)$/i;

export function isSupportedImageMime(mime: string | undefined): boolean {
  if (!mime) return false;
  return SUPPORTED_IMAGE_MIME_RE.test(mime.trim());
}

export function isSupportedImageFilename(name: string | undefined): boolean {
  if (!name) return false;
  return SUPPORTED_IMAGE_EXT_RE.test(name.trim());
}

export function normalizePastedUriToPath(uri: string, workspaceRoot?: string): string {
  const trimmed = uri.trim();
  if (!trimmed) return "";
  let clean = trimmed.replace(/^file:\/\//i, "");
  try {
    clean = decodeURIComponent(clean);
  } catch {
    // Keep raw path when URI contains invalid escape sequences.
  }
  const normalizedRoot = workspaceRoot?.trim().replace(/\/+$/, "");
  if (normalizedRoot && clean.startsWith(`${normalizedRoot}/`)) {
    return clean.slice(normalizedRoot.length + 1);
  }
  return clean;
}

export interface PasteFileLike {
  readonly name: string;
  readonly type: string;
  readonly size: number;
}

export interface PasteAttachmentPlanInput {
  readonly files: readonly PasteFileLike[];
  readonly tooLarge?: readonly PasteFileLike[];
  readonly uris?: readonly string[];
  readonly existingImageCount: number;
  readonly maxImages?: number;
  readonly maxBytes?: number;
  readonly workspaceRoot?: string;
}

export interface PasteAttachmentPlan {
  readonly acceptedImageIndices: readonly number[];
  readonly citedPaths: readonly string[];
  readonly tooLargeNames: readonly string[];
  readonly skippedLimitCount: number;
  readonly unsupportedImageNames: readonly string[];
}

export function planPasteAttachments(input: PasteAttachmentPlanInput): PasteAttachmentPlan {
  const maxImages = Math.max(0, Math.floor(input.maxImages ?? MAX_COMPOSER_IMAGES));
  const maxBytes = Math.max(1, Math.floor(input.maxBytes ?? MAX_COMPOSER_IMAGE_BYTES));
  const existing = Math.max(0, Math.floor(input.existingImageCount));

  const acceptedImageIndices: number[] = [];
  const citedPaths: string[] = [];
  const tooLargeNames: string[] = [];
  const unsupportedImageNames: string[] = [];
  let skippedLimitCount = 0;

  for (const item of input.tooLarge ?? []) {
    tooLargeNames.push(item.name || "图片");
  }

  for (let i = 0; i < input.files.length; i += 1) {
    const item = input.files[i]!;
    const mime = item.type?.trim() ?? "";
    const looksLikeSupportedImage = isSupportedImageMime(mime) || (!mime && isSupportedImageFilename(item.name));
    const looksLikeAnyImage = mime.toLowerCase().startsWith("image/");

    if (looksLikeSupportedImage) {
      if (item.size > maxBytes) {
        tooLargeNames.push(item.name || "图片");
        continue;
      }
      if (existing + acceptedImageIndices.length >= maxImages) {
        skippedLimitCount += 1;
        continue;
      }
      acceptedImageIndices.push(i);
    } else if (looksLikeAnyImage) {
      unsupportedImageNames.push(item.name || "图片");
    } else if (item.name.trim()) {
      citedPaths.push(item.name.trim());
    }
  }

  if (acceptedImageIndices.length === 0 && citedPaths.length === 0 && (input.uris?.length ?? 0) > 0) {
    for (const uri of input.uris ?? []) {
      const rel = normalizePastedUriToPath(uri, input.workspaceRoot);
      if (rel) citedPaths.push(rel);
    }
  }

  return {
    acceptedImageIndices,
    citedPaths,
    tooLargeNames,
    skippedLimitCount,
    unsupportedImageNames,
  };
}

export interface PromptHistoryState {
  /** -1 when not cycling history; 0 is the most recent prompt. */
  readonly index: number;
  /** Draft saved when entering history recall mode. */
  readonly savedDraft: string;
}

export const INITIAL_PROMPT_HISTORY_STATE: PromptHistoryState = {
  index: -1,
  savedDraft: "",
};

export interface PromptHistoryStepResult {
  readonly handled: boolean;
  readonly nextState: PromptHistoryState;
  readonly nextText?: string;
}

export function stepPromptHistory(
  state: PromptHistoryState,
  direction: "up" | "down",
  currentText: string,
  recentPrompts: readonly string[],
): PromptHistoryStepResult {
  const prompts = recentPrompts.filter((p) => p.length > 0);
  if (prompts.length === 0) {
    return { handled: false, nextState: INITIAL_PROMPT_HISTORY_STATE };
  }

  if (direction === "up") {
    if (state.index === -1) {
      // Only enter history recall when the composer input is empty so multiline cursor navigation stays intact.
      if (currentText.length > 0) {
        return { handled: false, nextState: state };
      }
      return {
        handled: true,
        nextState: { index: 0, savedDraft: currentText },
        nextText: prompts[0]!,
      };
    }
    const nextIndex = Math.min(state.index + 1, prompts.length - 1);
    return {
      handled: true,
      nextState: { index: nextIndex, savedDraft: state.savedDraft },
      nextText: prompts[nextIndex]!,
    };
  }

  // direction === "down"
  if (state.index === -1) {
    return { handled: false, nextState: state };
  }
  if (state.index === 0) {
    return {
      handled: true,
      nextState: INITIAL_PROMPT_HISTORY_STATE,
      nextText: state.savedDraft,
    };
  }
  const nextIndex = Math.min(state.index - 1, prompts.length - 1);
  return {
    handled: true,
    nextState: { index: nextIndex, savedDraft: state.savedDraft },
    nextText: prompts[nextIndex]!,
  };
}

export function resolveComposerCaptureKeys(options: {
  readonly hasActiveTray: boolean;
  readonly historyPopupOpen: boolean;
  readonly promptHistoryIndex: number;
  readonly composerTextLength: number;
  readonly recentPromptCount: number;
}): readonly string[] {
  const keys: string[] = ["mod+shift+m"];
  const canRecallUp = options.recentPromptCount > 0 && (options.composerTextLength === 0 || options.promptHistoryIndex >= 0);
  const canRecallDown = options.promptHistoryIndex >= 0;

  if (options.hasActiveTray || canRecallUp) {
    keys.push("up");
  }
  if (options.hasActiveTray || canRecallDown) {
    keys.push("down");
  }
  if (options.hasActiveTray) {
    keys.push("tab");
  }
  if (options.hasActiveTray || options.historyPopupOpen || options.promptHistoryIndex >= 0) {
    keys.push("escape");
  }
  return keys;
}

export type SlashCommandName =
  | "plan"
  | "build"
  | "model"
  | "effort"
  | "perm"
  | "clear"
  | "copy"
  | "find"
  | "history"
  | "open"
  | "compact"
  | "fork"
  | "review"
  | "files"
  | "agents"
  | "term"
  | "new";

export interface SlashCommandSpec {
  readonly name: SlashCommandName;
  readonly cmd: `/${SlashCommandName}`;
  readonly label: string;
  readonly argHint?: string;
  readonly acceptsArgs: boolean;
}

export const SLASH_COMMAND_SPECS: readonly SlashCommandSpec[] = [
  { name: "plan", cmd: "/plan", argHint: "[消息]", label: "切换到规划模式，或直接发送规划任务", acceptsArgs: true },
  { name: "build", cmd: "/build", argHint: "[消息]", label: "切换到构建模式，或直接发送构建任务", acceptsArgs: true },
  { name: "model", cmd: "/model", argHint: "[名称]", label: "切换当前对话模型（支持模糊匹配）", acceptsArgs: true },
  { name: "effort", cmd: "/effort", argHint: "[级别]", label: "切换推理强度（default / low / medium / high / max）", acceptsArgs: true },
  { name: "perm", cmd: "/perm", argHint: "[权限]", label: "切换执行权限（readonly / workspace / unrestricted）", acceptsArgs: true },
  { name: "find", cmd: "/find", argHint: "[关键词]", label: "打开当前对话搜索 (⌘⇧F)", acceptsArgs: true },
  { name: "clear", cmd: "/clear", label: "清空当前输入框草稿与附件", acceptsArgs: false },
  { name: "copy", cmd: "/copy", label: "复制当前对话为 Markdown", acceptsArgs: false },
  { name: "history", cmd: "/history", label: "插入近期发送过的指令", acceptsArgs: false },
  { name: "open", cmd: "/open", label: "快速打开文件 (⌘P)", acceptsArgs: false },
  { name: "compact", cmd: "/compact", label: "压缩当前会话上下文", acceptsArgs: false },
  { name: "fork", cmd: "/fork", label: "从当前线程创建分支", acceptsArgs: false },
  { name: "review", cmd: "/review", label: "打开代码变更与 Diff 抽屉", acceptsArgs: false },
  { name: "files", cmd: "/files", label: "打开工作区文件抽屉", acceptsArgs: false },
  { name: "agents", cmd: "/agents", label: "打开代理与终端抽屉", acceptsArgs: false },
  { name: "term", cmd: "/term", label: "切换底部终端视图", acceptsArgs: false },
  { name: "new", cmd: "/new", label: "新建线程…", acceptsArgs: false },
];

const KNOWN_COMMAND_MAP = new Map<string, SlashCommandSpec>(
  SLASH_COMMAND_SPECS.map((spec) => [spec.name, spec]),
);

export interface ParsedSlashCommand {
  readonly cmd: string;
  readonly name: string;
  readonly arg: string;
  readonly hasTrailingSpace: boolean;
  readonly spec?: SlashCommandSpec;
}

/**
 * Parses a slash command from composer text, supporting inline arguments (e.g. "/plan refactor auth").
 * Rejects file paths like "/usr/local/bin" because the first token contains a second "/".
 */
export function parseSlashCommand(rawText: string): ParsedSlashCommand | undefined {
  const leadingTrimmed = rawText.trimStart();
  if (!leadingTrimmed.startsWith("/")) return undefined;

  if (leadingTrimmed === "/") {
    return {
      cmd: "/",
      name: "",
      arg: "",
      hasTrailingSpace: false,
    };
  }

  const match = leadingTrimmed.match(/^\/([a-z][a-z0-9-]*)(?:(\s+)([\s\S]*))?$/i);
  if (!match) return undefined;

  const name = match[1]!.toLowerCase();
  const hasTrailingSpace = match[2] !== undefined;
  const arg = (match[3] ?? "").trim();
  const spec = KNOWN_COMMAND_MAP.get(name);

  return {
    cmd: `/${name}`,
    name,
    arg,
    hasTrailingSpace,
    ...(spec ? { spec } : {}),
  };
}

/**
 * Returns matching slash commands for the autocomplete tray.
 * Once the user enters a trailing space after a command to type inline arguments, the tray hides.
 */
export function matchSlashCommands(
  rawText: string,
  specs: readonly SlashCommandSpec[] = SLASH_COMMAND_SPECS,
): readonly SlashCommandSpec[] {
  const parsed = parseSlashCommand(rawText);
  if (!parsed || parsed.hasTrailingSpace) return [];
  const prefix = parsed.cmd;
  return specs.filter((item) => item.cmd.startsWith(prefix));
}

export function getSlashCommandInsertion(spec: SlashCommandSpec): string | undefined {
  return spec.acceptsArgs ? `${spec.cmd} ` : undefined;
}

export function resolveModelQuery(query: string, models: readonly string[]): string | undefined {
  const q = query.trim().toLowerCase();
  if (!q || models.length === 0) return undefined;

  // 1. Exact full ID match
  const exact = models.find((m) => m.toLowerCase() === q);
  if (exact) return exact;

  // 2. Exact tail (after "/") match
  const tailExact = models.find((m) => {
    const tail = m.split("/").pop()?.toLowerCase() ?? "";
    return tail === q;
  });
  if (tailExact) return tailExact;

  // 3. Tail prefix match
  const tailPrefix = models.find((m) => {
    const tail = m.split("/").pop()?.toLowerCase() ?? "";
    return tail.startsWith(q);
  });
  if (tailPrefix) return tailPrefix;

  // 4. Substring match (prefer shortest match)
  const substrMatches = models.filter((m) => m.toLowerCase().includes(q));
  if (substrMatches.length > 0) {
    return substrMatches.sort((a, b) => a.length - b.length)[0];
  }

  // 5. Subsequence fuzzy match
  for (const model of models) {
    const lower = model.toLowerCase();
    let qi = 0;
    for (let i = 0; i < lower.length && qi < q.length; i += 1) {
      if (lower[i] === q[qi]) qi += 1;
    }
    if (qi === q.length) return model;
  }

  return undefined;
}

const EFFORT_ALIAS_MAP: Readonly<Record<string, ReasoningEffort>> = {
  default: "default",
  auto: "default",
  默认: "default",
  none: "none",
  off: "none",
  关闭: "none",
  minimal: "minimal",
  min: "minimal",
  极简: "minimal",
  low: "low",
  低: "low",
  medium: "medium",
  med: "medium",
  mid: "medium",
  中: "medium",
  high: "high",
  高: "high",
  xhigh: "xhigh",
  超高: "xhigh",
  max: "max",
  极高: "max",
  最大: "max",
};

export function parseEffortArg(raw: string): ReasoningEffort | undefined {
  const key = raw.trim().toLowerCase();
  if (!key) return undefined;
  return EFFORT_ALIAS_MAP[key];
}

const PERMISSION_ALIAS_MAP: Readonly<Record<string, PermissionPreference>> = {
  readonly: "readonly",
  ro: "readonly",
  read: "readonly",
  只读: "readonly",
  workspace: "workspace",
  ask: "workspace",
  询问: "workspace",
  unrestricted: "unrestricted",
  auto: "unrestricted",
  full: "unrestricted",
  自动: "unrestricted",
};

export function parsePermissionArg(raw: string): PermissionPreference | undefined {
  const key = raw.trim().toLowerCase();
  if (!key) return undefined;
  return PERMISSION_ALIAS_MAP[key];
}

export function extractMentionQuery(text: string): string | undefined {
  const match = text.match(/(?:^|\s)@([^\s@]*)$/);
  return match ? match[1] : undefined;
}

export function applyMentionReplacement(text: string, relPath: string): string {
  return text.replace(/(^|\s)@[^\s@]*$/, `$1@${relPath} `);
}

export function shouldShowContextCompactPill(
  contextPercent: number | undefined,
  hasSession: boolean,
): boolean {
  if (!hasSession) return false;
  if (typeof contextPercent !== "number" || !Number.isFinite(contextPercent)) return false;
  return contextPercent >= CONTEXT_COMPACT_THRESHOLD_PERCENT;
}

export function formatContextCompactPillLabel(contextPercent: number): string {
  const clamped = Math.min(100, Math.max(0, Math.round(contextPercent)));
  return `上下文 ${clamped}% · 压缩`;
}

export function shouldShowUnconfiguredProviderCta(
  settings: { readonly isConfigured?: boolean } | undefined,
): boolean {
  return settings !== undefined && settings.isConfigured === false;
}

export const COMPOSER_POPOVER_REGULAR_WIDTH = 344;
export const COMPOSER_POPOVER_COMPACT_MAX_WIDTH = 320;
export const COMPOSER_POPOVER_COMPACT_MIN_WIDTH = 260;
export const COMPOSER_POPOVER_HORIZONTAL_MARGIN = 12;

export type ComposerStatusPillsPlacement = "inline" | "strip";

export interface ComposerLayout {
  readonly statusPillsPlacement: ComposerStatusPillsPlacement;
  readonly stackPopoverRows: boolean;
  readonly fullWidthPopoverControls: boolean;
  readonly popoverWidth: number;
}

/**
 * Resolves composer toolbar status-pill placement and config popover geometry
 * from viewport width and horizontal size class.
 */
export function resolveComposerLayout(
  viewportWidth: number,
  isRegular: boolean,
): ComposerLayout {
  const width = Number.isFinite(viewportWidth) && viewportWidth > 0
    ? viewportWidth
    : (isRegular ? 1280 : 390);
  if (isRegular) {
    return {
      statusPillsPlacement: "inline",
      stackPopoverRows: false,
      fullWidthPopoverControls: false,
      popoverWidth: COMPOSER_POPOVER_REGULAR_WIDTH,
    };
  }
  const popoverWidth = Math.min(
    COMPOSER_POPOVER_COMPACT_MAX_WIDTH,
    Math.max(
      COMPOSER_POPOVER_COMPACT_MIN_WIDTH,
      Math.floor(width) - COMPOSER_POPOVER_HORIZONTAL_MARGIN * 2,
    ),
  );
  return {
    statusPillsPlacement: "strip",
    stackPopoverRows: true,
    fullWidthPopoverControls: true,
    popoverWidth,
  };
}
