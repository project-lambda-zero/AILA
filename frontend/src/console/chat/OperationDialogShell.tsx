import { useEffect, useRef, type JSX, type ReactNode, type RefObject } from "react";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";

/** Shared operation dialog with stock modal focus, Escape, and dismissal behavior. */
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
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const focusTargetRef = initialFocusRef ?? closeRef;

  useEffect(() => {
    const timer = setTimeout(() => focusTargetRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [focusTargetRef]);

  return (
    <Dialog
      open
      onOpenChange={(open, details) => {
        if (open) return;
        if (busy) {
          details.cancel();
          return;
        }
        onClose();
      }}
    >
      <DialogContent
        showCloseButton={false}
        initialFocus={initialFocusRef ?? closeRef}
        aria-busy={busy}
        className={`flex min-h-0 max-h-[calc(100vh-1rem)] max-h-[calc(100dvh-1rem)] flex-col gap-0 overflow-hidden p-0 ${wide ? "sm:max-w-4xl" : "sm:max-w-xl"}`}
      >
        <DialogHeader className="flex-row items-center gap-3 border-b bg-muted/50 px-4 py-3 pr-12">
          <DialogTitle className="min-w-0 flex-1 break-words">{title}</DialogTitle>
        </DialogHeader>
        <DialogClose
          ref={closeRef}
          render={(
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="close operation dialog"
              disabled={busy}
              className="absolute top-2 right-2"
            />
          )}
        >
          <X aria-hidden="true" />
        </DialogClose>
        <ScrollArea
          className="min-h-0 flex-1 overflow-hidden [&>[data-slot=scroll-area-viewport]]:max-h-[inherit]"
          style={{ maxHeight: "calc(100dvh - 4rem)" }}
        >
          <div className="min-w-0 p-4">{children}</div>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}
