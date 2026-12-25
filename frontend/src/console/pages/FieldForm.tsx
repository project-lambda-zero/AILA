/**
 * Generic typed create/edit form driven by a per-resource FormSpec.
 *
 * Renders labeled inputs for each field, tracks which fields the operator
 * touched (so PATCH omits untouched keys), serializes only the specced fields
 * into the payload (Pydantic Create/Patch models use `extra="forbid"`, so
 * even one stray key returns 400), and posts via useResourceMutation. On
 * success it invalidates the parent DataPage's query and calls `onDone`.
 *
 * NO raw-JSON textareas. Every field is a typed widget:
 *   text / textarea / password / number / checkbox / select / tags / keyval
 *   json-array-tags / json-object-keyval / steps (playbook step sub-form)
 */
import { useId, useMemo, useState } from "react";
import type { JSX, KeyboardEvent } from "react";
import type { QueryKey } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldTitle } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

import { ApiError } from "../../api/client";
import { useFieldOptions, useResourceMutation } from "../../api/mutations";
import { malwarePlaybookToolName, useMalwarePlaybookTools, type OperationDescriptor } from "../../api/operations";
import { apiErrDetail, asRecord, readNum, readStr } from "../../api/parse";
import type { PageOpenerProps } from "../contract";
import { schemaType, validateOperationArguments } from "../chat/OperationSchemaForm";

export type FieldType =
  | "text"
  | "email"
  | "textarea"
  | "password"
  | "number"
  | "checkbox"
  | "select"
  | "tags"
  | "keyval"
  | "json-array-tags"
  | "json-object-keyval"
  | "steps";

export interface FieldSpec {
  name: string;
  label: string;
  type: FieldType;
  required?: boolean;
  /** Static enum options for `select`. */
  options?: { value: string; label: string }[];
  /** GET a list endpoint and use each row for select options. */
  optionsFrom?: string;
  /** Override the row field used as the option value (defaults to id-like). */
  optionsValueField?: string;
  /** Override the row field used as the option label (defaults to name-like). */
  optionsLabelField?: string;
  placeholder?: string;
  help?: string | ((values: Record<string, unknown>) => string);
  autoComplete?: string;
  /** Initial value for a new resource; existing rows always win in edit mode. */
  defaultValue?: string | number | boolean | null;
  /** Render, validate, and submit this field only for the selected value. */
  visibleWhen?: { field: string; equals: string | number | boolean | null };
  /** Number bounds. */
  min?: number;
  /** When set, the widget type derives from `initial[typeFrom]` (a row field
   * like `value_type`). Maps "int"/"float" -> number, "bool" -> checkbox,
   * anything else -> text. The declared `type` is ignored in that case;
   * serialization stays a string so string-typed bodies (e.g. config PUT)
   * keep working. */
  typeFrom?: string;
  max?: number;
  step?: number;
}

export interface FormSpec {
  /** Modal header. */
  title: string;
  /** Operator guidance shown above the fields. */
  description?: string | (() => string);
  /** Endpoint template; `{id}` is substituted from initial[idField] on PATCH. */
  endpoint: string;
  method: "POST" | "PATCH" | "PUT";
  fields: FieldSpec[];
  /** react-query key to invalidate on success (DataPage overrides this). */
  invalidateKey?: QueryKey;
  /** Row field used to substitute {id} in `endpoint`. Defaults to `id`. */
  idField?: string;
}

interface FieldFormProps {
  spec: FormSpec;
  /** Existing row for edit mode. Populates the form and enables PATCH-diff behavior. */
  initial?: Record<string, unknown> | null;
  onDone?: () => void;
  onCancel?: () => void;
  /** Overrides spec.invalidateKey when DataPage supplies its resolved query key. */
  invalidateKey?: QueryKey;
  onOpenPage?: PageOpenerProps["onOpenPage"];
}

interface PlaybookStep {
  sequence: number;
  tool: string;
  args: Record<string, string>;
  expects: Record<string, string>;
  on_failure: string;
}

type FieldValue =
  | string
  | number
  | boolean
  | string[]
  | Record<string, string>
  | PlaybookStep[]
  | null
  | undefined;

/** Resolve the widget type for a field. When `field.typeFrom` is set, the
 * row's field value picks the widget: int/float -> number, bool -> checkbox,
 * else text. The backend casts config values by the schema type, so the
 * editor must follow the row's `value_type`, not a free-form select. */
function effectiveFieldType(field: FieldSpec, initial: Record<string, unknown> | null | undefined): FieldType {
  if (!field.typeFrom || !initial) return field.type;
  const raw = String(initial[field.typeFrom] ?? "");
  if (raw === "int" || raw === "float") return "number";
  if (raw === "bool") return "checkbox";
  return "text";
}

