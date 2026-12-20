import { useId } from "react";
import type { RefObject } from "react";

import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
  FieldTitle,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

import type { IcuHubCredential, JsonSchema } from "../api/icuhub";

export type SecretInputMap = Map<string, HTMLInputElement | null>;

type Normalized = { schema: JsonSchema; nullable: boolean };

function resolveLocal(root: JsonSchema, input: JsonSchema, seen: Set<string>): JsonSchema {
  if (!input.$ref) return input;
  const ref = input.$ref;
  if (!ref.startsWith("#/$defs/") || seen.has(ref)) throw new Error("unsupported-schema: invalid or cyclic reference");
  const name = ref.slice("#/$defs/".length);
  const target = root.$defs?.[name];
  if (!target || name.includes("/")) throw new Error("unsupported-schema: unknown local reference");
  const nextSeen = new Set(seen);
  nextSeen.add(ref);
  return { ...resolveLocal(root, target, nextSeen), ...input, $ref: undefined };
}

function normalize(root: JsonSchema, input: JsonSchema): Normalized {
  let resolved = resolveLocal(root, input, new Set());
  let nullable = false;
  if (Array.isArray(resolved.type)) {
    const nonNull = resolved.type.filter((variant) => variant !== "null");
    nullable = resolved.type.includes("null");
    if (nonNull.length !== 1 || nonNull.length + (nullable ? 1 : 0) !== resolved.type.length) {
      throw new Error("unsupported-schema: only single-type nullable unions are supported");
    }
    resolved = { ...resolved, type: nonNull[0] };
  }
  if (resolved.anyOf) {
    const nonNull = resolved.anyOf.filter((variant) => variant.type !== "null");
    if (resolved.anyOf.length !== 2 || nonNull.length !== 1) {
      throw new Error("unsupported-schema: only explicit nullable variants are supported");
    }
    const { anyOf: _variants, ...constraints } = resolved;
    const variant = normalize(root, nonNull[0]);
    return {
      schema: { ...variant.schema, ...constraints },
      nullable: true,
    };
  }
  return { schema: resolved, nullable };
}

function isSecret(root: JsonSchema, schema: JsonSchema): boolean {
  return normalize(root, schema).schema.writeOnly === true;
}

function requiredWhenRule(input: JsonSchema): { field: string; equals: unknown } | null {
  const rule = input["x-required-when"];
  if (rule === undefined) return null;
  if (
    !rule
    || typeof rule !== "object"
    || Array.isArray(rule)
    || typeof rule.field !== "string"
    || !rule.field
    || !Object.prototype.hasOwnProperty.call(rule, "equals")
  ) {
    throw new Error("unsupported-schema: invalid x-required-when");
  }
  return rule;
}

export function isSecretFieldRequired(
  root: JsonSchema,
  name: string,
  value: Record<string, unknown>,
): boolean {
  if (root.required?.includes(name)) return true;
  const input = root.properties?.[name];
  if (!input) return false;
  const rule = requiredWhenRule(input);
  if (rule === null) return false;
  const controllerValue = Object.prototype.hasOwnProperty.call(value, rule.field)
    ? value[rule.field]
    : root.properties?.[rule.field]?.default;
  return Object.is(controllerValue, rule.equals);
}

export function secretFieldLabel(root: JsonSchema, name: string): string {
  const outerTitle = root.properties?.[name]?.title?.trim();
  if (
    outerTitle
    && !/secret[\s_-]*ref|\bref(?:erence)?\b|\bbroker\b/i.test(outerTitle)
    && !(outerTitle === name && name.includes("_"))
  ) {
    return outerTitle;
  }
  return name.split(/[_-]+/).filter(Boolean).map((part, index) => {
    const lower = part.toLowerCase();
    if (lower === "api") return "API";
    if (lower === "url") return "URL";
    if (lower === "id") return "ID";
    if (lower === "oauth") return "OAuth";
    return index === 0 ? lower.charAt(0).toUpperCase() + lower.slice(1) : lower;
  }).join(" ");
}

