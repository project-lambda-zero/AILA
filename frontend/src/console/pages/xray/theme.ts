import type { CSSProperties } from "react";

import { css } from "../../css";
import "./xray.css";

export const H = {
  acc: "var(--accent-interactive)",
  mint: "var(--status-ok)",
  amber: "var(--status-warn)",
  lav: "var(--status-info)",
  sig: "var(--status-signal)",
  cream: "var(--text-primary)",
  err: "var(--status-err)",
} as const;

export function hypTone(state: string): string {
  const s = state.toLowerCase();
  return s === "live" ? H.mint : s === "rejected" ? H.err : H.lav;
}

// f-key zoom: the focused pane spans the whole grid, the rest collapse.
export const PV_HIDE: CSSProperties = { display: "none" };
export const PV_ZOOM: CSSProperties = { gridColumn: "1 / -1", gridRow: "1 / -1", zIndex: 3 };

export const panelHatch = "height:2px;background-image:repeating-linear-gradient(135deg,var(--border) 0 1px,transparent 1px 3px);";

export const emptyNote = css(
  "padding:var(--space-5);font-family:var(--font-mono);font-size:13px;line-height:1.45;color:var(--text-muted);letter-spacing:0.04em;text-align:center;",
);
export const kv = css("padding:var(--space-3) var(--space-3);display:grid;grid-template-columns:96px minmax(0,1fr);gap:var(--space-2) var(--space-3);font-size:13px;line-height:1.45;");
export const kLabel = css("color:var(--text-muted);font-size:12px;letter-spacing:0.06em;");
export const kVal = css("color:var(--text-primary);font-size:13px;overflow-wrap:anywhere;word-break:break-word;");

export const codeHeadStyle = css(
  "display:flex;align-items:center;justify-content:space-between;gap:var(--space-2);min-height:32px;padding:var(--space-1) var(--space-2);background:var(--surface-chrome);border-bottom:1px solid var(--border-soft);",
);
export const codePreStyle = css(
  "margin:0;padding:var(--space-2) var(--space-3);font-family:var(--font-mono);font-size:13px;line-height:1.5;color:var(--text-primary);white-space:pre;overflow:auto;max-height:340px;overflow-wrap:anywhere;",
);
export const argRowStyle = css("display:grid;grid-template-columns:78px minmax(0,1fr);gap:var(--space-2);font-size:13px;line-height:1.45;padding:0 var(--space-1);");
export const detRowStyle = css("display:grid;grid-template-columns:82px minmax(0,1fr);gap:var(--space-2);font-size:13px;line-height:1.45;");
export const detLabel = css("color:var(--text-muted);font-size:12px;letter-spacing:0.06em;text-transform:uppercase;");
export const detVal = css("color:var(--text-primary);font-size:13px;overflow-wrap:anywhere;word-break:break-word;");

// Body prose inside an expanded turn card's Section.
export const sectionProse = css(
  "font-family:var(--font-sans,system-ui);font-size:13px;line-height:1.62;color:var(--text-primary);text-wrap:pretty;max-width:80ch;white-space:pre-wrap;overflow-wrap:anywhere;",
);