// ---------- helpers ---------------------------------------------------------

/** Convert a stored raw value (from `initial`) into the widget's working form. */
function toWidgetValue(field: FieldSpec, raw: unknown, initial: Record<string, unknown> | null | undefined = null): FieldValue {
  const type = effectiveFieldType(field, initial);
  switch (type) {
    case "text":
    case "email":
    case "textarea":
    case "password":
    case "select":
      if (raw === null || raw === undefined) return "";
      return String(raw);
    case "number":
      if (raw === null || raw === undefined || raw === "") return "";
      return typeof raw === "number" ? raw : String(raw);
    case "checkbox":
      // A typeFrom bool config stores its value as a STRING ("true"/"false",
      // and Python's str(False) yields "False"), so Boolean(raw) would be
      // truthy for the literal string "false". Parse the string form the way
      // the backend's _cast_value does; fall back to Boolean for real values.
      if (typeof raw === "boolean") return raw;
      if (typeof raw === "string") {
        return ["true", "1", "yes", "on"].includes(raw.trim().toLowerCase());
      }
      return Boolean(raw);
    case "tags":
      if (Array.isArray(raw)) return raw.map((v) => String(v));
      return [];
    case "keyval": {
      const rec = asRecord(raw);
      if (!rec) return {};
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(rec)) {
        out[k] = typeof v === "string" ? v : JSON.stringify(v);
      }
      return out;
    }
    case "json-array-tags": {
      if (typeof raw === "string" && raw.length) {
        try {
          const parsed: unknown = JSON.parse(raw);
          if (Array.isArray(parsed)) return parsed.map((v) => String(v));
        } catch {
          /* fall through */
        }
      }
      if (Array.isArray(raw)) return raw.map((v) => String(v));
      return [];
    }
    case "json-object-keyval": {
      if (typeof raw === "string" && raw.length) {
        try {
          const rec = asRecord(JSON.parse(raw));
          if (rec) {
            const out: Record<string, string> = {};
            for (const [k, v] of Object.entries(rec)) {
              out[k] = typeof v === "string" ? v : JSON.stringify(v);
            }
            return out;
          }
        } catch {
          /* fall through */
        }
      }
      return {};
    }
    case "steps": {
      if (!Array.isArray(raw)) return [];
      return raw.map((s, i) => {
        const row = asRecord(s) ?? {};
        const args: Record<string, string> = {};
        const argsRec = asRecord(row["args"]);
        if (argsRec) {
          for (const [k, v] of Object.entries(argsRec)) {
            args[k] = typeof v === "string" ? v : JSON.stringify(v);
          }
        }
        const expects: Record<string, string> = {};
        const expectsRec = asRecord(row["expects"]);
        if (expectsRec) {
          for (const [k, v] of Object.entries(expectsRec)) {
            expects[k] = typeof v === "string" ? v : JSON.stringify(v);
          }
        }
        return {
          sequence: readNum(row, "sequence") ?? i,
          tool: readStr(row, "tool") ?? "",
          args,
          expects,
          on_failure: readStr(row, "on_failure") ?? "continue",
        };
      });
    }
    default:
      return null;
  }
}

/** Turn a widget value into what we send to the server, or null when the
 * value is empty and the field is not required (so `extra=forbid` + server
 * defaults hold). */
