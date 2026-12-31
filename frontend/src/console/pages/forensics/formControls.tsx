/**
 * Typed inline form controls for the forensics project window: labelled
 * field wrapper, text/number/textarea inputs, select, checkbox, chip list,
 * radio group, and the modal FormBox with submit/cancel. Every numeric,
 * enum, text, and checkbox control lives here so forms compose without
 * ad-hoc styling.
 */
import type { ChangeEvent, JSX, KeyboardEvent, ReactNode } from "react";
import { createContext, useContext, useEffect, useId, useRef, useState } from "react";
import { X } from "lucide-react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox as StockCheckbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field as StockField,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Select as SelectRoot,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

interface FieldContextValue {
  labelId: string;
  hintId: string | undefined;
}

const FieldContext = createContext<FieldContextValue | null>(null);

/* --- typed form primitives -------------------------------------------- */

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }): JSX.Element {
  const id = useId();
  const labelId = `${id}-label`;
  const hintId = hint ? `${id}-hint` : undefined;
  return (
    <FieldContext.Provider value={{ labelId, hintId }}>
      <StockField>
        <FieldLabel id={labelId} className="forensics-field-label text-xs uppercase tracking-wide text-muted-foreground">{label}</FieldLabel>
        {children}
        {hint ? <FieldDescription id={hintId} className="text-xs">{hint}</FieldDescription> : null}
      </StockField>
    </FieldContext.Provider>
  );
}

export function TextInput({
  value,
  onChange,
  placeholder,
  onEnter,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  onEnter?: () => void;
}): JSX.Element {
  const field = useContext(FieldContext);
  return (
    <Input
      type="text"
      value={value}
      placeholder={placeholder}
      aria-labelledby={field?.labelId}
      aria-describedby={field?.hintId}
      onChange={(e: ChangeEvent<HTMLInputElement>) => onChange(e.target.value)}
      onKeyDown={
        onEnter
          ? (e: KeyboardEvent<HTMLInputElement>) => {
              if (e.key === "Enter") {
                e.preventDefault();
                onEnter();
              }
            }
          : undefined
      }
    />
  );
}

export function NumberInput({
  value,
  onChange,
  min,
  max,
}: {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
}): JSX.Element {
  const field = useContext(FieldContext);
  return (
    <Input
      type="number"
      value={value}
      min={min}
      max={max}
      aria-labelledby={field?.labelId}
      aria-describedby={field?.hintId}
      onChange={(e: ChangeEvent<HTMLInputElement>) => {
        const n = Number(e.target.value);
        if (Number.isFinite(n)) onChange(n);
      }}
    />
  );
}

export function TextArea({
  value,
  onChange,
  rows,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  rows?: number;
  placeholder?: string;
}): JSX.Element {
  const field = useContext(FieldContext);
  return (
    <Textarea
      value={value}
      rows={rows ?? 4}
      placeholder={placeholder}
      aria-labelledby={field?.labelId}
      aria-describedby={field?.hintId}
      onChange={(e: ChangeEvent<HTMLTextAreaElement>) => onChange(e.target.value)}
    />
  );
}

export function Select<T extends string>({
  ariaLabel,
  value,
  onChange,
  options,
}: {
  ariaLabel: string;
  value: T | "";
  onChange: (v: T | "") => void;
  options: { value: T | ""; label: string }[];
}): JSX.Element {
  const field = useContext(FieldContext);
  return (
    <SelectRoot<T | "">
      items={options}
      value={value}
      onValueChange={(next) => onChange(next ?? "")}
    >
      <SelectTrigger
        aria-label={ariaLabel}
        aria-describedby={field?.hintId}
        className="w-full"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={String(option.value)} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </SelectRoot>
  );
}

export function Checkbox({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
}): JSX.Element {
  const id = useId();
  return (
    <StockField orientation="horizontal" className="w-fit items-center">
      <StockCheckbox
        id={id}
        aria-label={label}
        checked={checked}
        onCheckedChange={(next) => onChange(next)}
      />
      <FieldLabel htmlFor={id} className="cursor-pointer">{label}</FieldLabel>
    </StockField>
  );
}

/** Space-separated chip input. Backspace on empty removes the last chip. */
export function ChipInput({
  values,
  onChange,
  placeholder,
}: {
  values: string[];
  onChange: (v: string[]) => void;
  placeholder?: string;
}): JSX.Element {
  const [text, setText] = useState("");
  const field = useContext(FieldContext);
  const commit = (raw: string): void => {
    const t = raw.trim();
    if (!t) return;
    if (values.includes(t)) return;
    onChange([...values, t]);
    setText("");
  };
  return (
    <div className="forensics-chip-input flex min-h-9 w-full min-w-0 flex-wrap items-center gap-1 rounded-lg border border-input bg-transparent p-1 transition-colors focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/50 dark:bg-input/30">
      {values.map((value, index) => (
        <Badge key={value + index} variant="secondary" className="h-8 max-w-full gap-0 pl-2 text-xs">
          <span className="min-w-0 overflow-hidden text-ellipsis">{value}</span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="forensics-chip-action ml-1 rounded-full"
            aria-label={`Remove ${value}`}
            onClick={() => onChange(values.filter((_, candidate) => candidate !== index))}
          >
            <X aria-hidden="true" />
          </Button>
        </Badge>
      ))}
      <Input
        type="text"
        className="h-7 min-h-8 min-w-20 flex-1 border-0 bg-transparent px-1 text-[13px] shadow-none focus-visible:border-0 focus-visible:ring-0 dark:bg-transparent"
        value={text}
        placeholder={placeholder}
        aria-label={placeholder ?? "Add chip"}
        aria-describedby={field?.hintId}
        onChange={(e: ChangeEvent<HTMLInputElement>) => setText(e.target.value)}
        onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
          if (e.key === "Enter" || e.key === ",") {
            e.preventDefault();
            commit(text);
          } else if (e.key === "Backspace" && text === "" && values.length) {
            onChange(values.slice(0, -1));
          }
        }}
      />
    </div>
  );
}

