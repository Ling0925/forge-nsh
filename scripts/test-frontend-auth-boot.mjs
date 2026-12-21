import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

let currentUrl = "http://localhost:8787/";
const storageMap = new Map();
let storageGetCount = 0;
let storageSetCount = 0;

globalThis.__authBootTestEnv = {
  getUrl: () => currentUrl,
  getItem: async (key) => {
    storageGetCount += 1;
    return storageMap.get(key) ?? null;
  },
  setItem: async (key, value) => {
    storageSetCount += 1;
    storageMap.set(key, value);
  },
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "nsh") {
      return { url: "nsh-auth-boot-test:nsh", shortCircuit: true };
    }
    if (specifier === "nsh/base") {
      return { url: "nsh-auth-boot-test:nsh-base", shortCircuit: true };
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
    if (url === "nsh-auth-boot-test:nsh") {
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
    flushEffects();
  }
}

export const colorScheme = signal("light");
export const horizontalSizeClass = signal("regular");
export function setTheme() {}
export function setColorScheme(v) { colorScheme.set(v); }
export function token(name) { return name; }
export const keymap = { bind: () => () => {} };
export const UrlScheme = {
  url: () => globalThis.__authBootTestEnv.getUrl(),
};
export const Clipboard = { writeText: async () => {} };
export const Notifications = { permission: async () => "default", requestPermission: async () => "default", show: async () => {} };
export const LocalStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
export const Storage = {
  getItem: (key) => globalThis.__authBootTestEnv.getItem(key),
  setItem: (key, value) => globalThis.__authBootTestEnv.setItem(key, value),
};
export const App = {};
`,
      };
    }
    if (url === "nsh-auth-boot-test:nsh-base") {
      return {
        format: "module",
        shortCircuit: true,
        source: `export const AlertDialog = {};`,
      };
    }
    return nextLoad(url, context);
  },
});

class MockWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances = [];

  constructor(url) {
    this.url = String(url);
    this.readyState = MockWebSocket.CONNECTING;
    this.onopen = null;
    this.onmessage = null;
    this.onclose = null;
    this.onerror = null;
    MockWebSocket.instances.push(this);
  }

  open() {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.({});
  }

  close(code = 1000) {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.({ code });
  }

  send() {}
}

globalThis.WebSocket = MockWebSocket;
globalThis.location = { origin: "http://localhost:8787", protocol: "http:", host: "localhost:8787", href: "http://localhost:8787/" };

let authStatusBehavior = async () => ({ required: true, authenticated: false, deviceCount: 1 });
let authPairBehavior = async () => ({ required: true, authenticated: true, deviceCount: 1 });
let connectCount = 0;

globalThis.fetch = async (input, init) => {
  const url = String(input);
  const path = url.replace(/^https?:\/\/[^/]+/, "");
  const json = (data, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { "content-type": "application/json" },
    });

  if (path === "/api/auth/status") {
    const status = await authStatusBehavior();
    return json(status);
  }
  if (path === "/api/auth/pair") {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const status = await authPairBehavior(body);
    return json({ status });
  }
  if (path === "/api/connect") {
    connectCount += 1;
    return json({
      clientId: `client-${connectCount}`,
      workspace: "/tmp/ws",
      cursor: connectCount * 10,
      model: "gpt-5",
      permission: "default",
      configured: true,
      providers: [],
      sessionCount: 0,
    });
  }
  if (path === "/api/connection") {
    return json({ resumable: false });
  }
  if (path === "/api/rpc") {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const method = body.method;
    let result = {};
    if (
      method === "listProjects" ||
      method === "listSessions" ||
      method === "listWorkItems" ||
      method === "listSuggestions" ||
      method === "listOutbox"
    ) {
      result = [];
    } else if (method === "getHostState") {
      result = { cursor: connectCount * 10, activeRuns: [], sessions: [] };
    } else if (method === "getConfig") {
      result = { configured: true, providers: [] };
    } else if (method === "getSuperAgentState") {
      result = { enabled: false };
    }
    return json({ id: body.id, method, ok: true, result });
  }
  if (path === "/api/pty/presets") return json({ presets: [] });
  if (path === "/api/pty/panes") return json({ panes: [] });
  if (path === "/api/fleet/meta" || path === "/api/fleet/threads") return json({ threads: {}, settled: {}, snoozed: {} });
  if (path === "/api/fleet/allow-workspace") return json({ ok: true });
  if (path === "/api/super-agent") return json({ enabled: false });
  return json({});
};

const ptyStore = await import("../src/pty-store.ts");
const store = await import("../src/store.ts");

describe("Auth boot state machine & post-pairing resume", () => {
  it("starts in checking phase and transitions to error on initial authStatus() failure, then recovers on retry", async () => {
    assert.equal(ptyStore.authPhase(), "checking");
    assert.equal(ptyStore.authChecked(), false);

    authStatusBehavior = async () => {
      throw new Error("Network unreachable");
    };

    await store.boot();
    assert.equal(ptyStore.authPhase(), "error");
    assert.equal(ptyStore.authChecked(), true);
    assert.match(ptyStore.authError() ?? "", /Network unreachable/);
    assert.equal(store.connectionState(), "offline");
    assert.equal(connectCount, 0, "must not connect client when auth check errors");

    // Retry boot when network recovers, returning unauthenticated pairing required
    authStatusBehavior = async () => ({ required: true, authenticated: false, deviceCount: 0 });
    await store.boot();
    assert.equal(ptyStore.authPhase(), "pairing_required");
    assert.equal(ptyStore.authError(), undefined);
    assert.equal(connectCount, 0, "must not connect client while pairing is required");
  });

  it("supports one-click ?pair=<token> auto-pairing inside checkAuthAndAutoPair()", async () => {
    let seenToken = null;
    currentUrl = "http://localhost:8787/?pair=tok-abc-123";
    authStatusBehavior = async () => ({ required: true, authenticated: false, deviceCount: 0 });
    authPairBehavior = async (body) => {
      seenToken = body.token ?? null;
      return { required: true, authenticated: true, deviceCount: 1 };
    };

    const ok = await ptyStore.checkAuthAndAutoPair();
    assert.equal(ok, true);
    assert.equal(seenToken, "tok-abc-123");
    assert.equal(ptyStore.authPhase(), "ready");
    assert.equal(ptyStore.authError(), undefined);
    currentUrl = "http://localhost:8787/";
  });

  it("runs full initial boot on cold-start pairing, then reconnects client + fleet on re-pairing after WS 4001 without re-hydrating", async () => {
    // Reset to unauthenticated cold start before hydration has ever completed
    storageGetCount = 0;
    connectCount = 0;
    MockWebSocket.instances = [];
    ptyStore.authPhase.set("pairing_required");
    authStatusBehavior = async () => ({ required: true, authenticated: true, deviceCount: 1 });
    authPairBehavior = async () => ({ required: true, authenticated: true, deviceCount: 1 });

    // 1. Cold start pairing -> resumeAfterPairing runs full initial boot (hydrates once + connects)
    const paired = await ptyStore.submitPairingCode("123456");
    assert.equal(paired, true);
    assert.equal(ptyStore.authPhase(), "ready");

    const resumedCold = await store.resumeAfterPairing();
    assert.equal(resumedCold, true, `expected online, got lastError=${store.lastError()}`);
    assert.equal(store.connectionState(), "online");
    assert.equal(connectCount, 1);
    const hydrationGetsAfterBoot = storageGetCount;
    assert.ok(hydrationGetsAfterBoot > 0, "initial boot must hydrate local composer/fleet state");

    const eventSocketsAfterBoot = MockWebSocket.instances.filter((ws) => ws.url.includes("/api/events"));
    const fleetSocketsAfterBoot = MockWebSocket.instances.filter((ws) => ws.url.includes("/api/fleet/events"));
    assert.equal(eventSocketsAfterBoot.length, 1);
    assert.equal(fleetSocketsAfterBoot.length, 1);
    eventSocketsAfterBoot[0].open();
    fleetSocketsAfterBoot[0].open();
    assert.equal(store.socketState(), "live");

    // 2. Background checkAuthAndAutoPair while ready must NOT flash "checking"
    const observedPhases = [];
    const dispose = (() => {
      // Check synchronously that phase remains ready during in-flight check
      authStatusBehavior = async () => {
        observedPhases.push(ptyStore.authPhase());
        return { required: true, authenticated: true, deviceCount: 1 };
      };
      return () => {};
    })();
    await ptyStore.checkAuthAndAutoPair();
    dispose();
    assert.deepEqual(observedPhases, ["ready"]);
    assert.equal(ptyStore.authPhase(), "ready");

    // 3. Simulate session revocation -> WS 4001 on both main event stream and fleet stream
    authStatusBehavior = async () => ({ required: true, authenticated: false, deviceCount: 0 });
    eventSocketsAfterBoot[0].close(4001);
    fleetSocketsAfterBoot[0].close(4001);
    // Allow microtasks from checkAuthAndAutoPair() triggered by onClose(4001) to settle
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(store.connectionState(), "offline");
    assert.equal(ptyStore.authPhase(), "pairing_required");

    // 4. Re-pair with a new 6-digit code -> resumeAfterPairing reconnects both main & fleet without re-hydrating
    authStatusBehavior = async () => ({ required: true, authenticated: true, deviceCount: 1 });
    authPairBehavior = async () => ({ required: true, authenticated: true, deviceCount: 1 });

    const repaired = await ptyStore.submitPairingCode("654321");
    assert.equal(repaired, true);
    assert.equal(ptyStore.authPhase(), "ready");

    const resumedAfterRevoke = await store.resumeAfterPairing();
    assert.equal(resumedAfterRevoke, true);
    assert.equal(store.connectionState(), "online");
    assert.equal(connectCount, 2, "must call client.connect() again after re-pairing");
    assert.equal(storageGetCount, hydrationGetsAfterBoot, "must NOT re-run one-time local hydration on reconnect");

    const eventSocketsAfterRepair = MockWebSocket.instances.filter((ws) => ws.url.includes("/api/events"));
    const fleetSocketsAfterRepair = MockWebSocket.instances.filter((ws) => ws.url.includes("/api/fleet/events"));
    assert.equal(eventSocketsAfterRepair.length, 2, "must reopen main event stream after re-pairing");
    assert.equal(fleetSocketsAfterRepair.length, 2, "must reopen fleet event stream after re-pairing");
    eventSocketsAfterRepair[1].open();
    assert.equal(store.socketState(), "live");
  });
});

describe("Root auth gating & responsive PairingScreen / OtpCodeInput contracts", () => {
  it("gates App.tsx root rendering on authPhase while preserving holdPairingGate", async () => {
    const appSrc = await readFile(join(REPO_ROOT, "App.tsx"), "utf8");
    assert.match(appSrc, /const needsPairing = \(\) => authPhase\(\) === "pairing_required" && !holdPairingGate\(\);/);
    assert.match(appSrc, /when=\{authPhase\(\) === "checking"\}/);
    assert.match(appSrc, /when=\{authPhase\(\) === "error"\}/);
    assert.match(appSrc, /<BootLoadingShell \/>/);
    assert.match(appSrc, /<BootErrorShell \/>/);
    assert.match(appSrc, /onPress=\{\(\) => void boot\(\)\}/);
    assert.doesNotMatch(appSrc, /bg-gradient-/);
  });

  it("wires PairingScreen to resumeAfterPairing, responsive compact padding, and OtpCodeInput autoFocus", async () => {
    const pairingSrc = await readFile(join(REPO_ROOT, "src/components/PairingScreen.tsx"), "utf8");
    const otpSrc = await readFile(join(REPO_ROOT, "src/ui/otp-input.tsx"), "utf8");

    assert.match(pairingSrc, /import \{ resumeAfterPairing \} from "\.\.\/store";/);
    assert.match(pairingSrc, /void resumeAfterPairing\(\);/);
    assert.match(pairingSrc, /isRegular\(\) \? "p-6" : "px-3 py-4"/);
    assert.match(pairingSrc, /isRegular\(\) \? "p-8" : "px-4 py-5"/);
    assert.match(pairingSrc, /<OtpCodeInput[\s\S]*\bautoFocus\b/);

    assert.match(otpSrc, /autoFocus\?: boolean;/);
    assert.match(otpSrc, /autoFocus=\{props\.autoFocus\}/);
    assert.match(otpSrc, /min-w-0 flex-1 max-w-10/);
    assert.match(otpSrc, /min-w-0 flex-1 max-w-\[132px\]/);
    assert.match(otpSrc, /isRegular\(\) \? "gap-3" : "gap-2"/);
  });

  it("separates localHydrated from connectionState in src/store.ts", async () => {
    const storeSrc = await readFile(join(REPO_ROOT, "src/store.ts"), "utf8");
    assert.doesNotMatch(storeSrc, /\bbootStarted\b/);
    assert.match(storeSrc, /if \(!localHydrated\) return;/);
    assert.match(storeSrc, /export async function resumeAfterPairing\(\): Promise<boolean>/);
  });
});
