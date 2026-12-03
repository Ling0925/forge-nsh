import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { describe, it } from "node:test";
import { createAuthManager } from "../server/auth.mjs";
import { createControlPlaneHandler } from "../server/control-routes.mjs";
import { createAllowedRoots, createFleetStore } from "../server/fleet-store.mjs";
import { createGitService } from "../server/git/service.mjs";
import { createPaneDetector } from "../server/pty/detector.mjs";
import { createHerdrBridge } from "../server/pty/herdr-bridge.mjs";
import { createPtyManager } from "../server/pty/manager.mjs";

async function tempDirectory(t, label) {
  const dir = await mkdtemp(join(tmpdir(), `forge-${label}-`));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function cookieRequest(pairing) {
  return { headers: { cookie: pairing.cookie.split(";")[0] } };
}

async function callControl(handler, path, body, remoteAddress) {
  const request = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
    method: "POST", headers: {}, socket: { remoteAddress },
  });
  const response = {
    writeHead(status, headers) { Object.assign(this, { status, headers }); },
    end(raw) { this.body = JSON.parse(raw); },
  };
  assert.equal(await handler(request, response, path), true);
  return response;
}

describe("PTY 4-state detector", () => {
  it("transitions shell from idle -> working -> done -> idle on settle", () => {
    const det = createPaneDetector({ isAgentPreset: false });
    const t0 = Date.now();
    assert.equal(det.evaluate(t0).state, "idle");

    det.onForeground({ comm: "npm", shell: false });
    det.onOutput("Running tests...\n");
    assert.equal(det.evaluate(Date.now() + 100).state, "working");

    det.onForeground({ comm: "bash", shell: true });
    assert.equal(det.evaluate(Date.now() + 1500).state, "done");

    det.settle();
    assert.equal(det.evaluate(Date.now() + 2000).state, "idle");
  });

  it("detects Claude Code / Codex approval prompts as blocked", () => {
    const det = createPaneDetector({ isAgentPreset: true });
    det.onForeground({ comm: "claude", shell: false });
    det.onOutput("Do you want to make this edit to App.tsx?\n  1. Yes\n  2. No\nEsc to cancel");
    const res = det.evaluate(Date.now() + 800);
    assert.equal(res.state, "blocked");
    assert.equal(res.reason, "Approve");
  });

  it("keeps Braille spinner output classified as working instead of done", () => {
    const det = createPaneDetector({ isAgentPreset: true });
    det.onForeground({ comm: "claude", shell: false });
    det.onOutput("⠋ Thinking...\n❯ ");
    const res = det.evaluate(Date.now() + 2100);
    assert.equal(res.state, "working");
  });

  it("classifies idle CLI agent prompt after silence as done, then idle on settle", () => {
    const det = createPaneDetector({ isAgentPreset: true });
    det.onForeground({ comm: "claude", shell: false });
    det.onOutput("Finished refactoring.\n❯ ");
    const res = det.evaluate(Date.now() + 2200);
    assert.equal(res.state, "done");
    det.settle();
    assert.equal(det.evaluate(Date.now() + 2600).state, "idle");
  });

  it("detects OSC 9 notification as blocked and clears on user input", () => {
    const det = createPaneDetector({ isAgentPreset: true });
    det.onOutput("Working\x1b]9;Needs approval\x07");
    const blocked = det.evaluate(Date.now() + 100);
    assert.equal(blocked.state, "blocked");
    assert.equal(blocked.reason, "Needs approval");
    det.onInput();
    assert.notEqual(det.evaluate(Date.now() + 200).state, "blocked");
  });

  it("classifies non-zero exit as blocked and clears on settle", () => {
    const det = createPaneDetector({ isAgentPreset: false });
    det.onOutput("Error: build failed\n");
    det.onExit({ code: 2 });
    const res = det.evaluate(Date.now() + 100);
    assert.equal(res.state, "blocked");
    assert.equal(res.reason, "Exit 2");
    det.settle();
    assert.equal(det.evaluate(Date.now() + 200).state, "idle");
  });
});

