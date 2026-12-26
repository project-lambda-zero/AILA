/** ClockWidget -- local + UTC wall clock, 1s tick.
 *
 * Pure client-side widget. Accepts WidgetProps for signature parity with the
 * rest of the catalog; nothing is read from them. */

import type { JSX } from "react";
import { useEffect, useState } from "react";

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
    <div className="widget-body widget-clock" role="region" aria-label="Clock content" tabIndex={0}>
      <div>
        <p className="widget-clock__zone">Local time</p>
        <time className="widget-clock__time" dateTime={now.toISOString()}>{localTime}</time>
        <p className="widget-body__meta">{localDate}</p>
      </div>
      <div>
        <p className="widget-clock__zone">UTC</p>
        <time className="widget-clock__time" dateTime={now.toISOString()}>{utcTime}</time>
      </div>
    </div>
  );
}
