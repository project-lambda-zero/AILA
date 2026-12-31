import {
  API_BASE,
  assertApiSessionCurrent,
  authorizedFetch,
  currentApiSession,
} from "../../api/client";
import type {
  OperationDescriptor,
  OperationError,
  OperationResult,
  SessionOperationAction,
} from "../../api/operations";
import {
  materializeOperationBinaries,
  type OperationBinaryFileMap,
} from "./operationBinary";

export interface BrowserOperationResult extends OperationResult {
  http_status?: number;
  filename?: string;
}

export interface OperationStreamEvent {
  event: string;
  data: unknown;
  id?: string;
}

export interface OperationArtifact {
  artifact_id?: string;
  label?: string;
  kind?: string;
  url?: string;
  media_type?: string;
  size_bytes?: number;
}

interface DeliveryOptions {
  signal?: AbortSignal;
  files?: OperationBinaryFileMap;
  onEvent?: (event: OperationStreamEvent) => void;
}

function failure(operationId: string, error: OperationError, httpStatus?: number): BrowserOperationResult {
  return {
    status: error.kind === "conflict" ? "conflict" : "failed",
    operation_id: operationId,
    data: null,
    error,
    proposal: null,
    ...(httpStatus === undefined ? {} : { http_status: httpStatus }),
  };
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function interpolatePath(path: string, args: Record<string, unknown>): string {
  const interpolated = path.replace(/\{([A-Za-z_][A-Za-z0-9_]*)(?::(path))?\}/g, (whole, name: string, converter?: string) => {
    const value = args[name];
    if (value === undefined || value === null || !["string", "number", "boolean"].includes(typeof value)) {
      throw new Error(`Missing path argument: ${name}`);
    }
    const text = String(value);
    if (converter === "path") {
      const segments = text.split("/");
      if (segments.some((segment) => segment === "." || segment === "..")) {
        throw new Error(`Unsafe path argument: ${name}`);
      }
      return segments.map((segment) => encodeURIComponent(segment)).join("/");
    }
    return encodeURIComponent(text);
  });
  if (/\{[^}]+\}/.test(interpolated)) throw new Error("The operation path contains an unsupported parameter binding.");
  return interpolated;
}

function requestPath(descriptor: OperationDescriptor, action: SessionOperationAction): string {
  if (!("method" in descriptor.binding) || !("path" in descriptor.binding)) {
    throw new Error("This operation has no trusted HTTP delivery binding.");
  }
  const bindingPath = descriptor.binding.path;
  if (!bindingPath.startsWith("/") || bindingPath.startsWith("//") || bindingPath.includes("\\")) {
    throw new Error("The operation delivery binding is not a local API path.");
  }
  const args = action.arguments;
  const pathArgs = record(args.path) ?? {};
  const queryArgs = record(args.query) ?? {};
  const path = interpolatePath(bindingPath, pathArgs);
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(queryArgs)) {
    if (value === undefined || value === null) continue;
    const values = Array.isArray(value) ? value : [value];
    for (const item of values) {
      if (item === undefined || item === null) continue;
      query.append(key, typeof item === "object" ? JSON.stringify(item) : String(item));
    }
  }
  const serialized = query.toString();
  return serialized ? `${path}?${serialized}` : path;
}

function appendFormValue(form: FormData, key: string, value: unknown): void {
  if (value === undefined || value === null) return;
  if (typeof File !== "undefined" && value instanceof File) {
    form.append(key, value, value.name);
    return;
  }
  if (typeof Blob !== "undefined" && value instanceof Blob) {
    form.append(key, value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) appendFormValue(form, key, item);
    return;
  }
  form.append(key, typeof value === "object" ? JSON.stringify(value) : String(value));
}

function requestBody(delivery: OperationDescriptor["delivery"], args: Record<string, unknown>): {
  body?: BodyInit;
  headers: Headers;
} {
  const headers = new Headers({ Accept: delivery === "stream" ? "text/event-stream" : "application/json" });
  if (args.body === undefined) return { headers };
  if (delivery === "upload") {
    const form = new FormData();
    if (typeof File !== "undefined" && args.body instanceof File) {
      form.append("file", args.body, args.body.name);
    } else {
      const body = record(args.body);
      if (!body) throw new Error("A multipart operation requires an object body or a file.");
      for (const [key, value] of Object.entries(body)) appendFormValue(form, key, value);
    }
    return { body: form, headers };
  }
  headers.set("Content-Type", "application/json");
  return { body: JSON.stringify(args.body), headers };
}

