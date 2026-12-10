import type { JsonSchema } from "../../api/operations";

/** FastAPI may describe an UploadFile with format=binary or only a string
 * contentMediaType. Both declarations require a real File, never a text input. */
export function isOperationBinarySchema(schema: JsonSchema): boolean {
  const stringTyped = schema.type === "string"
    || (Array.isArray(schema.type) && schema.type.includes("string"));
  return stringTyped && (schema.format === "binary" || typeof schema.contentMediaType === "string");
}

export interface OperationBinaryMetadata {
  name: string;
  size: number;
  media_type: string;
}

export interface OperationBinaryPlaceholder {
  __aila_binary__: OperationBinaryMetadata;
}

/** JSON-pointer keys identify individual files, including array indices. The
 * map is deliberately in-memory only: browsers cannot restore a File grant
 * after reload, so a missing map requires a fresh proposal and approval. */
export type OperationBinaryFileMap = Record<string, File>;

function pointerToken(value: string | number): string {
  return String(value).replaceAll("~", "~0").replaceAll("/", "~1");
}

function childPointer(path: string, key: string | number): string {
  return `${path}/${pointerToken(key)}`;
}

function isFile(value: unknown): value is File {
  return typeof File !== "undefined" && value instanceof File;
}

function isPlaceholder(value: unknown): value is OperationBinaryPlaceholder {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const object = value as Record<string, unknown>;
  if (Object.keys(object).length !== 1) return false;
  const metadata = object.__aila_binary__;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return false;
  const fields = metadata as Record<string, unknown>;
  return Object.keys(fields).length === 3
    && typeof fields.name === "string"
    && typeof fields.media_type === "string"
    && typeof fields.size === "number"
    && Number.isInteger(fields.size)
    && fields.size >= 0;
}

export function serializeOperationBinaries(value: unknown): {
  arguments: Record<string, unknown>;
  files: OperationBinaryFileMap;
} {
  const files: OperationBinaryFileMap = {};
  const visit = (current: unknown, path: string): unknown => {
    if (isFile(current)) {
      files[path] = current;
      return {
        __aila_binary__: {
          name: current.name,
          size: current.size,
          media_type: current.type,
        },
      } satisfies OperationBinaryPlaceholder;
    }
    if (Array.isArray(current)) return current.map((item, index) => visit(item, childPointer(path, index)));
    if (current && typeof current === "object") {
      return Object.fromEntries(
        Object.entries(current as Record<string, unknown>).map(([key, item]) => [key, visit(item, childPointer(path, key))]),
      );
    }
    return current;
  };
  const serialized = visit(value, "");
  if (!serialized || typeof serialized !== "object" || Array.isArray(serialized)) {
    throw new Error("Operation arguments must be an object.");
  }
  return {
    arguments: serialized as Record<string, unknown>,
    files,
  };
}

export interface BinaryPlaceholderEntry {
  path: string;
  metadata: OperationBinaryMetadata;
}

export function operationBinaryPlaceholders(value: unknown): BinaryPlaceholderEntry[] {
  const entries: BinaryPlaceholderEntry[] = [];
  const visit = (current: unknown, path: string): void => {
    if (isPlaceholder(current)) {
      entries.push({ path, metadata: current.__aila_binary__ });
      return;
    }
    if (Array.isArray(current)) {
      current.forEach((item, index) => visit(item, childPointer(path, index)));
      return;
    }
    if (current && typeof current === "object") {
      for (const [key, item] of Object.entries(current as Record<string, unknown>)) visit(item, childPointer(path, key));
    }
  };
  visit(value, "");
  return entries;
}

export function binaryFilesMatchPlaceholders(
  value: unknown,
  files: OperationBinaryFileMap,
): boolean {
  const entries = operationBinaryPlaceholders(value);
  return entries.every(({ path, metadata }) => {
    const file = files[path];
    return isFile(file) && file.name === metadata.name && file.size === metadata.size && file.type === metadata.media_type;
  });
}

export function operationArgumentsForEdit(
  value: unknown,
  files: OperationBinaryFileMap,
): Record<string, unknown> {
  const visit = (current: unknown, path: string): unknown => {
    if (isPlaceholder(current)) return files[path];
    if (Array.isArray(current)) return current.map((item, index) => visit(item, childPointer(path, index)));
    if (current && typeof current === "object") {
      return Object.fromEntries(
        Object.entries(current as Record<string, unknown>).map(([key, item]) => [key, visit(item, childPointer(path, key))]),
      );
    }
    return current;
  };
  const editable = visit(value, "");
  if (!editable || typeof editable !== "object" || Array.isArray(editable)) {
    throw new Error("Operation arguments must be an object.");
  }
  return editable as Record<string, unknown>;
}

export function materializeOperationBinaries(
  value: unknown,
  files: OperationBinaryFileMap,
  requireMetadataMatch = true,
): Record<string, unknown> {
  const missing: string[] = [];
  const mismatched: string[] = [];
  const visit = (current: unknown, path: string): unknown => {
    if (isPlaceholder(current)) {
      const file = files[path];
      if (!file) {
        missing.push(current.__aila_binary__.name || path);
        return undefined;
      }
      const metadata = current.__aila_binary__;
      if (requireMetadataMatch && (file.name !== metadata.name || file.size !== metadata.size || file.type !== metadata.media_type)) {
        mismatched.push(path);
      }
      return file;
    }
    if (Array.isArray(current)) return current.map((item, index) => visit(item, childPointer(path, index)));
    if (current && typeof current === "object") {
      return Object.fromEntries(
        Object.entries(current as Record<string, unknown>).map(([key, item]) => [key, visit(item, childPointer(path, key))]),
      );
    }
    return current;
  };
  const materialized = visit(value, "");
  if (missing.length > 0) throw new Error(`Reattach every file and prepare a fresh proposal: ${missing.join(", ")}`);
  if (mismatched.length > 0) throw new Error("The selected files differ from the approved metadata. Prepare a fresh proposal.");
  if (!materialized || typeof materialized !== "object" || Array.isArray(materialized)) {
    throw new Error("Operation arguments must be an object.");
  }
  return materialized as Record<string, unknown>;
}
