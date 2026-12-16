import type { JSX, ReactNode } from "react";

import { css } from "../../css";

// A labelled, colour-coded slice of an expanded card. The colour + heading
// let the eye separate reasoning from the tool from the output at a glance.
export function Section({ label, color, children }: { label: string; color: string; children: ReactNode }): JSX.Element {
  return (
    <div style={css(`margin-top:var(--space-2);padding:var(--space-1) 0 var(--space-1) var(--space-3);border-left:2px solid ${color};`)}>
      <div style={css(`display:flex;align-items:center;gap:var(--space-2);margin-bottom:var(--space-1);`)}>
        <span style={css(`font-size:12px;font-weight:700;letter-spacing:0.18em;text-transform:uppercase;color:${color};`)}>{label}</span>
        <span aria-hidden="true" style={css(`flex:1;height:1px;background:color-mix(in srgb,${color} 22%,transparent);`)} />
      </div>
      {children}
    </div>
  );
}
