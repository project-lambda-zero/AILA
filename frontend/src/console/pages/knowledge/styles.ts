/** Shared styles for the knowledge page panels. */

import type { CSSProperties } from "react";

import { css } from "../../css";

export const PAGE_SIZE = 50;
export const CODE_LOOK_MAX = 240;
export const panelBox: CSSProperties = css(
  "min-height:0;display:flex;flex-direction:column;border:1px solid var(--border);border-radius:var(--radius-md,3px);background:color-mix(in srgb,var(--surface-card) 84%,transparent);overflow:hidden;box-shadow:var(--bevel-raised);",
);
export const panelTitle: CSSProperties = css(
  "flex:0 0 auto;display:flex;align-items:center;gap:calc(var(--space-1) * 2.5);height:var(--panel-title-h,27px);padding:0 var(--space-3);background:var(--surface-chrome);border-bottom:1px solid var(--border);font-family:var(--font-mono);font-size:12px;text-transform:uppercase;letter-spacing:0.14em;color:var(--text-muted);",
);
export const dot: CSSProperties = css(
  "width:8px;height:8px;border-radius:1px;background:var(--accent);box-shadow:0 0 6px var(--accent);flex:0 0 auto;",
);
export const scroll: CSSProperties = css("flex:1;min-height:0;overflow:auto;");
export const pad: CSSProperties = css("padding:var(--space-3) calc(var(--space-1) * 3.25);");
export const stack: CSSProperties = css("display:flex;flex-direction:column;gap:calc(var(--space-1) * 2.5);");
export const emptyNote: CSSProperties = css(
  "flex:1;display:flex;align-items:center;justify-content:center;padding:var(--space-5);font-family:var(--font-mono);font-size:13px;color:var(--text-faint);letter-spacing:0.04em;text-align:center;",
);
export const inputStyle: CSSProperties = css(
  "min-height:var(--control-h);background:var(--surface-sunk);border:1px solid var(--border-soft);border-radius:2px;color:var(--text-primary);font-family:var(--font-mono);font-size:13px;padding:calc(var(--space-1) * 1.25) var(--space-2);min-width:0;outline:none;",
);
export const labelStyle: CSSProperties = css(
  "display:flex;flex-direction:column;gap:calc(var(--space-1) * 0.75);font-family:var(--font-mono);font-size:12px;letter-spacing:0.1em;text-transform:uppercase;color:var(--text-faint);min-width:0;",
);
export const btnPrimary: CSSProperties = css(
  "min-height:var(--control-h);padding:calc(var(--space-1) * 1.25) var(--space-3);border:1px solid var(--accent);border-radius:2px;background:transparent;color:var(--accent);font-family:var(--font-mono);font-size:13px;letter-spacing:0.1em;text-transform:uppercase;cursor:pointer;",
);
export const btnGhost: CSSProperties = css(
  "min-height:var(--control-h);padding:var(--space-1) calc(var(--space-1) * 2.5);border:1px solid var(--border-soft);border-radius:2px;background:transparent;color:var(--text-muted);font-family:var(--font-mono);font-size:13px;letter-spacing:0.1em;text-transform:uppercase;cursor:pointer;",
);
export const btnGhostDisabled: CSSProperties = css(
  "min-height:var(--control-h);padding:var(--space-1) calc(var(--space-1) * 2.5);border:1px solid var(--border-faint);border-radius:2px;background:transparent;color:var(--text-faint);font-family:var(--font-mono);font-size:13px;letter-spacing:0.1em;text-transform:uppercase;cursor:not-allowed;",
);
export const chip: CSSProperties = css(
  "display:inline-block;padding:calc(var(--space-1) / 4) calc(var(--space-1) * 1.5);border:1px solid var(--border-soft);border-radius:2px;font-family:var(--font-mono);font-size:12px;line-height:1.5;color:var(--text-primary);background:var(--surface-sunk);word-break:break-word;",
);
export const chipAccent: CSSProperties = css(
  "display:inline-block;padding:calc(var(--space-1) / 4) calc(var(--space-1) * 1.5);border:1px solid color-mix(in srgb,var(--accent) 55%,transparent);border-radius:2px;font-family:var(--font-mono);font-size:12px;line-height:1.5;color:var(--accent);background:color-mix(in srgb,var(--accent) 10%,transparent);word-break:break-word;",
);
export const chipFaint: CSSProperties = css(
  "display:inline-block;padding:calc(var(--space-1) / 4) calc(var(--space-1) * 1.5);border:1px solid var(--border-faint);border-radius:2px;font-family:var(--font-mono);font-size:12px;line-height:1.5;color:var(--text-faint);background:transparent;word-break:break-word;",
);
export const monoBlock: CSSProperties = css(
  "margin:0;padding:var(--space-2) calc(var(--space-1) * 2.5);border:1px solid var(--border-soft);border-radius:2px;background:var(--surface-sunk);font-family:var(--font-mono);font-size:13px;line-height:1.5;color:var(--text-primary);white-space:pre-wrap;word-break:break-word;max-height:280px;overflow:auto;",
);
export const proseBlock: CSSProperties = css(
  "margin:0;font-family:var(--font-mono);font-size:13px;line-height:1.55;color:var(--text-primary);white-space:pre-wrap;word-break:break-word;max-height:200px;overflow:auto;",
);
export const hitCard: CSSProperties = css(
  "display:flex;flex-direction:column;gap:calc(var(--space-1) * 1.5);padding:calc(var(--space-1) * 2.25) calc(var(--space-1) * 2.75);border:1px solid var(--border-soft);border-left:2px solid color-mix(in srgb,var(--accent) 55%,transparent);border-radius:2px;background:color-mix(in srgb,var(--surface-card) 60%,transparent);min-width:0;",
);
export const hitHeader: CSSProperties = css(
  "display:flex;align-items:center;gap:var(--space-2);flex-wrap:wrap;",
);
export const scoreChip: CSSProperties = css(
  "display:inline-flex;align-items:center;gap:var(--space-1);padding:calc(var(--space-1) / 4) calc(var(--space-1) * 1.75);border:1px solid color-mix(in srgb,var(--status-ok) 55%,transparent);border-radius:2px;font-family:var(--font-mono);font-size:12px;line-height:1.5;color:var(--status-ok);background:color-mix(in srgb,var(--status-ok) 10%,transparent);font-variant-numeric:tabular-nums;",
);
export const twoUp: CSSProperties = css(
  "display:grid;grid-template-columns:1fr 1fr;gap:var(--space-3);min-height:0;min-width:0;",
);
export const statFigure: CSSProperties = css(
  "display:flex;flex-direction:column;gap:calc(var(--space-1) / 2);padding:var(--space-3) calc(var(--space-1) * 3.5);border:1px solid var(--border-soft);border-radius:2px;background:var(--surface-sunk);min-width:0;",
);
export const statValue: CSSProperties = css(
  "font-family:var(--font-mono);font-size:22px;line-height:1.1;color:var(--accent);font-variant-numeric:tabular-nums;letter-spacing:0.02em;",
);
export const statLabel: CSSProperties = css(
  "font-family:var(--font-mono);font-size:12px;letter-spacing:0.14em;text-transform:uppercase;color:var(--text-faint);",
);
export const bucketRow: CSSProperties = css(
  "display:grid;grid-template-columns:1fr 40px 90px;gap:var(--space-2);align-items:center;padding:calc(var(--space-1) * 0.75) 0;font-family:var(--font-mono);font-size:13px;color:var(--text-primary);min-width:0;",
);
export const bucketLabelCell: CSSProperties = css(
  "min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--text-primary);",
);
export const bucketCountCell: CSSProperties = css(
  "text-align:right;font-variant-numeric:tabular-nums;color:var(--text-muted);",
);
export const barTrack: CSSProperties = css(
  "position:relative;height:6px;background:var(--surface-sunk);border:1px solid var(--border-faint);border-radius:1px;overflow:hidden;",
);
export const kvGrid: CSSProperties = css(
  "display:grid;grid-template-columns:minmax(120px,140px) 1fr;gap:calc(var(--space-1) * 1.25) var(--space-3);font-size:13px;font-family:var(--font-mono);color:var(--text-primary);align-content:start;",
);
export const kvLabel: CSSProperties = css(
  "color:var(--text-faint);letter-spacing:0.04em;text-transform:uppercase;font-size:12px;",
);
export const kvVal: CSSProperties = css("color:var(--text-primary);word-break:break-word;min-width:0;");
export const modalBackdrop: CSSProperties = css(
  "position:fixed;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;padding:var(--space-6);background:color-mix(in srgb,var(--surface-page) 62%,transparent);backdrop-filter:blur(2px);",
);
export const modalCard: CSSProperties = css(
  "width:min(560px,94vw);max-height:88vh;display:flex;flex-direction:column;border:1px solid var(--border);border-radius:var(--radius-md,3px);background:var(--surface-card);overflow:hidden;box-shadow:0 18px 48px color-mix(in srgb,var(--surface-page) 50%,transparent);",
);
export const textareaStyle: CSSProperties = css(
  "background:var(--surface-sunk);border:1px solid var(--border-soft);border-radius:2px;color:var(--text-primary);font-family:var(--font-mono);font-size:13px;line-height:1.55;padding:var(--space-2) calc(var(--space-1) * 2.5);min-width:0;outline:none;resize:vertical;min-height:120px;",
);
export const headerBtn: CSSProperties = css(
  "min-height:var(--control-h);padding:var(--space-1) calc(var(--space-1) * 2.75);border:1px solid var(--accent);border-radius:2px;background:color-mix(in srgb,var(--accent) 10%,transparent);color:var(--accent);font-family:var(--font-mono);font-size:13px;letter-spacing:0.12em;text-transform:uppercase;cursor:pointer;",
);