function serializeField(field: FieldSpec, value: FieldValue, initial: Record<string, unknown> | null | undefined = null): unknown {
  const type = effectiveFieldType(field, initial);
  switch (type) {
    case "text":
    case "email":
    case "textarea":
    case "password": {
      const s = typeof value === "string" ? value : "";
      if (!s.length) return field.required ? "" : undefined;
      return s;
    }
    case "select": {
      const s = typeof value === "string" ? value : "";
      if (!s.length) return field.required ? "" : undefined;
      return s;
    }
    case "number": {
      if (value === "" || value === null || value === undefined) return undefined;
      const n = typeof value === "number" ? value : Number(value);
      if (Number.isNaN(n)) return undefined;
      // typeFrom fields (config values) send a STRING body: the config PUT
      // contract is `value: str` and the backend casts by schema type.
      if (field.typeFrom) return String(n);
      return n;
    }
    case "checkbox":
      // typeFrom bool config values go out as "true"/"false" strings, which
      // the backend's _cast_value accepts for the bool schema type.
      return field.typeFrom ? (Boolean(value) ? "true" : "false") : Boolean(value);
    case "tags": {
      const arr = Array.isArray(value) ? value : [];
      if (!arr.length && !field.required) return undefined;
      return arr;
    }
    case "keyval": {
      const obj = (asRecord(value) ?? {}) as Record<string, string>;
      const trimmed: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(obj)) {
        if (k.length === 0) continue;
        // Try to coerce JSON literal / number / bool so payloads stay typed.
        trimmed[k] = coerceScalar(v);
      }
      if (Object.keys(trimmed).length === 0 && !field.required) return undefined;
      return trimmed;
    }
    case "json-array-tags": {
      const arr = Array.isArray(value) ? value : [];
      if (!arr.length && !field.required) return undefined;
      return JSON.stringify(arr);
    }
    case "json-object-keyval": {
      const obj = (asRecord(value) ?? {}) as Record<string, string>;
      const trimmed: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(obj)) {
        if (k.length === 0) continue;
        trimmed[k] = coerceScalar(v);
      }
      if (Object.keys(trimmed).length === 0 && !field.required) return undefined;
      return JSON.stringify(trimmed);
    }
    case "steps": {
      const list = Array.isArray(value) ? (value as PlaybookStep[]) : [];
      if (!list.length) return field.required ? [] : undefined;
      return list.map((s, idx) => {
        const args: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(s.args ?? {})) {
          if (k.length === 0) continue;
          args[k] = coerceScalar(v);
        }
        const expects: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(s.expects ?? {})) {
          if (k.length === 0) continue;
          expects[k] = coerceScalar(v);
        }
        return {
          sequence: typeof s.sequence === "number" ? s.sequence : idx,
          tool: s.tool,
          args,
          expects,
          on_failure: s.on_failure || "continue",
        };
      });
    }
    default:
      return undefined;
  }
}

/** Best-effort typed coercion for keyval / step-args entries. `"true"` ->
 * boolean, `"42"` -> number, otherwise the original string. Anything that
 * looks like a JSON object/array is parsed. */
function coerceScalar(v: string): unknown {
  if (v === "") return "";
  if (v === "true") return true;
  if (v === "false") return false;
  if (v === "null") return null;
  const trimmed = v.trim();
  if (/^-?\d+$/.test(trimmed)) return Number.parseInt(trimmed, 10);
  if (/^-?\d+\.\d+$/.test(trimmed)) return Number.parseFloat(trimmed);
  if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
    try {
      return JSON.parse(trimmed);
    } catch {
      /* fall through */
    }
  }
  return v;
}

function validatePlaybookSteps(value: FieldValue, operations: OperationDescriptor[] | undefined): string[][] {
  const steps = Array.isArray(value) ? value as PlaybookStep[] : [];
  return steps.map((step, index) => {
    const prefix = `step ${index + 1}`;
    if (!step.tool) return [`${prefix}: tool is required.`];
    const descriptor = operations?.find((candidate) => malwarePlaybookToolName(candidate) === step.tool);
    if (!descriptor) return [`${prefix}: choose a registered rea or reverser_belt tool.`];
    const args: Record<string, unknown> = {};
    for (const [key, raw] of Object.entries(step.args)) {
      if (key) args[key] = coerceScalar(raw);
    }
    return validateOperationArguments(descriptor.input_schema, args).map((error) => `${prefix}: ${error}`);
  });
}

// ---------- widgets ---------------------------------------------------------

const controlClass = "h-8 min-h-8 rounded-md border-input bg-background font-mono text-[13px] font-normal normal-case tracking-normal text-foreground";
const fieldLabelClass = "w-full font-mono text-xs font-normal uppercase tracking-wider text-muted-foreground";
const fieldHelpClass = "font-mono text-xs font-normal normal-case tracking-normal text-muted-foreground";

/** Chip / tag input. Empty string, Enter, comma, or blur commits the chip. */
function TagInput({
  id,
  value,
  onChange,
  placeholder,
  required = false,
  describedBy,
}: {
  id: string;
  value: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  required?: boolean;
  describedBy?: string;
}): JSX.Element {
  const [draft, setDraft] = useState("");
  const commit = () => {
    const t = draft.trim();
    if (!t) return;
    onChange([...value, t]);
    setDraft("");
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === "," || e.key === "Tab") {
      if (draft.trim()) {
        e.preventDefault();
        commit();
      }
    } else if (e.key === "Backspace" && !draft && value.length) {
      onChange(value.slice(0, -1));
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-1 rounded-md border border-input bg-background p-1.5">
      {value.map((v, i) => (
        <Badge key={v + i} variant="secondary" className="h-7 gap-1 rounded-md px-1.5 font-mono text-xs font-normal">
          <span>{v}</span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={() => onChange(value.filter((_, j) => j !== i))}
            aria-label={`remove ${v}`}
          >
            <X aria-hidden="true" />
          </Button>
        </Badge>
      ))}
      <Input
        id={id}
        className="h-7 min-h-7 min-w-20 flex-1 border-0 bg-transparent px-1 font-mono text-[13px] shadow-none focus-visible:ring-0"
        value={draft}
        aria-required={required || undefined}
        aria-describedby={describedBy}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={onKey}
        onBlur={commit}
        placeholder={placeholder ?? "add…"}
      />
    </div>
  );
}