async function responseData(response: Response): Promise<unknown> {
  if (response.status === 204) return null;
  const text = await response.text();
  if (!text) return null;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json") && !contentType.includes("+json")) return text;
  return JSON.parse(text) as unknown;
}

function httpError(response: Response, data: unknown): OperationError {
  const body = record(data);
  const detail = body?.detail;
  const nestedError = record(body?.error);
  const message = typeof nestedError?.message === "string"
    ? nestedError.message
    : typeof detail === "string"
      ? detail
      : `Operation request failed with HTTP ${response.status}.`;
  return {
    kind: response.status === 409 ? "conflict" : "http",
    message,
    retryable: response.status === 429 || response.status >= 500,
    details: data,
  };
}

function contentFilename(disposition: string | null): string | null {
  if (!disposition) return null;
  const extended = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
  const plain = /filename="([^"]+)"|filename=([^;]+)/i.exec(disposition);
  let candidate: string | null = null;
  if (extended?.[1]) {
    try {
      candidate = decodeURIComponent(extended[1].trim());
    } catch {
      candidate = extended[1].trim();
    }
  } else if (plain) {
    candidate = (plain[1] ?? plain[2] ?? "").trim();
  }
  if (!candidate) return null;
  const safe = candidate.replaceAll(/[\\/<>:"|?*\u0000-\u001f]/g, "_").replaceAll(/^\.+|\.+$/g, "");
  return safe || null;
}

function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.style.display = "none";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    URL.revokeObjectURL(url);
  }
}

function downloadFilename(response: Response, fallback: string): string {
  const fromHeader = contentFilename(response.headers.get("content-disposition"));
  if (fromHeader) return fromHeader;
  const safe = fallback.replaceAll(/[\\/<>:"|?*\u0000-\u001f]/g, "_").replaceAll(/^\.+|\.+$/g, "");
  return safe || "operation-download";
}

function parsedEventData(data: string): unknown {
  try {
    return JSON.parse(data) as unknown;
  } catch {
    return data;
  }
}

async function readEventStream(response: Response, onEvent?: (event: OperationStreamEvent) => void): Promise<number> {
  let count = 0;
  let buffer = "";
  let dataLines: string[] = [];
  let eventName = "message";
  let eventId: string | undefined;

  const dispatch = (): void => {
    if (dataLines.length === 0) {
      eventName = "message";
      eventId = undefined;
      return;
    }
    onEvent?.({
      event: eventName,
      data: parsedEventData(dataLines.join("\n")),
      ...(eventId ? { id: eventId } : {}),
    });
    count += 1;
    dataLines = [];
    eventName = "message";
    eventId = undefined;
  };
  const consumeLine = (line: string): void => {
    if (line === "") dispatch();
    else if (line.startsWith("data:")) dataLines.push(line.slice(5).replace(/^ /, ""));
    else if (line.startsWith("event:")) eventName = line.slice(6).trim() || "message";
    else if (line.startsWith("id:")) eventId = line.slice(3).replace(/^ /, "");
    else if (!line.startsWith(":")) dataLines.push(line);
  };
  const consume = (text: string, final = false): void => {
    buffer += text;
    while (true) {
      const newline = /\r\n|\r|\n/.exec(buffer);
      if (!newline || newline.index === undefined) break;
      const separator = newline[0];
      const end = newline.index + separator.length;
      if (!final && separator === "\r" && end === buffer.length) break;
      const line = buffer.slice(0, newline.index);
      buffer = buffer.slice(end);
      consumeLine(line);
    }
    if (final) {
      if (buffer) {
        consumeLine(buffer);
        buffer = "";
      }
      dispatch();
    }
  };

  if (!response.body) {
    consume(await response.text(), true);
    return count;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      consume(decoder.decode(value, { stream: true }));
    }
    consume(decoder.decode(), true);
  } finally {
    reader.releaseLock();
  }
  return count;
}

/** Execute a confirmed UI handoff against the descriptor's server-issued
 * method/path binding. Neither the action nor a model response can supply a
 * URL. The returned state describes only this browser request; the durable
 * action deliberately remains requires_ui on the server. */
export async function deliverConfirmedOperation(
  descriptor: OperationDescriptor,
  action: SessionOperationAction,
  options: DeliveryOptions = {},
): Promise<BrowserOperationResult> {
  if (descriptor.operation_id !== action.operation_id || descriptor.fingerprint !== action.fingerprint) {
    return failure(action.operation_id, {
      kind: "conflict",
      message: "The operation schema changed. Request a fresh proposal before delivery.",
      retryable: false,
    });
  }
  if (action.status !== "requires_ui" && action.status !== "ready") {
    return failure(action.operation_id, {
      kind: "invalid_state",
      message: "Confirm the operation before starting browser delivery.",
      retryable: false,
    });
  }

  const authSession = currentApiSession();
  try {
    const path = requestPath(descriptor, action);
    const deliveryArguments = materializeOperationBinaries(action.arguments, options.files ?? {});
    const method = descriptor.binding && "method" in descriptor.binding
      ? descriptor.binding.method.toUpperCase()
      : "GET";
    if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method)) {
      throw new Error(`Unsupported operation method: ${method}`);
    }
    const { body, headers } = requestBody(descriptor.delivery, deliveryArguments);
    if (!["GET", "HEAD"].includes(method)) headers.set("Idempotency-Key", action.idempotency_key);
    const response = await authorizedFetch(path, {
      method,
      body,
      headers,
      signal: options.signal,
      authSession,
    });
    assertApiSessionCurrent(authSession);

    if (!response.ok) {
      const data = await responseData(response).catch(() => null);
      return failure(action.operation_id, httpError(response, data), response.status);
    }
    if (descriptor.delivery === "download") {
      const blob = await response.blob();
      assertApiSessionCurrent(authSession);
      const filename = downloadFilename(response, `${action.operation_id.replaceAll(/[^A-Za-z0-9_.-]/g, "_")}.download`);
      saveBlob(blob, filename);
      return {
        status: "completed",
        operation_id: action.operation_id,
        data: { filename, media_type: blob.type || null, size_bytes: blob.size },
        error: null,
        proposal: null,
        http_status: response.status,
        filename,
      };
    }
    if (descriptor.delivery === "stream") {
      const eventCount = await readEventStream(response, options.onEvent);
      assertApiSessionCurrent(authSession);
      return {
        status: "completed",
        operation_id: action.operation_id,
        data: { event_count: eventCount },
        error: null,
        proposal: null,
        http_status: response.status,
      };
    }
    const data = await responseData(response);
    assertApiSessionCurrent(authSession);
    const hasTaskIdentity = Boolean(record(data) && ["task_id", "run_id", "workflow_id"].some((key) => typeof record(data)?.[key] === "string"));
    return {
      status: descriptor.delivery === "task" || response.status === 202 || hasTaskIdentity ? "accepted" : "completed",
      operation_id: action.operation_id,
      data,
      error: null,
      proposal: null,
      http_status: response.status,
    };
  } catch (error) {
    if (options.signal?.aborted) {
      return {
        status: "cancelled",
        operation_id: action.operation_id,
        data: null,
        error: { kind: "cancelled", message: "Browser delivery was cancelled.", retryable: true },
        proposal: null,
      };
    }
    return failure(action.operation_id, {
      kind: error instanceof TypeError ? "network" : "delivery",
      message: error instanceof Error ? error.message : "Browser delivery failed.",
      retryable: error instanceof TypeError,
    });
  }
}

