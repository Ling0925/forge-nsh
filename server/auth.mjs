import { randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const COOKIE_NAME = "forge_nsh_session";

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
    if (key) map.set(key, decodeURIComponent(value));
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
 * Loopback (127.0.0.1) is always exempt per ADR-3.
 */
export function createAuthManager({ runDir, host, enabled }) {
  const required = Boolean(enabled) && !isLoopbackHost(host);
  const storePath = join(runDir, "auth-sessions.json");
  let sessions = {};
  let activePairingCode = randomCode();
  let activePairingToken = randomToken();

  async function load() {
    try {
      const raw = await readFile(storePath, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && parsed.sessions && typeof parsed.sessions === "object") {
        sessions = parsed.sessions;
      }
    } catch {
      // Fresh session store.
    }
  }

  async function save() {
    await mkdir(dirname(storePath), { recursive: true });
    const tmp = `${storePath}.tmp`;
    await writeFile(tmp, `${JSON.stringify({ version: 1, sessions }, null, 2)}\n`, { mode: 0o600 });
    await rename(tmp, storePath);
  }

  function rotatePairing() {
    activePairingCode = randomCode();
    activePairingToken = randomToken();
    return { code: activePairingCode, token: activePairingToken };
  }

  function getPairingCredentials() {
    return {
      required,
      code: activePairingCode,
      token: activePairingToken,
    };
  }

  function sessionTokenFromRequest(request) {
    const cookies = parseCookies(request.headers.cookie);
    return cookies.get(COOKIE_NAME);
  }

  function isAuthenticated(request) {
    if (!required) return true;
    const token = sessionTokenFromRequest(request);
    if (!token) return false;
    return Object.prototype.hasOwnProperty.call(sessions, token);
  }

  function isSecureRequest(request) {
    const proto = String(request?.headers?.["x-forwarded-proto"] ?? "").split(",")[0]?.trim().toLowerCase();
    return proto === "https" || request?.socket?.encrypted === true;
  }

  function buildSetCookie(token, clear = false, request = undefined) {
    const secureAttr = isSecureRequest(request) ? "; Secure" : "";
    if (clear) {
      return `${COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secureAttr}`;
    }
    return `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${60 * 60 * 24 * 30}${secureAttr}`;
  }

  async function pair({ code, token, label }, request = undefined) {
    const cleanedCode = String(code ?? "").replace(/\s+/g, "");
    const cleanedToken = String(token ?? "").trim();
    const matched = safeEqual(cleanedCode, activePairingCode) || safeEqual(cleanedToken, activePairingToken);
    if (!matched) {
      const err = new Error("Invalid pairing code or link");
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
    sessions[sessionToken] = {
      id: randomBytes(4).toString("hex"),
      label: typeof label === "string" && label.trim() && label.trim() !== "Web Browser" ? label.trim().slice(0, 80) : inferredLabel,
      createdAt: new Date().toISOString(),
    };
    await save();
    return {
      cookie: buildSetCookie(sessionToken, false, request),
      device: sessions[sessionToken],
    };
  }

  async function logout(request) {
    const token = sessionTokenFromRequest(request);
    if (token && sessions[token]) {
      delete sessions[token];
      await save();
    }
    return { cookie: buildSetCookie("", true, request) };
  }

  async function revokeDevice(deviceId) {
    const targetId = String(deviceId ?? "").trim();
    if (!targetId) throw new Error("Device ID is required");
    let removed = false;
    for (const [token, info] of Object.entries(sessions)) {
      if (info?.id === targetId) {
        delete sessions[token];
        removed = true;
      }
    }
    if (removed) await save();
    return { ok: true, removed };
  }

  async function revokeAll() {
    sessions = {};
    rotatePairing();
    await save();
    return { ok: true, pairing: getPairingCredentials() };
  }

  function statusFor(request) {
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
    return {
      required,
      authenticated,
      deviceCount: Object.keys(sessions).length,
      ...(authenticated ? { pairingCode: activePairingCode, pairingToken: activePairingToken, devices } : {}),
    };
  }

  return {
    required,
    load,
    isAuthenticated,
    getPairingCredentials,
    rotatePairing,
    pair,
    logout,
    revokeDevice,
    revokeAll,
    statusFor,
  };
}