function KeyValRows({
  value,
  onChange,
}: {
  value: Record<string, string>;
  onChange: (next: Record<string, string>) => void;
}): JSX.Element {
  const rows = Object.entries(value);
  const setRow = (idx: number, key: string, val: string) => {
    const next: Record<string, string> = {};
    rows.forEach(([k, v], i) => {
      if (i === idx) {
        if (key.length > 0) next[key] = val;
      } else {
        next[k] = v;
      }
    });
    onChange(next);
  };
  const remove = (idx: number) => {
    const next: Record<string, string> = {};
    rows.forEach(([k, v], i) => {
      if (i !== idx) next[k] = v;
    });
    onChange(next);
  };
  const add = () => {
    // Reserve a fresh key slot -- the operator types over the empty key.
    let base = "key";
    let n = 1;
    while (base in value) {
      n += 1;
      base = `key${n}`;
    }
    onChange({ ...value, [base]: "" });
  };
  return (
    <div className="flex flex-col items-start gap-1.5 rounded-md border border-border bg-muted/20 p-1.5">
      {rows.length === 0 ? <p className="m-0 p-0.5 font-mono text-xs text-muted-foreground">no entries</p> : null}
      {rows.map(([k, v], i) => (
        <div key={i} className="grid w-full grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] gap-1.5">
          <Input
            aria-label={`key ${i + 1}`}
            className={controlClass}
            value={k}
            placeholder="key"
            onChange={(e) => setRow(i, e.target.value, v)}
          />
          <Input
            aria-label={`value ${i + 1}`}
            className={controlClass}
            value={v}
            placeholder="value"
            onChange={(e) => setRow(i, k, e.target.value)}
          />
          <Button type="button" variant="outline" size="sm" className="font-mono text-xs uppercase" onClick={() => remove(i)}>remove</Button>
        </div>
      ))}
      <Button type="button" variant="outline" size="sm" className="font-mono text-xs uppercase" onClick={add} aria-label="+ entry">
        <Plus aria-hidden="true" /> entry
      </Button>
    </div>
  );
}