function validateNode(root: JsonSchema, input: JsonSchema, path: string[], seen: Set<string>): void {
  requiredWhenRule(input);
  const { schema } = normalize(root, input);
  if (schema.oneOf || schema.allOf) throw new Error("unsupported-schema: composition requires an explicit manifest variant");
  if (isSecret(root, input)) {
    if (path.length !== 1) throw new Error("unsupported-schema: nested credential fields are not supported");
    return;
  }
  if (schema.$ref) {
    if (seen.has(schema.$ref)) throw new Error("unsupported-schema: recursive configuration");
    seen.add(schema.$ref);
  }
  if (schema.type === "object") {
    for (const [name, child] of Object.entries(schema.properties ?? {})) {
      validateNode(root, child, [...path, name], new Set(seen));
    }
    if (schema.additionalProperties === true) {
      throw new Error("unsupported-schema: untyped object values");
    }
    if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
      validateNode(root, schema.additionalProperties, [...path, "*"], new Set(seen));
    }
  } else if (schema.type === "array") {
    if (!schema.items) throw new Error("unsupported-schema: array item schema is missing");
    validateNode(root, schema.items, [...path, "*"], new Set(seen));
  } else if (!schema.type && !schema.enum && schema.const === undefined) {
    throw new Error("unsupported-schema: field type is missing");
  }
}

function defaultFor(root: JsonSchema, input: JsonSchema, required: boolean): unknown {
  const { schema, nullable } = normalize(root, input);
  if (schema.default !== undefined) return schema.default;
  if (schema.const !== undefined) return schema.const;
  if (schema.enum?.length) return required || schema.enum.length === 1 ? schema.enum[0] : undefined;
  if (schema.type === "object") {
    const output: Record<string, unknown> = {};
    for (const [name, child] of Object.entries(schema.properties ?? {})) {
      if (isSecret(root, child)) continue;
      const childRequired = schema.required?.includes(name) ?? false;
      if (childRequired) output[name] = defaultFor(root, child, true);
    }
    if (Object.keys(output).length > 0 || required) return output;
    return undefined;
  }
  if (schema.type === "array") return required ? [] : undefined;
  if (nullable) return null;
  if (schema.type === "boolean") return required ? false : undefined;
  if (schema.type === "number" || schema.type === "integer") return required ? 0 : undefined;
  return required ? "" : undefined;
}

