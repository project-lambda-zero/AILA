/** Controlled wizard fields built on the existing FieldSpec contract. These
 * are the shared typed, key/value, and chip controls used by guided flows. */

import { useState } from "react";
import type { JSX, KeyboardEvent } from "react";

import { Button } from "@/components/ui/button";
import { FieldDescription } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

import type { FieldSpec } from "../pages/FieldForm";

const wizardControlClass = "min-h-8 w-full min-w-0 rounded-md border-input bg-background px-2.5 py-1.5 text-sm text-foreground";
const wizardLabelClass = "text-xs font-medium leading-5 text-foreground";
const wizardHelpClass = "m-0 max-w-prose text-sm leading-relaxed text-muted-foreground";

export interface KVRow {
  key: string;
  value: string;
}

export function kvRowsToObject(rows: KVRow[]): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const row of rows) {
    const key = row.key.trim();
    if (key) result[key] = row.value;
  }
  return result;
}

export function FieldError({ fieldId, message }: { fieldId: string; message?: string }): JSX.Element | null {
  if (!message) return null;
  return (
    <FieldDescription id={`${fieldId}-error`} className="text-sm text-destructive">
      {message}
    </FieldDescription>
  );
}

export function WizardFieldControl({
  id,
  field,
  value,
  onChange,
  error,
}: {
  id: string;
  field: FieldSpec;
  value: unknown;
  onChange: (value: unknown) => void;
  error?: string;
}): JSX.Element {
  const describedBy = [field.help ? `${id}-help` : "", error ? `${id}-error` : ""].filter(Boolean).join(" ") || undefined;
  const common = {
    id,
    name: field.name,
    required: field.required,
    autoComplete: field.autoComplete,
    "aria-invalid": Boolean(error),
    "aria-describedby": describedBy,
  };

  let control: JSX.Element;
  if (field.type === "checkbox") {
    control = (
      <span className="flex min-h-8 items-center gap-2 text-sm text-foreground">
        <input
          {...common}
          type="checkbox"
          checked={Boolean(value)}
          onChange={(event) => onChange(event.target.checked)}
          className="size-6 accent-accent"
        />
        <span>Enabled</span>
      </span>
    );
  } else if (field.type === "select") {
    control = (
      <select {...common} value={value === undefined || value === null ? "" : String(value)} onChange={(event) => onChange(event.target.value)} className={wizardControlClass}>
        <option value="">Select…</option>
        {(field.options ?? []).map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
    );
  } else if (field.type === "number") {
    control = (
      <Input
        {...common}
        type="number"
        min={field.min}
        max={field.max}
        step={field.step ?? "any"}
        value={value === undefined || value === null ? "" : String(value)}
        placeholder={field.placeholder}
        onChange={(event) => {
          const raw = event.target.value;
          if (raw === "") {
            onChange(undefined);
            return;
          }
          const numberValue = field.step === 1 ? Number.parseInt(raw, 10) : Number(raw);
          onChange(Number.isFinite(numberValue) ? numberValue : raw);
        }}
        className={wizardControlClass}
      />
    );
  } else if (field.type === "textarea") {
    control = (
      <Textarea
        {...common}
        rows={3}
        value={value === undefined || value === null ? "" : String(value)}
        placeholder={field.placeholder}
        onChange={(event) => onChange(event.target.value)}
        className={`${wizardControlClass} min-h-22 resize-y`}
      />
    );
  } else {
    control = (
      <Input
        {...common}
        type={field.type === "password" ? "password" : field.type === "email" ? "email" : "text"}
        value={value === undefined || value === null ? "" : String(value)}
        placeholder={field.placeholder}
        onChange={(event) => onChange(event.target.value)}
        className={wizardControlClass}
      />
    );
  }

  return (
    <div className="flex min-w-0 max-w-full flex-col gap-2">
      <label htmlFor={id} className={wizardLabelClass}>
        {field.label}{field.required ? " (required)" : ""}
      </label>
      {control}
      {field.help ? <FieldDescription id={`${id}-help`} className={wizardHelpClass}>{field.help}</FieldDescription> : null}
      <FieldError fieldId={id} message={error} />
    </div>
  );
}

const removeButtonClass = "min-h-10 min-w-11 self-end rounded-md border border-border bg-transparent px-3 py-1.5 text-sm text-foreground";

export function KeyValueEditor({
  rows,
  onChange,
  idPrefix,
  addLabel = "Add pair",
}: {
  rows: KVRow[];
  onChange: (rows: KVRow[]) => void;
  idPrefix: string;
  addLabel?: string;
}): JSX.Element {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
      {rows.length === 0 ? <span className={wizardHelpClass}>No entries. Add a pair only when the action needs it.</span> : null}
      {rows.map((row, index) => (
        <div key={index} style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", gap: 8, minWidth: 0, padding: 10, border: "1px solid var(--border)", borderRadius: 6 }}>
          <label htmlFor={`${idPrefix}-key-${index}`} className="flex min-w-0 flex-[1_1_180px] flex-col gap-2">
            <span className={wizardLabelClass}>{`Key ${index + 1}`}</span>
            <Input
              id={`${idPrefix}-key-${index}`}
              value={row.key}
              placeholder="Key"
              onChange={(event) => {
                const next = rows.slice();
                next[index] = { ...next[index], key: event.target.value };
                onChange(next);
              }}
              className={wizardControlClass}
            />
          </label>
          <label htmlFor={`${idPrefix}-value-${index}`} className="flex min-w-0 flex-[1_1_180px] flex-col gap-2">
            <span className={wizardLabelClass}>{`Value ${index + 1}`}</span>
            <Input
              id={`${idPrefix}-value-${index}`}
              value={row.value}
              placeholder="Value"
              onChange={(event) => {
                const next = rows.slice();
                next[index] = { ...next[index], value: event.target.value };
                onChange(next);
              }}
              className={wizardControlClass}
            />
          </label>
          <Button type="button" variant="outline" className={removeButtonClass} aria-label={`Remove pair ${index + 1}`} onClick={() => onChange(rows.filter((_, itemIndex) => itemIndex !== index))}>
            Remove
          </Button>
        </div>
      ))}
      <Button type="button" variant="outline" className={`${removeButtonClass} self-start`} onClick={() => onChange([...rows, { key: "", value: "" }])}>
        {addLabel}
      </Button>
    </div>
  );
}

