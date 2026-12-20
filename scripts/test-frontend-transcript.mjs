import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.includes("/src/") &&
      specifier.startsWith(".") &&
      !specifier.endsWith(".ts") &&
      !specifier.endsWith(".tsx") &&
      !specifier.endsWith(".js") &&
      !specifier.endsWith(".mjs")
    ) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

describe("transcript-actions.ts: pure-TS module boundary", () => {
  it("contains zero nsh imports and uses Node 22 erasable TypeScript syntax", async () => {
    const src = await readFile(join(REPO_ROOT, "src/transcript-actions.ts"), "utf8");
    assert.doesNotMatch(src, /from\s+["']nsh(?:\/[^"']*)?["']/);
    assert.doesNotMatch(src, /\benum\s+[A-Za-z]/);
    assert.doesNotMatch(src, /\bnamespace\s+[A-Za-z]/);
  });
});

describe("transcript-actions.ts: link target classification & file:line parsing", () => {
  it("classifies external URLs and document anchors accurately", async () => {
    const mod = await import("../src/transcript-actions.ts");

    assert.deepEqual(mod.classifyLinkTarget("https://example.com/docs?q=1#top"), {
      kind: "external",
      url: "https://example.com/docs?q=1#top",
    });
    assert.deepEqual(mod.classifyLinkTarget("  http://127.0.0.1:21911/api  "), {
      kind: "external",
      url: "http://127.0.0.1:21911/api",
    });
    assert.deepEqual(mod.classifyLinkTarget("mailto:dev@example.com"), {
      kind: "external",
      url: "mailto:dev@example.com",
    });
    assert.deepEqual(mod.classifyLinkTarget("#architecture-overview"), {
      kind: "anchor",
      anchor: "architecture-overview",
    });
  });

  it("parses workspace file paths with optional @ prefix, ./ prefix, file:// URI, line, range, and column", async () => {
    const mod = await import("../src/transcript-actions.ts");

    assert.deepEqual(mod.classifyLinkTarget("src/store.ts:42"), {
      kind: "file",
      path: "src/store.ts",
      line: 42,
    });
    assert.deepEqual(mod.classifyLinkTarget("src/store.ts:42:10"), {
      kind: "file",
      path: "src/store.ts",
      line: 42,
      column: 10,
    });
    assert.deepEqual(mod.classifyLinkTarget("@src/api/client.ts:12"), {
      kind: "file",
      path: "src/api/client.ts",
      line: 12,
    });
    assert.deepEqual(mod.classifyLinkTarget("@src/api/client.ts:L12-L24"), {
      kind: "file",
      path: "src/api/client.ts",
      line: 12,
      endLine: 24,
    });
    assert.deepEqual(mod.classifyLinkTarget("src/components/Transcript.tsx#L88-L102"), {
      kind: "file",
      path: "src/components/Transcript.tsx",
      line: 88,
      endLine: 102,
    });
    assert.deepEqual(mod.classifyLinkTarget("./src/review-store.ts"), {
      kind: "file",
      path: "src/review-store.ts",
    });
    assert.deepEqual(mod.classifyLinkTarget("file:///workspace/src/store.ts:15"), {
      kind: "file",
      path: "/workspace/src/store.ts",
      line: 15,
    });
    assert.deepEqual(mod.classifyLinkTarget("App.tsx:10"), {
      kind: "file",
      path: "App.tsx",
      line: 10,
    });
    assert.deepEqual(mod.classifyLinkTarget("package.json"), {
      kind: "file",
      path: "package.json",
    });
    assert.deepEqual(mod.classifyLinkTarget("Makefile"), {
      kind: "file",
      path: "Makefile",
    });
  });

  it("rejects empty, unsafe scheme, truncated, or non-path targets as unknown", async () => {
    const mod = await import("../src/transcript-actions.ts");

    for (const bad of [
      "",
      "   ",
      "#",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "just-a-word",
      "foo:bar",
      "…/client.ts",
    ]) {
      const result = mod.classifyLinkTarget(bad);
      assert.equal(result.kind, "unknown", `Expected "${bad}" to classify as unknown, got ${JSON.stringify(result)}`);
    }
  });

  it("validates external URLs with parseSafeHttpUrl allowing only http: and https:", async () => {
    const mod = await import("../src/transcript-actions.ts");

    assert.equal(
      mod.parseSafeHttpUrl("https://example.com/docs?q=1#top"),
      "https://example.com/docs?q=1#top",
    );
    assert.equal(
      mod.parseSafeHttpUrl("  http://127.0.0.1:21911/api  "),
      "http://127.0.0.1:21911/api",
    );
    assert.equal(
      mod.parseSafeHttpUrl("HTTPS://Example.COM/path"),
      "https://example.com/path",
    );

    for (const bad of [
      undefined,
      "",
      "   ",
      "not a url",
      "https://",
      "http://[::1",
      "javascript:alert(1)",
      "JAVASCRIPT:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "file:///etc/passwd",
      "mailto:dev@example.com",
      "ftp://example.com/archive.tar.gz",
      "custom+scheme://open/something",
    ]) {
      assert.equal(
        mod.parseSafeHttpUrl(bad),
        undefined,
        `Expected ${JSON.stringify(bad)} to be rejected by parseSafeHttpUrl`,
      );
    }
  });
});

