import { useId, useState, type ChangeEvent, type JSX, type ReactNode } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
  FieldTitle,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { JsonSchema } from "../../api/operations";
import { isOperationBinarySchema } from "./operationBinary";

export const OPERATION_SECURE_INPUT_HELP = "Secure values are sent only with confirmation and are never stored in chat or proposals.";

interface NormalizedSchema {
  schema: JsonSchema;
  nullable: boolean;
}

function cloneJson<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => cloneJson(item)) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, cloneJson(item)]),
    ) as T;
  }
  return value;
}

function localReference(root: JsonSchema, reference: string): JsonSchema {
  if (!reference.startsWith("#/")) throw new Error("Only local schema references are supported.");
  let current: unknown = root;
  for (const encoded of reference.slice(2).split("/")) {
    const key = encoded.replaceAll("~1", "/").replaceAll("~0", "~");
    if (!current || typeof current !== "object" || Array.isArray(current)) {
      throw new Error(`Unknown schema reference: ${reference}`);
    }
    current = (current as Record<string, unknown>)[key];
  }
  if (!current || typeof current !== "object" || Array.isArray(current)) {
    throw new Error(`Unknown schema reference: ${reference}`);
  }
  return current as JsonSchema;
}

function mergeAllOf(base: JsonSchema, variant: JsonSchema): JsonSchema {
  return {
    ...base,
    ...variant,
    properties: base.properties || variant.properties
      ? { ...(base.properties ?? {}), ...(variant.properties ?? {}) }
      : undefined,
    required: base.required || variant.required
      ? Array.from(new Set([...(base.required ?? []), ...(variant.required ?? [])]))
      : undefined,
  };
}

function mergeVariant(schema: JsonSchema, variant: JsonSchema): JsonSchema {
  const constraints = { ...schema };
  delete constraints.anyOf;
  delete constraints.oneOf;
  return mergeAllOf(constraints, variant);
}

export function normalizeSchema(root: JsonSchema, input: JsonSchema, seen = new Set<string>()): NormalizedSchema {
  let schema = input;
  while (schema.$ref) {
    const reference = schema.$ref;
    if (seen.has(reference)) throw new Error(`Cyclic schema reference: ${reference}`);
    seen.add(reference);
    const { $ref: _reference, ...constraints } = schema;
    schema = { ...localReference(root, reference), ...constraints };
  }

  let nullable = schema.nullable === true;
  if (Array.isArray(schema.type)) {
    const nonNull = schema.type.filter((variant) => variant !== "null");
    nullable ||= schema.type.includes("null");
    if (nonNull.length === 1) schema = { ...schema, type: nonNull[0] };
  }

  if (schema.allOf?.length) {
    const { allOf, ...constraints } = schema;
    let merged = constraints;
    for (const variant of allOf) {
      const normalized = normalizeSchema(root, variant, new Set(seen));
      merged = mergeAllOf(merged, normalized.schema);
      nullable ||= normalized.nullable;
    }
    schema = merged;
  }

  const variants = schema.anyOf ?? schema.oneOf;
  if (variants?.length) {
    const nonNull = variants.filter((variant) => variant.type !== "null");
    nullable ||= nonNull.length !== variants.length;
    if (nonNull.length === 1) {
      const constraints = { ...schema };
      delete constraints.anyOf;
      delete constraints.oneOf;
      const normalized = normalizeSchema(root, nonNull[0], new Set(seen));
      return {
        schema: { ...normalized.schema, ...constraints },
        nullable: nullable || normalized.nullable,
      };
    }
  }
  return { schema, nullable };
}

export function schemaType(schema: JsonSchema): string | undefined {
  if (typeof schema.type === "string") return schema.type;
  if (schema.properties || schema.required?.length || schema.additionalProperties !== undefined) return "object";
  if (schema.items) return "array";
  return undefined;
}

function isBinary(schema: JsonSchema): boolean {
  return schemaType(schema) === "string" && isOperationBinarySchema(schema);
}

