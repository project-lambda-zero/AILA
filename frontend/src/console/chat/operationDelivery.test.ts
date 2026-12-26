// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

import { configureApi } from "../../api/client";
import type { OperationDelivery, OperationDescriptor, SessionOperationAction } from "../../api/operations";
import { deliverConfirmedOperation, type OperationStreamEvent } from "./operationDelivery";

const originalCreateObjectURL = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
const originalRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");

function makeDescriptor(delivery: OperationDelivery, method: string, path: string): OperationDescriptor {
  return {
    operation_id: `http.${delivery}_operation`,
    origin: "http",
    module_id: "new_module",
    server_id: null,
    summary: `${delivery} operation`,
    description: "Generic delivery fixture",
    examples: [],
    input_schema: { type: "object", properties: {} },
    output_schema: null,
    risk: delivery === "download" || delivery === "stream" ? "read" : "write",
    delivery,
    required_role: null,
    grant_required: false,
    fingerprint: "fp-1",
    presentation: null,
    binding: { method, path },
  };
}

function makeAction(overrides: Partial<SessionOperationAction> = {}): SessionOperationAction {
  return {
    id: "action-1",
    kind: "operation",
    operation_id: "http.upload_operation",
    label: "Upload",
    summary: "Upload exactly one file",
    arguments: {},
    risk: "write",
    delivery: "upload",
    fingerprint: "fp-1",
    idempotency_key: "session-operation:stored-hash",
    status: "requires_ui",
    result: null,
    error: null,
    created_at: "2026-12-08T00:00:00Z",
    updated_at: "2026-12-08T00:00:00Z",
    confirmed_at: "2026-12-08T00:01:00Z",
    completed_at: null,
    ...overrides,
  };
}

function urlOf(input: RequestInfo | URL): URL {
  return new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url);
}

afterEach(() => {
  configureApi({ getToken: () => null, renewSession: async () => null });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  if (originalCreateObjectURL) Object.defineProperty(URL, "createObjectURL", originalCreateObjectURL);
  else Reflect.deleteProperty(URL, "createObjectURL");
  if (originalRevokeObjectURL) Object.defineProperty(URL, "revokeObjectURL", originalRevokeObjectURL);
  else Reflect.deleteProperty(URL, "revokeObjectURL");
});

