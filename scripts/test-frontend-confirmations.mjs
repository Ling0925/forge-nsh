import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "nsh") {
      return { url: "nsh-confirm-test-runtime:nsh", shortCircuit: true };
    }
    if (specifier === "nsh/base") {
      return { url: "nsh-confirm-test-runtime:nsh-base", shortCircuit: true };
    }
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
  load(url, context, nextLoad) {
    if (url === "nsh-confirm-test-runtime:nsh") {
      return {
        format: "module",
        shortCircuit: true,
        source: `
let activeObserver = null;
let batchDepth = 0;
const pendingEffects = new Set();

function runEffect(eff) {
  for (const deps of eff.deps) deps.delete(eff);
  eff.deps.clear();
  if (eff.disposed) return;
  const prev = activeObserver;
  activeObserver = eff;
  try {
    if (typeof eff.cleanup === "function") eff.cleanup();
    eff.cleanup = eff.fn();
  } finally {
    activeObserver = prev;
  }
}

function flushEffects() {
  if (batchDepth > 0) return;
  while (pendingEffects.size > 0) {
    const queue = Array.from(pendingEffects);
    pendingEffects.clear();
    for (const eff of queue) {
      if (!eff.disposed) runEffect(eff);
    }
  }
}

export function signal(initial, options) {
  let value = initial;
  const subs = new Set();
  const equals = options && "equals" in options ? options.equals : Object.is;
  function read() {
    if (activeObserver) {
      subs.add(activeObserver);
      activeObserver.deps.add(subs);
    }
    return value;
  }
  read.set = (next) => {
    if (equals !== false && (typeof equals === "function" ? equals(value, next) : value === next)) return;
    value = next;
    for (const sub of Array.from(subs)) pendingEffects.add(sub);
    flushEffects();
  };
  read.update = (fn) => read.set(fn(value));
  return read;
}

export function computed(fn) {
  return () => fn(undefined);
}

export function effect(fn) {
  const eff = { fn, deps: new Set(), cleanup: undefined, disposed: false };
  runEffect(eff);
  return () => {
    eff.disposed = true;
    for (const deps of eff.deps) deps.delete(eff);
    eff.deps.clear();
    if (typeof eff.cleanup === "function") eff.cleanup();
  };
}

export function batch(fn) {
  batchDepth += 1;
  try {
    return fn();
  } finally {
    batchDepth -= 1;
    if (batchDepth === 0) flushEffects();
  }
}

export function untracked(fn) {
  const prev = activeObserver;
  activeObserver = null;
  try {
    return fn();
  } finally {
    activeObserver = prev;
  }
}

export function setTheme() {}
export function setColorScheme() {}
export function token(name) { return "var(--" + name + ")"; }
export const colorScheme = signal("dark");
export const horizontalSizeClass = signal("regular");
export const Storage = { get: async () => null, set: async () => {}, remove: async () => {} };
export const Clipboard = { writeText: async () => "copied", readText: async () => "" };
export const UrlScheme = { url: () => undefined };
`,
      };
    }
    if (url === "nsh-confirm-test-runtime:nsh-base") {
      return {
        format: "module",
        shortCircuit: true,
        source: `export const AlertDialog = () => null;`,
      };
    }
    return nextLoad(url, context);
  },
});

function makePane(id, title = `Pane ${id}`) {
  return {
    id,
    threadId: "sess-1",
    workspace: "/tmp/ws",
    cwd: "/tmp/ws",
    preset: "shell",
    title,
    command: "/bin/bash",
    cols: 120,
    rows: 32,
    state: "idle",
    reason: "Ready",
    fgComm: "bash",
    exited: false,
    exitCode: null,
    createdAt: "2026-12-19T00:00:00.000Z",
    updatedAt: "2026-12-19T00:00:00.000Z",
  };
}