/** Download a server-issued artifact without forwarding the AILA bearer token
 * to another origin. External artifacts are rendered as plain external links. */
export async function downloadOperationArtifact(artifact: OperationArtifact): Promise<BrowserOperationResult> {
  const operationId = "artifact";
  try {
    if (!artifact.url) throw new Error("The artifact has no download URL.");
    let path = artifact.url;
    if (!path.startsWith("/")) {
      const url = new URL(path);
      if (url.origin !== API_BASE) throw new Error("External artifacts must be opened without AILA credentials.");
      path = `${url.pathname}${url.search}`;
    }
    if (path.startsWith("//") || path.includes("\\")) throw new Error("Invalid artifact download path.");
    const authSession = currentApiSession();
    const response = await authorizedFetch(path, { authSession });
    if (!response.ok) {
      const data = await responseData(response).catch(() => null);
      return failure(operationId, httpError(response, data), response.status);
    }
    const blob = await response.blob();
    assertApiSessionCurrent(authSession);
    const filename = downloadFilename(response, artifact.label ?? artifact.artifact_id ?? "operation-artifact");
    saveBlob(blob, filename);
    return {
      status: "completed",
      operation_id: operationId,
      data: { filename, media_type: blob.type || null, size_bytes: blob.size },
      error: null,
      proposal: null,
      http_status: response.status,
      filename,
    };
  } catch (error) {
    return failure(operationId, {
      kind: "artifact",
      message: error instanceof Error ? error.message : "Artifact download failed.",
      retryable: false,
    });
  }
}