function hasDeclaredDefault(root: JsonSchema, input: JsonSchema): boolean {
  const { schema } = normalizeSchema(root, input);
  if (schema.default !== undefined || schema.const !== undefined || schema.enum?.length === 1) return true;
  if (schemaType(schema) !== "object") return false;
  return Object.values(schema.properties ?? {}).some((child) => hasDeclaredDefault(root, child));
}

function presenceForbiddenProperties(schema: JsonSchema): Set<string> {
  const forbidden = new Set<string>();
  const visit = (clause: JsonSchema | undefined): void => {
    if (!clause) return;
    for (const name of clause.required ?? []) forbidden.add(name);
    for (const variant of [...(clause.anyOf ?? []), ...(clause.oneOf ?? [])]) visit(variant);
  };
  visit(schema.not);
  return forbidden;
}

function defaultValue(root: JsonSchema, input: JsonSchema, required: boolean): unknown {
  const { schema, nullable } = normalizeSchema(root, input);
  if (schema.default !== undefined) return cloneJson(schema.default);
  if (schema.const !== undefined) return cloneJson(schema.const);
  if (schema.enum?.length) return required || schema.enum.length === 1 ? cloneJson(schema.enum[0]) : undefined;
  const variants = schema.anyOf ?? schema.oneOf;
  if (variants && variants.filter((variant) => variant.type !== "null").length > 1) {
    return defaultValue(root, mergeVariant(schema, variants.find((variant) => variant.type !== "null")!), required);
  }
  if (Array.isArray(schema.type)) return undefined;
  const type = schemaType(schema);
  if (type === "object") {
    if (!required && !hasDeclaredDefault(root, schema)) return undefined;
    const output: Record<string, unknown> = {};
    const forbidden = presenceForbiddenProperties(schema);
    for (const [name, child] of Object.entries(schema.properties ?? {})) {
      const childRequired = schema.required?.includes(name) ?? false;
      if (!childRequired && forbidden.has(name)) continue;
      if (childRequired || hasDeclaredDefault(root, child)) {
        output[name] = defaultValue(root, child, childRequired);
      }
    }
    return required || Object.keys(output).length > 0 ? output : undefined;
  }
  if (type === "array") return required ? [] : undefined;
  if (isBinary(schema)) return undefined;
  if (nullable) return required ? null : undefined;
  if (type === "boolean") return required ? false : undefined;
  if (type === "number" || type === "integer") return required ? 0 : undefined;
  if (type === "string") return required ? "" : undefined;
  return undefined;
}

