import { useSyncExternalStore } from "react";
import { CircleAlert, CircleCheck, Info, X } from "lucide-react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ApiError } from "../api/client";
import { apiErrDetail } from "../api/parse";

// Transient, non-blocking operator feedback for actions whose result would
// otherwise be silent. Toasts remain in memory only within the current auth
// session and are explicitly purged by lockSession.

export type ToastTone = "info" | "success" | "error";

export interface Toast {
  id: number;
  tone: ToastTone;
  message: string;
}

export interface ToastHistoryEntry extends Toast {
  dismissedAt: number;
}

const LIFETIME_MS: Record<ToastTone, number | null> = {
  info: 6000,
  success: 5000,
  error: null,
};
const MAX_VISIBLE = 4;
const MAX_HISTORY = 50;
const MAX_MESSAGE_LENGTH = 500;

interface ToastTimer {
  remaining: number;
  startedAt: number;
  handle: number | null;
}

let toasts: readonly Toast[] = [];
let history: readonly ToastHistoryEntry[] = [];
let nextId = 1;
let hovered = false;
let focusWithin = false;
const listeners = new Set<() => void>();
const timers = new Map<number, ToastTimer>();

function emit(): void {
  for (const listener of listeners) listener();
}

function archive(items: readonly Toast[]): void {
  if (items.length === 0) return;
  const dismissedAt = Date.now();
  history = [...history, ...items.map((item) => ({ ...item, dismissedAt }))].slice(-MAX_HISTORY);
}

function resetInteraction(): void {
  hovered = false;
  focusWithin = false;
}

function stopTimer(id: number): void {
  const timer = timers.get(id);
  if (timer?.handle !== null && timer?.handle !== undefined) window.clearTimeout(timer.handle);
  timers.delete(id);
}

function startTimer(id: number): void {
  const timer = timers.get(id);
  if (!timer || timer.handle !== null) return;
  timer.startedAt = Date.now();
  timer.handle = window.setTimeout(() => dismissToast(id), timer.remaining);
}

function pauseTimers(): void {
  for (const timer of timers.values()) {
    if (timer.handle === null) continue;
    window.clearTimeout(timer.handle);
    timer.handle = null;
    timer.remaining = Math.max(0, timer.remaining - (Date.now() - timer.startedAt));
  }
}

function resumeTimers(): void {
  for (const id of timers.keys()) startTimer(id);
}

export function dismissToast(id: number): void {
  const dismissed = toasts.find((item) => item.id === id);
  if (!dismissed) return;
  stopTimer(id);
  archive([dismissed]);
  toasts = toasts.filter((item) => item.id !== id);
  emit();
}

/** Destroy every transient message, retained message, and timer at an auth/scope boundary. */
export function clearToasts(): void {
  for (const id of timers.keys()) {
    const timer = timers.get(id);
    if (timer?.handle !== null && timer?.handle !== undefined) window.clearTimeout(timer.handle);
  }
  timers.clear();
  resetInteraction();
  if (toasts.length === 0 && history.length === 0) return;
  toasts = [];
  history = [];
  emit();
}

export function clearToastHistory(): void {
  if (history.length === 0) return;
  history = [];
  if (toasts.length === 0) resetInteraction();
  emit();
}

function push(tone: ToastTone, message: string): number {
  const id = nextId++;
  const bounded = message.length > MAX_MESSAGE_LENGTH ? `${message.slice(0, MAX_MESSAGE_LENGTH - 1)}…` : message;
  const next = [...toasts, { id, tone, message: bounded }];
  const visible = next.slice(-MAX_VISIBLE);
  const visibleIds = new Set(visible.map((item) => item.id));
  const overflow = next.filter((item) => !visibleIds.has(item.id));
  for (const item of overflow) stopTimer(item.id);
  archive(overflow);
  toasts = visible;
  emit();
  const lifetime = LIFETIME_MS[tone];
  if (lifetime !== null) {
    timers.set(id, { remaining: lifetime, startedAt: Date.now(), handle: null });
    if (!hovered && !focusWithin) startTimer(id);
  }
  return id;
}

function boundedMessage(value: string): string | null {
  const text = value.trim();
  if (!text) return null;
  return text.length > MAX_MESSAGE_LENGTH ? `${text.slice(0, MAX_MESSAGE_LENGTH - 1)}…` : text;
}

