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
import type { ChangeEvent, JSX, KeyboardEvent } from "react";
import type { QueryKey } from "@tanstack/react-query";

import { ApiError } from "../../api/client";
import { useFieldOptions, useResourceMutation } from "../../api/mutations";
import { asRecord, readNum, readStr } from "../../api/parse";
import { css } from "../css";

export type FieldType =
  | "text"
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
  help?: string;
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

// ---------- styling ---------------------------------------------------------

const label = css(
  "display:flex;flex-direction:column;gap:var(--space-1,4px);min-width:0;font-family:var(--font-sans);font-size:var(--text-body,14px);line-height:var(--line-height-body,1.5);color:var(--text-muted);",
);
const help = css(
  "font-family:var(--font-sans);font-size:var(--text-meta,12px);line-height:var(--line-height-body,1.5);color:var(--text-faint);",
);
const inputStyle = css(
  "width:100%;min-width:0;min-height:40px;background:var(--surface-sunk);border:1px solid var(--border);border-radius:2px;color:var(--text-primary);font-family:var(--font-sans);font-size:var(--text-body,14px);line-height:var(--line-height-body,1.5);padding:var(--space-2,8px) var(--space-3,12px);text-transform:none;outline:none;",
);
const textareaStyle = css(
  "width:100%;min-width:0;background:var(--surface-sunk);border:1px solid var(--border);border-radius:2px;color:var(--text-primary);font-family:var(--font-sans);font-size:var(--text-body,14px);line-height:var(--line-height-body,1.5);padding:var(--space-2,8px) var(--space-3,12px);text-transform:none;outline:none;min-height:96px;resize:vertical;",
);
const chipRow = css("display:flex;flex-wrap:wrap;gap:var(--space-1,4px);align-items:center;min-height:40px;padding:var(--space-1,4px);background:var(--surface-sunk);border:1px solid var(--border);border-radius:2px;");
const chip = css(
  "display:inline-flex;align-items:center;gap:var(--space-1,4px);max-width:100%;padding:0 var(--space-1,4px) 0 var(--space-2,8px);border:1px solid var(--border-soft);border-radius:2px;background:color-mix(in srgb,var(--accent) 12%,transparent);color:var(--text-primary);font-family:var(--font-sans);font-size:var(--text-body,14px);overflow-wrap:anywhere;",
);
const chipInput = css(
  "flex:1;min-width:120px;min-height:32px;background:transparent;border:0;color:var(--text-primary);font-family:var(--font-sans);font-size:var(--text-body,14px);outline:none;padding:var(--space-1,4px) var(--space-2,8px);text-transform:none;",
);
const kvRow = css("display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,180px),1fr));gap:var(--space-2,8px);align-items:end;");
const kvBox = css("display:flex;flex-direction:column;gap:var(--space-2,8px);padding:var(--space-2,8px);background:color-mix(in srgb,var(--surface-sunk) 50%,transparent);border:1px solid var(--border-soft);border-radius:2px;");
const rowBtn = css(
  "min-height:32px;padding:var(--space-1,4px) var(--space-3,12px);border:1px solid var(--border-soft);background:transparent;color:var(--text-muted);font-family:var(--font-sans);font-size:var(--text-body,14px);cursor:pointer;border-radius:2px;",
);
const stepCard = css("display:flex;flex-direction:column;gap:var(--space-3,12px);padding:var(--space-3,12px);background:var(--surface-sunk);border:1px solid var(--border);border-radius:2px;");
const primaryBtn = css(
  "min-height:36px;padding:var(--space-2,8px) var(--space-4,16px);border:1px solid var(--accent);background:var(--accent);color:var(--text-on-accent);font-family:var(--font-sans);font-size:var(--text-body,14px);cursor:pointer;border-radius:2px;",
);
const ghostBtn = css(
  "min-height:36px;padding:var(--space-2,8px) var(--space-4,16px);border:1px solid var(--border);background:transparent;color:var(--text-muted);font-family:var(--font-sans);font-size:var(--text-body,14px);cursor:pointer;border-radius:2px;",
);
const errBox = css(
  "border:1px solid var(--status-err);border-radius:2px;padding:var(--space-2,8px) var(--space-3,12px);background:color-mix(in srgb,var(--status-err) 12%,transparent);color:var(--status-err);font-family:var(--font-sans);font-size:var(--text-body,14px);line-height:var(--line-height-body,1.5);overflow-wrap:anywhere;",
);

