import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { dirname, join } from "node:path";
import { beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "nsh") {
      return { url: "nsh-live-region-test-runtime:nsh", shortCircuit: true };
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
    if (url === "nsh-live-region-test-runtime:nsh") {
      return {
        format: "module",
        shortCircuit: true,
        source: `
export function signal(initial) {
  let value = initial;
  function read() { return value; }
  read.set = (next) => { value = next; };
  read.update = (fn) => { value = fn(value); };
  return read;
}
export function effect(fn) {
  const cleanup = fn();
  return () => { if (typeof cleanup === "function") cleanup(); };
}
export function split(props, keys) {
  const own = {};
  const rest = {};
  const set = new Set(keys);
  for (const [k, v] of Object.entries(props)) {
    if (set.has(k)) own[k] = v;
    else rest[k] = v;
  }
  return [own, rest];
}
export const Text = () => null;
export const View = () => null;
`,
      };
    }
    return nextLoad(url, context);
  },
});

const {
  clearAllToasts,
  dismissToast,
  getToastPauseReasons,
  isToastPaused,
  pauseToast,
  resumeToast,
  showToast,
  toasts,
} = await import("../src/toast.ts");

describe("toast.ts: reference-counted pause reasons & action-bearing persistence", () => {
  beforeEach(() => {
    clearAllToasts();
  });

  it("auto-dismisses neutral/primary toasts after 3000ms and danger toasts after 5000ms", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });

    const neutralId = showToast("已保存设置");
    const primaryId = showToast("已重新连接", { tone: "primary" });
    const dangerId = showToast("连接失败", { tone: "danger" });

    assert.equal(toasts().length, 3);
    assert.deepEqual(
      toasts().map((item) => item.id),
      [neutralId, primaryId, dangerId],
    );

    t.mock.timers.tick(2999);
    assert.equal(toasts().length, 3);

    t.mock.timers.tick(1);
    assert.deepEqual(
      toasts().map((item) => item.id),
      [dangerId],
    );

    t.mock.timers.tick(1999);
    assert.deepEqual(
      toasts().map((item) => item.id),
      [dangerId],
    );

    t.mock.timers.tick(1);
    assert.equal(toasts().length, 0);
  });

  it("does not auto-dismiss action-bearing toasts after 3000ms or 5000ms", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });

    let acted = false;
    const actionId = showToast("待审批 · 部署任务", {
      tone: "primary",
      actionLabel: "打开",
      onAction: () => {
        acted = true;
      },
    });
    const dangerActionId = showToast("执行失败 · 构建任务", {
      tone: "danger",
      actionLabel: "查看",
      onAction: () => {},
    });

    t.mock.timers.tick(60_000);
    assert.deepEqual(
      toasts().map((item) => item.id),
      [actionId, dangerActionId],
    );
    assert.equal(acted, false);

    dismissToast(actionId);
    dismissToast(dangerActionId);
    assert.equal(toasts().length, 0);
  });

  it("keeps toast paused while either hover or focus is active and resumes only when both clear", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });

    const id = showToast("已复制 CLI 命令");
    t.mock.timers.tick(1000);

    // Mouse enters -> paused by hover
    pauseToast(id, "hover");
    assert.equal(isToastPaused(id), true);
    assert.deepEqual(getToastPauseReasons(id), ["hover"]);

    // Keyboard focuses a button inside the toast while hovered -> both reasons tracked
    pauseToast(id, "focus");
    assert.equal(isToastPaused(id), true);
    assert.deepEqual(new Set(getToastPauseReasons(id)), new Set(["hover", "focus"]));

    // Mouse leaves while focus remains -> must stay paused!
    resumeToast(id, "hover");
    assert.equal(isToastPaused(id), true);
    assert.deepEqual(getToastPauseReasons(id), ["focus"]);

    t.mock.timers.tick(10_000);
    assert.equal(toasts().length, 1);

    // Focus leaves -> both reasons cleared, resumes remaining ~2000ms
    resumeToast(id, "focus");
    assert.equal(isToastPaused(id), false);
    assert.deepEqual(getToastPauseReasons(id), []);

    t.mock.timers.tick(1999);
    assert.equal(toasts().length, 1);

    t.mock.timers.tick(1);
    assert.equal(toasts().length, 0);
  });

  it("handles focus-then-hover order symmetrically and cleans up pause state on dismiss/eviction", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });

    const id1 = showToast("通知 1");
    pauseToast(id1, "focus");
    pauseToast(id1, "hover");

    // Focus leaves while hovered -> stays paused
    resumeToast(id1, "focus");
    assert.equal(isToastPaused(id1), true);
    t.mock.timers.tick(10_000);
    assert.equal(toasts().length, 1);

    // Evicting id1 via 3 new toasts cleans up its pause state cleanly
    showToast("通知 2");
    showToast("通知 3");
    showToast("通知 4");
    assert.equal(toasts().some((item) => item.id === id1), false);
    assert.equal(isToastPaused(id1), false);
  });
});

