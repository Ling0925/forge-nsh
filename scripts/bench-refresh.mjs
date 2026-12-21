import { register } from "node:module";
import { performance } from "node:perf_hooks";

register(new URL("./nsh-test-loader.mjs", import.meta.url));

const RPC_LATENCY_MS = Number(process.env.BENCH_LATENCY_MS ?? 50);

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

let stats = { total: 0, byEndpoint: new Map() };
let herdrAvailableFlag = true;
let fleetHelloDelayMs = 10;

function resetStats() {
  stats = { total: 0, byEndpoint: new Map() };
}

function recordRequest(label) {
  stats.total += 1;
  stats.byEndpoint.set(label, (stats.byEndpoint.get(label) ?? 0) + 1);
}

// Install minimal browser globals (location, fetch, WebSocket)
globalThis.location = { origin: "http://127.0.0.1:4173", href: "http://127.0.0.1:4173/" };
globalThis.window = {
  innerWidth: 1280,
  innerHeight: 800,
  addEventListener() {},
  removeEventListener() {},
};
globalThis.document = {
  visibilityState: "visible",
  addEventListener() {},
  removeEventListener() {},
};

const activeSockets = [];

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
    activeSockets.push(this);

    setTimeout(() => {
      if (this.readyState === MockWebSocket.CLOSED) return;
      this.readyState = MockWebSocket.OPEN;
      this.onopen?.({});
      if (url.includes("/api/fleet/events")) {
        setTimeout(() => {
          if (this.readyState !== MockWebSocket.OPEN) return;
          this.onmessage?.({
            data: JSON.stringify({
              type: "hello",
              cursor: 1,
              panes: [],
              presets: [{ id: "shell", label: "Shell", command: "bash", isAgent: false, available: true }],
              threads: {
                s1: { sessionId: "s1", workspace: "/repo/alpha", kind: "forge", isolation: "shared" },
              },
              settled: {},
              snoozed: {},
            }),
          });
        }, fleetHelloDelayMs);
      }
    }, 5);
  }

  send() {}

  close() {
    this.readyState = MockWebSocket.CLOSED;
  }
}

globalThis.WebSocket = MockWebSocket;

function jsonResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ "content-type": "application/json" }),
    async json() { return data; },
    async text() { return JSON.stringify(data); },
  };
}

globalThis.fetch = async (input, init) => {
  const urlStr = typeof input === "string" ? input : input.url;
  const pathname = new URL(urlStr, "http://127.0.0.1:4173").pathname;
  let label = pathname;
  let rpcMethod;
  let rpcId;
  if (pathname === "/api/rpc" && init?.body) {
    try {
      const body = JSON.parse(String(init.body));
      rpcMethod = body.method;
      rpcId = body.id;
      label = `rpc:${rpcMethod}`;
    } catch {
      // ignore
    }
  }
  const rpcOk = (result) => jsonResponse({ id: rpcId, method: rpcMethod, ok: true, result });
  recordRequest(label);
  await delay(RPC_LATENCY_MS);

  if (pathname === "/api/auth/status") {
    return jsonResponse({ required: false, authenticated: true, deviceCount: 1 });
  }
  if (pathname === "/api/connect") {
    return jsonResponse({
      clientId: "bench-client",
      workspace: "/repo/alpha",
      cursor: 1,
      serverVersion: "0.1.0",
    });
  }
  if (pathname === "/api/fleet/meta") {
    return jsonResponse({ threads: {}, settled: {}, snoozed: {}, panes: [], presets: [], cursor: 1 });
  }
  if (pathname === "/api/fleet/workspaces/allow") {
    return jsonResponse({ ok: true, path: "/repo/alpha" });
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
  if (pathname === "/api/pty/presets") {
    return jsonResponse({ presets: [] });
  }
  if (pathname === "/api/pty/panes") {
    return jsonResponse({ panes: [] });
  }
  if (pathname === "/api/herdr/status") {
    return jsonResponse({
      available: herdrAvailableFlag,
      version: herdrAvailableFlag ? "hc 0.9.0" : undefined,
    });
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
    switch (rpcMethod) {
      case "listProjects":
        return rpcOk([
          {
            id: "p1",
            name: "Alpha",
            primaryWorkspace: "/repo/alpha",
            additionalFolders: ["/repo/shared"],
          },
        ]);
      case "listSessions":
        return rpcOk([]);
      case "getHostState":
        return rpcOk({ activeRuns: [], approvals: [], inputQueues: {} });
      case "getSettings":
        return rpcOk({
          defaultPermission: "workspace",
          theme: "system",
          providers: [],
        });
      case "listModels":
        return rpcOk(["gpt-5", "claude-sonnet"]);
      case "getSuperAgentState":
        return rpcOk({ enabled: true, status: "idle" });
      case "listWorkItems":
        return rpcOk([]);
      case "listSuggestions":
        return rpcOk([]);
      case "listOutbox":
        return rpcOk([]);
      case "listMcpServers":
        return rpcOk([]);
      case "listPlugins":
        return rpcOk([]);
      default:
        return rpcOk(null);
    }
  }
  return jsonResponse({ ok: true });
};

const { Storage } = await import("nsh");
// Pre-seed registeredWorkspaces with the same paths that listProjects will return
// so cold boot exercises workspace-allow overlap between boot() and refreshProjects().
await Storage.setItem(
  "forge-nsh:fleet-meta:v1",
  JSON.stringify({
    workspaces: ["/repo/alpha", "/repo/shared"],
    collapsedProjects: [],
    settled: {},
    snoozed: {},
  }),
);

const store = await import("../src/store.ts");
const integrations = await import("../src/integrations.ts");

async function measure(name, fn) {
  resetStats();
  const start = performance.now();
  await fn();
  // Give fire-and-forget microtasks a brief tick to register their fetch calls
  await delay(15);
  const elapsedMs = Math.round(performance.now() - start);
  const endpoints = Object.fromEntries([...stats.byEndpoint.entries()].sort());
  return { name, elapsedMs, totalRequests: stats.total, endpoints };
}

const results = [];

results.push(await measure("boot", async () => {
  await store.boot();
}));

// Wait for any background refreshSuperAgent from boot to settle before next measurement
await delay(RPC_LATENCY_MS * 3);

results.push(await measure("manualRefresh", async () => {
  await store.manualRefresh();
}));

results.push(await measure("refreshCoreConfig", async () => {
  await store.refreshCoreConfig();
}));

results.push(await measure("refreshSuperAgent", async () => {
  await store.refreshSuperAgent();
}));

herdrAvailableFlag = true;
results.push(await measure("refreshIntegrations (herdrAvailable=true)", async () => {
  await integrations.refreshIntegrations();
}));

herdrAvailableFlag = false;
results.push(await measure("refreshIntegrations (herdrAvailable=false)", async () => {
  await integrations.refreshIntegrations();
}));

for (const sock of activeSockets) sock.close();

console.log(JSON.stringify({ latencyMs: RPC_LATENCY_MS, results }, null, 2));
process.exit(0);