function StepsEditor({
  value,
  onChange,
  operations,
  errorsByStep,
  catalogLoading,
  catalogError,
  onRetryCatalog,
}: {
  value: PlaybookStep[];
  onChange: (next: PlaybookStep[]) => void;
  operations: OperationDescriptor[] | undefined;
  errorsByStep: string[][];
  catalogLoading: boolean;
  catalogError: unknown;
  onRetryCatalog: () => void;
}): JSX.Element {
  const idBase = useId();
  const setStep = (idx: number, patch: Partial<PlaybookStep>) => {
    onChange(value.map((s, i) => (i === idx ? { ...s, ...patch } : s)));
  };
  const remove = (idx: number) => {
    onChange(value.filter((_, i) => i !== idx).map((s, i) => ({ ...s, sequence: i })));
  };
  const add = () => {
    onChange([
      ...value,
      { sequence: value.length, tool: "", args: {}, expects: {}, on_failure: "continue" },
    ]);
  };
  const options = (operations ?? []).flatMap((descriptor) => {
    const tool = malwarePlaybookToolName(descriptor);
    return tool ? [{ value: tool, label: tool }] : [];
  });
  return (
    <div className="flex flex-col items-start gap-2">
      {catalogError ? (
        <Alert variant="destructive" className="w-full">
          <AlertTitle>Could not load the RE tool catalog</AlertTitle>
          <AlertDescription>{apiErrDetail(catalogError)}</AlertDescription>
          <Button type="button" variant="outline" size="sm" onClick={onRetryCatalog}>Retry tool catalog</Button>
        </Alert>
      ) : null}
      {!catalogLoading && !catalogError && operations?.length === 0 ? (
        <Alert className="w-full"><AlertDescription>No registered rea or reverser_belt tools are available. Check MCP health and retry.</AlertDescription></Alert>
      ) : null}
      {value.length === 0 ? <p className="m-0 p-0.5 font-mono text-xs text-muted-foreground">no steps yet -- add at least one.</p> : null}
      {value.map((step, i) => {
        const toolId = `${idBase}-tool-${i}`;
        const failureId = `${idBase}-failure-${i}`;
        const descriptor = operations?.find((candidate) => malwarePlaybookToolName(candidate) === step.tool);
        const requiredArgs = descriptor?.input_schema.required ?? [];
        const argumentFields = Object.entries(descriptor?.input_schema.properties ?? {});
        return (
          <FieldGroup key={i} className="w-full gap-2 rounded-md border border-border bg-muted/20 p-2.5">
            <div className="flex items-center gap-2 font-mono text-xs uppercase tracking-wider text-muted-foreground">
              <span>step {i + 1}</span>
              <span className="flex-1" />
              <Button type="button" variant="outline" size="sm" className="font-mono text-xs uppercase" onClick={() => remove(i)}>remove step</Button>
            </div>
            <Field>
              <FieldLabel htmlFor={toolId} className={fieldLabelClass}>tool · registered catalog</FieldLabel>
              <ChoiceSelect
                id={toolId}
                label={`step ${i + 1} tool`}
                value={descriptor ? step.tool : ""}
                options={options}
                loading={catalogLoading}
                emptyLabel={catalogLoading ? "loading registered tools…" : "select a rea/reverser_belt tool"}
                onChange={(next) => setStep(i, { tool: next, args: next === step.tool ? step.args : {} })}
              />
              {step.tool && !descriptor && !catalogLoading ? <FieldDescription className="text-destructive">Current value {step.tool} is not in the registered catalog; choose a replacement.</FieldDescription> : null}
              {descriptor ? <FieldDescription>{descriptor.summary || descriptor.description}</FieldDescription> : null}
              {argumentFields.length ? (
                <FieldDescription>
                  Declared arguments: {argumentFields.map(([name, schema]) => `${name} (${schemaType(schema) ?? "value"}${requiredArgs.includes(name) ? ", required" : ""})`).join("; ")}.
                </FieldDescription>
              ) : descriptor ? <FieldDescription>This tool declares no named arguments.</FieldDescription> : null}
            </Field>
            <Field>
              <FieldTitle className={fieldLabelClass}>args</FieldTitle>
              <KeyValRows value={step.args} onChange={(next) => setStep(i, { args: next })} />
              {errorsByStep[i]?.length ? (
                <Alert variant="destructive" className="w-full">
                  <AlertTitle>Step {i + 1} arguments invalid</AlertTitle>
                  <AlertDescription><ul className="ml-4 list-disc">{errorsByStep[i].map((error) => <li key={error}>{error}</li>)}</ul></AlertDescription>
                </Alert>
              ) : null}
            </Field>
            <Field>
              <FieldTitle className={fieldLabelClass}>expects (optional)</FieldTitle>
              <KeyValRows value={step.expects} onChange={(next) => setStep(i, { expects: next })} />
            </Field>
            <Field>
              <FieldLabel htmlFor={failureId} className={fieldLabelClass}>on failure</FieldLabel>
              <ChoiceSelect
                id={failureId}
                label="on failure"
                value={step.on_failure}
                options={[{ value: "continue", label: "continue" }, { value: "abort", label: "abort" }]}
                onChange={(next) => setStep(i, { on_failure: next })}
              />
            </Field>
          </FieldGroup>
        );
      })}
      <Button type="button" variant="outline" size="sm" className="font-mono text-xs uppercase" onClick={add} aria-label="+ step" disabled={catalogLoading || Boolean(catalogError) || options.length === 0}>
        <Plus aria-hidden="true" /> step
      </Button>
    </div>
  );
}

function ChoiceSelect({
  id,
  label,
  value,
  options,
  onChange,
  emptyLabel,
  loading = false,
  required = false,
  describedBy,
}: {
  id: string;
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
  emptyLabel?: string;
  loading?: boolean;
  required?: boolean;
  describedBy?: string;
}): JSX.Element {
  const items = emptyLabel === undefined ? options : [{ value: null, label: emptyLabel }, ...options];
  return (
    <Select
      items={items}
      value={value || null}
      disabled={loading}
      onValueChange={(next) => onChange(next === null ? "" : String(next))}
    >
      <SelectTrigger
        id={id}
        aria-label={label}
        aria-required={required || undefined}
        aria-describedby={describedBy}
        className={`${controlClass} w-full justify-between`}
      >
        <SelectValue placeholder={emptyLabel} />
      </SelectTrigger>
      <SelectContent className="font-mono text-[13px] text-popover-foreground opacity-100">
        {emptyLabel !== undefined ? <SelectItem value={null} disabled={loading}><span className="text-popover-foreground opacity-100">{emptyLabel}</span></SelectItem> : null}
        {options.map((option) => <SelectItem key={option.value} value={option.value}><span className="text-popover-foreground opacity-100">{option.label}</span></SelectItem>)}
      </SelectContent>
    </Select>
  );
}

