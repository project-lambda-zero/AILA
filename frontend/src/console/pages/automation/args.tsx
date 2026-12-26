/** Step editors for the automation wizard: the param_schema parser (a
 * JSON-Schema-ish subset), the typed arguments form, and the key/value
 * fallback editor. */

import { Plus } from "lucide-react";
import type { JSX, ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

/** Minimal shape we read from `param_schema.properties[name]`. Anything the
 * server does not send is treated as absent (the wizard is forward-compatible
 * with the JSON-Schema-ish extensions the registry might add later). */
export interface ParamPropSchema {
  type?: string;
  description?: string;
  enum?: unknown[];
  default?: unknown;
}

export interface ParsedParamSchema {
  props: Array<[string, ParamPropSchema]>;
  required: string[];
}

export function parseParamSchema(raw: Record<string, unknown> | null | undefined): ParsedParamSchema | null {
  if (!raw || typeof raw !== "object") return null;
  const propsRaw = raw["properties"];
  if (!propsRaw || typeof propsRaw !== "object") return null;
  const entries = Object.entries(propsRaw as Record<string, unknown>).filter(
    (e): e is [string, ParamPropSchema] => e[1] != null && typeof e[1] === "object",
  );
  if (entries.length === 0) return null;
  const required = Array.isArray(raw["required"])
    ? (raw["required"] as unknown[]).filter((x): x is string => typeof x === "string")
    : [];
  return { props: entries, required };
}

export function TypedArgsForm({
  schema,
  values,
  onChange,
}: {
  schema: ParsedParamSchema;
  values: Record<string, unknown>;
  onChange: (name: string, value: unknown) => void;
}): JSX.Element {
  return (
    <FieldGroup>
      <FieldDescription>
        this action declares a typed argument set. required fields are marked; every value is sent verbatim to the runner.
      </FieldDescription>
      {schema.props.map(([name, spec]) => {
        const isRequired = schema.required.includes(name);
        const current = values[name];
        const displayed = current === undefined ? spec.default : current;
        const label = `${name}${isRequired ? " (required)" : ""}`;
        const id = `automation-arg-${name}`;
        const enumOptions = Array.isArray(spec.enum) ? spec.enum.map(String) : null;
        let control: ReactNode;
        if (enumOptions) {
          control = (
            <Select
              value={displayed === undefined || displayed === null ? "" : String(displayed)}
              onValueChange={(value) => onChange(name, value)}
            >
              <SelectTrigger id={id} className="w-full" aria-label={name}><SelectValue placeholder="— select —" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="">— select —</SelectItem>
                {enumOptions.map((value) => <SelectItem key={value} value={value}>{value}</SelectItem>)}
              </SelectContent>
            </Select>
          );
        } else if (spec.type === "boolean") {
          control = (
            <div className="flex min-h-8 items-center gap-2 text-muted-foreground">
              <Checkbox id={id} checked={Boolean(displayed)} onCheckedChange={(checked) => onChange(name, checked)} />
              <span>enabled</span>
            </div>
          );
        } else if (spec.type === "integer" || spec.type === "number") {
          control = (
            <Input
              id={id}
              type="number"
              step={spec.type === "integer" ? 1 : "any"}
              value={displayed === undefined || displayed === null ? "" : String(displayed)}
              onChange={(event) => {
                const raw = event.target.value;
                if (raw === "") {
                  onChange(name, undefined);
                  return;
                }
                const parsed = spec.type === "integer" ? parseInt(raw, 10) : Number(raw);
                onChange(name, Number.isFinite(parsed) ? parsed : raw);
              }}
            />
          );
        } else {
          control = (
            <Input
              id={id}
              value={displayed === undefined || displayed === null ? "" : String(displayed)}
              onChange={(event) => onChange(name, event.target.value)}
            />
          );
        }
        return (
          <Field key={name}>
            <FieldLabel htmlFor={id}>{label}</FieldLabel>
            {control}
            {spec.description ? <FieldDescription>{spec.description}</FieldDescription> : null}
          </Field>
        );
      })}
    </FieldGroup>
  );
}

export interface KVRow {
  key: string;
  value: string;
}

export function KeyvalEditor({
  rows,
  onChange,
}: {
  rows: KVRow[];
  onChange: (rows: KVRow[]) => void;
}): JSX.Element {
  return (
    <FieldGroup>
      <FieldDescription>
        this action does not declare typed arguments. any keys/values entered below are passed verbatim to the action at run time.
      </FieldDescription>
      <div className="flex flex-col gap-2">
        {rows.map((row, index) => (
          <div key={index} className="grid grid-cols-[1fr_1fr_auto] gap-2">
            <Input
              aria-label={`Argument ${index + 1} key`}
              placeholder="key"
              value={row.key}
              onChange={(event) => {
                const next = rows.slice();
                next[index] = { ...next[index], key: event.target.value };
                onChange(next);
              }}
            />
            <Input
              aria-label={`Argument ${index + 1} value`}
              placeholder="value"
              value={row.value}
              onChange={(event) => {
                const next = rows.slice();
                next[index] = { ...next[index], value: event.target.value };
                onChange(next);
              }}
            />
            <Button type="button" variant="outline" onClick={() => onChange(rows.filter((_, rowIndex) => rowIndex !== index))}>remove</Button>
          </div>
        ))}
      </div>
      <Button type="button" variant="outline" className="self-start" onClick={() => onChange([...rows, { key: "", value: "" }])}>
        <Plus aria-hidden="true" /> add pair
      </Button>
    </FieldGroup>
  );
}

export function kvRowsToKwargs(rows: KVRow[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const row of rows) {
    const key = row.key.trim();
    if (key === "") continue;
    out[key] = row.value;
  }
  return out;
}
