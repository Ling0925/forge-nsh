import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

globalThis.__FORGE_TEST_ALERT_DIALOG__ = {
  calls: [],
  nextAction: "stay",
};

globalThis.__FORGE_TEST_CLIPBOARD__ = {
  calls: [],
  handler: async () => "copied",
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "nsh") {
      return { url: "nsh-shell-test-runtime:nsh", shortCircuit: true };
    }
    if (specifier === "nsh/base") {
      return { url: "nsh-shell-test-runtime:nsh-base", shortCircuit: true };
    }
    if (
      context.parentURL?.includes("/src/") &&
      specifier.startsWith(".") &&
      !specifier.endsWith(".ts") &&
      !specifier.endsWith(".tsx") &&
      !specifier.endsWith(".js") &&
      !specifier.endsWith(".mjs")
    ) {
      const parentDir = dirname(fileURLToPath(context.parentURL));
      const directTs = join(parentDir, `${specifier}.ts`);
      if (existsSync(directTs)) {
        return { url: pathToFileURL(directTs).href, shortCircuit: true };
      }
      const indexTs = join(parentDir, specifier, "index.ts");
      if (existsSync(indexTs)) {
        return { url: pathToFileURL(indexTs).href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "nsh-shell-test-runtime:nsh") {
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

export function setTheme() {}
export function setColorScheme() {}
export function token() { return ""; }
export const colorScheme = signal("light");
export const horizontalSizeClass = signal("regular");
export const keymap = { bind() { return () => {}; } };
export const UrlScheme = { getInitialURL: async () => null, onURL: () => () => {} };
export const Clipboard = {
  writeText: async (text) => {
    const state = globalThis.__FORGE_TEST_CLIPBOARD__;
    state.calls.push(text);
    return state.handler(text);
  },
};
export const Notifications = { permission: async () => "denied", show: async () => {} };
export const LocalStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
export const Storage = { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} };
export const App = { onForeground: () => () => {} };
`,
      };
    }
    if (url === "nsh-shell-test-runtime:nsh-base") {
      return {
        format: "module",
        shortCircuit: true,
        source: `
export const AlertDialog = {
  async show(options) {
    const state = globalThis.__FORGE_TEST_ALERT_DIALOG__;
    state.calls.push(options);
    return { action: state.nextAction };
  },
};
`,
      };
    }
    return nextLoad(url, context);
  },
});

const nsh = await import("nsh");
const shellLayout = await import("../src/shell-layout.ts");
const store = await import("../src/store.ts");
const toast = await import("../src/toast.ts");
const settingsMod = await import("../src/settings/index.ts");

describe("shell-layout.ts pure-TS contracts", () => {
  it("keeps src/shell-layout.ts pure TS with zero nsh imports", async () => {
    const src = await readFile(join(REPO_ROOT, "src/shell-layout.ts"), "utf8");
    assert.doesNotMatch(src, /from\s+["']nsh(?:\/[^"']*)?["']/);
    assert.doesNotMatch(src, /\btext-primary(?!-foreground)\b/);
  });

  it("shows connection banner only when not online and pairing gate is inactive", () => {
    assert.equal(shellLayout.shouldShowConnectionBanner({ connectionState: "online", needsPairing: false }), false);
    assert.equal(shellLayout.shouldShowConnectionBanner({ connectionState: "offline", needsPairing: false }), true);
    assert.equal(shellLayout.shouldShowConnectionBanner({ connectionState: "connecting", needsPairing: false }), true);
    assert.equal(shellLayout.shouldShowConnectionBanner({ connectionState: "offline", needsPairing: true }), false);
    assert.equal(shellLayout.shouldShowConnectionBanner({ connectionState: "connecting", needsPairing: true }), false);
  });

  it("maps offline/connecting/reconnecting states to banner copy and button state", () => {
    assert.deepEqual(
      shellLayout.resolveConnectionBannerModel({ connectionState: "offline", reconnecting: false }),
      { tone: "danger", message: "连接已断开", actionLabel: "立即重连", actionDisabled: false },
    );
    assert.deepEqual(
      shellLayout.resolveConnectionBannerModel({ connectionState: "connecting", reconnecting: false }),
      { tone: "neutral", message: "正在重连…", actionLabel: "立即重连", actionDisabled: false },
    );
    assert.deepEqual(
      shellLayout.resolveConnectionBannerModel({ connectionState: "offline", reconnecting: true }),
      { tone: "danger", message: "连接已断开", actionLabel: "重连中…", actionDisabled: true },
    );
  });

  it("offsets ToastHost cleanly below the connection banner and headers on regular and compact layouts", () => {
    assert.equal(
      shellLayout.resolveToastHostTopClass({ isRegular: true, bannerVisible: false, settingsOpen: false }),
      "top-14",
    );
    assert.equal(
      shellLayout.resolveToastHostTopClass({ isRegular: true, bannerVisible: true, settingsOpen: false }),
      "top-24",
    );
    assert.equal(
      shellLayout.resolveToastHostTopClass({ isRegular: true, bannerVisible: true, settingsOpen: true }),
      "top-24",
    );
    assert.equal(
      shellLayout.resolveToastHostTopClass({ isRegular: false, bannerVisible: false, settingsOpen: false }),
      "top-14",
    );
    assert.equal(
      shellLayout.resolveToastHostTopClass({ isRegular: false, bannerVisible: true, settingsOpen: false }),
      "top-24",
    );
    assert.equal(
      shellLayout.resolveToastHostTopClass({ isRegular: false, bannerVisible: false, settingsOpen: true }),
      "top-28",
    );
    assert.equal(
      shellLayout.resolveToastHostTopClass({ isRegular: false, bannerVisible: true, settingsOpen: true }),
      "top-36",
    );
    // Compact blocked-attention banner offsets apply across both narrow regular (<900px) and compact sizeClass when settings are closed.
    assert.equal(
      shellLayout.resolveToastHostTopClass({
        isRegular: true,
        bannerVisible: false,
        settingsOpen: false,
        blockedBannerVisible: true,
      }),
      "top-24",
    );
    assert.equal(
      shellLayout.resolveToastHostTopClass({
        isRegular: true,
        bannerVisible: true,
        settingsOpen: false,
        blockedBannerVisible: true,
      }),
      "top-36",
    );
    assert.equal(
      shellLayout.resolveToastHostTopClass({
        isRegular: false,
        bannerVisible: false,
        settingsOpen: false,
        blockedBannerVisible: true,
      }),
      "top-24",
    );
    assert.equal(
      shellLayout.resolveToastHostTopClass({
        isRegular: false,
        bannerVisible: true,
        settingsOpen: false,
        blockedBannerVisible: true,
      }),
      "top-36",
    );
    // Settings header offsets remain unchanged when settingsOpen is true.
    assert.equal(
      shellLayout.resolveToastHostTopClass({
        isRegular: true,
        bannerVisible: false,
        settingsOpen: true,
        blockedBannerVisible: true,
      }),
      "top-14",
    );
    assert.equal(
      shellLayout.resolveToastHostTopClass({
        isRegular: false,
        bannerVisible: false,
        settingsOpen: true,
        blockedBannerVisible: true,
      }),
      "top-28",
    );
  });

  it("enables SettingsUnavailable primary action while offline and switches to retry when online", () => {
    assert.deepEqual(
      shellLayout.resolveSettingsUnavailableAction({ connectionState: "offline", loading: false, reconnecting: false }),
      { mode: "reconnect", label: "立即重连", busy: false, disabled: false },
    );
    assert.deepEqual(
      shellLayout.resolveSettingsUnavailableAction({ connectionState: "offline", loading: false, reconnecting: true }),
      { mode: "reconnect", label: "重连中…", busy: true, disabled: true },
    );
    assert.deepEqual(
      shellLayout.resolveSettingsUnavailableAction({ connectionState: "online", loading: false, reconnecting: false }),
      { mode: "retry", label: "重试", busy: false, disabled: false },
    );
    assert.deepEqual(
      shellLayout.resolveSettingsUnavailableAction({ connectionState: "online", loading: true, reconnecting: false }),
      { mode: "retry", label: "加载中…", busy: true, disabled: true },
    );
  });

  it("triggers Settings auto-reload only on non-online -> online transitions when Settings is open and config is missing", () => {
    assert.equal(
      shellLayout.shouldAutoReloadSettingsOnReconnect({
        prevConnectionState: "offline",
        nextConnectionState: "online",
        settingsOpen: true,
        hasCoreSettings: false,
      }),
      true,
    );
    assert.equal(
      shellLayout.shouldAutoReloadSettingsOnReconnect({
        prevConnectionState: "connecting",
        nextConnectionState: "online",
        settingsOpen: true,
        hasCoreSettings: false,
      }),
      true,
    );
    assert.equal(
      shellLayout.shouldAutoReloadSettingsOnReconnect({
        prevConnectionState: "offline",
        nextConnectionState: "online",
        settingsOpen: true,
        hasCoreSettings: true,
      }),
      false,
    );
    assert.equal(
      shellLayout.shouldAutoReloadSettingsOnReconnect({
        prevConnectionState: "offline",
        nextConnectionState: "online",
        settingsOpen: false,
        hasCoreSettings: false,
      }),
      false,
    );
    assert.equal(
      shellLayout.shouldAutoReloadSettingsOnReconnect({
        prevConnectionState: "online",
        nextConnectionState: "online",
        settingsOpen: true,
        hasCoreSettings: false,
      }),
      false,
    );
  });
});

describe("Runtime store & Settings close-guard behavior", () => {
  it("guards toast navigation when Settings has unsaved changes and preserves dirty drafts on cancel", async () => {
    const dialogState = globalThis.__FORGE_TEST_ALERT_DIALOG__;
    dialogState.calls.length = 0;
    toast.clearAllToasts();

    const sampleSettings = {
      isConfigured: true,
      defaultPermission: "workspace",
      theme: "system",
      contextBudgetTokens: 120000,
      contextBudgetChars: 240000,
      providerSources: [],
      superAgent: {
        enabled: false,
        model: "",
        reasoningEffort: "default",
        maxConcurrent: 2,
        profiles: [],
      },
    };
    store.coreSettings.set(sampleSettings);
    settingsMod.adoptGeneralSettings(sampleSettings, true);
    settingsMod.updateGeneralDraft({ defaultPermission: "unrestricted" });
    assert.equal(settingsMod.generalDirty(), true);

    store.openSettings("general");
    assert.equal(store.settingsOpen(), true);

    // User cancels leaving Settings -> stays open, draft preserved, returns false.
    dialogState.nextAction = "stay";
    const stayed = await store.navigateToSessionFromToast("session-target-1");
    assert.equal(stayed, false);
    assert.equal(dialogState.calls.length, 1);
    assert.equal(store.settingsOpen(), true);
    assert.equal(settingsMod.generalDirty(), true);
    assert.equal(settingsMod.generalDraft().defaultPermission, "unrestricted");

    // User confirms discarding unsaved edits -> closes Settings, resets draft, returns true.
    dialogState.nextAction = "discard";
    const left = await store.confirmLeaveSettingsIfOpen();
    assert.equal(left, true);
    assert.equal(dialogState.calls.length, 2);
    assert.equal(store.settingsOpen(), false);
    assert.equal(settingsMod.generalDirty(), false);
  });

  it("preserves dirty Settings drafts when adoptGeneralSettings runs after reconnect", () => {
    const sampleSettings = {
      isConfigured: true,
      defaultPermission: "workspace",
      theme: "system",
      contextBudgetTokens: 120000,
      contextBudgetChars: 240000,
      providerSources: [],
    };
    settingsMod.adoptGeneralSettings(sampleSettings, true);
    settingsMod.updateGeneralDraft({ contextBudgetChars: "500000" });
    assert.equal(settingsMod.generalDirty(), true);

    const adopted = settingsMod.adoptGeneralSettings(sampleSettings);
    assert.equal(adopted, false);
    assert.equal(settingsMod.generalDraft().contextBudgetChars, "500000");
    settingsMod.resetGeneralDraft();
  });

  it("deduplicates concurrent triggerManualReconnect calls and emits a single failure toast when offline", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    toast.clearAllToasts();
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    let rejectPending;
    globalThis.fetch = () => {
      fetchCalls += 1;
      return new Promise((_, reject) => {
        rejectPending = () => reject(new Error("network down"));
      });
    };

    try {
      const p1 = store.triggerManualReconnect();
      const p2 = store.triggerManualReconnect();
      assert.equal(p1, p2, "concurrent manual reconnects must share the in-flight promise");
      assert.equal(store.manualReconnecting(), true);

      rejectPending?.();
      const [r1, r2] = await Promise.all([p1, p2]);
      assert.equal(r1, false);
      assert.equal(r2, false);
      assert.equal(store.manualReconnecting(), false);
      assert.equal(fetchCalls, 1);

      const items = toast.toasts();
      assert.equal(items.length, 1);
      assert.equal(items[0].tone, "danger");
      assert.match(items[0].message, /重连失败/);
    } finally {
      globalThis.fetch = originalFetch;
      toast.clearAllToasts();
    }
  });

  it("tracks approve and reject busy states separately in childApprovalBusy and blocks concurrent submissions", async () => {
    toast.clearAllToasts();
    const prevRpc = store.client.rpc;
    const prevConn = store.connectionState();
    let finishRpc;
    let rpcCalls = 0;

    store.client.rpc = (method) => {
      if (method === "answerApproval") {
        rpcCalls += 1;
        return new Promise((resolve, reject) => {
          finishRpc = (ok = true) => (ok ? resolve(null) : reject(new Error("rpc boom")));
        });
      }
      return Promise.resolve(null);
    };

    try {
      store.connectionState.set("online");

      // Case 1: reject records "reject" and blocks concurrent approve for same approvalId
      const pReject = store.answerChildApproval("child-1", "run-1", "apr-reject", false);
      assert.equal(store.childApprovalBusy().get("apr-reject"), "reject");
      await store.answerChildApproval("child-1", "run-1", "apr-reject", true);
      assert.equal(rpcCalls, 1, "concurrent approve while reject is in flight must be ignored");
      assert.equal(store.childApprovalBusy().get("apr-reject"), "reject");
      finishRpc?.(true);
      await pReject;
      assert.equal(store.childApprovalBusy().has("apr-reject"), false);

      // Case 2: approve records "approve" and clears even on RPC failure
      const pApprove = store.answerChildApproval("child-1", "run-1", "apr-approve", true);
      assert.equal(store.childApprovalBusy().get("apr-approve"), "approve");
      assert.equal(rpcCalls, 2);
      finishRpc?.(false);
      await pApprove;
      assert.equal(store.childApprovalBusy().has("apr-approve"), false);
    } finally {
      store.connectionState.set(prevConn);
      store.client.rpc = prevRpc;
      toast.clearAllToasts();
    }
  });

  it("copyActiveSessionMarkdown handles empty state, success, failed status, and rejected clipboard writes", async () => {
    toast.clearAllToasts();
    const prevActive = store.activeSessionId();
    const prevSnapshots = store.snapshots();
    const clip = globalThis.__FORGE_TEST_CLIPBOARD__;
    clip.calls = [];

    try {
      // 1. Empty state (no active snapshot)
      store.activeSessionId.set(undefined);
      const emptyOk = await store.copyActiveSessionMarkdown();
      assert.equal(emptyOk, false);
      assert.equal(clip.calls.length, 0);
      assert.equal(toast.toasts().at(-1)?.tone, "danger");
      assert.match(toast.toasts().at(-1)?.message ?? "", /没有可复制的对话内容/);

      // Setup active snapshot
      store.snapshots.set({
        ...prevSnapshots,
        "sess-md": {
          id: "sess-md",
          title: "测试导出",
          workspace: "/repo/demo",
          model: "test-model",
          updatedAt: "2026-01-01T00:00:00.000Z",
          status: "idle",
          messages: [
            { id: "m1", role: "user", content: "Hello", timestamp: "2026-01-01T00:00:00.000Z" },
            { id: "m2", role: "assistant", content: "World", timestamp: "2026-01-01T00:00:01.000Z" },
          ],
        },
      });
      store.activeSessionId.set("sess-md");

      // 2. Success
      toast.clearAllToasts();
      clip.handler = async () => "copied";
      const ok = await store.copyActiveSessionMarkdown();
      assert.equal(ok, true);
      assert.equal(clip.calls.length, 1);
      assert.match(clip.calls[0], /# 测试导出/);
      assert.equal(toast.toasts().at(-1)?.tone, "primary");
      assert.match(toast.toasts().at(-1)?.message ?? "", /已复制当前对话 Markdown/);

      // 3. Clipboard returns "failed"
      toast.clearAllToasts();
      clip.handler = async () => "failed";
      const failed = await store.copyActiveSessionMarkdown();
      assert.equal(failed, false);
      assert.equal(toast.toasts().at(-1)?.tone, "danger");
      assert.match(toast.toasts().at(-1)?.message ?? "", /复制对话失败/);

      // 4. Clipboard throws / rejects
      toast.clearAllToasts();
      clip.handler = async () => {
        throw new Error("permission denied");
      };
      const rejected = await store.copyActiveSessionMarkdown();
      assert.equal(rejected, false);
      assert.equal(toast.toasts().at(-1)?.tone, "danger");
      assert.match(toast.toasts().at(-1)?.message ?? "", /复制对话失败/);
    } finally {
      clip.handler = async () => "copied";
      clip.calls = [];
      store.activeSessionId.set(prevActive);
      store.snapshots.set(prevSnapshots);
      toast.clearAllToasts();
    }
  });

  it("enforces mutual exclusion for compact overlay drawers while preserving docked wide behavior", () => {
    const prevWidth = store.viewportWidth();
    const prevSizeClass = nsh.horizontalSizeClass();
    try {
      // Narrow regular viewport (<900px): dockSidebar=false, dockInspector=false.
      nsh.horizontalSizeClass.set("regular");
      store.viewportWidth.set(760);
      store.sidebarOpen.set(true);
      store.inspectorOpen.set(false);

      // Opening inspector via openReview closes sidebarOpen.
      store.openReview("changes");
      assert.equal(store.inspectorOpen(), true);
      assert.equal(store.sidebarOpen(), false);

      // Opening sidebar via openSidebarDrawer closes inspectorOpen.
      store.openSidebarDrawer();
      assert.equal(store.sidebarOpen(), true);
      assert.equal(store.inspectorOpen(), false);

      // Toggling inspector open closes sidebarOpen.
      store.toggleInspectorDrawer();
      assert.equal(store.inspectorOpen(), true);
      assert.equal(store.sidebarOpen(), false);

      // Toggling sidebar open closes inspectorOpen.
      store.toggleSidebarDrawer();
      assert.equal(store.sidebarOpen(), true);
      assert.equal(store.inspectorOpen(), false);

      // Toggling sidebar closed leaves both closed.
      store.toggleSidebarDrawer();
      assert.equal(store.sidebarOpen(), false);
      assert.equal(store.inspectorOpen(), false);

      // Compact sizeClass: closeAllModals closes both sidebarOpen and inspectorOpen.
      nsh.horizontalSizeClass.set("compact");
      store.viewportWidth.set(390);
      store.sidebarOpen.set(true);
      store.inspectorOpen.set(true);
      store.closeAllModals("commandPalette");
      assert.equal(store.sidebarOpen(), false);
      assert.equal(store.inspectorOpen(), false);

      // Medium viewport (900-1199px regular): dockSidebar=true, dockInspector=false.
      // closeAllModals closes undocked inspector overlay.
      nsh.horizontalSizeClass.set("regular");
      store.viewportWidth.set(1024);
      store.sidebarCollapsed.set(false);
      store.inspectorOpen.set(true);
      store.closeAllModals("quickOpen");
      assert.equal(store.inspectorOpen(), false);
      assert.equal(store.sidebarCollapsed(), false);

      // Wide viewport (>=1200px regular): dockSidebar=true, dockInspector=true.
      // Docked sidebar and inspector operate independently and closeAllModals preserves docked inspector.
      store.viewportWidth.set(1440);
      store.sidebarCollapsed.set(false);
      store.inspectorOpen.set(true);
      store.toggleSidebarDrawer();
      assert.equal(store.sidebarCollapsed(), true);
      assert.equal(store.inspectorOpen(), true);
      store.openSidebarDrawer();
      assert.equal(store.sidebarCollapsed(), false);
      assert.equal(store.inspectorOpen(), true);
      store.closeAllModals("commandPalette");
      assert.equal(store.inspectorOpen(), true);
    } finally {
      store.sidebarOpen.set(false);
      store.sidebarCollapsed.set(false);
      store.inspectorOpen.set(false);
      store.viewportWidth.set(prevWidth);
      nsh.horizontalSizeClass.set(prevSizeClass);
    }
  });
});

describe("Shell ConnectionBanner, ToastHost, Settings, and Composer wiring contracts", () => {
  it("mounts ConnectionBanner and ToastHost at the App shell root rather than inside Workbench", async () => {
    const appSrc = await readFile(join(REPO_ROOT, "App.tsx"), "utf8");
    const workbenchStart = appSrc.indexOf("function Workbench()");
    const appStart = appSrc.indexOf("function App()");
    assert.ok(workbenchStart >= 0 && appStart > workbenchStart);

    const workbenchBody = appSrc.slice(workbenchStart, appStart);
    const appBody = appSrc.slice(appStart);

    assert.doesNotMatch(workbenchBody, /<ToastHost\b/);
    assert.match(appBody, /<ConnectionBanner\b/);
    assert.match(appBody, /<ToastHost\b/);
    assert.match(appBody, /shouldShowConnectionBanner\(/);
    assert.match(appBody, /blockedBannerVisible=\{blockedBannerVisible\(\)\}/);
    assert.match(
      workbenchBody,
      /effect\(\(\) => \{\s*if \(!dockSidebar\(\) && sidebarOpen\(\) && inspectorOpen\(\)\) \{\s*sidebarOpen\.set\(false\);\s*\}\s*\}\);/,
    );
    assert.match(workbenchBody, /"mod\+b":\s*\(\) => toggleSidebarDrawer\(\)/);
    assert.match(workbenchBody, /"mod\+shift\+r":\s*\(\) => toggleInspectorDrawer\(\)/);
  });

  it("wires ConnectionBanner, ToastHost, Settings, and Composer cleanly and obeys DESIGN.md guardrails", async () => {
    const [bannerSrc, toastHostSrc, settingsSrc, composerSrc, centerHeaderSrc, commandPaletteSrc] = await Promise.all([
      readFile(join(REPO_ROOT, "src/components/ConnectionBanner.tsx"), "utf8"),
      readFile(join(REPO_ROOT, "src/components/ToastHost.tsx"), "utf8"),
      readFile(join(REPO_ROOT, "src/components/Settings.tsx"), "utf8"),
      readFile(join(REPO_ROOT, "src/components/Composer.tsx"), "utf8"),
      readFile(join(REPO_ROOT, "src/components/CenterHeader.tsx"), "utf8"),
      readFile(join(REPO_ROOT, "src/components/CommandPalette.tsx"), "utf8"),
    ]);

    // ConnectionBanner
    assert.match(bannerSrc, /shouldShowConnectionBanner\(/);
    assert.match(bannerSrc, /resolveConnectionBannerModel\(/);
    assert.match(bannerSrc, /triggerManualReconnect\(/);
    assert.match(bannerSrc, /ARIA_LABELS\.reconnectNow/);
    assert.doesNotMatch(bannerSrc, /\btext-primary(?!-foreground)\b/);
    assert.doesNotMatch(bannerSrc, /\bbg-gradient-/);

    // ToastHost
    assert.match(toastHostSrc, /resolveToastHostTopClass\(/);
    assert.match(toastHostSrc, /blockedBannerVisible:\s*Boolean\(props\.blockedBannerVisible\)/);
    assert.match(toastHostSrc, /if \(outcome !== false\) dismissToast\(props\.item\.id\)/);

    // CenterHeader & CommandPalette route drawer toggles through centralized store helpers
    assert.match(centerHeaderSrc, /openSidebarDrawer\(\)/);
    assert.match(centerHeaderSrc, /toggleInspectorDrawer\(\)/);
    assert.match(commandPaletteSrc, /id === "action:toggle-review"\)\s*toggleInspectorDrawer\(\)/);
    assert.match(commandPaletteSrc, /id === "action:toggle-sidebar"\)\s*toggleSidebarDrawer\(\)/);

    // Settings
    assert.match(settingsSrc, /resolveSettingsUnavailableAction\(/);
    assert.match(settingsSrc, /shouldAutoReloadSettingsOnReconnect\(/);
    assert.match(settingsSrc, /triggerManualReconnect\(/);
    assert.doesNotMatch(settingsSrc, /disabled=\{loading\(\) \|\| connectionState\(\) !== "online"\}/);

    // Composer keeps run errors and stream status without duplicate offline reconnect button
    assert.match(composerSrc, /if \(connectionState\(\) === "online" && socketState\(\) !== "live"\) return "正在连接事件流…"/);
    assert.match(composerSrc, /if \(run\(\)\.error\) return run\(\)\.error \?\? ""/);
    assert.doesNotMatch(composerSrc, /立即重连/);
    assert.doesNotMatch(composerSrc, /reconnectNow\(/);
  });

  it("unifies child approval busy buttons, centralized Markdown export, and clipboard error toasts", async () => {
    const [botCardsSrc, centerHeaderSrc, paletteSrc, inspectorSrc, messageRowsSrc] = await Promise.all([
      readFile(join(REPO_ROOT, "src/components/transcript/BotCards.tsx"), "utf8"),
      readFile(join(REPO_ROOT, "src/components/CenterHeader.tsx"), "utf8"),
      readFile(join(REPO_ROOT, "src/components/CommandPalette.tsx"), "utf8"),
      readFile(join(REPO_ROOT, "src/components/Inspector.tsx"), "utf8"),
      readFile(join(REPO_ROOT, "src/components/transcript/MessageRows.tsx"), "utf8"),
    ]);

    // BotCards: separate reject/approve busy indicators while disabling both buttons when either is in flight
    assert.match(botCardsSrc, /childApprovalBusy\(\)\.get\(aid\)/);
    assert.match(botCardsSrc, /const rejecting = \(\) => busyAction\(\) === "reject"/);
    assert.match(botCardsSrc, /const approving = \(\) => busyAction\(\) === "approve"/);
    assert.match(botCardsSrc, /label=\{rejecting\(\) \? "发送中…" : "拒绝"\}/);
    assert.match(botCardsSrc, /busy=\{rejecting\(\)\}/);
    assert.match(botCardsSrc, /label=\{approving\(\) \? "发送中…" : "批准"\}/);
    assert.match(botCardsSrc, /busy=\{approving\(\)\}/);

    // CenterHeader, CommandPalette, Inspector route Markdown export through copyActiveSessionMarkdown()
    assert.match(centerHeaderSrc, /copyActiveSessionMarkdown\(\)/);
    assert.doesNotMatch(centerHeaderSrc, /exportActiveSessionMarkdown\(/);
    assert.match(paletteSrc, /copyActiveSessionMarkdown\(\)/);
    assert.doesNotMatch(paletteSrc, /exportActiveSessionMarkdown\(/);
    assert.match(inspectorSrc, /copyActiveSessionMarkdown\(\)\.then\(\(copied\) => \{/);
    assert.match(inspectorSrc, /if \(!copied\) return;/);
    assert.match(inspectorSrc, /if \(exportTimer !== undefined\) clearTimeout\(exportTimer\);/);
    assert.doesNotMatch(inspectorSrc, /exportActiveSessionMarkdown\(/);

    // MessageRows: CopyButton and CodeBlockCard emit danger toasts on failed or rejected clipboard writes
    assert.match(messageRowsSrc, /if \(result === "failed"\) \{\s*showToast\("复制失败", \{ tone: "danger" \}\);/);
    assert.match(messageRowsSrc, /\.catch\(\(\) => \{\s*showToast\("复制失败", \{ tone: "danger" \}\);/);
    assert.match(messageRowsSrc, /if \(result === "failed"\) \{\s*showToast\("复制代码失败", \{ tone: "danger" \}\);/);
    assert.match(messageRowsSrc, /\.catch\(\(\) => \{\s*showToast\("复制代码失败", \{ tone: "danger" \}\);/);
  });
});
