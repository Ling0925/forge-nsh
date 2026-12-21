#!/usr/bin/env node
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import dgram from "node:dgram";
import { createReadStream, promises as fsPromises } from "node:fs";
import { chmod, mkdir, open, readdir, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import { Agent as HttpAgent, createServer, request as httpRequest } from "node:http";
import { networkInterfaces } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createAuthManager } from "../server/auth.mjs";
import { createControlPlaneHandler } from "../server/control-routes.mjs";
import { createControlSocket } from "../server/control-socket.mjs";
import { createAllowedRoots, createFleetStore } from "../server/fleet-store.mjs";
import { createGitService } from "../server/git/service.mjs";
import { createHerdrBridge } from "../server/pty/herdr-bridge.mjs";
import { createPtyManager } from "../server/pty/manager.mjs";
import { acceptWebSocket, encodeJsonFrame } from "../server/ws.mjs";

export function createFleetEventBroadcaster({ historySize = 128, initialCursor = Date.now() * 1024 } = {}) {
  const clients = new Set();
  const history = new Array(historySize);
  let cursor = initialCursor;

  function sendFleetEvent(event) {
    const nextCursor = ++cursor;
    const frame = encodeJsonFrame({ ...event, cursor: nextCursor, timestamp: new Date().toISOString() });
    history[nextCursor % history.length] = frame;
    for (const client of clients) {
      if (client.isOpen()) client.sendFrame(frame);
      else clients.delete(client);
    }
  }

  function replayCursor(wsClient, requestedCursor) {
    const oldest = Math.max(initialCursor, cursor - history.length);
    if (Number.isSafeInteger(requestedCursor) && requestedCursor >= oldest && requestedCursor <= cursor) {
      for (let next = requestedCursor + 1; next <= cursor; next += 1) {
        wsClient.sendFrame(history[next % history.length]);
      }
      wsClient.sendJson({
        type: "resumed",
        cursor,
        replayed: cursor - requestedCursor,
      });
      return true;
    }
    return false;
  }

  return {
    clients,
    addClient: (wsClient) => clients.add(wsClient),
    deleteClient: (wsClient) => clients.delete(wsClient),
    clearClients: () => clients.clear(),
    sendFleetEvent,
    replayCursor,
    getCursor: () => cursor,
  };
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
let spawnedCore;
let spawnedDev;

function option(name) {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`Missing value for ${name}`);
  return value;
}

function isPrivateIpv4(address) {
  const parts = address.split(".").map(Number);
  return parts[0] === 10 ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168) ||
    parts[0] === 127;
}

async function primaryLanIpv4() {
  const udp = await new Promise((resolvePromise) => {
    const socket = dgram.createSocket("udp4");
    const done = (value) => {
      try { socket.close(); } catch {}
      resolvePromise(value);
    };
    socket.once("error", () => done(undefined));
    socket.connect(80, "192.168.1.1", () => {
      const address = socket.address();
      done(address && typeof address === "object" ? address.address : undefined);
    });
  });
  if (udp && /^\d+\.\d+\.\d+\.\d+$/.test(udp)) return udp;
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === "IPv4" && !entry.internal && isPrivateIpv4(entry.address)) return entry.address;
    }
  }
  return "127.0.0.1";
}

async function freePort() {
  const probe = createServer();
  await new Promise((done, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", done);
  });
  const address = probe.address();
  const port = typeof address === "object" && address ? address.port : 0;
  await new Promise((done) => probe.close(done));
  if (!port) throw new Error("Could not allocate a loopback port for Forge Core");
  return port;
}

async function assertPortAvailable(host, port) {
  const probe = createServer();
  try {
    await new Promise((done, reject) => {
      probe.once("error", reject);
      probe.listen(port, host, done);
    });
  } catch (error) {
    if (error && typeof error === "object" && error.code === "EADDRINUSE") {
      throw new Error(`Port ${host}:${port} is already in use`);
    }
    throw error;
  } finally {
    if (probe.listening) await new Promise((done) => probe.close(done));
  }
}

function rawHeader(request, name) {
  let count = 0;
  let value;
  for (let index = 0; index < request.rawHeaders.length; index += 2) {
    if (request.rawHeaders[index]?.toLowerCase() !== name) continue;
    count += 1;
    if (count === 1) value = request.rawHeaders[index + 1];
  }
  return { count, value };
}

const HOP_BY_HOP = new Set([
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
  "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade",
]);
const STRIPPED = new Set([
  "expect", "forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip",
]);

function connectionTokens(value) {
  return new Set((value ?? "").split(",").map((part) => part.trim().toLowerCase()).filter(Boolean));
}

function forwardedHeaders(request, core, includeUpgrade = false) {
  const tokens = connectionTokens(request.headers.connection);
  const headers = [];
  for (let index = 0; index < request.rawHeaders.length; index += 2) {
    const name = request.rawHeaders[index];
    if (!name) continue;
    const lower = name.toLowerCase();
    if (lower === "host" || lower === "origin" || HOP_BY_HOP.has(lower) || STRIPPED.has(lower) || tokens.has(lower)) continue;
    headers.push(name, request.rawHeaders[index + 1] ?? "");
  }
  headers.push("Host", core.authority, "Origin", core.origin);
  if (includeUpgrade) headers.push("Connection", "Upgrade", "Upgrade", "websocket");
  return headers;
}