describe("AuthManager pairing, rotation, HTTPS cookie & device revocation", () => {
  it("exempts loopback hosts", async () => {
    const dir = await mkdtemp(join(tmpdir(), "forge-auth-"));
    try {
      const auth = createAuthManager({ runDir: dir, host: "127.0.0.1", enabled: true });
      await auth.load();
      assert.equal(auth.required, false);
      assert.equal(auth.isAuthenticated({ headers: {} }), true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("pairs devices, sets Secure on HTTPS proxy, rotates without logout, and revokes single device", async () => {
    const dir = await mkdtemp(join(tmpdir(), "forge-auth-"));
    try {
      const notifications = [];
      const auth = createAuthManager({
        runDir: dir, host: "192.168.8.108", enabled: true, trustProxyTls: true,
        onTokensRevoked: (tokens) => notifications.push(tokens),
      });
      await auth.load();
      assert.equal(auth.required, true);
      assert.equal(auth.isAuthenticated({ headers: {} }), false);

      await assert.rejects(() => auth.pair({ code: "000000" }), /Invalid pairing/);

      const creds = auth.getPairingCredentials();
      const first = await auth.pair(
        { code: creds.code },
        { headers: { "x-forwarded-proto": "https", "user-agent": "Mozilla/5.0 (iPhone)" } },
      );
      assert.match(first.cookie, /HttpOnly/);
      assert.match(first.cookie, /SameSite=Strict/);
      assert.match(first.cookie, /Secure/);
      assert.equal(first.device.label, "Mobile Browser");

      await assert.rejects(() => auth.pair({ code: creds.code }), { statusCode: 401 });
      await assert.rejects(() => auth.pair({ token: creds.token }), { statusCode: 401 });
      const second = await auth.pair(
        { token: auth.getPairingCredentials().token },
        { headers: { "user-agent": "Mozilla/5.0 (Macintosh)" } },
      );
      assert.ok(!second.cookie.includes("; Secure"));
      assert.equal(second.device.label, "macOS Browser");

      const status = auth.statusFor({ headers: { cookie: first.cookie } });
      assert.equal(status.authenticated, true);
      assert.equal(status.deviceCount, 2);
      assert.equal(status.devices.length, 2);
      assert.equal(status.devices.find((d) => d.id === first.device.id)?.current, true);
      assert.notEqual(status.pairingToken, creds.token);

      // Rotate pairing code without invalidating existing sessions
      const rotated = auth.rotatePairing();
      assert.notEqual(rotated.token, creds.token);
      assert.equal(auth.isAuthenticated({ headers: { cookie: first.cookie } }), true);
      assert.equal(auth.isAuthenticated({ headers: { cookie: second.cookie } }), true);

      // Revoke only second device
      await auth.revokeDevice(second.device.id);
      assert.deepEqual(notifications.shift(), new Set([auth.sessionTokenFromRequest(cookieRequest(second))]));
      assert.equal(auth.isAuthenticated({ headers: { cookie: first.cookie } }), true);
      assert.equal(auth.isAuthenticated({ headers: { cookie: second.cookie } }), false);

      // Revoke all
      await auth.revokeAll();
      assert.deepEqual(notifications.shift(), new Set([auth.sessionTokenFromRequest(cookieRequest(first))]));
      assert.equal(auth.isAuthenticated({ headers: { cookie: first.cookie } }), false);
      const third = await auth.pair({ code: auth.getPairingCredentials().code });
      await auth.logout(cookieRequest(third));
      assert.deepEqual(notifications.shift(), new Set([auth.sessionTokenFromRequest(cookieRequest(third))]));
      assert.equal(auth.isAuthenticated(cookieRequest(third)), false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("FleetStore persistence and branch collision lock", () => {
  it("persists thread metadata and detects active checkout lock", async () => {
    const dir = await mkdtemp(join(tmpdir(), "forge-fleet-"));
    try {
      const store = createFleetStore(dir);
      await store.load();
      await store.upsertThread("sess-1", {
        kind: "forge",
        isolation: "shared",
        workspace: "/tmp/demo-repo",
        pinned: true,
      });
      assert.equal(store.getThread("sess-1")?.pinned, true);

      const lockHit = store.findRunningCheckoutLock("/tmp/demo-repo", ["sess-1"]);
      assert.equal(lockHit?.sessionId, "sess-1");
      const lockMiss = store.findRunningCheckoutLock("/tmp/demo-repo", ["sess-other"]);
      assert.equal(lockMiss, undefined);

      // Reload from disk in fresh instance
      const store2 = createFleetStore(dir);
      await store2.load();
      assert.equal(store2.getThread("sess-1")?.pinned, true);

      await store2.deleteThread("sess-1");
      assert.equal(store2.getThread("sess-1"), undefined);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("LAN pairing security", () => {
  it("ignores malformed cookies and trusts forwarded TLS only when enabled", async (t) => {
    const runDir = await tempDirectory(t, "tls");
    const auth = createAuthManager({ runDir, host: "127.0.0.1", publicOrigin: "https://forge.example.test", enabled: true });
    assert.equal(auth.required, true);
    assert.equal(auth.isAuthenticated({ headers: { cookie: "forge_nsh_session=%ZZ" } }), false);
    const forwarded = { headers: { "x-forwarded-proto": "https" } };
    const first = await auth.pair({ code: auth.getPairingCredentials().code }, forwarded);
    assert.doesNotMatch(first.cookie, /; Secure/);
    assert.equal(auth.statusFor({ headers: { cookie: `a=%; ${cookieRequest(first).headers.cookie}; b=%F0` } }).authenticated, true);

    const nativeTls = { ...forwarded, socket: { encrypted: true } };
    const second = await auth.pair({ token: auth.getPairingCredentials().token }, nativeTls);
    assert.match(second.cookie, /; Secure/);
    assert.match((await auth.logout({ ...cookieRequest(second), socket: nativeTls.socket })).cookie, /; Secure/);
  });

  it("applies a sliding per-IP limit and returns HTTP Retry-After", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 1_000 });
    const runDir = await tempDirectory(t, "limit");
    const authManager = createAuthManager({ runDir, host: "192.168.8.108", enabled: true });
    const handler = createControlPlaneHandler({ authManager, securityHeaders: () => ({}) });
    const ip = "192.168.8.10";
    const pair = (body, address = ip) => callControl(handler, "/api/auth/pair", body, address);
    assert.equal((await pair({ code: "wrong" })).status, 401);
    t.mock.timers.tick(30_000);
    for (let i = 0; i < 3; i++) assert.equal((await pair({ code: "wrong" })).status, 401);
    const limited = await pair({ token: "wrong" });
    assert.equal(limited.status, 429);
    assert.equal(limited.headers["Retry-After"], "30");
    assert.match(limited.body.error, /Too many pairing attempts/);
    const { code } = authManager.getPairingCredentials();
    assert.equal((await pair({ code })).status, 429);
    assert.equal((await pair({ code: "wrong" }, "192.168.8.11")).status, 401);
    t.mock.timers.tick(30_000);
    assert.equal((await pair({ code })).status, 200);
  });

  it("rotates both credentials after global failures, clears counters, and ignores forwarded IPs", async (t) => {
    const runDir = await tempDirectory(t, "global-limit");
    const auth = createAuthManager({ runDir, host: "192.168.8.108", enabled: true });
    const initial = auth.getPairingCredentials();
    const request = (ip, ix) => ({ socket: { remoteAddress: ip }, headers: { "x-forwarded-for": `192.0.2.${ix}` } });
    for (const [ip, count] of [["192.168.8.10", 5], ["192.168.8.11", 4], ["192.168.8.12", 1]]) {
      for (let i = 0; i < count; i++) {
        await assert.rejects(() => auth.pair({ code: "wrong" }, request(ip, i)), { statusCode: i === 4 ? 429 : 401 });
      }
    }
    const rotated = auth.getPairingCredentials();
    assert.notEqual(rotated.token, initial.token);
    assert.notEqual(rotated.code, initial.code);
    await assert.rejects(() => auth.pair({ token: initial.token }, request("192.168.8.10", 15)), { statusCode: 401 });
    await auth.pair({ code: rotated.code }, request("192.168.8.10", 16));
  });

  it("rejects expired pairing credentials and redeems a fresh code/link at most once under concurrency", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 1_000 });
    const runDir = await tempDirectory(t, "expiry");
    const auth = createAuthManager({ runDir, host: "192.168.8.108", enabled: true, pairingTtlMs: 1000 });
    const initial = auth.getPairingCredentials();
    t.mock.timers.tick(1000);
    await assert.rejects(() => auth.pair({ token: initial.token }), { statusCode: 401, message: /expired/ });
    await assert.rejects(() => auth.pair({ code: initial.code }), { statusCode: 401 });
    const next = auth.getPairingCredentials();
    const results = await Promise.allSettled([auth.pair({ code: next.code }), auth.pair({ token: next.token })]);
    assert.equal(results[0].status, "fulfilled");
    assert.equal(results[1].reason.statusCode, 401);
    assert.notEqual(auth.getPairingCredentials().code, next.code);
    assert.notEqual(auth.getPairingCredentials().token, next.token);
  });

  it("persists concurrent pairing and revocation without losing the final session set", async (t) => {
    const runDir = await tempDirectory(t, "auth-writes");
    const config = { runDir, host: "192.168.8.108", enabled: true };
    const auth = createAuthManager(config);
    const p1 = auth.pair({ code: auth.getPairingCredentials().code });
    const p2 = auth.pair({ token: auth.getPairingCredentials().token });
    const [first, second] = await Promise.all([p1, p2]);
    const [, third] = await Promise.all([
      auth.revokeDevice(first.device.id),
      auth.pair({ token: auth.getPairingCredentials().token }),
      auth.logout(cookieRequest(second)),
    ]);
    const loaded = createAuthManager(config);
    await loaded.load();
    assert.equal(loaded.isAuthenticated(cookieRequest(first)), false);
    assert.equal(loaded.isAuthenticated(cookieRequest(second)), false);
    assert.equal(loaded.isAuthenticated(cookieRequest(third)), true);
    assert.deepEqual(await readdir(runDir), ["auth-sessions.json"]);
  });
});

function git(cwd, ...args) {
  return execFileSync("git", args, {
    cwd, encoding: "utf8",
    env: {
      ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Forge Test", GIT_AUTHOR_EMAIL: "test@example.test",
      GIT_COMMITTER_NAME: "Forge Test", GIT_COMMITTER_EMAIL: "test@example.test",
    },
  }).trim();
}

async function workspaceFixture(t, { repo = false } = {}) {
  const dir = await tempDirectory(t, "workspaces");
  const launchWorkspace = join(dir, "launch");
  const runDir = join(dir, "run");
  const outside = join(dir, "launch-sibling");
  await Promise.all([launchWorkspace, runDir, outside].map((path) => mkdir(path)));
  const fleetStore = createFleetStore(runDir);
  const config = { runDir, launchWorkspace, fleetStore };
  const getAllowedRoots = createAllowedRoots(config);
  const gitService = createGitService({ ...config, getAllowedRoots });
  let head;
  if (repo) {
    git(launchWorkspace, "init", "-q", "-b", "main");
    await writeFile(join(launchWorkspace, "tracked.txt"), "initial\n");
    git(launchWorkspace, "add", "--", "tracked.txt");
    head = git(launchWorkspace, "commit-tree", git(launchWorkspace, "write-tree"), "-m", "fixture");
    git(launchWorkspace, "update-ref", "refs/heads/main", head);
  }
  return { ...config, getAllowedRoots, gitService, outside, head };
}

describe("Git/file and PTY workspace boundary", () => {
  it("uses live persisted registration, managed roots, and legacy fleet metadata", async (t) => {
    const { runDir, launchWorkspace, fleetStore, gitService, outside } = await workspaceFixture(t);
    const pty = createPtyManager({ runDir, launchWorkspace, fleetStore });
    t.after(() => pty.disposeAll());
    const unregistered = join(outside, "child");
    await mkdir(unregistered);
    const alias = join(launchWorkspace, "alias");
    await symlink(outside, alias);
    for (const cwd of [outside, alias]) {
      await assert.rejects(gitService.repoInfo(cwd), { statusCode: 403 });
      await assert.rejects(pty.spawnPane({ cwd }), { statusCode: 403 });
    }
    const handler = createControlPlaneHandler({ fleetStore, securityHeaders: () => ({}) });
    const allow = (path) => callControl(handler, "/api/fleet/workspaces/allow", { path });
    await writeFile(join(outside, "file"), "fixture");
    for (const path of [null, "relative-path", join(outside, "missing"), join(outside, "file")]) {
      assert.equal((await allow(path)).status, 400);
    }
    assert.deepEqual((await allow(alias)).body, { ok: true, path: outside });
    assert.equal((await allow(outside)).status, 200);
    assert.equal((await gitService.repoInfo(unregistered)).path, unregistered);
    const pane = await pty.spawnPane({ cwd: alias, argv: ["/bin/true"] });
    assert.equal(pane.cwd, outside);
    const scratch = await gitService.createScratch({ slug: "fixture" });
    assert.equal((await gitService.repoInfo(scratch.path)).path, scratch.path);
    const managedWorktrees = join(runDir, "worktrees");
    await mkdir(managedWorktrees);
    assert.equal((await gitService.repoInfo(managedWorktrees)).path, managedWorktrees);
    const reloaded = createFleetStore(runDir);
    await reloaded.load();
    assert.deepEqual(reloaded.getAllowedWorkspaces(), [outside]);

    for (const key of ["workspace", "repoRoot", "worktreePath"]) {
      const legacy = join(runDir, key);
      await mkdir(legacy);
      await fleetStore.upsertThread(key, { [key]: legacy });
      assert.equal((await gitService.repoInfo(legacy)).path, legacy);
      await fleetStore.deleteThread(key);
      await assert.rejects(gitService.repoInfo(legacy), { statusCode: 403 });
    }
  });

  it("does not trust a symlink replacing a managed or registered root", async (t) => {
    const { runDir, launchWorkspace, fleetStore, gitService, outside } = await workspaceFixture(t);
    const pty = createPtyManager({ runDir, launchWorkspace, fleetStore });
    t.after(() => pty.disposeAll());
    const registered = join(runDir, "registered");
    await mkdir(registered);
    await fleetStore.addAllowedWorkspace(registered);
    const pane = await pty.spawnPane({ cwd: registered, argv: ["/bin/true"] });
    await rename(registered, join(runDir, "relocated"));
    await symlink(outside, registered);
    await symlink(outside, join(runDir, "scratch"));
    await symlink(outside, join(runDir, "worktrees"));
    await assert.rejects(gitService.repoInfo(registered), { statusCode: 403 });
    assert.throws(() => pty.restartPane(pane.id), { statusCode: 403 });
    await assert.rejects(gitService.createScratch(), { statusCode: 403 });
    await assert.rejects(gitService.removeWorktree({ worktreePath: join(runDir, "worktrees") }), { statusCode: 403 });
    assert.deepEqual(await readdir(outside), []);
  });

  it("keeps absolute and relative reads/writes inside the selected root and rejects symlink escapes", async (t) => {
    const { launchWorkspace: rootPath, gitService, outside } = await workspaceFixture(t, { repo: true });
    const file = join(rootPath, "edited.txt");
    const external = join(outside, "protected.txt");
    await writeFile(external, "unchanged");
    await gitService.writeFileContent({ rootPath, filePath: file, content: "first" });
    assert.equal((await gitService.readFilePreview({ rootPath, filePath: "edited.txt" })).content, "first");
    await gitService.writeFileContent({ rootPath, filePath: "edited.txt", content: "second" });
    assert.equal((await gitService.readFilePreview({ rootPath, filePath: file })).content, "second");
    await symlink(file, join(rootPath, "internal-link"));
    assert.equal((await gitService.readFilePreview({ rootPath, filePath: "internal-link" })).content, "second");
    await symlink(outside, join(rootPath, "external-dir"));
    await symlink(external, join(rootPath, "external-link"));
    await symlink(join(outside, "missing"), join(rootPath, "dangling-link"));
    await symlink(join(rootPath, ".git"), join(rootPath, "git-alias"));
    for (const filePath of [external, "../launch-sibling/protected.txt", "external-dir/protected.txt", "external-link"]) {
      await assert.rejects(gitService.readFilePreview({ rootPath, filePath }), { statusCode: 403 });
      await assert.rejects(gitService.writeFileContent({ rootPath, filePath, content: "no" }), { statusCode: 403 });
    }
    for (const filePath of ["dangling-link", "git-alias/config"]) {
      await assert.rejects(gitService.writeFileContent({ rootPath, filePath, content: "no" }), { statusCode: 403 });
    }
    await assert.rejects(gitService.listFiles({ rootPath, dirPath: "external-dir" }), { statusCode: 403 });
    await assert.rejects(gitService.discardFile({ path: rootPath, filePath: "external-dir/protected.txt" }), { statusCode: 403 });
    await gitService.discardFile({ path: rootPath, filePath: "external-link" });
    await assert.rejects(lstat(join(rootPath, "external-link")), { code: "ENOENT" });
    assert.equal(await readFile(external, "utf8"), "unchanged");
  });

  it("does not let Git discover an unauthorized parent checkout", async (t) => {
    const { runDir, launchWorkspace, fleetStore, outside } = await workspaceFixture(t);
    const child = join(outside, "allowed-child");
    await mkdir(child);
    await writeFile(join(child, "inside.txt"), "workspace");
    git(outside, "init", "-q", "-b", "main");
    await fleetStore.addAllowedWorkspace(child);
    const service = createGitService({ runDir, launchWorkspace, fleetStore });
    await assert.rejects(service.status(child), { statusCode: 403 });
    assert.deepEqual((await service.searchFiles({ rootPath: child, query: "inside" })).files, ["inside.txt"]);
  });

  it("returns an in-worktree workspace when the base ref replaces the selected subdirectory with a symlink", async (t) => {
    const { launchWorkspace, gitService, outside, head } = await workspaceFixture(t, { repo: true });
    const selected = join(launchWorkspace, "selected");
    await symlink(outside, selected);
    git(launchWorkspace, "add", "--", "selected");
    const baseRef = git(launchWorkspace, "commit-tree", git(launchWorkspace, "write-tree"), "-p", head, "-m", "base fixture");
    git(launchWorkspace, "rm", "-q", "--cached", "--", "selected");
    await rm(selected);
    await mkdir(selected);
    const worktree = await gitService.createWorktree({ repoPath: selected, baseRef });
    assert.equal(worktree.workspacePath, worktree.worktreePath);
    assert.deepEqual(await readdir(outside), []);
  });
});

describe("Git and PTY argument handling", () => {
  it("rejects option-shaped and malformed Git ref/remote inputs before command execution", async (t) => {
    const { launchWorkspace: path, gitService: service } = await workspaceFixture(t, { repo: true });
    const invalid = "--output=/tmp/pwn";
    for (const action of [
      () => service.createWorktree({ repoPath: path, baseRef: invalid }),
      () => service.createWorktree({ repoPath: path, branchName: invalid }),
      () => service.diff({ path, mode: "branch", baseRef: invalid }),
      () => service.checkout({ path, branch: invalid }),
      () => service.createBranch({ path, branch: "valid", baseRef: invalid }),
      () => service.createBranch({ path, branch: invalid }),
      () => service.commitDiff({ path, hash: invalid }),
      () => service.push({ path, remote: invalid }),
      () => service.push({ path, branch: invalid }),
      () => service.pull({ path, remote: invalid }),
      () => service.pull({ path, branch: invalid }),
      () => service.createPr({ path, title: "Test", base: invalid }),
      () => service.createPr({ path, title: "Test", head: invalid }),
    ]) {
      await assert.rejects(action, /Invalid/);
    }
    for (const branch of ["", "a..b", "a@{1}", "a b", "a\tb", "a\0b", "a\\b", "a~1", "a^1", "a:b", "a?b", "a*b", "a[b", "a".repeat(256)]) {
      await assert.rejects(service.checkout({ path, branch }), /Invalid branch/);
    }
    await assert.rejects(service.push({ path, remote: "https://example.test/repo" }), /Invalid Git remote/);
    await assert.rejects(service.pull({ path, remote: "not-configured" }), /not configured/);
  });

  it("preserves valid branch, worktree, diff, and configured push/pull behavior", async (t) => {
    const { launchWorkspace: path, gitService: service, outside, head } = await workspaceFixture(t, { repo: true });
    const worktree = await service.createWorktree({ repoPath: path, branchName: "test/worktree", baseRef: "main" });
    assert.equal(worktree.baseRevision, head);
    assert.equal((await service.createBranch({ path, branch: "test/branch", baseRef: "main" })).branch, "test/branch");
    assert.equal((await service.checkout({ path, branch: "main" })).branch, "main");
    await writeFile(join(path, "tracked.txt"), "updated\n");
    assert.equal((await service.diff({ path, mode: "branch", baseRef: "main" })).files[0].path, "tracked.txt");
    assert.match((await service.commitDiff({ path, hash: head })).patch, /\+initial/);
    git(outside, "init", "-q", "--bare");
    git(path, "remote", "add", "origin", outside);
    assert.equal((await service.push({ path, remote: "origin", branch: "main" })).branch, "main");
    assert.equal((await service.pull({ path, remote: "origin", branch: "main" })).status.branch, "main");
    assert.equal((await service.pull({ path })).status.branch, "main");
    assert.equal((await service.removeWorktree({ worktreePath: worktree.worktreePath, repoRoot: path })).removed, true);
    await assert.rejects(lstat(worktree.worktreePath), { code: "ENOENT" });
  });

  it("spawns direct argv and passes shell-looking argument text literally", { timeout: 5000 }, async (t) => {
    const { launchWorkspace } = await workspaceFixture(t);
    let resolveExit;
    const exited = new Promise((resolve) => { resolveExit = resolve; });
    const pty = createPtyManager({
      launchWorkspace,
      onFleetEvent: ({ pane }) => { if (pane?.exited) resolveExit(pane); },
    });
    t.after(() => pty.disposeAll());
    for (const argv of [[], [""], [42], ["foo\0bar"], "not-an-array", ["/bin/true", ""]]) {
      await assert.rejects(pty.spawnPane({ argv }), /argv must be/);
    }
    assert.deepEqual(pty.listPanes(), []);
    const literal = "hello $HOME ; two words";
    const pane = await pty.spawnPane({
      argv: [process.execPath, "-e", "console.log(process.argv[1])", literal],
      command: "printf WRONG",
    });
    assert.equal((await exited).exitCode, 0);
    assert.equal(pty.readTail(pane.id).trim(), literal);
  });

  it("passes Herdr terminal and program arguments as argv rather than shell syntax", async (t) => {
    const bin = await tempDirectory(t, "hc");
    const fakeHc = join(bin, "hc");
    await writeFile(fakeHc, `#!${process.execPath}\nconsole.log(JSON.stringify(process.argv.slice(2)));\n`);
    await chmod(fakeHc, 0o700);
    const originalPath = process.env.PATH;
    process.env.PATH = `${bin}:${originalPath ?? ""}`;
    t.after(() => { if (originalPath === undefined) delete process.env.PATH; else process.env.PATH = originalPath; });
    const bridge = createHerdrBridge({ ptyManager: { spawnPane: (options) => options } });
    const attach = await bridge.attachTerminal({ target: "machine/t7" });
    assert.deepEqual(attach.argv, [fakeHc, "attach", "machine/t7"]);
    assert.equal(attach.command, undefined);
    await assert.rejects(bridge.attachTerminal({ target: "--observe" }), /Invalid Herdr/);
    await assert.rejects(bridge.runTerminal({ argv: null }), /argv must be/);
    assert.deepEqual(await bridge.runTerminal({ machine: "remote", argv: ["echo", "$HOME ; two words"] }),
      ["run", "--bg", "--json", "--on", "remote", "--", "echo", "$HOME ; two words"]);
  });
});