describe("transcript-actions.ts: shell detection, command normalization & quote formatting", () => {
  it("detects runnable shell languages and shell fenced blocks in markdown", async () => {
    const mod = await import("../src/transcript-actions.ts");

    for (const lang of ["sh", "bash", "zsh", "shell", "BASH", "sh title=test", "shellscript"]) {
      assert.equal(mod.isRunnableShellLanguage(lang), true, `Expected ${lang} to be runnable`);
    }
    for (const lang of ["ts", "tsx", "javascript", "python", "json", "rust", "markdown", "", undefined]) {
      assert.equal(mod.isRunnableShellLanguage(lang), false, `Expected ${String(lang)} not to be runnable`);
    }

    assert.equal(mod.hasRunnableShellBlock("```ts\nconst x = 1;\n```"), false);
    assert.equal(mod.hasRunnableShellBlock("Run this:\n```bash\nnpm test\n```"), true);
    assert.equal(mod.hasRunnableShellBlock("~~~zsh\ngit status\n~~~"), true);
    assert.equal(mod.hasRunnableShellBlock("No code blocks here."), false);
  });

  it("normalizes shell commands and formats code/selection quotes safely", async () => {
    const mod = await import("../src/transcript-actions.ts");

    assert.equal(mod.normalizeRunnableCommand("\n$ npm run check\n$ npm test\n"), "npm run check\nnpm test");
    assert.equal(mod.normalizeRunnableCommand("  git status --short  "), "git status --short");

    assert.equal(mod.formatCodeLanguageLabel("ts"), "TypeScript");
    assert.equal(mod.formatCodeLanguageLabel("bash"), "Bash");
    assert.equal(mod.formatCodeLanguageLabel(""), "代码");
    assert.equal(mod.formatCodeLanguageLabel(undefined), "代码");

    assert.equal(mod.formatCodeQuote("const a = 1;\n\n", "ts"), "```ts\nconst a = 1;\n```\n");
    assert.equal(mod.formatCodeQuote("```nested```\ncode", "md"), "````md\n```nested```\ncode\n````\n");
    assert.equal(mod.formatCodeQuote("   \n  ", "ts"), "");

    assert.equal(
      mod.formatSelectionQuote("First line\n\nSecond line"),
      "> First line\n>\n> Second line\n\n",
    );
    assert.equal(mod.formatSelectionQuote("   "), "");
  });
});

