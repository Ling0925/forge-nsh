import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  canCoalesceGitRefresh,
  needsDiffPatchUpgrade,
  resolveEffectiveDiffLayout,
  shouldRequestDiffPatch,
} from "../src/header-model.ts";
import {
  ancestorDirectoriesForFile,
  diffLineRangeToOneBased,
  editorSelectionToLineRange,
  extractTerminalSnippet,
  formatCitationLabel,
  formatCompactCiteButtonLabel,
  formatDiffLineCounts,
  formatLineRangeTag,
  formatTerminalHandoffPrompt,
  normalizeZeroBasedLineRange,
  resolveTreeFileId,
  stripAnsi,
  trimCitationSnippet,
} from "../src/review-citation.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = dirname(__dirname);

function hexToRgb(hex) {
  const clean = hex.replace(/^#/, "");
  const num = Number.parseInt(clean.slice(0, 6), 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function relativeLuminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(hexA, hexB) {
  const a = relativeLuminance(hexA);
  const b = relativeLuminance(hexB);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

describe("review-citation pure helpers", () => {
  it("strips ANSI CSI, OSC, DCS escapes and resolves CR progress overwrites", () => {
    const raw =
      "\x1b]0;npm test\x07" +
      "\x1b[32mPASS\x1b[0m src/app.test.ts\r\n" +
      "Building 10%\rBuilding 50%\rDone!       \n" +
      "\x1b[1;31mFAIL\x1b[0m \x1b]8;;https://example.com\x1b\\src/api.ts\x1b]8;;\x1b\\:42\n" +
      "\x1bPignored-dcs\x1b\\ok\tline";
    const cleaned = stripAnsi(raw);
    assert.equal(cleaned, "PASS src/app.test.ts\nDone!       \nFAIL src/api.ts:42\nok\tline");
  });

  it("extracts bounded tail snippets respecting maxLines and maxChars", () => {
    const raw = "\n\n" + Array.from({ length: 20 }, (_, i) => `\x1b[36mline ${i + 1}\x1b[0m   `).join("\n") + "\n\n";
    assert.equal(extractTerminalSnippet(raw, { maxLines: 3 }), "line 18\nline 19\nline 20");

    const charCapped = extractTerminalSnippet(raw, { maxLines: 20, maxChars: 64 });
    assert.ok(charCapped.startsWith("…\n"), "should mark truncated head with ellipsis");
    assert.ok(charCapped.endsWith("line 20"), "should keep the newest tail lines");
    assert.ok(charCapped.length <= 64);

    assert.equal(extractTerminalSnippet("\x1b[0m   \n\t\n"), "");
  });

  it("formats terminal handoff and error-fix prompts with safe code fences", () => {
    const normal = formatTerminalHandoffPrompt({
      output: "\x1b[31mError: boom\x1b[0m\n```ts\ncode()\n```",
      title: "Shell",
      command: "npm test",
      askFix: false,
    });
    assert.match(normal, /^终端「Shell」最近输出（`npm test`）：\n````text\n/);
    assert.ok(normal.includes("Error: boom"));
    assert.ok(normal.endsWith("\n````\n"));

    const fixPrompt = formatTerminalHandoffPrompt({
      output: "\x1b[31mTypeError: cannot read x\x1b[0m",
      title: "test",
      command: "npm run check",
      exitCode: 2,
      askFix: true,
    });
    assert.match(fixPrompt, /^请帮我排查终端「test」的报错（退出码 2），命令：`npm run check`：/);
    assert.ok(fixPrompt.includes("TypeError: cannot read x"));

    assert.equal(formatTerminalHandoffPrompt({ output: "   ", title: "Shell", askFix: false }), "");
    const emptyFix = formatTerminalHandoffPrompt({ output: "   ", title: "Shell", exitCode: 1, askFix: true });
    assert.match(emptyFix, /退出码 1/);
    assert.match(emptyFix, /终端无输出内容/);
  });

  it("converts 0-based DiffView and Editor selections into 1-based citation ranges", () => {
    assert.deepEqual(normalizeZeroBasedLineRange(11, 19), { startLine: 12, endLine: 20 });
    assert.deepEqual(normalizeZeroBasedLineRange(19, 11), { startLine: 12, endLine: 20 });
    assert.equal(normalizeZeroBasedLineRange(-1, 5), undefined);

    assert.deepEqual(
      diffLineRangeToOneBased({ side: "new", start: 0, end: 0 }),
      { side: "new", startLine: 1, endLine: 1 },
    );
    assert.deepEqual(
      diffLineRangeToOneBased({ side: "old", start: 9, end: 14 }),
      { side: "old", startLine: 10, endLine: 15 },
    );
    assert.equal(diffLineRangeToOneBased(null), undefined);

    // Empty caret yields undefined
    assert.equal(
      editorSelectionToLineRange({ anchor: { line: 4, column: 2 }, head: { line: 4, column: 2 } }),
      undefined,
    );
    // Forward selection on single line
    assert.deepEqual(
      editorSelectionToLineRange({ anchor: { line: 4, column: 2 }, head: { line: 4, column: 10 } }),
      { startLine: 5, endLine: 5 },
    );
    // Backward multi-line selection
    assert.deepEqual(
      editorSelectionToLineRange({ anchor: { line: 10, column: 6 }, head: { line: 3, column: 1 } }),
      { startLine: 4, endLine: 11 },
    );
    // Selection ending at column 0 of next line excludes that trailing empty line
    assert.deepEqual(
      editorSelectionToLineRange({ anchor: { line: 2, column: 0 }, head: { line: 5, column: 0 } }),
      { startLine: 3, endLine: 5 },
    );
  });

  it("formats line range tags, citation labels, compact button labels, and trims snippets", () => {
    assert.equal(formatLineRangeTag(12), "L12");
    assert.equal(formatLineRangeTag(12, 12), "L12");
    assert.equal(formatLineRangeTag(12, 20), "L12-L20");

    assert.equal(formatCitationLabel("src/foo.ts"), "@src/foo.ts");
    assert.equal(formatCitationLabel("src/foo.ts", { startLine: 12, endLine: 20 }), "@src/foo.ts:L12-L20");
    assert.equal(formatCitationLabel("src/foo.ts", { startLine: 7 }), "@src/foo.ts:L7");

    assert.equal(formatCompactCiteButtonLabel(undefined), "@ 引用");
    assert.equal(formatCompactCiteButtonLabel({ startLine: 12, endLine: 24 }), "@ 引用 L12-L24");
    assert.equal(formatCompactCiteButtonLabel({ startLine: 5, endLine: 5 }), "@ 引用 L5");

    assert.equal(trimCitationSnippet("   "), undefined);
    assert.equal(trimCitationSnippet("  const x = 1;\r\n  return x;\n"), "const x = 1;\n  return x;");
    const capped = trimCitationSnippet("a".repeat(20), 10);
    assert.equal(capped, "aaaaaaaaa…");
  });

  it("formats diff added/removed counts cleanly without noisy +0 or red -0", () => {
    assert.deepEqual(formatDiffLineCounts(14, 0), {
      showAdded: true,
      showRemoved: false,
      addedText: "+14",
      removedText: "",
      mutedZero: false,
    });
    assert.deepEqual(formatDiffLineCounts(0, 6), {
      showAdded: false,
      showRemoved: true,
      addedText: "",
      removedText: "-6",
      mutedZero: false,
    });
    assert.deepEqual(formatDiffLineCounts(0, 0), {
      showAdded: false,
      showRemoved: false,
      addedText: "",
      removedText: "",
      mutedZero: true,
    });
    assert.deepEqual(formatDiffLineCounts(5, 3), {
      showAdded: true,
      showRemoved: true,
      addedText: "+5",
      removedText: "-3",
      mutedZero: false,
    });
  });

  it("computes ancestor directories and tree IDs for relative and absolute roots", () => {
    assert.deepEqual(ancestorDirectoriesForFile("src/api/client.ts", ".", false), ["src", "src/api"]);
    assert.deepEqual(
      ancestorDirectoriesForFile("src/api/client.ts", "/repo/ws", true),
      ["/repo/ws/src", "/repo/ws/src/api"],
    );
    assert.deepEqual(
      ancestorDirectoriesForFile("/repo/ws/src/api/client.ts", "/repo/ws", false),
      ["src", "src/api"],
    );
    assert.deepEqual(ancestorDirectoriesForFile("README.md", "/repo/ws", true), []);

    assert.equal(resolveTreeFileId("src/api/client.ts", "/repo/ws", true), "/repo/ws/src/api/client.ts");
    assert.equal(resolveTreeFileId("src/api/client.ts", "/repo/ws", false), "src/api/client.ts");
    assert.equal(resolveTreeFileId("src/api/client.ts", ".", false), "src/api/client.ts");
  });
});

describe("Phase 2B Track C wiring & design guardrails", () => {
  it("wires zero-flicker delta reconnect, measured resize guard, per-pane busy, and terminal handoff", async () => {
    const paneSrc = await readFile(join(REPO_ROOT, "src/components/terminal/TerminalPane.tsx"), "utf8");
    assert.match(paneSrc, /openPtyWebSocket\(id,\s*lastOffset\)/);
    assert.match(paneSrc, /msg\.type === "delta"/);
    assert.match(paneSrc, /hasMeasuredSize/);
    assert.doesNotMatch(paneSrc, /lastCols\s*=\s*120/);
    assert.match(paneSrc, /isPaneBusy\(props\.paneId\)/);
    assert.match(paneSrc, /formatTerminalHandoffPrompt/);
    assert.match(paneSrc, /insertTextIntoComposer/);
    assert.match(paneSrc, /发到对话/);
    assert.match(paneSrc, /让代理排查/);
    assert.match(paneSrc, /onLayout=\{/);
    assert.match(paneSrc, /compactActions/);
    assert.match(paneSrc, /overflowMenuItems/);
    assert.match(paneSrc, /CascadeMenu/);
    assert.match(paneSrc, /MOBILE_QUICK_KEYS\.map[\s\S]{0,450}min-w-9/);
    assert.doesNotMatch(paneSrc, /<BaseButton[\s\S]{0,300}<Terminal/);
    assert.match(paneSrc, /resolveFocusExitCaptureKeys/);
    assert.match(paneSrc, /handleTerminalKeyDown/);
    assert.match(paneSrc, /formatTerminalAccessibilityLabel/);
    assert.match(paneSrc, /聚焦输入/);

    const dockSrc = await readFile(join(REPO_ROOT, "src/components/terminal/TerminalDock.tsx"), "utf8");
    assert.match(dockSrc, /singleUnifiedPane/);
    assert.match(dockSrc, /unifiedBar=\{singleUnifiedPane\(\)\}/);
    assert.match(dockSrc, /isPaneBusy/);
    assert.match(dockSrc, /spawningPane/);
  });

  it("enforces high-contrast checkboxes (>= 3:1 AA), stage badges, clean zero counts, and diff line citation", async () => {
    const nshConfig = JSON.parse(await readFile(join(REPO_ROOT, "nsh.json"), "utf8"));
    for (const [mode, palette] of [
      ["light", nshConfig.theme.cssVars.light],
      ["dark", nshConfig.theme.cssVars.dark],
    ]) {
      const borderContrast = contrastRatio(palette["muted-foreground"], palette.background);
      assert.ok(
        borderContrast >= 3.0,
        `${mode} checkbox border (muted-foreground on background) contrast ${borderContrast.toFixed(2)}:1 < 3:1`,
      );
    }

    const checkboxSrc = await readFile(join(REPO_ROOT, "src/ui/checkbox.tsx"), "utf8");
    assert.match(checkboxSrc, /border-muted-foreground/);

    const changesSrc = await readFile(join(REPO_ROOT, "src/components/review/ChangesTab.tsx"), "utf8");
    assert.match(changesSrc, /border-muted-foreground/);
    assert.match(changesSrc, /fileStageBadgeZh/);
    assert.match(changesSrc, /formatDiffLineCounts/);
    assert.doesNotMatch(changesSrc, /text-danger-foreground[^>]*>-\{file\(\)\.removed\}/);
    assert.match(changesSrc, /refreshGitForActive\(\{\s*includeDeferred:\s*true\s*\}\)/);
    assert.match(changesSrc, /onLineSelectionChange=/);
    assert.match(changesSrc, /renderAddAnnotation=/);
    assert.match(changesSrc, /citeFileSelectionIntoComposer/);
    assert.match(changesSrc, /openWorkspaceFileAtLine/);
    assert.match(changesSrc, /MONOCHROME_DIFF_CLASSES/);
    assert.match(changesSrc, /classes=\{MONOCHROME_DIFF_CLASSES\}/);
    assert.match(changesSrc, /softWrap=\{diffSoftWrap\(\)\}/);
  });

  it("wires FilesTab space reclamation, tree sync, pendingJumpLine goToLine, selection citation, and Editor.search", async () => {
    const filesSrc = await readFile(join(REPO_ROOT, "src/components/review/FilesTab.tsx"), "utf8");
    assert.match(filesSrc, /treeDrawerOpen = signal\(false\)/);
    assert.match(filesSrc, /目录树/);
    assert.match(filesSrc, /ancestorDirectoriesForFile/);
    assert.match(filesSrc, /resolveTreeFileId/);
    assert.match(filesSrc, /for \(const dir of missingDirs\)[\s\S]{0,360}await loadWorkspaceDirectory\(dir\)/);
    assert.doesNotMatch(filesSrc, /for \(const dir of ancestors\)[\s\S]{0,200}void loadWorkspaceDirectory\(dir\)/);
    assert.match(filesSrc, /pendingJumpLine/);
    assert.match(filesSrc, /goToLine\(/);
    assert.match(filesSrc, /onSelectionChange=/);
    assert.match(filesSrc, /selectedText\(\)/);
    assert.match(filesSrc, /citeFileSelectionIntoComposer/);
    assert.match(filesSrc, /formatCompactCiteButtonLabel/);
    assert.match(filesSrc, /search=\{/);
    assert.match(filesSrc, /onSearchChange=/);
    assert.match(filesSrc, /findNext/);
    assert.match(filesSrc, /findPrevious/);
    assert.match(filesSrc, /editorSoftWrap = signal\(false\)/);
    assert.match(filesSrc, /resolveFocusExitCaptureKeys/);
    assert.match(filesSrc, /handleEditorKeyDown/);
    assert.match(filesSrc, /formatEditorAccessibilityLabel/);
    assert.match(filesSrc, /EDITOR_EXIT_HINT_ZH/);
  });

  it("uses lifted fileEditing() in FilesTab focus exit, accessibility labels, and exit hints without bare editing()/editDraft() calls", async () => {
    const filesSrc = await readFile(join(REPO_ROOT, "src/components/review/FilesTab.tsx"), "utf8");
    assert.doesNotMatch(filesSrc, /\bediting\s*\(/);
    assert.doesNotMatch(filesSrc, /\beditDraft\s*\(/);
    assert.match(filesSrc, /if\s*\(\s*fileEditing\(\)\s*&&\s*cancelEditBtnRef\s*\)/);
    assert.match(filesSrc, /formatEditorAccessibilityLabel\([^;\n]*fileEditing\(\)\s*\)/);
    assert.match(filesSrc, /<If\s+when=\{fileEditing\(\)\}>[\s\S]{0,200}EDITOR_EXIT_HINT_ZH/);
  });

  it("wires QuickOpenDialog fast fuzzy search, modified indicator, and single-Escape close", async () => {
    const quickOpenSrc = await readFile(join(REPO_ROOT, "src/components/QuickOpenDialog.tsx"), "utf8");
    const modalDialogSrc = await readFile(join(REPO_ROOT, "src/ui/dialog.tsx"), "utf8");
    assert.match(quickOpenSrc, /searchWorkspaceFilesFast/);
    assert.doesNotMatch(quickOpenSrc, /gatewaySearchFiles/);
    assert.match(quickOpenSrc, /gitDiffData/);
    assert.match(quickOpenSrc, /已修改/);
    assert.match(quickOpenSrc, /<ModalDialog\b/);
    assert.match(quickOpenSrc, /onClose=\{close\}/);
    assert.match(modalDialogSrc, /keymap\.bind\("escape"/);
    assert.match(modalDialogSrc, /overFocused:\s*true/);
    assert.match(modalDialogSrc, /onCancel=\{controller\.handleEscape\}/);
  });

  it("obeys monochrome design guardrails across all Track C files", async () => {
    const ownedUiFiles = [
      "src/ui/checkbox.tsx",
      "src/components/review/ChangesTab.tsx",
      "src/components/review/FilesTab.tsx",
      "src/components/terminal/TerminalPane.tsx",
      "src/components/terminal/TerminalDock.tsx",
      "src/components/QuickOpenDialog.tsx",
    ];
    for (const rel of ownedUiFiles) {
      const content = await readFile(join(REPO_ROOT, rel), "utf8");
      assert.doesNotMatch(content, /bg-gradient-/, `${rel} must not use gradients`);
      assert.doesNotMatch(content, /\btext-primary(?!-foreground)\b/, `${rel} must not use bare text-primary`);
    }
  });
});

describe("Metadata-only diff mode for Tier 1 refreshes", () => {
  it("requests full patches only when inspector ChangesTab is open and not in checkpoints mode", () => {
    assert.equal(
      shouldRequestDiffPatch({ inspectorOpen: false, reviewTab: "changes", changesSourceMode: "working" }),
      false,
    );
    assert.equal(
      shouldRequestDiffPatch({ inspectorOpen: true, reviewTab: "files", changesSourceMode: "working" }),
      false,
    );
    assert.equal(
      shouldRequestDiffPatch({ inspectorOpen: true, reviewTab: "changes", changesSourceMode: "checkpoints" }),
      false,
    );
    assert.equal(
      shouldRequestDiffPatch({ inspectorOpen: true, reviewTab: "changes", changesSourceMode: "working" }),
      true,
    );
    assert.equal(
      shouldRequestDiffPatch({ inspectorOpen: true, reviewTab: "changes", changesSourceMode: "branch" }),
      true,
    );
    assert.equal(
      shouldRequestDiffPatch({ inspectorOpen: false, reviewTab: "files", changesSourceMode: "working", includePatch: true }),
      true,
    );
    assert.equal(
      shouldRequestDiffPatch({ inspectorOpen: true, reviewTab: "changes", changesSourceMode: "working", includePatch: false }),
      false,
    );
  });

  it("prevents metadata-only in-flight refreshes from coalescing full-patch requests", () => {
    assert.equal(
      canCoalesceGitRefresh({
        bypassCoalesce: false,
        inFlightKey: "s1\0/repo\0working\0",
        reqKey: "s1\0/repo\0working\0",
        wantPatch: true,
        inFlightIncludePatch: false,
      }),
      false,
    );
    assert.equal(
      canCoalesceGitRefresh({
        bypassCoalesce: false,
        inFlightKey: "s1\0/repo\0working\0",
        reqKey: "s1\0/repo\0working\0",
        wantPatch: false,
        inFlightIncludePatch: false,
      }),
      true,
    );
    assert.equal(
      canCoalesceGitRefresh({
        bypassCoalesce: false,
        inFlightKey: "s1\0/repo\0working\0",
        reqKey: "s1\0/repo\0working\0",
        wantPatch: false,
        inFlightIncludePatch: true,
      }),
      true,
    );
    assert.equal(
      canCoalesceGitRefresh({
        bypassCoalesce: false,
        inFlightKey: "s1\0/repo\0working\0",
        reqKey: "s1\0/repo\0working\0",
        wantPatch: true,
        inFlightIncludePatch: true,
      }),
      true,
    );
    assert.equal(
      canCoalesceGitRefresh({
        bypassCoalesce: true,
        inFlightKey: "s1\0/repo\0working\0",
        reqKey: "s1\0/repo\0working\0",
        wantPatch: false,
        inFlightIncludePatch: true,
      }),
      false,
    );
  });

  it("detects when a gitDiffData entry needs on-open patch upgrade", () => {
    assert.equal(needsDiffPatchUpgrade({ isGitRepo: true, patchesLoaded: false }), true);
    assert.equal(needsDiffPatchUpgrade({ isGitRepo: true, patchesLoaded: true }), false);
    assert.equal(needsDiffPatchUpgrade({ isGitRepo: false, patchesLoaded: false }), false);
    assert.equal(needsDiffPatchUpgrade({ isGitRepo: undefined, patchesLoaded: false }), false);
  });

  it("wires includePatch, SWR gitDiffPatchesLoaded tagging, and ChangesTab on-open upgrade", async () => {
    const gitClientSrc = await readFile(join(REPO_ROOT, "src/git-client.ts"), "utf8");
    assert.match(gitClientSrc, /includePatch\?:\s*boolean/);

    const reviewStoreSrc = await readFile(join(REPO_ROOT, "src/review-store.ts"), "utf8");
    assert.match(reviewStoreSrc, /export const gitDiffPatchesLoaded = signal<boolean>\(false\)/);
    assert.match(reviewStoreSrc, /gitDiffPatchesLoaded\?:\s*boolean/);
    assert.match(reviewStoreSrc, /shouldRequestDiffPatch\(/);
    assert.match(reviewStoreSrc, /canCoalesceGitRefresh\(/);
    assert.match(reviewStoreSrc, /includePatch:\s*ctx\.includePatch/);

    const changesSrc = await readFile(join(REPO_ROOT, "src/components/review/ChangesTab.tsx"), "utf8");
    assert.match(changesSrc, /gitDiffPatchesLoaded/);
    assert.match(changesSrc, /needsDiffPatchUpgrade\(/);
    assert.match(changesSrc, /patchText:\s*f\.patch \?\? ""/);
  });
});

describe("Effective diff layout gating & ChangesTab session form reset", () => {
  it("allows split diff only for wide non-compact regular drawers and falls back to unified otherwise", () => {
    assert.deepEqual(
      resolveEffectiveDiffLayout({ requested: "split", isRegular: true, reviewWidth: 500, compact: false }),
      { canSplitDiff: true, layout: "split" },
    );
    assert.deepEqual(
      resolveEffectiveDiffLayout({ requested: "unified", isRegular: true, reviewWidth: 640 }),
      { canSplitDiff: true, layout: "unified" },
    );
    // Narrowed docked drawer below 500px
    assert.deepEqual(
      resolveEffectiveDiffLayout({ requested: "split", isRegular: true, reviewWidth: 499, compact: false }),
      { canSplitDiff: false, layout: "unified" },
    );
    assert.deepEqual(
      resolveEffectiveDiffLayout({ requested: "split", isRegular: true, reviewWidth: 400 }),
      { canSplitDiff: false, layout: "unified" },
    );
    // Medium 400px overlay ModalDrawer passes compact=true even if persisted reviewWidth >= 500
    assert.deepEqual(
      resolveEffectiveDiffLayout({ requested: "split", isRegular: true, reviewWidth: 640, compact: true }),
      { canSplitDiff: false, layout: "unified" },
    );
    // Compact viewport
    assert.deepEqual(
      resolveEffectiveDiffLayout({ requested: "split", isRegular: false, reviewWidth: 640, compact: false }),
      { canSplitDiff: false, layout: "unified" },
    );
    // Non-finite or non-positive widths
    assert.deepEqual(
      resolveEffectiveDiffLayout({ requested: "split", isRegular: true, reviewWidth: Number.NaN }),
      { canSplitDiff: false, layout: "unified" },
    );
    assert.deepEqual(
      resolveEffectiveDiffLayout({ requested: "split", isRegular: true, reviewWidth: 0 }),
      { canSplitDiff: false, layout: "unified" },
    );
  });

  it("wires compact prop from Inspector, shared effective layout in ChangesTab, and session-only Git form reset", async () => {
    const inspectorSrc = await readFile(join(REPO_ROOT, "src/components/Inspector.tsx"), "utf8");
    assert.match(inspectorSrc, /<ChangesTab\s+compact=\{props\.compact\}\s*\/>/);

    const changesSrc = await readFile(join(REPO_ROOT, "src/components/review/ChangesTab.tsx"), "utf8");
    assert.match(changesSrc, /resolveEffectiveDiffLayout\(/);
    assert.match(changesSrc, /compact:\s*props\.compact/);
    assert.match(changesSrc, /layout=\{effectiveDiffLayout\(\)\.layout\}/);
    assert.doesNotMatch(changesSrc, /layout=\{isRegular\(\)\s*\?\s*diffLayoutMode\(\)\s*:\s*"unified"\}/);

    const sessionResetMatch = changesSrc.match(/effect\(\(\)\s*=>\s*\{\s*activeSessionId\(\);([\s\S]*?)\}\);/);
    assert.ok(sessionResetMatch, "ChangesTab.tsx should have a dedicated session-only reset effect");
    const resetBody = sessionResetMatch[1];
    assert.doesNotMatch(resetBody, /selectedDiffPath\(|selectedCommitHash\(|selectedCheckpointId\(|changesSourceMode\(/);
    for (const resetCall of [
      'commitMsg.set("")',
      "prFormOpen.set(false)",
      'prTitle.set("")',
      'prBody.set("")',
      'prBase.set("")',
      "prDraft.set(false)",
      "newBranchOpen.set(false)",
      'newBranchName.set("")',
    ]) {
      assert.ok(resetBody.includes(resetCall), `session reset effect should include ${resetCall}`);
    }
  });

  it("memoizes fileList, activeFile, selectedStageSet, and hunkCount with computed in ChangesTab", async () => {
    const changesSrc = await readFile(join(REPO_ROOT, "src/components/review/ChangesTab.tsx"), "utf8");
    assert.match(changesSrc, /import\s*\{[^}]*\bcomputed\b[^}]*\}\s*from\s*"nsh"/);
    assert.match(changesSrc, /const\s+fileList\s*=\s*computed\(\s*\(\)\s*=>/);
    assert.match(changesSrc, /const\s+activeFile\s*=\s*computed\(\s*\(\)\s*=>/);
    assert.match(changesSrc, /const\s+selectedStageSet\s*=\s*computed\(\s*\(\)\s*=>\s*new Set\(selectedStagePaths\(\)\)\s*\)/);
    assert.match(changesSrc, /const\s+hunkCount\s*=\s*computed\(\s*\(\)\s*=>/);
    assert.match(changesSrc, /selectedStageSet\(\)\.has\(file\(\)\.path\)/);
    assert.doesNotMatch(changesSrc, /selectedStagePaths\(\)\.includes\(file\(\)\.path\)/);
  });
});
