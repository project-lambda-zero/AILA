import { useSyncExternalStore } from "react";
import { CircleAlert, CircleCheck, Info, X } from "lucide-react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

// Transient, non-blocking operator feedback for actions whose result would
// otherwise be silent (exports, downloads, sends, status changes). Persisted
// platform alerts live in NotificationsCenter; this is the in-memory channel
// for "your click did / did not work". Callable from anywhere, including
// react-query onError/onSuccess callbacks, via the `toast` object.

export type ToastTone = "info" | "success" | "error";

export interface Toast {
  id: number;
  tone: ToastTone;
  message: string;
}

const LIFETIME_MS: Record<ToastTone, number | null> = {
  info: 6000,
  success: 5000,
  // An error remains available until dismissed. The operation that failed
  // should also expose an inline recovery action where one is available.
  error: null,
};
const MAX_VISIBLE = 4;

let toasts: readonly Toast[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const timers = new Map<number, number>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function dismissToast(id: number): void {
  if (!toasts.some((item) => item.id === id)) return;
  clearTimeout(timers.get(id));
  timers.delete(id);
  toasts = toasts.filter((item) => item.id !== id);
  emit();
}

function push(tone: ToastTone, message: string): number {
  const id = nextId++;
  const next = [...toasts, { id, tone, message }];
  const visible = next.slice(-MAX_VISIBLE);
  const visibleIds = new Set(visible.map((item) => item.id));
  for (const item of next) {
    if (visibleIds.has(item.id)) continue;
    clearTimeout(timers.get(item.id));
    timers.delete(item.id);
  }
  toasts = visible;
  emit();
  const lifetime = LIFETIME_MS[tone];
  if (lifetime !== null) {
    timers.set(id, window.setTimeout(() => dismissToast(id), lifetime));
  }
  return id;
}

function payloadMessage(value: unknown, depth = 0): string | null {
  if (depth > 4 || value === null || value === undefined) return null;
  if (typeof value === "string") {
    const text = value.trim();
    if (!text) return null;
    if (text.startsWith("{") || text.startsWith("[")) {
      try {
        return payloadMessage(JSON.parse(text) as unknown, depth + 1);
      } catch {
        return text;
      }
    }
    return text;
  }
  if (Array.isArray(value)) {
    const details = value.map((item) => payloadMessage(item, depth + 1)).filter((item): item is string => Boolean(item));
    return details.length > 0 ? details.join("; ") : null;
  }
  if (typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const location = Array.isArray(record.loc)
    ? record.loc.filter((part): part is string | number => typeof part === "string" || typeof part === "number").join(".")
    : "";
  if (typeof record.msg === "string") {
    return location ? `${location}: ${record.msg}` : record.msg;
  }
  for (const key of ["detail", "message", "error"]) {
    const message = payloadMessage(record[key], depth + 1);
    if (message) return message;
  }
  return null;
}

// Human-readable text for a thrown value. JSON error envelopes become their
// detail/message text rather than appearing as a raw payload in a toast.
export function errorText(err: unknown, fallback = "The request failed. Check your connection and try again."): string {
  if (err instanceof Error && err.message) return payloadMessage(err.message) ?? fallback;
  if (typeof err === "string" && err) return payloadMessage(err) ?? fallback;
  return payloadMessage(err) ?? fallback;
}

export const toast = {
  info: (message: string) => push("info", message),
  success: (message: string) => push("success", message),
  error: (message: string) => push("error", message),
  // Name the failed operation and preserve the actionable server reason.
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
  if (items.length === 0) return null;
  return (
    <div
      role="region"
      aria-label="Operator notifications"
      aria-live="polite"
      className="fixed bottom-10 right-4 z-[1000] flex w-[min(420px,calc(100vw-2rem))] flex-col gap-2"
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
    </div>
  );
}
