import { signal } from "nsh";

export type ToastTone = "neutral" | "primary" | "danger";

export interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
  actionLabel?: string;
  onAction?: () => void;
}

let nextToastId = 1;
const timers = new Map<number, ReturnType<typeof setTimeout>>();
const remainingMs = new Map<number, { remaining: number; startedAt: number }>();

export const toasts = signal<readonly ToastItem[]>([]);

export function dismissToast(id: number): void {
  const timer = timers.get(id);
  if (timer !== undefined) {
    clearTimeout(timer);
    timers.delete(id);
  }
  remainingMs.delete(id);
  toasts.set(toasts().filter((item) => item.id !== id));
}

export function pauseToast(id: number): void {
  const timer = timers.get(id);
  const meta = remainingMs.get(id);
  if (timer === undefined || !meta) return;
  clearTimeout(timer);
  timers.delete(id);
  const elapsed = Date.now() - meta.startedAt;
  meta.remaining = Math.max(800, meta.remaining - elapsed);
}

export function resumeToast(id: number): void {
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
    onAction?: () => void;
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
  toasts.set([...toasts().slice(-2), item]);
  const duration = options?.durationMs ?? (item.tone === "danger" ? 5000 : 3000);
  remainingMs.set(id, { remaining: duration, startedAt: Date.now() });
  const timer = setTimeout(() => dismissToast(id), duration);
  timers.set(id, timer);
  return id;
}