describe("ToastHost.tsx, live-region.tsx, and view migration contracts", () => {
  it("keeps ToastHost live container persistently mounted, assigns status/alert roles, and wires focus/Escape", async () => {
    const src = await readFile(join(REPO_ROOT, "src/components/ToastHost.tsx"), "utf8");

    // Persistent outer live container (no <If when={toasts().length > 0}>)
    assert.doesNotMatch(src, /<If\s+when=\{toasts\(\)\.length\s*>\s*0\}/);
    assert.match(src, /role="status"/);

    // ToastRow assigns role="alert" for danger and role="status" for neutral/primary
    assert.match(src, /role=\{props\.item\.tone === "danger" \? "alert" : "status"\}/);

    // Hover + focus pause reasons + Escape dismiss
    assert.match(src, /pauseToast\(props\.item\.id,\s*"hover"\)/);
    assert.match(src, /resumeToast\(props\.item\.id,\s*"hover"\)/);
    assert.match(src, /pauseToast\(props\.item\.id,\s*"focus"\)/);
    assert.match(src, /resumeToast\(id,\s*"focus"\)/);
    assert.match(src, /onFocus=\{handleControlFocus\}/);
    assert.match(src, /onBlur=\{handleControlBlur\}/);
    assert.match(src, /onKeyDown=\{handleKeyDown\}/);
  });

  it("defines StatusMessage in src/ui/live-region.tsx with role mapping, visuallyHidden support, and exports from src/ui/index.ts", async () => {
    const liveRegionSrc = await readFile(join(REPO_ROOT, "src/ui/live-region.tsx"), "utf8");
    const uiIndexSrc = await readFile(join(REPO_ROOT, "src/ui/index.ts"), "utf8");

    assert.match(liveRegionSrc, /export function resolveStatusRole/);
    assert.match(liveRegionSrc, /politeness === "assertive" \? "alert" : "status"/);
    assert.match(liveRegionSrc, /export function resolveStatusContainerClass/);
    assert.match(liveRegionSrc, /visuallyHidden\?:\s*boolean;/);
    assert.match(liveRegionSrc, /export function createStatusAnnouncer/);
    assert.match(liveRegionSrc, /export function StatusMessage/);
    assert.match(liveRegionSrc, /<View\s+\{\.\.\.rest\}\s+class=\{containerClass\(\)\}\s+role=\{resolveStatusRole\(own\.politeness\)\}>/);
    assert.match(uiIndexSrc, /StatusMessage/);
    assert.match(uiIndexSrc, /resolveStatusContainerClass/);
    assert.match(uiIndexSrc, /from "\.\/live-region"/);

    // Runtime unit checks for resolveStatusRole, resolveStatusContainerClass, and createStatusAnnouncer
    const purePrefix = liveRegionSrc.slice(0, liveRegionSrc.indexOf("export interface StatusMessageProps"));
    const jsSource = stripTypeScriptTypes(purePrefix);
    const modUrl = `data:text/javascript;base64,${Buffer.from(jsSource, "utf8").toString("base64")}`;
    const liveRegionHelpers = await import(modUrl);

    assert.equal(liveRegionHelpers.resolveStatusRole(), "status");
    assert.equal(liveRegionHelpers.resolveStatusRole("polite"), "status");
    assert.equal(liveRegionHelpers.resolveStatusRole("assertive"), "alert");

    assert.equal(liveRegionHelpers.resolveStatusContainerClass(false, undefined), undefined);
    assert.equal(liveRegionHelpers.resolveStatusContainerClass(false, "shrink-0"), "shrink-0");
    assert.equal(liveRegionHelpers.resolveStatusContainerClass(true, undefined), "sr-only");
    assert.equal(liveRegionHelpers.resolveStatusContainerClass(true, "shrink-0"), "sr-only shrink-0");

    const announcer = liveRegionHelpers.createStatusAnnouncer({ initial: "" });
    assert.equal(announcer.value(), "");
    announcer.update("已复制");
    assert.equal(announcer.value(), "已复制");
    announcer.update("");
    assert.equal(announcer.value(), "");
    announcer.dispose();
  });

  it("migrates all targeted status and error banners to StatusMessage and adds clipboard toast in SecuritySettings", async () => {
    const files = [
      { path: "App.tsx", pattern: /<StatusMessage\s+politeness="polite"\s+when=\{isCompact\(\)\s*&&\s*fleetCounts\(\)\.blocked\s*>\s*0\}>/ },
      { path: "src/components/Sidebar.tsx", pattern: /<StatusMessage[\s\S]*?filteredGroups\(\)\.totalCount === 0/ },
      { path: "src/components/Sidebar.tsx", pattern: /<StatusMessage[\s\S]*?message=\{connectionSummary\(\)\}/ },
      { path: "src/components/ConnectionBanner.tsx", pattern: /<StatusMessage\s+politeness="polite"\s+when=\{visible\(\)\}>/ },
      { path: "src/components/Composer.tsx", pattern: /<StatusMessage\s+politeness="assertive"\s+when=\{approval\(\) !== undefined\}>/ },
      { path: "src/components/Composer.tsx", pattern: /<StatusMessage\s+politeness="assertive"\s+when=\{first\(\) !== undefined\}>/ },
      { path: "src/components/Composer.tsx", pattern: /<StatusMessage\s+politeness="polite"\s+when=\{announcer\.value\(\)\.length > 0\}>/ },
      { path: "src/components/Transcript.tsx", pattern: /<StatusMessage[\s\S]*?debounceMs=\{180\}[\s\S]*?searchMatches\(\)\.length/ },
      { path: "src/components/Transcript.tsx", pattern: /<StatusMessage[\s\S]*?politeness="polite"[\s\S]*?when=\{activeSnapshotLoading\(\)\}[\s\S]*?正在加载对话…/ },
      { path: "src/components/Transcript.tsx", pattern: /<StatusMessage[\s\S]*?politeness="assertive"[\s\S]*?activeStatus\(\) === "failed"/ },
      { path: "src/components/transcript/MessageRows.tsx", pattern: /<StatusMessage[\s\S]*?politeness="polite"[\s\S]*?visuallyHidden[\s\S]*?message=\{copied\(\) \? "已复制" : ""\}/ },
      { path: "src/components/transcript/MessageRows.tsx", pattern: /<StatusMessage\s+politeness="polite"\s+when=\{isLive\(\)\}/ },
      { path: "src/components/transcript/MessageRows.tsx", pattern: /createStatusAnnouncer\(\{\s*debounceMs:\s*250/ },
      { path: "src/components/transcript/MessageRows.tsx", pattern: /<StatusMessage\s+politeness="polite"\s+when=\{showLiveWorking\(\)\}/ },
      { path: "src/components/terminal/TerminalPane.tsx", pattern: /<StatusMessage[\s\S]*?politeness="polite"[\s\S]*?visuallyHidden[\s\S]*?message=\{copiedTail\(\) \? "已复制终端输出" : ""\}/ },
      { path: "src/components/Settings.tsx", pattern: /<StatusMessage\s+politeness="polite">[\s\S]*?正在加载设置…/ },
      { path: "src/components/settings/SettingsControls.tsx", pattern: /<StatusMessage[\s\S]*?props\.status\.state === "error" \? "assertive" : "polite"/ },
      { path: "src/components/settings/SuperAgentSettings.tsx", pattern: /<SaveStatusLine[\s\S]*?status=\{agentProfileStatus\(\)\}/ },
      { path: "src/components/settings/SuperAgentSettings.tsx", pattern: /<SaveStatusLine[\s\S]*?status=\{superAgentConfigStatus\(\)\}/ },
      { path: "src/components/settings/IntegrationsSettings.tsx", pattern: /<StatusMessage[\s\S]*?message=\{integrationsNotice\(\)\}/ },
      { path: "src/components/settings/IntegrationsSettings.tsx", pattern: /<StatusMessage[\s\S]*?politeness="assertive"[\s\S]*?when=\{mcpLoadError\(\) !== undefined\}/ },
      { path: "src/components/settings/IntegrationsSettings.tsx", pattern: /<StatusMessage[\s\S]*?politeness="assertive"[\s\S]*?when=\{pluginsLoadError\(\) !== undefined\}/ },
      { path: "src/components/settings/IntegrationsSettings.tsx", pattern: /<StatusMessage[\s\S]*?politeness="assertive"[\s\S]*?when=\{herdrLoadError\(\) !== undefined\}/ },
      { path: "src/components/settings/ProviderSettings.tsx", pattern: /<StatusMessage[\s\S]*?politeness="assertive"[\s\S]*?when=\{catalogState\(\)\?\.error !== undefined\}/ },
      { path: "src/components/review/FilesTab.tsx", pattern: /<StatusMessage[\s\S]*?politeness="polite"[\s\S]*?debounceMs=\{250\}[\s\S]*?findResult\(\)\.count/ },
      { path: "src/components/review/ChangesTab.tsx", pattern: /<StatusMessage[\s\S]*?politeness="polite"[\s\S]*?when=\{gitActionMessage\(\) !== undefined\}/ },
      { path: "src/components/PairingScreen.tsx", pattern: /<StatusMessage[\s\S]*?testID=\{PAIRING_AUTH_ERROR_ID\}[\s\S]*?politeness="assertive"[\s\S]*?when=\{authError\(\) !== undefined\}/ },
      { path: "src/components/settings/SecuritySettings.tsx", pattern: /<StatusMessage[\s\S]*?message=\{notice\(\)\}/ },
      { path: "src/components/settings/SecuritySettings.tsx", pattern: /Clipboard\.writeText\(`node \$\{script\} pane ls`\)[\s\S]*?showToast\(/ },
    ];

    for (const { path, pattern } of files) {
      const src = await readFile(join(REPO_ROOT, path), "utf8");
      assert.match(src, pattern, `Expected ${path} to match ${pattern}`);
    }
  });
});