function responseHeaders(response) {
  const tokens = connectionTokens(response.headers.connection);
  const headers = [];
  for (let index = 0; index < response.rawHeaders.length; index += 2) {
    const name = response.rawHeaders[index];
    if (!name) continue;
    const lower = name.toLowerCase();
    if (HOP_BY_HOP.has(lower) || tokens.has(lower)) continue;
    headers.push(name, response.rawHeaders[index + 1] ?? "");
  }
  return headers;
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".bin": "application/octet-stream",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
};

function parsePublicOrigin(value) {
  if (!value) return undefined;
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash) {
    throw new Error("--public-origin must be an HTTP(S) origin without a path, credentials, query or fragment");
  }
  return url;
}

function cspFor(authority, publicOrigin) {
  const websocketOrigins = new Set([`ws://${authority}`, `wss://${authority}`]);
  if (publicOrigin) {
    websocketOrigins.add(`${publicOrigin.protocol === "https:" ? "wss:" : "ws:"}//${publicOrigin.host}`);
  }
  return [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    `connect-src 'self' ${[...websocketOrigins].join(" ")}`,
    "img-src 'self' blob: data:",
    "font-src 'self' data:",
    "worker-src 'self' blob:",
    "child-src 'self' about:blank",
    "frame-src 'self' about:blank",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'none'",
  ].join("; ");
}

function securityHeaders() {
  return {
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
  };
}

const FAVICON_SVG =
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><rect width="24" height="24" rx="6" fill="#18181b"/><path d="M8 9l4 3-4 3m5 0h3" stroke="#f4f4f5" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

function writeError(response, status, message, request) {
  if (response.headersSent) return response.destroy();
  const body = JSON.stringify({ error: message });
  response.writeHead(status, {
    ...securityHeaders(),
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
  });
  response.end(request?.method === "HEAD" ? undefined : body);
  request?.resume();
}

async function packagedAppDir() {
  const out = join(root, ".nsh", "out");
  const entries = await readdir(out, { withFileTypes: true }).catch(() => []);
  const candidates = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const candidate = join(out, entry.name);
    if (await stat(join(candidate, "index.html")).then((info) => info.isFile(), () => false)) {
      candidates.push(candidate);
    }
  }
  if (!candidates.length) throw new Error("No packaged NSH web app found; run `npm run build` first");
  return candidates.find((candidate) => candidate.endsWith("Forge NSH")) ?? candidates[0];
}

function isWithinRoot(candidate, rootReal) {
  return candidate === rootReal || candidate.startsWith(rootReal.endsWith(sep) ? rootReal : rootReal + sep);
}

function formatWeakEtag(size, mtimeMs, encoding) {
  const mtime = Math.trunc(mtimeMs);
  return encoding ? `W/"${size}-${mtime}-${encoding}"` : `W/"${size}-${mtime}"`;
}

function ifNoneMatchMatches(headerValue, etag) {
  if (!headerValue || !etag) return false;
  const trimmed = headerValue.trim();
  if (trimmed === "*") return true;
  const targetOpaque = etag.startsWith("W/") ? etag.slice(2) : etag;
  let i = 0;
  while (i < trimmed.length) {
    while (i < trimmed.length && (trimmed[i] === " " || trimmed[i] === "\t" || trimmed[i] === ",")) i += 1;
    if (i >= trimmed.length) break;
    const start = i;
    if (trimmed[i] === "*") {
      i += 1;
      while (i < trimmed.length && trimmed[i] !== ",") i += 1;
      if (trimmed.slice(start, i).trim() === "*") return true;
      continue;
    }
    if (trimmed[i] === "W" && trimmed[i + 1] === "/") i += 2;
    if (trimmed[i] === "\"") {
      const quoteStart = i;
      i += 1;
      while (i < trimmed.length && trimmed[i] !== "\"") i += 1;
      if (i < trimmed.length && trimmed[i] === "\"") {
        i += 1;
        const opaque = trimmed.slice(quoteStart, i);
        while (i < trimmed.length && (trimmed[i] === " " || trimmed[i] === "\t")) i += 1;
        if (i === trimmed.length || trimmed[i] === ",") {
          if (opaque === targetOpaque) return true;
        }
      }
    }
    while (i < trimmed.length && trimmed[i] !== ",") i += 1;
  }
  return false;
}

function acceptsEncoding(headerValue, encoding) {
  if (!headerValue) return false;
  for (const part of headerValue.split(",")) {
    const [rawName, ...params] = part.trim().toLowerCase().split(";");
    if (rawName.trim() !== encoding) continue;
    const qParam = params.map((param) => param.trim()).find((param) => param.startsWith("q="));
    if (qParam) {
      const q = Number(qParam.slice(2));
      if (Number.isFinite(q) && q <= 0) return false;
    }
    return true;
  }
  return false;
}

const staticAssetIndexCache = new Map();

