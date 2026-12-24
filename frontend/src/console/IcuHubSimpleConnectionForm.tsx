import { useId } from "react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

import type { ConnectorManifest, JsonSchema } from "../api/icuhub";

export interface SimpleConnectionDraft {
  config: Record<string, unknown>;
  secrets: Record<string, string>;
}

type FieldKind = "url" | "username" | "password" | "token" | "clientId" | "clientSecret";
type RequiredWhen = NonNullable<JsonSchema["x-required-when"]>;

interface SimpleField {
  key: string;
  path: string[];
  schema: JsonSchema;
  kind: FieldKind;
  label: string;
  required: boolean;
  requiredWhen: RequiredWhen | null;
  hidden: boolean;
}

interface UnsupportedRequirement {
  path: string[];
  required: boolean;
  requiredWhen: RequiredWhen | null;
}

interface ManifestAnalysis {
  config: Record<string, unknown>;
  secrets: Record<string, string>;
  fields: SimpleField[];
  unsupported: UnsupportedRequirement[];
  invalid: boolean;
}

const UNAVAILABLE_MESSAGE = "Simple setup is unavailable because this connector requires additional settings that cannot be inferred safely.";
const OMIT = Symbol("omit");

const FIELD_KIND_BY_NAME: Record<string, FieldKind> = {
  url: "url", baseurl: "url", serverurl: "url", serverbaseurl: "url", instanceurl: "url", siteurl: "url",
  serviceurl: "url", apiurl: "url", endpointurl: "url", hosturl: "url", weburl: "url", tenanturl: "url", sscurl: "url",
  username: "username", user: "username", login: "username", loginname: "username", accountname: "username",
  email: "username", emailaddress: "username", useremail: "username", accountemail: "username",
  password: "password", passwd: "password", pwd: "password", userpassword: "password",
  clientid: "clientId", clientsecret: "clientSecret",
  token: "token", apitoken: "token", apikey: "token", accesstoken: "token", bearertoken: "token",
  authtoken: "token", authenticationtoken: "token", personalaccesstoken: "token", privatetoken: "token", pat: "token",
};

function normalizedName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function humanize(value: string): string {
  return value.split(/[/_-]+/).filter(Boolean).map((part) => {
    const lower = part.toLowerCase();
    if (lower === "api") return "API";
    if (lower === "url") return "URL";
    if (lower === "id") return "ID";
    if (lower === "oauth") return "OAuth";
    if (lower === "ssc") return "SSC";
    return lower.charAt(0).toUpperCase() + lower.slice(1);
  }).join(" ");
}

function clone<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => clone(item)) as unknown as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clone(item)])) as unknown as T;
  }
  return value;
}

