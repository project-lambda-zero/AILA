// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useAuth } from "../../../api/auth";
import type { SystemEnriched } from "../../../api/systems";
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

function expectSharedControl(button: HTMLElement, className: "button-ghost" | "button-danger" | "button-primary"): void {
  expect(button.classList.contains(className)).toBe(true);
  expect(button.style.height).toBe("");
  expect(button.style.minHeight).toBe("");
}

describe("Systems operational control geometry", () => {
  it("uses token-sized shared controls for SystemForm close and destructive confirmation", () => {
    renderWithClient(<SystemForm mode={{ edit: SYSTEM }} onClose={() => undefined} />);

    expectSharedControl(screen.getByRole("button", { name: "close" }), "button-ghost");
    const deleteButton = screen.getByRole("button", { name: "delete" });
    expectSharedControl(deleteButton, "button-danger");

    fireEvent.click(deleteButton);
    expectSharedControl(screen.getByRole("button", { name: "confirm delete" }), "button-danger");
    expectSharedControl(screen.getByRole("button", { name: "keep" }), "button-ghost");
  });

  it("uses token-sized shared controls for registry and detail edit/delete/confirm actions", async () => {
    renderWithClient(<SystemsPanel />);

    expectSharedControl(await screen.findByRole("button", { name: "refresh connectivity" }), "button-ghost");
    expectSharedControl(screen.getByRole("button", { name: "+ register system" }), "button-primary");
    fireEvent.click(await screen.findByText("edge-1"));

    const editButtons = await screen.findAllByRole("button", { name: "edit" });
    expect(editButtons).toHaveLength(2);
    for (const button of editButtons) expectSharedControl(button, "button-ghost");
    expectSharedControl(screen.getByRole("button", { name: "close system detail" }), "button-ghost");

    const deleteButton = screen.getByRole("button", { name: "delete" });
    expectSharedControl(deleteButton, "button-danger");
    fireEvent.click(deleteButton);
    expectSharedControl(screen.getByRole("button", { name: "confirm" }), "button-danger");
    expectSharedControl(screen.getByRole("button", { name: "cancel" }), "button-ghost");
  });

  it("uses token-sized shared controls for vocabulary close and remove", async () => {
    renderWithClient(<TagVocabularyModal onClose={() => undefined} />);

    expectSharedControl(screen.getByRole("button", { name: "close" }), "button-ghost");
    expectSharedControl(await screen.findByRole("button", { name: "remove" }), "button-danger");
  });
});
