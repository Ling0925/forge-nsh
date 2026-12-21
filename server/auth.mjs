import { randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const COOKIE_NAME = "forge_nsh_session";
const DEFAULT_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const FAILURE_WINDOW_MS = 60_000;
const IP_FAILURE_LIMIT = 5;
const TOTAL_FAILURE_LIMIT = 10;

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a ?? ""), "utf8");
  const bufB = Buffer.from(String(b ?? ""), "utf8");
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return timingSafeEqual(bufA, bufB);
}

function parseCookies(headerValue) {
  const map = new Map();
  if (!headerValue || typeof headerValue !== "string") return map;
  for (const part of headerValue.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      map.set(key, decodeURIComponent(value));
    } catch {
      // Ignore malformed values without losing valid cookies in the same header.
    }
  }
  return map;
}

function isLoopbackHost(host) {
  return host === "127.0.0.1" || host === "::1" || host === "localhost";
}

function randomCode() {
  return String(randomInt(100000, 1000000));
}

function randomToken() {
  return randomBytes(24).toString("base64url");
}

/**
 * Pairing-code + HttpOnly session cookie authentication for LAN deployments.
 * Loopback is exempt by default per ADR-3, unless exposed through a public origin.
 */
export function createAuthManager({
  runDir, host, enabled, publicOrigin, trustProxyTls = false,
  pairingTtlMs = 10 * 60_000, sessionTtlMs = DEFAULT_SESSION_TTL_MS,
  onTokensRevoked, onPairingRotated,
}) {
  const required = Boolean(enabled) && (Boolean(publicOrigin) || !isLoopbackHost(host));
  const storePath = join(runDir, "auth-sessions.json");
  let sessions = {};
  let activePairingCode = randomCode();
  let activePairingToken = randomToken();
  let pairingExpiresAt = Date.now() + pairingTtlMs;
  let writeChain = Promise.resolve();
  const failuresByIp = new Map();
  let consecutiveFailures = 0;

  function isSessionExpired(info, now = Date.now()) {
    if (!info || typeof info !== "object" || typeof info.createdAt !== "string") return true;
    const createdAtMs = Date.parse(info.createdAt);
    if (!Number.isFinite(createdAtMs)) return true;
    return now - createdAtMs >= sessionTtlMs;
  }

  function pruneExpiredSessions(now = Date.now()) {
    const revoked = new Set();
    for (const [token, info] of Object.entries(sessions)) {
      if (isSessionExpired(info, now)) {
        delete sessions[token];
        revoked.add(token);
      }
    }
    if (!revoked.size) return null;
    onTokensRevoked?.(revoked);
    return save();
  }

  async function load() {
    try {
      const raw = await readFile(storePath, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && parsed.sessions && typeof parsed.sessions === "object" && !Array.isArray(parsed.sessions)) {
        sessions = parsed.sessions;
      }
    } catch {
      // Fresh session store.
    }
    await pruneExpiredSessions();
  }

  function save() {
    const snapshot = `${JSON.stringify({ version: 1, sessions }, null, 2)}\n`;
    const write = writeChain.then(async () => {
      await mkdir(dirname(storePath), { recursive: true });
      const tmp = `${storePath}.${randomBytes(4).toString("hex")}.tmp`;
      await writeFile(tmp, snapshot, { mode: 0o600, flag: "wx" });
      try {
        await rename(tmp, storePath);
      } finally {
        await rm(tmp, { force: true }).catch(() => {});
      }
    });
    writeChain = write.catch(() => {});
    return write;
  }

  function rotatePairing() {
    let code;
    do { code = randomCode(); } while (code === activePairingCode);
    activePairingCode = code;
    activePairingToken = randomToken();
    pairingExpiresAt = Date.now() + pairingTtlMs;
    consecutiveFailures = 0;
    const credentials = { code: activePairingCode, token: activePairingToken };
    onPairingRotated?.(credentials);
    return credentials;
  }

  function getPairingCredentials() {
    if (Date.now() >= pairingExpiresAt) rotatePairing();
    return {
      required,
      code: activePairingCode,
      token: activePairingToken,
    };
  }

  function sessionTokenFromRequest(request) {
    const cookies = parseCookies(request?.headers?.cookie);
    return cookies.get(COOKIE_NAME);
  }

  function isAuthenticated(request) {
    if (!required) return true;
    const token = sessionTokenFromRequest(request);
    if (!token || !Object.hasOwn(sessions, token)) return false;
    if (isSessionExpired(sessions[token])) {
      delete sessions[token];
      onTokensRevoked?.(new Set([token]));
      save().catch(() => {});
      return false;
    }
    return true;
  }

  function isSecureRequest(request) {
    const proto = String(request?.headers?.["x-forwarded-proto"] ?? "").split(",")[0]?.trim().toLowerCase();
    return request?.socket?.encrypted === true || (trustProxyTls === true && proto === "https");
  }

  function buildSetCookie(token, clear = false, request = undefined) {
    const secureAttr = isSecureRequest(request) ? "; Secure" : "";
    if (clear) {
      return `${COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secureAttr}`;
    }
    const maxAgeSeconds = Math.max(0, Math.floor(sessionTtlMs / 1000));
    return `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}${secureAttr}`;
  }

  function rateLimitError(oldestFailure, now) {
    const err = new Error("Too many pairing attempts. Try again later.");
    err.statusCode = 429;
    err.retryAfter = Math.ceil((oldestFailure + FAILURE_WINDOW_MS - now) / 1000);
    return err;
  }

  async function pair({ code, token, label }, request = undefined) {
    const now = Date.now();
    const expired = now >= pairingExpiresAt;
    if (expired) rotatePairing();
    const ip = request?.socket?.remoteAddress || "unknown";
    for (const [address, timestamps] of failuresByIp) {
      while (timestamps.length && timestamps[0] <= now - FAILURE_WINDOW_MS) timestamps.shift();
      if (!timestamps.length) failuresByIp.delete(address);
    }
    const failures = failuresByIp.get(ip) ?? [];
    if (failures.length >= IP_FAILURE_LIMIT) throw rateLimitError(failures[0], now);

    const cleanedCode = String(code ?? "").replace(/\s+/g, "");
    const cleanedToken = String(token ?? "").trim();
    const matched = !expired &&
      (safeEqual(cleanedCode, activePairingCode) || safeEqual(cleanedToken, activePairingToken));
    if (!matched) {
      failures.push(now);
      failuresByIp.set(ip, failures);
      if (++consecutiveFailures >= TOTAL_FAILURE_LIMIT) {
        rotatePairing();
        failuresByIp.clear();
      }
      if (failures.length >= IP_FAILURE_LIMIT) throw rateLimitError(failures[0], now);
      const err = new Error(expired ? "Pairing code or link has expired" : "Invalid pairing code or link");
      err.statusCode = 401;
      throw err;
    }
    const ua = String(request?.headers?.["user-agent"] ?? "");
    const inferredLabel = /iPhone|iPad|Android|Mobile/i.test(ua)
      ? "Mobile Browser"
      : /Mac OS|Macintosh/i.test(ua)
        ? "macOS Browser"
        : /Windows/i.test(ua)
          ? "Windows Browser"
          : /Linux/i.test(ua)
            ? "Linux Browser"
            : "Browser";
    const sessionToken = randomToken();
    const device = {
      id: randomBytes(4).toString("hex"),
      label: typeof label === "string" && label.trim() && label.trim() !== "Web Browser" ? label.trim().slice(0, 80) : inferredLabel,
      createdAt: new Date().toISOString(),
    };
    sessions[sessionToken] = device;
    failuresByIp.delete(ip);
    // Consume both credentials before the first await so concurrent requests cannot redeem them twice.
    rotatePairing();
    await save();
    return {
      cookie: buildSetCookie(sessionToken, false, request),
      device,
    };
  }

  async function logout(request) {
    const token = sessionTokenFromRequest(request);
    if (token && Object.hasOwn(sessions, token)) {
      delete sessions[token];
      onTokensRevoked?.(new Set([token]));
      await save();
    }
    return { cookie: buildSetCookie("", true, request) };
  }

  async function revokeDevice(deviceId) {
    const targetId = String(deviceId ?? "").trim();
    if (!targetId) throw new Error("Device ID is required");
    const revoked = new Set();
    for (const [token, info] of Object.entries(sessions)) {
      if (info?.id === targetId) {
        delete sessions[token];
        revoked.add(token);
      }
    }
    if (revoked.size) {
      onTokensRevoked?.(revoked);
      await save();
    }
    return { ok: true, removed: revoked.size > 0 };
  }

  async function revokeAll() {
    const revoked = new Set(Object.keys(sessions));
    sessions = {};
    if (revoked.size) onTokensRevoked?.(revoked);
    rotatePairing();
    await save();
    return { ok: true, pairing: getPairingCredentials() };
  }

  function statusFor(request) {
    pruneExpiredSessions()?.catch(() => {});
    const authenticated = isAuthenticated(request);
    const currentToken = sessionTokenFromRequest(request);
    const devices = authenticated
      ? Object.entries(sessions).map(([token, info]) => ({
          id: info.id,
          label: info.label,
          createdAt: info.createdAt,
          current: token === currentToken,
        }))
      : [];
    const pairing = authenticated ? getPairingCredentials() : undefined;
    return {
      required,
      authenticated,
      deviceCount: Object.keys(sessions).length,
      ...(pairing ? { pairingCode: pairing.code, pairingToken: pairing.token, devices } : {}),
    };
  }

  return {
    required,
    load,
    isAuthenticated,
    sessionTokenFromRequest,
    getPairingCredentials,
    rotatePairing,
    pair,
    logout,
    revokeDevice,
    revokeAll,
    statusFor,
  };
}