// ---------- widgets ---------------------------------------------------------

/** Chip / tag input. Empty string, Enter, comma, or blur commits the chip. */
function TagInput({
  value,
  onChange,
  placeholder,
  id,
  describedBy,
  invalid,
  required,
}: {
  value: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  id: string;
  describedBy?: string;
  invalid?: boolean;
  required?: boolean;
}): JSX.Element {
  const [draft, setDraft] = useState("");
  const commit = () => {
    const t = draft.trim();
    if (!t) return;
    onChange([...value, t]);
    setDraft("");
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === ",") {
      if (draft.trim()) {
        e.preventDefault();
        commit();
      }
    } else if (e.key === "Tab" && draft.trim()) {
      commit();
    } else if (e.key === "Backspace" && !draft && value.length) {
      onChange(value.slice(0, -1));
    }
  };
  return (
    <div style={chipRow}>
      {value.map((v, i) => (
        <span key={v + i} style={chip}>
          <span>{v}</span>
          <button
            type="button"
            onClick={() => onChange(value.filter((_, j) => j !== i))}
            style={css("width:24px;height:24px;display:inline-flex;align-items:center;justify-content:center;background:transparent;border:0;color:var(--text-muted);cursor:pointer;padding:0;font-size:var(--text-body,14px);")}
            aria-label={`Remove ${v}`}
          >
            {"\u2715"}
          </button>
        </span>
      ))}
      <input
        id={id}
        aria-describedby={describedBy}
        aria-invalid={invalid || undefined}
        aria-required={required || undefined}
        style={chipInput}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={onKey}
        onBlur={commit}
        placeholder={placeholder ?? "add\u2026"}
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
    <div style={kvBox}>
      {rows.length === 0 ? (
        <div style={css("font-family:var(--font-sans);font-size:var(--text-meta,12px);color:var(--text-faint);padding:var(--space-1,4px);")}>
          No entries
        </div>
      ) : null}
      {rows.map(([k, v], i) => (
        <div key={i} style={kvRow}>
          <label style={label}>
            <span>Key</span>
            <input
              style={inputStyle}
              value={k}
              placeholder="Example: region"
              onChange={(e) => setRow(i, e.target.value, v)}
            />
          </label>
          <label style={label}>
            <span>Value</span>
            <input
              style={inputStyle}
              value={v}
              placeholder="Enter a value"
              onChange={(e) => setRow(i, k, e.target.value)}
            />
          </label>
          <button type="button" style={rowBtn} onClick={() => remove(i)} aria-label={`Remove entry ${i + 1}`}>Remove</button>
        </div>
      ))}
      <button type="button" style={rowBtn} onClick={add}>Add entry</button>
    </div>
  );
}