describe("pty-store closePane awaits ptyKillPane and preserves state on failure", () => {
  it("keeps pane visible with busy state while kill is in flight, then removes on success", async () => {
    const ptyStore = await import("../src/pty-store.ts");
    const { activePaneId, closePane, isPaneBusy, ptyPanes, secondaryPaneId, zoomedPaneId } = ptyStore;

    const p1 = makePane("p1", "Shell 1");
    const p2 = makePane("p2", "Shell 2");
    ptyPanes.set([p1, p2]);
    activePaneId.set("p1");
    secondaryPaneId.set("p2");
    zoomedPaneId.set("p1");

    let resolveKill;
    const origFetch = globalThis.fetch;
    globalThis.fetch = () =>
      new Promise((resolve) => {
        resolveKill = () =>
          resolve(new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } }));
      });

    try {
      const pending = closePane("p1");
      assert.equal(isPaneBusy("p1"), true, "pane should be marked busy while kill is pending");
      assert.deepEqual(ptyPanes().map((p) => p.id), ["p1", "p2"], "pane must remain visible until kill succeeds");
      assert.equal(activePaneId(), "p1");
      assert.equal(zoomedPaneId(), "p1");

      resolveKill();
      await pending;

      assert.equal(isPaneBusy("p1"), false, "busy flag should clear after kill succeeds");
      assert.deepEqual(ptyPanes().map((p) => p.id), ["p2"], "pane should be removed after kill resolves");
      assert.equal(activePaneId(), "p2", "active pane should fall back to secondary pane");
      assert.equal(zoomedPaneId(), undefined, "zoomed pane should clear when removed");
    } finally {
      globalThis.fetch = origFetch;
      ptyPanes.set([]);
      activePaneId.set(undefined);
      secondaryPaneId.set(undefined);
      zoomedPaneId.set(undefined);
    }
  });

  it("retains pane and focus state and shows a danger toast when ptyKillPane fails", async () => {
    const ptyStore = await import("../src/pty-store.ts");
    const toastMod = await import("../src/toast.ts");
    const { activePaneId, closePane, isPaneBusy, ptyPanes, zoomedPaneId } = ptyStore;
    const { dismissToast, toasts } = toastMod;

    for (const t of toasts()) dismissToast(t.id);
    const p1 = makePane("p-fail", "Protected Shell");
    ptyPanes.set([p1]);
    activePaneId.set("p-fail");
    zoomedPaneId.set("p-fail");

    const origFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ error: "kill denied" }), { status: 500, headers: { "content-type": "application/json" } });

    try {
      await closePane("p-fail");
      assert.equal(isPaneBusy("p-fail"), false, "busy flag should clear after failure");
      assert.deepEqual(ptyPanes().map((p) => p.id), ["p-fail"], "failed kill must leave pane in ptyPanes");
      assert.equal(activePaneId(), "p-fail", "failed kill must preserve activePaneId");
      assert.equal(zoomedPaneId(), "p-fail", "failed kill must preserve zoomedPaneId");
      const lastToast = toasts().at(-1);
      assert.ok(lastToast, "expected an error toast on kill failure");
      assert.equal(lastToast.tone, "danger");
      assert.match(lastToast.message, /关闭终端失败/);
    } finally {
      globalThis.fetch = origFetch;
      for (const t of toasts()) dismissToast(t.id);
      ptyPanes.set([]);
      activePaneId.set(undefined);
      zoomedPaneId.set(undefined);
    }
  });
});

describe("isExpandableApprovalCommand", () => {
  it("detects multi-line and long single-line commands accurately", async () => {
    const { isExpandableApprovalCommand } = await import("../src/transcript-actions.ts");
    assert.equal(isExpandableApprovalCommand(undefined), false);
    assert.equal(isExpandableApprovalCommand(""), false);
    assert.equal(isExpandableApprovalCommand("   "), false);
    assert.equal(isExpandableApprovalCommand("git status --short"), false);
    assert.equal(isExpandableApprovalCommand("npm test\nnpm run build"), true);
    assert.equal(isExpandableApprovalCommand("line1\r\nline2"), true);
    assert.equal(isExpandableApprovalCommand("x".repeat(120)), false);
    assert.equal(isExpandableApprovalCommand("x".repeat(121)), true);
  });
});

