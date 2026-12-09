import { useId, useRef, type JSX, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

import { useDialogFocus } from "../useDialogFocus";

/** Shared operation dialog: native form controls inside the console's existing
 * focus-trapped, background-inert dialog convention. */
export default function OperationDialogShell({
  title,
  children,
  onClose,
  busy = false,
  initialFocusRef,
  wide = false,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  busy?: boolean;
  initialFocusRef?: RefObject<HTMLElement | null>;
  wide?: boolean;
}): JSX.Element {
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useDialogFocus<HTMLDivElement>({
    active: true,
    onEscape: onClose,
    initialFocusRef: initialFocusRef ?? closeRef,
    escapeDisabled: busy,
  });

  return createPortal(
    <div
      className="operation-dialog-scrim"
      onMouseDown={(event) => {
        if (!busy && event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-busy={busy}
        tabIndex={-1}
        className={`operation-dialog${wide ? " operation-dialog--wide" : ""}`}
      >
        <header className="operation-dialog__header">
          <h2 id={titleId}>{title}</h2>
          <button
            ref={closeRef}
            type="button"
            aria-label="close operation dialog"
            className="chat-message__action"
            disabled={busy}
            onClick={onClose}
          >{"\u2715"}</button>
        </header>
        <div className="operation-dialog__body">{children}</div>
      </section>
    </div>,
    document.body,
  );
}
