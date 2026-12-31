// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OperationDescriptor, SessionOperationAction } from "../../api/operations";
import OperationCatalog from "./OperationCatalog";

const clients: QueryClient[] = [];

function descriptor(operationId: string, summary: string, risk: "read" | "write"): OperationDescriptor {
  return {
    operation_id: operationId,
    origin: "http",
    module_id: "new_module",
    server_id: null,
    summary,
    description: `${summary} without any chat-specific component`,
    examples: [],
    input_schema: risk === "read"
      ? {
          type: "object",
          required: ["path"],
          properties: {
            path: {
              type: "object",
              required: ["target_id"],
              properties: { target_id: { type: "string", minLength: 3 } },
            },
            query: {
              type: "object",
              properties: { mode: { type: "string", enum: ["safe", "fast"], default: "safe" } },
            },
          },
        }
      : { type: "object", properties: {} },
    output_schema: null,
    risk,
    delivery: "json",
    required_role: null,
    grant_required: false,
    fingerprint: `fp-${operationId}`,
    presentation: "structured",
    binding: { method: risk === "read" ? "GET" : "POST", path: `/new-module/${operationId}` },
  };
}

function action(operationId: string): SessionOperationAction {
  return {
    id: "action-1",
    kind: "operation",
    operation_id: operationId,
    label: "Create report",
    summary: "Create a report after approval",
    arguments: {},
    risk: "write",
    delivery: "json",
    fingerprint: `fp-${operationId}`,
    idempotency_key: "session-operation:hash",
    status: "pending",
    result: null,
    error: null,
    created_at: "2026-12-08T00:00:00Z",
    updated_at: "2026-12-08T00:00:00Z",
    confirmed_at: null,
    completed_at: null,
  };
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
}

function dataJson(value: unknown, status = 200): Response {
  return json({ data: value, error: null, meta: {} }, status);
}

function activateOption(option: HTMLElement): void {
  fireEvent.pointerDown(option, { pointerType: "mouse" });
  fireEvent.click(option);
}

