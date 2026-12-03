import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createAuthManager } from "../server/auth.mjs";
import { createFleetStore } from "../server/fleet-store.mjs";
import { createPaneDetector } from "../server/pty/detector.mjs";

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
      const auth = createAuthManager({ runDir: dir, host: "192.168.8.108", enabled: true });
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

      const second = await auth.pair(
        { token: creds.token },
        { headers: { "user-agent": "Mozilla/5.0 (Macintosh)" } },
      );
      assert.ok(!second.cookie.includes("; Secure"));
      assert.equal(second.device.label, "macOS Browser");

      const status = auth.statusFor({ headers: { cookie: first.cookie } });
      assert.equal(status.authenticated, true);
      assert.equal(status.deviceCount, 2);
      assert.equal(status.devices.length, 2);
      assert.equal(status.devices.find((d) => d.id === first.device.id)?.current, true);
      assert.equal(status.pairingToken, creds.token);

      // Rotate pairing code without invalidating existing sessions
      const rotated = auth.rotatePairing();
      assert.notEqual(rotated.token, creds.token);
      assert.equal(auth.isAuthenticated({ headers: { cookie: first.cookie } }), true);
      assert.equal(auth.isAuthenticated({ headers: { cookie: second.cookie } }), true);

      // Revoke only second device
      await auth.revokeDevice(second.device.id);
      assert.equal(auth.isAuthenticated({ headers: { cookie: first.cookie } }), true);
      assert.equal(auth.isAuthenticated({ headers: { cookie: second.cookie } }), false);

      // Revoke all
      await auth.revokeAll();
      assert.equal(auth.isAuthenticated({ headers: { cookie: first.cookie } }), false);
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
