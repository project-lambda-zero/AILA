import type { JsonSchema } from "../../api/operations";
import { normalizeSchema, schemaType } from "./OperationSchemaForm";

export interface OperationSecureInputMetadata {
  salt: string;
  sha256: string;
}

export interface OperationSecureInputPlaceholder {
  __aila_secure_input__: OperationSecureInputMetadata;
}

/** Raw values live only in browser memory and are addressed by the same
 * argument-rooted JSON pointers used by the backend confirmation contract. */
export type OperationSecretMap = Record<string, string>;

export interface SecureInputPlaceholderEntry {
  path: string;
  metadata: OperationSecureInputMetadata;
}

function childPointer(path: string, key: string | number): string {
  return `${path}/${String(key).replaceAll("~", "~0").replaceAll("/", "~1")}`;
}

function isSecureInputPlaceholder(value: unknown): value is OperationSecureInputPlaceholder {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const object = value as Record<string, unknown>;
  if (Object.keys(object).length !== 1) return false;
  const metadata = object.__aila_secure_input__;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return false;
  const fields = metadata as Record<string, unknown>;
  return Object.keys(fields).length === 2
    && typeof fields.salt === "string"
    && /^[0-9a-f]{64}$/i.test(fields.salt)
    && typeof fields.sha256 === "string"
    && /^[0-9a-f]{64}$/i.test(fields.sha256);
}

/** Collect only schema-declared writeOnly string leaves. Placeholder objects
 * from durable actions are deliberately not mistaken for raw values. */
export function collectOperationSecrets(
  root: JsonSchema,
  value: unknown,
): OperationSecretMap {
  const secrets: OperationSecretMap = {};
  const visit = (input: JsonSchema, current: unknown, path: string, present: boolean): void => {
    if (!present || current === undefined || current === null) return;
    const { schema } = normalizeSchema(root, input);
    const type = schemaType(schema);
    if (type === "string") {
      if (schema.writeOnly === true && typeof current === "string") secrets[path] = current;
      return;
    }
    if (type === "array") {
      if (Array.isArray(current)) {
        current.forEach((item, index) => visit(schema.items ?? {}, item, childPointer(path, index), true));
      }
      return;
    }
    if (type !== "object" || !current || typeof current !== "object" || Array.isArray(current)) return;
    const object = current as Record<string, unknown>;
    const properties = schema.properties ?? {};
    for (const [key, child] of Object.entries(properties)) {
      visit(child, object[key], childPointer(path, key), Object.prototype.hasOwnProperty.call(object, key));
    }
    const dynamicSchema = typeof schema.additionalProperties === "object"
      ? schema.additionalProperties
      : schema.additionalProperties === true ? {} : null;
    if (dynamicSchema) {
      for (const [key, item] of Object.entries(object)) {
        if (!(key in properties)) visit(dynamicSchema, item, childPointer(path, key), true);
      }
    }
  };
  visit(root, value, "", true);
  return secrets;
}

export function operationSecretPlaceholders(value: unknown): SecureInputPlaceholderEntry[] {
  const entries: SecureInputPlaceholderEntry[] = [];
  const visit = (current: unknown, path: string): void => {
    if (isSecureInputPlaceholder(current)) {
      entries.push({ path, metadata: current.__aila_secure_input__ });
      return;
    }
    if (Array.isArray(current)) {
      current.forEach((item, index) => visit(item, childPointer(path, index)));
      return;
    }
    if (current && typeof current === "object") {
      for (const [key, item] of Object.entries(current as Record<string, unknown>)) {
        visit(item, childPointer(path, key));
      }
    }
  };
  visit(value, "");
  return entries;
}

/** Confirmation requires exactly the durable proposal's pointer set: neither
 * omitted values nor stale values from another revision are acceptable. */
export function operationSecretsMatchPlaceholders(
  value: unknown,
  secrets: OperationSecretMap,
): boolean {
  const entries = operationSecretPlaceholders(value);
  const paths = Object.keys(secrets);
  return paths.length === entries.length && entries.every(({ path }) => (
    Object.prototype.hasOwnProperty.call(secrets, path) && typeof secrets[path] === "string"
  ));
}

/** Restore remembered raw values only into a transient revision model. Missing
 * values become empty masked controls; durable action arguments stay untouched. */
export function restoreOperationSecrets(
  value: unknown,
  secrets: OperationSecretMap,
): Record<string, unknown> {
  const visit = (current: unknown, path: string): unknown => {
    if (isSecureInputPlaceholder(current)) return secrets[path] ?? "";
    if (Array.isArray(current)) return current.map((item, index) => visit(item, childPointer(path, index)));
    if (current && typeof current === "object") {
      return Object.fromEntries(
        Object.entries(current as Record<string, unknown>).map(([key, item]) => [
          key,
          visit(item, childPointer(path, key)),
        ]),
      );
    }
    return current;
  };
  const restored = visit(value, "");
  if (!restored || typeof restored !== "object" || Array.isArray(restored)) {
    throw new Error("Operation arguments must be an object.");
  }
  return restored as Record<string, unknown>;
}
