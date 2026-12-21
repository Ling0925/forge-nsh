import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { register } from "node:module";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

register(new URL("./nsh-test-loader.mjs", import.meta.url));

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

describe("refresh-coordinator.ts: pure-TS contracts", () => {
  it("keeps src/refresh-coordinator.ts pure TS with zero nsh imports", async () => {
    const src = await readFile(join(REPO_ROOT, "src/refresh-coordinator.ts"), "utf8");
    assert.equal(/\bfrom\s+["']nsh/.test(src), false, "src/refresh-coordinator.ts must not import nsh");
  });

  it("deduplicates workspace-allow calls, retries after failure, and clears on reset()", async () => {
    const { createWorkspaceAllowDeduper } = await import("../src/refresh-coordinator.ts");
    const calls = [];
    let shouldFail = false;
    const deduper = createWorkspaceAllowDeduper(async (path) => {
      calls.push(path);
      await delay(15);
      if (shouldFail) throw new Error("network down");
    });

    // Concurrent calls for the same path coalesce to 1 call
    await Promise.all([deduper.allow("/repo/a"), deduper.allow("  /repo/a  ")]);
    assert.deepEqual(calls, ["/repo/a"]);
    assert.equal(deduper.has("/repo/a"), true);

    // Subsequent call for already-allowed path is skipped
    await deduper.allow("/repo/a");
    assert.deepEqual(calls, ["/repo/a"]);

    // Failed allow is NOT cached so retry succeeds
    shouldFail = true;
    await assert.rejects(() => deduper.allow("/repo/b"), /network down/);
    assert.equal(deduper.has("/repo/b"), false);

    shouldFail = false;
    await deduper.allow("/repo/b");
    assert.equal(deduper.has("/repo/b"), true);
    assert.deepEqual(calls, ["/repo/a", "/repo/b", "/repo/b"]);

    // reset() clears session cache so paths are allowed again after reconnect
    deduper.reset();
    assert.equal(deduper.has("/repo/a"), false);
    await deduper.allow("/repo/a");
    assert.deepEqual(calls, ["/repo/a", "/repo/b", "/repo/b", "/repo/a"]);
  });

  it("cancels HTTP fallback when WS hello arrives, and triggers fallback on timeout", async () => {
    const { createFleetHelloFallback } = await import("../src/refresh-coordinator.ts");
    let fallbackCount = 0;
    const controller = createFleetHelloFallback({
      timeoutMs: 40,
      onFallback: () => {
        fallbackCount += 1;
      },
    });

    // Case 1: hello arrives before timeout -> fallback never runs
    controller.resetBeforeConnect();
    controller.arm();
    await delay(10);
    controller.markHelloReceived();
    await delay(50);
    assert.equal(fallbackCount, 0);

    // Case 2: hello never arrives -> fallback fires once
    controller.resetBeforeConnect();
    controller.arm();
    await delay(60);
    assert.equal(fallbackCount, 1);
  });
});

describe("store.ts & integrations.ts: parallel refresh, startup dedupe & Herdr short-circuit", () => {
  const LATENCY_MS = 50;
  let requestLog = [];
  let failRpcMethods = new Set();
  let failAllowPaths = new Set();
  let herdrAvailableFlag = true;
  let sendFleetHello = true;
  const sockets = [];
  const windowListeners = new Map();

  function jsonResponse(data, status = 200) {
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: new Headers({ "content-type": "application/json" }),
      async json() { return data; },
      async text() { return JSON.stringify(data); },
    };
  }

  // Install browser-like globals before importing store/integrations
  globalThis.location = { origin: "http://127.0.0.1:4173", href: "http://127.0.0.1:4173/" };
  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener(type, fn) {
      const list = windowListeners.get(type) ?? [];
      list.push(fn);
      windowListeners.set(type, list);
    },
    removeEventListener() {},
  };
  globalThis.document = {
    visibilityState: "visible",
    addEventListener() {},
    removeEventListener() {},
  };

  class MockWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;

    constructor(url) {
      this.url = url;
      this.readyState = MockWebSocket.CONNECTING;
      this.onopen = null;
      this.onmessage = null;
      this.onclose = null;
      this.onerror = null;
      sockets.push(this);

      setTimeout(() => {
        if (this.readyState === MockWebSocket.CLOSED) return;
        this.readyState = MockWebSocket.OPEN;
        this.onopen?.({});
        if (url.includes("/api/fleet/events") && sendFleetHello) {
          setTimeout(() => {
            if (this.readyState !== MockWebSocket.OPEN) return;
            this.onmessage?.({
              data: JSON.stringify({
                type: "hello",
                cursor: 1,
                panes: [],
                presets: [{ id: "shell", label: "Shell", command: "bash", isAgent: false, available: true }],
                threads: {
                  t1: { sessionId: "t1", workspace: "/repo/alpha", kind: "forge", isolation: "shared" },
                },
                settled: {},
                snoozed: {},
              }),
            });
          }, 5);
        }
      }, 5);
    }

    send() {}
    close() {
      this.readyState = MockWebSocket.CLOSED;
    }
  }

  globalThis.WebSocket = MockWebSocket;

  globalThis.fetch = async (input, init) => {
    const urlStr = typeof input === "string" ? input : input.url;
    const pathname = new URL(urlStr, "http://127.0.0.1:4173").pathname;
    let body;
    if (init?.body) {
      try { body = JSON.parse(String(init.body)); } catch {}
    }
    const label = pathname === "/api/rpc" && body?.method ? `rpc:${body.method}` : pathname;
    requestLog.push({ label, pathname, body, startedAt: performance.now() });
    await delay(LATENCY_MS);

    if (pathname === "/api/auth/status") {
      return jsonResponse({ required: false, authenticated: true, deviceCount: 1 });
    }
    if (pathname === "/api/connect") {
      return jsonResponse({ clientId: "test-client", workspace: "/repo/alpha", cursor: 1, serverVersion: "0.1.0" });
    }
    if (pathname === "/api/fleet/meta") {
      return jsonResponse({ threads: {}, settled: {}, snoozed: {}, panes: [], presets: [], cursor: 1 });
    }
    if (pathname === "/api/fleet/workspaces/allow") {
      if (failAllowPaths.has(body?.path)) {
        return jsonResponse({ error: "allow failed" }, 500);
      }
      return jsonResponse({ ok: true, path: body?.path });
    }
    if (pathname === "/api/fleet/runtime") {
      return jsonResponse({
        controlSocketPath: "/tmp/forge.sock",
        ctlScriptPath: "/app/scripts/ctl.mjs",
        nodePath: process.execPath,
        workspace: "/repo/alpha",
        herdrAvailable: herdrAvailableFlag,
      });
    }
    if (pathname === "/api/pty/presets") return jsonResponse({ presets: [] });
    if (pathname === "/api/pty/panes") return jsonResponse({ panes: [] });
    if (pathname === "/api/herdr/status") {
      return jsonResponse({ available: herdrAvailableFlag, version: herdrAvailableFlag ? "hc 0.9.0" : undefined });
    }
    if (pathname === "/api/herdr/list") {
      return jsonResponse({
        available: herdrAvailableFlag,
        terminals: herdrAvailableFlag ? [{ id: "t1", name: "dev", machine: "local", state: "idle", command: "bash" }] : [],
      });
    }
    if (pathname === "/api/herdr/machines") {
      return jsonResponse({
        available: herdrAvailableFlag,
        machines: herdrAvailableFlag ? [{ id: "m1", target: "ssh://box", status: "ready" }] : [],
      });
    }
    if (pathname === "/api/rpc") {
      const rpcMethod = body?.method;
      if (failRpcMethods.has(rpcMethod)) {
        return jsonResponse({
          id: body?.id,
          method: rpcMethod,
          ok: false,
          error: { message: `${rpcMethod} failed`, code: "ERR" },
        });
      }
      const ok = (result) => jsonResponse({ id: body?.id, method: rpcMethod, ok: true, result });
      switch (rpcMethod) {
        case "listProjects":
          return ok([{ id: "p1", name: "Alpha", primaryWorkspace: "/repo/alpha", additionalFolders: ["/repo/shared"] }]);
        case "listSessions":
          return ok([]);
        case "getHostState":
          return ok({ activeRuns: [], approvals: [], inputQueues: {} });
        case "getSettings":
          return ok({ defaultPermission: "workspace", theme: "system", providers: [] });
        case "listModels":
          return ok(["gpt-5", "claude-sonnet"]);
        case "getSuperAgentState":
          return ok({ enabled: true, status: "idle" });
        case "listWorkItems":
          return ok([{ id: "w1", title: "Work 1" }]);
        case "listSuggestions":
          return ok([{ id: "sg1", title: "Suggestion 1" }]);
        case "listOutbox":
          return ok([{ id: "ob1", title: "Outbox 1" }]);
        case "listMcpServers":
          return ok([]);
        case "listPlugins":
          return ok([]);
        default:
          return ok(null);
      }
    }
    return jsonResponse({ ok: true });
  };

  it("deduplicates cold boot workspace-allow calls and skips HTTP meta/pty fetches when WS hello arrives", async () => {
    const { Storage } = await import("nsh");
    await Storage.setItem(
      "forge-nsh:fleet-meta:v1",
      JSON.stringify({ workspaces: ["/repo/alpha", "/repo/shared"], collapsedProjects: [], settled: {}, snoozed: {} }),
    );
    const store = await import("../src/store.ts");

    requestLog = [];
    sendFleetHello = true;
    await store.boot();
    await delay(LATENCY_MS * 2);

    const allowCalls = requestLog.filter((r) => r.pathname === "/api/fleet/workspaces/allow");
    assert.equal(allowCalls.length, 2, "Each workspace path must be allowed strictly once across boot + refreshProjects");
    assert.deepEqual(
      allowCalls.map((r) => r.body.path).sort(),
      ["/repo/alpha", "/repo/shared"],
    );
    assert.equal(
      requestLog.some((r) => r.pathname === "/api/fleet/meta"),
      false,
      "Cold boot must not unconditionally fetch /api/fleet/meta when WS hello arrives",
    );
    assert.equal(
      requestLog.some((r) => r.pathname === "/api/pty/panes" || r.pathname === "/api/pty/presets"),
      false,
      "Cold boot must not unconditionally fetch /api/pty/* when WS hello arrives",
    );
    assert.ok(store.threadMetaMap().t1, "WS hello must hydrate threadMetaMap");

    // Triggering offline clears workspace-allow dedupe so subsequent refreshProjects retries allow
    for (const listener of windowListeners.get("offline") ?? []) listener();
    requestLog = [];
    await store.refreshProjects();
    await delay(LATENCY_MS + 15);
    assert.equal(
      requestLog.filter((r) => r.pathname === "/api/fleet/workspaces/allow").length,
      2,
      "After offline reset, workspace-allow paths must be sent again",
    );
  });

  it("runs manualRefresh branches concurrently (~1x latency instead of ~5x)", async () => {
    const store = await import("../src/store.ts");
    requestLog = [];
    const t0 = performance.now();
    await store.manualRefresh();
    const elapsed = performance.now() - t0;

    // Sequential would take >= 5 * 50ms = 250ms; parallel should finish in ~50-110ms
    assert.ok(
      elapsed < LATENCY_MS * 2.5,
      `Expected parallel manualRefresh (< ${LATENCY_MS * 2.5}ms), took ${Math.round(elapsed)}ms`,
    );
    const labels = new Set(requestLog.map((r) => r.label));
    assert.ok(labels.has("rpc:listProjects"));
    assert.ok(labels.has("rpc:listSessions"));
    assert.ok(labels.has("rpc:getHostState"));
    assert.ok(labels.has("/api/fleet/meta"));
    assert.ok(labels.has("rpc:getSuperAgentState"));
  });

  it("runs refreshCoreConfig RPCs concurrently and preserves error handling on getSettings failure", async () => {
    const store = await import("../src/store.ts");
    requestLog = [];
    const t0 = performance.now();
    const ok = await store.refreshCoreConfig();
    const elapsed = performance.now() - t0;

    assert.equal(ok, true);
    assert.ok(
      elapsed < LATENCY_MS * 1.8,
      `Expected parallel refreshCoreConfig (< ${LATENCY_MS * 1.8}ms), took ${Math.round(elapsed)}ms`,
    );
    assert.deepEqual(store.availableModels(), ["gpt-5", "claude-sonnet"]);

    // Failure of getSettings must still set error state and return false
    failRpcMethods = new Set(["getSettings"]);
    try {
      const failed = await store.refreshCoreConfig();
      assert.equal(failed, false);
      assert.equal(store.settingsLoadState(), "error");
      assert.ok(store.settingsLoadError());
    } finally {
      failRpcMethods = new Set();
    }
  });

  it("runs refreshSuperAgent RPCs concurrently and skips committing list results when getSuperAgentState fails", async () => {
    const store = await import("../src/store.ts");
    requestLog = [];
    const t0 = performance.now();
    await store.refreshSuperAgent();
    const elapsed = performance.now() - t0;

    assert.ok(
      elapsed < LATENCY_MS * 1.8,
      `Expected parallel refreshSuperAgent (< ${LATENCY_MS * 1.8}ms), took ${Math.round(elapsed)}ms`,
    );
    assert.equal(store.workItems().length, 1);

    // Clear workItems then fail getSuperAgentState -> workItems must remain empty
    store.workItems.set([]);
    store.suggestions.set([]);
    store.outboxItems.set([]);
    failRpcMethods = new Set(["getSuperAgentState"]);
    try {
      await store.refreshSuperAgent();
      assert.equal(store.superAgentState(), undefined);
      assert.equal(store.workItems().length, 0, "Must not commit workItems when getSuperAgentState fails");
      assert.equal(store.suggestions().length, 0, "Must not commit suggestions when getSuperAgentState fails");
      assert.equal(store.outboxItems().length, 0, "Must not commit outboxItems when getSuperAgentState fails");
    } finally {
      failRpcMethods = new Set();
    }
  });

  it("short-circuits Herdr fetches when herdrAvailable is false and parallelizes Herdr fetches when true", async () => {
    const integrations = await import("../src/integrations.ts");

    // Case 1: herdrAvailable = true -> 2 stages (runtime + parallel status/list/machines)
    herdrAvailableFlag = true;
    requestLog = [];
    const t0True = performance.now();
    await integrations.refreshIntegrations();
    const elapsedTrue = performance.now() - t0True;
    assert.ok(
      elapsedTrue < LATENCY_MS * 2.8,
      `Expected 2-stage refreshIntegrations (< ${LATENCY_MS * 2.8}ms), took ${Math.round(elapsedTrue)}ms`,
    );
    assert.equal(integrations.herdrAvailable(), true);
    assert.equal(integrations.herdrVersion(), "hc 0.9.0");
    assert.equal(integrations.herdrTerminals().length, 1);
    assert.equal(integrations.herdrMachines().length, 1);

    // Case 2: herdrAvailable = false -> 1 stage, zero /api/herdr/* requests
    herdrAvailableFlag = false;
    requestLog = [];
    const t0False = performance.now();
    await integrations.refreshIntegrations();
    const elapsedFalse = performance.now() - t0False;
    assert.ok(
      elapsedFalse < LATENCY_MS * 1.8,
      `Expected 1-stage short-circuited refreshIntegrations (< ${LATENCY_MS * 1.8}ms), took ${Math.round(elapsedFalse)}ms`,
    );
    assert.equal(
      requestLog.some((r) => r.pathname.startsWith("/api/herdr/")),
      false,
      "Must not call /api/herdr/* when /api/fleet/runtime reports herdrAvailable=false",
    );
    assert.equal(integrations.herdrAvailable(), false);
    assert.equal(integrations.herdrTerminals().length, 0);
    assert.equal(integrations.herdrMachines().length, 0);

    for (const sock of sockets) sock.close();
  });
});
