import { useSyncExternalStore } from "react";
import { CircleAlert, CircleCheck, Info, X } from "lucide-react";

import { Alert, AlertAction, AlertDescription } from "@/components/ui/alert";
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

const LIFETIME_MS = { info: 4000, success: 4000, error: 8000 } satisfies Record<ToastTone, number>;
const MAX_VISIBLE = 4;

let toasts: readonly Toast[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

export function dismissToast(id: number): void {
  toasts = toasts.filter((t) => t.id !== id);
  emit();
}

function push(tone: ToastTone, message: string): number {
  const id = nextId++;
  toasts = [...toasts, { id, tone, message }].slice(-MAX_VISIBLE);
  emit();
  setTimeout(() => dismissToast(id), LIFETIME_MS[tone]);
  return id;
}

// Human-readable text for a thrown value; ApiError and Error carry .message.
export function errorText(err: unknown, fallback = "request failed"): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === "string" && err) return err;
  return fallback;
}

export const toast = {
  info: (message: string) => push("info", message),
  success: (message: string) => push("success", message),
  error: (message: string) => push("error", message),
  // `label failed: <reason>` for a caught error, e.g. toast.fail("export", e).
  fail: (label: string, err: unknown) => push("error", `${label} failed: ${errorText(err)}`),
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
    border: "border-l-[3px] border-l-[var(--status-info)]",
    icon: Info,
  },
  success: {
    border: "border-l-[3px] border-l-[var(--status-ok)]",
    icon: CircleCheck,
  },
  error: {
    border: "border-l-[3px] border-l-[var(--status-err)]",
    icon: CircleAlert,
  },
} satisfies Record<ToastTone, { border: string; icon: typeof Info }>;

export function ToastViewport() {
  const items = useSyncExternalStore(subscribe, snapshot, snapshot);
  if (items.length === 0) return null;
  return (
    <div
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
            className={`bg-card text-card-foreground shadow-lg ${tone.border}`}
          >
            <Icon aria-hidden="true" />
            <AlertDescription className="break-words pr-7 text-card-foreground">{t.message}</AlertDescription>
            <AlertAction>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="dismiss"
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
