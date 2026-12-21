import { signal } from "nsh";

export type ToastTone = "neutral" | "primary" | "danger";

export type ToastPauseReason = "hover" | "focus" | (string & {});

export type ToastActionResult = void | boolean | Promise<void | boolean>;

export interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
  actionLabel?: string;
  onAction?: () => ToastActionResult;
}

let nextToastId = 1;
const timers = new Map<number, ReturnType<typeof setTimeout>>();
const remainingMs = new Map<number, { remaining: number; startedAt: number }>();
const pauseReasons = new Map<number, Set<string>>();

export const toasts = signal<readonly ToastItem[]>([]);

function cleanupToastState(id: number): void {
  const timer = timers.get(id);
  if (timer !== undefined) {
    clearTimeout(timer);
    timers.delete(id);
  }
  remainingMs.delete(id);
  pauseReasons.delete(id);
}

export function isToastPaused(id: number): boolean {
  return (pauseReasons.get(id)?.size ?? 0) > 0;
}

export function getToastPauseReasons(id: number): readonly string[] {
  const reasons = pauseReasons.get(id);
  return reasons ? Array.from(reasons) : [];
}

export function dismissToast(id: number): void {
  cleanupToastState(id);
  toasts.set(toasts().filter((item) => item.id !== id));
}

export function clearAllToasts(): void {
  for (const item of toasts()) {
    cleanupToastState(item.id);
  }
  for (const id of Array.from(timers.keys())) {
    cleanupToastState(id);
  }
  remainingMs.clear();
  pauseReasons.clear();
  toasts.set([]);
}

export function pauseToast(id: number, reason: ToastPauseReason = "hover"): void {
  const exists = remainingMs.has(id) || toasts().some((item) => item.id === id);
  if (!exists) return;

  let reasons = pauseReasons.get(id);
  if (!reasons) {
    reasons = new Set<string>();
    pauseReasons.set(id, reasons);
  }
  reasons.add(reason);

  const timer = timers.get(id);
  const meta = remainingMs.get(id);
  if (timer === undefined || !meta) return;
  clearTimeout(timer);
  timers.delete(id);
  const elapsed = Date.now() - meta.startedAt;
  meta.remaining = Math.max(800, meta.remaining - elapsed);
}

export function resumeToast(id: number, reason: ToastPauseReason = "hover"): void {
  const reasons = pauseReasons.get(id);
  if (reasons) {
    reasons.delete(reason);
    if (reasons.size === 0) {
      pauseReasons.delete(id);
    } else {
      return;
    }
  }
  if (timers.has(id)) return;
  const meta = remainingMs.get(id);
  if (!meta) return;
  meta.startedAt = Date.now();
  timers.set(id, setTimeout(() => dismissToast(id), meta.remaining));
}

export function showToast(
  message: string,
  options?: {
    tone?: ToastTone;
    durationMs?: number;
    actionLabel?: string;
    onAction?: () => ToastActionResult;
  },
): number {
  const text = message.trim();
  if (!text) return -1;
  const id = nextToastId++;
  const item: ToastItem = {
    id,
    message: text,
    tone: options?.tone ?? "neutral",
    actionLabel: options?.actionLabel,
    onAction: options?.onAction,
  };

  const current = toasts();
  const kept = current.slice(-2);
  if (current.length > kept.length) {
    for (const evicted of current.slice(0, current.length - kept.length)) {
      cleanupToastState(evicted.id);
    }
  }
  toasts.set([...kept, item]);

  const hasAction = Boolean(item.actionLabel && item.onAction);
  const explicitDuration = options?.durationMs;
  const duration = explicitDuration !== undefined
    ? explicitDuration
    : hasAction
      ? undefined
      : (item.tone === "danger" ? 5000 : 3000);

  if (duration !== undefined && Number.isFinite(duration) && duration > 0) {
    remainingMs.set(id, { remaining: duration, startedAt: Date.now() });
    const timer = setTimeout(() => dismissToast(id), duration);
    timers.set(id, timer);
  }
  return id;
}
