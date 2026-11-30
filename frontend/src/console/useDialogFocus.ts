import { useEffect, useRef } from "react";
import type { RefObject } from "react";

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

/** Make every sibling outside the dialog's ancestor branch non-interactive. */
export function inertOutside(dialog: HTMLElement): () => void {
  const previous = new Map<HTMLElement, boolean>();
  let branch = dialog;

  while (branch.parentElement) {
    const parent = branch.parentElement;
    for (const sibling of Array.from(parent.children)) {
      if (sibling === branch || !(sibling instanceof HTMLElement)) continue;
      previous.set(sibling, sibling.inert);
      sibling.inert = true;
    }
    if (parent === document.body) break;
    branch = parent;
  }

  return () => {
    for (const [element, wasInert] of previous) element.inert = wasInert;
  };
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
