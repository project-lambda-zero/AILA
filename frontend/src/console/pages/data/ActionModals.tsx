/** The DataPage action modals: the pre-flight collection form (PageAction
 * `fields`) and the one-shot reveal modal (PageAction `reveal`). */

import { useId, useEffect, useRef, useState } from "react";
import type { ChangeEvent, JSX } from "react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

import { StructuredData } from "../../StructuredData";
import { inertOutside } from "../../useDialogFocus";
import { revealEntries } from "./rows";
import type { ActionField, DataRow, PageAction } from "./types";

export interface ActionFormState {
  action: PageAction;
  row: DataRow | null;
}

export interface RevealState {
  action: PageAction;
  payload: unknown;
}

export interface ActionModalsProps {
  actionForm: ActionFormState | null;
  actionVals: Record<string, string>;
  setActionVals: (vals: Record<string, string>) => void;
  actionErr: string | null;
  visibleFields: (a: PageAction) => ActionField[];
  onSubmit: () => void;
  onCancel: () => void;
  actionPending: boolean;
  reveal: RevealState | null;
  onRevealClose: () => void;
}

interface RevealCopyState {
  copied: boolean;
  error: string | null;
}

const COPY_FAILURE = "Copy failed. Select and copy the value manually.";

export function ActionModals(props: ActionModalsProps): JSX.Element {
  const { actionForm, actionVals, setActionVals, actionErr, visibleFields, onSubmit, onCancel, actionPending, reveal, onRevealClose } = props;
  const [copyStates, setCopyStates] = useState<Record<string, RevealCopyState>>({});
  const fieldIdPrefix = useId();
  const actionDialogRef = useRef<HTMLDivElement | null>(null);
  const revealDialogRef = useRef<HTMLDivElement | null>(null);
  const revealCloseRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const dialog = reveal ? revealDialogRef.current : actionForm ? actionDialogRef.current : null;
    if (!dialog) return;
    return inertOutside(dialog);
  }, [actionForm, reveal]);
  const closeReveal = (): void => {
    setCopyStates({});
    onRevealClose();
  };
  const copyReveal = async (field: string, value: string): Promise<void> => {
    setCopyStates((current) => ({
      ...current,
      [field]: { copied: current[field]?.copied ?? false, error: null },
    }));
    if (!navigator.clipboard) {
      setCopyStates((current) => ({
        ...current,
        [field]: { copied: false, error: COPY_FAILURE },
      }));
      return;
    }
    try {
      await navigator.clipboard.writeText(value);
      setCopyStates((current) => ({
        ...current,
        [field]: { copied: true, error: null },
      }));
    } catch {
      setCopyStates((current) => ({
        ...current,
        [field]: { copied: false, error: COPY_FAILURE },
      }));
    }
  };

  return (
    <>
      <Dialog
        open={actionForm !== null}
        disablePointerDismissal={actionPending}
        onOpenChange={(open) => {
          if (!open && !actionPending) onCancel();
        }}
      >
        <DialogContent ref={actionDialogRef} showCloseButton={false} aria-modal="true" aria-busy={actionPending} className="max-h-[calc(100vh-1rem)] max-h-[calc(100dvh-1rem)] overflow-y-auto sm:max-w-lg">
          {actionForm ? (
            <form
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                onSubmit();
              }}
            >
              <DialogHeader>
                <DialogTitle>{actionForm.action.label}</DialogTitle>
              </DialogHeader>
              {visibleFields(actionForm.action).map((field) => {
                const fieldId = `${fieldIdPrefix}-${field.name}`;
                const value = actionVals[field.name] ?? "";
                return (
                  <div key={field.name} className="grid gap-1.5">
                    <Label htmlFor={fieldId}>
                      {field.label}{field.required ? " *" : ""}
                    </Label>
                    {field.type === "textarea" ? (
                      <Textarea
                        id={fieldId}
                        value={value}
                        placeholder={field.placeholder}
                        onChange={(event: ChangeEvent<HTMLTextAreaElement>) => setActionVals({ ...actionVals, [field.name]: event.target.value })}
                      />
                    ) : field.type === "select" ? (
                      <Select
                        items={[{ value: "", label: field.placeholder ?? "select…" }, ...(field.options ?? [])]}
                        value={value}
                        onValueChange={(next: string | null) => setActionVals({ ...actionVals, [field.name]: next ?? "" })}
                      >
                        <SelectTrigger id={fieldId} className="w-full">
                          <SelectValue placeholder={field.placeholder ?? "select…"} />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="">{field.placeholder ?? "select…"}</SelectItem>
                          {(field.options ?? []).map((option) => (
                            <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <Input
                        id={fieldId}
                        type={field.type === "number" ? "number" : "text"}
                        value={value}
                        placeholder={field.type === "tags" ? (field.placeholder ?? "comma or space separated") : field.placeholder}
                        onChange={(event: ChangeEvent<HTMLInputElement>) => setActionVals({ ...actionVals, [field.name]: event.target.value })}
                      />
                    )}
                  </div>
                );
              })}
              {actionErr ? <Alert variant="destructive"><AlertDescription>{actionErr}</AlertDescription></Alert> : null}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={onCancel} disabled={actionPending} title={actionPending ? "The request is still running and cannot be cancelled here." : undefined}>cancel</Button>
                <Button type="submit" disabled={actionPending}>{actionForm.action.label}</Button>
              </DialogFooter>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>
      <Dialog
        open={reveal !== null}
        onOpenChange={(open) => {
          if (!open) closeReveal();
        }}
      >
        <DialogContent
          ref={revealDialogRef}
          showCloseButton={false}
          aria-modal="true"
          initialFocus={revealCloseRef}
          className="max-h-[calc(100vh-1rem)] max-h-[calc(100dvh-1rem)] overflow-y-auto sm:max-w-2xl"
        >
          {reveal ? (
            <>
              <DialogHeader>
                <DialogTitle>{reveal.action.reveal?.title ?? reveal.action.label}</DialogTitle>
                {reveal.action.reveal?.note ? <DialogDescription>{reveal.action.reveal.note}</DialogDescription> : null}
              </DialogHeader>
              {revealEntries(reveal.action, reveal.payload).map(([key, value]) => (
                <div key={key} className="data-action-modal-reveal-entry grid gap-1.5">
                  <span className="text-sm font-medium">{key}</span>
                  <div className="flex min-w-0 items-start gap-2">
                    <div className="min-w-0 flex-1 break-words">
                      <StructuredData label={key} value={value} />
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-label={`copy ${key}`}
                      onClick={() => void copyReveal(key, typeof value === "string" ? value : JSON.stringify(value) ?? "")}
                    >
                      {copyStates[key]?.copied ? "copied" : "copy"}
                    </Button>
                  </div>
                  {copyStates[key]?.error ? (
                    <Alert variant="destructive"><AlertDescription>{copyStates[key].error}</AlertDescription></Alert>
                  ) : null}
                </div>
              ))}
              <DialogFooter>
                <Button ref={revealCloseRef} type="button" onClick={closeReveal}>done</Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
