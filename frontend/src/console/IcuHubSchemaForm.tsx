import { useId } from "react";
import type { RefObject } from "react";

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

function pathLabel(path: Array<string | number>): string {
  return path.length ? path.join(".") : "configuration";
}

/** Validate every constraint the form advertises but native controls cannot
 * enforce, notably minItems and exclusive numeric bounds. Optional properties
 * are skipped only when actually absent; an explicit null remains a value and
 * is accepted only for a nullable schema. */
export function validateConfig(root: JsonSchema, value: Record<string, unknown>): string[] {
  validateNode(root, root, [], new Set());
  const errors: string[] = [];

  const visit = (input: JsonSchema, current: unknown, path: Array<string | number>, present: boolean, required: boolean): void => {
    const normalized = normalize(root, input);
    const schema = normalized.schema;
    if (isSecret(root, input)) return;
    if (!present) {
      if (required) errors.push(`${pathLabel(path)} is required.`);
      return;
    }
    if (current === undefined) {
      errors.push(`${pathLabel(path)} must have a value or be unset.`);
      return;
    }
    if (current === null) {
      if (!normalized.nullable) errors.push(`${pathLabel(path)} cannot be null.`);
      return;
    }
    if (schema.const !== undefined && !Object.is(current, schema.const)) {
      errors.push(`${pathLabel(path)} must equal its declared constant.`);
    }
    if (schema.enum && !schema.enum.some((option) => Object.is(current, option))) {
      errors.push(`${pathLabel(path)} must be one of the declared values.`);
    }
    if (schema.type === "object") {
      if (!current || typeof current !== "object" || Array.isArray(current)) {
        errors.push(`${pathLabel(path)} must be an object.`);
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
        errors.push(`${pathLabel(path)} must be an array.`);
        return;
      }
      if (schema.minItems !== undefined && current.length < schema.minItems) {
        errors.push(`${pathLabel(path)} violates minItems ${schema.minItems}; add at least ${schema.minItems - current.length} item(s).`);
      }
      if (schema.maxItems !== undefined && current.length > schema.maxItems) {
        errors.push(`${pathLabel(path)} allows at most ${schema.maxItems} item(s).`);
      }
      current.forEach((item, index) => visit(schema.items ?? {}, item, [...path, index], true, true));
      return;
    }
    if (schema.type === "number" || schema.type === "integer") {
      if (typeof current !== "number" || !Number.isFinite(current) || (schema.type === "integer" && !Number.isInteger(current))) {
        errors.push(`${pathLabel(path)} must be ${schema.type === "integer" ? "an integer" : "a finite number"}.`);
        return;
      }
      if (schema.minimum !== undefined && current < schema.minimum) errors.push(`${pathLabel(path)} must be at least ${schema.minimum}.`);
      if (schema.maximum !== undefined && current > schema.maximum) errors.push(`${pathLabel(path)} must be at most ${schema.maximum}.`);
      if (schema.exclusiveMinimum !== undefined && current <= schema.exclusiveMinimum) {
        errors.push(`${pathLabel(path)} must be greater than exclusiveMinimum ${schema.exclusiveMinimum}.`);
      }
      if (schema.exclusiveMaximum !== undefined && current >= schema.exclusiveMaximum) {
        errors.push(`${pathLabel(path)} must be less than exclusiveMaximum ${schema.exclusiveMaximum}.`);
      }
      return;
    }
    if (schema.type === "boolean") {
      if (typeof current !== "boolean") errors.push(`${pathLabel(path)} must be a boolean.`);
      return;
    }
    if (schema.type === "string") {
      if (typeof current !== "string") {
        errors.push(`${pathLabel(path)} must be a string.`);
        return;
      }
      if (schema.minLength !== undefined && current.length < schema.minLength) errors.push(`${pathLabel(path)} is shorter than minLength ${schema.minLength}.`);
      if (schema.maxLength !== undefined && current.length > schema.maxLength) errors.push(`${pathLabel(path)} is longer than maxLength ${schema.maxLength}.`);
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

function labelFor(name: string, schema: JsonSchema): string {
  return schema.title ?? name.replaceAll("_", " ");
}

interface FieldProps {
  root: JsonSchema;
  schema: JsonSchema;
  path: Array<string | number>;
  name: string;
  value: unknown;
  present: boolean;
  required: boolean;
  secretInputs: RefObject<SecretInputMap>;
  secretNameInputs: RefObject<SecretInputMap>;
  credentials: IcuHubCredential[];
  secretSelections: Readonly<Record<string, string>>;
  onSecretSelectionChange: (field: string, credentialId: string) => void;
  onChange: (value: unknown) => void;
  onUnset?: () => void;
}

function SchemaField(props: FieldProps) {
  const { root, path, name, value, present, required, onChange, onUnset } = props;
  const normalized = normalize(root, props.schema);
  const schema = normalized.schema;
  const id = `icuhub-field-${path.map((part) => String(part)).join("-")}`;
  const label = labelFor(name, schema);
  const descriptionId = schema.description ? `${id}-description` : undefined;

  if (isSecret(root, props.schema)) {
    const secretLabel = secretFieldLabel(root, name);
    const requiredWhen = requiredWhenRule(props.schema);
    const requirementId = requiredWhen ? `${id}-requirement` : undefined;
    const selectedCredentialId = props.secretSelections[name] ?? "";
    const availableCredentials = props.credentials.filter((credential) => credential.fieldName === name);
    return (
      <div className="icuhub-field">
        <label htmlFor={`${id}-source`}>Saved credential</label>
        <select
          id={`${id}-source`}
          value={selectedCredentialId}
          aria-describedby={requirementId}
          onChange={(event) => props.onSecretSelectionChange(name, event.target.value)}
        >
          <option value="">Create new secret</option>
          {availableCredentials.map((credential) => (
            <option key={credential.id} value={credential.id}>
              {credential.name} · {credential.connectionName}
            </option>
          ))}
        </select>
        {selectedCredentialId ? null : (
          <>
            <label htmlFor={id}>{secretLabel}</label>
            <input
              id={id}
              type="password"
              autoComplete="new-password"
              required={required}
              minLength={schema.minLength}
              maxLength={schema.maxLength}
              pattern={schema.pattern}
              aria-describedby={requirementId}
              onChange={(event) => {
                const nameInput = props.secretNameInputs.current.get(name);
                if (nameInput) nameInput.required = required || Boolean(event.target.value);
              }}
              ref={(element) => {
                props.secretInputs.current.set(name, element);
              }}
            />
            <label htmlFor={`${id}-name`}>Secret name</label>
            <input
              id={`${id}-name`}
              type="text"
              autoComplete="off"
              required={required}
              aria-describedby={requirementId}
              ref={(element) => {
                props.secretNameInputs.current.set(name, element);
              }}
            />
          </>
        )}
        {requiredWhen ? <small id={requirementId}>Required for the selected authentication method.</small> : null}
      </div>
    );
  }

  const nullToggle = normalized.nullable ? (
    <label className="icuhub-null-toggle">
      <input
        type="checkbox"
        checked={value === null}
        onChange={(event) => onChange(event.target.checked ? null : defaultFor(root, schema, true))}
      />
      null
    </label>
  ) : null;
  const unsetToggle = !required && onUnset ? (
    <button type="button" onClick={onUnset}>unset {label}</button>
  ) : null;
  if (!required && !present) {
    return (
      <div className="icuhub-field">
        <span>{label}</span>
        <button type="button" onClick={() => onChange(defaultFor(root, props.schema, true))}>set {label}</button>
        {nullToggle}
      </div>
    );
  }
  if (value === null) {
    return <div className="icuhub-field"><span>{label}</span>{nullToggle}{unsetToggle}</div>;
  }

  if (schema.const !== undefined) {
    return (
      <div className="icuhub-field">
        <span>{label}</span>
        <code>{String(schema.const)}</code>
        {unsetToggle}
      </div>
    );
  }

  if (schema.enum) {
    const selected = schema.enum.findIndex((option) => Object.is(option, value));
    return (
      <div className="icuhub-field">
        <label htmlFor={id}>{label}</label>
        <select
          id={id}
          required={required}
          value={selected}
          onChange={(event) => onChange(schema.enum?.[Number(event.target.value)])}
        >
          {schema.enum.map((option, index) => <option key={index} value={index}>{String(option)}</option>)}
        </select>
        {nullToggle}
        {unsetToggle}
      </div>
    );
  }

  if (schema.type === "boolean") {
    return (
      <div className="icuhub-field icuhub-field--boolean">
        <label htmlFor={id}>
          <input id={id} type="checkbox" checked={value === true} onChange={(event) => onChange(event.target.checked)} />
          {label}
        </label>
        {schema.description ? <small>{schema.description}</small> : null}
        {nullToggle}
        {unsetToggle}
      </div>
    );
  }

  if (schema.type === "array") {
    const items = Array.isArray(value) ? value : [];
    return (
      <fieldset className="icuhub-fieldset">
        <legend>{label}</legend>
        {schema.description ? <small>{schema.description}</small> : null}
        {items.map((item, index) => (
          <div className="icuhub-array-row" key={index}>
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
            <button
              type="button"
              disabled={schema.minItems !== undefined && items.length <= schema.minItems}
              onClick={() => onChange(items.filter((_, at) => at !== index))}
            >remove</button>
          </div>
        ))}
        <button
          type="button"
          disabled={schema.maxItems !== undefined && items.length >= schema.maxItems}
          onClick={() => onChange([...items, defaultFor(root, schema.items ?? {}, true)])}
        >
          add {label}
        </button>
        {nullToggle}
        {unsetToggle}
      </fieldset>
    );
  }

  if (schema.type === "object") {
    const object = value && typeof value === "object" && !Array.isArray(value)
      ? value as Record<string, unknown>
      : {};
    const dynamicSchema = typeof schema.additionalProperties === "object" ? schema.additionalProperties : null;
    const fixedNames = new Set(Object.keys(schema.properties ?? {}));
    const dynamicKeys = dynamicSchema ? Object.keys(object).filter((key) => !fixedNames.has(key)) : [];
    return (
      <fieldset className="icuhub-fieldset">
        <legend>{label}</legend>
        {schema.description ? <small>{schema.description}</small> : null}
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
          <div className="icuhub-map-row" key={key}>
            <label>
              key
              <input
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
            </label>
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
            <button type="button" onClick={() => {
              const removed = { ...object };
              delete removed[key];
              onChange(removed);
            }}>remove</button>
          </div>
        ))}
        {dynamicSchema ? (
          <button type="button" onClick={() => {
            let index = dynamicKeys.length + 1;
            while (`key-${index}` in object) index += 1;
            onChange({ ...object, [`key-${index}`]: defaultFor(root, dynamicSchema, true) });
          }}>add {label}</button>
        ) : null}
        {nullToggle}
        {unsetToggle}
      </fieldset>
    );
  }

  const numeric = schema.type === "integer" || schema.type === "number";
  const common = {
    id,
    required,
    minLength: schema.minLength,
    maxLength: schema.maxLength,
    pattern: schema.pattern,
    "aria-describedby": descriptionId,
  };
  return (
    <div className="icuhub-field">
      <label htmlFor={id}>{label}</label>
      {numeric ? (
        <input
          {...common}
          type="number"
          step={schema.type === "integer" ? 1 : "any"}
          min={schema.minimum}
          max={schema.maximum}
          value={typeof value === "number" ? value : ""}
          onChange={(event) => onChange(event.target.value === "" ? undefined : event.target.valueAsNumber)}
        />
      ) : (schema.maxLength ?? 0) > 1000 ? (
        <textarea
          {...common}
          value={typeof value === "string" ? value : ""}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <input
          {...common}
          type="text"
          value={typeof value === "string" ? value : ""}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {schema.description ? <small id={descriptionId}>{schema.description}</small> : null}
      {schema.exclusiveMinimum !== undefined ? <small>Value must be greater than {schema.exclusiveMinimum}.</small> : null}
      {schema.exclusiveMaximum !== undefined ? <small>Value must be less than {schema.exclusiveMaximum}.</small> : null}
      {nullToggle}
      {unsetToggle}
    </div>
  );
}

export default function IcuHubSchemaForm(props: {
  root: JsonSchema;
  value: Record<string, unknown>;
  onChange: (value: Record<string, unknown>) => void;
  secretInputs: RefObject<SecretInputMap>;
  secretNameInputs: RefObject<SecretInputMap>;
  credentials: IcuHubCredential[];
  secretSelections: Readonly<Record<string, string>>;
  onSecretSelectionChange: (field: string, credentialId: string) => void;
}) {
  const id = useId();
  let errors: string[];
  try {
    errors = validateConfig(props.root, props.value);
  } catch (error) {
    return <div role="alert">{error instanceof Error ? error.message : "unsupported-schema"}</div>;
  }
  return (
    <div className="icuhub-schema-form" id={id}>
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
          secretInputs={props.secretInputs}
          secretNameInputs={props.secretNameInputs}
          credentials={props.credentials}
          secretSelections={props.secretSelections}
          onSecretSelectionChange={props.onSecretSelectionChange}
          onChange={(next) => props.onChange(updateAt(props.value, [name], next) as Record<string, unknown>)}
          onUnset={() => props.onChange(unsetAt(props.value, [name]) as Record<string, unknown>)}
        />
      ))}
      {errors.length ? (
        <div role="alert">
          {errors.map((error) => <p key={error}>{error}</p>)}
        </div>
      ) : null}
    </div>
  );
}
