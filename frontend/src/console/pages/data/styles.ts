/** Shared DataPage control styling. Geometry and responsive panel behavior
 * live in DataPage.css; these declarations cover the compact action forms. */

import type { CSSProperties } from "react";

import { css } from "../../css";
import type { PageAction } from "./types";

export const H_WARN = "var(--status-warn)";

export const FILTER_CTL =
  "background:var(--surface-sunk);border:1px solid var(--border-soft);color:var(--text-primary);font-family:var(--font-sans);font-size:var(--text-body,14px);line-height:var(--line-height-body,1.5);padding:var(--space-1,4px) var(--space-3,12px);border-radius:2px;text-transform:none;letter-spacing:normal;";
export const ACTION_INPUT =
  "background:var(--surface-sunk);border:1px solid var(--border);border-radius:2px;color:var(--text-primary);font-family:var(--font-sans);font-size:var(--text-body,14px);line-height:var(--line-height-body,1.5);padding:var(--space-2,8px) var(--space-3,12px);text-transform:none;outline:none;";
export const actionLabel = css(
  "display:flex;flex-direction:column;gap:var(--space-1,4px);font-family:var(--font-sans);font-size:var(--text-body,14px);line-height:var(--line-height-body,1.5);color:var(--text-muted);",
);
export const actionErrBox = css(
  "border:1px solid var(--status-err);border-radius:2px;padding:var(--space-2,8px) var(--space-3,12px);background:color-mix(in srgb,var(--status-err) 12%,transparent);color:var(--status-err);font-family:var(--font-sans);font-size:var(--text-body,14px);line-height:var(--line-height-body,1.5);overflow-wrap:anywhere;",
);
export const actionPrimaryBtn = css(
  "min-height:36px;padding:var(--space-2,8px) var(--space-4,16px);border:1px solid var(--accent);background:var(--accent);color:var(--text-on-accent);font-family:var(--font-sans);font-size:var(--text-body,14px);cursor:pointer;border-radius:2px;",
);
export const actionGhostBtn = css(
  "min-height:36px;padding:var(--space-2,8px) var(--space-3,12px);border:1px solid var(--border);background:transparent;color:var(--text-muted);font-family:var(--font-sans);font-size:var(--text-body,14px);cursor:pointer;border-radius:2px;",
);

/** Outlined action button, toned warn when the action is destructive.
 * `padding` differs between the filter bar and detail header. */
export function actionBtn(a: PageAction, padding: string): CSSProperties {
  const tone = a.destructive ? H_WARN : "var(--accent)";
  return css(
    `min-height:32px;padding:${padding};border:1px solid color-mix(in srgb,${tone} 40%,transparent);border-radius:2px;background:transparent;color:${tone};font-family:var(--font-sans);font-size:var(--text-body,14px);line-height:var(--line-height-body,1.5);cursor:pointer;`,
  );
}
