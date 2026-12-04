const MAX_BODY_BYTES = 1024 * 512;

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
  function sendJson(response, status, payload, extraHeaders = {}) {
    const body = JSON.stringify(payload);
    response.writeHead(status, {
      ...securityHeaders(),
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Length": Buffer.byteLength(body),
      ...extraHeaders,
    });
    response.end(body);
  }

  return async function handleControlRoute(request, response, pathname) {
    const isAuth = pathname.startsWith("/api/auth/");
    const isGit = pathname.startsWith("/api/git/");
    const isFleet = pathname.startsWith("/api/fleet/");
    const isPty = pathname.startsWith("/api/pty/");
    const isHerdr = pathname.startsWith("/api/herdr/");
    if (!isAuth && !isGit && !isFleet && !isPty && !isHerdr) return false;

    try {
      if (isAuth) {
        if (pathname === "/api/auth/status" && request.method === "GET") {
          sendJson(response, 200, authManager.statusFor(request));
          return true;
        }
        if (pathname === "/api/auth/pair" && request.method === "POST") {
          const body = await readJsonBody(request);
          const result = await authManager.pair(body, request);
          sendJson(
            response,
            200,
            { ok: true, device: result.device, status: authManager.statusFor({ headers: { cookie: result.cookie } }) },
            { "Set-Cookie": result.cookie },
          );
          return true;
        }
        if (pathname === "/api/auth/logout" && request.method === "POST") {
          const result = await authManager.logout(request);
          sendJson(response, 200, { ok: true }, { "Set-Cookie": result.cookie });
          return true;
        }
        if (pathname === "/api/auth/rotate" && request.method === "POST") {
          if (!authManager.isAuthenticated(request)) {
            sendJson(response, 401, { error: "Authentication required" });
            return true;
          }
          const pairing = authManager.rotatePairing();
          sendJson(response, 200, { ok: true, pairingCode: pairing.code, pairingToken: pairing.token });
          return true;
        }
        if (pathname === "/api/auth/devices/revoke" && request.method === "POST") {
          if (!authManager.isAuthenticated(request)) {
            sendJson(response, 401, { error: "Authentication required" });
            return true;
          }
          const body = await readJsonBody(request);
          const result = await authManager.revokeDevice(body.id);
          sendJson(response, 200, result);
          return true;
        }
        if (pathname === "/api/auth/revoke-all" && request.method === "POST") {
          if (!authManager.isAuthenticated(request)) {
            sendJson(response, 401, { error: "Authentication required" });
            return true;
          }
          const result = await authManager.revokeAll();
          sendJson(response, 200, { ok: true, pairingCode: result.pairing.code });
          return true;
        }
        sendJson(response, 404, { error: "Unknown auth route" });
        return true;
      }

      if (isFleet) {
        if (pathname === "/api/fleet/meta" && request.method === "GET") {
          sendJson(response, 200, {
            ...fleetStore.getState(),
            panes: ptyManager.listPanes(),
            presets: ptyManager.getPresets(),
            cursor: getFleetCursor(),
          });
          return true;
        }
        if (pathname === "/api/fleet/state/patch" && request.method === "POST") {
          const state = await fleetStore.patchState(await readJsonBody(request));
          sendJson(response, 200, { ok: true, ...state });
          return true;
        }
        if (pathname === "/api/fleet/runtime" && request.method === "GET") {
          sendJson(response, 200, {
            ...runtimeMeta,
            herdrAvailable: herdrBridge.available,
          });
          return true;
        }
        if (pathname === "/api/fleet/workspaces/allow" && request.method === "POST") {
          const body = await readJsonBody(request);
          const path = await fleetStore.addAllowedWorkspace(body.path);
          sendJson(response, 200, { ok: true, path });
          return true;
        }
        if (pathname === "/api/fleet/threads/meta" && request.method === "POST") {
          const body = await readJsonBody(request);
          const { sessionId, ...meta } = body;
          const saved = await fleetStore.upsertThread(sessionId, meta);
          sendJson(response, 200, { thread: saved });
          return true;
        }
        if (pathname === "/api/fleet/threads/delete" && request.method === "POST") {
          const body = await readJsonBody(request);
          const result = await fleetStore.deleteThread(body.sessionId);
          sendJson(response, 200, result);
          return true;
        }
        sendJson(response, 404, { error: "Unknown fleet route" });
        return true;
      }

      if (isHerdr) {
        if (pathname === "/api/herdr/status" && request.method === "GET") {
          sendJson(response, 200, await herdrBridge.status());
          return true;
        }
        if (pathname === "/api/herdr/list" && request.method === "GET") {
          sendJson(response, 200, await herdrBridge.listTerminals());
          return true;
        }
        if (pathname === "/api/herdr/machines" && request.method === "GET") {
          sendJson(response, 200, await herdrBridge.listMachines());
          return true;
        }
        if (request.method !== "POST") {
          sendJson(response, 405, { error: "POST required" });
          return true;
        }
        const body = await readJsonBody(request);
        if (pathname === "/api/herdr/run") {
          sendJson(response, 200, await herdrBridge.runTerminal(body));
          return true;
        }
        if (pathname === "/api/herdr/attach") {
          const pane = await herdrBridge.attachTerminal(body);
          sendJson(response, 200, { pane });
          return true;
        }
        if (pathname === "/api/herdr/kill") {
          sendJson(response, 200, await herdrBridge.killTerminal(body.target));
          return true;
        }
        sendJson(response, 404, { error: "Unknown herdr route" });
        return true;
      }

      if (isPty) {
        if (pathname === "/api/pty/presets" && request.method === "GET") {
          sendJson(response, 200, { presets: ptyManager.getPresets() });
          return true;
        }
        if (pathname === "/api/pty/panes" && request.method === "GET") {
          sendJson(response, 200, { panes: ptyManager.listPanes() });
          return true;
        }
        if (request.method !== "POST") {
          sendJson(response, 405, { error: "POST required" });
          return true;
        }
        const body = await readJsonBody(request);
        if (pathname === "/api/pty/panes/spawn") {
          const pane = await ptyManager.spawnPane(body);
          sendJson(response, 200, { pane });
          return true;
        }
        if (pathname === "/api/pty/panes/input") {
          const ok = ptyManager.writeInput(body.paneId, body.data);
          if (!ok) return sendJson(response, 404, { error: "Pane not active" }), true;
          sendJson(response, 200, { ok: true });
          return true;
        }
        if (pathname === "/api/pty/panes/settle") {
          const pane = ptyManager.settlePane(body.paneId);
          if (!pane) return sendJson(response, 404, { error: "Pane not found" }), true;
          sendJson(response, 200, { pane });
          return true;
        }
        if (pathname === "/api/pty/panes/read") {
          const text = ptyManager.readTail(body.paneId, body.lines);
          if (text === undefined) return sendJson(response, 404, { error: "Pane not found" }), true;
          sendJson(response, 200, { text });
          return true;
        }
        if (pathname === "/api/pty/panes/restart") {
          const pane = await ptyManager.restartPane(body.paneId);
          if (!pane) return sendJson(response, 404, { error: "Pane not found" }), true;
          sendJson(response, 200, { pane });
          return true;
        }
        if (pathname === "/api/pty/panes/kill") {
          const ok = ptyManager.killPane(body.paneId);
          sendJson(response, 200, { ok });
          return true;
        }
        sendJson(response, 404, { error: "Unknown pty route" });
        return true;
      }

      if (request.method !== "POST") {
        sendJson(response, 405, { error: "POST required" });
        return true;
      }

      const body = await readJsonBody(request);

      switch (pathname) {
        case "/api/git/repo-info":
          sendJson(response, 200, await gitService.repoInfo(body.path));
          return true;
        case "/api/git/worktrees/create":
          sendJson(response, 200, await gitService.createWorktree(body));
          return true;
        case "/api/git/worktrees/remove":
          sendJson(response, 200, await gitService.removeWorktree(body));
          return true;
        case "/api/git/scratch/create":
          sendJson(response, 200, await gitService.createScratch(body));
          return true;
        case "/api/git/status":
          sendJson(response, 200, await gitService.status(body.path));
          return true;
        case "/api/git/diff":
          sendJson(response, 200, await gitService.diff(body));
          return true;
        case "/api/git/log":
          sendJson(response, 200, await gitService.log(body));
          return true;
        case "/api/git/commit-diff":
          sendJson(response, 200, await gitService.commitDiff(body));
          return true;
        case "/api/git/checkout":
          sendJson(response, 200, await gitService.checkout(body));
          return true;
        case "/api/git/branch/create":
          sendJson(response, 200, await gitService.createBranch(body));
          return true;
        case "/api/git/pull":
          sendJson(response, 200, await gitService.pull(body));
          return true;
        case "/api/git/stash":
          sendJson(response, 200, await gitService.stash(body));
          return true;
        case "/api/git/commit":
          sendJson(response, 200, await gitService.commit(body));
          return true;
        case "/api/git/push":
          sendJson(response, 200, await gitService.push(body));
          return true;
        case "/api/git/pr":
          sendJson(response, 200, await gitService.createPr(body));
          return true;
        case "/api/git/pr/status":
          sendJson(response, 200, await gitService.prStatus(body));
          return true;
        case "/api/git/discard":
          sendJson(response, 200, await gitService.discardFile(body));
          return true;
        case "/api/git/files/list":
          sendJson(response, 200, await gitService.listFiles(body));
          return true;
        case "/api/git/files/read":
          sendJson(response, 200, await gitService.readFilePreview(body));
          return true;
        case "/api/git/files/search":
          sendJson(response, 200, await gitService.searchFiles(body));
          return true;
        case "/api/git/files/write":
          sendJson(response, 200, await gitService.writeFileContent(body));
          return true;
        case "/api/git/scripts":
          sendJson(response, 200, await gitService.discoverScripts(body));
          return true;
        case "/api/git/summary-batch":
          sendJson(response, 200, await gitService.summaryBatch(body));
          return true;
        default:
          sendJson(response, 404, { error: "Unknown git route" });
          return true;
      }
    } catch (error) {
      const status = typeof error?.statusCode === "number" ? error.statusCode : 400;
      sendJson(response, status, {
        error: error instanceof Error ? error.message : String(error),
        ...(status === 409 && error.conflict ? { conflict: error.conflict } : {}),
      }, status === 429 && error.retryAfter ? { "Retry-After": String(error.retryAfter) } : {});
      return true;
    }
  };
}
