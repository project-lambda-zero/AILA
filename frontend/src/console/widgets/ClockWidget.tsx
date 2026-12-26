/** ClockWidget -- local + UTC wall clock, 1s tick.
 *
 * Pure client-side widget. Accepts WidgetProps for signature parity with the
 * rest of the catalog; nothing is read from them. */

import type { JSX } from "react";
import { useEffect, useState } from "react";

import { Card } from "@/components/ui/card";
import type { WidgetProps } from "./types";

export default function ClockWidget(_props: WidgetProps): JSX.Element {
  const [now, setNow] = useState<Date>(() => new Date());

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  // Zero-pad used at 9 call sites (three per clock line, three lines) with
  // lockstep behavior -- allowed per the tiny-function rule.
  const p = (n: number): string => String(n).padStart(2, "0");

  const localTime = `${p(now.getHours())}:${p(now.getMinutes())}:${p(now.getSeconds())}`;
  const localDate = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
  const utcTime = `${p(now.getUTCHours())}:${p(now.getUTCMinutes())}:${p(now.getUTCSeconds())}`;

  return (
    <Card className="min-h-0 flex-1 justify-center gap-1.5 overflow-hidden rounded-none p-2.5 font-mono ring-0">
      <div>
        <div className="text-xs uppercase tracking-[0.12em] text-muted-foreground">local</div>
        <div className="text-[22px] tracking-[0.05em] text-foreground tabular-nums">{localTime}</div>
        <div className="text-[13px] tracking-[0.05em] text-muted-foreground tabular-nums">{localDate}</div>
      </div>
      <div>
        <div className="text-xs uppercase tracking-[0.12em] text-muted-foreground">utc</div>
        <div className="text-[13px] tracking-[0.05em] text-muted-foreground tabular-nums">{utcTime}</div>
      </div>
    </Card>
  );
}
