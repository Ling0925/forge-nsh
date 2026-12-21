import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("Phase 2B Track D: triage-model pure-TS contracts", () => {
  it("keeps src/triage-model.ts pure TS with zero nsh imports", async () => {
    const src = await readFile(join(REPO_ROOT, "src/triage-model.ts"), "utf8");
    assert.equal(/\bfrom\s+["']nsh/.test(src), false, "src/triage-model.ts must not import nsh");
  });

  it("groups blocked approvals, done threads, working runs, and non-duplicate PTY panes into unified triage buckets", async () => {
    const mod = await import("../src/triage-model.ts");

    const grouped = mod.buildTriageGroups({
      inboxEntries: [
        {
          session: {
            id: "s-approval",
            title: "修复生产鉴权",
            workspace: "/repo/app",
            updatedAt: "2026-12-06T09:05:00.000Z",
          },
          attention: { state: "blocked", reason: "待审批", needsInbox: true, dismissable: false },
          subtitle: "app",
        },
        {
          session: {
            id: "s-failed",
            title: "数据库迁移失败",
            workspace: "/repo/app",
            updatedAt: "2026-12-06T09:08:00.000Z",
          },
          attention: { state: "blocked", reason: "执行失败", needsInbox: true, dismissable: true },
          subtitle: "app",
        },
        {
          session: {
            id: "s-done",
            title: "重构侧边栏",
            workspace: "/repo/app",
            updatedAt: "2026-12-06T09:02:00.000Z",
          },
          attention: { state: "done", reason: "待查看", needsInbox: true, dismissable: true },
        },
        {
          session: {
            id: "s-working",
            title: "运行回归测试",
            workspace: "/repo/app",
            updatedAt: "2026-12-06T09:09:00.000Z",
          },
          attention: { state: "working", reason: "执行中", needsInbox: true, dismissable: false },
        },
      ],
      attentionPanes: [
        // Attached to s-approval -> must NOT duplicate s-approval
        {
          id: "p-dup",
          title: "Shell",
          state: "blocked",
          reason: "Approve",
          threadId: "s-approval",
          cwd: "/repo/app",
          updatedAt: "2026-12-06T09:06:00.000Z",
        },
        // Standalone blocked pane -> MUST appear in blocked
        {
          id: "p-standalone-blocked",
          title: "Claude CLI",
          state: "blocked",
          reason: "Password",
          cwd: "/repo/infra",
          updatedAt: "2026-12-06T09:10:00.000Z",
        },
        // Standalone done pane -> MUST appear in done
        {
          id: "p-standalone-done",
          title: "Build",
          state: "done",
          reason: "Done",
          cwd: "/repo/app",
          updatedAt: "2026-12-06T09:07:00.000Z",
        },
      ],
      pendingSuggestionCount: 2,
      pendingOutboxCount: 1,
      formatPaneReason: (r) => (r === "Password" ? "需要密码" : r === "Done" ? "已完成" : r ?? ""),
    });

    assert.equal(grouped.isEmpty, false);
    assert.equal(grouped.blocked.length, 3);
    assert.deepEqual(
      grouped.blocked.map((item) => item.key),
      ["pane:p-standalone-blocked", "session:s-failed", "session:s-approval"],
    );
    assert.equal(grouped.blocked[0].reason, "需要密码");
    assert.equal(grouped.blocked[0].dismissable, true);
    assert.equal(grouped.blocked[1].dismissable, true);
    assert.equal(grouped.blocked[2].dismissable, false);
    assert.equal(grouped.hasDismissableBlocked, true);

    assert.equal(grouped.done.length, 2);
    assert.deepEqual(
      grouped.done.map((item) => item.key),
      ["pane:p-standalone-done", "session:s-done"],
    );

    assert.equal(grouped.working.length, 1);
    assert.equal(grouped.working[0].key, "session:s-working");
    assert.equal(grouped.totalCount, 3 + 2 + 1 + 2 + 1);

    const empty = mod.buildTriageGroups({ inboxEntries: [], attentionPanes: [] });
    assert.equal(empty.isEmpty, true);
    assert.equal(empty.totalCount, 0);
    assert.equal(empty.hasDismissableBlocked, false);
  });

  it("suppresses repeated workspace diff stats on untouched threads and hides +0/-0 noise", async () => {
    const mod = await import("../src/triage-model.ts");

    // Untouched thread sharing the same workspace as card -> no per-thread diff badge
    assert.equal(
      mod.resolveThreadRowDiffStat({
        isolation: "shared",
        threadWorkspace: "/repo/app",
        cardWorkspacePath: "/repo/app",
        worktreeSummary: { added: 14, removed: 6 },
      }),
      undefined,
    );

    // Scratch thread -> never show git diff
    assert.equal(
      mod.resolveThreadRowDiffStat({
        isolation: "scratch",
        worktreePath: "/tmp/scratch-1",
        cardWorkspacePath: "/repo/app",
        worktreeSummary: { added: 5, removed: 2 },
      }),
      undefined,
    );

    // Thread owning a distinct worktree -> show its own worktree diff
    assert.deepEqual(
      mod.resolveThreadRowDiffStat({
        isolation: "worktree",
        worktreePath: "/repo/.worktrees/feat-x",
        cardWorkspacePath: "/repo/app",
        worktreeSummary: { added: 12, removed: 0 },
      }),
      { added: 12, removed: 0 },
    );

    // Thread with its own file edits in snapshot -> show its own diff
    assert.deepEqual(
      mod.resolveThreadRowDiffStat({
        isolation: "shared",
        threadWorkspace: "/repo/app",
        cardWorkspacePath: "/repo/app",
        threadOwnChanges: { added: 4, removed: 3 },
      }),
      { added: 4, removed: 3 },
    );

    // Workspace card diff resolves with trailing slash normalization
    assert.deepEqual(
      mod.resolveWorkspaceCardDiffStat("/repo/app/", {
        "/repo/app": { added: 14, removed: 6 },
      }),
      { added: 14, removed: 6 },
    );

    // Compact diff labels omit +0 / -0
    assert.equal(mod.formatCompactDiffStat({ added: 0, removed: 0 }), undefined);
    assert.deepEqual(mod.formatCompactDiffStat({ added: 9, removed: 0 }), { addedLabel: "+9" });
    assert.deepEqual(mod.formatCompactDiffStat({ added: 0, removed: 4 }), { removedLabel: "-4" });
    assert.deepEqual(mod.formatCompactDiffStat({ added: 9, removed: 4 }), { addedLabel: "+9", removedLabel: "-4" });
  });

  it("filters sidebar thread groups by search query, pending state, and draft presence", async () => {
    const mod = await import("../src/triage-model.ts");

    const groups = {
      active: [
        { id: "s1", title: "修复登录鉴权", workspace: "/repo/auth", model: "gpt-5" },
      ],
      recent: [
        { id: "s2", title: "重构 API 重试逻辑", workspace: "/repo/api", model: "claude" },
        { id: "s3", title: "整理设计文档", workspace: "/repo/docs", model: "gpt-5" },
      ],
      older: [
        { id: "s4", title: "旧版登录脚本", workspace: "/repo/auth", model: "gpt-4" },
      ],
    };
    const attentionById = {
      s1: "blocked",
      s2: "done",
      s3: "idle",
      s4: "idle",
    };
    const draftSessionIds = new Set(["s3"]);

    const allRes = mod.filterSidebarThreadGroups({
      groups,
      query: "",
      filterMode: "all",
      attentionById,
      draftSessionIds,
    });
    assert.equal(allRes.isFiltered, false);
    assert.equal(allRes.totalCount, 4);
    assert.equal(allRes.pendingCount, 2);
    assert.equal(allRes.draftCount, 1);

    const pendingRes = mod.filterSidebarThreadGroups({
      groups,
      query: "",
      filterMode: "pending",
      attentionById,
      draftSessionIds,
    });
    assert.equal(pendingRes.isFiltered, true);
    assert.deepEqual(pendingRes.active.map((s) => s.id), ["s1"]);
    assert.deepEqual(pendingRes.recent.map((s) => s.id), ["s2"]);
    assert.deepEqual(pendingRes.older.map((s) => s.id), []);

    const draftRes = mod.filterSidebarThreadGroups({
      groups,
      query: "",
      filterMode: "draft",
      attentionById,
      draftSessionIds,
    });
    assert.equal(draftRes.totalCount, 1);
    assert.deepEqual(draftRes.recent.map((s) => s.id), ["s3"]);

    const searchRes = mod.filterSidebarThreadGroups({
      groups,
      query: "登录 auth",
      filterMode: "all",
      attentionById,
      draftSessionIds,
    });
    assert.equal(searchRes.isFiltered, true);
    assert.deepEqual(searchRes.active.map((s) => s.id), ["s1"]);
    assert.deepEqual(searchRes.older.map((s) => s.id), ["s4"]);
    assert.equal(searchRes.totalCount, 2);
  });

  it("deduplicates command palette category headers into contiguous groups and selects recent threads from navHistory", async () => {
    const mod = await import("../src/triage-model.ts");

    const fragmented = [
      { id: "a1", group: "常用操作" },
      { id: "v1", group: "视图" },
      { id: "a2", group: "常用操作" },
      { id: "sc1", group: "项目脚本" },
      { id: "a3", group: "常用操作" },
      { id: "a2", group: "常用操作" }, // duplicate ID should be dropped
      { id: "t1", group: "终端" },
      { id: "r1", group: "最近线程" },
      { id: "dyn1", group: "项目 · Demo" },
      { id: "v2", group: "视图" },
    ];

    const grouped = mod.groupCommandPaletteItems(fragmented);
    assert.deepEqual(
      grouped.map((i) => i.id),
      ["r1", "a1", "a2", "a3", "v1", "v2", "sc1", "t1", "dyn1"],
    );

    // Verify each category header appears strictly once (no non-contiguous repeats)
    const seenHeaders = new Set();
    let prevHeader = null;
    for (const item of grouped) {
      if (item.group !== prevHeader) {
        assert.equal(seenHeaders.has(item.group), false, `Duplicate group header detected: ${item.group}`);
        seenHeaders.add(item.group);
        prevHeader = item.group;
      }
    }

    // Recent thread selection excludes active and deleted sessions, most recent first
    const recent = mod.selectRecentThreadIds(
      { entries: ["s1", "s2", "s3", "s2", "s-deleted", "s4"], index: 5 },
      "s4",
      new Set(["s1", "s2", "s3", "s4"]),
      3,
    );
    assert.deepEqual(recent, ["s2", "s3", "s1"]);

    // Theme toggle target
    assert.equal(mod.resolveThemeToggleTarget("dark"), "light");
    assert.equal(mod.resolveThemeToggleTarget("light"), "dark");
  });

  it("filters command palette queries while keeping every item strictly inside its true category section", async () => {
    const mod = await import("../src/triage-model.ts");

    const palette = [
      { id: "action:toggle-theme", label: "切换浅色/深色主题 · 转为深色", group: "常用操作", keywords: ["theme", "dark"] },
      { id: "action:settle-all", label: "一键标记全部已完成", group: "常用操作", disabled: true },
      { id: "action:toggle-review", label: "打开右侧审阅抽屉", group: "视图", keywords: ["diff", "inspector"] },
      { id: "action:settings", label: "打开系统设置", group: "视图", keywords: ["theme", "settings"] },
      { id: "theme:light", label: "外观主题：浅色", group: "偏好设置", keywords: ["theme", "light"] },
      { id: "theme:dark", label: "外观主题：深色", group: "偏好设置", keywords: ["theme", "dark"] },
    ];

    const filteredTheme = mod.filterAndGroupCommandPaletteItems(palette, "theme");
    assert.deepEqual(
      filteredTheme.sections.map((s) => ({ group: s.group, ids: s.items.map((i) => i.id) })),
      [
        { group: "常用操作", ids: ["action:toggle-theme"] },
        { group: "视图", ids: ["action:settings"] },
        { group: "偏好设置", ids: ["theme:light", "theme:dark"] },
      ],
    );
    assert.deepEqual(filteredTheme.enabledIds, [
      "action:toggle-theme",
      "action:settings",
      "theme:light",
      "theme:dark",
    ]);

    // Clearing query back to "" preserves exact sections & omits disabled IDs from enabledIds
    const cleared = mod.filterAndGroupCommandPaletteItems(palette, "");
    assert.deepEqual(
      cleared.sections.map((s) => ({ group: s.group, ids: s.items.map((i) => i.id) })),
      [
        { group: "常用操作", ids: ["action:toggle-theme", "action:settle-all"] },
        { group: "视图", ids: ["action:toggle-review", "action:settings"] },
        { group: "偏好设置", ids: ["theme:light", "theme:dark"] },
      ],
    );
    assert.equal(cleared.enabledIds.includes("action:settle-all"), false);

    // Shortcut formatting
    assert.equal(mod.formatCommandShortcut("mod+shift+p"), "⌘⇧P");
    assert.equal(mod.formatCommandShortcut("mod+/"), "⌘/");
    assert.equal(mod.formatCommandShortcut(undefined), undefined);
  });
});

describe("Phase 2B Track D: component wiring & design guardrails", () => {
  it("wires PendingBoardDialog as unified triage cockpit with inbox-zero empty state", async () => {
    const src = await readFile(join(REPO_ROOT, "src/components/PendingBoardDialog.tsx"), "utf8");
    assert.match(src, /buildTriageGroups/);
    assert.match(src, /等待确认/);
    assert.match(src, /待查看/);
    assert.match(src, /运行中/);
    assert.match(src, /跳转处理/);
    assert.match(src, /全部标为已读/);
    assert.match(src, /全部已处理，当前无待办事项/);
    assert.match(src, /settleAllDone/);
    assert.match(src, /dismissAllBlockedNotices/);
    assert.match(src, /<Icon name="kanban" size="md"/);
    assert.equal(/\btext-primary(?!-foreground)\b/.test(src), false);
  });

  it("wires Sidebar quick filter, draft/pin badges, single-workspace chrome hiding, workspace-level diff, and offline reconnect", async () => {
    const src = await readFile(join(REPO_ROOT, "src/components/Sidebar.tsx"), "utf8");
    assert.match(src, /openPendingBoard,/);
    assert.doesNotMatch(src, /const openPendingBoard =/);
    assert.match(src, /filterSidebarThreadGroups/);
    assert.match(src, /resolveThreadRowDiffStat/);
    assert.match(src, /resolveWorkspaceCardDiffStat/);
    assert.match(src, /draftSessionIds\(\)\.has/);
    assert.match(src, /草稿/);
    assert.match(src, /正在重连…/);
    assert.match(src, /离线 · 点击重连/);
    assert.match(src, /manualReconnecting\(\)/);
    assert.match(src, /triggerManualReconnect\(\)/);
    assert.doesNotMatch(src, /reconnectNow\(\)/);
    assert.match(src, /disabled=\{connectionState\(\) !== "online" && manualReconnecting\(\)\}/);
    assert.match(src, /ariaQuickSettleThread/);
    assert.match(src, /<If when=\{cards\(\)\.length > 1\}>/);
    assert.equal(/\btext-primary(?!-foreground)\b/.test(src), false);
  });

  it("removes CenterHeader updatedAt refresh storm, deduplicates & defers Git refresh outside effect, adds desktop Git pill & diff chip + rename, and deduplicates mobile drawer trigger", async () => {
    const src = await readFile(join(REPO_ROOT, "src/components/CenterHeader.tsx"), "utf8");
    assert.doesNotMatch(src, /activeSnapshot\(\)\?\.updatedAt/);
    assert.match(src, /let lastGitRefreshKey = ""/);
    assert.match(src, /if \(nextKey === lastGitRefreshKey\) return;/);
    assert.match(src, /queueMicrotask\(\(\) => \{\s*void refreshGitForActive\(\);/);
    assert.match(src, /refreshGitForActive\(\{\s*includeDeferred:\s*true\s*\}\)/);
    assert.match(src, /formatCompactDiffStat/);
    assert.match(src, /ARIA_LABELS\.renameActiveThread/);
    assert.match(src, /min-w-\[140px\]/);
    assert.match(src, /min-w-\[120px\]/);
    assert.match(src, /max-w-\[180px\] shrink/);
    assert.match(src, /max-w-\[212px\]/);
    assert.match(src, /<If when=\{!isRegular\(\) && hasDirtyChanges\(\)\}>/);
    assert.equal(/\btext-primary(?!-foreground)\b/.test(src), false);
  });

  it("wires CommandPalette self-grouped sections, recent threads, instant theme toggle, model/reasoning switchers, and single-Escape close", async () => {
    const src = await readFile(join(REPO_ROOT, "src/components/CommandPalette.tsx"), "utf8");
    const modalDialogSrc = await readFile(join(REPO_ROOT, "src/ui/dialog.tsx"), "utf8");
    assert.doesNotMatch(src, /<Command\b/, "CommandPalette must not use NSH <Command> which intercepts Escape and scrambles filtered group headers");
    assert.match(src, /filterAndGroupCommandPaletteItems/);
    assert.match(src, /<Each of=\{filtered\(\)\.sections\} key=\{\(section\) => section\.group\}>/);
    assert.match(src, /<Each of=\{section\(\)\.items\} key=\{\(item\) => item\.id\}>/);
    assert.match(src, /selectRecentThreadIds/);
    assert.match(src, /navHistory\(\)/);
    assert.match(src, /切换浅色\/深色主题/);
    assert.match(src, /label:\s*"对话内搜索"/);
    assert.doesNotMatch(src, /对话内搜索 \(⌘⇧F\)/);
    assert.match(src, /transcriptSearchOpen\.set\(true\)/);
    assert.match(src, /selectableModels\(\)/);
    assert.match(src, /REASONING_OPTIONS_ZH/);
    assert.match(src, /captureKeys=\{\["up", "down", "home", "end", "escape"\]\}/);
    assert.match(src, /<ModalDialog\b/);
    assert.match(src, /onClose=\{close\}/);
    assert.match(modalDialogSrc, /keymap\.bind\("escape",\s*handler,\s*\{\s*when:\s*"always",\s*overFocused:\s*true\s*\}\)/);
    assert.match(modalDialogSrc, /closeOnEscape/);
    assert.match(modalDialogSrc, /onCancel=\{controller\.handleEscape\}/);
    assert.equal(/\btext-primary(?!-foreground)\b/.test(src), false);
  });

  it("memoizes CommandPalette rawItems, filtered, and activeHighlightId with computed and guards closed ARIA effect", async () => {
    const src = await readFile(join(REPO_ROOT, "src/components/CommandPalette.tsx"), "utf8");
    assert.match(src, /import\s*\{[\s\S]*?\bcomputed\b[\s\S]*?\}\s*from\s*"nsh";/);
    assert.match(src, /const rawItems = computed\(\(\):\s*CommandPaletteItemLike\[\]\s*=>\s*\{\s*if \(!commandPaletteOpen\(\)\) return \[\];/);
    assert.match(src, /const filtered = computed\(\(\) => filterAndGroupCommandPaletteItems\(rawItems\(\), query\(\)\)\);/);
    assert.match(src, /const activeHighlightId = computed\(\(\) => \{/);
    assert.match(
      src,
      /effect\(\(\) => \{\s*const open = commandPaletteOpen\(\);\s*if \(!open\) \{\s*return combobox\.scheduleSync\(\{\s*open:\s*false,[\s\S]*?activeOptionId:\s*undefined,\s*options:\s*\[\],\s*\}\);\s*\}\s*const items = filtered\(\)\.flatItems;\s*const activeId = activeHighlightId\(\);/,
    );
    assert.doesNotMatch(src, /sections\.flatMap/);
  });

  it("applies GeneralSettings theme changes immediately with clean persistence and preserves Settings accessibility contracts", async () => {
    const generalSrc = await readFile(join(REPO_ROOT, "src/components/settings/GeneralSettings.tsx"), "utf8");
    const settingsSrc = await readFile(join(REPO_ROOT, "src/components/Settings.tsx"), "utf8");
    const settingsIndexSrc = await readFile(join(REPO_ROOT, "src/settings/index.ts"), "utf8");
    const tabsSrc = await readFile(join(REPO_ROOT, "src/ui/tabs.tsx"), "utf8");
    assert.match(generalSrc, /setColorScheme\(nextTheme\)/);
    assert.match(generalSrc, /applyThemePreference\(nextTheme\)/);
    assert.match(generalSrc, /adoptGeneralSettings/);
    assert.match(generalSrc, /<RadioGroup/);
    assert.match(generalSrc, /<Radio/);
    assert.match(settingsSrc, /<Tabs\b/);
    assert.match(settingsSrc, /<Tab\b/);
    assert.match(settingsSrc, /<TabPanel\b/);
    assert.match(tabsSrc, /role="tabpanel"/);
    assert.match(settingsSrc, /if \(settingsSection\(\) !== "provider"\) return undefined;/);
    assert.match(settingsIndexSrc, /setColorScheme\(coreSettings\(\)\?\.theme \?\? "system"\)/);
    assert.equal(/\btext-primary(?!-foreground)\b/.test(generalSrc), false);
    assert.equal(/\btext-primary(?!-foreground)\b/.test(settingsSrc), false);
  });
});

describe("Modal error propagation & busy states", () => {
  it("rethrows offline and RPC errors in decideSuggestion, decideOutbox, createThread, createSession, and renameSession while preserving lastError", async () => {
    const storeSrc = await readFile(join(REPO_ROOT, "src/store.ts"), "utf8");
    const extractFn = (name) => {
      const start = storeSrc.indexOf(`export async function ${name}(`);
      assert.ok(start >= 0, `expected export async function ${name} in src/store.ts`);
      const nextExport = storeSrc.indexOf("\nexport ", start + 1);
      return storeSrc.slice(start, nextExport > start ? nextExport : undefined);
    };

    for (const fnName of ["decideSuggestion", "decideOutbox", "createThread", "createSession", "renameSession"]) {
      const body = extractFn(fnName);
      assert.match(body, /connectionState\(\) !== "online"\) throw new Error\("Forge Core 当前离线。"\)/, `${fnName} must throw when offline`);
      assert.match(body, /catch \(error\) \{\s*lastError\.set\(errorText\(error\)\);\s*throw error;/, `${fnName} must set lastError and rethrow`);
    }

    assert.match(storeSrc, /try \{\s*created = await createSession\(targetWorkspace, targetProjectId\);\s*\} catch \(error\) \{\s*showToast\(errorText\(error\), \{ tone: "danger" \}\);\s*return false;\s*\}/);
    assert.match(storeSrc, /try \{\s*await createSession\(targetWorkspace, targetProjectId\);\s*\} catch \(error\) \{\s*showToast\(errorText\(error\), \{ tone: "danger" \}\);\s*\}/);
  });

  it("wires inline role=alert errors and busy states in ProjectDialog, NewThreadDialog, PendingBoardDialog, WorkspaceBrowserDialog, and RenameThreadDialog", async () => {
    const projectSrc = await readFile(join(REPO_ROOT, "src/components/ProjectDialog.tsx"), "utf8");
    const projectAlertIndex = projectSrc.indexOf('role="alert"');
    const projectScrollIndex = projectSrc.indexOf("<Scroll");
    assert.ok(projectAlertIndex >= 0 && projectScrollIndex > projectAlertIndex, "ProjectDialog must render localError role=alert outside and above Scroll");
    const projectBeforeScroll = projectSrc.slice(0, projectScrollIndex);
    const projectAfterScroll = projectSrc.slice(projectScrollIndex);
    assert.match(projectBeforeScroll, /role="alert"[\s\S]{0,120}\{localError\(\)\}/, "ProjectDialog must render localError with role=alert above Scroll");
    assert.doesNotMatch(projectAfterScroll, /\{localError\(\)\}/, "ProjectDialog must not render localError inside Scroll");
    assert.match(projectAfterScroll, /role="alert"[^>]*>\{browseError\(\)\}/, "ProjectDialog inline browser error must render with role=alert");
    assert.match(projectSrc, /onPress=\{\(\) => localError\.set\(undefined\)\}/);
    assert.match(projectSrc, /chromeHeight:[^\n]*localError\(\) !== undefined/);

    const newThreadSrc = await readFile(join(REPO_ROOT, "src/components/NewThreadDialog.tsx"), "utf8");
    assert.doesNotMatch(newThreadSrc, /if \(engine\(\) === "forge" && connectionState\(\) !== "online"\) return;/);
    const newThreadAlertIndex = newThreadSrc.indexOf('role="alert"');
    const newThreadScrollIndex = newThreadSrc.indexOf("<Scroll");
    assert.ok(newThreadAlertIndex >= 0 && newThreadScrollIndex > newThreadAlertIndex, "NewThreadDialog must render role=alert outside and above Scroll");
    assert.equal(newThreadSrc.lastIndexOf('role="alert"') < newThreadScrollIndex, true, "NewThreadDialog must not render role=alert inside Scroll");
    assert.match(newThreadSrc, /onPress=\{\(\) => localError\.set\(undefined\)\}/);
    assert.match(newThreadSrc, /chromeHeight:[^\n]*localError\(\) !== undefined/);
    assert.match(newThreadSrc, /let repoRequestSeq = 0;/);
    assert.match(newThreadSrc, /const requestSeq = \+\+repoRequestSeq;/);
    assert.match(newThreadSrc, /if \(requestSeq !== repoRequestSeq \|\| !newThreadDialogOpen\(\)\) return;/);
    assert.match(newThreadSrc, /if \(requestSeq === repoRequestSeq && newThreadDialogOpen\(\)\) \{\s*repoLoading\.set\(false\);\s*\}/);
    assert.match(newThreadSrc, /busy=\{isBusy\("create"\)\}/);

    const pendingSrc = await readFile(join(REPO_ROOT, "src/components/PendingBoardDialog.tsx"), "utf8");
    assert.match(pendingSrc, /const activeAction = signal/);
    assert.match(pendingSrc, /const actionError = signal<string \| undefined>/);
    assert.match(pendingSrc, /role="alert"/);
    assert.match(pendingSrc, /busy=\{isActionBusy\("suggestion", item\(\)\.id, false\)\}/);
    assert.match(pendingSrc, /busy=\{isActionBusy\("suggestion", item\(\)\.id, true\)\}/);
    assert.match(pendingSrc, /busy=\{isActionBusy\("outbox", item\(\)\.id, false\)\}/);
    assert.match(pendingSrc, /busy=\{isActionBusy\("outbox", item\(\)\.id, true\)\}/);
    assert.doesNotMatch(pendingSrc, /onPress=\{\(\) => void decide(?:Suggestion|Outbox)\(/);

    const dialogsSrc = await readFile(join(REPO_ROOT, "src/components/Dialogs.tsx"), "utf8");
    assert.match(dialogsSrc, /await createSession\(currentPath\);\s*registerWorkspace\(currentPath\);\s*close\(\);/);
    assert.match(dialogsSrc, /busy=\{submitting\(\) \|\| isBusy\("create"\)\}/);
    assert.match(dialogsSrc, /await renameSession\(id, title\);\s*close\(\);/);
    assert.match(dialogsSrc, /busy=\{submitting\(\) \|\| isBusy\("sessionOp"\)\}/);
    assert.match(dialogsSrc, /role="alert"/, "WorkspaceBrowserDialog must render role=alert");
    assert.match(dialogsSrc, /<FormField[\s\S]*?error=\{localError\(\)\}/, "RenameThreadDialog must delegate role=alert error rendering to FormField");
    assert.equal(/\btext-primary(?!-foreground)\b/.test(dialogsSrc), false);
  });

  it("catches rejections in non-modal callers (CommandPalette, Transcript, ChangesTab) and shows danger toasts", async () => {
    const paletteSrc = await readFile(join(REPO_ROOT, "src/components/CommandPalette.tsx"), "utf8");
    assert.match(paletteSrc, /createSession\(\)\.catch\(\(error\) => \{\s*showToast\(errorText\(error\), \{ tone: "danger" \}\);/);
    assert.match(paletteSrc, /createThread\(\{ isolation: "scratch" \}\)\.catch\(\(error\) => \{\s*showToast\(errorText\(error\), \{ tone: "danger" \}\);/);

    const transcriptSrc = await readFile(join(REPO_ROOT, "src/components/Transcript.tsx"), "utf8");
    assert.match(transcriptSrc, /createThread\(\{ engine: "pty", ptyPreset: preset\(\)\.id, isolation: "shared" \}\)\.catch\(\(error\) => \{\s*showToast\(errorText\(error\), \{ tone: "danger" \}\);/);

    const changesSrc = await readFile(join(REPO_ROOT, "src/components/review/ChangesTab.tsx"), "utf8");
    assert.match(changesSrc, /decideOutbox\(item\(\)\.id, false\)\.catch\(\(error\) => \{\s*showToast\(errorText\(error\), \{ tone: "danger" \}\);/);
    assert.match(changesSrc, /decideOutbox\(item\(\)\.id, true\)\.catch\(\(error\) => \{\s*showToast\(errorText\(error\), \{ tone: "danger" \}\);/);
  });
});

describe("Tool-loop refresh decoupling & session summary coalescing contracts", () => {
  it("decouples tool_started from queueRefresh, defers overlapping session refreshes, gates refreshInputQueue, and coalesces summary updatedAt writes", async () => {
    const storeSrc = await readFile(join(REPO_ROOT, "src/store.ts"), "utf8");

    // 1. tool_started must not call queueRefresh; tool_finished must keep queueRefresh.
    const toolStartedIdx = storeSrc.indexOf('if (event.type === "tool_started")');
    const toolFinishedIdx = storeSrc.indexOf('if (event.type === "tool_finished")');
    assert.ok(toolStartedIdx > 0 && toolFinishedIdx > toolStartedIdx);
    const toolStartedBlock = storeSrc.slice(toolStartedIdx, toolFinishedIdx);
    assert.doesNotMatch(toolStartedBlock, /queueRefresh\(/, "tool_started must not call queueRefresh");

    const nextBranchAfterToolFinished = storeSrc.indexOf('if (event.type === "permission_changed"', toolFinishedIdx);
    const toolFinishedBlock = storeSrc.slice(toolFinishedIdx, nextBranchAfterToolFinished);
    assert.match(toolFinishedBlock, /queueRefresh\(pending, sessionId\)/, "tool_finished must keep queueRefresh");

    // 2. Overlapping fetchSessionPage calls are deferred while in flight.
    assert.match(storeSrc, /const sessionRefreshInFlight = new Map<string, number>\(\)/);
    assert.match(storeSrc, /const sessionRefreshDeferred = new Set<string>\(\)/);
    assert.match(storeSrc, /if \(isSessionRefreshInFlight\(sessionId\)\) \{\s*sessionRefreshDeferred\.add\(sessionId\);/);

    // 3. refreshInputQueue is decoupled from working-status polling in refreshSession.
    const refreshSessionStart = storeSrc.indexOf("export async function refreshSession(");
    const syncHostStateStart = storeSrc.indexOf("export async function syncHostState(");
    const refreshSessionBody = storeSrc.slice(refreshSessionStart, syncHostStateStart);
    assert.match(refreshSessionBody, /const hasQueuedInputs = \(inputQueues\(\)\[sessionId\]\?\.items\.length \?\? 0\) > 0;/);
    assert.match(refreshSessionBody, /if \(sessionId === activeSessionId\(\) && hasQueuedInputs\) \{\s*void refreshInputQueue\(sessionId\);/);
    assert.match(storeSrc, /queueInputQueueRefresh\(pending, sessionId\)/);

    // 4. Timestamp-only host updates coalesce and updateSummary guards against no-op patches.
    assert.match(storeSrc, /const SUMMARY_TIMESTAMP_COALESCE_MS = 1500/);
    assert.match(storeSrc, /function hasSessionSummaryDiff\(/);
    assert.match(storeSrc, /if \(!isDelta && event\.timestamp\) scheduleSummaryUpdatedAt\(sessionId, event\.timestamp\);/);
  });
});