function StepsEditor({
  value,
  onChange,
}: {
  value: PlaybookStep[];
  onChange: (next: PlaybookStep[]) => void;
}): JSX.Element {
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
  return (
    <div style={css("display:flex;flex-direction:column;gap:var(--space-2,8px);")}>
      {value.length === 0 ? (
        <div style={css("font-family:var(--font-sans);font-size:var(--text-meta,12px);color:var(--text-faint);padding:var(--space-1,4px);")}>
          No steps yet. Add at least one.
        </div>
      ) : null}
      {value.map((step, i) => (
        <div key={i} style={stepCard}>
          <div style={css("display:flex;align-items:center;gap:var(--space-2,8px);flex-wrap:wrap;font-family:var(--font-sans);font-size:var(--text-body,14px);color:var(--text-muted);")}>
            <span>Step {i + 1}</span>
            <span style={css("flex:1;")} />
            <button type="button" style={rowBtn} onClick={() => remove(i)}>Remove step</button>
          </div>
          <label style={label}>
            <span>Tool</span>
            <input
              style={inputStyle}
              value={step.tool}
              placeholder="reverser_belt.capa_scan"
              onChange={(e) => setStep(i, { tool: e.target.value })}
            />
          </label>
          <div style={label}>
            <span>Arguments</span>
            <KeyValRows value={step.args} onChange={(next) => setStep(i, { args: next })} />
          </div>
          <div style={label}>
            <span>Expectations (optional)</span>
            <KeyValRows value={step.expects} onChange={(next) => setStep(i, { expects: next })} />
          </div>
          <label style={label}>
            <span>On failure</span>
            <select
              style={inputStyle}
              value={step.on_failure}
              onChange={(e) => setStep(i, { on_failure: e.target.value })}
            >
              <option value="continue">continue</option>
              <option value="abort">abort</option>
            </select>
          </label>
        </div>
      ))}
      <button type="button" style={rowBtn} onClick={add}>Add step</button>
    </div>
  );
}

