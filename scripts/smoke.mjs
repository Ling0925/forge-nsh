#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

async function freePort() {
  const server = createServer();
  await new Promise((done, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", done);
  });
  const port = server.address().port;
  await new Promise((done) => server.close(done));
  return port;
}

async function waitFor(check, child, timeout = 10000) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`service exited with code ${child.exitCode}`);
    try {
      return await check();
    } catch (error) {
      lastError = error;
      await new Promise((done) => setTimeout(done, 120));
    }
  }
  throw lastError ?? new Error("timed out waiting for service");
}

const temp = await mkdtemp(join(tmpdir(), "forge-nsh-smoke-"));
const workspace = join(temp, "workspace");
const forgeHome = join(temp, "forge-home");
const runDir = join(temp, "run");
await mkdir(workspace, { recursive: true });
await mkdir(forgeHome, { recursive: true });
await mkdir(runDir, { recursive: true });
const port = await freePort();
const url = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, [
  join(root, "scripts", "forge-nsh.mjs"),
  "--host", "127.0.0.1",
  "--port", String(port),
  "--workspace", workspace,
  "--forge-home", forgeHome,
  "--run-dir", runDir,
], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
let output = "";
child.stdout.on("data", (chunk) => { output += chunk.toString("utf8"); });
child.stderr.on("data", (chunk) => { output += chunk.toString("utf8"); });

const results = [];
async function stop() {
  if (child.exitCode === null) child.kill("SIGTERM");
  await Promise.race([
    new Promise((done) => child.once("exit", done)),
    new Promise((done) => setTimeout(done, 3500)),
  ]);
  if (child.exitCode === null) child.kill("SIGKILL");
  await rm(temp, { recursive: true, force: true });
}

