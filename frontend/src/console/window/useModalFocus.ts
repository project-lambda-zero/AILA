import { useEffect, useRef } from "react";
import type { RefObject } from "react";

const FOCUSABLE = [
  "a[href]",
  "button:not(:disabled)",
  "input:not(:disabled)",
  "select:not(:disabled)",
  "textarea:not(:disabled)",
  "summary",
  "[contenteditable='true']",
  "[contenteditable='plaintext-only']",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

function focusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (element) => element.tabIndex >= 0 && element.getAttribute("aria-hidden") !== "true" && element.getClientRects().length > 0,
  );
}

export function isEditableTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

interface ModalFocusOptions {
  initialFocus?: RefObject<HTMLElement | null>;
  restoreFocus?: boolean;
}

/** Contains Tab order, dismisses on Escape, and restores the invoker. */
export function useModalFocus<T extends HTMLElement>(
  active: boolean,
  onClose?: () => void,
  options: ModalFocusOptions = {},
): RefObject<T | null> {
  const containerRef = useRef<T | null>(null);
  const closeRef = useRef(onClose);
  const initialFocusRef = useRef(options.initialFocus);
  const restoreFocusRef = useRef(options.restoreFocus ?? true);
  closeRef.current = onClose;
  initialFocusRef.current = options.initialFocus;
  restoreFocusRef.current = options.restoreFocus ?? true;

  useEffect(() => {
    if (!active) return undefined;
    const container = containerRef.current;
    if (!container) return undefined;
    const invoker = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    container.setAttribute("data-modal-focus-active", "true");
    const frame = window.requestAnimationFrame(() => {
      const target = initialFocusRef.current?.current ?? focusableElements(container)[0] ?? container;
      target.focus();
    });

    const onKeyDown = (event: KeyboardEvent): void => {
      const activeModals = document.querySelectorAll("[data-modal-focus-active='true']");
      if (activeModals[activeModals.length - 1] !== container) return;
      if (event.key === "Escape" && closeRef.current && !event.defaultPrevented) {
        event.preventDefault();
        event.stopPropagation();
        closeRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusableElements(container);
      if (items.length === 0) {
        event.preventDefault();
        container.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const current = document.activeElement;
      if (!container.contains(current)) {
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
      window.cancelAnimationFrame(frame);
      document.removeEventListener("keydown", onKeyDown);
      container.removeAttribute("data-modal-focus-active");
      if (!restoreFocusRef.current) return;
      const fallback = document.getElementById("console-content");
      const target = invoker?.isConnected ? invoker : fallback;
      target?.focus();
    };
  }, [active]);

  return containerRef;
}
