export interface WorkspaceAllowDeduper {
  allow(path: string): Promise<void>;
  has(path: string): boolean;
  reset(): void;
}

/**
 * Session-scoped deduplicator for workspace-allow requests.
 * Coalesces concurrent requests for the same path, skips paths already allowed
 * in the current session, removes failed paths so retries succeed, and clears
 * all state on reset() (e.g. session disconnect / full reconnect).
 */
export function createWorkspaceAllowDeduper(
  allowFn: (path: string) => Promise<unknown>,
): WorkspaceAllowDeduper {
  const allowed = new Set<string>();
  const inFlight = new Map<string, Promise<void>>();
  let epoch = 0;

  return {
    allow(rawPath: string): Promise<void> {
      const trimmed = rawPath.trim();
      if (!trimmed) return Promise.resolve();
      if (allowed.has(trimmed)) return Promise.resolve();
      const existing = inFlight.get(trimmed);
      if (existing) return existing;

      const callEpoch = epoch;
      const request = Promise.resolve()
        .then(() => allowFn(trimmed))
        .then(() => {
          if (callEpoch === epoch) {
            allowed.add(trimmed);
          }
        })
        .finally(() => {
          if (inFlight.get(trimmed) === request) {
            inFlight.delete(trimmed);
          }
        });

      inFlight.set(trimmed, request);
      return request;
    },
    has(rawPath: string): boolean {
      const trimmed = rawPath.trim();
      return Boolean(trimmed) && allowed.has(trimmed);
    },
    reset(): void {
      epoch += 1;
      allowed.clear();
      inFlight.clear();
    },
  };
}

export interface FleetHelloFallbackController {
  resetBeforeConnect(): void;
  arm(): void;
  markHelloReceived(): void;
  cancel(): void;
  readonly received: boolean;
}

/**
 * Coordinates cold-boot fleet WebSocket `hello` hydration with a timed HTTP
 * fallback so cold boot does not unconditionally duplicate metadata fetches.
 */
export function createFleetHelloFallback(options: {
  timeoutMs?: number;
  onFallback: () => void | Promise<void>;
}): FleetHelloFallbackController {
  const timeoutMs = options.timeoutMs ?? 1200;
  let received = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function clearTimer(): void {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  }

  return {
    get received(): boolean {
      return received;
    },
    resetBeforeConnect(): void {
      clearTimer();
      received = false;
    },
    arm(): void {
      if (received || timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        if (received) return;
        void options.onFallback();
      }, timeoutMs);
    },
    markHelloReceived(): void {
      received = true;
      clearTimer();
    },
    cancel(): void {
      clearTimer();
    },
  };
}
