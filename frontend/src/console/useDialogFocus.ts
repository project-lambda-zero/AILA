import { useCallback, useEffect, useRef } from "react";
import type { RefCallback, RefObject } from "react";

const TABBABLE_SELECTOR = [
  "a[href]",
  "area[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
  "[contenteditable='true']",
].join(",");

interface DialogFocusOptions {
  active: boolean;
  onEscape: () => void;
  initialFocusRef?: RefObject<HTMLElement | null>;
  invokerRef?: RefObject<HTMLElement | null>;
  escapeDisabled?: boolean;
}

function tabbablesWithin(dialog: HTMLElement): HTMLElement[] {
  return Array.from(dialog.querySelectorAll<HTMLElement>(TABBABLE_SELECTOR)).filter(
    (element) =>
      element.tabIndex >= 0 &&
      !element.closest("[inert]") &&
      element.getAttribute("aria-hidden") !== "true",
  );
}

interface InertEntry {
  owners: Set<symbol>;
  previouslyInert: boolean;
}

const inertEntries = new Map<HTMLElement, InertEntry>();

/** Make every sibling outside the dialog's ancestor branch non-interactive. */
export function inertOutside(dialog: HTMLElement): () => void {
  const owner = Symbol("inertOutside");
  const affected: HTMLElement[] = [];
  let branch = dialog;

  while (branch.parentElement) {
    const parent = branch.parentElement;
    for (const sibling of Array.from(parent.children)) {
      if (sibling === branch || !(sibling instanceof HTMLElement)) continue;
      let entry = inertEntries.get(sibling);
      if (!entry) {
        entry = { owners: new Set(), previouslyInert: sibling.inert };
        inertEntries.set(sibling, entry);
      }
      entry.owners.add(owner);
      sibling.inert = true;
      affected.push(sibling);
    }
    if (parent === document.body) break;
    branch = parent;
  }

  return () => {
    for (const element of affected) {
      const entry = inertEntries.get(element);
      if (!entry) continue;
      entry.owners.delete(owner);
      if (entry.owners.size > 0) continue;
      element.inert = entry.previouslyInert;
      inertEntries.delete(element);
    }
  };
}

/**
 * Isolate a stock dialog whose portal can mount after the opening render.
 * Callback refs observe the actual popup lifetime, unlike an open-state effect
 * that can run before Base UI has attached the portal. The whole portal remains
 * interactive so its backdrop and focus guards are never made inert.
 */
export function useInertDialogPortal<T extends HTMLElement>(
  invokerRef?: RefObject<HTMLElement | null>,
  fallbackInvoker?: HTMLElement | null,
): RefCallback<T> {
  const restoreRef = useRef<(() => void) | null>(null);
  const invokerSnapshotRef = useRef<HTMLElement | null>(null);

  const release = useCallback(() => {
    const restore = restoreRef.current;
    if (!restore) return;
    restoreRef.current = null;
    restore();
    const invoker = invokerSnapshotRef.current;
    invokerSnapshotRef.current = null;
    if (invoker?.isConnected) invoker.focus({ preventScroll: true });
  }, []);

  useEffect(() => release, [release]);

  return useCallback((dialog: T | null) => {
    if (!dialog) {
      release();
      return;
    }
    release();
    invokerSnapshotRef.current = invokerRef?.current ?? fallbackInvoker ??
      (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const portal = dialog.closest<HTMLElement>("[data-base-ui-portal]") ?? dialog;
    restoreRef.current = inertOutside(portal);
  }, [fallbackInvoker, invokerRef, release]);
}

/**
 * Focus a mounted dialog, contain Tab navigation, dismiss on Escape, make the
 * background inert, and return focus to the invoking control on unmount.
 */
export function useDialogFocus<T extends HTMLElement>({
  active,
  onEscape,
  initialFocusRef,
  invokerRef,
  escapeDisabled = false,
}: DialogFocusOptions): RefObject<T | null> {
  const dialogRef = useRef<T>(null);
  const onEscapeRef = useRef(onEscape);
  const escapeDisabledRef = useRef(escapeDisabled);
  onEscapeRef.current = onEscape;
  escapeDisabledRef.current = escapeDisabled;

  useEffect(() => {
    if (!active) return;
    const dialog = dialogRef.current;
    if (!dialog) return;

    const invoker = invokerRef?.current ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const restoreInert = inertOutside(dialog);
    const initialTarget = initialFocusRef?.current ?? tabbablesWithin(dialog)[0] ?? dialog;
    initialTarget.focus({ preventScroll: true });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (!escapeDisabledRef.current) onEscapeRef.current();
        return;
      }
      if (event.key !== "Tab") return;

      const tabbables = tabbablesWithin(dialog);
      if (tabbables.length === 0) {
        event.preventDefault();
        dialog.focus({ preventScroll: true });
        return;
      }

      const first = tabbables[0];
      const last = tabbables[tabbables.length - 1];
      const current = document.activeElement;
      const currentIndex = current instanceof HTMLElement ? tabbables.indexOf(current) : -1;

      if (currentIndex === -1) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && current === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && current === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      restoreInert();
      if (invoker?.isConnected) invoker.focus({ preventScroll: true });
    };
  }, [active, initialFocusRef, invokerRef]);

  return dialogRef;
}