describe("deliverConfirmedOperation", () => {
  it("uses the trusted binding and stored idempotency key with real multipart Files", async () => {
    configureApi({ getToken: () => "secret-token", renewSession: async () => null });
    const descriptor = makeDescriptor("upload", "POST", "/targets/{target_id}/evidence");
    const placeholder = {
      __aila_binary__: { name: "sample.bin", size: 3, media_type: "application/octet-stream" },
    };
    const action = makeAction({
      operation_id: descriptor.operation_id,
      arguments: {
        path: { target_id: "target 1" },
        query: { mode: "safe", flags: ["a", "b"] },
        body: { file: placeholder, note: "preserve", nested: { valid: true } },
        url: "https://untrusted.invalid/never-used",
      },
    });
    const file = new File(["abc"], "sample.bin", { type: "application/octet-stream" });
    const uploaded: FormData[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = urlOf(input);
      expect(url.pathname).toBe("/targets/target%201/evidence");
      expect(url.searchParams.get("mode")).toBe("safe");
      expect(url.searchParams.getAll("flags")).toEqual(["a", "b"]);
      expect(init?.method).toBe("POST");
      if (!(init?.body instanceof FormData)) throw new Error("Expected a multipart request body.");
      uploaded.push(init.body);
      const headers = new Headers(init?.headers);
      expect(headers.get("Authorization")).toBe("Bearer secret-token");
      expect(headers.get("Idempotency-Key")).toBe("session-operation:stored-hash");
      expect(headers.has("Content-Type")).toBe(false);
      return new Response(JSON.stringify({ upload_id: "upload-1" }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await deliverConfirmedOperation(descriptor, action, { files: { "/body/file": file } });
    expect(result.status).toBe("completed");
    expect(result.data).toEqual({ upload_id: "upload-1" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(uploaded).toHaveLength(1);
    const form = uploaded[0];
    if (!form) throw new Error("The multipart request body was not captured.");
    const uploadedFile = form.get("file");
    if (!(uploadedFile instanceof File)) throw new Error("The multipart file field is not a File.");
    expect(uploadedFile.name).toBe("sample.bin");
    expect(uploadedFile.type).toBe("application/octet-stream");
    expect(uploadedFile.size).toBe(3);
    await expect(uploadedFile.text()).resolves.toBe("abc");
    expect(form.get("note")).toBe("preserve");
    expect(form.get("nested")).toBe("{\"valid\":true}");
  });

  it("refuses empty or changed reattachments before any upload request", async () => {
    const descriptor = makeDescriptor("upload", "POST", "/uploads");
    const action = makeAction({
      operation_id: descriptor.operation_id,
      arguments: { body: { file: { __aila_binary__: { name: "a.bin", size: 1, media_type: "text/plain" } } } },
    });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const missing = await deliverConfirmedOperation(descriptor, action, { files: {} });
    expect(missing.status).toBe("failed");
    expect(missing.error?.message).toContain("fresh proposal");
    const changed = await deliverConfirmedOperation(descriptor, action, {
      files: { "/body/file": new File(["b"], "b.bin", { type: "text/plain" }) },
    });
    expect(changed.status).toBe("failed");
    expect(changed.error?.message).toContain("fresh proposal");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("downloads a real response blob under the server filename", async () => {
    const descriptor = makeDescriptor("download", "GET", "/reports/{report_id}");
    const action = makeAction({
      operation_id: descriptor.operation_id,
      delivery: "download",
      risk: "read",
      arguments: { path: { report_id: "r 1" } },
    });
    const pdfBytes = new TextEncoder().encode("%PDF-1.4\n");
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      expect(urlOf(input).pathname).toBe("/reports/r%201");
      return new Response(pdfBytes, {
        status: 200,
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": "attachment; filename=\"report.pdf\"",
        },
      });
    }));
    const create = vi.fn(() => "blob:report");
    const revoke = vi.fn();
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: create });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revoke });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);

    const result = await deliverConfirmedOperation(descriptor, action);
    expect(result.status).toBe("completed");
    expect(result.filename).toBe("report.pdf");
    expect(result.data).toEqual({ filename: "report.pdf", media_type: "application/pdf", size_bytes: 9 });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ size: 9, type: "application/pdf" }));
    expect(click).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith("blob:report");
  });

  it("streams authenticated SSE across split CRLF chunks and reports live events", async () => {
    const descriptor = makeDescriptor("stream", "GET", "/streams/live");
    const action = makeAction({
      operation_id: descriptor.operation_id,
      delivery: "stream",
      risk: "read",
      arguments: {},
    });
    const encoder = new TextEncoder();
    const chunks = [
      "event: progress\r",
      "\nid: 7\r\ndata: {\"percent\":",
      "40}\r\n\r\nevent: done\ndata: {\"ok\":true}\n\n",
    ];
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(new Headers(init?.headers).get("Accept")).toBe("text/event-stream");
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
          controller.close();
        },
      });
      return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    }));
    const events: OperationStreamEvent[] = [];

    const result = await deliverConfirmedOperation(descriptor, action, { onEvent: (event) => events.push(event) });
    expect(result.status).toBe("completed");
    expect(result.data).toEqual({ event_count: 2 });
    expect(events).toEqual([
      { event: "progress", data: { percent: 40 }, id: "7" },
      { event: "done", data: { ok: true } },
    ]);
  });

  it("supports aborting a live stream as a cancelled browser outcome", async () => {
    const descriptor = makeDescriptor("stream", "GET", "/streams/live");
    const action = makeAction({ operation_id: descriptor.operation_id, delivery: "stream", risk: "read" });
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      // The ES2022 test lib predates Promise.withResolvers.
      let rejectResponse: (reason?: unknown) => void = () => {};
      const response = new Promise<Response>((_resolve, reject) => {
        rejectResponse = reject;
      });
      init?.signal?.addEventListener("abort", () => rejectResponse(new DOMException("Aborted", "AbortError")), { once: true });
      return response;
    }));
    const controller = new AbortController();
    const pending = deliverConfirmedOperation(descriptor, action, { signal: controller.signal });
    controller.abort();
    const result = await pending;
    expect(result.status).toBe("cancelled");
    expect(result.error?.kind).toBe("cancelled");
  });

  it("keeps task responses accepted rather than fabricating completion", async () => {
    const descriptor = makeDescriptor("task", "POST", "/tasks");
    const action = makeAction({
      operation_id: descriptor.operation_id,
      delivery: "task",
      arguments: { body: { name: "analysis" } },
    });
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body))).toEqual({ name: "analysis" });
      expect(new Headers(init?.headers).get("Idempotency-Key")).toBe("session-operation:stored-hash");
      return new Response(JSON.stringify({ task_id: "task-1", status: "queued" }), {
        status: 202,
        headers: { "Content-Type": "application/json" },
      });
    }));

    const result = await deliverConfirmedOperation(descriptor, action);
    expect(result.status).toBe("accepted");
    expect(result.data).toEqual({ task_id: "task-1", status: "queued" });
  });

  it("returns typed HTTP failures and blocks stale fingerprints before fetch", async () => {
    const descriptor = makeDescriptor("task", "POST", "/tasks");
    const action = makeAction({ operation_id: descriptor.operation_id, delivery: "task" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ detail: "Denied by policy" }), {
      status: 403,
      headers: { "Content-Type": "application/json" },
    })));
    const denied = await deliverConfirmedOperation(descriptor, action);
    expect(denied.status).toBe("failed");
    expect(denied.error).toMatchObject({ kind: "http", message: "Denied by policy", retryable: false });

    const stale = await deliverConfirmedOperation(descriptor, action, {});
    const mismatch = await deliverConfirmedOperation(descriptor, { ...action, fingerprint: "old" });
    expect(mismatch.status).toBe("conflict");
    expect(stale.status).toBe("failed");
  });
});
