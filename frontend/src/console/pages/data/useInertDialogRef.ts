import { useCallback, useEffect, useRef } from "react";
import type { RefObject } from "react";

import { inertOutside } from "../../useDialogFocus";

/** Apply inert isolation when an asynchronously mounted portal popup attaches. */
export function useInertDialogRef<T extends HTMLElement>(externalRef?: RefObject<T | null>): (node: T | null) => void {
  const cleanupRef = useRef<(() => void) | null>(null);
  const externalRefRef = useRef(externalRef);
  externalRefRef.current = externalRef;

  const dialogRef = useCallback((node: T | null): void => {
    cleanupRef.current?.();
    cleanupRef.current = null;
    if (externalRefRef.current) externalRefRef.current.current = node;
    if (node) cleanupRef.current = inertOutside(node);
  }, []);

  useEffect(() => () => {
    cleanupRef.current?.();
    cleanupRef.current = null;
  }, []);

  return dialogRef;
}