describe("transcript-actions.ts: tool file extraction & failed command detection", () => {
  it("extracts full file paths and line numbers from tool calls and prefers ChangesTab when diffs exist", async () => {
    const mod = await import("../src/transcript-actions.ts");

    assert.deepEqual(
      mod.extractToolFileTarget({
        name: "edit_file",
        summary: "…/client.ts",
        argumentsPretty: JSON.stringify({ path: "src/api/client.ts" }),
        changes: [{ path: "src/api/client.ts", kind: "modified", added: 3, removed: 1 }],
      }),
      { path: "src/api/client.ts", openTab: "changes" },
    );

    assert.deepEqual(
      mod.extractToolFileTarget({
        name: "read_file",
        summary: "…/Transcript.tsx",
        argumentsPretty: JSON.stringify({ file_path: "src/components/Transcript.tsx", start_line: 42 }),
      }),
      { path: "src/components/Transcript.tsx", line: 42, openTab: "files" },
    );

    assert.deepEqual(
      mod.extractToolFileTarget({
        name: "write_file",
        summary: "src/new-helper.ts",
      }),
      { path: "src/new-helper.ts", openTab: "files" },
    );

    assert.equal(
      mod.extractToolFileTarget({
        name: "read_file",
        summary: "…/truncated-only.ts",
      }),
      undefined,
    );

    assert.equal(
      mod.extractToolFileTarget({
        name: "run_command",
        summary: "npm test",
      }),
      undefined,
    );
  });

  it("identifies reproducible failed command tool executions", async () => {
    const mod = await import("../src/transcript-actions.ts");

    assert.equal(
      mod.isFailedCommandTool({
        status: "error",
        command: "npm test",
        commandResult: { stdout: "", stderr: "AssertionError", exitCode: 1, signal: null },
      }),
      true,
    );
    assert.equal(
      mod.isFailedCommandTool({
        status: "done",
        command: "npm run build",
        commandResult: { stdout: "", stderr: "", exitCode: 2, signal: null },
      }),
      true,
    );
    assert.equal(
      mod.isFailedCommandTool({
        status: "done",
        command: "sleep 99",
        commandResult: { stdout: "", stderr: "", exitCode: null, signal: "SIGTERM", timedOut: true },
      }),
      true,
    );
    assert.equal(
      mod.isFailedCommandTool({
        status: "done",
        command: "npm test",
        commandResult: { stdout: "ok", stderr: "", exitCode: 0, signal: null },
      }),
      false,
    );
    assert.equal(
      mod.isFailedCommandTool({
        status: "error",
        command: "   ",
      }),
      false,
    );
  });
});

