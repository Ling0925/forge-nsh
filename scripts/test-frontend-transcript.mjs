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
    assert.equal(matches[0].matchedStepIds, undefined);
    assert.equal(matches[0].matchedCallIds, undefined);
    assert.equal(matches[1].entryId, "trace:r1");
    assert.equal(matches[1].matchCount, 2);
    assert.deepEqual(matches[1].matchedStepIds, ["r1", "t1"]);
    assert.deepEqual(matches[1].matchedCallIds, ["c1"]);
    assert.equal(matches[2].entryId, "assistant:2");
    assert.equal(matches[2].matchCount, 2);
    assert.ok(matches[2].preview.includes("RetryPolicy"));

    assert.deepEqual(mod.findTranscriptMatches(entries, "   "), []);
    assert.deepEqual(mod.findTranscriptMatches(entries, "nonexistent-needle"), []);
  });

  it("identifies only matching reasoning steps and tool calls inside collapsed disclosures", async () => {
    const mod = await import("../src/transcript-actions.ts");

    const entries = [
      {
        id: "r-standalone",
        kind: "single",
        item: { id: "r-standalone", kind: "reasoning", text: "Standalone timeout analysis", charCount: 27 },
      },
      {
        id: "trace:mix",
        kind: "trace",
        steps: [
          { id: "r-miss", kind: "reasoning", text: "Unrelated thoughts", charCount: 18 },
          {
            id: "t-multi",
            kind: "tool_group",
            calls: [
              {
                id: "c-miss",
                name: "read_file",
                label: "读取文件",
                icon: "file",
                category: "read",
                summary: "README.md",
                output: "hello world",
                status: "done",
              },
              {
                id: "c-hit",
                name: "run_command",
                label: "执行命令",
                icon: "terminal",
                category: "command",
                summary: "npm test",
                command: "npm test",
                commandResult: { stdout: "", stderr: "ECONNRESET timeout error", exitCode: 1, signal: null },
                status: "error",
              },
            ],
          },
        ],
      },
    ];

    const timeoutMatches = mod.findTranscriptMatches(entries, "timeout");
    assert.equal(timeoutMatches.length, 2);
    assert.deepEqual(timeoutMatches[0].matchedStepIds, ["r-standalone"]);
    assert.equal(timeoutMatches[0].matchedCallIds, undefined);
    assert.deepEqual(timeoutMatches[1].matchedStepIds, ["t-multi"]);
    assert.deepEqual(timeoutMatches[1].matchedCallIds, ["c-hit"]);

    const econnMatches = mod.findTranscriptMatches(entries, "ECONNRESET");
    assert.equal(econnMatches.length, 1);
    assert.equal(econnMatches[0].entryId, "trace:mix");
    assert.deepEqual(econnMatches[0].matchedStepIds, ["t-multi"]);
    assert.deepEqual(econnMatches[0].matchedCallIds, ["c-hit"]);
    assert.ok(econnMatches[0].preview.includes("ECONNRESET"));
  });

  it("formats search status distinctly for empty query, zero matches, and active hits", async () => {
    const mod = await import("../src/transcript-actions.ts");

    assert.equal(mod.formatTranscriptSearchStatus("", 0, 0), "");
    assert.equal(mod.formatTranscriptSearchStatus("   ", 0, 0), "");
    assert.equal(mod.formatTranscriptSearchStatus("missing", 0, 0), "无匹配");
    assert.equal(mod.formatTranscriptSearchStatus("hit", 0, 3), "1/3");
    assert.equal(mod.formatTranscriptSearchStatus("hit", 2, 3), "3/3");
    assert.equal(mod.formatTranscriptSearchStatus("hit", 9, 3), "3/3");
    assert.equal(mod.formatTranscriptSearchStatus("hit", -1, 3), "1/3");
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

  it("wires clickable tool file paths, failed-command terminal repro, and lazy argument pretty-printing in ToolActivity.tsx", async () => {
    const src = await readFile(join(REPO_ROOT, "src/components/transcript/ToolActivity.tsx"), "utf8");

    assert.match(src, /extractToolFileTarget/);
    assert.match(src, /openWorkspaceFileAtLine/);
    assert.match(src, /isFailedCommandTool/);
    assert.match(src, /label="在终端复现"/);
    assert.match(src, /accessibilityLabel=\{ARIA_LABELS\.reproCommandInTerminal\}/);
    assert.match(src, /runCommandInSplitTerminal/);
    assert.match(src, /minHeight:\s*rowMinHeight\(\)/);
    assert.match(src, /formatToolArgumentsPretty/);
    assert.match(src, /expanded\(\)\s*\?\s*formatToolArgumentsPretty\(props\.call\)\s*:\s*undefined/);
    assert.match(src, /<If when=\{expanded\(\) && showGenericInput\(\)\}>/);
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

    // Floating jump control mounts as absolute overlay inside root container, not a 48px flex sibling.
    assert.doesNotMatch(src, /class="relative h-12 shrink-0 bg-background"/);
    assert.match(src, /class="pointer-events-none absolute inset-x-0 bottom-3 z-10 items-center"/);
    assert.match(src, /pointer-events-auto/);

    // Search bar displays preview, separates empty/zero-match counts, surfaces hasMore, and restores composer focus on close.
    assert.match(src, /formatTranscriptSearchStatus/);
    assert.match(src, /activeSearchMatch\(\)!\.preview/);
    assert.match(src, /仅搜索已加载消息/);
    assert.match(src, /label=\{isLoadingEarlierSession\(activeSessionId\(\)\) \? "正在加载…" : "加载更早消息"\}/);
    assert.match(src, /const closeSearch = \(\) => \{\s*transcriptSearchOpen\.set\(false\);\s*focusComposer\(\);\s*\};/);
    assert.match(src, /activeSearchMatch=\{isSearchActive\(\) \? activeSearchMatch\(\) : undefined\}/);
  });

  it("wires forceOpen disclosure targeting and 240px Scroll bounds on tool evidence blocks", async () => {
    const [messageRowsSrc, toolActivitySrc] = await Promise.all([
      readFile(join(REPO_ROOT, "src/components/transcript/MessageRows.tsx"), "utf8"),
      readFile(join(REPO_ROOT, "src/components/transcript/ToolActivity.tsx"), "utf8"),
    ]);

    assert.match(messageRowsSrc, /forceOpen\?: boolean/);
    assert.match(messageRowsSrc, /const isOpen = \(\) => open\(\) \|\| props\.forceOpen === true;/);

    assert.match(toolActivitySrc, /import \{[^}]*\bScroll\b[^}]*\} from "nsh"/);
    assert.match(toolActivitySrc, /forceOpen\?: boolean/);
    assert.match(toolActivitySrc, /matchedCallIds\?: readonly string\[\]/);
    assert.match(toolActivitySrc, /const expanded = \(\) => manualExpanded\(\) \|\| props\.forceOpen === true;/);
    assert.match(toolActivitySrc, /const isGroupOpen = \(\) => groupOpen\(\) \|\| props\.forceOpen === true;/);

    const boundedScrollMatches = toolActivitySrc.match(/<Scroll style=\{\{ maxHeight: 240 \}\}/g) ?? [];
    assert.equal(
      boundedScrollMatches.length,
      5,
      "Expected 5 bounded 240px Scroll blocks in ToolActivity.tsx (FileChangeEvidence, stdout, stderr, generic input, generic output)",
    );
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

describe("transcript.ts: single-pass parsing, lazy pretty-printing, LRU caching & linear coalescing", () => {
  it("parses each uncached tool call argument at most once, skips eager JSON.stringify, and caches >16KB payloads via LRU", async () => {
    const transcript = await import("../src/transcript.ts");
    const uniqueSuffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const largeContent = `// ${uniqueSuffix}\n` + "export const value = 'payload-line-1234567890';\n".repeat(450);
    assert.ok(largeContent.length > 16_384, "fixture payload must exceed 16,384 chars");

    const writeArgs = JSON.stringify({
      path: `src/deep/nested/folder/large-module-${uniqueSuffix}.ts`,
      content: largeContent,
    });
    const cmdArgs = JSON.stringify({
      argv: ["curl", "--api-key", "sk-secret123456789", `https://example.com/${uniqueSuffix}`],
      cwd: "/workspace/demo",
    });
    const readArgs = JSON.stringify({
      file_path: `src/components/deep/very/long/path/EditorView-${uniqueSuffix}.tsx`,
      start_line: 88,
    });

    const snapshot = {
      version: 1,
      id: `sess-perf-${uniqueSuffix}`,
      title: "Perf test",
      workspace: "/workspace/demo",
      model: "test-model",
      createdAt: "2026-12-10T00:00:00.000Z",
      updatedAt: "2026-12-10T00:01:00.000Z",
      status: "completed",
      messages: [
        { role: "user", content: "Run tools" },
        {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "c-write", type: "function", function: { name: "write_file", arguments: writeArgs } },
            { id: "c-cmd", type: "function", function: { name: "run_command", arguments: cmdArgs } },
            { id: "c-read", type: "function", function: { name: "read_file", arguments: readArgs } },
          ],
        },
        { role: "tool", tool_call_id: "c-write", content: "ok" },
        { role: "tool", tool_call_id: "c-cmd", content: "plain output" },
        { role: "tool", tool_call_id: "c-read", content: "file text" },
      ],
      events: [],
    };

    const origParse = JSON.parse;
    const origStringify = JSON.stringify;
    let parseCount = 0;
    let prettyStringifyCount = 0;

    JSON.parse = function patchedParse(...args) {
      parseCount += 1;
      return origParse.apply(this, args);
    };
    JSON.stringify = function patchedStringify(value, replacer, space) {
      if (space !== undefined) prettyStringifyCount += 1;
      return origStringify.call(this, value, replacer, space);
    };

    let items;
    try {
      items = transcript.buildTranscriptItems(snapshot);
      // 3 tool call argument parses + 1 parseCommandResult("plain output") = 4 max;
      // specifically each tool call's arguments are parsed once, never 2-3x.
      assert.equal(parseCount, 4);
      assert.equal(prettyStringifyCount, 0, "buildTranscriptItems must not eagerly pretty-print collapsed tool arguments");

      // Second pass over the same snapshot (including >16KB writeArgs) must hit LRU cache with 0 JSON.parse calls.
      parseCount = 0;
      prettyStringifyCount = 0;
      const itemsSecond = transcript.buildTranscriptItems(snapshot);
      assert.equal(parseCount, 0, "LRU cache must cache >16KB tool payloads and command results");
      assert.equal(prettyStringifyCount, 0);
      assert.deepEqual(itemsSecond, items);
    } finally {
      JSON.parse = origParse;
      JSON.stringify = origStringify;
    }

    const group = items.find((item) => item.kind === "tool_group");
    assert.ok(group);
    assert.equal(group.calls.length, 3);
    for (const call of group.calls) {
      assert.equal(call.argumentsPretty, undefined);
      assert.equal(typeof call.argumentsRaw, "string");
    }

    // Lazily formatting on expansion produces identical 4,000-char clamped pretty JSON
    const writeCall = group.calls[0];
    const lazyPretty = transcript.formatToolArgumentsPretty(writeCall);
    const eagerPretty = transcript.summarizeToolArguments("write_file", writeArgs).pretty;
    assert.equal(lazyPretty, eagerPretty);
    assert.ok(lazyPretty && lazyPretty.endsWith("\n…") && lazyPretty.length === 4002);
  });

  it("preserves exact item IDs, summaries, redacted commands, edge-case payloads, dispatchCards ordering, and coalesced group boundaries", async () => {
    const transcript = await import("../src/transcript.ts");
    const snapshot = {
      version: 1,
      id: "sess-equiv",
      title: "Equivalence",
      workspace: "/workspace/demo",
      model: "test-model",
      createdAt: "2026-12-10T00:00:00.000Z",
      updatedAt: "2026-12-10T00:05:00.000Z",
      status: "completed",
      messages: [
        { role: "user", content: "Inspect and dispatch" },
        // Step 1: consecutive tool-only step with malformed JSON, non-object JSON, empty object, and redacted command
        {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "c1", type: "function", function: { name: "custom_tool", arguments: "{bad-json" } },
            { id: "c2", type: "function", function: { name: "custom_tool", arguments: '"raw-string-arg"' } },
            { id: "c3", type: "function", function: { name: "custom_tool", arguments: "{}" } },
            {
              id: "c4",
              type: "function",
              function: {
                name: "run_command",
                arguments: JSON.stringify({
                  argv: ["curl", "-H", "Bearer supersecret", "--token", "tok_value", "https://user:pass@api.example.com"],
                  cwd: "/workspace/demo",
                }),
              },
            },
          ],
        },
        { role: "tool", tool_call_id: "c1", content: "err" },
        { role: "tool", tool_call_id: "c2", content: "ok" },
        { role: "tool", tool_call_id: "c3", content: "ok" },
        { role: "tool", tool_call_id: "c4", content: JSON.stringify({ stdout: "done", stderr: "", exit_code: 0, duration_ms: 50 }) },
        // Step 2: consecutive tool-only step -> coalesces into Step 1's tool_group
        {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "c5", type: "function", function: { name: "read_file", arguments: JSON.stringify({ path: "src/transcript.ts", start_line: 12 }) } },
          ],
        },
        { role: "tool", tool_call_id: "c5", content: "source" },
        // Orphan tool output immediately following tool_group -> coalesces into same tool_group
        { role: "tool", tool_call_id: "orphan-call-999", content: "orphan output" },
        // Step 3: bot_dispatch producing a dispatchCard -> breaks coalescing and emits dispatchCard right after its tool_group
        {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "c6", type: "function", function: { name: "bot_dispatch", arguments: JSON.stringify({ task: "run subagent" }) } },
          ],
        },
        {
          role: "tool",
          tool_call_id: "c6",
          content: JSON.stringify({ sessionId: "child-1", title: "Subagent", action: "created" }),
        },
        // Step 4: tool-only step after dispatchCard -> starts a new tool_group
        {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "c7", type: "function", function: { name: "read_file", arguments: JSON.stringify({ file_path: "package.json" }) } },
          ],
        },
        { role: "tool", tool_call_id: "c7", content: "{}" },
        { role: "assistant", content: "All done." },
      ],
      events: [],
    };

    const snapshotBefore = JSON.stringify(snapshot);
    const items = transcript.buildTranscriptItems(snapshot);
    assert.equal(JSON.stringify(snapshot), snapshotBefore, "buildTranscriptItems must not mutate input snapshot");

    assert.deepEqual(
      items.map((item) => ({ id: item.id, kind: item.kind })),
      [
        { id: "sess-equiv:user-0", kind: "user" },
        { id: "sess-equiv:tools-1", kind: "tool_group" },
        { id: "sess-equiv:tools-9", kind: "tool_group" },
        { id: "dispatch:c6", kind: "bot_dispatch" },
        { id: "sess-equiv:tools-11", kind: "tool_group" },
        { id: "sess-equiv:assistant-13", kind: "assistant" },
        { id: "sess-equiv:turn-divider-0", kind: "turn_divider" },
      ],
    );

    const firstGroup = items[1];
    assert.equal(firstGroup.kind, "tool_group");
    assert.deepEqual(
      firstGroup.calls.map((c) => c.id),
      ["c1", "c2", "c3", "c4", "c5", "orphan-call-999"],
    );

    // Malformed JSON
    assert.equal(firstGroup.calls[0].summary, "{bad-json");
    assert.equal(transcript.formatToolArgumentsPretty(firstGroup.calls[0]), "{bad-json");

    // Non-object JSON
    assert.equal(firstGroup.calls[1].summary, "raw-string-arg");
    assert.equal(transcript.formatToolArgumentsPretty(firstGroup.calls[1]), '"raw-string-arg"');

    // Empty object {} has no pretty arguments
    assert.equal(firstGroup.calls[2].summary, "");
    assert.equal(firstGroup.calls[2].argumentsRaw, undefined);
    assert.equal(transcript.formatToolArgumentsPretty(firstGroup.calls[2]), undefined);

    // Command redaction
    assert.equal(firstGroup.calls[3].cwd, "/workspace/demo");
    assert.ok(firstGroup.calls[3].command.includes("Bearer [REDACTED]"));
    assert.ok(firstGroup.calls[3].command.includes("--token [REDACTED]"));
    assert.ok(firstGroup.calls[3].command.includes("https://[REDACTED]@api.example.com"));
    assert.ok(!firstGroup.calls[3].command.includes("supersecret"));
    assert.ok(!firstGroup.calls[3].command.includes("tok_value"));
    assert.ok(!firstGroup.calls[3].command.includes("user:pass"));

    // Public helpers remain unchanged for external callers
    assert.deepEqual(
      transcript.extractToolActivity({ id: "x", type: "function", function: { name: "read_file", arguments: '{"path":"src/store.ts"}' } }),
      { name: "read_file", target: "src/store.ts" },
    );
    assert.deepEqual(
      transcript.extractCommandActivity({
        id: "x",
        type: "function",
        function: { name: "run_command", arguments: '{"argv":["echo","--token","abc"],"cwd":"/tmp"}' },
      }),
      { command: "echo --token [REDACTED]", cwd: "/tmp" },
    );
    assert.deepEqual(
      transcript.summarizeToolArguments("custom_tool", "{}"),
      { summary: "" },
    );
  });

  it("resolves uncompacted file paths and line numbers via extractToolFileTarget without eager argumentsPretty", async () => {
    const transcript = await import("../src/transcript.ts");
    const actions = await import("../src/transcript-actions.ts");
    const deepPath = "src/components/very/deeply/nested/workspace/directory/ToolActivityPanel.tsx";

    const items = transcript.buildTranscriptItems({
      version: 1,
      id: "sess-file-target",
      title: "File target",
      workspace: "/workspace/demo",
      model: "test-model",
      createdAt: "2026-12-10T00:00:00.000Z",
      updatedAt: "2026-12-10T00:00:05.000Z",
      status: "completed",
      messages: [
        { role: "user", content: "Read file" },
        {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "c-read-deep",
              type: "function",
              function: {
                name: "read_file",
                arguments: JSON.stringify({ file_path: deepPath, start_line: 274 }),
              },
            },
          ],
        },
        { role: "tool", tool_call_id: "c-read-deep", content: "line 274" },
      ],
      events: [],
    });

    const group = items.find((item) => item.kind === "tool_group");
    assert.ok(group);
    const call = group.calls[0];
    assert.equal(call.argumentsPretty, undefined, "ToolRow collapsed state should not require eager argumentsPretty");
    assert.notEqual(call.summary, deepPath, "summary is compacted for long paths");

    const origParse = JSON.parse;
    let parseCount = 0;
    JSON.parse = function patchedParse(...args) {
      parseCount += 1;
      return origParse.apply(this, args);
    };
    try {
      assert.deepEqual(actions.extractToolFileTarget(call), {
        path: deepPath,
        line: 274,
        openTab: "files",
      });
      assert.equal(parseCount, 0, "extractToolFileTarget should reuse pre-extracted fileTargetArgs without re-parsing");
    } finally {
      JSON.parse = origParse;
    }
  });
});
