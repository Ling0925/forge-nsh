export const DEFAULT_READ_TIMEOUT_MS = 15_000;
export const DEFAULT_LONG_TIMEOUT_MS = 60_000;

export interface HttpConflictInfo {
  readonly kind?: "forge" | "pty" | string;
  readonly sessionId?: string;
  readonly paneId?: string;
  readonly title?: string;
  readonly workspace?: string;
  readonly reason?: string;
  readonly [key: string]: unknown;
}

export interface HttpStatusErrorDetails {
  readonly conflict?: HttpConflictInfo;
  readonly code?: string;
  readonly retryable?: boolean;
}

export class HttpStatusError extends Error {
  readonly status: number;
  readonly conflict?: HttpConflictInfo;
  readonly code?: string;
  readonly retryable?: boolean;

  constructor(status: number, message: string, details?: HttpStatusErrorDetails) {
    super(message);
    this.name = "HttpStatusError";
    this.status = status;
    if (details?.conflict !== undefined) this.conflict = details.conflict;
    if (details?.code !== undefined) this.code = details.code;
    if (details?.retryable !== undefined) this.retryable = details.retryable;
  }
}

export interface HttpRequestOptions {
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface ParsedHttpErrorPayload {
  readonly message: string;
  readonly conflict?: HttpConflictInfo;
  readonly code?: string;
  readonly retryable?: boolean;
}

function asConflictInfo(value: unknown): HttpConflictInfo | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as HttpConflictInfo;
}

export async function parseHttpErrorPayload(response: Response): Promise<ParsedHttpErrorPayload> {
  try {
    const body = await response.json() as {
      error?: unknown;
      message?: unknown;
      conflict?: unknown;
      code?: unknown;
      retryable?: unknown;
    };
    const topConflict = asConflictInfo(body.conflict);
    let message: string | undefined;
    let code = typeof body.code === "string" ? body.code : undefined;
    let retryable = typeof body.retryable === "boolean" ? body.retryable : undefined;
    let conflict = topConflict;

    if (typeof body.error === "string" && body.error) {
      message = body.error;
    } else if (typeof body.error === "object" && body.error !== null && !Array.isArray(body.error)) {
      const errObj = body.error as Record<string, unknown>;
      if (typeof errObj.message === "string" && errObj.message) {
        message = errObj.message;
      }
      if (!code && typeof errObj.code === "string") code = errObj.code;
      if (retryable === undefined && typeof errObj.retryable === "boolean") retryable = errObj.retryable;
      if (!conflict) conflict = asConflictInfo(errObj.conflict);
    } else if (typeof body.message === "string" && body.message) {
      message = body.message;
    }

    return {
      message: message || `HTTP ${response.status}`,
      ...(conflict ? { conflict } : {}),
      ...(code ? { code } : {}),
      ...(retryable !== undefined ? { retryable } : {}),
    };
  } catch {
    // Fallback to HTTP status text below.
  }
  return { message: `HTTP ${response.status}` };
}

export async function parseHttpError(response: Response): Promise<string> {
  const payload = await parseHttpErrorPayload(response);
  return payload.message;
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

export async function fetchWithTimeout(
  path: string,
  init: RequestInit & HttpRequestOptions = {},
): Promise<Response> {
  const { timeoutMs = DEFAULT_READ_TIMEOUT_MS, signal: externalSignal, ...fetchInit } = init;
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  if (typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }

  try {
    return await fetch(path, {
      ...fetchInit,
      signal: controller.signal,
    });
  } catch (error) {
    if (timedOut) {
      throw new Error(`请求超时（${Math.round(timeoutMs / 1000)}s），请检查连接后重试。`);
    }
    throw error;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}

export async function getJson<T>(path: string, options?: HttpRequestOptions): Promise<T> {
  const response = await fetchWithTimeout(path, {
    cache: "no-store",
    ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options?.signal ? { signal: options.signal } : {}),
  });
  if (!response.ok) {
    const payload = await parseHttpErrorPayload(response);
    throw new HttpStatusError(response.status, payload.message, {
      conflict: payload.conflict,
      code: payload.code,
      retryable: payload.retryable,
    });
  }
  return await response.json() as T;
}

export async function postJson<T>(
  path: string,
  body: Record<string, unknown> = {},
  options?: HttpRequestOptions,
): Promise<T> {
  const response = await fetchWithTimeout(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options?.signal ? { signal: options.signal } : {}),
  });
  if (!response.ok) {
    const payload = await parseHttpErrorPayload(response);
    throw new HttpStatusError(response.status, payload.message, {
      conflict: payload.conflict,
      code: payload.code,
      retryable: payload.retryable,
    });
  }
  return await response.json() as T;
}
