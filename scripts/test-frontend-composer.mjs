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

const model = await import("../src/composer-model.ts");
const copy = await import("../src/copy.ts");
const keyboardExit = await import("../src/keyboard-exit.ts");
const comboboxModel = await import("../src/ui/combobox-model.ts");
const menuModel = await import("../src/ui/menu-model.ts");

describe("composer-model: inline-argument slash command parser", () => {
  it("parses commands with and without inline arguments cleanly", () => {
    const planWithArg = model.parseSlashCommand("/plan 重构认证模块并补充单测");
    assert.ok(planWithArg);
    assert.equal(planWithArg.cmd, "/plan");
    assert.equal(planWithArg.name, "plan");
    assert.equal(planWithArg.arg, "重构认证模块并补充单测");
    assert.equal(planWithArg.hasTrailingSpace, true);
    assert.equal(planWithArg.spec?.name, "plan");

    const buildMultiline = model.parseSlashCommand("/build 第一行\n第二行");
    assert.ok(buildMultiline);
    assert.equal(buildMultiline.cmd, "/build");
    assert.equal(buildMultiline.arg, "第一行\n第二行");
    assert.equal(buildMultiline.spec?.name, "build");

    const modelCmd = model.parseSlashCommand("  /MODEL   claude-sonnet-4  ");
    assert.ok(modelCmd);
    assert.equal(modelCmd.cmd, "/model");
    assert.equal(modelCmd.arg, "claude-sonnet-4");
    assert.equal(modelCmd.spec?.name, "model");

    const bareClear = model.parseSlashCommand("/clear");
    assert.ok(bareClear);
    assert.equal(bareClear.cmd, "/clear");
    assert.equal(bareClear.arg, "");
    assert.equal(bareClear.hasTrailingSpace, false);
    assert.equal(bareClear.spec?.name, "clear");

    const copyCmd = model.parseSlashCommand("/copy");
    assert.equal(copyCmd?.spec?.name, "copy");

    const findCmd = model.parseSlashCommand("/find 报错日志");
    assert.equal(findCmd?.spec?.name, "find");
    assert.equal(findCmd?.arg, "报错日志");

    const effortCmd = model.parseSlashCommand("/effort high");
    assert.equal(effortCmd?.spec?.name, "effort");
    assert.equal(effortCmd?.arg, "high");

    const permCmd = model.parseSlashCommand("/perm readonly");
    assert.equal(permCmd?.spec?.name, "perm");
    assert.equal(permCmd?.arg, "readonly");
  });

  it("ignores normal messages and Unix file paths starting with /", () => {
    assert.equal(model.parseSlashCommand("hello world"), undefined);
    assert.equal(model.parseSlashCommand("/usr/local/bin/node"), undefined);
    assert.equal(model.parseSlashCommand("/etc/hosts check"), undefined);
    assert.equal(model.parseSlashCommand(""), undefined);
  });

  it("parses unknown slash commands without a spec so submit can block typos", () => {
    const typo = model.parseSlashCommand("/plna refactor");
    assert.ok(typo);
    assert.equal(typo.cmd, "/plna");
    assert.equal(typo.name, "plna");
    assert.equal(typo.arg, "refactor");
    assert.equal(typo.hasTrailingSpace, true);
    assert.equal(typo.spec, undefined);

    const bareUnknown = model.parseSlashCommand("/unknown");
    assert.ok(bareUnknown);
    assert.equal(bareUnknown.cmd, "/unknown");
    assert.equal(bareUnknown.spec, undefined);

    const bareSlash = model.parseSlashCommand("/");
    assert.ok(bareSlash);
    assert.equal(bareSlash.cmd, "/");
    assert.equal(bareSlash.spec, undefined);
  });

  it("returns prefix insertion strings only for argument-accepting slash commands", () => {
    for (const spec of model.SLASH_COMMAND_SPECS) {
      const insertion = model.getSlashCommandInsertion(spec);
      if (spec.acceptsArgs) {
        assert.equal(insertion, `${spec.cmd} `, `Expected "${spec.cmd} " for ${spec.cmd}`);
      } else {
        assert.equal(insertion, undefined, `Expected undefined for bare command ${spec.cmd}`);
      }
    }
  });

  it("filters slash autocomplete matches and hides tray once inline args begin", () => {
    const allMatches = model.matchSlashCommands("/");
    assert.equal(allMatches.length, model.SLASH_COMMAND_SPECS.length);
    for (const cmd of ["/plan", "/build", "/model", "/effort", "/perm", "/clear", "/copy", "/find", "/new", "/compact", "/history"]) {
      assert.ok(allMatches.some((item) => item.cmd === cmd), `Expected ${cmd} in slash catalog`);
    }

    const pMatches = model.matchSlashCommands("/p");
    assert.deepEqual(pMatches.map((m) => m.cmd), ["/plan", "/perm"]);

    // Once space is typed after command, autocomplete tray closes so user can type inline args freely.
    assert.deepEqual(model.matchSlashCommands("/plan "), []);
    assert.deepEqual(model.matchSlashCommands("/plan implement feature"), []);
  });

  it("resolves model queries, effort aliases, and permission aliases", () => {
    const models = [
      "anthropic/claude-sonnet-4",
      "openai/gpt-5.2",
      "google/gemini-2.5-pro",
    ];
    assert.equal(model.resolveModelQuery("openai/gpt-5.2", models), "openai/gpt-5.2");
    assert.equal(model.resolveModelQuery("claude-sonnet-4", models), "anthropic/claude-sonnet-4");
    assert.equal(model.resolveModelQuery("gemini", models), "google/gemini-2.5-pro");
    assert.equal(model.resolveModelQuery("sonnet", models), "anthropic/claude-sonnet-4");
    assert.equal(model.resolveModelQuery("g52", models), "openai/gpt-5.2");
    assert.equal(model.resolveModelQuery("nonexistent-xyz", models), undefined);

    assert.equal(model.parseEffortArg("default"), "default");
    assert.equal(model.parseEffortArg("低"), "low");
    assert.equal(model.parseEffortArg("med"), "medium");
    assert.equal(model.parseEffortArg("HIGH"), "high");
    assert.equal(model.parseEffortArg("极高"), "max");
    assert.equal(model.parseEffortArg("ultra"), undefined);

    assert.equal(model.parsePermissionArg("readonly"), "readonly");
    assert.equal(model.parsePermissionArg("只读"), "readonly");
    assert.equal(model.parsePermissionArg("workspace"), "workspace");
    assert.equal(model.parsePermissionArg("询问"), "workspace");
    assert.equal(model.parsePermissionArg("unrestricted"), "unrestricted");
    assert.equal(model.parsePermissionArg("auto"), "unrestricted");
    assert.equal(model.parsePermissionArg("自动"), "unrestricted");
    assert.equal(model.parsePermissionArg("invalid"), undefined);
  });
});