describe("transcript-actions.ts: in-transcript search matching & index stepping", () => {
  it("matches user, assistant, reasoning, tool_group, and trace entries case-insensitively", async () => {
    const mod = await import("../src/transcript-actions.ts");

    const entries = [
      {
        id: "user:0",
        kind: "single",
        item: { id: "user:0", kind: "user", text: "Fix RetryPolicy in src/api/client.ts" },
      },
      {
        id: "trace:r1",
        kind: "trace",
        steps: [
          { id: "r1", kind: "reasoning", text: "Inspecting retryPolicy backoff loop", charCount: 35 },
          {
            id: "t1",
            kind: "tool_group",
            calls: [
              {
                id: "c1",
                name: "read_file",
                label: "读取文件",
                icon: "file",
                category: "read",
                summary: "src/api/client.ts",
                output: "export class RetryPolicy {}",
                status: "done",
              },
            ],
          },
        ],
      },
      {
        id: "divider:1",
        kind: "single",
        item: { id: "divider:1", kind: "turn_divider", durationMs: 1200 },
      },
      {
        id: "assistant:2",
        kind: "single",
        item: { id: "assistant:2", kind: "assistant", text: "Updated RetryPolicy and verified retryPolicy tests." },
      },
    ];

    const matches = mod.findTranscriptMatches(entries, "retrypolicy");
    assert.equal(matches.length, 3);
    assert.equal(matches[0].entryId, "user:0");
    assert.equal(matches[0].matchCount, 1);
    assert.equal(matches[1].entryId, "trace:r1");
    assert.equal(matches[1].matchCount, 2);
    assert.equal(matches[2].entryId, "assistant:2");
    assert.equal(matches[2].matchCount, 2);
    assert.ok(matches[2].preview.includes("RetryPolicy"));

    assert.deepEqual(mod.findTranscriptMatches(entries, "   "), []);
    assert.deepEqual(mod.findTranscriptMatches(entries, "nonexistent-needle"), []);
  });

  it("wraps search indices cleanly forward and backward", async () => {
    const mod = await import("../src/transcript-actions.ts");

    assert.equal(mod.stepSearchIndex(0, 0, 1), -1);
    assert.equal(mod.stepSearchIndex(0, 3, 1), 1);
    assert.equal(mod.stepSearchIndex(2, 3, 1), 0);
    assert.equal(mod.stepSearchIndex(0, 3, -1), 2);
    assert.equal(mod.stepSearchIndex(1, 3, -1), 0);
    assert.equal(mod.stepSearchIndex(-1, 3, 1), 0);
    assert.equal(mod.stepSearchIndex(-1, 3, -1), 2);
  });

  it("groups history and merges live tail while preserving trace:<firstId> keys and history metadata index", async () => {
    const mod = await import("../src/transcript-actions.ts");
    const history = [
      { id: "s1:user-0", kind: "user", text: "Check build" },
      { id: "s1:r1", kind: "reasoning", text: "Step 1", charCount: 6 },
      {
        id: "s1:t1",
        kind: "tool_group",
        calls: [{ id: "c1", name: "read_file", label: "读取", icon: "file", category: "read", summary: "a.ts", status: "done" }],
      },
    ];
    const liveReasoning = { id: "s1:r2", kind: "reasoning", text: "Step 2", charCount: 6, live: true };
    const liveAssistant = { id: "s1:a1", kind: "assistant", text: "All green", live: true };

    const groupedHistory = mod.groupTranscriptEntries(history);
    const merged = mod.mergeGroupedTranscriptTail(groupedHistory, [liveReasoning, liveAssistant]);
    assert.deepEqual(merged, mod.groupTranscriptEntries([...history, liveReasoning, liveAssistant]));
    assert.equal(merged[0], groupedHistory[0]);
    assert.equal(merged[1].id, "trace:s1:r1");
    assert.equal(merged[1].steps.length, 3);

    const index = mod.buildHistoryMetadataIndex(history);
    assert.equal(index.itemIds.has("s1:t1"), true);
    assert.equal(index.lastUserText, "Check build");
    assert.equal(index.lastReasoning.id, "s1:r1");
    assert.equal(index.lastAssistant, undefined);
  });
});

