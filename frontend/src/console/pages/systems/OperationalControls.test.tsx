// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useAuth } from "../../../api/auth";
import type { SystemEnriched } from "../../../api/systems";
import { ToastViewport } from "../../toast";
import SystemForm from "./SystemForm";
import SystemsPanel from "./SystemsPanel";
import TagVocabularyModal from "./TagVocabularyModal";

const SYSTEM: SystemEnriched = {
  id: 1,
  name: "edge-1",
  host: "192.0.2.10",
  username: "root",
  port: 22,
  distro: "ubuntu",
  description: "edge scanner",
  role: "vuln-scan",
  created_at: "2026-11-28T09:00:00Z",
  updated_at: "2026-11-28T09:00:00Z",
  connectivity_status: "online",
  last_checked_at: null,
  tags: [],
  last_scan_at: null,
  last_scan_status: null,
  top_severity: null,
};

let queryClient: QueryClient;

function json(data: unknown): Response {
  return new Response(JSON.stringify({ data }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  useAuth.setState({ token: null, user: null, status: "anon", error: null });
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw, "http://test");
    if (url.pathname === "/systems") {
      return json({ total: 1, page: 1, page_size: 200, pages: 1, items: [SYSTEM] });
    }
    if (url.pathname === "/systems/1") {
      return json({ ...SYSTEM, module_summaries: {}, scan_count: 0 });
    }
    if (url.pathname === "/tags/vocabulary") {
      return json([{ id: "tag-1", tag_key: "environment", description: "deployment environment", is_system_default: false, created_at: null }]);
    }
    return json({ items: [], total: 0, page: 1, page_size: 10, pages: 0 });
  }));
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
});

function renderWithClient(children: ReactNode): void {
  render(<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>);
}

function expectActionControl(button: HTMLElement): void {
  expect(button).toHaveProperty("disabled", false);
}

describe("Systems operational controls", () => {
  it("exposes named enabled controls for SystemForm close and destructive confirmation", async () => {
    renderWithClient(<SystemForm mode={{ edit: SYSTEM }} onClose={() => undefined} />);

    expectActionControl(screen.getByRole("button", { name: "close" }));
    const deleteButton = screen.getByRole("button", { name: "delete" });
    expectActionControl(deleteButton);

    fireEvent.click(deleteButton);
    expect(await screen.findByRole("alertdialog", { name: "Delete this system?" })).toBeTruthy();
    expectActionControl(await screen.findByRole("button", { name: "confirm delete" }));
    expectActionControl(screen.getByRole("button", { name: "keep" }));
  });

  it("exposes named enabled controls for registry and detail edit/delete/confirm actions", async () => {
    renderWithClient(<SystemsPanel />);

    const refresh = await screen.findByRole("button", { name: "refresh connectivity" });
    await waitFor(() => expectActionControl(refresh));
    expectActionControl(screen.getByRole("button", { name: "+ register system" }));
    fireEvent.click(await screen.findByText("edge-1"));

    const editButtons = await screen.findAllByRole("button", { name: "edit" });
    expect(editButtons).toHaveLength(2);
    for (const button of editButtons) expectActionControl(button);
    expectActionControl(screen.getByRole("button", { name: "close system detail" }));

    const deleteButton = screen.getByRole("button", { name: "delete" });
    expectActionControl(deleteButton);
    fireEvent.click(deleteButton);
    expect(await screen.findByRole("alertdialog", { name: "Delete edge-1?" })).toBeTruthy();
    expectActionControl(await screen.findByRole("button", { name: "confirm" }));
    expectActionControl(screen.getByRole("button", { name: "cancel" }));
  });

  it("exposes named enabled controls for vocabulary close and remove", async () => {
    renderWithClient(<TagVocabularyModal onClose={() => undefined} />);

    expectActionControl(screen.getByRole("button", { name: "close" }));
    expectActionControl(await screen.findByRole("button", { name: "remove" }));
  });
});

describe("Systems tag mutation feedback", () => {
  beforeEach(() => {
    useAuth.setState({
      token: "test-token",
      user: { id: "admin-1", username: "admin", role: "admin", team_id: "team-1" },
      status: "authed",
      error: null,
    });
  });

  function renderSystemsWithToast(): void {
    renderWithClient(<><SystemsPanel /><ToastViewport /></>);
  }

  it("announces an assigned system tag exactly once", async () => {
    const baseFetch = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const url = new URL(raw, "http://test");
      if (url.pathname === "/tags/systems/1" && init?.method === "POST") {
        return json({ id: 7, system_id: 1, tag_key: "environment", tag_value: "production", created_at: null });
      }
      if (url.pathname === "/tags/systems/1") return json([]);
      return baseFetch(input, init);
    }));
    renderSystemsWithToast();

    fireEvent.click(await screen.findByRole("button", { name: "select system edge-1" }));
    const key = await screen.findByRole("combobox", { name: "tag key" });
    fireEvent.click(key);
    const environment = await screen.findByRole("option", { name: "environment" });
    fireEvent.pointerDown(environment);
    fireEvent.click(environment);
    fireEvent.change(screen.getByRole("textbox", { name: "tag value" }), { target: { value: "production" } });
    fireEvent.click(screen.getByRole("button", { name: "assign" }));

    expect(await screen.findByText("tag environment assigned")).toBeTruthy();
    expect(screen.getAllByText("tag environment assigned")).toHaveLength(1);
    expect(screen.getByText("tag environment assigned").closest("[role=status]")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss success notification" }));
  });

  it("announces a deleted system tag exactly once", async () => {
    const baseFetch = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const url = new URL(raw, "http://test");
      if (url.pathname === "/tags/systems/1/7" && init?.method === "DELETE") return json({});
      if (url.pathname === "/tags/systems/1") {
        return json([{ id: 7, system_id: 1, tag_key: "environment", tag_value: "production", created_at: null }]);
      }
      return baseFetch(input, init);
    }));
    renderSystemsWithToast();

    fireEvent.click(await screen.findByRole("button", { name: "select system edge-1" }));
    fireEvent.click(await screen.findByRole("button", { name: "remove tag environment" }));

    expect(await screen.findByText("tag environment deleted")).toBeTruthy();
    expect(screen.getAllByText("tag environment deleted")).toHaveLength(1);
    expect(screen.getByText("tag environment deleted").closest("[role=status]")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss success notification" }));
  });
});
