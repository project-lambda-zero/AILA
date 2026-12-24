/** Shared ApiError-to-message helper for console wizards. */

import { ApiError } from "../../api/client";

/** Best-effort message out of a thrown mutation/query error. */
export function apiErrMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message || `HTTP ${err.status}`;
  if (err instanceof Error) return err.message;
  return String(err);
}