function hasOwn(value: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function valueAt(root: unknown, path: string[]): unknown {
  let current = root;
  for (const part of path) {
    if (!current || typeof current !== "object" || Array.isArray(current)) return undefined;
    const object = current as Record<string, unknown>;
    if (!hasOwn(object, part)) return undefined;
    current = object[part];
  }
  return current;
}

function setAt(root: Record<string, unknown>, path: string[], value: unknown): void {
  if (path.length === 0) return;
  let current = root;
  for (const part of path.slice(0, -1)) {
    const child = current[part];
    if (!child || typeof child !== "object" || Array.isArray(child)) current[part] = {};
    current = current[part] as Record<string, unknown>;
  }
  current[path[path.length - 1]] = clone(value);
}

function unsetAt(root: Record<string, unknown>, path: string[]): void {
  if (path.length === 0) return;
  let current = root;
  for (const part of path.slice(0, -1)) {
    const child = current[part];
    if (!child || typeof child !== "object" || Array.isArray(child)) return;
    current = child as Record<string, unknown>;
  }
  delete current[path[path.length - 1]];
}

function merge(defaults: Record<string, unknown>, value: Record<string, unknown>): Record<string, unknown> {
  const output = clone(defaults);
  for (const [key, item] of Object.entries(value)) {
    const previous = output[key];
    output[key] = previous && item && typeof previous === "object" && typeof item === "object"
      && !Array.isArray(previous) && !Array.isArray(item)
      ? merge(previous as Record<string, unknown>, item as Record<string, unknown>)
      : clone(item);
  }
  return output;
}

function resolveLocal(root: JsonSchema, input: JsonSchema, seen: Set<string>): JsonSchema {
  if (!input.$ref) return input;
  const ref = input.$ref;
  const name = ref.startsWith("#/$defs/") ? ref.slice("#/$defs/".length) : "";
  if (!name || name.includes("/") || seen.has(ref)) throw new Error("Unsupported schema reference");
  const target = root.$defs?.[name];
  if (!target) throw new Error("Unsupported schema reference");
  const nextSeen = new Set(seen);
  nextSeen.add(ref);
  const { $ref: _reference, ...outer } = input;
  return { ...resolveLocal(root, target, nextSeen), ...outer };
}

function normalize(root: JsonSchema, input: JsonSchema, seen = new Set<string>()): JsonSchema {
  let schema = resolveLocal(root, input, seen);
  if (Array.isArray(schema.type)) {
    const variants = schema.type.filter((variant) => variant !== "null");
    if (variants.length !== 1 || variants.length + (schema.type.includes("null") ? 1 : 0) !== schema.type.length) {
      throw new Error("Unsupported schema union");
    }
    schema = { ...schema, type: variants[0] };
  }
  if (schema.anyOf) {
    const variants = schema.anyOf.filter((variant) => variant.type !== "null");
    if (schema.anyOf.length === 2 && variants.length === 1) {
      const { anyOf: _variants, ...outer } = schema;
      return { ...normalize(root, variants[0], seen), ...outer };
    }
  }
  return schema;
}

function requiredWhen(schema: JsonSchema): RequiredWhen | null {
  const rule = schema["x-required-when"];
  if (rule === undefined) return null;
  if (!rule || typeof rule !== "object" || Array.isArray(rule) || typeof rule.field !== "string"
    || !rule.field || !hasOwn(rule as unknown as Record<string, unknown>, "equals")) {
    throw new Error("Unsupported conditional requirement");
  }
  return rule;
}

function fieldKind(name: string): FieldKind | null {
  const normalized = normalizedName(name);
  return Object.prototype.hasOwnProperty.call(FIELD_KIND_BY_NAME, normalized) ? FIELD_KIND_BY_NAME[normalized] : null;
}

function labelFor(kind: FieldKind, name: string): string {
  if (kind === "url") return "Base URL";
  if (kind === "password") return "Password";
  if (kind === "clientId") return "Client ID";
  if (kind === "clientSecret") return "Client secret";
  if (kind === "username") {
    const normalized = normalizedName(name);
    return normalized.includes("email") ? "Email" : "Username";
  }
  const normalized = normalizedName(name);
  if (normalized === "apitoken") return "API token";
  if (normalized === "apikey") return "API key";
  if (normalized === "accesstoken") return "Access token";
  if (normalized === "bearertoken") return "Bearer token";
  if (normalized === "personalaccesstoken") return "Personal access token";
  if (normalized === "privatetoken") return "Private token";
  if (normalized === "authtoken" || normalized === "authenticationtoken") return "Authentication token";
  return "Token";
}

function applyOperationFlags(
  manifest: ConnectorManifest,
  properties: Record<string, JsonSchema> | undefined,
  config: Record<string, unknown>,
): void {
  if (properties?.write_enabled) {
    config.write_enabled = manifest.operations.some((item) => item.classification.trim().toLowerCase() === "write")
      || manifest.actions.some((item) => item.classification.trim().toLowerCase() !== "destructive");
  }
  if (properties?.destructive_enabled) config.destructive_enabled = false;
}

function analyzeManifest(manifest: ConnectorManifest): ManifestAnalysis {
  const analysis: ManifestAnalysis = { config: {}, secrets: {}, fields: [], unsupported: [], invalid: false };
  const root = manifest.configSchema;

  const walk = (
    input: JsonSchema,
    path: string[],
    required: boolean,
    inherited: { present: boolean; value?: unknown },
    fixed: boolean,
  ): void => {
    const schema = normalize(root, input);
    const rule = requiredWhen(schema);
    const name = path[path.length - 1] ?? "";
    if (path.length === 1 && (name === "write_enabled" || name === "destructive_enabled")) return;
    const kind = name ? fieldKind(name) : null;
    const hasDefault = schema.default !== undefined;
    const hasConst = schema.const !== undefined;
    const hasOwnValue = hasDefault || hasConst;
    const ownValue = hasConst ? schema.const : schema.default;
    const hasValue = hasOwnValue || inherited.present;
    const secret = kind === "password" || kind === "token" || kind === "clientSecret";

    if (secret) {
      const key = path.join(".");
      analysis.secrets[key] = "";
      analysis.fields.push({
        key, path, schema, kind, label: labelFor(kind, name), required, requiredWhen: rule, hidden: false,
      });
      return;
    }

    if (kind) {
      if (hasOwnValue) setAt(analysis.config, path, ownValue);
      else if (required && !inherited.present) setAt(analysis.config, path, "");
      analysis.fields.push({
        key: path.join("."), path, schema, kind, label: labelFor(kind, name), required,
        requiredWhen: rule, hidden: fixed || hasConst,
      });
      return;
    }

    if (schema.oneOf || schema.allOf || (schema.anyOf && !hasValue)) {
      if ((required || rule) && !hasValue) analysis.unsupported.push({ path, required, requiredWhen: rule });
      if (hasOwnValue && schema.writeOnly !== true) setAt(analysis.config, path, ownValue);
      return;
    }

    if (schema.type === "object" || schema.properties) {
      if (hasOwnValue && schema.writeOnly !== true) setAt(analysis.config, path, ownValue);
      else if (required && !inherited.present && path.length > 0) setAt(analysis.config, path, {});
      const inheritedObject = hasOwnValue ? ownValue : inherited.value;
      const object = inheritedObject && typeof inheritedObject === "object" && !Array.isArray(inheritedObject)
        ? inheritedObject as Record<string, unknown>
        : null;
      for (const [childName, child] of Object.entries(schema.properties ?? {})) {
        walk(child, [...path, childName], schema.required?.includes(childName) ?? false, {
          present: object !== null && hasOwn(object, childName),
          value: object?.[childName],
        }, fixed || hasConst);
      }
      return;
    }

    if (hasOwnValue && schema.writeOnly !== true) {
      setAt(analysis.config, path, ownValue);
    } else if ((required || rule) && (!hasValue || schema.writeOnly === true)) {
      analysis.unsupported.push({ path, required, requiredWhen: rule });
    }
  };

  try {
    const schema = normalize(root, root);
    if ((schema.type !== "object" && !schema.properties) || schema.oneOf || schema.allOf) {
      analysis.invalid = true;
      return { ...analysis, config: {}, secrets: {}, fields: [], unsupported: [] };
    }
    const rootValue = schema.const !== undefined ? schema.const : schema.default;
    if (rootValue && typeof rootValue === "object" && !Array.isArray(rootValue)) {
      analysis.config = clone(rootValue as Record<string, unknown>);
    }
    for (const [name, child] of Object.entries(schema.properties ?? {})) {
      const inherited = hasOwn(analysis.config, name)
        ? { present: true, value: analysis.config[name] }
        : { present: false };
      walk(child, [name], schema.required?.includes(name) ?? false, inherited, schema.const !== undefined);
    }
    applyOperationFlags(manifest, schema.properties, analysis.config);
  } catch {
    return { config: {}, secrets: {}, fields: [], unsupported: [], invalid: true };
  }
  return analysis;
}

function effectiveConfig(analysis: ManifestAnalysis, draft: SimpleConnectionDraft): Record<string, unknown> {
  return merge(analysis.config, draft.config);
}

function isRequired(field: { path: string[]; required: boolean; requiredWhen: RequiredWhen | null }, config: Record<string, unknown>): boolean {
  if (field.required) return true;
  if (!field.requiredWhen) return false;
  const controller = [...field.path.slice(0, -1), field.requiredWhen.field];
  return Object.is(valueAt(config, controller), field.requiredWhen.equals);
}

function unavailable(analysis: ManifestAnalysis, config: Record<string, unknown>): boolean {
  return analysis.invalid || analysis.unsupported.some((requirement) => isRequired(requirement, config));
}

function validHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

function fieldError(field: SimpleField, draft: SimpleConnectionDraft, config: Record<string, unknown>): string | null {
  const required = isRequired(field, config);
  const secret = field.kind === "password" || field.kind === "token" || field.kind === "clientSecret";
  if (secret) {
    if (field.kind === "token" && !required) return null;
    const value = draft.secrets[field.key] ?? "";
    return required && value.trim() === "" ? `${field.label} is required.` : null;
  }
  if (field.hidden) return null;
  const value = valueAt(config, field.path);
  if (value === undefined || value === "") {
    return required ? `${field.label} is required.` : null;
  }
  if (typeof value !== "string") return `${field.label} must be text.`;
  if (required && value.trim() === "") return `${field.label} is required.`;
  if (!value) return null;
  if (field.kind === "url" && !validHttpUrl(value)) {
    return "Base URL must be a valid URL beginning with http:// or https://.";
  }
  if (field.label === "Email" && !/^[^\s@]+@[^\s@]+$/.test(value)) {
    return "Email must be a valid email address.";
  }
  if (field.schema.minLength !== undefined && value.length < field.schema.minLength) {
    return `${field.label} must be at least ${field.schema.minLength} characters.`;
  }
  if (field.schema.maxLength !== undefined && value.length > field.schema.maxLength) {
    return `${field.label} must be no more than ${field.schema.maxLength} characters.`;
  }
  if (field.schema.pattern) {
    try {
      if (!new RegExp(field.schema.pattern).test(value)) return `${field.label} has an invalid format.`;
    } catch {
      return `${field.label} has an invalid format.`;
    }
  }
  return null;
}

function pruneEmptyObjects(root: JsonSchema, input: JsonSchema, value: unknown, required: boolean): unknown {
  const schema = normalize(root, input);
  if (!value || typeof value !== "object" || Array.isArray(value) || (schema.type !== "object" && !schema.properties)) return value;
  const output: Record<string, unknown> = {};
  for (const [name, item] of Object.entries(value as Record<string, unknown>)) {
    const child = schema.properties?.[name];
    if (!child) {
      output[name] = item;
      continue;
    }
    const kind = fieldKind(name);
    if (kind === "password" || kind === "token" || kind === "clientSecret") continue;
    const next = pruneEmptyObjects(root, child, item, schema.required?.includes(name) ?? false);
    if (next !== OMIT) output[name] = next;
  }
  if (Object.keys(output).length === 0 && !required && schema.default === undefined && schema.const === undefined) return OMIT;
  return output;
}

export function createSimpleConnectionDraft(manifest: ConnectorManifest): SimpleConnectionDraft {
  const analysis = analyzeManifest(manifest);
  return { config: clone(analysis.config), secrets: clone(analysis.secrets) };
}

export function validateSimpleConnection(manifest: ConnectorManifest, draft: SimpleConnectionDraft): string[] {
  const analysis = analyzeManifest(manifest);
  const config = effectiveConfig(analysis, draft);
  if (unavailable(analysis, config)) return [UNAVAILABLE_MESSAGE];
  return analysis.fields.map((field) => fieldError(field, draft, config)).filter((error): error is string => error !== null);
}

export function buildSimpleConnectionPayload(manifest: ConnectorManifest, draft: SimpleConnectionDraft): {
  config: Record<string, unknown>;
  secrets: Record<string, string>;
} {
  const analysis = analyzeManifest(manifest);
  const config = effectiveConfig(analysis, draft);
  applyOperationFlags(manifest, normalize(manifest.configSchema, manifest.configSchema).properties, config);
  const secrets: Record<string, string> = {};
  for (const field of analysis.fields) {
    const secret = field.kind === "password" || field.kind === "token" || field.kind === "clientSecret";
    if (!secret) {
      if (!field.hidden && !isRequired(field, config)) {
        const value = valueAt(config, field.path);
        if (typeof value === "string" && value.trim() === "") unsetAt(config, field.path);
      }
      continue;
    }
    unsetAt(config, field.path);
    if (field.kind === "token" && !isRequired(field, config)) continue;
    const value = draft.secrets[field.key] ?? "";
    if (!value) continue;
    secrets[field.key] = value;
  }
  const pruned = pruneEmptyObjects(manifest.configSchema, manifest.configSchema, config, true);
  return { config: pruned === OMIT ? {} : pruned as Record<string, unknown>, secrets };
}

export function simpleSecretFields(manifest: ConnectorManifest): string[] {
  return analyzeManifest(manifest).fields
    .filter((field) => field.kind === "password" || field.kind === "token" || field.kind === "clientSecret")
    .map((field) => field.key);
}

export function simpleSecretLabel(manifest: ConnectorManifest, field: string): string {
  const fields = analyzeManifest(manifest).fields.filter((candidate) => candidate.kind === "password" || candidate.kind === "token" || candidate.kind === "clientSecret");
  const match = fields.find((candidate) => candidate.key === field)
    ?? fields.find((candidate) => candidate.path[candidate.path.length - 1] === field);
  return match?.label ?? humanize(field.split(".").at(-1) ?? "Credential");
}

export default function IcuHubSimpleConnectionForm(props: {
  manifest: ConnectorManifest;
  value: SimpleConnectionDraft;
  onChange: (value: SimpleConnectionDraft) => void;
  disabled?: boolean;
}) {
  const id = useId().replace(/:/g, "");
  const analysis = analyzeManifest(props.manifest);
  const config = effectiveConfig(analysis, props.value);
  if (unavailable(analysis, config)) {
    return <Alert variant="destructive"><AlertDescription>{UNAVAILABLE_MESSAGE}</AlertDescription></Alert>;
  }

  const visibleFields = analysis.fields.filter((field) => {
    if (field.hidden) return false;
    return field.kind !== "token" || isRequired(field, config);
  });
  if (visibleFields.length === 0) {
    return <p role="status" className="text-sm text-muted-foreground">No connection details are required.</p>;
  }

  return (
    <FieldGroup>
      {visibleFields.map((field, index) => {
        const inputId = `${id}-connection-${index}`;
        const error = fieldError(field, props.value, config);
        const errorId = error ? `${inputId}-error` : undefined;
        const required = isRequired(field, config);
        const secret = field.kind === "password" || field.kind === "token" || field.kind === "clientSecret";
        const current = secret ? props.value.secrets[field.key] ?? "" : valueAt(config, field.path);
        const type = secret ? "password" : field.kind === "url" ? "url" : field.label === "Email" ? "email" : "text";
        const autoComplete = secret ? "new-password" : field.kind === "url" ? "url" : field.label === "Email" ? "email" : "username";
        return (
          <Field key={field.key} data-invalid={Boolean(error)}>
            <FieldLabel htmlFor={inputId}>
              {field.label}{required ? <span aria-hidden="true" className="ml-1 font-normal text-destructive">(required)</span> : null}
            </FieldLabel>
            <Input
              id={inputId}
              aria-label={field.label}
              type={type}
              value={typeof current === "string" ? current : ""}
              disabled={props.disabled}
              required={required}
              autoComplete={autoComplete}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              inputMode={field.kind === "url" ? "url" : field.label === "Email" ? "email" : undefined}
              minLength={field.schema.minLength}
              maxLength={field.schema.maxLength}
              pattern={field.schema.pattern}
              aria-invalid={Boolean(error)}
              aria-describedby={errorId}
              onChange={(event) => {
                if (secret) {
                  props.onChange({
                    ...props.value,
                    secrets: { ...props.value.secrets, [field.key]: event.target.value },
                  });
                  return;
                }
                const next = clone(config);
                setAt(next, field.path, event.target.value);
                props.onChange({ ...props.value, config: next });
              }}
            />
            {error ? <FieldDescription id={errorId} className="text-destructive">{error}</FieldDescription> : null}
          </Field>
        );
      })}
    </FieldGroup>
  );
}
