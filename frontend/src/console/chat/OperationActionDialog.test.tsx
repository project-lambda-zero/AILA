// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  OperationDescriptor,
  OperationResult,
  SessionOperationAction,
} from "../../api/operations";
import OperationActionDialog from "./OperationActionDialog";
import OperationActionCard from "./OperationActionCard";
import type { OperationBinaryFileMap } from "./operationBinary";
import type { OperationSecretMap } from "./operationSecrets";

const clients: QueryClient[] = [];

const descriptor: OperationDescriptor = {
  operation_id: "http.create_report",
  origin: "http",
  module_id: "new_module",
  server_id: null,
  summary: "Create report",
  description: "Create a report",
  examples: [],
  input_schema: { type: "object", properties: {} },
  output_schema: null,
  risk: "write",
  delivery: "json",
  required_role: null,
  grant_required: false,
  fingerprint: "fp-1",
  presentation: "structured",
  binding: { method: "POST", path: "/new-module/reports" },
};

function makeAction(overrides: Partial<SessionOperationAction> = {}): SessionOperationAction {
  return {
    id: "action-1",
    kind: "operation",
    operation_id: descriptor.operation_id,
    label: "Create report",
    summary: "Create a report after approval",
    arguments: { query: { mode: "safe" } },
    risk: "write",
    delivery: "json",
    fingerprint: "fp-1",
    idempotency_key: "session-operation:hash",
    status: "pending",
    result: null,
    error: null,
    created_at: "2026-12-08T00:00:00Z",
    updated_at: "2026-12-08T00:00:00Z",
    confirmed_at: null,
    completed_at: null,
    ...overrides,
  };
}

function makeResult(overrides: Partial<OperationResult> = {}): OperationResult {
  return {
    status: "completed",
    operation_id: descriptor.operation_id,
    data: null,
    error: null,
    proposal: null,
    ...overrides,
  };
}

const SECRET_POINTER = "/body/credential_imports/0/value";
const secureDescriptor: OperationDescriptor = {
  ...descriptor,
  operation_id: "http.create_pentest_campaign",
  summary: "Create pentest campaign",
  input_schema: {
    $defs: { credential: { type: "string", writeOnly: true } },
    type: "object",
    required: ["body"],
    properties: {
      body: {
        type: "object",
        required: ["credential_imports"],
        properties: {
          credential_imports: {
            type: "array",
            items: {
              type: "object",
              required: ["name", "value"],
              properties: {
                name: { type: "string" },
                value: { $ref: "#/$defs/credential" },
              },
            },
          },
        },
      },
    },
  },
  binding: { method: "POST", path: "/pentest/campaigns" },
};

function securePlaceholder(salt = "a") {
  return { __aila_secure_input__: { salt: salt.repeat(64), sha256: "b".repeat(64) } };
}

function makeSecureAction(overrides: Partial<SessionOperationAction> = {}): SessionOperationAction {
  return makeAction({
    operation_id: secureDescriptor.operation_id,
    label: secureDescriptor.summary,
    arguments: {
      body: { credential_imports: [{ name: "primary", value: securePlaceholder() }] },
    },
    ...overrides,
  });
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
}

function dataJson(value: unknown, status = 200): Response {
  return json({ data: value, error: null, meta: {} }, status);
}