describe("composer-model: shell-style prompt history recall & captureKeys", () => {
  it("steps through recentPrompts on ArrowUp/ArrowDown and restores draft", () => {
    const recent = ["最新提示", "第二条提示", "最早提示"];

    // Non-empty draft should NOT hijack ArrowUp (preserves multiline caret movement).
    const ignored = model.stepPromptHistory(model.INITIAL_PROMPT_HISTORY_STATE, "up", "正在编辑的草稿", recent);
    assert.equal(ignored.handled, false);

    // Empty draft enters history recall at index 0.
    const up1 = model.stepPromptHistory(model.INITIAL_PROMPT_HISTORY_STATE, "up", "", recent);
    assert.equal(up1.handled, true);
    assert.equal(up1.nextState.index, 0);
    assert.equal(up1.nextText, "最新提示");

    const up2 = model.stepPromptHistory(up1.nextState, "up", up1.nextText, recent);
    assert.equal(up2.handled, true);
    assert.equal(up2.nextState.index, 1);
    assert.equal(up2.nextText, "第二条提示");

    const up3 = model.stepPromptHistory(up2.nextState, "up", up2.nextText, recent);
    assert.equal(up3.handled, true);
    assert.equal(up3.nextState.index, 2);
    assert.equal(up3.nextText, "最早提示");

    // Clamps at oldest entry.
    const up4 = model.stepPromptHistory(up3.nextState, "up", up3.nextText, recent);
    assert.equal(up4.handled, true);
    assert.equal(up4.nextState.index, 2);
    assert.equal(up4.nextText, "最早提示");

    // Step back down to newer prompts and finally restore saved draft.
    const down1 = model.stepPromptHistory(up4.nextState, "down", up4.nextText, recent);
    assert.equal(down1.handled, true);
    assert.equal(down1.nextState.index, 1);
    assert.equal(down1.nextText, "第二条提示");

    const down2 = model.stepPromptHistory(down1.nextState, "down", down1.nextText, recent);
    assert.equal(down2.handled, true);
    assert.equal(down2.nextState.index, 0);
    assert.equal(down2.nextText, "最新提示");

    const down3 = model.stepPromptHistory(down2.nextState, "down", down2.nextText, recent);
    assert.equal(down3.handled, true);
    assert.equal(down3.nextState.index, -1);
    assert.equal(down3.nextText, "");

    // ArrowDown when not cycling is ignored.
    const downIdle = model.stepPromptHistory(down3.nextState, "down", "", recent);
    assert.equal(downIdle.handled, false);
  });

  it("computes captureKeys dynamically for Mod+Shift+M, history recall, and trays without trapping Shift+Tab", () => {
    const idleWithText = model.resolveComposerCaptureKeys({
      hasActiveTray: false,
      historyPopupOpen: false,
      promptHistoryIndex: -1,
      composerTextLength: 10,
      recentPromptCount: 3,
    });
    assert.deepEqual(idleWithText, ["mod+shift+m"]);
    assert.equal(idleWithText.includes("shift+tab"), false);

    const emptyWithRecent = model.resolveComposerCaptureKeys({
      hasActiveTray: false,
      historyPopupOpen: false,
      promptHistoryIndex: -1,
      composerTextLength: 0,
      recentPromptCount: 3,
    });
    assert.deepEqual(emptyWithRecent, ["mod+shift+m", "up"]);
    assert.equal(emptyWithRecent.includes("shift+tab"), false);

    const cyclingHistory = model.resolveComposerCaptureKeys({
      hasActiveTray: false,
      historyPopupOpen: false,
      promptHistoryIndex: 1,
      composerTextLength: 12,
      recentPromptCount: 3,
    });
    assert.deepEqual(cyclingHistory, ["mod+shift+m", "up", "down", "escape"]);
    assert.equal(cyclingHistory.includes("shift+tab"), false);

    const trayOpen = model.resolveComposerCaptureKeys({
      hasActiveTray: true,
      historyPopupOpen: false,
      promptHistoryIndex: -1,
      composerTextLength: 4,
      recentPromptCount: 0,
    });
    assert.deepEqual(trayOpen, ["mod+shift+m", "up", "down", "tab", "escape"]);
    assert.equal(trayOpen.includes("shift+tab"), false);
  });

  it("matches Mod+Shift+M and WCAG 2.1.2 focus-exit shortcuts cleanly", () => {
    const none = { shift: false, control: false, alt: false, platform: false };
    assert.equal(
      keyboardExit.isComposerModeToggleShortcut({ key: "M", modifiers: { ...none, platform: true, shift: true } }),
      true,
    );
    assert.equal(
      keyboardExit.isComposerModeToggleShortcut({ key: "m", modifiers: { ...none, control: true, shift: true } }),
      true,
    );
    assert.equal(
      keyboardExit.isComposerModeToggleShortcut({ key: "Tab", modifiers: { ...none, shift: true } }),
      false,
    );
    assert.equal(
      keyboardExit.isComposerModeToggleShortcut({ key: "m", modifiers: { ...none, platform: true, shift: true, alt: true } }),
      false,
    );

    assert.deepEqual(keyboardExit.resolveFocusExitCaptureKeys(false), ["ctrl+shift+escape"]);
    assert.deepEqual(keyboardExit.resolveFocusExitCaptureKeys(true), ["ctrl+shift+escape", "tab"]);

    assert.equal(
      keyboardExit.isPrimaryFocusExitShortcut({ key: "Escape", modifiers: { ...none, control: true, shift: true } }),
      true,
    );
    assert.equal(
      keyboardExit.isPrimaryFocusExitShortcut({ key: "Escape", modifiers: none }),
      false,
    );
    assert.equal(
      keyboardExit.isBareEscapeKey({ key: "Escape", modifiers: none }),
      true,
    );
    assert.equal(
      keyboardExit.isBareEscapeKey({ key: "Escape", modifiers: { ...none, control: true } }),
      false,
    );
    assert.equal(
      keyboardExit.isSecondaryFocusExitTab({ key: "Tab", modifiers: none }, true),
      true,
    );
    assert.equal(
      keyboardExit.isSecondaryFocusExitTab({ key: "Tab", modifiers: none }, false),
      false,
    );
    assert.match(keyboardExit.formatTerminalAccessibilityLabel("zsh"), /Ctrl\+Shift\+Esc/);
    assert.match(keyboardExit.formatEditorAccessibilityLabel("src/app.ts", true), /Ctrl\+Shift\+Esc/);
  });
});