export async function buildStaticAssetIndex(appRoot) {
  const rootReal = await fsPromises.realpath(appRoot);
  const files = new Map();
  const visitedDirs = new Set([rootReal]);

  async function walk(dirPath, urlPrefix) {
    const entries = await readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const entryPath = join(dirPath, entry.name);
      const urlPath = `${urlPrefix}/${entry.name}`;
      if (entry.isDirectory()) {
        const dirReal = await fsPromises.realpath(entryPath).catch(() => undefined);
        if (!dirReal || !isWithinRoot(dirReal, rootReal) || visitedDirs.has(dirReal)) continue;
        visitedDirs.add(dirReal);
        await walk(entryPath, urlPath);
        continue;
      }
      if (!entry.isFile() && !entry.isSymbolicLink()) continue;
      const fileReal = await fsPromises.realpath(entryPath).catch(() => undefined);
      if (!fileReal || !isWithinRoot(fileReal, rootReal)) continue;
      const info = await stat(fileReal).catch(() => undefined);
      if (!info) continue;
      if (info.isDirectory()) {
        if (!visitedDirs.has(fileReal)) {
          visitedDirs.add(fileReal);
          await walk(entryPath, urlPath);
        }
        continue;
      }
      if (!info.isFile()) continue;

      const extension = extname(fileReal).toLowerCase();
      const isHtml = extension === ".html";
      const record = {
        extension,
        isHtml,
        contentType: MIME[extension] ?? "application/octet-stream",
        cacheControl: isHtml ? "no-cache" : "public, max-age=31536000, immutable",
        identity: {
          path: fileReal,
          size: info.size,
          mtimeMs: info.mtimeMs,
          etag: formatWeakEtag(info.size, info.mtimeMs),
        },
        br: undefined,
        gzip: undefined,
      };

      if (extension !== ".br" && extension !== ".gz") {
        for (const [encoding, suffix] of [["br", ".br"], ["gzip", ".gz"]]) {
          const compressedReal = await fsPromises.realpath(fileReal + suffix).catch(() => undefined);
          if (!compressedReal || !isWithinRoot(compressedReal, rootReal)) continue;
          const compressed = await stat(compressedReal).catch(() => undefined);
          if (compressed?.isFile()) {
            record[encoding] = {
              path: compressedReal,
              size: compressed.size,
              mtimeMs: compressed.mtimeMs,
              encoding,
              etag: formatWeakEtag(compressed.size, compressed.mtimeMs, encoding),
            };
          }
        }
      }

      files.set(urlPath, record);
    }
  }

  await walk(rootReal, "");
  return { rootReal, files };
}

function getStaticAssetIndex(appRoot) {
  let cached = staticAssetIndexCache.get(appRoot);
  if (!cached) {
    cached = buildStaticAssetIndex(appRoot).catch((error) => {
      if (staticAssetIndexCache.get(appRoot) === cached) {
        staticAssetIndexCache.delete(appRoot);
      }
      throw error;
    });
    staticAssetIndexCache.set(appRoot, cached);
  }
  return cached;
}

export async function serveStatic(request, response, pathname, appRoot, csp) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return writeError(response, 405, "Method not allowed", request);
  }
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return writeError(response, 400, "Invalid path", request);
  }
  if (!decoded.startsWith("/") || decoded.includes("\0") || decoded.includes("\\")) {
    return writeError(response, 400, "Invalid path", request);
  }
  const relative = decoded === "/" ? "/index.html" : decoded;
  const index = await getStaticAssetIndex(appRoot);
  const filePath = resolve(index.rootReal, `.${relative}`);
  if (!isWithinRoot(filePath, index.rootReal)) {
    return writeError(response, 403, "Invalid path", request);
  }
  const prefixLength = index.rootReal.endsWith(sep) ? index.rootReal.length : index.rootReal.length + 1;
  const normalizedPath = filePath === index.rootReal
    ? "/index.html"
    : `/${filePath.slice(prefixLength).split(sep).join("/")}`;
  const entry = index.files.get(normalizedPath);
  if (!entry) {
    return writeError(response, 404, "Not found", request);
  }

  const accepted = request.headers["accept-encoding"] ?? "";
  let variant = entry.identity;
  if (entry.br && acceptsEncoding(accepted, "br")) {
    variant = entry.br;
  } else if (entry.gzip && acceptsEncoding(accepted, "gzip")) {
    variant = entry.gzip;
  }

  const commonHeaders = {
    ...securityHeaders(),
    "Cache-Control": entry.cacheControl,
    ETag: variant.etag,
    Vary: "Accept-Encoding",
  };
  if (entry.isHtml) commonHeaders["Content-Security-Policy"] = csp;

  if (ifNoneMatchMatches(request.headers["if-none-match"], variant.etag)) {
    response.writeHead(304, commonHeaders);
    return response.end();
  }

  const headers = {
    ...commonHeaders,
    "Content-Type": entry.contentType,
    ...(variant.encoding ? { "Content-Encoding": variant.encoding } : {}),
    "Content-Length": String(variant.size),
  };
  if (request.method === "HEAD") {
    response.writeHead(200, headers);
    return response.end();
  }

  const stream = createReadStream(variant.path);
  stream.once("open", () => {
    if (response.destroyed || response.writableEnded) {
      stream.destroy();
      return;
    }
    response.writeHead(200, headers);
    stream.pipe(response);
  });
  stream.on("error", () => {
    if (!response.headersSent) {
      writeError(response, 404, "Not found", request);
    } else {
      response.destroy();
    }
  });
  response.once("close", () => {
    if (!stream.destroyed) stream.destroy();
  });
}

