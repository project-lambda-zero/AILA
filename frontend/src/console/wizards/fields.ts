/** Shared field chrome for console wizards plus the ApiError-to-message helper. */

import type { CSSProperties } from "react";

import { ApiError } from "../../api/client";

export const labelStyle: CSSProperties = {
  color: "var(--foreground)",
  fontFamily: "var(--font-sans, system-ui, sans-serif)",
  fontSize: "0.75rem",
  fontWeight: 500,
  lineHeight: 1.4,
};

export const fieldCol: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "0.5rem",
  minWidth: 0,
  maxWidth: "100%",
};

/** String form for N-day's composed inline styles. Shared controls spread
 * inputStyle instead of reparsing CSS text. */
export const inputStyleRaw =
  "box-sizing:border-box;width:100%;max-width:100%;min-width:0;min-height:2rem;background:var(--background);border:1px solid var(--input);padding:0.375rem 0.625rem;color:var(--foreground);font-family:var(--font-sans,system-ui,sans-serif);font-size:0.875rem;line-height:1.4;border-radius:var(--radius-sm);";

export const inputStyle: CSSProperties = {
  boxSizing: "border-box",
  width: "100%",
  maxWidth: "100%",
  minWidth: 0,
  minHeight: "2rem",
  background: "var(--background)",
  border: "1px solid var(--input)",
  padding: "0.375rem 0.625rem",
  color: "var(--foreground)",
  fontFamily: "var(--font-sans, system-ui, sans-serif)",
  fontSize: "0.875rem",
  lineHeight: 1.4,
  borderRadius: "var(--radius-sm)",
};

export const selectStyle = inputStyle;

export const helpText: CSSProperties = {
  maxWidth: "80ch",
  margin: 0,
  color: "var(--muted-foreground)",
  fontFamily: "var(--font-sans, system-ui, sans-serif)",
  fontSize: "0.875rem",
  lineHeight: 1.5,
};

/** Best-effort message out of a thrown mutation/query error. */
export function apiErrMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message || `HTTP ${err.status}`;
  if (err instanceof Error) return err.message;
  return String(err);
}
