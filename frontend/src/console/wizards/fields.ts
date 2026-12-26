/** Shared field chrome for the console wizards: the label/column/input/help
 * styles every wizard re-declared inline, plus the ApiError-to-message
 * helper they all copy. */

import { ApiError } from "../../api/client";
import { css } from "../css";

export const labelStyle = css(
  "font-family:var(--font-sans,system-ui,sans-serif);font-size:14px;font-weight:600;line-height:1.4;letter-spacing:0;text-transform:none;color:var(--text-primary);",
);
export const fieldCol = css("display:flex;flex-direction:column;gap:6px;min-width:0;max-width:100%;");
export const inputStyleRaw =
  "box-sizing:border-box;width:100%;max-width:100%;min-width:0;min-height:40px;background:var(--surface-sunk);border:1px solid var(--border-soft);padding:8px 10px;color:var(--text-primary);font-family:var(--font-sans,system-ui,sans-serif);font-size:14px;line-height:1.4;border-radius:3px;";
export const inputStyle = css(inputStyleRaw);
export const selectStyle = inputStyle;
export const helpText = css("max-width:80ch;margin:0;font-family:var(--font-sans,system-ui,sans-serif);font-size:14px;color:var(--text-muted);line-height:1.5;");

/** Best-effort message out of a thrown mutation/query error. */
export function apiErrMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message || `HTTP ${err.status}`;
  if (err instanceof Error) return err.message;
  return String(err);
}