const OPTION_GUIDANCE: Record<string, { text: string; action: string; module: string; section: string }> = {
  "/malware/workspaces": { text: "No workspaces exist. Create a workspace first.", action: "Open workspaces", module: "malware", section: "workspaces" },
  "/malware/targets": { text: "No targets are registered. Create a target first.", action: "Create target", module: "malware", section: "new-target" },
  "/vr/workspaces": { text: "No workspaces exist. Create a workspace first.", action: "Open workspaces", module: "vr", section: "workspaces" },
  "/vr/targets": { text: "No targets are registered. Create a target first.", action: "Create target", module: "vr", section: "new-target" },
  "/systems": { text: "No analysis workstations are registered. Register a system first.", action: "Open system registry", module: "admin", section: "systems" },
};

function SelectField({
  id,
  field,
  value,
  onChange,
  describedBy,
  onOpenPage,
}: {
  id: string;
  field: FieldSpec;
  value: string;
  onChange: (v: string) => void;
  describedBy?: string;
  onOpenPage?: PageOpenerProps["onOpenPage"];
}): JSX.Element {
  const opts = useFieldOptions({
    endpoint: field.optionsFrom,
    valueField: field.optionsValueField,
    labelField: field.optionsLabelField,
  });
  const combined: { value: string; label: string }[] = [];
  if (field.options) combined.push(...field.options);
  if (opts.data) combined.push(...opts.data);
  const loading = Boolean(field.optionsFrom) && opts.isLoading;
  const guidance = field.optionsFrom ? OPTION_GUIDANCE[field.optionsFrom] : undefined;
  return (
    <>
      <ChoiceSelect
        id={id}
        label={field.label}
        value={value}
        options={combined}
        onChange={onChange}
        loading={loading}
        required={field.required}
        describedBy={describedBy}
        emptyLabel={loading ? "loading…" : field.required ? "select…" : "(none)"}
      />
      {opts.isError ? (
        <Alert variant="destructive">
          <AlertTitle>Could not load {field.label} options</AlertTitle>
          <AlertDescription>{apiErrDetail(opts.error)}</AlertDescription>
          <Button type="button" variant="outline" size="sm" onClick={() => void opts.refetch()}>Retry {field.label}</Button>
        </Alert>
      ) : null}
      {!loading && !opts.isError && field.optionsFrom && opts.data?.length === 0 ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>{guidance?.text ?? "The endpoint returned no available options."}</span>
          {guidance && onOpenPage ? <Button type="button" variant="outline" size="xs" onClick={() => onOpenPage(guidance.module, guidance.section, guidance.action)}>{guidance.action}</Button> : null}
        </div>
      ) : null}
    </>
  );
}

// ---------- component -------------------------------------------------------

