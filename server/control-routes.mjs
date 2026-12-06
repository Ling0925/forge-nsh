import { promisify } from "node:util";
import { gzip } from "node:zlib";

const gzipAsync = promisify(gzip);
const MAX_BODY_BYTES = 1024 * 512;
const GZIP_MIN_BYTES = 4096;

function acceptsGzip(request) {
  const header = request?.headers?.["accept-encoding"];
  return typeof header === "string" && /\bgzip\b/i.test(header);
}

async function readJsonBody(request) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) {
      const err = new Error("Request body too large");
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Expected JSON object");
    }
    return parsed;
  } catch {
    const err = new Error("Invalid JSON request body");
    err.statusCode = 400;
    throw err;
  }
}

export function createControlPlaneHandler({
  gitService,
  fleetStore,
  ptyManager,
  herdrBridge,
  authManager,
  runtimeMeta,
  securityHeaders,
  getFleetCursor = () => 0,
}) {
  async function sendJson(request, response, status, payload, extraHeaders = {}) {
    const body = JSON.stringify(payload);
    const rawBytes = Buffer.byteLength(body);
    const headers = {
      ...securityHeaders(),
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    };
    if (rawBytes >= GZIP_MIN_BYTES && acceptsGzip(request)) {
      const compressed = await gzipAsync(Buffer.from(body, "utf8"));
      headers["Content-Encoding"] = "gzip";
      headers.Vary = headers.Vary ? `${headers.Vary}, Accept-Encoding` : "Accept-Encoding";
      headers["Content-Length"] = String(compressed.length);
      response.writeHead(status, headers);
      response.end(compressed);
      return;
    }
    headers["Content-Length"] = String(rawBytes);
    response.writeHead(status, headers);
    response.end(body);
  }

  return async function handleControlRoute(request, response, pathname) {
    const isAuth = pathname.startsWith("/api/auth/");
    const isGit = pathname.startsWith("/api/git/");
    const isFleet = pathname.startsWith("/api/fleet/");
    const isPty = pathname.startsWith("/api/pty/");
    const isHerdr = pathname.startsWith("/api/herdr/");
    if (!isAuth && !isGit && !isFleet && !isPty && !isHerdr) return false;

    const respond = (status, payload, extraHeaders) => sendJson(request, response, status, payload, extraHeaders);

    try {
      if (isAuth) {
        if (pathname === "/api/auth/status" && request.method === "GET") {
          await respond(200, authManager.statusFor(request));
          return true;
        }
        if (pathname === "/api/auth/pair" && request.method === "POST") {
          const body = await readJsonBody(request);
          const result = await authManager.pair(body, request);
          await respond(
            200,
            { ok: true, device: result.device, status: authManager.statusFor({ headers: { cookie: result.cookie } }) },
            { "Set-Cookie": result.cookie },
          );
          return true;
        }
        if (pathname === "/api/auth/logout" && request.method === "POST") {
          const result = await authManager.logout(request);
          await respond(200, { ok: true }, { "Set-Cookie": result.cookie });
          return true;
        }
        if (pathname === "/api/auth/rotate" && request.method === "POST") {
          if (!authManager.isAuthenticated(request)) {
            await respond(401, { error: "Authentication required" });
            return true;
          }
          const pairing = authManager.rotatePairing();
          await respond(200, { ok: true, pairingCode: pairing.code, pairingToken: pairing.token });
          return true;
        }
        if (pathname === "/api/auth/devices/revoke" && request.method === "POST") {
          if (!authManager.isAuthenticated(request)) {
            await respond(401, { error: "Authentication required" });
            return true;
          }
          const body = await readJsonBody(request);
          const result = await authManager.revokeDevice(body.id);
          await respond(200, result);
          return true;
        }
        if (pathname === "/api/auth/revoke-all" && request.method === "POST") {
          if (!authManager.isAuthenticated(request)) {
            await respond(401, { error: "Authentication required" });
            return true;
          }
          const result = await authManager.revokeAll();
          await respond(200, { ok: true, pairingCode: result.pairing.code });
          return true;
        }
        await respond(404, { error: "Unknown auth route" });
        return true;
      }

      if (isFleet) {
        if (pathname === "/api/fleet/meta" && request.method === "GET") {
          await respond(200, {
            ...fleetStore.getState(),
            panes: ptyManager.listPanes(),
            presets: ptyManager.getPresets(),
            cursor: getFleetCursor(),
          });
          return true;
        }
        if (pathname === "/api/fleet/state/patch" && request.method === "POST") {
          const state = await fleetStore.patchState(await readJsonBody(request));
          await respond(200, { ok: true, ...state });
          return true;
        }
        if (pathname === "/api/fleet/runtime" && request.method === "GET") {
          await respond(200, {
            ...runtimeMeta,
            herdrAvailable: herdrBridge.available,
          });
          return true;
        }
        if (pathname === "/api/fleet/workspaces/allow" && request.method === "POST") {
          const body = await readJsonBody(request);
          const path = await fleetStore.addAllowedWorkspace(body.path);
          await respond(200, { ok: true, path });
          return true;
        }
        if (pathname === "/api/fleet/threads/meta" && request.method === "POST") {
          const body = await readJsonBody(request);
          const { sessionId, ...meta } = body;
          const saved = await fleetStore.upsertThread(sessionId, meta);
          await respond(200, { thread: saved });
          return true;
        }
        if (pathname === "/api/fleet/threads/delete" && request.method === "POST") {
          const body = await readJsonBody(request);
          const result = await fleetStore.deleteThread(body.sessionId);
          await respond(200, result);
          return true;
        }
        await respond(404, { error: "Unknown fleet route" });
        return true;
      }

      if (isHerdr) {
        if (pathname === "/api/herdr/status" && request.method === "GET") {
          await respond(200, await herdrBridge.status());
          return true;
        }
        if (pathname === "/api/herdr/list" && request.method === "GET") {
          await respond(200, await herdrBridge.listTerminals());
          return true;
        }
        if (pathname === "/api/herdr/machines" && request.method === "GET") {
          await respond(200, await herdrBridge.listMachines());
          return true;
        }
        if (request.method !== "POST") {
          await respond(405, { error: "POST required" });
          return true;
        }
        const body = await readJsonBody(request);
        if (pathname === "/api/herdr/run") {
          await respond(200, await herdrBridge.runTerminal(body));
          return true;
        }
        if (pathname === "/api/herdr/attach") {
          const pane = await herdrBridge.attachTerminal(body);
          await respond(200, { pane });
          return true;
        }
        if (pathname === "/api/herdr/kill") {
          await respond(200, await herdrBridge.killTerminal(body.target));
          return true;
        }
        await respond(404, { error: "Unknown herdr route" });
        return true;
      }

      if (isPty) {
        if (pathname === "/api/pty/presets" && request.method === "GET") {
          await respond(200, { presets: ptyManager.getPresets() });
          return true;
        }
        if (pathname === "/api/pty/panes" && request.method === "GET") {
          await respond(200, { panes: ptyManager.listPanes() });
          return true;
        }
        if (request.method !== "POST") {
          await respond(405, { error: "POST required" });
          return true;
        }
        const body = await readJsonBody(request);
        if (pathname === "/api/pty/panes/spawn") {
          const pane = await ptyManager.spawnPane(body);
          await respond(200, { pane });
          return true;
        }
        if (pathname === "/api/pty/panes/input") {
          const ok = ptyManager.writeInput(body.paneId, body.data);
          if (!ok) {
            await respond(404, { error: "Pane not active" });
            return true;
          }
          await respond(200, { ok: true });
          return true;
        }
        if (pathname === "/api/pty/panes/settle") {
          const pane = ptyManager.settlePane(body.paneId);
          if (!pane) {
            await respond(404, { error: "Pane not found" });
            return true;
          }
          await respond(200, { pane });
          return true;
        }
        if (pathname === "/api/pty/panes/read") {
          const text = ptyManager.readTail(body.paneId, body.lines);
          if (text === undefined) {
            await respond(404, { error: "Pane not found" });
            return true;
          }
          await respond(200, { text });
          return true;
        }
        if (pathname === "/api/pty/panes/restart") {
          const pane = await ptyManager.restartPane(body.paneId);
          if (!pane) {
            await respond(404, { error: "Pane not found" });
            return true;
          }
          await respond(200, { pane });
          return true;
        }
        if (pathname === "/api/pty/panes/kill") {
          const ok = ptyManager.killPane(body.paneId);
          await respond(200, { ok });
          return true;
        }
        await respond(404, { error: "Unknown pty route" });
        return true;
      }

      if (request.method !== "POST") {
        await respond(405, { error: "POST required" });
        return true;
      }

      const body = await readJsonBody(request);

      switch (pathname) {
        case "/api/git/repo-info":
          await respond(200, await gitService.repoInfo(body.path, { fresh: body.fresh === true }));
          return true;
        case "/api/git/worktrees/create":
          await respond(200, await gitService.createWorktree(body));
          return true;
        case "/api/git/worktrees/remove":
          await respond(200, await gitService.removeWorktree(body));
          return true;
        case "/api/git/scratch/create":
          await respond(200, await gitService.createScratch(body));
          return true;
        case "/api/git/status":
          await respond(200, await gitService.status(body.path, undefined, { fresh: body.fresh === true }));
          return true;
        case "/api/git/diff":
          await respond(200, await gitService.diff(body));
          return true;
        case "/api/git/log":
          await respond(200, await gitService.log(body));
          return true;
        case "/api/git/commit-diff":
          await respond(200, await gitService.commitDiff(body));
          return true;
        case "/api/git/checkout":
          await respond(200, await gitService.checkout(body));
          return true;
        case "/api/git/branch/create":
          await respond(200, await gitService.createBranch(body));
          return true;
        case "/api/git/pull":
          await respond(200, await gitService.pull(body));
          return true;
        case "/api/git/stash":
          await respond(200, await gitService.stash(body));
          return true;
        case "/api/git/commit":
          await respond(200, await gitService.commit(body));
          return true;
        case "/api/git/push":
          await respond(200, await gitService.push(body));
          return true;
        case "/api/git/pr":
          await respond(200, await gitService.createPr(body));
          return true;
        case "/api/git/pr/status":
          await respond(200, await gitService.prStatus(body));
          return true;
        case "/api/git/discard":
          await respond(200, await gitService.discardFile(body));
          return true;
        case "/api/git/files/list":
          await respond(200, await gitService.listFiles(body));
          return true;
        case "/api/git/files/read":
          await respond(200, await gitService.readFilePreview(body));
          return true;
        case "/api/git/files/search":
          await respond(200, await gitService.searchFiles(body));
          return true;
        case "/api/git/files/index":
          await respond(200, await gitService.searchFiles({
            rootPath: body.rootPath,
            query: "",
            limit: body.limit ?? 2500,
          }));
          return true;
        case "/api/git/files/write":
          await respond(200, await gitService.writeFileContent(body));
          return true;
        case "/api/git/scripts":
          await respond(200, await gitService.discoverScripts(body));
          return true;
        case "/api/git/summary-batch":
          await respond(200, await gitService.summaryBatch(body));
          return true;
        default:
          await respond(404, { error: "Unknown git route" });
          return true;
      }
    } catch (error) {
      const status = typeof error?.statusCode === "number" ? error.statusCode : 400;
      await respond(status, {
        error: error instanceof Error ? error.message : String(error),
        ...(status === 409 && error.conflict ? { conflict: error.conflict } : {}),
      }, status === 429 && error.retryAfter ? { "Retry-After": String(error.retryAfter) } : {});
      return true;
    }
  };
}