/** Radio group across an enum. */
export function Radio<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
}): JSX.Element {
  const id = useId();
  const field = useContext(FieldContext);
  return (
    <RadioGroup
      value={value}
      onValueChange={(next) => onChange(next)}
      aria-labelledby={field?.labelId}
      aria-describedby={field?.hintId}
      className="flex flex-row flex-wrap gap-3"
    >
      {options.map((option) => {
        const optionId = `${id}-${option.value}`;
        return (
          <div key={option.value} className="flex min-h-8 items-center gap-2">
            <RadioGroupItem id={optionId} value={option.value} aria-label={option.label} />
            <Label htmlFor={optionId} className="cursor-pointer">{option.label}</Label>
          </div>
        );
      })}
    </RadioGroup>
  );
}

export function containModalTab(event: KeyboardEvent<HTMLElement>): void {
  if (event.key !== "Tab" || event.defaultPrevented) return;
  const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
    'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
  )).filter((control) =>
    control.tabIndex >= 0
    && control.getAttribute("aria-hidden") !== "true"
    && !control.hasAttribute("data-base-ui-focus-guard")
    && !control.closest("[inert]"),
  );
  const first = controls[0];
  const last = controls[controls.length - 1];
  if (!first || !last) return;
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

export function FormBox({
  title,
  onCancel,
  onSubmit,
  submitLabel,
  submitting,
  error,
  children,
}: {
  title: string;
  onCancel: () => void;
  onSubmit: () => void;
  submitLabel: string;
  submitting?: boolean;
  error?: string | null;
  children: ReactNode;
}): JSX.Element {
  const closeRef = useRef<HTMLButtonElement>(null);
  const continueRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const dismissInvokerRef = useRef<HTMLElement | null>(null);
  const initialSnapshotRef = useRef<string | null>(null);
  const dirtyRef = useRef(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const snapshot = (): string => Array.from(contentRef.current?.querySelectorAll<HTMLElement>(
    'input, textarea, select, [role="combobox"], [role="radio"], [role="checkbox"]',
  ) ?? []).map((control) => {
    if (control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement || control instanceof HTMLSelectElement) {
      const checked = control instanceof HTMLInputElement ? String(control.checked) : "";
      return `${control.tagName}|${control.type}|${control.value}|${checked}`;
    }
    return `${control.getAttribute("aria-label") ?? ""}|${control.textContent ?? ""}|${control.getAttribute("aria-checked") ?? ""}`;
  }).join("\u001e");
  const reconcileDirty = (): void => {
    initialSnapshotRef.current ??= snapshot();
    queueMicrotask(() => {
      dirtyRef.current = snapshot() !== initialSnapshotRef.current;
    });
  };
  useEffect(() => {
    if (contentRef.current) initialSnapshotRef.current ??= snapshot();
  });
  const requestClose = (): boolean => {
    if (submitting || discardOpen) return false;
    if (!dirtyRef.current) {
      onCancel();
      return true;
    }
    dismissInvokerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : closeRef.current;
    setDiscardOpen(true);
    return false;
  };
  // FormBox is conditionally mounted by its caller rather than opened through
  // DialogTrigger, so capture the actual invoking control for Base UI to return
  // to after unmount.
  const invokerRef = useRef<HTMLElement | null>(
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  return (
    <>
    <Dialog
      open
      modal
      disablePointerDismissal={submitting || discardOpen}
      onOpenChange={(open, details) => {
        if (open) return;
        if (!requestClose()) details.cancel();
      }}
    >
      <DialogContent
        ref={contentRef}
        aria-modal="true"
        initialFocus={closeRef}
        finalFocus={invokerRef}
        onKeyDown={containModalTab}
        onFocusCapture={reconcileDirty}
        onInputCapture={reconcileDirty}
        onClickCapture={reconcileDirty}
        showCloseButton={false}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg"
      >
        <DialogHeader className="border-b border-border pb-3 pr-8">
          <DialogTitle>{title}</DialogTitle>
          <DialogClose
            ref={closeRef}
            render={<Button variant="ghost" size="icon" />}
            className="forensics-dialog-close absolute top-2 right-2"
            aria-label={`Close ${title}`}
            disabled={submitting}
          >
            <X aria-hidden="true" />
          </DialogClose>
        </DialogHeader>
        <FieldGroup>{children}</FieldGroup>
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />} disabled={submitting}>
            cancel
          </DialogClose>
          <Button type="button" onClick={onSubmit} disabled={submitting}>
            {submitting ? "submitting…" : submitLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <AlertDialog open={discardOpen} onOpenChange={setDiscardOpen}>
      <AlertDialogContent initialFocus={continueRef} finalFocus={dismissInvokerRef}>
        <AlertDialogHeader>
          <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
          <AlertDialogDescription>Your edits to “{title}” will be lost. Continue editing to keep them, or explicitly discard the changes and close the form.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel ref={continueRef}>Continue editing</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() => {
              setDiscardOpen(false);
              onCancel();
            }}
          >
            Discard changes
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    </>
  );
}