function SelectField({
  field,
  value,
  onChange,
  id,
  describedBy,
  invalid,
}: {
  field: FieldSpec;
  value: string;
  onChange: (v: string) => void;
  id: string;
  describedBy?: string;
  invalid?: boolean;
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
  return (
    <select
      id={id}
      aria-describedby={describedBy}
      aria-invalid={invalid || undefined}
      aria-required={field.required || undefined}
      style={inputStyle}
      value={value}
      onChange={(e: ChangeEvent<HTMLSelectElement>) => onChange(e.target.value)}
      disabled={loading}
    >
      <option value="">{loading ? "Loading…" : field.required ? "Select…" : "None"}</option>
      {combined.map((o) => (
        <option key={o.value} value={o.value}>{o.label}</option>
      ))}
    </select>
  );
}

// ---------- component -------------------------------------------------------

export default function FieldForm({
  spec,
  initial,
  onDone,
  onCancel,
  invalidateKey,
}: FieldFormProps): JSX.Element {
  const editMode = spec.method === "PATCH" || spec.method === "PUT";
  // Seed working state from initial. For POST, initial is null and every
  // field starts empty.
  const [state, setState] = useState<Record<string, FieldValue>>(() => {
    const out: Record<string, FieldValue> = {};
    for (const f of spec.fields) {
      out[f.name] = toWidgetValue(f, initial ? initial[f.name] : undefined, initial);
    }
    return out;
  });
  // Track which fields the operator changed so PATCH sends only those.
  const [touched, setTouched] = useState<Set<string>>(new Set());
  // Validation errors stay beside their fields and in a linked summary.
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const formId = useId();
  const controlId = (name: string): string => `${formId}-${name.replace(/[^a-zA-Z0-9_-]/g, "-")}`;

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

  const setField = (name: string, value: FieldValue) => {
    setState((cur) => ({ ...cur, [name]: value }));
    setFieldErrors((current) => {
      if (!current[name]) return current;
      const next = { ...current };
      delete next[name];
      return next;
    });
    setTouched((cur) => {
      if (cur.has(name)) return cur;
      const next = new Set(cur);
      next.add(name);
      return next;
    });
  };

  const validate = (): Record<string, string> => {
    const errors: Record<string, string> = {};
    for (const field of spec.fields) {
      if (!field.required) continue;
      const value = state[field.name];
      if (
        value === undefined ||
        value === null ||
        value === "" ||
        (Array.isArray(value) && value.length === 0) ||
        (!Array.isArray(value) && typeof value === "object" && value !== null && Object.keys(value).length === 0)
      ) {
        errors[field.name] = `${field.label} is required.`;
      }
    }
    return errors;
  };

  const submit = () => {
    const errors = validate();
    const firstInvalid = spec.fields.find((field) => errors[field.name]);
    if (firstInvalid) {
      mutation.reset();
      setFieldErrors(errors);
      requestAnimationFrame(() => document.getElementById(controlId(firstInvalid.name))?.focus());
      return;
    }
    setFieldErrors({});
    const payload: Record<string, unknown> = {};
    for (const f of spec.fields) {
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

  const errMessage = mutation.error
    ? mutation.error instanceof ApiError
      ? `${mutation.error.status}: ${mutation.error.message}`
      : mutation.error.message
    : null;

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      style={css("display:flex;flex-direction:column;min-width:0;min-height:0;max-height:100%;font-family:var(--font-sans);")}
    >
      <div style={css("flex:1;min-width:0;min-height:0;overflow:auto;padding:var(--space-1,4px);display:flex;flex-direction:column;gap:var(--space-4,16px);")}>
        {Object.keys(fieldErrors).length > 0 ? (
          <div role="alert" style={errBox}>
            <strong>Check the highlighted fields.</strong>
            <ul style={css("margin:var(--space-2,8px) 0 0;padding-left:var(--space-5,20px);")}>
              {spec.fields.filter((field) => fieldErrors[field.name]).map((field) => (
                <li key={field.name}>
                  <button
                    type="button"
                    onClick={() => document.getElementById(controlId(field.name))?.focus()}
                    style={css("min-height:28px;padding:0;border:0;background:transparent;color:inherit;font:inherit;text-align:left;text-decoration:underline;cursor:pointer;")}
                  >
                    {fieldErrors[field.name]}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {spec.fields.map((field) => {
          const value = state[field.name];
          const key = field.name;
          const type = effectiveFieldType(field, initial);
          const id = controlId(key);
          const helpId = `${id}-help`;
          const errorId = `${id}-error`;
          const describedBy = [field.help ? helpId : "", fieldErrors[key] ? errorId : ""].filter(Boolean).join(" ") || undefined;
          const fieldLabel = <>{field.label}{field.required ? " *" : ""}</>;
          const helpContent = field.help ? <span id={helpId} style={help}>{field.help}</span> : null;
          const errorContent = fieldErrors[key] ? <span id={errorId} style={css("font-size:var(--text-body,14px);color:var(--status-err);")}>{fieldErrors[key]}</span> : null;
          switch (type) {
            case "text":
            case "password":
              return (
                <label key={key} style={label}>
                  <span>{fieldLabel}</span>
                  <input
                    id={id}
                    type={field.type === "password" ? "password" : "text"}
                    style={inputStyle}
                    value={typeof value === "string" ? value : ""}
                    placeholder={field.placeholder}
                    aria-required={field.required || undefined}
                    aria-invalid={Boolean(fieldErrors[key]) || undefined}
                    aria-describedby={describedBy}
                    onChange={(event) => setField(key, event.target.value)}
                  />
                  {helpContent}{errorContent}
                </label>
              );
            case "textarea":
              return (
                <label key={key} style={label}>
                  <span>{fieldLabel}</span>
                  <textarea
                    id={id}
                    style={textareaStyle}
                    value={typeof value === "string" ? value : ""}
                    placeholder={field.placeholder}
                    aria-required={field.required || undefined}
                    aria-invalid={Boolean(fieldErrors[key]) || undefined}
                    aria-describedby={describedBy}
                    onChange={(event) => setField(key, event.target.value)}
                  />
                  {helpContent}{errorContent}
                </label>
              );
            case "number":
              return (
                <label key={key} style={label}>
                  <span>{fieldLabel}</span>
                  <input
                    id={id}
                    type="number"
                    style={{ ...inputStyle, fontVariantNumeric: "tabular-nums" }}
                    value={value === undefined || value === null ? "" : String(value)}
                    placeholder={field.placeholder}
                    min={field.min}
                    max={field.max}
                    step={field.step ?? (field.typeFrom && String(initial?.[field.typeFrom] ?? "") === "float" ? "any" : 1)}
                    aria-required={field.required || undefined}
                    aria-invalid={Boolean(fieldErrors[key]) || undefined}
                    aria-describedby={describedBy}
                    onChange={(event) => setField(key, event.target.value === "" ? "" : Number(event.target.value))}
                  />
                  {helpContent}{errorContent}
                </label>
              );
            case "checkbox":
              return (
                <div key={key} style={label}>
                  <div style={css("display:flex;align-items:center;gap:var(--space-2,8px);min-height:40px;font-size:var(--text-body,14px);color:var(--text-primary);")}>
                    <input
                      id={id}
                      type="checkbox"
                      checked={Boolean(value)}
                      aria-required={field.required || undefined}
                      aria-invalid={Boolean(fieldErrors[key]) || undefined}
                      aria-describedby={describedBy}
                      onChange={(event) => setField(key, event.target.checked)}
                      style={css("width:24px;height:24px;margin:0;accent-color:var(--accent);")}
                    />
                    <label htmlFor={id}>{fieldLabel}</label>
                  </div>
                  {helpContent}{errorContent}
                </div>
              );
            case "select":
              return (
                <label key={key} style={label}>
                  <span>{fieldLabel}</span>
                  <SelectField
                    field={field}
                    value={typeof value === "string" ? value : ""}
                    onChange={(next) => setField(key, next)}
                    id={id}
                    describedBy={describedBy}
                    invalid={Boolean(fieldErrors[key])}
                  />
                  {helpContent}{errorContent}
                </label>
              );
            case "tags":
            case "json-array-tags":
              return (
                <div key={key} style={label}>
                  <label htmlFor={id}>{fieldLabel}</label>
                  <TagInput
                    value={Array.isArray(value) ? (value as string[]) : []}
                    onChange={(next) => setField(key, next)}
                    placeholder={field.placeholder}
                    id={id}
                    describedBy={describedBy}
                    invalid={Boolean(fieldErrors[key])}
                    required={field.required}
                  />
                  {helpContent}{errorContent}
                </div>
              );
            case "keyval":
            case "json-object-keyval":
              return (
                <fieldset
                  key={key}
                  id={id}
                  tabIndex={-1}
                  aria-describedby={describedBy}
                  aria-invalid={Boolean(fieldErrors[key]) || undefined}
                  style={css("min-width:0;display:flex;flex-direction:column;gap:var(--space-2,8px);border:0;margin:0;padding:0;font-family:var(--font-sans);font-size:var(--text-body,14px);color:var(--text-muted);")}
                >
                  <legend style={css("padding:0;")}>{fieldLabel}</legend>
                  <KeyValRows
                    value={(asRecord(value) ?? {}) as Record<string, string>}
                    onChange={(next) => setField(key, next)}
                  />
                  {helpContent}{errorContent}
                </fieldset>
              );
            case "steps":
              return (
                <fieldset
                  key={key}
                  id={id}
                  tabIndex={-1}
                  aria-describedby={describedBy}
                  aria-invalid={Boolean(fieldErrors[key]) || undefined}
                  style={css("min-width:0;display:flex;flex-direction:column;gap:var(--space-2,8px);border:0;margin:0;padding:0;font-family:var(--font-sans);font-size:var(--text-body,14px);color:var(--text-muted);")}
                >
                  <legend style={css("padding:0;")}>{fieldLabel}</legend>
                  <StepsEditor
                    value={Array.isArray(value) ? (value as PlaybookStep[]) : []}
                    onChange={(next) => setField(key, next)}
                  />
                  {helpContent}{errorContent}
                </fieldset>
              );
            default:
              return null;
          }
        })}
        {errMessage ? <div role="alert" style={errBox}>{errMessage}</div> : null}
      </div>
      <footer style={css("flex:0 0 auto;display:flex;align-items:center;justify-content:flex-end;gap:var(--space-2,8px);flex-wrap:wrap;padding:var(--space-3,12px) var(--space-1,4px) 0;border-top:1px solid var(--border);")}>
        <button type="button" style={ghostBtn} onClick={onCancel} disabled={mutation.isPending}>Cancel</button>
        <button type="submit" style={primaryBtn} disabled={mutation.isPending}>
          {mutation.isPending ? "Submitting…" : editMode ? "Save" : "Create"}
        </button>
      </footer>
    </form>
  );
}
