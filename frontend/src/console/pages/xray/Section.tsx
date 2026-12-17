import type { JSX, ReactNode } from "react";

// A labelled slice of an expanded card. Domain colours remain dynamic; stock
// semantic foreground and border tokens supply the surrounding presentation.
export function Section({ label, color, children }: { label: string; color: string; children: ReactNode }): JSX.Element {
  return (
    <section aria-label={label} className="ml-0 mt-2 border-l-2 py-1 pl-3" style={{ borderLeftColor: color }}>
      <div className="mb-1 flex items-center gap-2">
        <h4 className="text-xs font-bold uppercase tracking-[0.18em]" style={{ color }}>{label}</h4>
        <span aria-hidden="true" className="h-px flex-1" style={{ background: `color-mix(in srgb, ${color} 22%, transparent)` }} />
      </div>
      {children}
    </section>
  );
}