function proxyHttp(request, response, target, core, agent) {
  const upstream = httpRequest({
    agent: agent ?? false,
    host: core.host,
    port: core.port,
    method: request.method,
    path: `${target.pathname}${target.search}`,
    headers: forwardedHeaders(request, core),
  });
  let answered = false;
  upstream.on("response", (upstreamResponse) => {
    answered = true;
    request.unpipe(upstream);
    if (!upstream.writableEnded) upstream.end();
    request.resume();
    response.writeHead(
      upstreamResponse.statusCode ?? 502,
      upstreamResponse.statusMessage,
      responseHeaders(upstreamResponse),
    );
    upstreamResponse.on("error", () => response.destroy());
    upstreamResponse.pipe(response);
  });
  upstream.on("error", () => {
    if (answered || response.headersSent) response.destroy();
    else writeError(response, 502, "Forge Core unavailable", request);
  });
  request.on("aborted", () => upstream.destroy());
  request.pipe(upstream);
}

function rejectUpgrade(socket, status, message) {
  if (socket.destroyed) return;
  const body = JSON.stringify({ error: message });
  socket.end(
    `HTTP/1.1 ${status} Error\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
  );
}

function proxyUpgrade(request, socket, head, target, core) {
  const upstream = httpRequest({
    agent: false,
    host: core.host,
    port: core.port,
    method: "GET",
    path: `${target.pathname}${target.search}`,
    headers: forwardedHeaders(request, core, true),
  });
  let upgraded = false;
  upstream.on("upgrade", (upstreamResponse, upstreamSocket, upstreamHead) => {
    if (socket.destroyed) return upstreamSocket.destroy();
    upgraded = true;
    const lines = [`HTTP/1.1 ${upstreamResponse.statusCode ?? 101} ${upstreamResponse.statusMessage ?? "Switching Protocols"}`];
    for (let index = 0; index < upstreamResponse.rawHeaders.length; index += 2) {
      lines.push(`${upstreamResponse.rawHeaders[index]}: ${upstreamResponse.rawHeaders[index + 1] ?? ""}`);
    }
    socket.write(`${lines.join("\r\n")}\r\n\r\n`);
    if (upstreamHead.length) socket.write(upstreamHead);
    if (head.length) upstreamSocket.write(head);
    socket.pipe(upstreamSocket);
    upstreamSocket.pipe(socket);
    const teardown = () => {
      socket.destroy();
      upstreamSocket.destroy();
    };
    socket.once("close", teardown);
    upstreamSocket.once("close", teardown);
    socket.once("error", teardown);
    upstreamSocket.once("error", teardown);
  });
  upstream.on("response", (upstreamResponse) => {
    const lines = [`HTTP/1.1 ${upstreamResponse.statusCode ?? 502} ${upstreamResponse.statusMessage ?? "Error"}`];
    for (let index = 0; index < upstreamResponse.rawHeaders.length; index += 2) {
      const lower = upstreamResponse.rawHeaders[index]?.toLowerCase();
      if (!HOP_BY_HOP.has(lower)) lines.push(`${upstreamResponse.rawHeaders[index]}: ${upstreamResponse.rawHeaders[index + 1] ?? ""}`);
    }
    lines.push("Connection: close");
    socket.write(`${lines.join("\r\n")}\r\n\r\n`);
    upstreamResponse.pipe(socket);
  });
  upstream.on("error", () => {
    if (!upgraded) rejectUpgrade(socket, 502, "Forge Core unavailable");
    else socket.destroy();
  });
  socket.on("close", () => { if (!upgraded) upstream.destroy(); });
  upstream.end();
}

function validUpgrade(request, allowedAuthorities, allowedOrigins) {
  const host = rawHeader(request, "host");
  const requestOrigin = rawHeader(request, "origin");
  const key = rawHeader(request, "sec-websocket-key");
  const version = rawHeader(request, "sec-websocket-version");
  return host.count === 1 && allowedAuthorities.has(host.value) &&
    requestOrigin.count === 1 && allowedOrigins.has(requestOrigin.value) &&
    key.count === 1 && key.value && version.count === 1 && version.value &&
    (request.headers.upgrade ?? "").toLowerCase() === "websocket" &&
    connectionTokens(request.headers.connection).has("upgrade");
}

async function waitForHttp(target, path, name, child, log, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`${name} exited during startup with code ${child.exitCode}`);
    try {
      const response = await fetch(`${target.origin}${path}`, { cache: "no-store" });
      response.body?.cancel();
      if (response.status < 500) {
        log(`${name} ready at ${target.origin}`);
        return;
      }
    } catch {}
    await new Promise((done) => setTimeout(done, 120));
  }
  throw new Error(`${name} did not become ready within ${Math.round(timeoutMs / 1000)} seconds`);
}

function pipeLogs(child, prefix, log) {
  for (const [stream, name] of [[child.stdout, "stdout"], [child.stderr, "stderr"]]) {
    let rest = "";
    stream.on("data", (chunk) => {
      const text = rest + chunk.toString("utf8");
      const lines = text.split(/\r?\n/);
      rest = lines.pop() ?? "";
      for (const line of lines) if (line) log(`${prefix} ${name}: ${line}`);
    });
  }
}

function createCoreRpc(core) {
  let connecting;
  const headers = { Origin: core.origin, "Content-Type": "application/json" };
  const connect = async () => {
    const response = await fetch(`${core.origin}/api/connect`, {
      method: "POST", headers, body: "{}", signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error(`Core connect HTTP ${response.status}`);
    const { clientId } = await response.json();
    if (!clientId) throw new Error("Core connect did not return a client ID");
    return clientId;
  };
  return async function rpc(method, payload = {}) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const pending = connecting ??= connect().catch((error) => {
        connecting = undefined;
        throw error;
      });
      const clientId = await pending;
      const response = await fetch(`${core.origin}/api/rpc`, {
        method: "POST",
        headers: { ...headers, "X-Forge-Client": clientId },
        body: JSON.stringify({ id: randomUUID(), method, ...payload }),
        signal: AbortSignal.timeout(5000),
      });
      if (response.status === 410 && attempt === 0) {
        if (connecting === pending) connecting = undefined;
        await response.body?.cancel();
        continue;
      }
      if (!response.ok) throw new Error(`Core RPC ${method} HTTP ${response.status}`);
      const body = await response.json();
      if (!body?.ok) throw new Error(`Core RPC ${method}: ${body?.error?.message ?? "unknown error"}`);
      return body.result;
    }
  };
}

async function ensureBuiltinOrchestratorMcp(rpc, runtimeMeta, forgeHome, log) {
  try {
    const id = "forge-orchestrator";
    const args = [runtimeMeta.ctlScriptPath, "mcp"];
    const socketPath = runtimeMeta.controlSocketPath;
    const existing = await rpc("listMcpServers");
    const current = existing.find((item) => item.id === id);
    if (current) {
      const matchingArgs = current.command === runtimeMeta.nodePath &&
        current.args.length === args.length && current.args.every((arg, i) => arg === args[i]);
      if (matchingArgs) {
        // Core deliberately redacts env from listMcpServers. Inspect just the
        // built-in socket value in the private catalog; mutate via Core RPC.
        let registeredSocket;
        try {
          const catalog = JSON.parse(await readFile(join(forgeHome, "mcp", "servers.json"), "utf8"));
          registeredSocket = catalog.servers.find((item) => item.id === id)?.env?.FORGE_NSH_CONTROL_SOCKET;
        } catch {
          throw new Error("Could not read the built-in MCP socket from the Forge Core catalog");
        }
        if (registeredSocket === socketPath) return;
      }
      // Core rejects duplicate IDs and has no update RPC.
      await rpc("removeMcpServer", { serverId: id });
    }
    await rpc("registerMcpServer", {
      input: {
        id,
        label: current?.label ?? "Forge Orchestrator (PTY & CLI Agents)",
        transport: "stdio",
        command: runtimeMeta.nodePath,
        args,
        env: { FORGE_NSH_CONTROL_SOCKET: socketPath },
        enabled: current?.enabled ?? true,
        requestTimeoutMs: current?.requestTimeoutMs ?? 30000,
      },
    });
    log(`${current ? "Updated" : "Auto-registered"} built-in MCP server: ${id}`);
  } catch (error) {
    log(`Built-in MCP registration failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function main() {
  const devMode = args.includes("--dev") || process.env.FORGE_NSH_DEV === "1";
  const host = option("--host") ?? process.env.FORGE_NSH_HOST ?? await primaryLanIpv4();
  const port = Number(option("--port") ?? process.env.FORGE_NSH_PORT ?? "21888");
  const trustProxyTls = args.includes("--trust-proxy-tls") || process.env.FORGE_NSH_TRUST_PROXY_TLS === "1";
  const publicOrigin = parsePublicOrigin(option("--public-origin") ?? process.env.FORGE_NSH_PUBLIC_ORIGIN);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Port must be 1024..65535");
  await assertPortAvailable(host, port);
  let workspace = resolve(option("--workspace") ?? process.env.FORGE_NSH_WORKSPACE ?? root);
  let runDir = resolve(option("--run-dir") ?? process.env.FORGE_NSH_RUN_DIR ?? join(root, ".forge-nsh"));
  const forgeHome = resolve(option("--forge-home") ?? process.env.FORGE_HOME ?? join(runDir, "home"));
  const corePort = await freePort();
  const core = {
    host: "127.0.0.1",
    port: corePort,
    authority: `127.0.0.1:${corePort}`,
    origin: `http://127.0.0.1:${corePort}`,
  };
  let devUpstream;
  if (devMode) {
    const devPort = await freePort();
    devUpstream = {
      host: "127.0.0.1",
      port: devPort,
      authority: `127.0.0.1:${devPort}`,
      origin: `http://127.0.0.1:${devPort}`,
    };
  }
  const { host: authority, origin } = new URL(`http://${host.includes(":") ? `[${host}]` : host}:${port}`);
  const allowedAuthorities = new Set([authority, ...(publicOrigin ? [publicOrigin.host] : [])]);
  const allowedOrigins = new Set([origin, ...(publicOrigin ? [publicOrigin.origin] : [])]);
  const csp = cspFor(authority, publicOrigin);
  const appRoot = devMode ? undefined : await packagedAppDir();
  if (appRoot) await getStaticAssetIndex(appRoot);
  const serveJs = join(root, "vendor", "forge-core", "dist", "web", "serve.js");
  if (!await stat(serveJs).then((info) => info.isFile(), () => false)) {
    throw new Error("Forge Core is not built; run `npm run setup` or `npm run build`");
  }
  await mkdir(workspace, { recursive: true });
  await mkdir(forgeHome, { recursive: true, mode: 0o700 });
  await chmod(forgeHome, 0o700);
  await mkdir(runDir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") await chmod(runDir, 0o700);
  workspace = await realpath(workspace);
  runDir = await realpath(runDir);
  // Seed each gateway's cursor window from startup time to distinguish it
  // from the preceding process's in-memory history on reconnect.
  const fleetBroadcaster = createFleetEventBroadcaster({ historySize: 128, initialCursor: Date.now() * 1024 });
  const { clients: fleetWsClients, sendFleetEvent } = fleetBroadcaster;
  const fleetStore = createFleetStore(runDir, { onChange: sendFleetEvent });
  await fleetStore.load();
  const getAllowedRoots = createAllowedRoots({ runDir, launchWorkspace: workspace, fleetStore });
  const pairingDisabled = args.includes("--no-pairing") || process.env.FORGE_NSH_NO_PAIRING === "1";
  const activeUpgrades = new Map();
  let refreshPairingInfo;
  const authManager = createAuthManager({
    runDir, host, enabled: !pairingDisabled, trustProxyTls, publicOrigin,
    onPairingRotated: (credentials) => refreshPairingInfo?.(credentials),
    onTokensRevoked: (tokens) => {
      for (const { token, close } of activeUpgrades.values()) {
        if (tokens.has(token)) close(4001, "Session revoked");
      }
    },
  });
  await authManager.load();

  function trackUpgrade(request, socket, close) {
    activeUpgrades.set(socket, { token: authManager.sessionTokenFromRequest(request), close });
    socket.once("close", () => activeUpgrades.delete(socket));
  }

  const pendingGitPulses = new Map();
  const coreAgent = new HttpAgent({ keepAlive: true, maxSockets: 32 });
  const devAgent = devMode ? new HttpAgent({ keepAlive: true, maxSockets: 32 }) : undefined;
  let gitService;
  const broadcastFleetEvent = (event) => {
    sendFleetEvent(event);
    const pane = event.pane;
    if (event.type !== "pane_updated" || !pane || (pane.state !== "done" && pane.state !== "blocked" && !pane.exited)) return;
    const pulse = { type: "git_pulse", threadId: pane.threadId, workspace: pane.cwd || pane.workspace };
    const key = pulse.threadId || pulse.workspace;
    const pending = pendingGitPulses.get(key);
    if (pending) {
      pending.pulse = pulse;
    } else {
      const entry = { pulse, timer: undefined };
      entry.timer = setTimeout(() => {
        pendingGitPulses.delete(key);
        gitService?.invalidateCache?.(entry.pulse.workspace);
        sendFleetEvent(entry.pulse);
      }, 800);
      entry.timer.unref?.();
      pendingGitPulses.set(key, entry);
    }
  };

  const logPath = join(runDir, "service.log");
  const logHandle = await open(logPath, "a", 0o600);
  if (process.platform !== "win32") await logHandle.chmod(0o600);
  const logStream = logHandle.createWriteStream();
  const log = (line) => {
    const stamped = `[${new Date().toISOString()}] ${line}`;
    logStream.write(`${stamped}\n`);
    console.log(stamped);
  };
  const ptyManager = createPtyManager({ launchWorkspace: workspace, getAllowedRoots, onFleetEvent: broadcastFleetEvent, log });
  const coreRpc = createCoreRpc(core);
  gitService = createGitService({
    runDir, launchWorkspace: workspace, fleetStore, ptyManager, getAllowedRoots,
    async getActiveSessionIds() {
      try {
        const { runs } = await coreRpc("getHostState");
        return runs.filter(({ status }) => status === "running" || status === "awaiting_approval")
          .map(({ sessionId }) => sessionId);
      } catch {
        throw Object.assign(new Error("暂时无法确认 Forge 线程的运行状态，请重试。"), {
          statusCode: 503,
        });
      }
    },
  });
  const [herdrBridge] = await Promise.all([createHerdrBridge({ ptyManager }), ptyManager.ready]);
  const controlSocket = createControlSocket({ runDir, ptyManager, fleetStore, herdrBridge, gitService, log });
  await controlSocket.start();
  process.env.FORGE_NSH_CONTROL_SOCKET = controlSocket.socketPath;
  const runtimeMeta = {
    controlSocketPath: controlSocket.socketPath,
    ctlScriptPath: join(root, "scripts", "ctl.mjs"),
    nodePath: process.execPath,
    workspace,
  };
  const handleControlRoute = createControlPlaneHandler({
    gitService,
    fleetStore,
    ptyManager,
    herdrBridge,
    authManager,
    runtimeMeta,
    securityHeaders,
    getFleetCursor: fleetBroadcaster.getCursor,
  });
  log(`Starting Forge NSH (${devMode ? "dev hot-reload" : "static"}): ui=${origin} workspace=${workspace} forgeHome=${forgeHome}`);

  const singleWorkspace = args.includes("--single-workspace") || process.env.FORGE_NSH_SINGLE_WORKSPACE === "1";
  let enableSuperAgent = args.includes("--super-agent") || process.env.FORGE_NSH_SUPER_AGENT === "1";
  if (!enableSuperAgent) {
    try {
      const rawSettings = await readFile(join(forgeHome, "settings.json"), "utf8");
      const parsed = JSON.parse(rawSettings);
      if (parsed?.superAgent?.enabled === true) enableSuperAgent = true;
    } catch {
      // No saved settings yet or super-agent not enabled.
    }
  }
  const coreArgs = [
    serveJs,
    "--host", "127.0.0.1",
    "--port", String(corePort),
    "--workspace", workspace,
    ...(singleWorkspace ? [] : ["--multi-workspace"]),
    ...(enableSuperAgent ? ["--super-agent"] : []),
  ];
  const coreChild = spawn(process.execPath, coreArgs, {
    cwd: root,
    env: { ...process.env, FORGE_HOME: forgeHome },
    stdio: ["ignore", "pipe", "pipe"],
  });
  spawnedCore = coreChild;
  pipeLogs(coreChild, "core", log);

  let devChild;
  if (devMode && devUpstream) {
    devChild = spawn("nsh", [
      "dev",
      "App.tsx",
      "--server-only",
      "--host", devUpstream.host,
      "--port", String(devUpstream.port),
    ], {
      cwd: root,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    spawnedDev = devChild;
    pipeLogs(devChild, "nsh-dev", log);
  }

  const server = createServer((request, response) => {
    void (async () => {
      const hostHeader = rawHeader(request, "host");
      if (hostHeader.count !== 1 || !allowedAuthorities.has(hostHeader.value)) {
        return writeError(response, 403, "Unexpected host", request);
      }
      if (!request.url || request.url.includes("#")) return writeError(response, 400, "Invalid request target", request);
      let target;
      try {
        target = new URL(request.url, origin);
      } catch {
        return writeError(response, 400, "Invalid request target", request);
      }
      if (!allowedOrigins.has(target.origin)) return writeError(response, 403, "Unexpected origin", request);
      if (target.pathname.startsWith("/api/")) {
        const requestOrigin = rawHeader(request, "origin");
        const readOnlyGet = request.method === "GET" && (
          target.pathname === "/api/version" ||
          target.pathname === "/api/auth/status" ||
          target.pathname === "/api/fleet/meta" ||
          target.pathname === "/api/fleet/runtime" ||
          target.pathname === "/api/pty/presets" ||
          target.pathname === "/api/pty/panes" ||
          target.pathname === "/api/herdr/status" ||
          target.pathname === "/api/herdr/list" ||
          target.pathname === "/api/herdr/machines"
        );
        const originAllowed = (readOnlyGet && requestOrigin.count === 0) ||
          (requestOrigin.count === 1 && allowedOrigins.has(requestOrigin.value));
        if (!originAllowed) return writeError(response, 403, "Same-origin request required", request);

        const publicApi =
          target.pathname === "/api/version" ||
          target.pathname === "/api/auth/status" ||
          target.pathname === "/api/auth/pair";
        if (!publicApi && !authManager.isAuthenticated(request)) {
          return writeError(response, 401, "Device pairing required", request);
        }

        const handled = await handleControlRoute(request, response, target.pathname);
        if (handled) return;
        return proxyHttp(request, response, target, core, coreAgent);
      }
      if (target.pathname === "/favicon.ico") {
        if (request.method !== "GET" && request.method !== "HEAD") {
          return writeError(response, 405, "Method not allowed", request);
        }
        response.writeHead(200, {
          ...securityHeaders(),
          "Content-Type": "image/svg+xml; charset=utf-8",
          "Cache-Control": "public, max-age=86400",
          "Content-Length": String(Buffer.byteLength(FAVICON_SVG)),
        });
        return response.end(request.method === "HEAD" ? undefined : FAVICON_SVG);
      }
      if (devMode && devUpstream) {
        return proxyHttp(request, response, target, devUpstream, devAgent);
      }
      await serveStatic(request, response, target.pathname, appRoot, csp);
    })().catch((error) => {
      if (!response.headersSent) writeError(response, 500, error instanceof Error ? error.message : "Gateway error", request);
      else response.destroy();
    });
  });

  server.on("upgrade", (request, socket, head) => {
    try {
      if (!validUpgrade(request, allowedAuthorities, allowedOrigins)) return rejectUpgrade(socket, 403, "Invalid WebSocket upgrade");
      const target = new URL(request.url ?? "/", origin);
      if (!allowedOrigins.has(target.origin)) return rejectUpgrade(socket, 403, "Unexpected origin");
      if (!authManager.isAuthenticated(request)) {
        return rejectUpgrade(socket, 401, "Device pairing required");
      }
      if (devMode && devUpstream && target.pathname === "/ws") {
        trackUpgrade(request, socket, () => socket.destroy());
        return proxyUpgrade(request, socket, head, target, devUpstream);
      }
      if (target.pathname === "/api/events") {
        trackUpgrade(request, socket, () => socket.destroy());
        return proxyUpgrade(request, socket, head, target, core);
      }
      if (target.pathname === "/api/fleet/events") {
        const wsClient = acceptWebSocket(request, socket, head);
        if (!wsClient) return;
        trackUpgrade(request, socket, wsClient.close);
        fleetWsClients.add(wsClient);
        wsClient.on("close", () => fleetWsClients.delete(wsClient));
        const requested = target.searchParams.get("cursor");
        const cursor = requested && /^\d+$/.test(requested) ? Number(requested) : NaN;
        if (!fleetBroadcaster.replayCursor(wsClient, cursor)) {
          wsClient.sendJson({
            type: "hello",
            cursor: fleetBroadcaster.getCursor(),
            panes: ptyManager.listPanes(),
            presets: ptyManager.getPresets(),
            ...fleetStore.getState(),
          });
        }
        return;
      }
      if (target.pathname === "/api/pty/ws") {
        const paneId = target.searchParams.get("paneId") ?? "";
        const offsetParam = target.searchParams.get("offset");
        const offset = offsetParam !== null && /^\d+$/.test(offsetParam) ? Number(offsetParam) : undefined;
        const wsClient = acceptWebSocket(request, socket, head);
        if (!wsClient) return;
        trackUpgrade(request, socket, wsClient.close);
        ptyManager.attachClient(paneId, wsClient, { offset });
        return;
      }
      return rejectUpgrade(socket, 404, "Not found");
    } catch {
      socket.destroy();
    }
  });

  await waitForHttp(core, "/api/version", "Forge Core", coreChild, log, 10000);
  await ensureBuiltinOrchestratorMcp(coreRpc, runtimeMeta, forgeHome, log);
  if (devMode && devUpstream && devChild) {
    await waitForHttp(devUpstream, "/", "NSH dev server", devChild, log, 20000);
  }
  await new Promise((done, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      done();
    });
  });
  const pairing = authManager.getPairingCredentials();
  const buildPairingUrl = (token) => `${publicOrigin?.origin ?? origin}/?pair=${encodeURIComponent(token)}`;
  const pairingUrl = pairing.required ? buildPairingUrl(pairing.token) : undefined;
  const pidInfo = {
    servicePid: process.pid,
    corePid: coreChild.pid,
    ...(devChild?.pid ? { devPid: devChild.pid } : {}),
    mode: devMode ? "dev" : "static",
    host,
    port,
    url: origin,
    ...(pairing.required ? { pairingCode: pairing.code, pairingUrl } : {}),
    workspace,
    forgeHome,
    startedAt: new Date().toISOString(),
  };
  const pidPath = join(runDir, "service.pid");
  let pidWrites = Promise.resolve();
  function savePidInfo() {
    const snapshot = `${JSON.stringify(pidInfo, null, 2)}\n`;
    const write = pidWrites.then(async () => {
      const tmp = `${pidPath}.${randomUUID()}.tmp`;
      await writeFile(tmp, snapshot, { mode: 0o600, flag: "wx" });
      await rename(tmp, pidPath);
    });
    pidWrites = write.catch((error) => log(`Could not update service.pid: ${error.message}`));
    return write;
  }
  if (pairing.required) {
    refreshPairingInfo = ({ code, token }) => {
      pidInfo.pairingCode = code;
      pidInfo.pairingUrl = buildPairingUrl(token);
      void savePidInfo().catch(() => {});
    };
  }
  await savePidInfo();
  log(`Forge NSH ready (${pidInfo.mode}): ${origin}`);
  if (pairing.required) {
    log(`LAN pairing enabled — pairing credentials saved to ${pidPath} (mode 0600).`);
    if (process.stdout.isTTY) {
      process.stdout.write(`Pairing code: ${pairing.code}\nPairing URL:  ${pairingUrl}\n`);
    }
  } else {
    log("Loopback / pairing disabled mode.");
  }

  let closing = false;
  const shutdown = async (exitCode = 0) => {
    if (closing) return;
    closing = true;
    log("Stopping Forge NSH");
    await controlSocket.close();
    await ptyManager.disposeAll();
    for (const { timer } of pendingGitPulses.values()) clearTimeout(timer);
    pendingGitPulses.clear();
    for (const { close } of activeUpgrades.values()) close(1001, "Server stopping");
    fleetWsClients.clear();
    coreAgent.destroy();
    devAgent?.destroy();
    server.closeAllConnections();
    await new Promise((done) => server.close(() => done()));
    const children = [devChild, coreChild].filter(Boolean);
    for (const child of children) {
      if (child.exitCode === null) child.kill("SIGTERM");
    }
    await Promise.all(children.map(async (child) => {
      const exited = await Promise.race([
        new Promise((done) => child.once("exit", () => done(true))),
        new Promise((done) => setTimeout(() => done(false), 2500)),
      ]);
      if (!exited && child.exitCode === null) child.kill("SIGKILL");
    }));
    logStream.end();
    process.exit(exitCode);
  };
  process.on("SIGINT", () => void shutdown(0));
  process.on("SIGTERM", () => void shutdown(0));
  coreChild.on("exit", (code, signal) => {
    if (!closing) {
      log(`Forge Core exited unexpectedly (${signal ?? code}); stopping gateway`);
      void shutdown(1);
    }
  });
  devChild?.on("exit", (code, signal) => {
    if (!closing) {
      log(`NSH dev server exited unexpectedly (${signal ?? code}); stopping gateway`);
      void shutdown(1);
    }
  });
}

const isDirectRun = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  process.on("exit", () => {
    for (const child of [spawnedDev, spawnedCore]) {
      if (child && child.exitCode === null) {
        try { child.kill("SIGTERM"); } catch {}
      }
    }
  });
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