export function initialOperationArguments(root: JsonSchema): Record<string, unknown> {
  const value = defaultValue(root, root, true);
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function pathLabel(path: Array<string | number>): string {
  return path.length ? path.join(".") : "arguments";
}

function valueType(value: unknown): string {
  if (Array.isArray(value)) return "array";
  if (value === null) return "null";
  return typeof value;
}

function isFile(value: unknown): value is File {
  return typeof File !== "undefined" && value instanceof File;
}

/** Validate the JSON-Schema features emitted by FastAPI/OpenAPI and the
 * platform's bounded tool fallback. Binary values stay as real File objects
 * until the multipart delivery builder consumes them. */
export function validateOperationArguments(root: JsonSchema, value: unknown): string[] {
  const errors: string[] = [];

  const visit = (
    input: JsonSchema,
    current: unknown,
    path: Array<string | number>,
    present: boolean,
    required: boolean,
  ): void => {
    let normalized: NormalizedSchema;
    try {
      normalized = normalizeSchema(root, input);
    } catch (error) {
      errors.push(`${pathLabel(path)}: ${error instanceof Error ? error.message : "invalid schema"}`);
      return;
    }
    const { schema, nullable } = normalized;
    if (!present) {
      if (required) errors.push(`${pathLabel(path)} is required.`);
      return;
    }
    if (current === undefined) {
      if (isBinary(schema)) errors.push(`${pathLabel(path)} requires a file.`);
      else errors.push(`${pathLabel(path)} must have a value or be unset.`);
      return;
    }
    if (current === null) {
      if (!nullable) errors.push(`${pathLabel(path)} cannot be null.`);
      return;
    }

    if (schema.not) {
      const before = errors.length;
      visit(schema.not, current, path, true, true);
      const matchesForbidden = errors.splice(before).length === 0;
      if (matchesForbidden) errors.push(`${pathLabel(path)} matches a forbidden combination of fields.`);
    }
    if (schema.if) {
      const before = errors.length;
      visit(schema.if, current, path, true, true);
      const conditionMatches = errors.splice(before).length === 0;
      const branch = conditionMatches ? schema.then : schema.else;
      if (branch) visit(branch, current, path, true, true);
    }

    const variants = schema.anyOf ?? schema.oneOf;
    if (variants && variants.filter((variant) => variant.type !== "null").length > 1) {
      let matches = 0;
      for (const variant of variants) {
        if (variant.type === "null") continue;
        const before = errors.length;
        visit(mergeVariant(schema, variant), current, path, true, true);
        const candidate = errors.splice(before);
        if (candidate.length === 0) matches += 1;
      }
      if ((schema.oneOf && matches !== 1) || (schema.anyOf && matches === 0)) {
        errors.push(`${pathLabel(path)} must match ${schema.oneOf ? "exactly one" : "at least one"} declared schema variant.`);
      }
      return;
    }
    if (Array.isArray(schema.type)) {
      const allowed = schema.type.filter((variant) => variant !== "null");
      if (!allowed.includes(valueType(current))) {
        errors.push(`${pathLabel(path)} must use one of: ${allowed.join(", ")}.`);
      }
      return;
    }

    if (schema.const !== undefined && JSON.stringify(current) !== JSON.stringify(schema.const)) {
      errors.push(`${pathLabel(path)} must equal its declared constant.`);
    }
    if (schema.enum && !schema.enum.some((option) => JSON.stringify(option) === JSON.stringify(current))) {
      errors.push(`${pathLabel(path)} must be one of the declared values.`);
    }

    const type = schemaType(schema);
    if (type === "object") {
      if (!current || typeof current !== "object" || Array.isArray(current)) {
        errors.push(`${pathLabel(path)} must be an object.`);
        return;
      }
      const object = current as Record<string, unknown>;
      const properties = schema.properties ?? {};
      for (const name of schema.required ?? []) {
        if (!(name in properties) && !Object.prototype.hasOwnProperty.call(object, name)) {
          errors.push(`${pathLabel([...path, name])} is required.`);
        }
      }
      for (const [name, child] of Object.entries(properties)) {
        visit(
          child,
          object[name],
          [...path, name],
          Object.prototype.hasOwnProperty.call(object, name),
          schema.required?.includes(name) ?? false,
        );
      }
      if (schema.additionalProperties === false) {
        for (const name of Object.keys(object)) {
          if (!(name in properties)) errors.push(`${pathLabel([...path, name])} is not declared by the tool schema.`);
        }
      } else if (schema.additionalProperties) {
        const dynamicSchema = typeof schema.additionalProperties === "object" ? schema.additionalProperties : {};
        for (const [name, item] of Object.entries(object)) {
          if (!(name in properties)) visit(dynamicSchema, item, [...path, name], true, true);
        }
      }
      return;
    }
    if (type === "array") {
      if (!Array.isArray(current)) {
        errors.push(`${pathLabel(path)} must be an array.`);
        return;
      }
      if (schema.minItems !== undefined && current.length < schema.minItems) {
        errors.push(`${pathLabel(path)} requires at least ${schema.minItems} item(s).`);
      }
      if (schema.maxItems !== undefined && current.length > schema.maxItems) {
        errors.push(`${pathLabel(path)} allows at most ${schema.maxItems} item(s).`);
      }
      if (schema.uniqueItems) {
        const serialized = current.map((item) => isFile(item) ? `${item.name}:${item.size}:${item.lastModified}` : JSON.stringify(item));
        if (new Set(serialized).size !== serialized.length) errors.push(`${pathLabel(path)} must contain unique items.`);
      }
      current.forEach((item, index) => visit(schema.items ?? {}, item, [...path, index], true, true));
      return;
    }
    if (isBinary(schema)) {
      if (!isFile(current)) errors.push(`${pathLabel(path)} requires a file.`);
      return;
    }
    if (type === "number" || type === "integer") {
      if (typeof current !== "number" || !Number.isFinite(current) || (type === "integer" && !Number.isInteger(current))) {
        errors.push(`${pathLabel(path)} must be ${type === "integer" ? "an integer" : "a finite number"}.`);
        return;
      }
      if (schema.minimum !== undefined && current < schema.minimum) errors.push(`${pathLabel(path)} must be at least ${schema.minimum}.`);
      if (schema.maximum !== undefined && current > schema.maximum) errors.push(`${pathLabel(path)} must be at most ${schema.maximum}.`);
      if (schema.exclusiveMinimum !== undefined && current <= schema.exclusiveMinimum) {
        errors.push(`${pathLabel(path)} must be greater than ${schema.exclusiveMinimum}.`);
      }
      if (schema.exclusiveMaximum !== undefined && current >= schema.exclusiveMaximum) {
        errors.push(`${pathLabel(path)} must be less than ${schema.exclusiveMaximum}.`);
      }
      return;
    }
    if (type === "boolean") {
      if (typeof current !== "boolean") errors.push(`${pathLabel(path)} must be a boolean.`);
      return;
    }
    if (type === "string") {
      if (typeof current !== "string") {
        errors.push(`${pathLabel(path)} must be a string.`);
        return;
      }
      if (schema.minLength !== undefined && current.length < schema.minLength) {
        errors.push(`${pathLabel(path)} requires at least ${schema.minLength} character(s).`);
      }
      if (schema.maxLength !== undefined && current.length > schema.maxLength) {
        errors.push(`${pathLabel(path)} allows at most ${schema.maxLength} character(s).`);
      }
      if (schema.pattern && !(new RegExp(schema.pattern).test(current))) {
        errors.push(`${pathLabel(path)} does not match the required pattern.`);
      }
    }
  };

  visit(root, value, [], true, true);
  return errors;
}

function updateAt(root: unknown, path: Array<string | number>, value: unknown): unknown {
  if (path.length === 0) return value;
  const [head, ...rest] = path;
  if (typeof head === "number") {
    const array = Array.isArray(root) ? [...root] : [];
    array[head] = updateAt(array[head], rest, value);
    return array;
  }
  const object = root && typeof root === "object" && !Array.isArray(root)
    ? { ...(root as Record<string, unknown>) }
    : {};
  object[head] = updateAt(object[head], rest, value);
  return object;
}

function unsetAt(root: unknown, path: Array<string | number>): unknown {
  if (path.length === 0) return undefined;
  const [head, ...rest] = path;
  if (typeof head === "number") {
    if (!Array.isArray(root)) return root;
    const array = [...root];
    if (rest.length === 0) array.splice(head, 1);
    else array[head] = unsetAt(array[head], rest);
    return array;
  }
  if (!root || typeof root !== "object" || Array.isArray(root)) return root;
  const object = { ...(root as Record<string, unknown>) };
  if (rest.length === 0) delete object[head];
  else object[head] = unsetAt(object[head], rest);
  return object;
}

function fieldLabel(name: string, schema: JsonSchema): string {
  return schema.title ?? (name ? name.replaceAll("_", " ") : "arguments");
}

interface FieldProps {
  root: JsonSchema;
  schema: JsonSchema;
  path: Array<string | number>;
  name: string;
  value: unknown;
  present: boolean;
  required: boolean;
  disabled: boolean;
  onChange: (value: unknown) => void;
  onUnset?: () => void;
}

function JsonValueField({ label, value, onChange, description, disabled }: {
  label: string;
  value: unknown;
  onChange: (value: unknown) => void;
  description?: string;
  disabled: boolean;
}): JSX.Element {
  const id = useId();
  const [draft, setDraft] = useState(() => value === undefined ? "" : JSON.stringify(value, null, 2) ?? "");
  const [invalid, setInvalid] = useState(false);
  return (
    <Field className="border-b border-border/60 pb-3">
      <FieldLabel htmlFor={id}>
        {label} <Badge variant="outline">JSON value</Badge>
      </FieldLabel>
      <Textarea
        id={id}
        aria-invalid={invalid}
        aria-describedby={description ? `${id}-description` : undefined}
        value={draft}
        disabled={disabled}
        className="min-h-24 font-mono"
        onChange={(event) => {
          const text = event.target.value;
          setDraft(text);
          try {
            const parsed: unknown = JSON.parse(text);
            setInvalid(false);
            onChange(parsed);
          } catch {
            setInvalid(true);
            onChange(undefined);
          }
        }}
      />
      {invalid ? <FieldError>Enter a complete JSON value before submitting.</FieldError> : null}
      {description ? <FieldDescription id={`${id}-description`}>{description}</FieldDescription> : null}
    </Field>
  );
}

function schemaArgumentExamples(schema: JsonSchema, disabled: boolean, onChange: (value: unknown) => void): ReactNode {
  if (!schema.examples?.length) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <span>schema examples:</span>
      {schema.examples.map((example, index) => {
        const serialized = typeof example === "string" ? example : JSON.stringify(example);
        const label = serialized.length > 48 ? `${serialized.slice(0, 45)}…` : serialized;
        return (
          <Button
            key={index}
            type="button"
            variant="outline"
            size="xs"
            disabled={disabled}
            aria-label={`Use schema example ${index + 1}`}
            onClick={() => onChange(cloneJson(example))}
          >
            {label}
          </Button>
        );
      })}
    </span>
  );
}