describe("composer-model: context >= 80% threshold, unconfigured CTA & paste validation", () => {
  it("shows proactive context compact pill strictly when hasSession && ctxPercent >= 80", () => {
    assert.equal(model.shouldShowContextCompactPill(undefined, true), false);
    assert.equal(model.shouldShowContextCompactPill(Number.NaN, true), false);
    assert.equal(model.shouldShowContextCompactPill(0, true), false);
    assert.equal(model.shouldShowContextCompactPill(79, true), false);
    assert.equal(model.shouldShowContextCompactPill(79.9, true), false);
    assert.equal(model.shouldShowContextCompactPill(80, false), false);
    assert.equal(model.shouldShowContextCompactPill(80, true), true);
    assert.equal(model.shouldShowContextCompactPill(92.4, true), true);
    assert.equal(model.formatContextCompactPillLabel(80), "上下文 80% · 压缩");
    assert.equal(model.formatContextCompactPillLabel(92.6), "上下文 93% · 压缩");
    assert.equal(model.formatContextCompactPillLabel(120), "上下文 100% · 压缩");
  });

  it("gates unconfigured provider CTA only when coreSettings is loaded and isConfigured === false", () => {
    assert.equal(model.shouldShowUnconfiguredProviderCta(undefined), false);
    assert.equal(model.shouldShowUnconfiguredProviderCta({ isConfigured: true }), false);
    assert.equal(model.shouldShowUnconfiguredProviderCta({ isConfigured: false }), true);
  });

  it("validates pasted screenshots, file size limits, count caps, and file URI citations", () => {
    const plan = model.planPasteAttachments({
      files: [
        { name: "shot-1.png", type: "image/png", size: 500_000 },
        { name: "shot-2.webp", type: "image/webp", size: 300_000 },
        { name: "shot-3.jpg", type: "image/jpeg", size: 100_000 },
        { name: "huge.png", type: "image/png", size: model.MAX_COMPOSER_IMAGE_BYTES + 1 },
        { name: "vector.svg", type: "image/svg+xml", size: 2_048 },
        { name: "notes.md", type: "text/markdown", size: 1_024 },
      ],
      tooLarge: [{ name: "native-oversized.png", type: "image/png", size: 5 * 1024 * 1024 }],
      existingImageCount: 2,
      workspaceRoot: "/repo/app",
    });

    assert.deepEqual(plan.acceptedImageIndices, [0, 1]);
    assert.equal(plan.skippedLimitCount, 1);
    assert.deepEqual(plan.tooLargeNames, ["native-oversized.png", "huge.png"]);
    assert.deepEqual(plan.unsupportedImageNames, ["vector.svg"]);
    assert.deepEqual(plan.citedPaths, ["notes.md"]);

    const uriPlan = model.planPasteAttachments({
      files: [],
      uris: ["file:///repo/app/src/components/Composer.tsx", "file:///tmp/other%20file.txt"],
      existingImageCount: 0,
      workspaceRoot: "/repo/app",
    });
    assert.deepEqual(uriPlan.citedPaths, ["src/components/Composer.tsx", "/tmp/other file.txt"]);
  });

  it("aggregates skipped counts when dropped image batches exceed MAX_COMPOSER_IMAGES", () => {
    const droppedBatch = Array.from({ length: model.MAX_COMPOSER_IMAGES + 3 }, (_, idx) => ({
      name: `drop-${idx + 1}.png`,
      type: "image/png",
      size: 128_000,
    }));
    const plan = model.planPasteAttachments({
      files: [
        ...droppedBatch,
        { name: "diagram.svg", type: "image/svg+xml", size: 4_096 },
        { name: "README.md", type: "text/markdown", size: 2_048 },
      ],
      tooLarge: [{ name: "raw-capture.png", type: "image/png", size: model.MAX_COMPOSER_IMAGE_BYTES + 10 }],
      existingImageCount: 1,
      maxImages: model.MAX_COMPOSER_IMAGES,
      maxBytes: model.MAX_COMPOSER_IMAGE_BYTES,
      workspaceRoot: "/repo/app",
    });

    assert.deepEqual(plan.acceptedImageIndices, [0, 1, 2]);
    assert.equal(plan.skippedLimitCount, 4);
    assert.deepEqual(plan.tooLargeNames, ["raw-capture.png"]);
    assert.deepEqual(plan.unsupportedImageNames, ["diagram.svg"]);
    assert.deepEqual(plan.citedPaths, ["README.md"]);
  });

  it("extracts and replaces @mention queries cleanly", () => {
    assert.equal(model.extractMentionQuery("check @comp"), "comp");
    assert.equal(model.extractMentionQuery("@"), "");
    assert.equal(model.extractMentionQuery("email test@example.com"), undefined);
    assert.equal(
      model.applyMentionReplacement("请看 @comp", "src/components/Composer.tsx"),
      "请看 @src/components/Composer.tsx ",
    );
  });
});