function payloadMessage(value: unknown, depth = 0): string | null {
  if (depth > 4 || value === null || value === undefined) return null;
  if (typeof value === "string") return boundedMessage(value);
  if (Array.isArray(value)) {
    const details = value.map((item) => payloadMessage(item, depth + 1)).filter((item): item is string => Boolean(item));
    return details.length > 0 ? boundedMessage(details.join("; ")) : null;
  }
  if (typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const location = Array.isArray(record.loc)
    ? record.loc.filter((part): part is string | number => typeof part === "string" || typeof part === "number").join(".")
    : "";
  if (typeof record.msg === "string") {
    return boundedMessage(location ? `${location}: ${record.msg}` : record.msg);
  }
  for (const key of ["detail", "message", "error"]) {
    const message = payloadMessage(record[key], depth + 1);
    if (message) return message;
  }
  return null;
}

// Human-readable text for a thrown value. Only documented API errors and
// structured validation objects contribute server text; arbitrary exceptions,
// HTML pages and stack-like strings never become trusted operator copy.
export function errorText(err: unknown, fallback = "The request failed. Check your connection and try again."): string {
  if (err instanceof ApiError) return boundedMessage(apiErrDetail(err)) ?? fallback;
  if (typeof err === "object" && err !== null && !(err instanceof Error)) {
    return payloadMessage(err) ?? fallback;
  }
  return fallback;
}

export const toast = {
  info: (message: string) => push("info", message),
  success: (message: string) => push("success", message),
  error: (message: string) => push("error", message),
  fail: (label: string, err: unknown) => {
    const operation = label.trim();
    const prefix = operation ? `${operation} failed` : "The operation failed";
    return push("error", `${prefix}: ${errorText(err)}`);
  },
};

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function snapshot(): readonly Toast[] {
  return toasts;
}

function historySnapshot(): readonly ToastHistoryEntry[] {
  return history;
}

const TONE_STYLES = {
  info: {
    label: "Information",
    border: "border-l-[3px] border-l-[var(--status-info)]",
    icon: Info,
  },
  success: {
    label: "Success",
    border: "border-l-[3px] border-l-[var(--status-ok)]",
    icon: CircleCheck,
  },
  error: {
    label: "Error",
    border: "border-l-[3px] border-l-[var(--status-err)]",
    icon: CircleAlert,
  },
} satisfies Record<ToastTone, { label: string; border: string; icon: typeof Info }>;

export function ToastViewport() {
  const items = useSyncExternalStore(subscribe, snapshot, snapshot);
  const retained = useSyncExternalStore(subscribe, historySnapshot, historySnapshot);
  if (items.length === 0 && retained.length === 0) return null;
  return (
    <div
      role="region"
      aria-label="Operator notifications"
      className="fixed bottom-10 right-4 z-[1000] flex max-h-[calc(100dvh-5rem)] w-[min(420px,calc(100vw-2rem))] flex-col gap-2 overflow-y-auto"
      onPointerEnter={() => {
        hovered = true;
        pauseTimers();
      }}
      onPointerLeave={() => {
        hovered = false;
        if (!focusWithin) resumeTimers();
      }}
      onFocusCapture={() => {
        focusWithin = true;
        pauseTimers();
      }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          focusWithin = false;
          if (!hovered) resumeTimers();
        }
      }}
    >
      {items.map((t) => {
        const tone = TONE_STYLES[t.tone];
        const Icon = tone.icon;
        return (
          <Alert
            key={t.id}
            role={t.tone === "error" ? "alert" : "status"}
            aria-atomic="true"
            className={`bg-card text-card-foreground shadow-lg ${tone.border}`}
          >
            <Icon aria-hidden="true" />
            <AlertTitle>{tone.label}</AlertTitle>
            <AlertDescription className="break-words pr-7 text-card-foreground">{t.message}</AlertDescription>
            <AlertAction>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={`Dismiss ${tone.label.toLowerCase()} notification`}
                onClick={() => dismissToast(t.id)}
              >
                <X aria-hidden="true" />
              </Button>
            </AlertAction>
          </Alert>
        );
      })}
      {retained.length > 0 ? (
        <details className="rounded-md border border-border bg-card text-card-foreground shadow-lg">
          <summary className="cursor-pointer px-3 py-2 text-sm font-medium">Notification history ({retained.length})</summary>
          <div className="border-t border-border p-3">
            <ol aria-label="Dismissed notifications" className="flex flex-col gap-2">
              {[...retained].reverse().map((item) => (
                <li key={item.id} className="text-sm">
                  <span className="font-medium">{TONE_STYLES[item.tone].label}: </span>
                  <span className="break-words">{item.message}</span>
                  <time className="block text-xs text-muted-foreground" dateTime={new Date(item.dismissedAt).toISOString()}>
                    Dismissed {new Date(item.dismissedAt).toLocaleTimeString()}
                  </time>
                </li>
              ))}
            </ol>
            <Button type="button" variant="ghost" size="sm" className="mt-2" onClick={clearToastHistory}>
              Clear notification history
            </Button>
          </div>
        </details>
      ) : null}
    </div>
  );
}
