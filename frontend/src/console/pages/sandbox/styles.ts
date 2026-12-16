/** Shared styles for the sandbox page (top bar, buttons, chips, inputs). */

import type { CSSProperties } from "react";

import { css } from "../../css";

export const H_WARN = "var(--status-warn)";

export const topBar: CSSProperties = css(
  "flex:0 0 auto;display:flex;align-items:center;justify-content:space-between;gap:var(--space-3);padding:var(--space-2) calc(var(--space-1) * 3.5);background:var(--surface-chrome);border-bottom:1px solid var(--border);flex-wrap:wrap;",
);

export const controlGroup: CSSProperties = css(
  "display:flex;align-items:center;gap:var(--space-2);flex-wrap:wrap;",
);

export const selectStyle: CSSProperties = css(
  "min-height:var(--control-h);background:var(--surface-sunk);border:1px solid var(--border-soft);border-radius:2px;color:var(--text-primary);font-family:var(--font-mono);font-size:13px;padding:var(--space-1) var(--space-2);min-width:180px;outline:none;",
);

export const btnPrimary: CSSProperties = css(
  "min-height:var(--control-h);padding:var(--space-1) var(--space-3);border:1px solid var(--accent);border-radius:2px;background:color-mix(in srgb,var(--accent) 15%,transparent);color:var(--accent);font-family:var(--font-mono);font-size:13px;font-weight:600;letter-spacing:0.06em;text-transform:uppercase;cursor:pointer;",
);

export const btnPrimaryDisabled: CSSProperties = css(
  "min-height:var(--control-h);padding:var(--space-1) var(--space-3);border:1px solid var(--border-faint);border-radius:2px;background:transparent;color:var(--text-faint);font-family:var(--font-mono);font-size:13px;letter-spacing:0.06em;text-transform:uppercase;cursor:not-allowed;",
);

export const btnGhost: CSSProperties = css(
  "min-height:var(--control-h);padding:var(--space-1) calc(var(--space-1) * 2.25);border:1px solid var(--border-soft);border-radius:2px;background:transparent;color:var(--text-muted);font-family:var(--font-mono);font-size:13px;letter-spacing:0.04em;cursor:pointer;",
);

export const btnGhostActive: CSSProperties = css(
  "min-height:var(--control-h);padding:var(--space-1) calc(var(--space-1) * 2.25);border:1px solid var(--accent);border-radius:2px;background:color-mix(in srgb,var(--accent) 12%,transparent);color:var(--accent);font-family:var(--font-mono);font-size:13px;font-weight:600;letter-spacing:0.04em;cursor:pointer;",
);

export const chipOk: CSSProperties = css(
  "display:inline-flex;align-items:center;gap:var(--space-1);padding:calc(var(--space-1) / 2) calc(var(--space-1) * 1.75);border:1px solid color-mix(in srgb,var(--status-ok) 55%,transparent);border-radius:2px;font-family:var(--font-mono);font-size:12px;line-height:1.5;letter-spacing:0.04em;color:var(--status-ok);background:color-mix(in srgb,var(--status-ok) 10%,transparent);",
);

export const chipWarn: CSSProperties = css(
  `display:inline-flex;align-items:center;gap:var(--space-1);padding:calc(var(--space-1) / 2) calc(var(--space-1) * 1.75);border:1px solid color-mix(in srgb,${H_WARN} 55%,transparent);border-radius:2px;font-family:var(--font-mono);font-size:12px;line-height:1.5;letter-spacing:0.04em;color:${H_WARN};background:color-mix(in srgb,${H_WARN} 10%,transparent);`,
);

export const chipFaint: CSSProperties = css(
  "display:inline-flex;align-items:center;gap:var(--space-1);padding:calc(var(--space-1) / 2) calc(var(--space-1) * 1.75);border:1px solid var(--border-faint);border-radius:2px;font-family:var(--font-mono);font-size:12px;line-height:1.5;color:var(--text-faint);background:transparent;",
);

export const inputStyle: CSSProperties = css(
  "flex:1;min-height:var(--control-h);background:var(--surface-sunk);border:1px solid var(--border-soft);border-radius:2px;color:var(--text-primary);font-family:var(--font-mono);font-size:13px;padding:calc(var(--space-1) * 1.5) calc(var(--space-1) * 2.5);outline:none;",
);