describe("Composer & ShortcutsDialog Phase 2B wiring & design compliance", () => {
  it("keeps src/composer-model.ts and src/keyboard-exit.ts free of nsh imports and bare text-primary", async () => {
    for (const rel of ["src/composer-model.ts", "src/keyboard-exit.ts"]) {
      const src = await readFile(join(REPO_ROOT, rel), "utf8");
      assert.doesNotMatch(src, /from\s+["']nsh(?:\/[^"']*)?["']/);
      assert.doesNotMatch(src, /\btext-primary(?!-foreground)\b/);
    }
  });

  it("wires paste, history recall, Mod+Shift+M, composerFocusTick, fast @mention, empty send, Ctx>=80% pill, offline reconnect, and ApprovalCard Kbd hints in Composer.tsx", async () => {
    const src = await readFile(join(REPO_ROOT, "src/components/Composer.tsx"), "utf8");
    assert.match(src, /onPaste=\{\(event\) => void handleComposerPaste\(event\)\}/);
    assert.match(src, /pasteMaxSize=\{MAX_COMPOSER_IMAGE_BYTES\}/);
    assert.match(src, /composerFocusTick\(\)/);
    assert.match(src, /inputRef\.focus\(\)/);
    assert.match(src, /stepPromptHistory\(/);
    assert.match(src, /isComposerModeToggleShortcut\(event\)/);
    assert.doesNotMatch(src, /event\.key === "Tab"\s*&&\s*event\.modifiers\.shift/);
    assert.match(src, /searchWorkspaceFilesFast\(/);
    assert.doesNotMatch(src, /gatewaySearchFiles/);
    assert.match(src, /sendOrCreateThread\(/);
    assert.doesNotMatch(src, /readonly=\{!hasSession\(\)\}/);
    assert.match(src, /未配置模型 · 去设置/);
    assert.match(src, /openSettings\("provider"\)/);
    assert.match(src, /shouldShowContextCompactPill\(/);
    assert.match(src, /formatContextCompactPillLabel\(/);
    assert.doesNotMatch(src, /立即重连/);
    assert.doesNotMatch(src, /reconnectNow\(/);
    assert.match(src, /<Kbd>⌘⇧Y<\/Kbd>/);
    assert.match(src, /<Kbd>⌘⇧N<\/Kbd>/);
    assert.match(src, /transcriptSearchOpen\.set\(true\)/);
    assert.match(src, /transcriptSearchQuery\.set\(arg\)/);
    assert.match(src, /getSlashCommandInsertion\(/);
    assert.match(src, /未知命令：/);
    assert.match(src, /copyActiveSessionMarkdown\(\)/);
    assert.doesNotMatch(src, /\btext-primary(?!-foreground)\b/);
  });

  it("wires shared transcriptSearchQuery and permission status handling across store, Transcript, and Composer", async () => {
    const storeSrc = await readFile(join(REPO_ROOT, "src/store.ts"), "utf8");
    const transcriptSrc = await readFile(join(REPO_ROOT, "src/components/Transcript.tsx"), "utf8");
    const composerSrc = await readFile(join(REPO_ROOT, "src/components/Composer.tsx"), "utf8");

    assert.match(storeSrc, /export const transcriptSearchQuery = signal\(""\)/);
    assert.match(storeSrc, /Promise<"updated" \| "busy" \| "offline" \| "error">/);
    assert.match(transcriptSrc, /transcriptSearchQuery\(\)/);
    assert.doesNotMatch(transcriptSrc, /const searchQuery = signal\(/);
    assert.match(composerSrc, /const status = await setPermissionMode\(mode\)/);
    assert.match(composerSrc, /status === "updated"/);
    assert.match(composerSrc, /status === "busy"/);
    assert.match(composerSrc, /status === "offline"/);
  });

  it("documents all Phase 2A/2B shortcuts in ShortcutsDialog.tsx in Chinese", async () => {
    const src = await readFile(join(REPO_ROOT, "src/components/ShortcutsDialog.tsx"), "utf8");
    for (const token of [
      "⌘/Ctrl L",
      "⌘/Ctrl ⇧ F",
      "Alt [ / ]",
      "⌘/Ctrl ⇧ P",
      "⌘/Ctrl ⇧ Y / N",
      "⌘/Ctrl ⇧ M",
      "Ctrl+Shift+Esc",
      "↑ / ↓",
      "⌘/Ctrl V",
      "聚焦输入框",
      "对话内搜索",
      "打开待处理看板",
      "切换构建 / 规划模式",
      "回溯历史提示",
      "粘贴截图",
    ]) {
      assert.ok(src.includes(token), `Expected ShortcutsDialog.tsx to include "${token}"`);
    }
    assert.equal(src.includes("Shift+Tab"), false, "ShortcutsDialog.tsx should no longer advertise Shift+Tab");
    assert.doesNotMatch(src, /\btext-primary(?!-foreground)\b/);
  });
});

describe("combobox-model & menu-model: WCAG 2.2 ARIA state transitions and DOM bridging", () => {
  it("generates stable, whitespace-free, collision-resistant listbox and option IDs", () => {
    const ids = comboboxModel.createComboboxIds("composer-slash", "slash-demo");
    assert.equal(ids.inputHostId, "slash-demo-input-host");
    assert.equal(ids.listboxId, "slash-demo-listbox");
    assert.equal(ids.listboxHostId, "slash-demo-listbox-host");

    const optA = ids.optionId("src/a/b.ts");
    const optB = ids.optionId("src-a-b-ts");
    const optSpace = ids.optionId("docs/设计 规范.md");
    assert.notEqual(optA, optB, "similar paths with different punctuation must not collide");
    assert.equal(ids.optionId("src/a/b.ts"), optA, "optionId must be deterministic across renders");
    assert.doesNotMatch(optA, /\s/);
    assert.doesNotMatch(optSpace, /\s/);
  });

  it("builds combobox/listbox/option ARIA props and clears aria-activedescendant when closed or empty", () => {
    const collapsed = comboboxModel.buildComboboxInputAriaProps({
      expanded: false,
      controlsId: "lb-1",
      activeDescendantId: "lb-1-opt-1",
    });
    assert.deepEqual(collapsed, {
      role: "combobox",
      "aria-expanded": "false",
      "aria-autocomplete": "list",
    });

    const expandedWithActive = comboboxModel.buildComboboxInputAriaProps({
      expanded: true,
      controlsId: "lb-1",
      activeDescendantId: "lb-1-opt-1",
    });
    assert.deepEqual(expandedWithActive, {
      role: "combobox",
      "aria-expanded": "true",
      "aria-autocomplete": "list",
      "aria-controls": "lb-1",
      "aria-activedescendant": "lb-1-opt-1",
    });

    const expandedEmpty = comboboxModel.buildComboboxInputAriaProps({
      expanded: true,
      controlsId: "lb-1",
      activeDescendantId: undefined,
    });
    assert.deepEqual(expandedEmpty, {
      role: "combobox",
      "aria-expanded": "true",
      "aria-autocomplete": "list",
      "aria-controls": "lb-1",
    });

    assert.deepEqual(
      comboboxModel.buildComboboxListboxAriaProps({ id: "lb-1", label: "斜杠命令建议" }),
      { id: "lb-1", role: "listbox", "aria-label": "斜杠命令建议" },
    );
    assert.deepEqual(
      comboboxModel.buildComboboxOptionAriaProps({ id: "lb-1-opt-1", selected: true }),
      { id: "lb-1-opt-1", role: "option", "aria-selected": "true" },
    );
    assert.deepEqual(
      comboboxModel.buildComboboxOptionAriaProps({ id: "lb-1-opt-2", selected: false, disabled: true }),
      { id: "lb-1-opt-2", role: "option", "aria-selected": "false", "aria-disabled": "true" },
    );
  });

  it("switches Composer combobox DOM ARIA dynamically between SlashCommandTray and FileMentionTray and clears when both close", () => {
    const makeEl = (tag, initAttrs = {}) => {
      const attrs = new Map(Object.entries(initAttrs));
      return {
        tagName: tag,
        attrs,
        getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
        setAttribute(name, value) { attrs.set(name, String(value)); },
        removeAttribute(name) { attrs.delete(name); },
      };
    };

    const textarea = makeEl("TEXTAREA");
    const slashOpt0 = makeEl("BUTTON", { role: "option" });
    const slashOpt1 = makeEl("BUTTON", { role: "option" });
    const slashListbox = {
      ...makeEl("DIV", { role: "listbox" }),
      querySelectorAll(sel) { return sel === '[role="option"]' ? [slashOpt0, slashOpt1] : []; },
    };
    const mentionOpt0 = makeEl("BUTTON", { role: "option" });
    const mentionListbox = {
      ...makeEl("DIV", { role: "listbox" }),
      querySelectorAll(sel) { return sel === '[role="option"]' ? [mentionOpt0] : []; },
    };

    const mockDoc = {
      querySelector(sel) {
        if (sel === '[data-testid="composer-input-host"]') return { querySelector: () => textarea };
        if (sel === '[data-testid="slash-listbox-host"]') return { querySelector: () => slashListbox };
        if (sel === '[data-testid="mention-listbox-host"]') return mentionListbox;
        return null;
      },
    };

    const slashIds = comboboxModel.createComboboxIds("composer-slash", "slash");
    const mentionIds = comboboxModel.createComboboxIds("composer-mention", "mention");

    // 1. SlashCommandTray open with second command highlighted.
    const slashRes = comboboxModel.syncComboboxDom({
      inputHostId: "composer-input-host",
      globals: { document: mockDoc },
      popups: [
        {
          open: false,
          listboxId: mentionIds.listboxId,
          listboxHostId: "mention-listbox-host",
          options: [],
        },
        {
          open: true,
          listboxId: slashIds.listboxId,
          listboxHostId: "slash-listbox-host",
          listboxLabel: "斜杠命令建议",
          activeOptionId: slashIds.optionId("/build"),
          options: [
            { id: slashIds.optionId("/plan"), selected: false },
            { id: slashIds.optionId("/build"), selected: true },
          ],
        },
      ],
    });
    assert.equal(slashRes.inputSynced, true);
    assert.equal(slashRes.listboxSynced, true);
    assert.equal(slashRes.optionsSynced, 2);
    assert.equal(textarea.getAttribute("role"), "combobox");
    assert.equal(textarea.getAttribute("aria-expanded"), "true");
    assert.equal(textarea.getAttribute("aria-autocomplete"), "list");
    assert.equal(textarea.getAttribute("aria-controls"), slashIds.listboxId);
    assert.equal(textarea.getAttribute("aria-activedescendant"), slashIds.optionId("/build"));
    assert.equal(slashListbox.getAttribute("id"), slashIds.listboxId);
    assert.equal(slashOpt0.getAttribute("aria-selected"), "false");
    assert.equal(slashOpt1.getAttribute("aria-selected"), "true");
    assert.equal(slashOpt1.getAttribute("id"), slashIds.optionId("/build"));

    // 2. Switch to FileMentionTray.
    const mentionRes = comboboxModel.syncComboboxDom({
      inputHostId: "composer-input-host",
      globals: { document: mockDoc },
      popups: [
        {
          open: true,
          listboxId: mentionIds.listboxId,
          listboxHostId: "mention-listbox-host",
          listboxLabel: "引用工作区文件",
          activeOptionId: mentionIds.optionId("src/components/Composer.tsx"),
          options: [
            { id: mentionIds.optionId("src/components/Composer.tsx"), selected: true },
          ],
        },
        {
          open: false,
          listboxId: slashIds.listboxId,
          listboxHostId: "slash-listbox-host",
          options: [],
        },
      ],
    });
    assert.equal(mentionRes.optionsSynced, 1);
    assert.equal(textarea.getAttribute("aria-expanded"), "true");
    assert.equal(textarea.getAttribute("aria-controls"), mentionIds.listboxId);
    assert.equal(textarea.getAttribute("aria-activedescendant"), mentionIds.optionId("src/components/Composer.tsx"));
    assert.equal(mentionOpt0.getAttribute("aria-selected"), "true");

    // 3. Both trays closed: aria-expanded="false" and aria-activedescendant/aria-controls removed.
    comboboxModel.syncComboboxDom({
      inputHostId: "composer-input-host",
      globals: { document: mockDoc },
      popups: [
        { open: false, listboxId: mentionIds.listboxId, listboxHostId: "mention-listbox-host", options: [] },
        { open: false, listboxId: slashIds.listboxId, listboxHostId: "slash-listbox-host", options: [] },
      ],
    });
    assert.equal(textarea.getAttribute("aria-expanded"), "false");
    assert.equal(textarea.getAttribute("aria-controls"), null);
    assert.equal(textarea.getAttribute("aria-activedescendant"), null);
  });

  it("decouples CascadeMenu keyboard navigation from pointer exit and gates hover submenu focus", () => {
    const items = [
      { id: "first" },
      { id: "sub", children: [{ id: "child-1" }] },
      { id: "last" },
    ];
    const state = menuModel.createMenuPanelFocusState();
    menuModel.applyMenuRowFocus(state, 1);
    menuModel.applyMenuRowEnter(state, 1);
    menuModel.applyMenuRowLeave(state, 1);
    assert.equal(state.pointerIndex, null);
    assert.equal(state.activeIndex, 1);
    assert.equal(menuModel.resolveMenuArrowTarget(items, state.activeIndex, "ArrowDown"), 2);

    // Hover timer opens submenu without autofocusing; keyboard activation sets submenuFocusOnOpen=true.
    menuModel.applyMenuOpenSubmenu(state, 1, false);
    assert.equal(state.submenuFocusOnOpen, false);
    menuModel.applyMenuOpenSubmenu(state, 1, true);
    assert.equal(state.submenuFocusOnOpen, true);
  });

  it("wires SlashCommandTray and FileMentionTray listbox/option roles and combobox sync in Composer.tsx", async () => {
    const src = await readFile(join(REPO_ROOT, "src/components/Composer.tsx"), "utf8");
    assert.match(src, /createCombobox\("composer-slash"\)/);
    assert.match(src, /createCombobox\("composer-mention"\)/);
    assert.match(src, /scheduleMultiTrayComboboxSync\(/);
    assert.match(src, /role="listbox"\s+accessibilityLabel="斜杠命令建议"/);
    assert.match(src, /role="listbox"\s+accessibilityLabel="引用工作区文件"/);
    assert.match(src, /<BaseButton\s+role="option"/);
  });
});

describe("composer-model: compact toolbar strip and popover layout", () => {
  it("resolves compact status-pill strip, stacked rows, fullWidth controls, and clamped popover width across 320px, 375px, 390px, and desktop widths", () => {
    const w320 = model.resolveComposerLayout(320, false);
    assert.deepEqual(w320, {
      statusPillsPlacement: "strip",
      stackPopoverRows: true,
      fullWidthPopoverControls: true,
      popoverWidth: 296,
    });
    assert.ok(
      w320.popoverWidth + model.COMPOSER_POPOVER_HORIZONTAL_MARGIN * 2 <= 320,
      "320px compact popover width plus margins must fit within viewport",
    );

    const w375 = model.resolveComposerLayout(375, false);
    assert.deepEqual(w375, {
      statusPillsPlacement: "strip",
      stackPopoverRows: true,
      fullWidthPopoverControls: true,
      popoverWidth: 320,
    });
    assert.ok(w375.popoverWidth + model.COMPOSER_POPOVER_HORIZONTAL_MARGIN * 2 <= 375);

    const w390 = model.resolveComposerLayout(390, false);
    assert.deepEqual(w390, {
      statusPillsPlacement: "strip",
      stackPopoverRows: true,
      fullWidthPopoverControls: true,
      popoverWidth: 320,
    });
    assert.ok(w390.popoverWidth + model.COMPOSER_POPOVER_HORIZONTAL_MARGIN * 2 <= 390);

    // Clamps to minimum 260px on ultra-narrow viewports.
    assert.equal(model.resolveComposerLayout(260, false).popoverWidth, 260);
    assert.equal(model.resolveComposerLayout(240, false).popoverWidth, 260);

    // Falls back safely on non-finite / non-positive widths.
    assert.equal(model.resolveComposerLayout(0, false).popoverWidth, 320);
    assert.equal(model.resolveComposerLayout(Number.NaN, false).popoverWidth, 320);
    assert.equal(model.resolveComposerLayout(0, true).popoverWidth, 344);
    assert.equal(model.resolveComposerLayout(Number.NaN, true).popoverWidth, 344);

    // Desktop (regular) keeps inline status pills, inline rows, and 344px popover.
    const desktop = model.resolveComposerLayout(1280, true);
    assert.deepEqual(desktop, {
      statusPillsPlacement: "inline",
      stackPopoverRows: false,
      fullWidthPopoverControls: false,
      popoverWidth: 344,
    });
  });

  it("wires compact status-pill strip, clamped popover width, vertical stacking, and fullWidth SegmentedControls in Composer.tsx", async () => {
    const src = await readFile(join(REPO_ROOT, "src/components/Composer.tsx"), "utf8");
    assert.match(src, /resolveComposerLayout\(viewportWidth\(\),\s*isRegular\(\)\)/);
    assert.doesNotMatch(src, /w-\[320px\]/);
    assert.doesNotMatch(src, /w-\[344px\]/);
    assert.match(src, /style=\{\{\s*width:\s*popoverLayout\(\)\.popoverWidth,\s*boxShadow:\s*elevatedShadow\(\)\s*\}\}/);
    assert.match(src, /popoverLayout\(\)\.stackPopoverRows\s*\?\s*"flex-col gap-1\.5"\s*:\s*"flex-row items-center justify-between gap-2"/);

    // All four config popover SegmentedControl groups pass fullWidth from popoverLayout().
    const fullWidthMatches = src.match(/fullWidth=\{popoverLayout\(\)\.fullWidthPopoverControls\}/g) ?? [];
    assert.equal(fullWidthMatches.length, 4, "Expected all 4 popover SegmentedControl rows to wire fullWidth");

    // Compact status pills render in a wrapping strip above the bottom toolbar; desktop keeps them inline.
    const stripIndex = src.indexOf('composerLayout().statusPillsPlacement === "strip"');
    const toolbarIndex = src.indexOf('accessibilityLabel="添加图片附件"');
    const inlineIndex = src.indexOf('composerLayout().statusPillsPlacement === "inline"');
    assert.ok(stripIndex > 0, "Expected compact status pill strip condition in Composer.tsx");
    assert.ok(toolbarIndex > stripIndex, "Expected compact status pill strip to render above bottom action row");
    assert.ok(inlineIndex > toolbarIndex, "Expected desktop inline status pills to remain inside bottom action row");
    assert.match(src, /<View class="flex-row flex-wrap gap-2">/);
  });
});

describe("Composer slash command, /history popup, and InputQueueBar guards", () => {
  it("only captures Escape for history popup when historyPopupOpen is true", () => {
    const hiddenPopup = model.resolveComposerCaptureKeys({
      hasActiveTray: false,
      historyPopupOpen: false,
      promptHistoryIndex: -1,
      composerTextLength: 5,
      recentPromptCount: 0,
    });
    assert.equal(hiddenPopup.includes("escape"), false);

    const visiblePopup = model.resolveComposerCaptureKeys({
      hasActiveTray: false,
      historyPopupOpen: true,
      promptHistoryIndex: -1,
      composerTextLength: 5,
      recentPromptCount: 2,
    });
    assert.equal(visiblePopup.includes("escape"), true);
  });

  it("guards empty /history with toast, resets historyOpen on session switch/submit/slash command, and gates captureKeys", async () => {
    const src = await readFile(join(REPO_ROOT, "src/components/Composer.tsx"), "utf8");

    // Empty /history shows toast instead of leaving historyOpen stuck true.
    assert.match(
      src,
      /case "history":\s*\{[\s\S]{0,160}if \(recentPrompts\(\)\.length === 0\)\s*\{[\s\S]{0,100}showToast\([\s\S]{0,60}return;[\s\S]{0,60}\}[\s\S]{0,60}historyOpen\.set\(true\)/,
    );

    // Resets historyOpen in activeSessionId() effect, executeSlashCommand, and handleSubmit.
    assert.match(src, /effect\(\(\) => \{\s*activeSessionId\(\);\s*promptHistory\.set\(INITIAL_PROMPT_HISTORY_STATE\);\s*historyOpen\.set\(false\);\s*\}\);/);
    assert.match(src, /const executeSlashCommand = async[\s\S]{0,180}historyOpen\.set\(false\);/);
    assert.match(src, /if \(canSend\(\)\)\s*\{\s*promptHistory\.set\(INITIAL_PROMPT_HISTORY_STATE\);\s*historyOpen\.set\(false\);\s*void sendOrCreateThread\(\);/);

    // Gates captureKeys historyPopupOpen on non-empty recentPrompts.
    assert.match(src, /historyPopupOpen:\s*historyOpen\(\)\s*&&\s*recentPrompts\(\)\.length > 0/);
  });

  it("guards /plan, /build, /compact, and /fork against offline, busy, and error states", async () => {
    const [composerSrc, storeSrc] = await Promise.all([
      readFile(join(REPO_ROOT, "src/components/Composer.tsx"), "utf8"),
      readFile(join(REPO_ROOT, "src/store.ts"), "utf8"),
    ]);

    // /plan <arg> and /build <arg> check offline state, keep arg in composerText, and show danger toast.
    assert.match(
      composerSrc,
      /case "plan":\s*\{\s*composerRunMode\.set\("plan"\);\s*if \(arg\)\s*\{\s*composerText\.set\(arg\);\s*if \(connectionState\(\) !== "online"\)\s*\{\s*showToast\([^)]*\{\s*tone:\s*"danger"\s*\}\);\s*return;\s*\}/,
    );
    assert.match(
      composerSrc,
      /case "build":\s*\{\s*composerRunMode\.set\("build"\);\s*if \(arg\)\s*\{\s*composerText\.set\(arg\);\s*if \(connectionState\(\) !== "online"\)\s*\{\s*showToast\([^)]*\{\s*tone:\s*"danger"\s*\}\);\s*return;\s*\}/,
    );

    // /compact and /fork inspect returned status from store.
    assert.match(
      composerSrc,
      /case "compact":[\s\S]{0,240}const status = await compactSession\(id\);[\s\S]{0,260}status === "offline"[\s\S]{0,160}status === "busy"[\s\S]{0,160}status === "error"/,
    );
    assert.match(
      composerSrc,
      /case "fork":[\s\S]{0,240}const status = await forkSession\(id\);[\s\S]{0,260}status === "offline"[\s\S]{0,160}status === "busy"[\s\S]{0,160}status === "error"/,
    );

    assert.match(storeSrc, /export async function forkSession\(sessionId: string\): Promise<"ok" \| "offline" \| "busy" \| "error">/);
    assert.match(storeSrc, /export async function compactSession\(sessionId: string\): Promise<"ok" \| "offline" \| "busy" \| "error">/);
  });

  it("wires busy and offline disabled props on InputQueueBar buttons and queue busy actions in store.ts", async () => {
    const [composerSrc, storeSrc] = await Promise.all([
      readFile(join(REPO_ROOT, "src/components/Composer.tsx"), "utf8"),
      readFile(join(REPO_ROOT, "src/store.ts"), "utf8"),
    ]);

    assert.match(storeSrc, /\|\s*"queue_pause"/);
    assert.match(storeSrc, /\|\s*"queue_cancel"/);

    assert.match(
      composerSrc,
      /function InputQueueBar\(\)[\s\S]{0,900}busy=\{isBusy\("queue_pause"\)\}[\s\S]{0,120}disabled=\{isBusy\("queue_pause"\) \|\| connectionState\(\) !== "online"\}/,
    );
    assert.match(
      composerSrc,
      /function InputQueueBar\(\)[\s\S]{0,1600}busy=\{isBusy\("queue_cancel"\)\}[\s\S]{0,120}disabled=\{isBusy\("queue_cancel"\) \|\| connectionState\(\) !== "online"\}/,
    );
  });
});

describe("Composer image attachment preview accessibility", () => {
  it("formats localized accessibility labels for standard, whitespace-only, empty, and undefined filenames", () => {
    assert.equal(copy.ariaImageAttachmentPreview("screenshot.png"), "图片附件预览：screenshot.png");
    assert.equal(copy.ariaImageAttachmentPreview("  diagram.webp  "), "图片附件预览：diagram.webp");
    assert.equal(copy.ariaImageAttachmentPreview(""), "图片附件预览");
    assert.equal(copy.ariaImageAttachmentPreview("   \t\n  "), "图片附件预览");
    assert.equal(copy.ariaImageAttachmentPreview(undefined), "图片附件预览");
  });

  it("wires accessibilityLabel={ariaImageAttachmentPreview(img().name)} on attachment preview Image in Composer.tsx", async () => {
    const src = await readFile(join(REPO_ROOT, "src/components/Composer.tsx"), "utf8");
    assert.match(src, /import\s*\{[^}]*\bariaImageAttachmentPreview\b[^}]*\}\s*from\s*"\.\.\/copy"/);
    assert.match(
      src,
      /<Image\s+src=\{img\(\)\.dataUrl\}\s+accessibilityLabel=\{ariaImageAttachmentPreview\(img\(\)\.name\)\}\s+style=\{\{\s*width:\s*40,\s*height:\s*40,\s*borderRadius:\s*8\s*\}\}\s*\/>/,
    );
  });
});