function renderCatalog(onOpenAction = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <OperationCatalog sessionId="session-1" onClose={onClose} onOpenAction={onOpenAction} />
    </QueryClientProvider>,
  );
  return { onOpenAction, onClose };
}

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("OperationCatalog", () => {
  it("debounces bursts to one request and exposes progress until that request settles", async () => {
    const read = descriptor("http.inspect_target", "Inspect target", "read");
    const requested: URL[] = [];
    let finishSearch: ((response: Response) => void) | null = null;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url);
      if (url.pathname === "/operations") {
        requested.push(url);
        if (url.searchParams.get("query") === "inspect") {
          // The ES2022 test lib predates Promise.withResolvers.
          return new Promise<Response>((resolve) => {
            finishSearch = resolve;
          });
        }
        return dataJson({ items: [read], total: 1, module_counts: { new_module: 1 }, origin_counts: { http: 1 } });
      }
      return json({ detail: "not found" }, 404);
    }));
    renderCatalog();
    expect(await screen.findByText("1 shown · 1 matching operations")).toBeTruthy();
    expect(requested).toHaveLength(1);

    const search = await screen.findByRole("searchbox", { name: "search operations" });
    await waitFor(() => expect(document.activeElement).toBe(search));
    vi.useFakeTimers();
    fireEvent.change(search, { target: { value: "i" } });
    fireEvent.change(search, { target: { value: "ins" } });
    fireEvent.change(search, { target: { value: "inspect" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(249);
    });
    expect(requested).toHaveLength(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(requested).toHaveLength(2);
    expect(requested.filter((url) => url.searchParams.get("query") === "inspect")).toHaveLength(1);
    expect(screen.getByText("Updating operation results…")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Operation catalog" }).getAttribute("aria-busy")).toBe("true");
    expect(finishSearch).not.toBeNull();

    await act(async () => {
      finishSearch?.(dataJson({ items: [read], total: 1, module_counts: { new_module: 1 }, origin_counts: { http: 1 } }));
      // Flush the fetch -> response-body -> query-notification promise chain,
      // not just the resolver's first microtask.
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByText("1 shown · 1 matching operations")).toBeTruthy();
    expect(screen.queryByText("discovering operations")).toBeNull();
    expect(screen.getByRole("region", { name: "Operation catalog" }).getAttribute("aria-busy")).toBe("false");
  });

  it("announces initial and retained-result updates through error and success", async () => {
    const read = descriptor("http.inspect_target", "Inspect target", "read");
    const semantic = descriptor("mcp.incidents", "Semantic incidents", "read");
    let resolveInitial: ((response: Response) => void) | null = null;
    let rejectSemantic: ((error: Error) => void) | null = null;
    let resolveSemantic: ((response: Response) => void) | null = null;
    let semanticAttempts = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url);
      if (url.pathname !== "/operations") return json({ detail: "not found" }, 404);
      if (url.searchParams.get("mode") === "semantic") {
        semanticAttempts += 1;
        if (semanticAttempts === 1) {
          // The ES2022 test lib predates Promise.withResolvers.
          return new Promise<Response>((_resolve, reject) => {
            rejectSemantic = reject;
          });
        }
        return new Promise<Response>((resolve) => {
          resolveSemantic = resolve;
        });
      }
      return new Promise<Response>((resolve) => {
        resolveInitial = resolve;
      });
    }));
    renderCatalog();

    expect(screen.getByText("Loading operation results…")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Operation catalog" }).getAttribute("aria-busy")).toBe("true");
    await act(async () => {
      resolveInitial?.(dataJson({ items: [read], total: 608, module_counts: { new_module: 1 }, origin_counts: { http: 1 } }));
    });
    expect(await screen.findByText("1 shown · 608 matching operations")).toBeTruthy();

    fireEvent.click(screen.getByRole("combobox", { name: "discovery" }));
    activateOption(await screen.findByRole("option", { name: "semantic" }));
    await waitFor(() => expect(rejectSemantic).not.toBeNull());
    expect(screen.getByText("Updating operation results…")).toBeTruthy();
    expect((screen.getByRole("button", { name: /Inspect target/ }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText("No operations match these filters.")).toBeNull();

    await act(async () => {
      rejectSemantic?.(new Error("Semantic search offline"));
    });
    expect(await screen.findByText(/Semantic search offline|The request failed/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Inspect target/ })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "retry operation search" }));
    await waitFor(() => expect(resolveSemantic).not.toBeNull());
    expect(screen.getByText("Updating operation results…")).toBeTruthy();
    await act(async () => {
      resolveSemantic?.(dataJson({
        items: [semantic], total: 1, module_counts: {}, origin_counts: { mcp: 1 },
        search_mode: "semantic", semantic_status: "ready",
      }));
    });
    expect(await screen.findByText("1 shown · 1 matching operations")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Semantic incidents/ })).toBeTruthy();
    expect(screen.queryByText("Updating operation results…")).toBeNull();
    expect(screen.queryByText(/Semantic search offline|The request failed/)).toBeNull();
    expect(screen.getByRole("region", { name: "Operation catalog" }).getAttribute("aria-busy")).toBe("false");
  });

  it("uses canonical module labels while retaining raw ids in requests", async () => {
    const read = { ...descriptor("vr.inspect_target", "Inspect target", "read"), module_id: "vr" };
    const campaign = { ...descriptor("pentest.create_campaign", "Create campaign", "write"), module_id: "pentest" };
    const requested: URL[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url);
      if (url.pathname === "/operations") {
        requested.push(url);
        return dataJson({
          items: [read, campaign],
          total: 2,
          module_counts: { vr: 1, pentest: 1 },
          origin_counts: { http: 2 },
        });
      }
      return json({ detail: "not found" }, 404);
    }));
    renderCatalog();

    await screen.findByText("2 shown · 2 matching operations");
    expect(screen.getByText("vulnerability research")).toBeTruthy();
    expect(screen.getByText("Agent Endpoint Tests")).toBeTruthy();
    expect(screen.queryByText("vr")).toBeNull();
    expect(screen.queryByText("pentest")).toBeNull();

    fireEvent.click(screen.getByRole("combobox", { name: "module" }));
    expect(await screen.findByRole("option", { name: "vulnerability research (1)" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "vr (1)" })).toBeNull();
    expect(screen.queryByRole("option", { name: "pentest (1)" })).toBeNull();
    activateOption(screen.getByRole("option", { name: "Agent Endpoint Tests (1)" }));
    await waitFor(() => expect(requested.some((url) => url.searchParams.get("module_id") === "pentest")).toBe(true));

    fireEvent.click(screen.getByRole("combobox", { name: "module" }));
    activateOption(await screen.findByRole("option", { name: "vulnerability research (1)" }));
    await waitFor(() => expect(requested.some((url) => url.searchParams.get("module_id") === "vr")).toBe(true));
  });

  it("discovers a new module, validates its generated schema, and runs a safe read", async () => {
    const read = descriptor("http.inspect_target", "Inspect target", "read");
    const write = descriptor("http.create_report", "Create report", "write");
    const invoke = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url);
      if (url.pathname === "/operations") {
        return dataJson({ items: [read, write], total: 2, module_counts: { new_module: 2 }, origin_counts: { http: 2 } });
      }
      if (url.pathname === `/operations/${read.operation_id}`) return dataJson(read);
      if (url.pathname === `/sessions/session-1/operations/${read.operation_id}/invoke`) {
        invoke(init?.body);
        return dataJson({
          action: null,
          result: { status: "completed", operation_id: read.operation_id, data: { target: "target-1", findings: 0 }, error: null, proposal: null },
          message: null,
        });
      }
      return json({ detail: "not found" }, 404);
    }));
    renderCatalog();

    expect(await screen.findByText("Inspect target")).toBeTruthy();
    expect(screen.getByText("2 shown · 2 matching operations")).toBeTruthy();
    fireEvent.click(screen.getByRole("combobox", { name: "module" }));
    expect(await screen.findByRole("option", { name: "new_module (2)" })).toBeTruthy();
    activateOption(screen.getByRole("option", { name: "new_module (2)" }));
    fireEvent.click(await screen.findByRole("button", { name: /Inspect target/ }));
    const target = await screen.findByLabelText("target id") as HTMLInputElement;

    fireEvent.click(screen.getByRole("button", { name: "run read operation" }));
    expect(await screen.findByText("path.target_id requires at least 3 character(s).")).toBeTruthy();
    expect(invoke).not.toHaveBeenCalled();

    fireEvent.change(target, { target: { value: "target-1" } });
    fireEvent.click(screen.getByRole("button", { name: "run read operation" }));
    expect(await screen.findByText("success")).toBeTruthy();
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    expect(JSON.parse(invoke.mock.calls[0][0] as string)).toEqual({
      arguments: { path: { target_id: "target-1" }, query: { mode: "safe" } },
    });
    expect(target.value).toBe("target-1");
  });

  it("hands a durable write proposal to the generic approval dialog", async () => {
    const write = descriptor("http.create_report", "Create report", "write");
    const proposed = action(write.operation_id);
    const onOpenAction = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url);
      if (url.pathname === "/operations") {
        return dataJson({ items: [write], total: 1, module_counts: { new_module: 1 }, origin_counts: { http: 1 } });
      }
      if (url.pathname === `/operations/${write.operation_id}`) return dataJson(write);
      if (url.pathname === `/sessions/session-1/operations/${write.operation_id}/invoke`) {
        return dataJson({
          action: proposed,
          result: {
            status: "awaiting_confirmation",
            operation_id: write.operation_id,
            data: null,
            error: null,
            proposal: { descriptor: write, arguments: {}, fingerprint: write.fingerprint },
          },
          message: null,
        });
      }
      return json({ detail: "not found" }, 404);
    }));
    renderCatalog(onOpenAction);

    fireEvent.click(await screen.findByRole("button", { name: /Create report/ }));
    fireEvent.click(await screen.findByRole("button", { name: "prepare operation" }));
    await waitFor(() => expect(onOpenAction).toHaveBeenCalledWith(proposed, {}, {}));
  });

  it("submits raw secure inputs once and retains them only beside the returned action", async () => {
    const secure = {
      ...descriptor("http.create_campaign", "Create campaign", "write"),
      input_schema: {
        type: "object",
        required: ["body"],
        properties: {
          body: {
            type: "object",
            required: ["cookie"],
            properties: { cookie: { type: "string", writeOnly: true } },
          },
        },
      },
    } satisfies OperationDescriptor;
    const storedArguments = {
      body: {
        cookie: {
          __aila_secure_input__: { salt: "a".repeat(64), sha256: "b".repeat(64) },
        },
      },
    };
    const proposed = { ...action(secure.operation_id), arguments: storedArguments };
    const onOpenAction = vi.fn();
    let invocationBody = "";
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url);
      if (url.pathname === "/operations") {
        return dataJson({ items: [secure], total: 1, module_counts: { new_module: 1 }, origin_counts: { http: 1 } });
      }
      if (url.pathname === `/operations/${secure.operation_id}`) return dataJson(secure);
      if (url.pathname === `/sessions/session-1/operations/${secure.operation_id}/invoke`) {
        invocationBody = String(init?.body);
        return dataJson({
          action: proposed,
          result: {
            status: "awaiting_confirmation",
            operation_id: secure.operation_id,
            data: null,
            error: null,
            proposal: { descriptor: secure, arguments: storedArguments, fingerprint: secure.fingerprint },
          },
          message: null,
        });
      }
      return json({ detail: "not found" }, 404);
    }));
    const rendered = renderCatalog(onOpenAction);

    fireEvent.click(await screen.findByRole("button", { name: /Create campaign/ }));
    const cookie = await screen.findByLabelText("cookie") as HTMLInputElement;
    expect(cookie.type).toBe("password");
    fireEvent.change(cookie, { target: { value: "raw-cookie-value" } });
    fireEvent.click(screen.getByRole("button", { name: "prepare operation" }));

    await waitFor(() => expect(onOpenAction).toHaveBeenCalledWith(proposed, {}, {
      "/body/cookie": "raw-cookie-value",
    }));
    expect(JSON.parse(invocationBody)).toEqual({ arguments: { body: { cookie: "raw-cookie-value" } } });
    expect(JSON.stringify(proposed.arguments)).not.toContain("raw-cookie-value");
    expect(rendered.onOpenAction.mock.calls[0][0].arguments).toEqual(storedArguments);
  });

  it("requests later pages, caches each offset, resets on search, and keeps one scroll owner", async () => {
    const firstPage = Array.from({ length: 100 }, (_, index) => (
      descriptor(`http.operation_${index}`, `Operation ${index}`, "read")
    ));
    const later = descriptor("http.operation_100", "Operation 100", "read");
    const requested: URL[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url);
      if (url.pathname === "/operations") {
        requested.push(url);
        const offset = Number(url.searchParams.get("offset") ?? "0");
        return dataJson({
          items: offset === 100 ? [later] : firstPage,
          total: 101,
          module_counts: { new_module: 101 },
          origin_counts: { http: 101 },
        });
      }
      return json({ detail: "not found" }, 404);
    }));
    renderCatalog();

    expect(await screen.findByText("Showing 1–100 of 101 operations")).toBeTruthy();
    expect(requested[0].searchParams.get("offset")).toBe("0");
    expect(document.querySelectorAll('[data-slot="scroll-area-viewport"]')).toHaveLength(1);
    expect((screen.getByRole("button", { name: "previous operations page" }) as HTMLButtonElement).disabled).toBe(true);

    await waitFor(() => expect((screen.getByRole("button", { name: "next operations page" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "next operations page" }));
    expect(await screen.findByText("Showing 101–101 of 101 operations")).toBeTruthy();
    expect(requested).toHaveLength(2);
    expect(requested[1].searchParams.get("offset")).toBe("100");
    await waitFor(() => expect((screen.getByRole("button", { name: "next operations page" }) as HTMLButtonElement).disabled).toBe(true));

    fireEvent.click(screen.getByRole("button", { name: "previous operations page" }));
    expect(await screen.findByText("Showing 1–100 of 101 operations")).toBeTruthy();
    expect(requested).toHaveLength(2);

    await waitFor(() => expect((screen.getByRole("button", { name: "next operations page" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "next operations page" }));
    expect(await screen.findByText("Showing 101–101 of 101 operations")).toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox", { name: "search operations" }), { target: { value: "later" } });
    await waitFor(() => expect(requested.some((url) => (
      url.searchParams.get("query") === "later" && url.searchParams.get("offset") === "0"
    ))).toBe(true));
  });

  it("renders docstring descriptions as readable text without discarding content", async () => {
    const documented = {
      ...descriptor("http.inspect_target", "Inspect target", "read"),
      description: [
        "Inspect a target.",
        "",
        ":param str target_id: Target identifier.",
        ":returns: The :class:`InspectionResult` for ``target_id``.",
        "",
        ".. note:: Existing data is preserved.",
      ].join("\n"),
    } satisfies OperationDescriptor;
    vi.stubGlobal("fetch", vi.fn(async () => dataJson({
      items: [documented],
      total: 1,
      module_counts: { new_module: 1 },
      origin_counts: { http: 1 },
    })));
    renderCatalog();

    const operation = await screen.findByRole("button", { name: /Inspect target/ });
    const description = operation.querySelector("span.text-muted-foreground");
    expect(description?.textContent).toBe([
      "Inspect a target.",
      "",
      "str target_id: Target identifier.",
      "Returns: The InspectionResult for target_id.",
      "",
      "Note: Existing data is preserved.",
    ].join("\n"));
  });

  it("serializes semantic discovery and exposes catalog health, matches, and connection capabilities", async () => {
    const requested: URL[] = [];
    const connected = {
      ...descriptor("mcp.incidents", "Query incidents", "read"),
      origin: "mcp" as const,
      capability_tags: ["incident.read", "incident.page"],
      connection: { kind: "forcepoint_dlp", slug: "soc-dlp", display_name: "SOC DLP", health_status: "ready", manifest_version: "3" },
    };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url);
      if (url.pathname !== "/operations") return json({ detail: "not found" }, 404);
      requested.push(url);
      return dataJson({
        items: [connected], total: 1, module_counts: {}, origin_counts: { mcp: 1 },
        next_offset: null, catalog_complete: false,
        catalog_errors: [{ source: "soc-dlp", kind: "unavailable", message: "catalog request timed out" }],
        search_mode: url.searchParams.get("mode") ?? "lexical",
        semantic_status: url.searchParams.get("mode") === "semantic" ? "unavailable" : "not_requested",
        embedding_model: url.searchParams.get("mode") === "semantic" ? "text-embedding-3-small" : null,
        match_reasons: { "mcp.incidents": ["intent similarity"] },
      });
    }));
    renderCatalog();
    fireEvent.click(await screen.findByRole("combobox", { name: "discovery" }));
    activateOption(await screen.findByRole("option", { name: "semantic" }));

    await waitFor(() => expect(requested.some((url) => url.searchParams.get("mode") === "semantic")).toBe(true));
    expect(await screen.findByText("Catalog health diagnostics")).toBeTruthy();
    expect(screen.getByText(/catalog request timed out/)).toBeTruthy();
    expect(screen.getByText(/semantic unavailable/)).toBeTruthy();
    expect(screen.getByText("matched: intent similarity")).toBeTruthy();
    expect(screen.getByText("incident.read")).toBeTruthy();
    expect(screen.getAllByText(/SOC DLP · forcepoint_dlp · ready/).length).toBeGreaterThan(0);
  });

  it("keeps 100 operation rows bounded inside a scrollable dialog with reachable pagination", async () => {
    const requested: URL[] = [];
    const items = Array.from({ length: 100 }, (_, index) => descriptor(`http.operation_${index}`, `Operation ${index}`, "read"));
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url);
      if (url.pathname !== "/operations") return json({ detail: "not found" }, 404);
      requested.push(url);
      const offset = Number(url.searchParams.get("offset") ?? "0");
      return dataJson({
        items, total: 200, module_counts: { new_module: 100 }, origin_counts: { http: 100 },
        next_offset: offset === 0 ? 100 : null,
      });
    }));
    renderCatalog();
    expect(await screen.findByText("100 shown · 200 matching operations")).toBeTruthy();

    const viewport = document.querySelector("[data-slot=scroll-area-viewport]") as HTMLElement;
    const scrollOwner = viewport.parentElement as HTMLElement;
    expect(scrollOwner.className).toContain("[&>[data-slot=scroll-area-viewport]]:max-h-[inherit]");
    expect(scrollOwner.classList.contains("overflow-hidden")).toBe(true);
    expect(scrollOwner.style.maxHeight).toBe("calc(100dvh - 4rem)");
    const firstOperation = screen.getByRole("button", { name: /Operation 0/ });
    expect(firstOperation.classList.contains("min-w-0")).toBe(true);
    expect(firstOperation.classList.contains("max-w-full")).toBe(true);

    Object.defineProperties(viewport, {
      clientHeight: { configurable: true, value: 600 },
      scrollHeight: { configurable: true, value: 14_100 },
    });
    viewport.scrollTop = 13_500;
    fireEvent.scroll(viewport);
    expect(viewport.scrollTop).toBe(13_500);
    const next = screen.getByRole("button", { name: "next operations page" }) as HTMLButtonElement;
    expect(next.disabled).toBe(false);
    fireEvent.click(next);
    await waitFor(() => expect(requested.some((url) => url.searchParams.get("offset") === "100")).toBe(true));
  });

  it("keeps the catalog keyboard-dismissible", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => dataJson({ items: [], total: 0, module_counts: {}, origin_counts: {} })));
    const { onClose } = renderCatalog();
    const search = await screen.findByRole("searchbox", { name: "search operations" });
    expect(screen.getByRole("dialog", { name: "operation catalog" })).toBeTruthy();
    await screen.findByText("No operations match these filters.");
    await waitFor(() => expect(document.activeElement).toBe(search));
    fireEvent.keyDown(search, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
