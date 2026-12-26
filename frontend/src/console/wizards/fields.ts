/** Shared field chrome for console wizards plus the ApiError-to-message helper. */

import type { CSSProperties } from "react";

import { ApiError } from "../../api/client";

export const labelStyle: CSSProperties = {
  color: "var(--foreground)",
  fontFamily: "var(--font-sans, system-ui, sans-serif)",
  fontSize: 14,
  fontWeight: 600,
  lineHeight: 1.4,
};

export const fieldCol: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 6,
  minWidth: 0,
  maxWidth: "100%",
};

/** String form for N-day's composed inline styles. Shared controls spread
 * inputStyle instead of reparsing CSS text. */
export const inputStyleRaw =
  "box-sizing:border-box;width:100%;max-width:100%;min-width:0;min-height:40px;background:var(--background);border:1px solid var(--input);padding:8px 10px;color:var(--foreground);font-family:var(--font-sans,system-ui,sans-serif);font-size:14px;line-height:1.4;border-radius:6px;";

export const inputStyle: CSSProperties = {
  boxSizing: "border-box",
  width: "100%",
  maxWidth: "100%",
  minWidth: 0,
  minHeight: 40,
  background: "var(--background)",
  border: "1px solid var(--input)",
  padding: "8px 10px",
  color: "var(--foreground)",
  fontFamily: "var(--font-sans, system-ui, sans-serif)",
  fontSize: 14,
  lineHeight: 1.4,
  borderRadius: 6,
};

export const selectStyle = inputStyle;

export const helpText: CSSProperties = {
  maxWidth: "80ch",
  margin: 0,
  color: "var(--muted-foreground)",
  fontFamily: "var(--font-sans, system-ui, sans-serif)",
  fontSize: 14,
  lineHeight: 1.5,
};

/** Best-effort message out of a thrown mutation/query error. */
export function apiErrMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message || `HTTP ${err.status}`;
  if (err instanceof Error) return err.message;
  return String(err);
}