export function initialConfig(root: JsonSchema): Record<string, unknown> {
  validateNode(root, root, [], new Set());
  const value = defaultFor(root, root, true);
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

export function secretFieldNames(root: JsonSchema): string[] {
  validateNode(root, root, [], new Set());
  return Object.entries(root.properties ?? {})
    .filter(([, child]) => isSecret(root, child))
    .map(([name]) => name);
}

export interface ConfigIssue {
  path: Array<string | number>;
  label: string;
  reason: string;
}

function pathLabel(root: JsonSchema, path: Array<string | number>): string {
  if (path.length === 0) return "Configuration";
  const labels: string[] = [];
  let current = root;
  for (const part of path) {
    const schema = normalize(root, current).schema;
    if (typeof part === "number") {
      labels.push(`Item ${part + 1}`);
      current = schema.items ?? {};
      continue;
    }
    const child = schema.properties?.[part]
      ?? (typeof schema.additionalProperties === "object" ? schema.additionalProperties : {});
    labels.push(labelFor(part, normalize(root, child).schema));
    current = child;
  }
  return labels.join(" › ");
}

function isHttpUrlField(path: Array<string | number>, schema: JsonSchema): boolean {
  const name = path.filter((part): part is string => typeof part === "string").at(-1) ?? "";
  return schema.format === "uri" || schema.format === "url" || /(?:^|_)url$/i.test(name);
}

function validHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

/** Validate constraints that native controls cannot enforce and return each
 * failure at its exact field path so the form can render it beside the
 * control. Messages intentionally use operator language, never schema keys. */
export function validateConfigIssues(root: JsonSchema, value: Record<string, unknown>): ConfigIssue[] {
  validateNode(root, root, [], new Set());
  const issues: ConfigIssue[] = [];

  const visit = (input: JsonSchema, current: unknown, path: Array<string | number>, present: boolean, required: boolean): void => {
    const normalized = normalize(root, input);
    const schema = normalized.schema;
    const label = pathLabel(root, path);
    const fail = (reason: string) => issues.push({ path: [...path], label, reason });
    if (isSecret(root, input)) return;
    if (!present) {
      if (required) fail("is required.");
      return;
    }
    if (current === undefined) {
      fail("must have a value or be removed.");
      return;
    }
    if (current === null) {
      if (!normalized.nullable) fail("must have a value.");
      return;
    }
    if (schema.const !== undefined && !Object.is(current, schema.const)) {
      fail("must use the fixed value shown.");
    }
    if (schema.enum && !schema.enum.some((option) => Object.is(current, option))) {
      fail("must be one of the listed choices.");
    }
    if (schema.type === "object") {
      if (!current || typeof current !== "object" || Array.isArray(current)) {
        fail("must be a group of settings.");
        return;
      }
      const object = current as Record<string, unknown>;
      for (const [name, child] of Object.entries(schema.properties ?? {})) {
        visit(child, object[name], [...path, name], Object.prototype.hasOwnProperty.call(object, name), schema.required?.includes(name) ?? false);
      }
      return;
    }
    if (schema.type === "array") {
      if (!Array.isArray(current)) {
        fail("must be a list.");
        return;
      }
      if (schema.minItems !== undefined && current.length < schema.minItems) {
        const missing = schema.minItems - current.length;
        fail(`must contain at least ${schema.minItems} item${schema.minItems === 1 ? "" : "s"}; add ${missing} more.`);
      }
      if (schema.maxItems !== undefined && current.length > schema.maxItems) {
        fail(`must contain no more than ${schema.maxItems} items.`);
      }
      current.forEach((item, index) => visit(schema.items ?? {}, item, [...path, index], true, true));
      return;
    }
    if (schema.type === "number" || schema.type === "integer") {
      if (typeof current !== "number" || !Number.isFinite(current) || (schema.type === "integer" && !Number.isInteger(current))) {
        fail(schema.type === "integer" ? "must be a whole number." : "must be a finite number.");
        return;
      }
      if (schema.minimum !== undefined && current < schema.minimum) fail(`must be at least ${schema.minimum}.`);
      if (schema.maximum !== undefined && current > schema.maximum) fail(`must be at most ${schema.maximum}.`);
      if (schema.exclusiveMinimum !== undefined && current <= schema.exclusiveMinimum) {
        fail(`must be greater than ${schema.exclusiveMinimum}.`);
      }
      if (schema.exclusiveMaximum !== undefined && current >= schema.exclusiveMaximum) {
        fail(`must be less than ${schema.exclusiveMaximum}.`);
      }
      return;
    }
    if (schema.type === "boolean") {
      if (typeof current !== "boolean") fail("must be either on or off.");
      return;
    }
    if (schema.type === "string") {
      if (typeof current !== "string") {
        fail("must be text.");
        return;
      }
      if (required && current.trim() === "") {
        fail("is required.");
        return;
      }
      if (schema.minLength !== undefined && current.length < schema.minLength) {
        fail(`must be at least ${schema.minLength} characters.`);
      }
      if (schema.maxLength !== undefined && current.length > schema.maxLength) {
        fail(`must be no more than ${schema.maxLength} characters.`);
      }
      if (current && isHttpUrlField(path, schema) && !validHttpUrl(current)) {
        fail("must be a valid URL beginning with http:// or https://.");
      }
    }
  };

  visit(root, value, [], true, true);
  return issues;
}

export function validateConfig(root: JsonSchema, value: Record<string, unknown>): string[] {
  return validateConfigIssues(root, value).map((issue) => `${issue.label}: ${issue.reason}`);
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

function labelFor(name: string, schema: JsonSchema): string {
  const title = schema.title?.trim();
  if (title) return title;
  return name.split(/[_-]+/).filter(Boolean).map((part, index) => {
    const lower = part.toLowerCase();
    if (lower === "api") return "API";
    if (lower === "url") return "URL";
    if (lower === "id") return "ID";
    if (lower === "oauth") return "OAuth";
    if (lower === "ssc") return "SSC";
    return index === 0 ? lower.charAt(0).toUpperCase() + lower.slice(1) : lower;
  }).join(" ");
}

function requiredMark(required: boolean) {
  return required ? <span aria-hidden="true" className="ml-1 font-normal text-destructive">(required)</span> : null;
}

interface FieldProps {
  root: JsonSchema;
  schema: JsonSchema;
  path: Array<string | number>;
  name: string;
  value: unknown;
  present: boolean;
  required: boolean;
  issues: ConfigIssue[];
  secretKeyPrefix: string;
  secretValuePresence: Readonly<Record<string, boolean>>;
  secretNamePresence: Readonly<Record<string, boolean>>;
  onSecretValuePresenceChange: (field: string, present: boolean) => void;
  onSecretNamePresenceChange: (field: string, present: boolean) => void;
  secretInputs: RefObject<SecretInputMap>;
  secretNameInputs: RefObject<SecretInputMap>;
  credentials: IcuHubCredential[];
  secretSelections: Readonly<Record<string, string>>;
  onSecretSelectionChange: (field: string, credentialId: string) => void;
  onChange: (value: unknown) => void;
  onUnset?: () => void;
  disabled?: boolean;
}

function SchemaField(props: FieldProps) {
  const { root, path, name, value, present, required, onChange, onUnset } = props;
  const normalized = normalize(root, props.schema);
  const schema = normalized.schema;
  const id = `icuhub-field-${path.map((part) => String(part)).join("-")}`;
  const label = labelFor(name, schema);
  const fieldIssue = props.issues.find((issue) => (
    issue.path.length === path.length && issue.path.every((part, index) => part === path[index])
  ));
  const errorId = fieldIssue ? `${id}-error` : undefined;
  const descriptionId = schema.description ? `${id}-description` : undefined;
  const describedBy = [descriptionId, errorId].filter(Boolean).join(" ") || undefined;
  const fieldError = fieldIssue ? (
    <FieldDescription id={errorId} className="text-destructive">{fieldIssue.label}: {fieldIssue.reason}</FieldDescription>
  ) : null;
  const secretKey = `${props.secretKeyPrefix}${name}`;

  if (isSecret(root, props.schema)) {
    const secretLabel = secretFieldLabel(root, name);
    const requiredWhen = requiredWhenRule(props.schema);
    const requirementId = requiredWhen ? `${id}-requirement` : undefined;
    const selectedCredentialId = props.secretSelections[name] ?? "";
    const availableCredentials = props.credentials.filter((credential) => credential.fieldName === name);
    const hasValue = props.secretValuePresence[name] === true;
    const hasName = props.secretNamePresence[name] === true;
    let secretError = "";
    if (!selectedCredentialId && !hasValue && required) {
      secretError = "choose a saved credential or enter a new secret.";
    } else if (!selectedCredentialId && !hasValue && hasName) {
      secretError = "enter a secret value for the new secret.";
    } else if (!selectedCredentialId && hasValue && !hasName) {
      secretError = "enter a name for the new secret.";
    }
    const secretErrorId = secretError ? `${id}-error` : undefined;
    const secretDescribedBy = [requirementId, secretErrorId].filter(Boolean).join(" ") || undefined;
    return (
      <Field className="rounded-lg border border-border p-3" aria-label={`${secretLabel} credential`}>
        <FieldLabel htmlFor={`${id}-source`}>Saved credential{requiredMark(required)}</FieldLabel>
        <Select
          disabled={props.disabled}
          value={selectedCredentialId || null}
          onValueChange={(credentialId: string | null) => props.onSecretSelectionChange(name, credentialId ?? "")}
        >
          <SelectTrigger
            id={`${id}-source`}
            className="w-full justify-between"
            aria-label="Saved credential"
            aria-describedby={secretDescribedBy}
            aria-invalid={Boolean(secretError)}
          >
            <SelectValue placeholder="Create new secret" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={null}>Create new secret</SelectItem>
            {availableCredentials.map((credential) => (
              <SelectItem key={credential.id} value={credential.id}>
                {credential.name} · {credential.connectionName}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {selectedCredentialId ? null : (
          <>
            <FieldLabel htmlFor={id}>{secretLabel}{requiredMark(required)}</FieldLabel>
            <Input
              id={id}
              aria-label={secretLabel}
              disabled={props.disabled}
              type="password"
              autoComplete="new-password"
              required={required}
              minLength={schema.minLength}
              maxLength={schema.maxLength}
              pattern={schema.pattern}
              aria-describedby={secretDescribedBy}
              aria-invalid={Boolean(secretError)}
              onChange={(event) => props.onSecretValuePresenceChange(name, Boolean(event.target.value))}
              ref={(element) => {
                props.secretInputs.current.set(secretKey, element);
              }}
            />
            <FieldLabel htmlFor={`${id}-name`}>Secret name{requiredMark(required || hasValue)}</FieldLabel>
            <Input
              id={`${id}-name`}
              aria-label="Secret name"
              disabled={props.disabled}
              type="text"
              autoComplete="off"
              required={required || hasValue}
              aria-describedby={secretDescribedBy}
              aria-invalid={Boolean(secretError)}
              onChange={(event) => props.onSecretNamePresenceChange(name, Boolean(event.target.value.trim()))}
              ref={(element) => {
                props.secretNameInputs.current.set(secretKey, element);
              }}
            />
          </>
        )}
        {requiredWhen ? <FieldDescription id={requirementId}>Required for the selected authentication method.</FieldDescription> : null}
        {secretError ? <FieldDescription id={secretErrorId} className="text-destructive">{secretLabel}: {secretError}</FieldDescription> : null}
      </Field>
    );
  }

  const nullToggleId = `${id}-empty`;
  const nullToggle = normalized.nullable ? (
    <Field orientation="horizontal" className="min-h-6 w-fit">
      <Checkbox
        id={nullToggleId}
        className="size-6"
        aria-label={`${label}: no value`}
        disabled={props.disabled}
        checked={value === null}
        onCheckedChange={(checked) => onChange(checked ? null : defaultFor(root, schema, true))}
      />
      <FieldLabel htmlFor={nullToggleId}>No value</FieldLabel>
    </Field>
  ) : null;
  const unsetToggle = !required && onUnset ? (
    <Button type="button" variant="link" size="sm" className="h-auto min-h-6 w-fit px-0" disabled={props.disabled} onClick={onUnset}>Remove {label}</Button>
  ) : null;
  if (!required && !present) {
    return (
      <Field>
        <div className="flex flex-wrap items-center gap-2">
          <FieldTitle>{label}</FieldTitle>
          <Button type="button" variant="outline" size="sm" disabled={props.disabled} onClick={() => onChange(defaultFor(root, props.schema, true))}>Add {label}</Button>
        </div>
        {nullToggle}
        {fieldError}
      </Field>
    );
  }
  if (value === null) {
    return <Field><FieldTitle>{label}{requiredMark(required)}</FieldTitle>{nullToggle}{unsetToggle}{fieldError}</Field>;
  }

  if (schema.const !== undefined) {
    return (
      <Field>
        <div className="flex flex-wrap items-center gap-2">
          <FieldTitle>{label}{requiredMark(required)}</FieldTitle>
          <Badge variant="outline"><code>{String(schema.const)}</code></Badge>
        </div>
        {unsetToggle}
        {fieldError}
      </Field>
    );
  }

  if (schema.enum) {
    const selected = schema.enum.findIndex((option) => Object.is(option, value));
    if (schema.enum.length <= 4) {
      const labelId = `${id}-label`;
      return (
        <Field>
          <FieldLabel id={labelId}>{label}{requiredMark(required)}</FieldLabel>
          <RadioGroup
            aria-label={label}
            disabled={props.disabled}
            required={required}
            value={selected >= 0 ? String(selected) : undefined}
            onValueChange={(next: string) => onChange(schema.enum?.[Number(next)])}
          >
            {schema.enum.map((option, index) => {
              const optionId = `${id}-${index}`;
              return (
                <Field orientation="horizontal" className="min-h-6" key={index}>
                  <RadioGroupItem className="size-6" id={optionId} value={String(index)} aria-label={String(option)} />
                  <FieldLabel htmlFor={optionId}>{String(option)}</FieldLabel>
                </Field>
              );
            })}
          </RadioGroup>
          {nullToggle}
          {unsetToggle}
          {fieldError}
        </Field>
      );
    }
    return (
      <Field>
        <FieldLabel htmlFor={id}>{label}{requiredMark(required)}</FieldLabel>
        <Select
          required={required}
          disabled={props.disabled}
          value={selected >= 0 ? String(selected) : null}
          onValueChange={(next: string | null) => {
            if (next !== null) onChange(schema.enum?.[Number(next)]);
          }}
        >
          <SelectTrigger id={id} className="w-full justify-between" aria-label={label} aria-describedby={describedBy} aria-invalid={Boolean(fieldIssue)}>
            <SelectValue placeholder={`Select ${label}`} />
          </SelectTrigger>
          <SelectContent>
            {schema.enum.map((option, index) => <SelectItem key={index} value={String(index)}>{String(option)}</SelectItem>)}
          </SelectContent>
        </Select>
        {nullToggle}
        {unsetToggle}
        {fieldError}
      </Field>
    );
  }

  if (schema.type === "boolean") {
    return (
      <Field>
        <Field orientation="horizontal" className="min-h-6">
          <Checkbox
            id={id}
            className="size-6"
            aria-label={label}
            disabled={props.disabled}
            checked={value === true}
            required={required}
            aria-describedby={describedBy}
            aria-invalid={Boolean(fieldIssue)}
            onCheckedChange={(checked) => onChange(checked)}
          />
          <FieldLabel htmlFor={id}>{label}{requiredMark(required)}</FieldLabel>
        </Field>
        {schema.description ? <FieldDescription id={descriptionId}>{schema.description}</FieldDescription> : null}
        {nullToggle}
        {unsetToggle}
        {fieldError}
      </Field>
    );
  }

  if (schema.type === "array") {
    const items = Array.isArray(value) ? value : [];
    return (
      <FieldSet className="rounded-lg border border-border p-3">
        <FieldLegend>{label}{requiredMark(required)}</FieldLegend>
        {schema.description ? <FieldDescription id={descriptionId}>{schema.description}</FieldDescription> : null}
        {items.map((item, index) => (
          <div className="flex flex-col gap-2 rounded-lg bg-muted/30 p-3 sm:flex-row sm:items-start" key={index}>
            <div className="min-w-0 flex-1">
              <SchemaField
                {...props}
                schema={schema.items ?? {}}
                path={[...path, index]}
                name={`${name} ${index + 1}`}
                value={item}
                present
                required
                onChange={(next) => onChange(updateAt(items, [index], next))}
              />
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="w-fit"
              disabled={props.disabled || (schema.minItems !== undefined && items.length <= schema.minItems)}
              onClick={() => onChange(items.filter((_, at) => at !== index))}
            >Remove</Button>
          </div>
        ))}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="w-fit"
          disabled={props.disabled || (schema.maxItems !== undefined && items.length >= schema.maxItems)}
          onClick={() => onChange([...items, defaultFor(root, schema.items ?? {}, true)])}
        >
          Add {label}
        </Button>
        {nullToggle}
        {unsetToggle}
        {fieldError}
      </FieldSet>
    );
  }

  if (schema.type === "object") {
    const object = value && typeof value === "object" && !Array.isArray(value)
      ? value as Record<string, unknown>
      : {};
    const dynamicSchema = typeof schema.additionalProperties === "object" ? schema.additionalProperties : null;
    const fixedNames = new Set(Object.keys(schema.properties ?? {}));
    const dynamicKeys = dynamicSchema ? Object.keys(object).filter((key) => !fixedNames.has(key)) : [];
    const accordionValue = `${id}-details`;
    return (
      <FieldSet className="rounded-lg border border-border p-3">
        <FieldLegend className="sr-only">{label}</FieldLegend>
        <Accordion defaultValue={[accordionValue]}>
          <AccordionItem value={accordionValue} className="border-b-0">
            <AccordionTrigger className="py-0 hover:no-underline">{label}{requiredMark(required)}</AccordionTrigger>
            <AccordionContent className="pt-3">
              <FieldGroup>
                {schema.description ? <FieldDescription id={descriptionId}>{schema.description}</FieldDescription> : null}
                {Object.entries(schema.properties ?? {}).map(([childName, childSchema]) => (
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
                  <div className="grid gap-3 rounded-lg bg-muted/30 p-3" key={key}>
                    <Field>
                      <FieldLabel htmlFor={`${id}-${key}-key`}>Setting name</FieldLabel>
                      <Input
                        id={`${id}-${key}-key`}
                        disabled={props.disabled}
                        defaultValue={key}
                        required
                        onBlur={(event) => {
                          const nextKey = event.target.value;
                          if (nextKey === key) return;
                          if (!nextKey || nextKey in object) {
                            event.target.value = key;
                            return;
                          }
                          const renamed = { ...object };
                          renamed[nextKey] = renamed[key];
                          delete renamed[key];
                          onChange(renamed);
                        }}
                      />
                    </Field>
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
                    <Button type="button" variant="outline" size="sm" className="w-fit" disabled={props.disabled} onClick={() => {
                      const removed = { ...object };
                      delete removed[key];
                      onChange(removed);
                    }}>Remove</Button>
                  </div>
                ))}
                {dynamicSchema ? (
                  <Button type="button" variant="outline" size="sm" className="w-fit" disabled={props.disabled} onClick={() => {
                    let index = dynamicKeys.length + 1;
                    while (`key-${index}` in object) index += 1;
                    onChange({ ...object, [`key-${index}`]: defaultFor(root, dynamicSchema, true) });
                  }}>Add {label}</Button>
                ) : null}
              </FieldGroup>
            </AccordionContent>
          </AccordionItem>
        </Accordion>
        {nullToggle}
        {unsetToggle}
        {fieldError}
      </FieldSet>
    );
  }

  const numeric = schema.type === "integer" || schema.type === "number";
  const common = {
    id,
    "aria-label": label,
    disabled: props.disabled,
    required,
    minLength: schema.minLength,
    maxLength: schema.maxLength,
    pattern: schema.pattern,
    "aria-describedby": describedBy,
    "aria-invalid": Boolean(fieldIssue),
  };
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}{requiredMark(required)}</FieldLabel>
      {numeric ? (
        <Input
          {...common}
          type="number"
          step={schema.type === "integer" ? 1 : "any"}
          min={schema.minimum}
          max={schema.maximum}
          value={typeof value === "number" ? value : ""}
          onChange={(event) => onChange(event.target.value === "" ? undefined : event.target.valueAsNumber)}
        />
      ) : (schema.maxLength ?? 0) > 1000 ? (
        <Textarea
          {...common}
          value={typeof value === "string" ? value : ""}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <Input
          {...common}
          type={isHttpUrlField(path, schema) ? "url" : "text"}
          value={typeof value === "string" ? value : ""}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {schema.description ? <FieldDescription id={descriptionId}>{schema.description}</FieldDescription> : null}
      {schema.exclusiveMinimum !== undefined ? <FieldDescription>Value must be greater than {schema.exclusiveMinimum}.</FieldDescription> : null}
      {schema.exclusiveMaximum !== undefined ? <FieldDescription>Value must be less than {schema.exclusiveMaximum}.</FieldDescription> : null}
      {nullToggle}
      {unsetToggle}
      {fieldError}
    </Field>
  );
}

export default function IcuHubSchemaForm(props: {
  root: JsonSchema;
  value: Record<string, unknown>;
  onChange: (value: Record<string, unknown>) => void;
  secretInputs: RefObject<SecretInputMap>;
  secretNameInputs: RefObject<SecretInputMap>;
  secretKeyPrefix?: string;
  secretValuePresence: Readonly<Record<string, boolean>>;
  secretNamePresence: Readonly<Record<string, boolean>>;
  onSecretValuePresenceChange: (field: string, present: boolean) => void;
  onSecretNamePresenceChange: (field: string, present: boolean) => void;
  credentials: IcuHubCredential[];
  secretSelections: Readonly<Record<string, string>>;
  onSecretSelectionChange: (field: string, credentialId: string) => void;
  disabled?: boolean;
}) {
  const id = useId();
  let issues: ConfigIssue[];
  try {
    issues = validateConfigIssues(props.root, props.value);
  } catch (error) {
    return <Alert variant="destructive"><AlertDescription>{error instanceof Error ? error.message : "This connector configuration cannot be displayed."}</AlertDescription></Alert>;
  }
  return (
    <FieldGroup id={id}>
      {Object.entries(props.root.properties ?? {}).map(([name, schema]) => (
        <SchemaField
          key={name}
          root={props.root}
          schema={schema}
          path={[name]}
          name={name}
          value={props.value[name]}
          present={Object.prototype.hasOwnProperty.call(props.value, name)}
          required={isSecretFieldRequired(props.root, name, props.value)}
          issues={issues}
          secretKeyPrefix={props.secretKeyPrefix ?? ""}
          secretValuePresence={props.secretValuePresence}
          secretNamePresence={props.secretNamePresence}
          onSecretValuePresenceChange={props.onSecretValuePresenceChange}
          onSecretNamePresenceChange={props.onSecretNamePresenceChange}
          secretInputs={props.secretInputs}
          secretNameInputs={props.secretNameInputs}
          credentials={props.credentials}
          secretSelections={props.secretSelections}
          onSecretSelectionChange={props.onSecretSelectionChange}
          disabled={props.disabled}
          onChange={(next) => props.onChange(updateAt(props.value, [name], next) as Record<string, unknown>)}
          onUnset={() => props.onChange(unsetAt(props.value, [name]) as Record<string, unknown>)}
        />
      ))}
    </FieldGroup>
  );
}