export default function FieldForm({
  spec,
  initial,
  onDone,
  onCancel,
  invalidateKey,
  onOpenPage,
}: FieldFormProps): JSX.Element {
  const idBase = useId();
  const editMode = spec.method === "PATCH" || spec.method === "PUT";
  // Seed working state from initial. For POST, initial is null and every
  // field starts empty.
  const [state, setState] = useState<Record<string, FieldValue>>(() => {
    const out: Record<string, FieldValue> = {};
    for (const f of spec.fields) {
      out[f.name] = toWidgetValue(f, initial ? initial[f.name] : f.defaultValue, initial);
    }
    return out;
  });
  // Track which fields the operator changed so PATCH sends only those.
  const [touched, setTouched] = useState<Set<string>>(new Set());

  const idField = spec.idField ?? "id";
  const endpoint = useMemo(() => {
    // Substitute {id} from initial[idField], plus any other {name} placeholder
    // from initial[name] directly (used e.g. by /config/{namespace}/{key}).
    return spec.endpoint.replace(/{([a-zA-Z0-9_]+)}/g, (_m, name: string): string => {
      const source = name === "id" ? initial?.[idField] : initial?.[name];
      return encodeURIComponent(source === undefined || source === null ? "" : String(source));
    });
  }, [spec.endpoint, initial, idField]);

  const mutation = useResourceMutation({
    endpoint,
    method: spec.method,
    invalidateKey: invalidateKey ?? spec.invalidateKey,
  });
  const stepsField = spec.fields.find((field) => field.type === "steps");
  const toolCatalog = useMalwarePlaybookTools(Boolean(stepsField));
  const stepErrors = useMemo(
    () => stepsField ? validatePlaybookSteps(state[stepsField.name], toolCatalog.data) : [],
    [state, stepsField, toolCatalog.data],
  );

  const setField = (name: string, value: FieldValue) => {
    setState((cur) => ({ ...cur, [name]: value }));
    setTouched((cur) => {
      if (cur.has(name)) return cur;
      const next = new Set(cur);
      next.add(name);
      return next;
    });
  };

  const currentValidationErrors: string[] = [];
  for (const f of spec.fields) {
    if (!f.required || (f.visibleWhen && state[f.visibleWhen.field] !== f.visibleWhen.equals)) continue;
    const v = state[f.name];
    if (v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0)) {
      currentValidationErrors.push(`${f.label} is required.`);
    }
  }
  currentValidationErrors.push(...stepErrors.flat());
  if (stepsField && toolCatalog.isError) currentValidationErrors.push("steps: tool catalog is unavailable; retry it before saving.");

  const submit = () => {
    if (currentValidationErrors.length > 0 || (stepsField && !toolCatalog.data)) {
      mutation.reset();
      return;
    }
    const payload: Record<string, unknown> = {};
    for (const f of spec.fields) {
      if (f.visibleWhen && state[f.visibleWhen.field] !== f.visibleWhen.equals) continue;
      // In PATCH mode, skip fields the operator didn't touch so we don't
      // wipe server-side values with defaults.
      if (editMode && !touched.has(f.name)) continue;
      const serialized = serializeField(f, state[f.name], initial);
      if (serialized === undefined) continue;
      payload[f.name] = serialized;
    }
    mutation.mutate(payload, {
      onSuccess: () => onDone?.(),
    });
  };

  const errMessages = [...currentValidationErrors];
  if (mutation.error) {
    errMessages.push(mutation.error instanceof ApiError
      ? `${mutation.error.status}: ${mutation.error.message}`
      : mutation.error.message);
  }
  const description = typeof spec.description === "function" ? spec.description() : spec.description;

  return (
    <form
      noValidate
      data-pending={mutation.isPending ? "true" : "false"}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      className="flex max-h-full min-h-0 flex-col rounded-lg border border-border bg-card text-card-foreground shadow-lg"
    >
      <header className="flex shrink-0 items-center gap-2.5 border-b border-border bg-muted/40 px-3.5 py-2.5 font-mono text-xs uppercase tracking-widest text-card-foreground">
        <span aria-hidden="true" className="size-2 rounded-sm bg-primary shadow-[0_0_6px_var(--primary)]" />
        <span>{spec.title}</span>
        <span className="flex-1" />
        <Button type="button" variant="ghost" size="icon-sm" onClick={onCancel} aria-label="close">
          <X aria-hidden="true" />
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto px-4 py-4">
        {description ? <FieldDescription className="mb-3.5">{description}</FieldDescription> : null}
        <FieldGroup className="gap-3.5">
          {spec.fields.map((f) => {
            if (f.visibleWhen && state[f.visibleWhen.field] !== f.visibleWhen.equals) return null;
            const v = state[f.name];
            const key = f.name;
            const type = effectiveFieldType(f, initial);
            const inputId = `${idBase}-${key}`;
            const helpId = `${inputId}-help`;
            const labelContent = <>{f.label}{f.required ? <span aria-hidden="true"> *</span> : null}</>;
            const helpText = typeof f.help === "function" ? f.help(state) : f.help;
            const helpContent = helpText ? <FieldDescription id={helpId} className={fieldHelpClass}>{helpText}</FieldDescription> : null;
            const describedBy = helpText ? helpId : undefined;
            switch (type) {
              case "text":
              case "email":
              case "password":
                return (
                  <Field key={key}>
                    <FieldLabel htmlFor={inputId} className={fieldLabelClass}>{labelContent}</FieldLabel>
                    <Input
                      id={inputId}
                      type={type}
                      className={controlClass}
                      value={typeof v === "string" ? v : ""}
                      placeholder={f.placeholder}
                      autoComplete={f.autoComplete}
                      required={f.required}
                      aria-describedby={describedBy}
                      onChange={(e) => setField(key, e.target.value)}
                    />
                    {helpContent}
                  </Field>
                );
              case "textarea":
                return (
                  <Field key={key}>
                    <FieldLabel htmlFor={inputId} className={fieldLabelClass}>{labelContent}</FieldLabel>
                    <Textarea
                      id={inputId}
                      className="min-h-20 resize-y rounded-md border-input bg-background font-mono text-[13px] font-normal normal-case tracking-normal text-foreground"
                      value={typeof v === "string" ? v : ""}
                      placeholder={f.placeholder}
                      required={f.required}
                      aria-describedby={describedBy}
                      onChange={(e) => setField(key, e.target.value)}
                    />
                    {helpContent}
                  </Field>
                );
              case "number":
                return (
                  <Field key={key}>
                    <FieldLabel htmlFor={inputId} className={fieldLabelClass}>{labelContent}</FieldLabel>
                    <Input
                      id={inputId}
                      type="number"
                      className={controlClass}
                      value={v === undefined || v === null ? "" : String(v)}
                      placeholder={f.placeholder}
                      min={f.min}
                      max={f.max}
                      step={f.step ?? (f.typeFrom && String(initial?.[f.typeFrom] ?? "") === "float" ? "any" : 1)}
                      required={f.required}
                      aria-describedby={describedBy}
                      onChange={(e) => setField(key, e.target.value === "" ? "" : Number(e.target.value))}
                    />
                    {helpContent}
                  </Field>
                );
              case "checkbox":
                return (
                  <Field key={key} orientation="horizontal" className="items-center">
                    <Checkbox
                      id={inputId}
                      checked={Boolean(v)}
                      required={f.required}
                      aria-describedby={describedBy}
                      onCheckedChange={(checked) => setField(key, checked)}
                    />
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <FieldLabel htmlFor={inputId} className="font-mono text-[13px] font-normal text-foreground">{f.label}</FieldLabel>
                      {helpContent}
                    </div>
                  </Field>
                );
              case "select":
                return (
                  <Field key={key}>
                    <FieldLabel htmlFor={inputId} className={fieldLabelClass}>{labelContent}</FieldLabel>
                    <SelectField
                      id={inputId}
                      field={f}
                      value={typeof v === "string" ? v : ""}
                      onChange={(val) => setField(key, val)}
                      describedBy={describedBy}
                      onOpenPage={onOpenPage}
                    />
                    {helpContent}
                  </Field>
                );
              case "tags":
              case "json-array-tags":
                return (
                  <Field key={key}>
                    <FieldLabel htmlFor={inputId} className={fieldLabelClass}>{labelContent}</FieldLabel>
                    <TagInput
                      id={inputId}
                      value={Array.isArray(v) ? (v as string[]) : []}
                      onChange={(next) => setField(key, next)}
                      placeholder={f.placeholder}
                      required={f.required}
                      describedBy={describedBy}
                    />
                    {helpContent}
                  </Field>
                );
              case "keyval":
              case "json-object-keyval":
                return (
                  <Field key={key} aria-labelledby={`${inputId}-label`} aria-describedby={describedBy} aria-required={f.required || undefined}>
                    <FieldTitle id={`${inputId}-label`} className={fieldLabelClass}>{labelContent}</FieldTitle>
                    <KeyValRows
                      value={(asRecord(v) ?? {}) as Record<string, string>}
                      onChange={(next) => setField(key, next)}
                    />
                    {helpContent}
                  </Field>
                );
              case "steps":
                return (
                  <Field key={key} aria-labelledby={`${inputId}-label`} aria-describedby={describedBy} aria-required={f.required || undefined}>
                    <FieldTitle id={`${inputId}-label`} className={fieldLabelClass}>{labelContent}</FieldTitle>
                    <StepsEditor
                      value={Array.isArray(v) ? (v as PlaybookStep[]) : []}
                      onChange={(next) => setField(key, next)}
                      operations={toolCatalog.data}
                      errorsByStep={stepErrors}
                      catalogLoading={toolCatalog.isLoading}
                      catalogError={toolCatalog.error}
                      onRetryCatalog={() => void toolCatalog.refetch()}
                    />
                    {helpContent}
                  </Field>
                );
              default:
                return null;
            }
          })}
          {errMessages.length ? (
            <Alert variant="destructive" aria-atomic="true" className="font-mono text-xs">
              <AlertDescription className="whitespace-pre-wrap text-destructive">
                <ul className="ml-4 list-disc">{errMessages.map((message) => <li key={message}>{message}</li>)}</ul>
              </AlertDescription>
            </Alert>
          ) : null}
        </FieldGroup>
      </div>
      <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-border bg-muted/40 px-3.5 py-2.5">
        <Button type="button" variant="outline" className="font-mono text-xs uppercase" onClick={onCancel} disabled={mutation.isPending}>
          cancel
        </Button>
        <Button type="submit" className="font-mono text-xs uppercase" disabled={mutation.isPending || currentValidationErrors.length > 0 || Boolean(stepsField && !toolCatalog.data)}>
          {mutation.isPending ? "submitting…" : editMode ? "save" : "create"}
        </Button>
      </footer>
    </form>
  );
}
