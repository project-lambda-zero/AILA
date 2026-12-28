import { useEffect, useId, useRef } from "react";
import type { JSX, KeyboardEvent, ReactNode } from "react";

const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

function focusableElements(dialog: HTMLDialogElement): HTMLElement[] {
  return Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((element) => {
    if (element.tabIndex < 0) return false;
    if (element.closest("[hidden]") || element.getAttribute("aria-hidden") === "true") return false;
    if (typeof element.checkVisibility === "function" && !element.checkVisibility()) return false;
    const style = window.getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden";
  });
}

export interface DialogProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  className?: string;
}

/** Native modal dialog with deliberate initial focus and focus restoration. */
export function Dialog({
  title,
  onClose,
  children,
  footer,
  wide = false,
  className,
}: DialogProps): JSX.Element {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const invoker = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    if (!dialog.open) dialog.showModal();
    const requested = dialog.querySelector<HTMLElement>("[data-dialog-initial-focus]");
    const body = dialog.querySelector(".ui-dialog__body");
    const bodyControl = focusableElements(dialog).find((element) => body?.contains(element));
    const initialFocus = requested ?? bodyControl ?? closeRef.current;
    initialFocus?.focus();

    return () => {
      if (invoker?.isConnected) {
        invoker.focus();
        return;
      }
      const successor = document.querySelector<HTMLElement>("main h1, main [data-page-heading], main");
      if (!successor) return;
      if (!successor.hasAttribute("tabindex")) successor.setAttribute("tabindex", "-1");
      successor.focus();
    };
  }, []);

  function trapFocus(event: KeyboardEvent<HTMLDialogElement>): void {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== "Tab") return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const controls = focusableElements(dialog);
    if (controls.length === 0) {
      event.preventDefault();
      closeRef.current?.focus();
      return;
    }
    const first = controls[0];
    const last = controls[controls.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !dialog.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
      event.preventDefault();
      first.focus();
    }
  }

  const classes = ["ui-dialog", wide ? "ui-dialog--wide" : "", className ?? ""].filter(Boolean).join(" ");

  return (
    <dialog
      ref={dialogRef}
      className={classes}
      aria-modal="true"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={onClose}
      onKeyDown={trapFocus}
    >
      <header className="ui-dialog__header">
        <h2 className="ui-dialog__title" id={titleId}>{title}</h2>
        <button ref={closeRef} className="ui-button" type="button" onClick={onClose} aria-label={`Close ${title}`}>
          Close
        </button>
      </header>
      <div className="ui-dialog__body">{children}</div>
      {footer ? <footer className="ui-dialog__footer">{footer}</footer> : null}
    </dialog>
  );
}

export default Dialog;
