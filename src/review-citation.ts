export interface OneBasedLineRange {
  readonly startLine: number;
  readonly endLine: number;
}

export interface DiffSelectionRangeLike {
  readonly side: "old" | "new";
  readonly start: number;
  readonly end: number;
}

export interface EditorPositionLike {
  readonly line: number;
  readonly column: number;
}

export interface EditorSelectionLike {
  readonly anchor: EditorPositionLike;
  readonly head: EditorPositionLike;
}

export interface DiffLineCountsDisplay {
  readonly showAdded: boolean;
  readonly showRemoved: boolean;
  readonly addedText: string;
  readonly removedText: string;
  readonly mutedZero: boolean;
}

export const DEFAULT_TERMINAL_SNIPPET_LINES = 80;
export const DEFAULT_TERMINAL_SNIPPET_CHARS = 6000;
export const MAX_CITATION_SNIPPET_CHARS = 2400;

/**
 * Strip ANSI/VT escape sequences (CSI, OSC, DCS/APC/PM/SOS, 2-byte ESC)
 * and resolve terminal carriage-return overwrites into clean plain text.
 */
export function stripAnsi(raw: string): string {
  if (!raw) return "";
  // Normalize CRLF first so we preserve real newlines before collapsing standalone CR overwrites.
  const normalized = raw.replace(/\r\n/g, "\n");
  const withoutAnsi = normalized
    // OSC: ESC ] ... BEL or ST (ESC \)
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    // DCS / SOS / PM / APC: ESC P|X|^|_ ... ST or BEL
    .replace(/\x1b[PX^_][\s\S]*?(?:\x1b\\|\x07)/g, "")
    // CSI: ESC [ params intermediates final
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    // Charset designation & 2-byte escapes
    .replace(/\x1b[()#%*+\-./][0-?A-Za-z]/g, "")
    .replace(/\x1b[@-Z\\-_]/g, "")
    // Remaining C0/C1 control chars except \n, \r, \t
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");

  // Simulate carriage-return line overwrite (e.g. progress spinners) per line.
  const lines = withoutAnsi.split("\n").map((line) => {
    if (!line.includes("\r")) return line;
    const segments = line.split("\r");
    let current = "";
    for (const seg of segments) {
      if (seg.length === 0) continue;
      current = seg.length >= current.length ? seg : `${seg}${current.slice(seg.length)}`;
    }
    return current;
  });

  return lines.join("\n");
}

/**
 * Extract a clean, bounded tail snippet from raw terminal output.
 */
export function extractTerminalSnippet(
  raw: string,
  options?: {
    readonly maxLines?: number;
    readonly maxChars?: number;
  },
): string {
  const maxLines = Math.max(1, Math.floor(options?.maxLines ?? DEFAULT_TERMINAL_SNIPPET_LINES));
  const maxChars = Math.max(64, Math.floor(options?.maxChars ?? DEFAULT_TERMINAL_SNIPPET_CHARS));

  const cleaned = stripAnsi(raw);
  const allLines = cleaned.split("\n").map((line) => line.replace(/[ \t]+$/g, ""));

  let end = allLines.length;
  while (end > 0 && allLines[end - 1] === "") end -= 1;
  let start = 0;
  while (start < end && allLines[start] === "") start += 1;

  const trimmedLines = allLines.slice(start, end);
  if (trimmedLines.length === 0) return "";

  const tailLines = trimmedLines.length > maxLines
    ? trimmedLines.slice(trimmedLines.length - maxLines)
    : trimmedLines;

  let text = tailLines.join("\n");
  if (text.length <= maxChars) return text;

  const kept: string[] = [];
  let charBudget = maxChars - 2; // room for "…\n"
  for (let i = tailLines.length - 1; i >= 0; i -= 1) {
    const line = tailLines[i]!;
    const cost = kept.length === 0 ? line.length : line.length + 1;
    if (cost <= charBudget) {
      kept.push(line);
      charBudget -= cost;
    } else if (kept.length === 0) {
      kept.push(line.slice(Math.max(0, line.length - charBudget)));
      break;
    } else {
      break;
    }
  }
  kept.reverse();
  text = `…\n${kept.join("\n")}`;
  return text;
}

function chooseFence(content: string): string {
  let longest = 2;
  const matches = content.match(/`+/g);
  if (matches) {
    for (const run of matches) {
      if (run.length > longest) longest = run.length;
    }
  }
  return "`".repeat(longest + 1);
}

/**
 * Format a terminal output or error troubleshooting handoff prompt for the Composer.
 */
export function formatTerminalHandoffPrompt(input: {
  readonly output: string;
  readonly title?: string;
  readonly command?: string;
  readonly exitCode?: number | null;
  readonly askFix?: boolean;
  readonly maxLines?: number;
  readonly maxChars?: number;
}): string {
  const snippet = extractTerminalSnippet(input.output, {
    maxLines: input.maxLines,
    maxChars: input.maxChars,
  });
  if (!snippet && !input.askFix) return "";

  const title = input.title?.trim() || "终端";
  const command = input.command?.trim();
  const hasExitCode = typeof input.exitCode === "number" && Number.isFinite(input.exitCode);

  if (input.askFix) {
    const exitNote = hasExitCode ? `（退出码 ${input.exitCode}）` : "";
    const cmdNote = command ? `，命令：\`${command}\`` : "";
    const header = `请帮我排查终端「${title}」的报错${exitNote}${cmdNote}：`;
    if (!snippet) return `${header}\n（终端无输出内容）\n`;
    const fence = chooseFence(snippet);
    return `${header}\n${fence}text\n${snippet}\n${fence}\n`;
  }

  const cmdNote = command ? `（\`${command}\`）` : "";
  const header = `终端「${title}」最近输出${cmdNote}：`;
  const fence = chooseFence(snippet);
  return `${header}\n${fence}text\n${snippet}\n${fence}\n`;
}

/**
 * Convert 0-based inclusive line numbers into 1-based inclusive line numbers.
 */
export function normalizeZeroBasedLineRange(
  startZeroBased: number,
  endZeroBased?: number,
): OneBasedLineRange | undefined {
  if (!Number.isFinite(startZeroBased) || startZeroBased < 0) return undefined;
  const rawEnd = typeof endZeroBased === "number" && Number.isFinite(endZeroBased) && endZeroBased >= 0
    ? endZeroBased
    : startZeroBased;
  const minZero = Math.min(Math.floor(startZeroBased), Math.floor(rawEnd));
  const maxZero = Math.max(Math.floor(startZeroBased), Math.floor(rawEnd));
  return {
    startLine: minZero + 1,
    endLine: maxZero + 1,
  };
}

/**
 * Convert a DiffView 0-based DiffLineRange into a 1-based line range.
 */
export function diffLineRangeToOneBased(
  range: DiffSelectionRangeLike | null | undefined,
): (OneBasedLineRange & { readonly side: "old" | "new" }) | undefined {
  if (!range) return undefined;
  const normalized = normalizeZeroBasedLineRange(range.start, range.end);
  if (!normalized) return undefined;
  return {
    ...normalized,
    side: range.side,
  };
}

/**
 * Convert an Editor 0-based selection into a 1-based line range.
 * Returns undefined for an empty caret (no text selected).
 */
export function editorSelectionToLineRange(
  selection: EditorSelectionLike | undefined,
): OneBasedLineRange | undefined {
  if (!selection) return undefined;
  const { anchor, head } = selection;
  if (
    !Number.isFinite(anchor.line) ||
    !Number.isFinite(anchor.column) ||
    !Number.isFinite(head.line) ||
    !Number.isFinite(head.column)
  ) {
    return undefined;
  }
  if (anchor.line === head.line && anchor.column === head.column) {
    return undefined;
  }
  const forward =
    anchor.line < head.line ||
    (anchor.line === head.line && anchor.column <= head.column);
  const start = forward ? anchor : head;
  const end = forward ? head : anchor;
  // When selection ends cleanly at column 0 of the following line, exclude that trailing empty line.
  const inclusiveEndZero = end.line > start.line && end.column === 0
    ? end.line - 1
    : end.line;
  return normalizeZeroBasedLineRange(start.line, inclusiveEndZero);
}

/**
 * Format 1-based line range tag such as "L12" or "L12-L20".
 */
export function formatLineRangeTag(startLine: number, endLine?: number): string {
  const start = Math.max(1, Math.floor(startLine));
  if (typeof endLine === "number" && Number.isFinite(endLine) && Math.floor(endLine) > start) {
    return `L${start}-L${Math.floor(endLine)}`;
  }
  return `L${start}`;
}

/**
 * Format file citation label such as "@src/foo.ts:L12-L20" or "@src/foo.ts".
 */
export function formatCitationLabel(
  path: string,
  range?: { readonly startLine: number; readonly endLine?: number },
): string {
  const clean = path.trim();
  if (!clean) return "";
  if (range && Number.isFinite(range.startLine) && range.startLine > 0) {
    return `@${clean}:${formatLineRangeTag(range.startLine, range.endLine)}`;
  }
  return `@${clean}`;
}

/**
 * Format the FilesTab cite button label ("@ 引用" or "@ 引用 L12-L24").
 */
export function formatCompactCiteButtonLabel(
  range?: { readonly startLine: number; readonly endLine?: number },
): string {
  if (range && Number.isFinite(range.startLine) && range.startLine > 0) {
    return `@ 引用 ${formatLineRangeTag(range.startLine, range.endLine)}`;
  }
  return "@ 引用";
}

/**
 * Trim and cap a selected code snippet before citing into Composer.
 */
export function trimCitationSnippet(
  snippet: string | undefined,
  maxChars = MAX_CITATION_SNIPPET_CHARS,
): string | undefined {
  if (!snippet) return undefined;
  const cleaned = snippet.replace(/\r\n/g, "\n").trim();
  if (!cleaned) return undefined;
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

/**
 * Format diff added/removed line counts cleanly without rendering noisy "+0" or red "-0".
 */
export function formatDiffLineCounts(added: number, removed: number): DiffLineCountsDisplay {
  const safeAdded = Number.isFinite(added) && added > 0 ? Math.floor(added) : 0;
  const safeRemoved = Number.isFinite(removed) && removed > 0 ? Math.floor(removed) : 0;
  return {
    showAdded: safeAdded > 0,
    showRemoved: safeRemoved > 0,
    addedText: safeAdded > 0 ? `+${safeAdded}` : "",
    removedText: safeRemoved > 0 ? `-${safeRemoved}` : "",
    mutedZero: safeAdded === 0 && safeRemoved === 0,
  };
}

/**
 * Compute ancestor directory IDs to expand in FilesTab's Tree for a given file path.
 * Supports both relative tree IDs (e.g. "src/api") and absolute tree IDs (e.g. "/repo/src/api").
 */
export function ancestorDirectoriesForFile(
  filePath: string,
  rootPath?: string,
  useAbsoluteIds = false,
): readonly string[] {
  const cleanFile = filePath.trim().replace(/\\/g, "/");
  if (!cleanFile) return [];
  const cleanRoot = (rootPath ?? "").trim().replace(/\\/g, "/").replace(/\/+$/, "");

  let rel = cleanFile;
  if (cleanRoot && cleanRoot !== "." && rel.startsWith(`${cleanRoot}/`)) {
    rel = rel.slice(cleanRoot.length + 1);
  }
  rel = rel.replace(/^\/+/, "");
  const parts = rel.split("/").filter(Boolean);
  if (parts.length <= 1) return [];

  const dirs: string[] = [];
  let acc = "";
  for (let i = 0; i < parts.length - 1; i += 1) {
    acc = acc ? `${acc}/${parts[i]!}` : parts[i]!;
    if (useAbsoluteIds && cleanRoot && cleanRoot !== ".") {
      dirs.push(`${cleanRoot}/${acc}`);
    } else {
      dirs.push(acc);
    }
  }
  return dirs;
}

/**
 * Resolve the Tree item ID matching a selected file path under either relative or absolute tree entries.
 */
export function resolveTreeFileId(
  filePath: string | undefined,
  rootPath?: string,
  useAbsoluteIds = false,
): string | undefined {
  const cleanFile = filePath?.trim().replace(/\\/g, "/");
  if (!cleanFile) return undefined;
  const cleanRoot = (rootPath ?? "").trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (!cleanRoot || cleanRoot === ".") {
    return cleanFile.replace(/^\/+/, "");
  }
  const rel = cleanFile.startsWith(`${cleanRoot}/`)
    ? cleanFile.slice(cleanRoot.length + 1)
    : cleanFile.replace(/^\/+/, "");
  return useAbsoluteIds ? `${cleanRoot}/${rel}` : rel;
}