export function ChipInput({
  id,
  label,
  values,
  onChange,
  placeholder,
  help,
  validate,
  externalError,
}: {
  id: string;
  label: string;
  values: string[];
  onChange: (values: string[]) => void;
  placeholder?: string;
  help?: string;
  validate?: (value: string) => string | null;
  externalError?: string;
}): JSX.Element {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);

  const commit = (): void => {
    const candidate = draft.trim();
    if (!candidate) return;
    const validationError = validate?.(candidate) ?? null;
    if (validationError) {
      setError(validationError);
      return;
    }
    onChange([...values, candidate]);
    setDraft("");
    setError(null);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "Enter" || event.key === ",") {
      event.preventDefault();
      commit();
    } else if (event.key === "Backspace" && draft === "" && values.length > 0) {
      onChange(values.slice(0, -1));
    }
  };

  const describedBy = [help ? `${id}-help` : "", error || externalError ? `${id}-error` : ""].filter(Boolean).join(" ") || undefined;
  return (
    <div className="flex min-w-0 max-w-full flex-col gap-2">
      <label htmlFor={id} className={wizardLabelClass}>{label}</label>
      <div className="flex flex-wrap gap-2">
        <Input
          id={id}
          value={draft}
          placeholder={placeholder}
          aria-invalid={Boolean(error || externalError)}
          aria-describedby={describedBy}
          onChange={(event) => {
            setDraft(event.target.value);
            if (error) setError(null);
          }}
          onKeyDown={onKeyDown}
          onBlur={commit}
          className={`${wizardControlClass} min-w-0 flex-[1_1_220px]`}
        />
        <Button type="button" variant="outline" className={removeButtonClass} onClick={commit}>Add</Button>
      </div>
      {help ? <FieldDescription id={`${id}-help`} className={wizardHelpClass}>{help}</FieldDescription> : null}
      <FieldError fieldId={id} message={error ?? externalError} />
      {values.length > 0 ? (
        <ul style={{ display: "flex", flexWrap: "wrap", gap: 8, margin: 0, padding: 0, listStyle: "none" }}>
          {values.map((value, index) => (
            <li key={`${value}-${index}`} style={{ maxWidth: "100%", display: "inline-flex", alignItems: "center", gap: 4, paddingLeft: 10, border: "1px solid var(--border)", borderRadius: 6, background: "var(--muted)", fontSize: 14, overflowWrap: "anywhere" }}>
              <span>{value}</span>
              <button
                type="button"
                aria-label={`Remove ${value}`}
                onClick={() => onChange(values.filter((_, itemIndex) => itemIndex !== index))}
                className="min-h-8 min-w-8 [@media(any-pointer:coarse)]:min-h-11 [@media(any-pointer:coarse)]:min-w-11"
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
