/** Shared helpers for the sandbox page. */

/** Best-effort error message: unwraps FastAPI-style `{"detail": ...}` JSON
 * error bodies before falling back to the raw message. */
export function apiErrMessage(err: unknown): string {
  if (err instanceof Error) {
    try {
      const parsed: unknown = JSON.parse(err.message);
      if (typeof parsed === "string") return parsed;
      if (parsed && typeof parsed === "object") {
        const detail = "detail" in parsed ? parsed.detail : null;
        const message = "message" in parsed ? parsed.message : null;
        if (typeof detail === "string") return detail;
        if (typeof message === "string") return message;
        return "The request failed. Check the sandbox configuration and try again.";
      }
    } catch {
      // not JSON, use message directly
    }
    return err.message;
  }
  return String(err);
}

export function fmtDuration(seconds: number): string {
  if (!Number.isFinite(seconds)) return "\u2014";
  if (seconds < 1) return `${(seconds * 1000).toFixed(0)}ms`;
  return `${seconds.toFixed(2)}s`;
}
