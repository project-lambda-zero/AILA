import { css } from "../../css";

export const H = {
  acc: "var(--status-err)",
  mint: "var(--status-ok)",
  amber: "var(--status-warn)",
  lav: "var(--accent)",
  sig: "color-mix(in srgb,var(--accent) 65%,var(--status-warn))",
  cream: "var(--text-primary)",
} as const;

export function hypTone(state: string): string {
  const s = state.toLowerCase();
  return s === "live" ? H.mint : s === "rejected" ? H.amber : H.lav;
}

export const kv = css("padding:12px;display:grid;grid-template-columns:minmax(80px,120px) minmax(0,1fr);gap:8px 12px;font-size:14px;line-height:1.5;");
export const kLabel = css("color:var(--text-muted);overflow-wrap:anywhere;");
export const kVal = css("color:var(--text-primary);overflow-wrap:anywhere;min-width:0;");

export const detRowStyle = css("display:grid;grid-template-columns:minmax(88px,140px) minmax(0,1fr);gap:8px;font-size:14px;line-height:1.5;");
export const detLabel = css("color:var(--text-muted);");
export const detVal = css("color:var(--text-primary);overflow-wrap:anywhere;min-width:0;");

// Body prose inside an expanded turn card's Section.
export const sectionProse = css(
  "font-family:var(--font-sans,system-ui);font-size:16px;line-height:1.5;color:var(--text-primary);text-wrap:pretty;max-width:80ch;white-space:pre-wrap;overflow-wrap:anywhere;",
);
