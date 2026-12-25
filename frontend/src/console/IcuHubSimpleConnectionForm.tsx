import { useId, useState } from "react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

import type { ConnectorManifest, JsonSchema } from "../api/icuhub";

export interface SimpleConnectionDraft {
  config: Record<string, unknown>;
  secrets: Record<string, string>;
}

type FieldKind = "url" | "username" | "email" | "password" | "token" | "clientId" | "clientSecret"
  | "accessKey" | "secretKey" | "text" | "number" | "boolean" | "enum" | "array";
type RequiredWhen = NonNullable<JsonSchema["x-required-when"]>;

interface SimpleField {
  key: string;
  path: string[];
  schema: JsonSchema;
  itemSchema?: JsonSchema;
  kind: FieldKind;
  label: string;
  required: boolean;
  requiredWhen: RequiredWhen | null;
  hidden: boolean;
  nullable: boolean;
  secret: boolean;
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
const VISIBLE_DEFAULT_BOOLEAN_FIELDS: Record<string, true> = { allow_plain_http_loopback: true };
const LOOPBACK_SECURITY_COPY = "Loopback only: permits unencrypted HTTP to a local instance; credentials are sent without encryption.";
const OMIT = Symbol("omit");

const FIELD_KIND_BY_NAME: Record<string, FieldKind> = {
  url: "url", baseurl: "url", serverurl: "url", serverbaseurl: "url", instanceurl: "url", siteurl: "url",
  serviceurl: "url", apiurl: "url", endpointurl: "url", hosturl: "url", weburl: "url", tenanturl: "url", sscurl: "url",
  username: "username", user: "username", login: "username", loginname: "username", accountname: "username",
  email: "email", emailaddress: "email", useremail: "email", accountemail: "email", fromaddress: "email",
  password: "password", passwd: "password", pwd: "password", userpassword: "password",
  clientid: "clientId", clientsecret: "clientSecret", accesskey: "accessKey", secretkey: "secretKey",
  token: "token", apitoken: "token", apikey: "token", accesstoken: "token", bearertoken: "token",
  authtoken: "token", authenticationtoken: "token", personalaccesstoken: "token", privatetoken: "token", pat: "token",
};

const AUTH_METHOD_LABELS: Record<string, string> = {
  api_keys: "API keys",
  BasicAuth: "basic authentication",
  BearerToken: "bearer token",
  GitHubAppAuth: "GitHub App authentication",
  HeaderToken: "header token",
  icontrol_token: "iControl token",
  OAuth2ClientCredentials: "OAuth2 client credentials",
  OAuth2RefreshToken: "OAuth2 refresh token",
  optional_smtp_auth: "optional SMTP authentication",
  SessionLogin: "session login",
  username_password_session: "username/password session",
  "x-apikey": "API key",
};

function normalizedName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function humanize(value: string): string {
  return value.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[\s/_-]+/).filter(Boolean).map((part) => {
    const lower = part.toLowerCase();
    if (lower === "api") return "API";
    if (lower === "url") return "URL";
    if (lower === "id") return "ID";
    if (lower === "uuid") return "UUID";
    if (lower === "oauth") return "OAuth";
    if (lower === "ssc") return "SSC";
    if (lower === "smtp") return "SMTP";
    if (lower === "cspm") return "CSPM";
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

function allowsNull(input: JsonSchema): boolean {
  return (Array.isArray(input.type) && input.type.includes("null"))
    || Boolean(input.anyOf?.some((variant) => variant.type === "null"));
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
  if (Object.prototype.hasOwnProperty.call(FIELD_KIND_BY_NAME, normalized)) return FIELD_KIND_BY_NAME[normalized];
  if (normalized.endsWith("password")) return "password";
  if (normalized.endsWith("username")) return "username";
  return null;
}

function labelFor(kind: FieldKind | null, name: string, schema?: JsonSchema): string {
  if (kind === "url") return "Base URL";
  if (kind === "password") return "Password";
  if (kind === "clientId") return "Client ID";
  if (kind === "clientSecret") return "Client secret";
  if (kind === "accessKey") return "Access key";
  if (kind === "secretKey") return "Secret key";
  if (kind === "username") return "Username";
  if (kind === "email") return normalizedName(name) === "fromaddress" ? "From email address" : "Email";
  if (kind === "token") {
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
  return schema?.title && normalizedName(schema.title) !== "secretref" ? humanize(schema.title) : humanize(name);
}

function applyOperationFlags(
  manifest: ConnectorManifest,
  properties: Record<string, JsonSchema> | undefined,
  config: Record<string, unknown>,
): void {
  if (properties?.write_enabled) {
    config.write_enabled = [...manifest.operations, ...manifest.actions]
      .some((item) => item.classification.trim().toLowerCase() === "write");
  }
  if (properties?.destructive_enabled) config.destructive_enabled = false;
}

function analyzeManifest(manifest: ConnectorManifest): ManifestAnalysis {
  const analysis: ManifestAnalysis = { config: {}, secrets: {}, fields: [], unsupported: [], invalid: false };
  const root = manifest.configSchema;
  const enrolledSecrets = new Set(manifest.enrollment?.secretFields ?? []);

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
    const key = path.join(".");
    const enrollmentSecret = enrolledSecrets.has(key) || enrolledSecrets.has(name);
    const secret = schema.writeOnly === true || normalizedName(schema.title ?? "") === "secretref" || enrollmentSecret;
    const hasDefault = schema.default !== undefined;
    const hasConst = schema.const !== undefined;
    const hasOwnValue = hasDefault || hasConst;
    const ownValue = hasConst ? schema.const : schema.default;
    const hasValue = hasOwnValue || inherited.present;

    // Unknown nullable credentials are inactive unless enrollment metadata
    // retains them for rotation. Recognized credentials remain available for
    // authentication requirements enforced by the connector model.
    if (secret && hasOwnValue && ownValue === null && !required && !rule && !kind && !enrollmentSecret) return;

    if (secret) {
      analysis.secrets[key] = "";
      analysis.fields.push({
        key, path, schema, kind: kind ?? "text", label: labelFor(kind, name), required,
        requiredWhen: rule, hidden: fixed || hasConst, nullable: allowsNull(input), secret: true,
      });
      return;
    }

    if (kind) {
      if (hasOwnValue) setAt(analysis.config, path, ownValue);
      else if ((required || rule) && !inherited.present) setAt(analysis.config, path, "");
      analysis.fields.push({
        key, path, schema, kind, label: labelFor(kind, name), required,
        requiredWhen: rule, hidden: fixed || hasConst, nullable: allowsNull(input), secret: false,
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
      // A nullable optional object is absent when its default is null. Its
      // children, including SecretRef's internal ref, are not user requirements.
      if (hasOwnValue && ownValue === null && !required) return;
      if (required && !inherited.present && path.length > 0) setAt(analysis.config, path, {});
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

    if (hasOwnValue) {
      setAt(analysis.config, path, ownValue);
      if (path.length === 1 && schema.type === "boolean" && VISIBLE_DEFAULT_BOOLEAN_FIELDS[name] === true) {
        analysis.fields.push({
          key, path, schema, kind: "boolean", label: "Allow plain HTTP on loopback", required,
          requiredWhen: rule, hidden: fixed || hasConst, nullable: allowsNull(input), secret: false,
        });
      }
      return;
    }
    if (!required && !rule) return;

    let genericKind: FieldKind | null = null;
    let arrayItemSchema: JsonSchema | undefined;
    if (schema.enum?.length && schema.enum.every((item) => item === null || ["string", "number", "boolean"].includes(typeof item))) {
      genericKind = "enum";
    } else if (schema.type === "string") {
      genericKind = "text";
    } else if (schema.type === "number" || schema.type === "integer") {
      genericKind = "number";
    } else if (schema.type === "boolean") {
      genericKind = "boolean";
    } else if (schema.type === "array" && schema.items) {
      const items = normalize(root, schema.items);
      if (typeof items.type === "string" && ["string", "number", "integer", "boolean"].includes(items.type)
        && (!items.enum || items.enum.every((item) => ["string", "number", "boolean"].includes(typeof item)))) {
        genericKind = "array";
        arrayItemSchema = items;
      }
    }
    if (!genericKind) {
      analysis.unsupported.push({ path, required, requiredWhen: rule });
      return;
    }
    if (genericKind === "text" || genericKind === "number") setAt(analysis.config, path, "");
    if (genericKind === "boolean") setAt(analysis.config, path, false);
    if (genericKind === "array") setAt(analysis.config, path, []);
    analysis.fields.push({
      key, path, schema, itemSchema: arrayItemSchema, kind: genericKind, label: labelFor(null, name, schema), required,
      requiredWhen: rule, hidden: false, nullable: allowsNull(input), secret: false,
    });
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

function isLoopbackUrl(value: unknown): boolean {
  if (typeof value !== "string" || !value) return false;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    const hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    return hostname === "localhost" || hostname.endsWith(".localhost") || hostname === "::1"
      || /^127(?:\.\d{1,3}){3}$/.test(hostname);
  } catch {
    return false;
  }
}

function optionalAuthenticationGuidance(
  manifest: ConnectorManifest,
  fields: SimpleField[],
  config: Record<string, unknown>,
): string | null {
  const optionalCredentials = fields.filter((field) => !isRequired(field, config)
    && (field.secret || field.kind === "username" || field.kind === "email" || field.kind === "clientId"));
  if (optionalCredentials.length === 0) return null;
  const methods = manifest.auth.map((method) => AUTH_METHOD_LABELS[method] ?? humanize(method));
  const labels = optionalCredentials.map((field) => field.label).join(", ");
  return `${methods.length ? `Declared authentication: ${methods.join(", ")}. ` : ""}Optional credential fields: ${labels}. Complete only the fields for the method you use; optional fields may remain empty.`;
}

function fieldError(field: SimpleField, draft: SimpleConnectionDraft, config: Record<string, unknown>): string | null {
  if (field.hidden) return null;
  const required = isRequired(field, config);
  if (field.secret) {
    const value = draft.secrets[field.key] ?? "";
    return required && value.trim() === "" ? `${field.label} is required.` : null;
  }
  const value = valueAt(config, field.path);
  if (value === null && field.nullable && !required) return null;
  if (value === undefined || value === "" || value === null) {
    return required ? `${field.label} is required.` : null;
  }
  if (field.kind === "array") {
    if (!Array.isArray(value)) return `${field.label} must be a list.`;
    const minItems = field.schema.minItems ?? (required ? 1 : 0);
    if (value.length < minItems) return `${field.label} must include at least ${minItems} item${minItems === 1 ? "" : "s"}.`;
    if (field.schema.maxItems !== undefined && value.length > field.schema.maxItems) {
      return `${field.label} must include no more than ${field.schema.maxItems} items.`;
    }
    const itemSchema = field.itemSchema ?? {};
    for (let itemIndex = 0; itemIndex < value.length; itemIndex += 1) {
      const item = value[itemIndex];
      const itemLabel = `${field.label} ${itemIndex + 1}`;
      if (item === undefined || item === null || (typeof item === "string" && item.trim() === "")) {
        return `${itemLabel} is required.`;
      }
      if (itemSchema.enum && !itemSchema.enum.some((option) => Object.is(option, item))) {
        return `${itemLabel} has an invalid selection.`;
      }
      if (itemSchema.type === "string" && typeof item !== "string") return `${itemLabel} must be text.`;
      if (itemSchema.type === "boolean" && typeof item !== "boolean") return `${itemLabel} must be true or false.`;
      if (itemSchema.type === "number" || itemSchema.type === "integer") {
        if (typeof item !== "number" || !Number.isFinite(item)) return `${itemLabel} must be a number.`;
        if (itemSchema.type === "integer" && !Number.isInteger(item)) return `${itemLabel} must be a whole number.`;
      }
    }
    return null;
  }
  if (field.kind === "enum") {
    return field.schema.enum?.some((option) => Object.is(option, value)) ? null : `${field.label} has an invalid selection.`;
  }
  if (field.kind === "boolean") return typeof value === "boolean" ? null : `${field.label} must be true or false.`;
  if (field.kind === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) return `${field.label} must be a number.`;
    if (field.schema.type === "integer" && !Number.isInteger(value)) return `${field.label} must be a whole number.`;
    if (field.schema.minimum !== undefined && value < field.schema.minimum) return `${field.label} must be at least ${field.schema.minimum}.`;
    if (field.schema.maximum !== undefined && value > field.schema.maximum) return `${field.label} must be no more than ${field.schema.maximum}.`;
    if (field.schema.exclusiveMinimum !== undefined && value <= field.schema.exclusiveMinimum) {
      return `${field.label} must be greater than ${field.schema.exclusiveMinimum}.`;
    }
    if (field.schema.exclusiveMaximum !== undefined && value >= field.schema.exclusiveMaximum) {
      return `${field.label} must be less than ${field.schema.exclusiveMaximum}.`;
    }
    return null;
  }
  if (typeof value !== "string") return `${field.label} must be text.`;
  if (required && value.trim() === "") return `${field.label} is required.`;
  if (!value) return null;
  if (field.kind === "url" && !validHttpUrl(value)) {
    return "Base URL must be a valid URL beginning with http:// or https://.";
  }
  if (field.kind === "email" && !/^[^\s@]+@[^\s@]+$/.test(value)) {
    return `${field.label} must be a valid email address.`;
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

function pruneEmptyObjects(
  root: JsonSchema,
  input: JsonSchema,
  value: unknown,
  required: boolean,
  secretPaths: ReadonlySet<string>,
  path: string[] = [],
): unknown {
  const schema = normalize(root, input);
  if (!value || typeof value !== "object" || Array.isArray(value) || (schema.type !== "object" && !schema.properties)) return value;
  const output: Record<string, unknown> = {};
  for (const [name, item] of Object.entries(value as Record<string, unknown>)) {
    const child = schema.properties?.[name];
    if (!child) {
      output[name] = item;
      continue;
    }
    const childPath = [...path, name];
    if (secretPaths.has(childPath.join("."))) continue;
    const next = pruneEmptyObjects(root, child, item, schema.required?.includes(name) ?? false, secretPaths, childPath);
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
    if (!field.secret) {
      if (!field.hidden && !isRequired(field, config)) {
        const value = valueAt(config, field.path);
        if (typeof value === "string" && value.trim() === "") unsetAt(config, field.path);
      }
      continue;
    }
    unsetAt(config, field.path);
    if (field.requiredWhen && !isRequired(field, config)) continue;
    const value = draft.secrets[field.key] ?? "";
    if (!value) continue;
    secrets[field.key] = value;
  }
  const secretPaths = new Set(analysis.fields.filter((field) => field.secret).map((field) => field.key));
  const pruned = pruneEmptyObjects(manifest.configSchema, manifest.configSchema, config, true, secretPaths);
  return { config: pruned === OMIT ? {} : pruned as Record<string, unknown>, secrets };
}

export function simpleSecretFields(manifest: ConnectorManifest): string[] {
  return analyzeManifest(manifest).fields.filter((field) => field.secret).map((field) => field.key);
}

export function simpleSecretLabel(manifest: ConnectorManifest, field: string): string {
  const fields = analyzeManifest(manifest).fields.filter((candidate) => candidate.secret);
  const match = fields.find((candidate) => candidate.key === field)
    ?? fields.find((candidate) => candidate.path[candidate.path.length - 1] === field);
  return match?.label ?? humanize(field.split(".").at(-1) ?? "Credential");
}

export default function IcuHubSimpleConnectionForm(props: {
  manifest: ConnectorManifest;
  value: SimpleConnectionDraft;
  onChange: (value: SimpleConnectionDraft) => void;
  disabled?: boolean;
  showValidation?: boolean;
}) {
  const id = useId().replace(/:/g, "");
  const [touched, setTouched] = useState<Record<string, true>>({});
  const analysis = analyzeManifest(props.manifest);
  const config = effectiveConfig(analysis, props.value);
  if (unavailable(analysis, config)) {
    return <Alert variant="destructive"><AlertDescription>{UNAVAILABLE_MESSAGE}</AlertDescription></Alert>;
  }

  const loopbackEntered = analysis.fields.some((field) => field.kind === "url" && isLoopbackUrl(valueAt(config, field.path)));
  const visibleFields = analysis.fields.filter((field) => {
    if (field.hidden) return false;
    if (field.key === "allow_plain_http_loopback" && props.manifest.kind !== "jira_dc" && !loopbackEntered) return false;
    const required = isRequired(field, config);
    if (field.requiredWhen) return required;
    if (field.secret) {
      return required || field.kind === "username" || field.kind === "email"
        || field.kind === "password" || field.kind === "token" || field.kind === "clientId" || field.kind === "clientSecret"
        || field.kind === "accessKey" || field.kind === "secretKey";
    }
    return true;
  });
  if (visibleFields.length === 0) {
    return <p role="status" className="text-sm text-muted-foreground">No connection details are required.</p>;
  }

  const updateConfig = (path: string[], value: unknown) => {
    const next = clone(config);
    setAt(next, path, value);
    props.onChange({ ...props.value, config: next });
  };
  const authenticationGuidance = optionalAuthenticationGuidance(props.manifest, visibleFields, config);

  return (
    <FieldGroup>
      {authenticationGuidance ? <FieldDescription>{authenticationGuidance}</FieldDescription> : null}
      {visibleFields.map((field, index) => {
        const inputId = `${id}-connection-${index}`;
        const error = touched[field.key] || props.showValidation ? fieldError(field, props.value, config) : null;
        const errorId = error ? `${inputId}-error` : undefined;
        const securityDescription = field.key === "allow_plain_http_loopback" ? LOOPBACK_SECURITY_COPY : null;
        const securityDescriptionId = securityDescription ? `${inputId}-security` : undefined;
        const booleanDescriptionId = [errorId, securityDescriptionId].filter(Boolean).join(" ") || undefined;
        const required = isRequired(field, config);
        const current = field.secret ? props.value.secrets[field.key] ?? "" : valueAt(config, field.path);
        const requiredMarker = required ? <span aria-hidden="true" className="ml-1 font-normal text-destructive">(required)</span> : null;
        let control;

        if (field.kind === "enum") {
          const options = field.schema.enum ?? [];
          const selected = options.findIndex((option) => Object.is(option, current));
          control = (
            <Select
              value={selected < 0 ? null : selected}
              disabled={props.disabled}
              onValueChange={(next: number | null) => {
                if (next !== null && next >= 0 && next < options.length) updateConfig(field.path, options[next]);
              }}
            >
              <SelectTrigger id={inputId} aria-label={field.label} aria-labelledby={`${inputId}-label`} aria-invalid={Boolean(error)} aria-describedby={errorId} className="w-full">
                <SelectValue placeholder={`Select ${field.label.toLowerCase()}`}>
                  {(value: number | null) => value === null || value < 0 || value >= options.length
                    ? `Select ${field.label.toLowerCase()}`
                    : humanize(String(options[value]))}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {options.map((option, optionIndex) => (
                  <SelectItem key={optionIndex} value={optionIndex}>{humanize(String(option))}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          );
        } else if (field.kind === "array") {
          const values = Array.isArray(current) ? current : [];
          const itemSchema = field.schema.items ? normalize(props.manifest.configSchema, field.schema.items) : {};
          const options = itemSchema.enum ?? [];
          if (options.length) {
            control = (
              <div role="group" aria-labelledby={`${inputId}-label`} aria-describedby={errorId} className="flex flex-wrap gap-3">
                {options.map((option, optionIndex) => {
                  const optionId = `${inputId}-option-${optionIndex}`;
                  const optionLabel = humanize(String(option));
                  const checked = values.some((item) => Object.is(item, option));
                  return (
                    <FieldLabel key={optionIndex} htmlFor={optionId} className="inline-flex items-center gap-2 font-normal">
                      <Checkbox
                        id={optionId}
                        aria-label={`${field.label}: ${optionLabel}`}
                        checked={checked}
                        disabled={props.disabled}
                        onCheckedChange={(next) => {
                          const selected = next === true;
                          updateConfig(field.path, selected
                            ? [...values.filter((item) => !Object.is(item, option)), option]
                            : values.filter((item) => !Object.is(item, option)));
                        }}
                      />
                      {optionLabel}
                    </FieldLabel>
                  );
                })}
              </div>
            );
          } else {
            control = (
              <div className="flex flex-col gap-2">
                {values.map((item, itemIndex) => (
                  <div key={itemIndex} className="flex items-center gap-2">
                    {itemSchema.type === "boolean" ? (
                      <Checkbox
                        id={`${inputId}-item-${itemIndex}`}
                        aria-label={`${field.label} ${itemIndex + 1}`}
                        checked={item === true}
                        disabled={props.disabled}
                        onCheckedChange={(checked) => {
                          const next = [...values];
                          next[itemIndex] = checked === true;
                          updateConfig(field.path, next);
                        }}
                      />
                    ) : (
                      <Input
                        id={`${inputId}-item-${itemIndex}`}
                        aria-label={`${field.label} ${itemIndex + 1}`}
                        type={itemSchema.type === "number" || itemSchema.type === "integer" ? "number" : "text"}
                        value={typeof item === "string" || typeof item === "number" ? item : ""}
                        disabled={props.disabled}
                        onChange={(event) => {
                          const next = [...values];
                          next[itemIndex] = itemSchema.type === "number" || itemSchema.type === "integer"
                            ? event.target.value === "" ? "" : Number(event.target.value)
                            : event.target.value;
                          updateConfig(field.path, next);
                        }}
                      />
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={props.disabled}
                      onClick={() => updateConfig(field.path, values.filter((_, indexToRemove) => indexToRemove !== itemIndex))}
                    >Remove {field.label} {itemIndex + 1}</Button>
                  </div>
                ))}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={props.disabled}
                  onClick={() => updateConfig(field.path, [...values, itemSchema.type === "boolean" ? false : ""])}
                >Add {field.label}</Button>
              </div>
            );
          }
        } else if (field.kind === "boolean") {
          control = (
            <Checkbox
              id={inputId}
              aria-label={field.label}
              checked={current === true}
              disabled={props.disabled}
              aria-invalid={Boolean(error)}
              aria-describedby={booleanDescriptionId}
              onCheckedChange={(checked) => updateConfig(field.path, checked === true)}
            />
          );
        } else {
          const numeric = field.kind === "number";
          const type = field.kind === "username" ? "text" : field.secret ? "password" : field.kind === "url" ? "url" : field.kind === "email" ? "email" : numeric ? "number" : "text";
          const autoComplete = field.kind === "username" ? "username" : field.secret ? "new-password" : field.kind === "url" ? "url"
            : field.kind === "email" ? "email" : field.kind === "clientId" ? "username" : "off";
          control = (
            <Input
              id={inputId}
              aria-label={field.label}
              type={type}
              value={typeof current === "string" || typeof current === "number" ? current : ""}
              disabled={props.disabled}
              required={required}
              autoComplete={autoComplete}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              inputMode={field.kind === "url" ? "url" : field.kind === "email" ? "email" : numeric ? "decimal" : undefined}
              minLength={field.schema.minLength}
              maxLength={field.schema.maxLength}
              min={field.schema.minimum ?? field.schema.exclusiveMinimum}
              max={field.schema.maximum ?? field.schema.exclusiveMaximum}
              step={field.schema.type === "integer" ? 1 : undefined}
              pattern={field.schema.pattern}
              aria-invalid={Boolean(error)}
              aria-describedby={errorId}
              onChange={(event) => {
                if (field.secret) {
                  props.onChange({
                    ...props.value,
                    secrets: { ...props.value.secrets, [field.key]: event.target.value },
                  });
                  return;
                }
                updateConfig(field.path, numeric
                  ? event.target.value === "" ? "" : Number(event.target.value)
                  : event.target.value);
              }}
            />
          );
        }

        const renderedField = (
          <Field
            key={field.key}
            data-invalid={Boolean(error)}
            onBlur={(event) => {
              if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
                setTouched((current) => current[field.key] ? current : { ...current, [field.key]: true });
              }
            }}
          >
            <FieldLabel id={`${inputId}-label`} htmlFor={field.kind === "enum" || field.kind === "array" ? undefined : inputId}>
              {field.label}{requiredMarker}
            </FieldLabel>
            {control}
            {securityDescription ? <FieldDescription id={securityDescriptionId}>{securityDescription}</FieldDescription> : null}
            {error ? <FieldDescription id={errorId} className="text-destructive">{error}</FieldDescription> : null}
          </Field>
        );
        if (field.key === "allow_plain_http_loopback" && props.manifest.kind !== "jira_dc") {
          return (
            <FieldSet key={field.key} aria-label="Local / advanced connection settings" className="rounded-lg border border-border p-3">
              <FieldLegend>Local / advanced</FieldLegend>
              <FieldDescription>Shown because a loopback URL is entered. Use this setting only for a local instance.</FieldDescription>
              {renderedField}
            </FieldSet>
          );
        }
        return renderedField;
      })}
    </FieldGroup>
  );
}
