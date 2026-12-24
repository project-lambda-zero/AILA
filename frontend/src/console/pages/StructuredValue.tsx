/** Detail-panel facade for the canonical human-first structured renderer. */
import type { JSX } from "react";

import { StructuredData } from "../StructuredData";

export function StructuredValue({ value, depth = 0 }: { value: unknown; depth?: number }): JSX.Element {
  return <StructuredData value={value} label="Structured value" depth={depth} detail />;
}

export default StructuredValue;
