/** Automation argument schema parser and typed fields. Key/value editing uses
 * the shared wizard controls directly. */

import type { JSX } from "react";

import type { FieldSpec } from "../FieldForm";
import { css } from "../../css";
import { helpText, WizardFieldControl } from "../../wizards";
import type { WizardFieldIssue } from "../../wizards";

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
    (entry): entry is [string, ParamPropSchema] => entry[1] != null && typeof entry[1] === "object",
  );
  if (entries.length === 0) return null;
  const required = Array.isArray(raw["required"])
    ? (raw["required"] as unknown[]).filter((value): value is string => typeof value === "string")
    : [];
  return { props: entries, required };
}

export function automationArgumentId(name: string): string {
  return `automation-argument-${name.replace(/[^A-Za-z0-9_-]/g, "-")}`;
}

export function TypedArgsForm({
  schema,
  values,
  onChange,
  issues = [],
}: {
  schema: ParsedParamSchema;
  values: Record<string, unknown>;
  onChange: (name: string, value: unknown) => void;
  issues?: WizardFieldIssue[];
}): JSX.Element {
  return (
    <div style={css("display:flex;flex-direction:column;gap:14px;")}>
      <p style={helpText}>Required arguments are marked. Values retain their declared types and are sent to the runner.</p>
      {schema.props.map(([name, spec]) => {
        const id = automationArgumentId(name);
        const enumerated = Array.isArray(spec.enum) ? spec.enum.map(String) : null;
        const field: FieldSpec = {
          name,
          label: name,
          type: enumerated ? "select" : spec.type === "boolean" ? "checkbox" : spec.type === "integer" || spec.type === "number" ? "number" : "text",
          required: schema.required.includes(name),
          options: enumerated?.map((value) => ({ value, label: value })),
          help: spec.description,
          step: spec.type === "integer" ? 1 : undefined,
        };
        const displayed = values[name] === undefined ? spec.default : values[name];
        return (
          <WizardFieldControl
            key={name}
            id={id}
            field={field}
            value={displayed}
            error={issues.find((issue) => issue.fieldId === id)?.reason}
            onChange={(value) => onChange(name, value)}
          />
        );
      })}
    </div>
  );
}
