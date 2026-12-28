import type { CSSProperties, JSX, ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { css } from "../../css";
import { panelHatch } from "./theme";
import "./xray.css";

// WindowPanel keeps the X-Ray header, focus, and status contracts on the stock
// card primitives. The pane controller still owns focus and geometry.
export function Panel({
  title,
  tag,
  right,
  actions,
  signature,
  status,
  children,
  focused,
  style,
  className,
}: {
  title: string;
  tag?: string;
  right?: ReactNode;
  actions?: ReactNode;
  signature?: string;
  status?: ReactNode;
  children: ReactNode;
  focused?: boolean;
  style?: CSSProperties;
  className?: string;
}): JSX.Element {
  return (
    <Card
      role="region"
      aria-label={title}
      data-state={focused ? "focused" : "idle"}
      className={cn(
        "xray-panel relative min-h-0 gap-0 rounded-md border border-border bg-card/85 py-0 font-mono shadow-none ring-1 ring-border/40",
        className,
        focused && "border-primary shadow-[0_0_24px_color-mix(in_srgb,var(--primary)_14%,transparent)] ring-primary/30",
      )}
      style={style}
    >
      <CardHeader className="relative flex h-10 flex-none flex-row items-center gap-3 rounded-t-md border-b border-border bg-muted/40 px-3 pl-7 font-mono text-xs uppercase tracking-[0.14em] text-muted-foreground">
        <span aria-hidden="true" className="absolute left-3 top-1/2 size-2 -translate-y-1/2 rounded-sm bg-primary shadow-[0_0_6px_var(--primary)]" />
        <span aria-hidden="true" className="max-w-16 flex-1" style={css(panelHatch)} />
        <CardTitle className="flex-none whitespace-nowrap font-mono text-xs font-normal text-foreground">{title}</CardTitle>
        {actions}
        <span aria-hidden="true" className="flex-1" style={css(panelHatch)} />
        {signature ? <span className="flex-none text-xs font-normal normal-case tracking-[0.06em] text-muted-foreground/70">{signature}</span> : null}
        {right}
        {tag ? <Badge variant="outline" className="h-5 flex-none rounded-sm px-1.5 font-mono text-[10px] font-normal tracking-[0.06em] text-muted-foreground">{tag}</Badge> : null}
      </CardHeader>
      <CardContent className="min-h-0 flex-1 overflow-auto p-0">{children}</CardContent>
      {status ? (
        <CardFooter className="h-[var(--panel-status-h,25px)] flex-none gap-3 overflow-hidden text-ellipsis whitespace-nowrap rounded-b-md border-t border-border/70 bg-muted/40 px-4 py-0 font-mono text-xs tracking-[0.06em] text-muted-foreground/70">
          {status}
        </CardFooter>
      ) : null}
    </Card>
  );
}