describe("Track B UI wiring & Design Guardrails (MessageRows, ToolActivity, Transcript)", () => {
  it("wires live Markdown links, localized codeBlockActions, selection quote, and UserMessageRow edit/resend in MessageRows.tsx", async () => {
    const src = await readFile(join(REPO_ROOT, "src/components/transcript/MessageRows.tsx"), "utf8");

    assert.match(src, /onLinkPress=/);
    assert.match(src, /onCodeBlockAction=/);
    assert.match(src, /onSelectionChange=/);
    assert.match(src, /renderCodeBlockAction=/);
    assert.match(src, /id:\s*"copy",\s*label:\s*"复制代码"/);
    assert.match(src, /id:\s*"quote",\s*label:\s*ARIA_LABELS\.codeBlockQuote/);
    assert.match(src, /id:\s*"run",\s*label:\s*ARIA_LABELS\.codeBlockRun/);
    assert.match(src, /label="引用选中"/);
    assert.match(src, /tooltip="编辑重发"/);
    assert.match(src, /accessibilityLabel=\{ARIA_LABELS\.editAndResend\}/);
    assert.match(src, /openWorkspaceFileAtLine/);
    assert.match(src, /insertTextIntoComposer/);
    assert.match(src, /focusComposer\(\)/);
    assert.match(src, /spawnThreadPane/);
    assert.match(src, /parseSafeHttpUrl\(citation\(\)\.url\)/);

    const changesSrc = await readFile(join(REPO_ROOT, "src/components/review/ChangesTab.tsx"), "utf8");
    assert.match(changesSrc, /parseSafeHttpUrl\(existingUrl\)/);
  });

  it("wires clickable tool file paths and failed-command terminal repro in ToolActivity.tsx", async () => {
    const src = await readFile(join(REPO_ROOT, "src/components/transcript/ToolActivity.tsx"), "utf8");

    assert.match(src, /extractToolFileTarget/);
    assert.match(src, /openWorkspaceFileAtLine/);
    assert.match(src, /isFailedCommandTool/);
    assert.match(src, /label="在终端复现"/);
    assert.match(src, /accessibilityLabel=\{ARIA_LABELS\.reproCommandInTerminal\}/);
    assert.match(src, /runCommandInSplitTerminal/);
    assert.match(src, /minHeight:\s*rowMinHeight\(\)/);
  });

  it("wires in-transcript search bar, live 新输出 dock pill, unconfigured CTA, and starter-card focus in Transcript.tsx", async () => {
    const src = await readFile(join(REPO_ROOT, "src/components/Transcript.tsx"), "utf8");

    assert.match(src, /transcriptSearchOpen\(\)/);
    assert.match(src, /findTranscriptMatches/);
    assert.match(src, /stepSearchIndex/);
    assert.match(src, /accessibilityLabel=\{ARIA_LABELS\.transcriptSearch\}/);
    assert.match(src, /accessibilityLabel=\{ARIA_LABELS\.transcriptSearchPrev\}/);
    assert.match(src, /accessibilityLabel=\{ARIA_LABELS\.transcriptSearchNext\}/);
    assert.match(src, /accessibilityLabel=\{ARIA_LABELS\.transcriptSearchClose\}/);
    // Single-Escape inside the focused search input immediately closes the search bar and cleans up on close.
    assert.match(
      src,
      /keymap\.bind\(\s*"escape",\s*closeSearch,\s*\{\s*when:\s*"always",\s*overFocused:\s*true\s*\}\s*\)/,
    );
    assert.match(src, /unbindEscape\(\)/);
    assert.match(src, /新输出/);
    assert.match(src, /!coreSettings\(\)\?\.isConfigured/);
    assert.match(src, /label="先配置模型来源"/);
    assert.match(src, /openSettings\("provider"\)/);
    assert.match(src, /composerText\.set\(card\(\)\.prompt\);\s*focusComposer\(\);/);

    // Deduplicated empty-state hero: no redundant 新建线程 button in EmptyTranscript, and zero createMotion.
    const emptyBlock = src.slice(
      src.indexOf("function EmptyTranscript"),
      src.indexOf("function isDurableEntry"),
    );
    assert.doesNotMatch(emptyBlock, /label=\{isBusy\("create"\) \? "创建中…" : "新建线程"\}/);
    assert.doesNotMatch(emptyBlock, /createMotion/);

    // VAL-PAGINATION-001 hooks remain intact.
    assert.match(src, /computePrependScrollPlan/);
    assert.match(src, /applyReserveSpacerLayout/);
    assert.match(src, /anchorCandidates/);
  });

  it("strictly obeys DESIGN.md monochrome guardrails (zero bare text-primary, zero gradients)", async () => {
    const ownedFiles = [
      "src/transcript-actions.ts",
      "src/components/transcript/MessageRows.tsx",
      "src/components/transcript/ToolActivity.tsx",
      "src/components/Transcript.tsx",
    ];
    for (const rel of ownedFiles) {
      const content = await readFile(join(REPO_ROOT, rel), "utf8");
      assert.doesNotMatch(
        content,
        /\btext-primary(?!-foreground)\b/,
        `${rel} must not use bare text-primary`,
      );
      assert.doesNotMatch(
        content,
        /\bbg-gradient-|linear-gradient|radial-gradient/i,
        `${rel} must not use gradients`,
      );
    }
  });
});