function FieldShell({ children, controls, examples }: { children: ReactNode; controls: ReactNode; examples?: ReactNode }): JSX.Element {
  return <>{children}<div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">{controls}{examples}</div></>;
}

function SchemaField(props: FieldProps): JSX.Element {
  const { root, path, name, value, present, required, disabled, onChange, onUnset } = props;
  const { schema, nullable } = normalizeSchema(root, props.schema);
  const id = useId();
  const label = fieldLabel(name, schema);
  const descriptionId = schema.description ? `${id}-description` : undefined;
  const nullToggle = nullable ? (
    <FieldLabel htmlFor={`${id}-null`} className="inline-flex items-center gap-2">
      <Checkbox
        id={`${id}-null`}
        aria-label="null"
        checked={value === null}
        disabled={disabled}
        onCheckedChange={(checked) => onChange(checked ? null : defaultValue(root, schema, true))}
      />
      null
    </FieldLabel>
  ) : null;
  const unsetToggle = !required && onUnset ? (
    <Button type="button" variant="link" size="xs" disabled={disabled} onClick={onUnset}>unset</Button>
  ) : null;
  const examples = schemaArgumentExamples(schema, disabled, onChange);

  if (!required && !present) {
    return (
      <Field className="border-b border-border/60 pb-3">
        <FieldTitle>{label}</FieldTitle>
        <FieldShell examples={examples} controls={<>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={disabled}
            onClick={() => onChange(defaultValue(root, props.schema, true))}
          >set value</Button>
          {nullToggle}
        </>}>
          {schema.description ? <FieldDescription id={descriptionId}>{schema.description}</FieldDescription> : null}
        </FieldShell>
      </Field>
    );
  }
  if (value === null) {
    return (
      <Field className="border-b border-border/60 pb-3">
        <FieldTitle>{label}</FieldTitle>
        <FieldShell examples={examples} controls={<>{nullToggle}{unsetToggle}</>}>null</FieldShell>
      </Field>
    );
  }

  if (schema.const !== undefined) {
    return (
      <Field className="border-b border-border/60 pb-3">
        <FieldTitle>{label}</FieldTitle>
        <code>{String(schema.const)}</code>
        <FieldShell examples={examples} controls={<>{nullToggle}{unsetToggle}</>}><Badge variant="outline">constant</Badge></FieldShell>
      </Field>
    );
  }
  if (schema.enum?.length) {
    const selected = schema.enum.findIndex((option) => JSON.stringify(option) === JSON.stringify(value));
    return (
      <Field className="border-b border-border/60 pb-3">
        <FieldLabel id={`${id}-label`}>{label}</FieldLabel>
        <Select
          value={selected}
          required={required}
          disabled={disabled}
          onValueChange={(next: number | null) => {
            if (next !== null && next >= 0) onChange(cloneJson(schema.enum?.[next]));
          }}
        >
          <SelectTrigger
            id={id}
            aria-labelledby={`${id}-label`}
            aria-describedby={descriptionId}
            className="w-full"
          >
            <SelectValue>
              {(current: number | null) => {
                if (current === null || current < 0) return "select a value";
                const option = schema.enum?.[current];
                return typeof option === "string" ? option : JSON.stringify(option);
              }}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {selected < 0 ? <SelectItem value={-1}>select a value</SelectItem> : null}
            {schema.enum.map((option, index) => (
              <SelectItem key={index} value={index}>{typeof option === "string" ? option : JSON.stringify(option)}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        {schema.description ? <FieldDescription id={descriptionId}>{schema.description}</FieldDescription> : null}
        <FieldShell examples={examples} controls={<>{nullToggle}{unsetToggle}</>}>{null}</FieldShell>
      </Field>
    );
  }

  const type = schemaType(schema);
  if (type === "boolean") {
    return (
      <Field className="border-b border-border/60 pb-3">
        <FieldLabel htmlFor={id} className="inline-flex items-center gap-2">
          <Checkbox
            id={id}
            aria-label={label}
            checked={value === true}
            disabled={disabled}
            onCheckedChange={(checked) => onChange(checked)}
          />
          {label}
        </FieldLabel>
        {schema.description ? <FieldDescription id={descriptionId}>{schema.description}</FieldDescription> : null}
        <FieldShell examples={examples} controls={<>{nullToggle}{unsetToggle}</>}>{null}</FieldShell>
      </Field>
    );
  }

  if (type === "array") {
    const items = Array.isArray(value) ? value : [];
    const itemSchema = schema.items ?? {};
    let normalizedItems: NormalizedSchema | null = null;
    try {
      normalizedItems = normalizeSchema(root, itemSchema);
    } catch {
      normalizedItems = null;
    }
    if (normalizedItems && isBinary(normalizedItems.schema)) {
      const files = items.filter(isFile);
      return (
        <Field className="border-b border-border/60 pb-3">
          <FieldLabel htmlFor={id}>{label}</FieldLabel>
          <Input
            id={id}
            type="file"
            multiple
            required={required && (schema.minItems ?? 0) > 0}
            aria-describedby={descriptionId}
            disabled={disabled}
            className="h-auto py-2"
            onChange={(event: ChangeEvent<HTMLInputElement>) => onChange(Array.from(event.target.files ?? []))}
          />
          <FieldDescription>{files.length ? `${files.length} file(s) selected` : "No files selected."}</FieldDescription>
          {schema.description ? <FieldDescription id={descriptionId}>{schema.description}</FieldDescription> : null}
          <FieldShell examples={examples} controls={<>{nullToggle}{unsetToggle}</>}>{null}</FieldShell>
        </Field>
      );
    }
    return (
      <FieldSet className="rounded-lg border border-border bg-muted/20 p-3">
        <FieldLegend>{label}</FieldLegend>
        {schema.description ? <FieldDescription id={descriptionId}>{schema.description}</FieldDescription> : null}
        {items.map((item, index) => (
          <div className="flex flex-wrap items-start gap-2 border-l-2 border-border bg-muted/30 p-2" key={index}>
            <div className="min-w-0 flex-1 basis-64">
              <SchemaField
                {...props}
                schema={itemSchema}
                path={[...path, index]}
                name={`${label} ${index + 1}`}
                value={item}
                present
                required
                onChange={(next) => onChange(updateAt(items, [index], next))}
                onUnset={undefined}
              />
            </div>
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={disabled || (schema.minItems !== undefined && items.length <= schema.minItems)}
              onClick={() => onChange(items.filter((_, at) => at !== index))}
            >remove item</Button>
          </div>
        ))}
        <FieldShell examples={examples} controls={<>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={disabled || (schema.maxItems !== undefined && items.length >= schema.maxItems)}
            onClick={() => onChange([...items, defaultValue(root, itemSchema, true)])}
          >add item</Button>
          {nullToggle}{unsetToggle}
        </>}>{items.length === 0 ? <FieldDescription>No items.</FieldDescription> : null}</FieldShell>
      </FieldSet>
    );
  }

  if (type === "object") {
    const object = value && typeof value === "object" && !Array.isArray(value)
      ? value as Record<string, unknown>
      : {};
    const properties = schema.properties ?? {};
    const dynamicSchema = schema.additionalProperties === true
      ? {}
      : (typeof schema.additionalProperties === "object" ? schema.additionalProperties : null);
    const dynamicKeys = dynamicSchema ? Object.keys(object).filter((key) => !(key in properties)) : [];
    return (
      <FieldSet className="rounded-lg border border-border bg-muted/20 p-3">
        <FieldLegend>{label}</FieldLegend>
        {schema.description ? <FieldDescription id={descriptionId}>{schema.description}</FieldDescription> : null}
        {Object.entries(properties).map(([childName, childSchema]) => (
          <SchemaField
            key={childName}
            {...props}
            schema={childSchema}
            path={[...path, childName]}
            name={childName}
            value={object[childName]}
            present={Object.prototype.hasOwnProperty.call(object, childName)}
            required={schema.required?.includes(childName) ?? false}
            onChange={(next) => onChange(updateAt(object, [childName], next))}
            onUnset={() => onChange(unsetAt(object, [childName]))}
          />
        ))}
        {dynamicKeys.map((key) => (
          <div className="flex flex-wrap items-start gap-2 border-l-2 border-border bg-muted/30 p-2" key={key}>
            <Field className="min-w-40 flex-1">
              <FieldLabel htmlFor={`${id}-${key}-key`}>key</FieldLabel>
              <Input id={`${id}-${key}-key`} defaultValue={key} disabled={disabled} onBlur={(event) => {
                const nextKey = event.target.value.trim();
                if (!nextKey || nextKey === key) {
                  event.target.value = key;
                  return;
                }
                if (nextKey in object) {
                  event.target.value = key;
                  return;
                }
                const renamed = { ...object, [nextKey]: object[key] };
                delete renamed[key];
                onChange(renamed);
              }} />
            </Field>
            <div className="min-w-0 flex-1 basis-64">
              <SchemaField
                {...props}
                schema={dynamicSchema ?? {}}
                path={[...path, key]}
                name={key}
                value={object[key]}
                present
                required
                onChange={(next) => onChange(updateAt(object, [key], next))}
              />
            </div>
            <Button type="button" variant="outline" size="xs" disabled={disabled} onClick={() => {
              const removed = { ...object };
              delete removed[key];
              onChange(removed);
            }}>remove value</Button>
          </div>
        ))}
        <FieldShell examples={examples} controls={<>
          {dynamicSchema ? <Button type="button" variant="outline" size="xs" disabled={disabled} onClick={() => {
            let index = dynamicKeys.length + 1;
            while (`key_${index}` in object) index += 1;
            onChange({ ...object, [`key_${index}`]: defaultValue(root, dynamicSchema, true) });
          }}>add value</Button> : null}
          {nullToggle}{unsetToggle}
        </>}>{Object.keys(properties).length === 0 && dynamicKeys.length === 0 ? <FieldDescription>No declared fields.</FieldDescription> : null}</FieldShell>
      </FieldSet>
    );
  }

  if (isBinary(schema)) {
    return (
      <Field className="border-b border-border/60 pb-3">
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        <Input
          id={id}
          type="file"
          required={required}
          aria-describedby={descriptionId}
          disabled={disabled}
          className="h-auto py-2"
          onChange={(event: ChangeEvent<HTMLInputElement>) => onChange(event.target.files?.[0])}
        />
        <FieldDescription>{isFile(value) ? value.name : "No file selected."}</FieldDescription>
        {schema.description ? <FieldDescription id={descriptionId}>{schema.description}</FieldDescription> : null}
        <FieldShell examples={examples} controls={<>{nullToggle}{unsetToggle}</>}>{null}</FieldShell>
      </Field>
    );
  }

  if (type === "number" || type === "integer" || type === "string") {
    const numeric = type !== "string";
    const secure = type === "string" && schema.writeOnly === true;
    const longText = type === "string" && !secure && (schema.maxLength ?? 0) > 1000;
    const common = {
      id,
      required,
      disabled,
      minLength: schema.minLength,
      maxLength: schema.maxLength,
      pattern: schema.pattern,
      "aria-describedby": descriptionId,
    };
    return (
      <Field className="border-b border-border/60 pb-3">
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        {numeric ? (
          <Input
            {...common}
            type="number"
            step={type === "integer" ? 1 : "any"}
            min={schema.minimum}
            max={schema.maximum}
            value={typeof value === "number" && Number.isFinite(value) ? value : ""}
            onChange={(event) => onChange(event.target.value === "" ? undefined : event.target.valueAsNumber)}
          />
        ) : longText ? (
          <Textarea {...common} className="min-h-24" value={typeof value === "string" ? value : ""} onChange={(event) => onChange(event.target.value)} />
        ) : (
          <Input
            {...common}
            type={secure ? "password" : "text"}
            autoComplete={secure ? "off" : undefined}
            value={typeof value === "string" ? value : ""}
            onChange={(event) => onChange(event.target.value)}
          />
        )}
        {secure ? <FieldDescription>{OPERATION_SECURE_INPUT_HELP}</FieldDescription> : null}
        {schema.description ? <FieldDescription id={descriptionId}>{schema.description}</FieldDescription> : null}
        <FieldShell examples={examples} controls={<>{nullToggle}{unsetToggle}</>}>{null}</FieldShell>
      </Field>
    );
  }

  return <>
    <JsonValueField label={label} value={value} onChange={onChange} description={schema.description} disabled={disabled} />
    <FieldShell examples={examples} controls={<>{nullToggle}{unsetToggle}</>}>{null}</FieldShell>
  </>;
}

export default function OperationSchemaForm({ root, value, onChange, disabled = false, showErrors = false }: {
  root: JsonSchema;
  value: Record<string, unknown>;
  onChange: (value: Record<string, unknown>) => void;
  disabled?: boolean;
  showErrors?: boolean;
}): JSX.Element {
  let errors: string[];
  try {
    errors = validateOperationArguments(root, value);
  } catch (error) {
    errors = [error instanceof Error ? error.message : "The operation schema is invalid."];
  }
  return (
    <FieldSet disabled={disabled} className="min-w-0 border-0 p-0">
      <FieldGroup>
        <SchemaField
          root={root}
          schema={root}
          path={[]}
          name="arguments"
          value={value}
          present
          required
          disabled={disabled}
          onChange={(next) => onChange(next && typeof next === "object" && !Array.isArray(next) ? next as Record<string, unknown> : {})}
        />
        {showErrors && errors.length > 0 ? (
          <Alert variant="destructive">
            <AlertTitle>Correct the operation arguments:</AlertTitle>
            <AlertDescription>
              <ul className="ml-4 mt-1 list-disc">
                {errors.map((error, index) => <li key={`${index}:${error}`}>{error}</li>)}
              </ul>
            </AlertDescription>
          </Alert>
        ) : null}
      </FieldGroup>
    </FieldSet>
  );
}