try {
  await waitFor(async () => {
    const response = await fetch(`${url}/`, { cache: "no-store" });
    if (!response.ok) throw new Error(`index HTTP ${response.status}`);
    return response;
  }, child);

  const index = await fetch(`${url}/`, { cache: "no-store" });
  const html = await index.text();
  const csp = index.headers.get("content-security-policy") ?? "";
  if (!html.includes("id=\"nsh-app\"")) throw new Error("index does not contain the NSH app manifest");
  if (!csp.includes("script-src 'self' 'wasm-unsafe-eval'")) throw new Error("CSP lacks wasm script support");
  if (!csp.includes(`ws://127.0.0.1:${port}`)) throw new Error("CSP lacks WebSocket origin");
  results.push(`index ok (${html.length} bytes, CSP ok)`);

  const wasm = html.match(/"wasm":"([^"]+\.wasm)"/)?.[1];
  if (!wasm) throw new Error("wasm filename not found in index");
  const wasmResponse = await fetch(`${url}/${wasm}`);
  if (!wasmResponse.ok) throw new Error(`wasm HTTP ${wasmResponse.status}`);
  const wasmType = wasmResponse.headers.get("content-type");
  if (wasmType !== "application/wasm") throw new Error(`wasm MIME is ${wasmType}`);
  await wasmResponse.arrayBuffer();
  results.push(`wasm ok (${wasm}, ${wasmType})`);

  const faviconResponse = await fetch(`${url}/favicon.ico`, { cache: "no-store" });
  if (faviconResponse.status !== 200 && faviconResponse.status !== 204) {
    throw new Error(`favicon HTTP ${faviconResponse.status}`);
  }
  await faviconResponse.arrayBuffer();
  results.push(`favicon ok (HTTP ${faviconResponse.status})`);

  const connect = await fetch(`${url}/api/connect`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: url,
    },
    body: "{}",
  });
  if (!connect.ok) throw new Error(`/api/connect HTTP ${connect.status}: ${await connect.text()}`);
  const connected = await connect.json();
  if (!connected.clientId || !Number.isSafeInteger(connected.cursor)) {
    throw new Error("/api/connect returned no clientId/cursor");
  }
  results.push(`/api/connect ok (client ${connected.clientId.slice(0, 8)}, cursor ${connected.cursor})`);

  const rpc = await fetch(`${url}/api/rpc`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: url,
      "X-Forge-Client": connected.clientId,
    },
    body: JSON.stringify({ id: crypto.randomUUID(), method: "listSessions" }),
  });
  if (!rpc.ok) throw new Error(`listSessions HTTP ${rpc.status}`);
  const listed = await rpc.json();
  if (!listed.ok || !Array.isArray(listed.result)) throw new Error("listSessions RPC failed");
  results.push(`proxied RPC listSessions ok (${listed.result.length} sessions)`);

  if (connected.restrictWorkspace !== false) {
    throw new Error("expected multi-workspace mode to be enabled by default");
  }
  const browse = await fetch(`${url}/api/workspaces/browse`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: url,
      "X-Forge-Client": connected.clientId,
    },
    body: "{}",
  });
  if (!browse.ok) throw new Error(`/api/workspaces/browse HTTP ${browse.status}`);
  const browsed = await browse.json();
  if (typeof browsed.path !== "string" || !Array.isArray(browsed.directories)) {
    throw new Error("/api/workspaces/browse returned invalid page");
  }
  results.push(`/api/workspaces/browse ok (${browsed.path})`);

  // Verify Project CRUD + multi-folder additionalFolders browsing + projectId session binding
  const extraFolder = join(temp, "extra-lib");
  await mkdir(extraFolder, { recursive: true });
  await writeFile(join(extraFolder, "shared.txt"), "hello from extra folder\n", "utf8");
  const saveProjRes = await fetch(`${url}/api/rpc`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: url,
      "X-Forge-Client": connected.clientId,
    },
    body: JSON.stringify({
      id: crypto.randomUUID(),
      method: "saveProject",
      input: {
        project: {
          id: "smoke-proj",
          name: "Smoke Project",
          primaryWorkspace: workspace,
          additionalFolders: [extraFolder],
        },
        expectedRevision: 0,
      },
    }),
  });
  if (!saveProjRes.ok) throw new Error(`saveProject HTTP ${saveProjRes.status}: ${await saveProjRes.text()}`);
  const savedProj = await saveProjRes.json();
  if (!savedProj.ok || savedProj.result?.id !== "smoke-proj" || savedProj.result?.additionalFolders?.length !== 1) {
    throw new Error(`saveProject failed: ${JSON.stringify(savedProj)}`);
  }
  const listProjRes = await fetch(`${url}/api/rpc`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: url,
      "X-Forge-Client": connected.clientId,
    },
    body: JSON.stringify({ id: crypto.randomUUID(), method: "listProjects" }),
  });
  const listedProj = await listProjRes.json();
  if (!listedProj.ok || !listedProj.result?.some((p) => p.id === "smoke-proj")) {
    throw new Error(`listProjects missing smoke-proj: ${JSON.stringify(listedProj)}`);
  }
  const removeProjRes = await fetch(`${url}/api/rpc`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: url,
      "X-Forge-Client": connected.clientId,
    },
    body: JSON.stringify({
      id: crypto.randomUUID(),
      method: "removeProject",
      input: { projectId: "smoke-proj", expectedRevision: savedProj.result.revision, deleteMemory: true },
    }),
  });
  const removedProj = await removeProjRes.json();
  if (!removedProj.ok || removedProj.result?.id !== "smoke-proj") {
    throw new Error(`removeProject failed: ${JSON.stringify(removedProj)}`);
  }
  results.push("project CRUD RPC ok (saveProject -> listProjects -> removeProject)");

  // Verify built-in forge-orchestrator MCP auto-registration & Bot getDispatcherSession RPC
  const listMcpRes = await fetch(`${url}/api/rpc`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: url,
      "X-Forge-Client": connected.clientId,
    },
    body: JSON.stringify({ id: crypto.randomUUID(), method: "listMcpServers" }),
  });
  const listedMcp = await listMcpRes.json();
  if (!listedMcp.ok || !listedMcp.result?.some((m) => m.id === "forge-orchestrator" && m.enabled)) {
    throw new Error(`forge-orchestrator MCP not auto-registered: ${JSON.stringify(listedMcp)}`);
  }
  await fetch(`${url}/api/rpc`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: url,
      "X-Forge-Client": connected.clientId,
    },
    body: JSON.stringify({
      id: crypto.randomUUID(),
      method: "updateSettings",
      input: { settings: { baseUrl: "http://127.0.0.1:1/v1", model: "smoke-model" } },
    }),
  });
  const botRes1 = await fetch(`${url}/api/rpc`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: url,
      "X-Forge-Client": connected.clientId,
    },
    body: JSON.stringify({ id: crypto.randomUUID(), method: "getDispatcherSession", workspace }),
  });
  const bot1 = await botRes1.json();
  const botRes2 = await fetch(`${url}/api/rpc`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: url,
      "X-Forge-Client": connected.clientId,
    },
    body: JSON.stringify({ id: crypto.randomUUID(), method: "getDispatcherSession", workspace }),
  });
  const bot2 = await botRes2.json();
  if (
    !bot1.ok ||
    !bot2.ok ||
    bot1.result?.agentRole?.kind !== "dispatcher" ||
    bot1.result?.id !== bot2.result?.id
  ) {
    throw new Error(`getDispatcherSession singleton check failed: ${JSON.stringify({ bot1, bot2 })}`);
  }
  results.push(`bot dispatcher + built-in MCP ok (${bot1.result.id.slice(0, 8)})`);

  // Verify Agent Profile save (expectedRevision: 0) & remove (expectedRevision: 1) contract
  const saveProfileRes = await fetch(`${url}/api/rpc`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: url,
      "X-Forge-Client": connected.clientId,
    },
    body: JSON.stringify({
      id: crypto.randomUUID(),
      method: "updateSettings",
      input: {
        agent: {
          type: "save",
          profile: {
            id: "smoke-worker",
            name: "Smoke Worker",
            description: "Automated smoke test profile",
            whenToUse: "Testing profile creation",
            instructions: "Verify tests cleanly.",
            enabled: true,
            model: { mode: "inherit" },
            permission: "workspace",
            tools: { mode: "inherit" },
            isolation: "worktree",
          },
          expectedRevision: 0,
        },
      },
    }),
  });
  if (!saveProfileRes.ok) throw new Error(`updateSettings save profile HTTP ${saveProfileRes.status}: ${await saveProfileRes.text()}`);
  const savedProfile = await saveProfileRes.json();
  const createdProfile = savedProfile?.result?.agentProfiles?.find((p) => p.id === "smoke-worker");
  if (!savedProfile.ok || !createdProfile) {
    throw new Error(`failed to save agent profile: ${JSON.stringify(savedProfile)}`);
  }
  const removeProfileRes = await fetch(`${url}/api/rpc`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: url,
      "X-Forge-Client": connected.clientId,
    },
    body: JSON.stringify({
      id: crypto.randomUUID(),
      method: "updateSettings",
      input: {
        agent: {
          type: "remove",
          id: "smoke-worker",
          expectedRevision: createdProfile.revision,
        },
      },
    }),
  });
  if (!removeProfileRes.ok) throw new Error(`updateSettings remove profile HTTP ${removeProfileRes.status}: ${await removeProfileRes.text()}`);
  const removedProfile = await removeProfileRes.json();
  if (!removedProfile.ok || removedProfile?.result?.agentProfiles?.some((p) => p.id === "smoke-worker")) {
    throw new Error(`failed to remove agent profile: ${JSON.stringify(removedProfile)}`);
  }
  results.push("proxied RPC agentProfile save/remove ok (expectedRevision contract)");

  // Phase 2 checks: Fleet meta, Scratch, Git Worktree, Live Diff, Commit, Branch Lock
  const fleetMeta = await fetch(`${url}/api/fleet/meta`, { cache: "no-store" });
  if (!fleetMeta.ok) throw new Error(`/api/fleet/meta HTTP ${fleetMeta.status}`);
  const scratchRes = await fetch(`${url}/api/git/scratch/create`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ slug: "smoke" }),
  });
  if (!scratchRes.ok) throw new Error(`/api/git/scratch/create HTTP ${scratchRes.status}`);
  const scratch = await scratchRes.json();
  if (typeof scratch.path !== "string") throw new Error("scratch path missing");
  results.push(`/api/git/scratch/create ok (${scratch.path})`);

  // Initialize a real temporary git repo in workspace to exercise worktree + diff + commit
  const gitEnv = { ...process.env, GIT_AUTHOR_NAME: "Smoke", GIT_AUTHOR_EMAIL: "smoke@local", GIT_COMMITTER_NAME: "Smoke", GIT_COMMITTER_EMAIL: "smoke@local" };
  spawnSync("git", ["init", "-b", "main"], { cwd: workspace, env: gitEnv });
  await writeFile(join(workspace, "README.md"), "# smoke\n");
  spawnSync("git", ["add", "-A"], { cwd: workspace, env: gitEnv });
  spawnSync("git", ["commit", "-m", "init"], { cwd: workspace, env: gitEnv });

  const wtRes = await fetch(`${url}/api/git/worktrees/create`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ repoPath: workspace, slug: "feat-smoke" }),
  });
  if (!wtRes.ok) throw new Error(`/api/git/worktrees/create HTTP ${wtRes.status}: ${await wtRes.text()}`);
  const wt = await wtRes.json();
  await writeFile(join(wt.workspacePath, "hello.txt"), "hello worktree\n");

  const diffRes = await fetch(`${url}/api/git/diff`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ path: wt.workspacePath, mode: "working" }),
  });
  if (!diffRes.ok) throw new Error(`/api/git/diff HTTP ${diffRes.status}`);
  const diff = await diffRes.json();
  if (!diff.isGitRepo || diff.files.length !== 1 || diff.files[0].path !== "hello.txt") {
    throw new Error(`unexpected diff result: ${JSON.stringify(diff)}`);
  }
  const filesListRes = await fetch(`${url}/api/git/files/list`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ rootPath: wt.workspacePath }),
  });
  if (!filesListRes.ok) throw new Error(`/api/git/files/list HTTP ${filesListRes.status}`);
  const filesList = await filesListRes.json();
  if (!filesList.entries.some((e) => e.name === "hello.txt")) {
    throw new Error(`hello.txt missing in /api/git/files/list: ${JSON.stringify(filesList)}`);
  }
  const fileReadRes = await fetch(`${url}/api/git/files/read`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ rootPath: wt.workspacePath, filePath: "hello.txt" }),
  });
  if (!fileReadRes.ok) throw new Error(`/api/git/files/read HTTP ${fileReadRes.status}`);
  const filePreview = await fileReadRes.json();
  if (!filePreview.content.includes("hello worktree")) {
    throw new Error(`unexpected file preview: ${JSON.stringify(filePreview)}`);
  }
  const discardRes = await fetch(`${url}/api/git/discard`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ path: wt.workspacePath, filePath: "hello.txt" }),
  });
  if (!discardRes.ok) throw new Error(`/api/git/discard HTTP ${discardRes.status}`);
  const discardedStatus = await discardRes.json();
  if (discardedStatus.totalChanged !== 0) {
    throw new Error(`expected clean worktree after discard, got ${discardedStatus.totalChanged}`);
  }
  const logRes = await fetch(`${url}/api/git/log`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ path: wt.workspacePath, limit: 5 }),
  });
  if (!logRes.ok) throw new Error(`/api/git/log HTTP ${logRes.status}`);
  const logData = await logRes.json();
  if (!logData.isGitRepo || !logData.commits.length) {
    throw new Error(`expected commits in /api/git/log: ${JSON.stringify(logData)}`);
  }
  const commitDiffRes = await fetch(`${url}/api/git/commit-diff`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ path: wt.workspacePath, hash: logData.commits[0].hash }),
  });
  if (!commitDiffRes.ok) throw new Error(`/api/git/commit-diff HTTP ${commitDiffRes.status}`);

  // Inline file write + fuzzy file search + project scripts discovery + branch create + stash push/pop + summary-batch
  const writePkgRes = await fetch(`${url}/api/git/files/write`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({
      rootPath: wt.workspacePath,
      filePath: "package.json",
      content: JSON.stringify({ name: "smoke-pkg", scripts: { test: "echo ok", dev: "echo dev" } }, null, 2) + "\n",
    }),
  });
  if (!writePkgRes.ok) throw new Error(`/api/git/files/write HTTP ${writePkgRes.status}: ${await writePkgRes.text()}`);

  const badWriteRes = await fetch(`${url}/api/git/files/write`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ rootPath: wt.workspacePath, filePath: ".git/pwned", content: "no" }),
  });
  if (badWriteRes.ok) throw new Error("expected .git write to be rejected");

  const searchRes = await fetch(`${url}/api/git/files/search`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ rootPath: wt.workspacePath, query: "pkg" }),
  });
  if (!searchRes.ok) throw new Error(`/api/git/files/search HTTP ${searchRes.status}`);
  const searchData = await searchRes.json();
  if (!searchData.files.includes("package.json")) {
    throw new Error(`fuzzy search missed package.json: ${JSON.stringify(searchData)}`);
  }

  const scriptsRes = await fetch(`${url}/api/git/scripts`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ path: wt.workspacePath }),
  });
  if (!scriptsRes.ok) throw new Error(`/api/git/scripts HTTP ${scriptsRes.status}`);
  const scriptsData = await scriptsRes.json();
  if (!scriptsData.scripts.some((s) => s.name === "dev")) {
    throw new Error(`expected dev script: ${JSON.stringify(scriptsData)}`);
  }

  const summaryBatchRes = await fetch(`${url}/api/git/summary-batch`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ paths: [wt.workspacePath] }),
  });
  if (!summaryBatchRes.ok) throw new Error(`/api/git/summary-batch HTTP ${summaryBatchRes.status}`);
  const summaryBatch = await summaryBatchRes.json();
  if (!summaryBatch.summaries?.[wt.workspacePath]?.changedFiles) {
    throw new Error(`expected dirty count in summary-batch: ${JSON.stringify(summaryBatch)}`);
  }

  const stashPushRes = await fetch(`${url}/api/git/stash`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ path: wt.workspacePath, action: "push", message: "smoke-stash" }),
  });
  if (!stashPushRes.ok) throw new Error(`/api/git/stash push HTTP ${stashPushRes.status}: ${await stashPushRes.text()}`);
  const stashPopRes = await fetch(`${url}/api/git/stash`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ path: wt.workspacePath, action: "pop" }),
  });
  if (!stashPopRes.ok) throw new Error(`/api/git/stash pop HTTP ${stashPopRes.status}: ${await stashPopRes.text()}`);

  const branchCreateRes = await fetch(`${url}/api/git/branch/create`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ path: wt.workspacePath, branch: "feat/smoke-created", activeSessionIds: [] }),
  });
  if (!branchCreateRes.ok) throw new Error(`/api/git/branch/create HTTP ${branchCreateRes.status}: ${await branchCreateRes.text()}`);
  const createdBranchStatus = await branchCreateRes.json();
  if (createdBranchStatus.branch !== "feat/smoke-created") {
    throw new Error(`unexpected branch after create: ${JSON.stringify(createdBranchStatus)}`);
  }
  results.push(`/api/git full suite ok (worktree, diff, files r/w/search, scripts, stash, branch, log, summary-batch)`);

  // Phase 3 checks: Auth status, PTY presets, spawn real PTY, WS interactive I/O + RingBuffer replay
  const authRes = await fetch(`${url}/api/auth/status`, { cache: "no-store" });
  if (!authRes.ok) throw new Error(`/api/auth/status HTTP ${authRes.status}`);
  const authInfo = await authRes.json();
  if (authInfo.required !== false || authInfo.authenticated !== true) {
    throw new Error(`loopback auth should be exempt: ${JSON.stringify(authInfo)}`);
  }

  const presetsRes = await fetch(`${url}/api/pty/presets`, { cache: "no-store" });
  if (!presetsRes.ok) throw new Error(`/api/pty/presets HTTP ${presetsRes.status}`);
  const presetsData = await presetsRes.json();
  if (!Array.isArray(presetsData.presets) || presetsData.presets.length === 0) {
    throw new Error("no PTY presets detected");
  }

  const spawnRes = await fetch(`${url}/api/pty/panes/spawn`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ cwd: wt.workspacePath, preset: "shell", title: "Smoke Shell" }),
  });
  if (!spawnRes.ok) throw new Error(`/api/pty/panes/spawn HTTP ${spawnRes.status}: ${await spawnRes.text()}`);
  const { pane } = await spawnRes.json();

  const ptyOutput = await new Promise((resolvePromise, rejectPromise) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/pty/ws?paneId=${encodeURIComponent(pane.id)}`, {
      headers: { Origin: url },
    });
    let acc = "";
    const timer = setTimeout(() => { ws.close(); rejectPromise(new Error(`PTY timeout, got: ${acc.slice(-200)}`)); }, 5000);
    ws.addEventListener("open", () => {
      ws.send(JSON.stringify({ type: "input", data: "echo FORGE_PTY_SMOKE_OK\n" }));
    });
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.data) acc += msg.data;
      if (acc.includes("FORGE_PTY_SMOKE_OK")) {
        clearTimeout(timer);
        ws.close();
        resolvePromise(acc);
      }
    });
    ws.addEventListener("error", () => { clearTimeout(timer); rejectPromise(new Error("PTY WS error")); });
  });

  // Verify RingBuffer snapshot + zero-flicker delta offset reconnect
  const snapshot = await new Promise((resolvePromise, rejectPromise) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/pty/ws?paneId=${encodeURIComponent(pane.id)}`, {
      headers: { Origin: url },
    });
    const timer = setTimeout(() => { ws.close(); rejectPromise(new Error("PTY replay timeout")); }, 4000);
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.type === "snapshot") {
        clearTimeout(timer);
        ws.close();
        resolvePromise(msg);
      }
    });
    ws.addEventListener("error", () => { clearTimeout(timer); rejectPromise(new Error("PTY replay WS error")); });
  });
  if (!String(snapshot.data ?? "").includes("FORGE_PTY_SMOKE_OK") || !Number.isSafeInteger(snapshot.offset)) {
    throw new Error(`PTY RingBuffer snapshot missed output/offset (${ptyOutput.length} bytes live)`);
  }
  const deltaFrame = await new Promise((resolvePromise, rejectPromise) => {
    const ws = new WebSocket(
      `ws://127.0.0.1:${port}/api/pty/ws?paneId=${encodeURIComponent(pane.id)}&offset=${snapshot.offset}`,
      { headers: { Origin: url } },
    );
    const timer = setTimeout(() => { ws.close(); rejectPromise(new Error("PTY delta replay timeout")); }, 4000);
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.type === "delta") {
        clearTimeout(timer);
        ws.close();
        resolvePromise(msg);
      }
    });
    ws.addEventListener("error", () => { clearTimeout(timer); rejectPromise(new Error("PTY delta WS error")); });
  });
  if (deltaFrame.offset < snapshot.offset) {
    throw new Error(`unexpected PTY delta offset: ${JSON.stringify(deltaFrame)}`);
  }

  // Verify Fleet WS valid-cursor reconnect emits resumed frame
  const fleetHello = await new Promise((resolvePromise, rejectPromise) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/fleet/events`, { headers: { Origin: url } });
    const timer = setTimeout(() => { ws.close(); rejectPromise(new Error("Fleet hello timeout")); }, 4000);
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.type === "hello") {
        clearTimeout(timer);
        ws.close();
        resolvePromise(msg);
      }
    });
    ws.addEventListener("error", () => { clearTimeout(timer); rejectPromise(new Error("Fleet hello WS error")); });
  });
  const fleetResumed = await new Promise((resolvePromise, rejectPromise) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/fleet/events?cursor=${fleetHello.cursor}`, {
      headers: { Origin: url },
    });
    const timer = setTimeout(() => { ws.close(); rejectPromise(new Error("Fleet resume timeout")); }, 4000);
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.type === "resumed") {
        clearTimeout(timer);
        ws.close();
        resolvePromise(msg);
      }
    });
    ws.addEventListener("error", () => { clearTimeout(timer); rejectPromise(new Error("Fleet resume WS error")); });
  });
  if (fleetResumed.cursor < fleetHello.cursor) {
    throw new Error(`unexpected Fleet resumed frame: ${JSON.stringify(fleetResumed)}`);
  }

  const restartRes = await fetch(`${url}/api/pty/panes/restart`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ paneId: pane.id }),
  });
  if (!restartRes.ok) throw new Error(`/api/pty/panes/restart HTTP ${restartRes.status}`);
  const { pane: restartedPane } = await restartRes.json();
  if (restartedPane.id !== pane.id || restartedPane.exited !== false) {
    throw new Error(`unexpected restarted pane: ${JSON.stringify(restartedPane)}`);
  }

  await fetch(`${url}/api/pty/panes/kill`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ paneId: pane.id }),
  });
  results.push(`/api/pty WS live I/O + RingBuffer replay + restart ok (${presetsData.presets.map((p) => p.id).join(", ")})`);

  // Phase 4 checks: Runtime metadata, Herdr status, Unix control socket CLI (ctl), and stdio MCP server
  const runtimeRes = await fetch(`${url}/api/fleet/runtime`, { cache: "no-store" });
  if (!runtimeRes.ok) throw new Error(`/api/fleet/runtime HTTP ${runtimeRes.status}`);
  const runtime = await runtimeRes.json();
  if (!runtime.controlSocketPath) throw new Error("controlSocketPath missing from /api/fleet/runtime");

  const herdrRes = await fetch(`${url}/api/herdr/status`, { cache: "no-store" });
  if (!herdrRes.ok) throw new Error(`/api/herdr/status HTTP ${herdrRes.status}`);
  const herdrStatus = await herdrRes.json();

  const ctlScript = join(root, "scripts", "ctl.mjs");
  const ctlEnv = { ...process.env, FORGE_NSH_CONTROL_SOCKET: runtime.controlSocketPath };
  const pingOut = spawnSync(process.execPath, [ctlScript, "ping"], { cwd: root, env: ctlEnv, encoding: "utf8" });
  if (pingOut.status !== 0 || !pingOut.stdout.includes("\"ok\": true")) {
    throw new Error(`ctl ping failed: ${pingOut.stderr || pingOut.stdout}`);
  }

  const spawnCtl = spawnSync(process.execPath, [
    ctlScript, "pane", "spawn", "--cwd", workspace, "--cmd", "echo CTL_ORCH_OK", "--title", "Smoke Ctl",
  ], { cwd: root, env: ctlEnv, encoding: "utf8" });
  if (spawnCtl.status !== 0) throw new Error(`ctl pane spawn failed: ${spawnCtl.stderr}`);
  const ctlPane = JSON.parse(spawnCtl.stdout);
  const waitCtl = spawnSync(process.execPath, [
    ctlScript, "pane", "wait", ctlPane.id, "--until", "done,blocked", "--timeout", "10",
  ], { cwd: root, env: ctlEnv, encoding: "utf8" });
  if (waitCtl.status !== 0 || !waitCtl.stdout.includes("CTL_ORCH_OK")) {
    throw new Error(`ctl pane wait failed: ${waitCtl.stderr || waitCtl.stdout}`);
  }
  spawnSync(process.execPath, [ctlScript, "pane", "kill", ctlPane.id], { cwd: root, env: ctlEnv });

  const mcpCheck = spawnSync(process.execPath, [ctlScript, "mcp"], {
    cwd: root,
    env: ctlEnv,
    encoding: "utf8",
    input: `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })}\n${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`,
  });
  if (mcpCheck.status !== 0 || !mcpCheck.stdout.includes("forge_pane_spawn")) {
    throw new Error(`ctl mcp server check failed: ${mcpCheck.stderr || mcpCheck.stdout}`);
  }
  results.push(`control.sock + ctl CLI + stdio MCP ok (herdr hc: ${herdrStatus.available ? (herdrStatus.version || "available") : "not installed"})`);

  console.log("Forge NSH smoke test passed:");
  for (const line of results) console.log(`- ${line}`);
} catch (error) {
  console.error("Forge NSH smoke test failed:", error instanceof Error ? error.message : error);
  console.error("--- service output ---");
  console.error(output.split("\n").slice(-80).join("\n"));
  process.exitCode = 1;
} finally {
  await stop();
}