describe("Inline confirmation & expandable command preview UI contracts", () => {
  it("exports InlineConfirm from src/ui with Escape disarming and Cancel/Confirm buttons", async () => {
    const inlineConfirm = await readFile(join(REPO_ROOT, "src/ui/inline-confirm.tsx"), "utf8");
    const uiIndex = await readFile(join(REPO_ROOT, "src/ui/index.ts"), "utf8");
    assert.match(uiIndex, /export \{ InlineConfirm, type InlineConfirmProps \} from "\.\/inline-confirm";/);
    assert.match(inlineConfirm, /keymap\.bind\("escape", disarm, \{ when: "always", overFocused: true \}\)/);
    assert.match(inlineConfirm, /onKeyDown=\{handleKeyDown\}/);
    assert.match(inlineConfirm, /props\.cancelLabel \?\? "取消"/);
    assert.match(inlineConfirm, /variant=\{props\.confirmVariant \?\? "danger"\}/);
    assert.match(inlineConfirm, /flex-row flex-wrap items-center/);
  });

  it("guards SecuritySettings actions, keeps Settings open on revoke-all, and catches logout errors", async () => {
    const src = await readFile(join(REPO_ROOT, "src/components/settings/SecuritySettings.tsx"), "utf8");
    const appSrc = await readFile(join(REPO_ROOT, "App.tsx"), "utf8");
    const storeSrc = await readFile(join(REPO_ROOT, "src/store.ts"), "utf8");

    assert.match(src, /const confirmAction = signal<string \| undefined>\(\);/);
    assert.match(src, /confirmLabel=\{device\(\)\.current \? "确认吊销当前设备" : "确认吊销"\}/);
    assert.match(src, /armed=\{confirmAction\(\) === "logout"\}/);
    assert.match(src, /armed=\{confirmAction\(\) === "revoke-all"\}/);

    const revokeAllBlock = src.slice(src.indexOf("const handleRevokeAll"), src.indexOf("const dismissRevokedPairingCode"));
    assert.ok(!revokeAllBlock.includes("closeSettings()"), "handleRevokeAll must not call closeSettings() immediately");
    assert.match(revokeAllBlock, /holdPairingGate\.set\(true\)/);
    assert.match(revokeAllBlock, /revokedPairingCode\.set\(res\.pairingCode\)/);

    const logoutBlock = src.slice(src.indexOf("const handleLogout"), src.indexOf("return ("));
    assert.match(logoutBlock, /catch \(err\)[\s\S]*error\.set\(errorText\(err\)\)/);
    assert.match(logoutBlock, /finally[\s\S]*busy\.set\(false\)/);

    assert.match(appSrc, /!holdPairingGate\(\)/);
    assert.match(storeSrc, /export function closeSettings\(\): void \{[\s\S]*holdPairingGate\.set\(false\);/);
  });

  it("guards AgentsTab terminal close with single-armed InlineConfirm and busy state", async () => {
    const src = await readFile(join(REPO_ROOT, "src/components/review/AgentsTab.tsx"), "utf8");
    assert.match(src, /const confirmClosePaneId = signal<string \| undefined>\(\);/);
    assert.match(src, /armed=\{confirmClosePaneId\(\) === pane\(\)\.id\}/);
    assert.match(src, /busy=\{isPaneBusy\(pane\(\)\.id\)\}/);
    assert.match(src, /onConfirm=\{\(\) => void closePane\(pane\(\)\.id\)\}/);
  });

  it("guards both checkpoint restores and file discard in ChangesTab with InlineConfirm", async () => {
    const src = await readFile(join(REPO_ROOT, "src/components/review/ChangesTab.tsx"), "utf8");
    const restoreMatches = src.match(/armed=\{confirmAction\(\) === `restore:\$\{selectedCheckpoint\(\)!\.id\}`\}/g) ?? [];
    assert.equal(restoreMatches.length, 2, "both checkpoint restore controls must use InlineConfirm");
    assert.match(src, /armed=\{confirmAction\(\) === `discard:\$\{activeFile\(\)!\.path\}`\}/);
    assert.match(src, /confirmAction\.set\(undefined\)/);
  });

  it("adds expandable scrollable monospace command preview in DispatcherNoticeCard", async () => {
    const src = await readFile(join(REPO_ROOT, "src/components/transcript/BotCards.tsx"), "utf8");
    assert.match(src, /isExpandableApprovalCommand\(notice\(\)\.approval\?\.command\)/);
    assert.match(src, /<Scroll style=\{\{ maxHeight: 240 \}\} contentClass="px-3 py-2">/);
    assert.match(src, /label=\{commandExpanded\(\) \? "收起命令" : "展开完整命令"\}/);
  });

  it("supports expandable selectable command preview, offline guards, and per-action busy state in ApprovalCard", async () => {
    const src = await readFile(join(REPO_ROOT, "src/components/Composer.tsx"), "utf8");
    assert.match(src, /import \{ isExpandableApprovalCommand \} from "\.\.\/transcript-actions";/);

    const cardStart = src.indexOf("function ApprovalCard()");
    const cardEnd = src.indexOf("function AdvisorAlertBar()");
    assert.ok(cardStart >= 0 && cardEnd > cardStart, "ApprovalCard definition must exist in Composer.tsx");
    const cardSrc = src.slice(cardStart, cardEnd);

    assert.ok(!cardSrc.includes("oneLine("), "ApprovalCard must not flatten/truncate commands with oneLine");
    assert.match(cardSrc, /const fullCommand = \(\) => approval\(\)\?\.command\?\.join\(" "\) \?\? "";/);
    assert.match(cardSrc, /const expandableCommand = \(\) => isExpandableApprovalCommand\(fullCommand\(\)\);/);
    assert.match(cardSrc, /effect\(\(\) => \{\s*approvalId\(\);\s*commandExpanded\.set\(false\);\s*\}\);/);
    assert.match(cardSrc, /style=\{\{ numberOfLines: 2, textOverflow: "ellipsis" \}\}/);
    assert.match(cardSrc, /<Scroll style=\{\{ maxHeight: 240 \}\} contentClass="px-3 py-2">/);
    assert.match(cardSrc, /<View selectable>/);
    assert.match(cardSrc, /selection:bg-selection/);
    assert.match(cardSrc, /label=\{commandExpanded\(\) \? "收起命令" : "展开完整命令"\}/);

    assert.match(
      cardSrc,
      /const busy = \(\) => isBusy\("approval_approve"\) \|\| isBusy\("approval_reject"\) \|\| isBusy\("permission"\);/,
    );
    assert.match(cardSrc, /busy=\{isBusy\("approval_reject"\)\}/);
    assert.match(cardSrc, /busy=\{isBusy\("approval_approve"\)\}/);
    assert.match(cardSrc, /busy=\{isBusy\("permission"\)\}/);

    const offlineDisabledMatches = cardSrc.match(/disabled=\{busy\(\) \|\| connectionState\(\) !== "online"\}/g) ?? [];
    assert.equal(offlineDisabledMatches.length, 3, "all three ApprovalCard action buttons must be disabled when offline");
  });

  it("splits approval busy keys and guards answerApproval, setPermissionMode, and enableAutoAndApprove offline in store.ts", async () => {
    const storeSrc = await readFile(join(REPO_ROOT, "src/store.ts"), "utf8");

    const busyTypeStart = storeSrc.indexOf("export type BusyAction =");
    const busyTypeEnd = storeSrc.indexOf(";", busyTypeStart);
    assert.ok(busyTypeStart >= 0 && busyTypeEnd > busyTypeStart, "BusyAction type must exist");
    const busyTypeSrc = storeSrc.slice(busyTypeStart, busyTypeEnd);
    assert.match(busyTypeSrc, /"approval_approve"/);
    assert.match(busyTypeSrc, /"approval_reject"/);
    assert.doesNotMatch(busyTypeSrc, /"approval"(?!_)/);

    const permStart = storeSrc.indexOf("export async function setPermissionMode(");
    const permEnd = storeSrc.indexOf("export async function enableAutoAndApprove(", permStart);
    assert.ok(permStart >= 0 && permEnd > permStart, "setPermissionMode must exist");
    const permSrc = storeSrc.slice(permStart, permEnd);
    assert.match(permSrc, /if \(connectionState\(\) !== "online"\) return "offline";/);
    assert.match(permSrc, /if \(isBusy\("permission"\)\) return "busy";/);

    const autoEnd = storeSrc.indexOf("export function closeSettings(", permEnd);
    assert.ok(autoEnd > permEnd, "enableAutoAndApprove must exist");
    const autoSrc = storeSrc.slice(permEnd, autoEnd);
    assert.match(autoSrc, /if \(connectionState\(\) !== "online"\) return;/);

    const approvalStart = storeSrc.indexOf("export async function answerApproval(");
    const approvalEnd = storeSrc.indexOf("function appendLimited(", approvalStart);
    assert.ok(approvalStart >= 0 && approvalEnd > approvalStart, "answerApproval must exist");
    const approvalSrc = storeSrc.slice(approvalStart, approvalEnd);
    assert.match(approvalSrc, /if \(connectionState\(\) !== "online"\) return;/);
    assert.match(
      approvalSrc,
      /if \(!run\.runId \|\| !approval \|\| isBusy\("approval_approve"\) \|\| isBusy\("approval_reject"\)\) return;/,
    );
    assert.match(approvalSrc, /const busyKey: BusyAction = approved \? "approval_approve" : "approval_reject";/);
    assert.match(approvalSrc, /setBusy\(busyKey, true\);/);
    assert.match(approvalSrc, /setBusy\(busyKey, false\);/);
  });

  it("guards InfoTab worktree removal controls with single-armed InlineConfirm and activeSessionId reset", async () => {
    const src = await readFile(join(REPO_ROOT, "src/components/Inspector.tsx"), "utf8");
    const infoStart = src.indexOf("function InfoTab()");
    const infoEnd = src.indexOf("const REVIEW_TABS:");
    assert.ok(infoStart >= 0 && infoEnd > infoStart, "InfoTab must exist in Inspector.tsx");
    const infoSrc = src.slice(infoStart, infoEnd);

    assert.match(infoSrc, /const confirmAction = signal<string \| undefined>\(\);/);
    assert.match(infoSrc, /effect\(\(\) => \{\s*activeSessionId\(\);\s*confirmAction\.set\(undefined\);\s*\}\);/);
    assert.match(infoSrc, /armed=\{confirmAction\(\) === `thread:\$\{activeSessionId\(\)\}`\}/);
    assert.match(infoSrc, /armed=\{confirmAction\(\) === `worktree:\$\{wt\(\)\.path\}`\}/);
    assert.match(infoSrc, /onConfirm=\{\(\) => void removeRepoWorktree\(wt\(\)\.path\)\}/);
    assert.doesNotMatch(infoSrc, /onPress=\{\(\) => void removeRepoWorktree/);
    assert.doesNotMatch(infoSrc, /onPress=\{\(\) => \{[\s\S]{0,120}removeWorktreeForThread/);
  });

  it("guards TerminalDock and TerminalPane closePane controls with terminal-surface InlineConfirm", async () => {
    const dockSrc = await readFile(join(REPO_ROOT, "src/components/terminal/TerminalDock.tsx"), "utf8");
    assert.match(dockSrc, /const confirmClosePaneId = signal<string \| undefined>\(\);/);
    assert.match(dockSrc, /effect\(\(\) => \{\s*focusedPaneId\(\);\s*confirmClosePaneId\.set\(undefined\);\s*\}\);/);
    assert.match(dockSrc, /armed=\{confirmClosePaneId\(\) === focusedPane\(\)!\.id\}/);
    assert.match(dockSrc, /surface="terminal"/);
    assert.match(dockSrc, /onConfirm=\{\(\) => void closePane\(focusedPane\(\)!\.id\)\}/);
    assert.doesNotMatch(dockSrc, /onPress=\{\(\) => void closePane/);

    const paneSrc = await readFile(join(REPO_ROOT, "src/components/terminal/TerminalPane.tsx"), "utf8");
    assert.match(paneSrc, /const confirmCloseArmed = signal\(false\);/);
    assert.match(paneSrc, /effect\(\(\) => \{\s*props\.paneId;\s*confirmCloseArmed\.set\(false\);\s*\}\);/);
    assert.match(paneSrc, /armed=\{confirmCloseArmed\(\)\}/);
    assert.match(paneSrc, /surface="terminal"/);
    assert.match(paneSrc, /onConfirm=\{\(\) => void closePane\(props\.paneId\)\}/);
    assert.doesNotMatch(paneSrc, /onPress=\{\(\) => void closePane/);
  });

  it("guards Sidebar standalone terminal close with InlineConfirm (visible while armed) and routes menu worktree removal to modal", async () => {
    const sidebarSrc = await readFile(join(REPO_ROOT, "src/components/Sidebar.tsx"), "utf8");
    assert.match(sidebarSrc, /const confirmClosePaneId = signal<string \| undefined>\(\);/);
    assert.match(sidebarSrc, /confirmClosePaneId\(\) === pane\(\)\.id\s*\?\s*"shrink-0 pr-1 opacity-100 pointer-events-auto"/);
    assert.match(sidebarSrc, /armed=\{confirmClosePaneId\(\) === pane\(\)\.id\}/);
    assert.match(sidebarSrc, /onConfirm=\{\(\) => void closePane\(pane\(\)\.id\)\}/);
    assert.doesNotMatch(sidebarSrc, /onPress=\{\(\) => void closePane/);
    assert.match(sidebarSrc, /onSelect: \(\) => removeWorktreeTargetSessionId\.set\(session\.id\)/);
    assert.doesNotMatch(sidebarSrc, /removeWorktreeForThread/);

    const headerSrc = await readFile(join(REPO_ROOT, "src/components/CenterHeader.tsx"), "utf8");
    assert.match(headerSrc, /removeWorktreeTargetSessionId\.set\(id\)/);
    assert.doesNotMatch(headerSrc, /removeWorktreeForThread/);
  });

  it("mounts RemoveWorktreeDialog in App.tsx and shows thread title, worktree path, active pane count, and effect in Dialogs.tsx", async () => {
    const dialogsSrc = await readFile(join(REPO_ROOT, "src/components/Dialogs.tsx"), "utf8");
    const appSrc = await readFile(join(REPO_ROOT, "App.tsx"), "utf8");

    const dialogStart = dialogsSrc.indexOf("export function RemoveWorktreeDialog()");
    assert.ok(dialogStart >= 0, "RemoveWorktreeDialog must be exported from Dialogs.tsx");
    const dialogSrc = dialogsSrc.slice(dialogStart);

    assert.match(dialogSrc, /open=\{removeWorktreeTargetSessionId\(\) !== undefined\}/);
    assert.match(dialogSrc, /initialFocusRef=\{\(\) => cancelButtonRef\}/);
    assert.match(dialogSrc, /panesForThread\(id\)\.length/);
    assert.match(dialogSrc, /threadTitle\(\)/);
    assert.match(dialogSrc, /worktreePath\(\)/);
    assert.match(dialogSrc, /activePaneCount\(\)/);
    assert.match(dialogSrc, /isPtyOnly\(\)/);
    assert.match(dialogSrc, /await removeWorktreeForThread\(id\)/);

    assert.match(appSrc, /RemoveWorktreeDialog/);
    assert.match(appSrc, /<RemoveWorktreeDialog \/>/);
  });
});

describe("Worktree removal toasts and modal registration", () => {
  it("emits a primary toast on removeRepoWorktree success and a danger toast on failure", async () => {
    const reviewStore = await import("../src/review-store.ts");
    const toastMod = await import("../src/toast.ts");
    const { gitActionBusy, gitActionError, gitActionMessage, gitRepoData, removeRepoWorktree } = reviewStore;
    const { dismissToast, toasts } = toastMod;

    for (const t of toasts()) dismissToast(t.id);
    gitRepoData.set({
      isGitRepo: true,
      repoRoot: "/tmp/repo",
      branches: ["main"],
      worktrees: [
        { path: "/tmp/repo", branch: "main" },
        { path: "/tmp/repo/.worktrees/feat-a", branch: "feat-a" },
      ],
    });

    const origFetch = globalThis.fetch;
    try {
      // Success path
      globalThis.fetch = async (url) => {
        if (String(url).includes("/api/git/worktree/remove")) {
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      };

      const ok = await removeRepoWorktree("/tmp/repo/.worktrees/feat-a");
      assert.equal(ok, true);
      assert.equal(gitActionBusy(), false);
      assert.equal(gitActionError(), undefined);
      assert.match(gitActionMessage() ?? "", /已移除工作树 feat-a/);
      const successToast = toasts().at(-1);
      assert.ok(successToast, "expected a success toast from removeRepoWorktree");
      assert.equal(successToast.tone, "primary");
      assert.match(successToast.message, /已移除工作树 feat-a/);

      // Failure path
      globalThis.fetch = async () =>
        new Response(JSON.stringify({ error: "worktree has uncommitted changes" }), {
          status: 500,
          headers: { "content-type": "application/json" },
        });

      const failed = await removeRepoWorktree("/tmp/repo/.worktrees/feat-a");
      assert.equal(failed, false);
      assert.equal(gitActionBusy(), false);
      assert.match(gitActionError() ?? "", /worktree has uncommitted changes/);
      const dangerToast = toasts().at(-1);
      assert.ok(dangerToast, "expected a danger toast from failing removeRepoWorktree");
      assert.equal(dangerToast.tone, "danger");
      assert.match(dangerToast.message, /worktree has uncommitted changes/);
    } finally {
      globalThis.fetch = origFetch;
      for (const t of toasts()) dismissToast(t.id);
      gitRepoData.set(undefined);
      gitActionError.set(undefined);
      gitActionMessage.set(undefined);
    }
  });

  it("registers removeWorktreeTargetSessionId in closeAllModals and emits toasts from removeWorktreeForThread", async () => {
    const store = await import("../src/store.ts");
    const toastMod = await import("../src/toast.ts");
    const {
      closeAllModals,
      lastError,
      removeWorktreeForThread,
      removeWorktreeTargetSessionId,
      threadMetaMap,
    } = store;
    const { dismissToast, toasts } = toastMod;

    removeWorktreeTargetSessionId.set("sess-wt-1");
    closeAllModals("removeWorktree");
    assert.equal(removeWorktreeTargetSessionId(), "sess-wt-1");
    closeAllModals();
    assert.equal(removeWorktreeTargetSessionId(), undefined);

    for (const t of toasts()) dismissToast(t.id);
    threadMetaMap.set({
      "sess-wt-1": {
        sessionId: "sess-wt-1",
        workspace: "/tmp/repo",
        repoRoot: "/tmp/repo",
        isolation: "worktree",
        worktreePath: "/tmp/repo/.worktrees/wt-1",
        branch: "feat/wt-1",
        kind: "pty",
        title: "Worktree Thread",
      },
    });

    const origFetch = globalThis.fetch;
    try {
      // Failure path first (so thread meta remains intact for success path)
      globalThis.fetch = async () =>
        new Response(JSON.stringify({ error: "git worktree remove failed" }), {
          status: 500,
          headers: { "content-type": "application/json" },
        });

      const failRes = await removeWorktreeForThread("sess-wt-1");
      assert.equal(failRes, false);
      assert.match(lastError() ?? "", /git worktree remove failed/);
      const errToast = toasts().at(-1);
      assert.ok(errToast, "expected danger toast on removeWorktreeForThread failure");
      assert.equal(errToast.tone, "danger");
      assert.match(errToast.message, /移除工作树失败/);
      assert.match(errToast.message, /git worktree remove failed/);

      // Success path
      globalThis.fetch = async () =>
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });

      const okRes = await removeWorktreeForThread("sess-wt-1");
      assert.equal(okRes, true);
      const okToast = toasts().at(-1);
      assert.ok(okToast, "expected primary toast on removeWorktreeForThread success");
      assert.equal(okToast.tone, "primary");
      assert.match(okToast.message, /已移除工作树 wt-1/);
    } finally {
      globalThis.fetch = origFetch;
      for (const t of toasts()) dismissToast(t.id);
      threadMetaMap.set({});
      lastError.set(undefined);
    }
  });
});