function renderDialog(
  initialAction: SessionOperationAction,
  files?: OperationBinaryFileMap,
  onReplaceAction = vi.fn(),
  initialSecrets?: OperationSecretMap,
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  const onFilesChange = vi.fn();
  const onSecretsChange = vi.fn();
  function Harness() {
    const [currentFiles, setCurrentFiles] = useState<OperationBinaryFileMap | undefined>(files);
    const [currentSecrets, setCurrentSecrets] = useState<OperationSecretMap | undefined>(initialSecrets);
    return (
      <OperationActionDialog
        sessionId="session-1"
        initialAction={initialAction}
        files={currentFiles}
        onFilesChange={(actionId, next) => {
          onFilesChange(actionId, next);
          setCurrentFiles(next);
        }}
        secrets={currentSecrets}
        onSecretsChange={(actionId, next) => {
          onSecretsChange(actionId, next);
          setCurrentSecrets(next);
        }}
        onReplaceAction={onReplaceAction}
        onClose={vi.fn()}
        onOpenWizard={vi.fn()}
      />
    );
  }
  render(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>,
  );
  return { onFilesChange, onSecretsChange, onReplaceAction };
}

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("OperationActionDialog", () => {
  it("confirms the durable proposal and renders task ids, artifacts, and structured results", async () => {
    const pending = makeAction();
    const result = makeResult({
      data: {
        report: { id: "report-1", status: "stored" },
        task_id: "task-123",
        run_id: "run-456",
        artifacts: [{ artifact_id: "artifact-1", label: "report.pdf", url: "/artifacts/artifact-1", media_type: "application/pdf", size_bytes: 42 }],
      },
    });
    const completed = makeAction({ status: "completed", result, confirmed_at: "2026-12-08T00:01:00Z", completed_at: "2026-12-08T00:01:00Z" });
    let current = pending;
    let confirmations = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url);
      if (url.pathname === `/operations/${descriptor.operation_id}`) return dataJson(descriptor);
      if (url.pathname === "/sessions/session-1/actions/action-1" && !init?.method) return dataJson(current);
      if (url.pathname === "/sessions/session-1/actions/action-1/confirm") {
        confirmations += 1;
        expect(init?.body).toBe(JSON.stringify({ secrets: {} }));
        current = completed;
        return dataJson({ action: completed, result, message: null });
      }
      return json({ detail: "not found" }, 404);
    }));
    renderDialog(pending);

    expect(await screen.findByRole("dialog", { name: "Create report" })).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "confirm operation" }));
    expect((await screen.findAllByText("success")).length).toBeGreaterThan(0);
    expect(screen.getByText("task-123")).toBeTruthy();
    expect(screen.getByText("run-456")).toBeTruthy();
    expect(screen.getByText("report.pdf")).toBeTruthy();
    expect(screen.getByText("report-1")).toBeTruthy();
    expect(confirmations).toBe(1);
  });

  it("rejects a proposal into the durable cancelled state", async () => {
    const pending = makeAction();
    const result = makeResult({ status: "cancelled" });
    const cancelled = makeAction({ status: "cancelled", result });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url);
      if (url.pathname === `/operations/${descriptor.operation_id}`) return dataJson(descriptor);
      if (url.pathname === "/sessions/session-1/actions/action-1") return dataJson(pending);
      if (url.pathname === "/sessions/session-1/actions/action-1/reject") {
        return dataJson({ action: cancelled, result, message: null });
      }
      return json({ detail: "not found" }, 404);
    }));
    renderDialog(pending);

    fireEvent.click(await screen.findByRole("button", { name: "reject proposal" }));
    expect((await screen.findAllByText("cancelled")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "confirm operation" })).toBeNull();
  });

  it("renders structured failures and conflict states without approval controls", async () => {
    const result = makeResult({
      status: "failed",
      error: { kind: "validation", message: "Target is invalid", retryable: false, details: { field: "target" } },
    });
    const failed = makeAction({ status: "failed", result, error: result.error });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url);
      if (url.pathname === `/operations/${descriptor.operation_id}`) return dataJson(descriptor);
      if (url.pathname === "/sessions/session-1/actions/action-1") return dataJson(failed);
      return json({ detail: "not found" }, 404);
    }));
    renderDialog(failed);

    expect(await screen.findByText("validation: Target is invalid")).toBeTruthy();
    expect(screen.getAllByText("failure").length).toBeGreaterThan(0);
    expect(screen.getByText(/field/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "confirm operation" })).toBeNull();
  });

  it("shows an authoritative confirmation conflict and never claims completion", async () => {
    const pending = makeAction();
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url);
      if (url.pathname === `/operations/${descriptor.operation_id}`) return dataJson(descriptor);
      if (url.pathname === "/sessions/session-1/actions/action-1") return dataJson(pending);
      if (url.pathname === "/sessions/session-1/actions/action-1/confirm") {
        return dataJson({ action: null, result: makeResult({ status: "conflict" }), message: null }, 409);
      }
      return json({ detail: "not found" }, 404);
    }));
    renderDialog(pending);

    fireEvent.click(await screen.findByRole("button", { name: "confirm operation" }));
    expect(await screen.findByText(/Operation conflict:/)).toBeTruthy();
    expect(screen.queryByText("success")).toBeNull();
  });

  it("creates a fresh durable action from generic scalar, object, and array edits", async () => {
    const editableDescriptor: OperationDescriptor = {
      ...descriptor,
      input_schema: {
        type: "object",
        properties: {
          query: {
            type: "object",
            properties: {
              mode: { type: "string", enum: ["safe", "fast"] },
              count: { type: "integer", minimum: 1 },
            },
          },
          body: {
            type: "object",
            required: ["name"],
            properties: {
              name: { type: "string", minLength: 3 },
              tags: { type: "array", items: { type: "string" } },
            },
          },
        },
      },
    };
    const pending = makeAction({
      arguments: { query: { mode: "safe", count: 1 }, body: { name: "original", tags: ["one"] } },
    });
    const revised = makeAction({ id: "action-revised", arguments: pending.arguments });
    const onReplaceAction = vi.fn();
    let invocationBody = "";
    let rejections = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url);
      if (url.pathname === `/operations/${descriptor.operation_id}`) return dataJson(editableDescriptor);
      if (url.pathname === "/sessions/session-1/actions/action-1") return dataJson(pending);
      if (url.pathname === "/sessions/session-1/actions/action-1/reject") {
        rejections += 1;
        return dataJson({ action: pending, result: makeResult({ status: "cancelled" }), message: null });
      }
      if (url.pathname === `/sessions/session-1/operations/${descriptor.operation_id}/invoke`) {
        invocationBody = String(init?.body);
        return dataJson({ action: revised, result: makeResult({ status: "awaiting_confirmation" }), message: null });
      }
      return json({ detail: "not found" }, 404);
    }));
    renderDialog(pending, undefined, onReplaceAction);

    const edit = await screen.findByRole("button", { name: "edit arguments" });
    await waitFor(() => expect((edit as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(edit);
    fireEvent.change(await screen.findByLabelText("name"), { target: { value: "revised" } });
    fireEvent.click(screen.getByRole("combobox", { name: "mode" }));
    fireEvent.pointerDown(await screen.findByRole("option", { name: "fast" }), { pointerType: "mouse" });
    fireEvent.click(screen.getByRole("option", { name: "fast" }));
    fireEvent.change(screen.getByLabelText("count"), { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "add item" }));
    fireEvent.change(await screen.findByLabelText("tags 2"), { target: { value: "two" } });
    fireEvent.click(screen.getByRole("button", { name: "create revised proposal" }));

    await waitFor(() => expect(onReplaceAction).toHaveBeenCalled());
    expect(JSON.parse(invocationBody)).toEqual({
      arguments: { query: { mode: "fast", count: 3 }, body: { name: "revised", tags: ["one", "two"] } },
    });
    expect(onReplaceAction.mock.calls[0][0]).toEqual(revised);
    expect(rejections).toBe(0);
    expect(pending.arguments).toEqual({ query: { mode: "safe", count: 1 }, body: { name: "original", tags: ["one"] } });
  });

  it("renders only secure metadata, confirms exact pointers, and clears executed secrets", async () => {
    const rawCookie = "raw-cookie-for-confirmation";
    const pending = makeSecureAction();
    const result = makeResult({
      operation_id: secureDescriptor.operation_id,
      data: { campaign: { id: "campaign-1", credential_imports: [{ name: "primary", status: "imported" }] } },
    });
    const completed = makeSecureAction({
      status: "completed",
      result,
      confirmed_at: "2026-12-08T00:01:00Z",
      completed_at: "2026-12-08T00:01:00Z",
    });
    let current = pending;
    let confirmationBody = "";
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url);
      if (url.pathname === `/operations/${secureDescriptor.operation_id}`) return dataJson(secureDescriptor);
      if (url.pathname === "/sessions/session-1/actions/action-1" && !init?.method) return dataJson(current);
      if (url.pathname === "/sessions/session-1/actions/action-1/confirm") {
        confirmationBody = String(init?.body);
        current = completed;
        return dataJson({ action: completed, result, message: null });
      }
      return json({ detail: "not found" }, 404);
    }));
    const rendered = renderDialog(pending, undefined, vi.fn(), { [SECRET_POINTER]: rawCookie });

    expect(await screen.findByText("__aila_secure_input__")).toBeTruthy();
    expect(screen.getByText("a".repeat(64))).toBeTruthy();
    expect(screen.getByText("b".repeat(64))).toBeTruthy();
    expect(document.body.textContent).not.toContain(rawCookie);
    fireEvent.click(screen.getByRole("button", { name: "confirm operation" }));

    expect(await screen.findByText("campaign-1")).toBeTruthy();
    expect(screen.getByText("imported")).toBeTruthy();
    expect(JSON.parse(confirmationBody)).toEqual({ secrets: { [SECRET_POINTER]: rawCookie } });
    await waitFor(() => expect(rendered.onSecretsChange).toHaveBeenCalledWith("action-1", {}));
    expect(document.body.textContent).not.toContain(rawCookie);

    const history = render(<OperationActionCard action={completed} onReview={vi.fn()} />);
    expect(history.container.textContent).toContain("campaign-1");
    expect(history.container.textContent).toContain("imported");
    expect(history.container.textContent).not.toContain(rawCookie);
  });

  it("requires masked re-entry after reload and keeps backend rejection free of plaintext", async () => {
    const pending = makeSecureAction();
    const result = makeResult({
      operation_id: secureDescriptor.operation_id,
      data: { campaign: { id: "campaign-reloaded", credential_imports: [] } },
    });
    const completed = makeSecureAction({ status: "completed", result });
    let current = pending;
    let confirmations = 0;
    const confirmationBodies: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url);
      if (url.pathname === `/operations/${secureDescriptor.operation_id}`) return dataJson(secureDescriptor);
      if (url.pathname === "/sessions/session-1/actions/action-1" && !init?.method) return dataJson(current);
      if (url.pathname === "/sessions/session-1/actions/action-1/confirm") {
        confirmations += 1;
        confirmationBodies.push(String(init?.body));
        if (confirmations === 1) return json({ detail: "Secure value verification failed" }, 422);
        current = completed;
        return dataJson({ action: completed, result, message: null });
      }
      return json({ detail: "not found" }, 404);
    }));
    renderDialog(pending);

    const secret = await screen.findByLabelText(`secret ${SECRET_POINTER}`) as HTMLInputElement;
    expect(secret.type).toBe("password");
    expect(secret.autocomplete).toBe("off");
    expect(secret.value).toBe("");
    expect(screen.queryByRole("button", { name: "confirm operation" })).toBeNull();
    expect(screen.getByText(/Re-enter each secure value/)).toBeTruthy();

    fireEvent.change(secret, { target: { value: "wrong-cookie" } });
    fireEvent.click(screen.getByRole("button", { name: "confirm operation" }));
    expect(await screen.findByText(/Secure value verification failed/)).toBeTruthy();
    expect(screen.queryByText("campaign-reloaded")).toBeNull();
    expect(document.body.textContent).not.toContain("wrong-cookie");

    fireEvent.change(secret, { target: { value: "correct-cookie" } });
    fireEvent.click(screen.getByRole("button", { name: "confirm operation" }));
    expect(await screen.findByText("campaign-reloaded")).toBeTruthy();
    expect(confirmationBodies.map((body) => JSON.parse(body))).toEqual([
      { secrets: { [SECRET_POINTER]: "wrong-cookie" } },
      { secrets: { [SECRET_POINTER]: "correct-cookie" } },
    ]);
    expect(document.body.textContent).not.toContain("correct-cookie");
  });

  it("restores remembered secrets into revisions without persisting them in either proposal", async () => {
    const rawCookie = "remembered-revision-cookie";
    const pending = makeSecureAction();
    const revised = makeSecureAction({
      id: "action-revised",
      arguments: {
        body: { credential_imports: [{ name: "revised", value: securePlaceholder("c") }] },
      },
    });
    const onReplaceAction = vi.fn();
    let invocationBody = "";
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url);
      if (url.pathname === `/operations/${secureDescriptor.operation_id}`) return dataJson(secureDescriptor);
      if (url.pathname === "/sessions/session-1/actions/action-1") return dataJson(pending);
      if (url.pathname === `/sessions/session-1/operations/${secureDescriptor.operation_id}/invoke`) {
        invocationBody = String(init?.body);
        return dataJson({
          action: revised,
          result: makeResult({ status: "awaiting_confirmation", operation_id: secureDescriptor.operation_id }),
          message: null,
        });
      }
      return json({ detail: "not found" }, 404);
    }));
    renderDialog(pending, undefined, onReplaceAction, { [SECRET_POINTER]: rawCookie });

    const edit = await screen.findByRole("button", { name: "edit arguments" });
    await waitFor(() => expect((edit as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(edit);
    const secret = await screen.findByLabelText("value") as HTMLInputElement;
    expect(secret.type).toBe("password");
    expect(secret.value).toBe(rawCookie);
    expect(document.body.textContent).not.toContain(rawCookie);
    fireEvent.change(screen.getByLabelText("name"), { target: { value: "revised" } });
    fireEvent.click(screen.getByRole("button", { name: "create revised proposal" }));

    await waitFor(() => expect(onReplaceAction).toHaveBeenCalled());
    expect(JSON.parse(invocationBody)).toEqual({
      arguments: { body: { credential_imports: [{ name: "revised", value: rawCookie }] } },
    });
    expect(onReplaceAction.mock.calls[0][0]).toEqual(revised);
    expect(onReplaceAction.mock.calls[0][2]).toEqual({ [SECRET_POINTER]: rawCookie });
    expect(JSON.stringify(pending.arguments)).not.toContain(rawCookie);
    expect(JSON.stringify(revised.arguments)).not.toContain(rawCookie);
    expect(document.body.textContent).not.toContain(rawCookie);
  });

  it("requires reattachment and a fresh upload proposal after reload", async () => {
    const placeholder = {
      __aila_binary__: { name: "old.bin", size: 3, media_type: "application/octet-stream" },
    };
    const uploadDescriptor: OperationDescriptor = {
      ...descriptor,
      delivery: "upload",
      input_schema: {
        type: "object",
        properties: { body: { type: "object", properties: { file: { type: "string", format: "binary" } } } },
      },
      binding: { method: "POST", path: "/new-module/uploads" },
    };
    const pending = makeAction({
      delivery: "upload",
      arguments: { body: { file: placeholder, note: "keep" } },
    });
    const fresh = makeAction({ id: "action-2", delivery: "upload", arguments: pending.arguments });
    const onReplaceAction = vi.fn();
    let oldConfirmations = 0;
    let freshBody = "";
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url);
      if (url.pathname === `/operations/${descriptor.operation_id}`) return dataJson(uploadDescriptor);
      if (url.pathname === "/sessions/session-1/actions/action-1") return dataJson(pending);
      if (url.pathname === "/sessions/session-1/actions/action-1/confirm") {
        oldConfirmations += 1;
        return dataJson({ action: null, result: makeResult(), message: null });
      }
      if (url.pathname === `/sessions/session-1/operations/${descriptor.operation_id}/invoke`) {
        freshBody = String(init?.body);
        return dataJson({
          action: fresh,
          result: makeResult({ status: "awaiting_confirmation" }),
          message: null,
        });
      }
      return json({ detail: "not found" }, 404);
    }));
    const rendered = renderDialog(pending, undefined, onReplaceAction);

    expect(await screen.findByText(/Reattachment changes the approved file scope/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "confirm operation" })).toBeNull();
    const file = new File(["new"], "new.bin", { type: "application/octet-stream" });
    fireEvent.change(screen.getByLabelText("old.bin"), { target: { files: [file] } });
    fireEvent.click(screen.getByRole("button", { name: "prepare fresh proposal" }));

    await waitFor(() => expect(onReplaceAction).toHaveBeenCalled());
    expect(oldConfirmations).toBe(0);
    expect(JSON.parse(freshBody).arguments.body.file.__aila_binary__).toEqual({
      name: "new.bin",
      size: 3,
      media_type: "application/octet-stream",
    });
    expect(JSON.parse(freshBody).arguments.body.note).toBe("keep");
    const handedOffFiles = onReplaceAction.mock.calls[0][1] as OperationBinaryFileMap;
    expect(handedOffFiles["/body/file"]).toBe(file);
    expect(rendered.onFilesChange).toHaveBeenCalled();
  });
});
