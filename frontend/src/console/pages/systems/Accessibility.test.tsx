// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type JSX, type ReactNode } from "react";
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

const SECOND_SYSTEM: SystemEnriched = {
  ...SYSTEM,
  id: 2,
  name: "edge-2",
  host: "192.0.2.11",
};

let queryClient: QueryClient;

function json(data: unknown, status: number = 200): Response {
  return new Response(JSON.stringify(status === 200 ? { data } : { detail: data }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function backend(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const url = new URL(raw, "http://test");
  if (url.pathname === "/systems" && (init?.method ?? "GET") === "GET") {
    return Promise.resolve(json({ total: 2, page: 1, page_size: 200, pages: 1, items: [SYSTEM, SECOND_SYSTEM] }));
  }
  if (url.pathname === "/systems/1") return Promise.resolve(json({ ...SYSTEM, module_summaries: {}, scan_count: 0 }));
  if (url.pathname === "/systems/2") return Promise.resolve(json({ ...SECOND_SYSTEM, module_summaries: {}, scan_count: 0 }));
  if (url.pathname.endsWith("/connectivity")) return Promise.resolve(json({ status: "online", last_checked: null }));
  if (url.pathname.endsWith("/heartbeat")) return Promise.resolve(json({ reachable: true, latency_ms: 12, error: null }));
  if (url.pathname.endsWith("/findings")) {
    return Promise.resolve(json({
      items: [{ id: "finding-1", cve_id: "CVE-2026-0001", package: "openssl", severity: "critical" }],
      total: 1,
      page: 1,
      page_size: 10,
      pages: 1,
    }));
  }
  if (url.pathname.endsWith("/scans")) {
    return Promise.resolve(json({
      items: [{ run_id: "scan-1", status: "completed" }],
      total: 1,
      page: 1,
      page_size: 10,
      pages: 1,
    }));
  }
  if (url.pathname.startsWith("/tags/systems/")) {
    return Promise.resolve(json([]));
  }
  if (url.pathname === "/tags/vocabulary") {
    return Promise.resolve(json([{ id: "tag-1", tag_key: "environment", description: "deployment environment", is_system_default: false, created_at: null }]));
  }
  return Promise.resolve(json({ items: [], total: 0, page: 1, page_size: 10, pages: 0 }));
}

beforeEach(() => {
  useAuth.setState({ token: null, user: null, status: "anon", error: null });
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  vi.stubGlobal("fetch", vi.fn(backend));
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
});

function renderWithClient(children: ReactNode): void {
  render(<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>);
}

function SystemFormHarness(): JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div data-testid="modal-background">
        <button type="button" onClick={() => setOpen(true)}>open system form</button>
        <span data-testid="prior-inert" />
      </div>
      {open ? <SystemForm mode={{ edit: SYSTEM }} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function VocabularyHarness(): JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div data-testid="modal-background">
        <button type="button" onClick={() => setOpen(true)}>open vocabulary</button>
        <span data-testid="prior-inert" />
      </div>
      {open ? <TagVocabularyModal onClose={() => setOpen(false)} /> : null}
    </>
  );
}

async function exerciseModal(openerName: string, dialogName: RegExp): Promise<void> {
  const user = userEvent.setup();
  const opener = screen.getByRole("button", { name: openerName });
  const background = screen.getByTestId("modal-background");
  const priorInert = screen.getByTestId("prior-inert");
  priorInert.inert = true;
  opener.focus();
  fireEvent.click(opener);

  const dialog = await screen.findByRole("dialog", { name: dialogName });
  const close = screen.getByRole("button", { name: "close" });
  expect(background.contains(dialog)).toBe(false);
  expect(dialog.closest(".systems-panel")).toBeNull();
  expect(dialog.getAttribute("aria-modal")).toBe("true");
  expect(dialog.className).toContain("flex-col");
  expect(dialog.className).toContain("min-h-0");
  expect(dialog.className).toContain("overflow-hidden");
  const wizard = dialog.querySelector(".systems-wizard");
  const shell = wizard?.firstElementChild;
  const body = shell?.querySelector('[data-slot="card-content"]');
  const footer = shell?.querySelector('[data-slot="card-footer"]');
  expect(wizard?.className).toContain("flex-1");
  expect(wizard?.className).toContain("flex-col");
  expect(wizard?.className).toContain("min-h-0");
  expect(wizard?.className).toContain("overflow-hidden");
  expect(shell?.className).toContain("flex-1");
  expect(shell?.className).toContain("min-h-0");
  expect(body?.className).toContain("flex-1");
  expect(body?.className).toContain("min-h-0");
  expect(body?.className).toContain("overflow-auto");
  if (!(body instanceof HTMLElement)) throw new Error("wizard body missing");
  const validation = within(dialog).queryByText(/needs? attention/);
  if (validation) expect(body.contains(validation)).toBe(true);
  expect(footer?.className).toContain("shrink-0");
  expect(dialog.contains(footer ?? null)).toBe(true);
  await waitFor(() => expect(document.activeElement).toBe(close));
  expect(background.closest('[aria-hidden="true"]')).not.toBeNull();

  await user.tab({ shift: true });
  await waitFor(() => expect(document.activeElement).not.toBe(close));
  const wrappedLast = document.activeElement;
  expect(dialog.contains(wrappedLast)).toBe(true);
  await user.tab();
  await waitFor(() => expect(document.activeElement).toBe(close));

  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog", { name: dialogName })).toBeNull());
  expect(background.closest('[aria-hidden="true"]')).toBeNull();
  expect(priorInert.inert).toBe(true);
  await waitFor(() => expect(document.activeElement).toBe(opener));
}

describe("Systems registry keyboard rows", () => {
  it("opens the exact system selected by an entity deep link", async () => {
    renderWithClient(<SystemsPanel initialSelectedId="2" />);

    expect(await screen.findByRole("complementary", { name: "System details edge-2" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "select system edge-2" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "select system edge-1" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("selects by stable system ID with Enter/Space and moves focus with arrow keys", async () => {
    renderWithClient(<SystemsPanel />);

    const first = await screen.findByRole("button", { name: "select system edge-1" });
    const second = screen.getByRole("button", { name: "select system edge-2" });
    expect(first.id).toBe("system-record-1");
    expect(second.id).toBe("system-record-2");

    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(document.activeElement).toBe(second);
    expect(screen.queryByRole("button", { name: "close system detail" })).toBeNull();
    fireEvent.keyDown(second, { key: "ArrowUp" });
    expect(document.activeElement).toBe(first);

    fireEvent.keyDown(first, { key: "Enter" });
    expect(await screen.findByRole("button", { name: "close system detail" })).toBeTruthy();
    expect(first.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("complementary", { name: "System details edge-1" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "close system detail" }));

    first.focus();
    fireEvent.keyDown(first, { key: " " });
    expect(await screen.findByRole("button", { name: "close system detail" })).toBeTruthy();
    expect(first.id).toBe("system-record-1");
    expect(first.getAttribute("aria-pressed")).toBe("true");
  });
});

describe("Systems modal accessibility", () => {
  it("names, contains, dismisses, and restores the SystemForm dialog", async () => {
    renderWithClient(<SystemFormHarness />);
    await exerciseModal("open system form", /^edit system/);
  });

  it("keeps fresh-register validation in the scroll body and actions in the fixed footer", () => {
    renderWithClient(<SystemForm mode="create" onClose={vi.fn()} />);
    const dialog = screen.getByRole("dialog", { name: "register system" });
    const body = dialog.querySelector('[data-slot="card-content"]');
    const footer = dialog.querySelector('[data-slot="card-footer"]');
    const validation = within(dialog).getByText(/fields need attention/);
    expect(body?.contains(validation)).toBe(true);
    expect(body?.className).toContain("overflow-auto");
    expect(footer?.className).toContain("shrink-0");
    expect(dialog.contains(footer)).toBe(true);
  });

  it("names, contains, dismisses, and restores the tag vocabulary dialog", async () => {
    renderWithClient(<VocabularyHarness />);
    await exerciseModal("open vocabulary", /^tag vocabulary$/);
  });
  it("confirms before discarding dirty SystemForm edits and preserves them when continuing", async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    renderWithClient(<SystemForm mode={{ edit: SYSTEM }} onClose={onClose} />);
    const name = screen.getByRole("textbox", { name: "system name" });
    fireEvent.change(name, { target: { value: "edge-1-renamed" } });
    name.focus();
    await user.keyboard("{Escape}");

    const discard = await screen.findByRole("alertdialog", { name: "Discard unsaved changes?" });
    const continueEditing = within(discard).getByRole("button", { name: "Continue editing" });
    await waitFor(() => expect(document.activeElement).toBe(continueEditing));
    fireEvent.click(continueEditing);
    await waitFor(() => expect(screen.queryByRole("alertdialog", { name: "Discard unsaved changes?" })).toBeNull());
    expect(screen.getByRole("textbox", { name: "system name" })).toHaveProperty("value", "edge-1-renamed");
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "cancel" }));
    fireEvent.click(await screen.findByRole("button", { name: "Discard changes" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps SystemForm open and its close control disabled while an update is pending", async () => {
    const onClose = vi.fn();
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (new URL(raw, "http://test").pathname === "/systems/1" && init?.method === "PUT") {
        return new Promise<Response>(() => {});
      }
      return backend(input, init);
    }));
    renderWithClient(<SystemForm mode={{ edit: SYSTEM }} onClose={onClose} />);

    fireEvent.click(screen.getByRole("button", { name: "save changes" }));
    const close = screen.getByRole("button", { name: "close" });
    await waitFor(() => expect(close).toHaveProperty("disabled", true));
    fireEvent.keyDown(close, { key: "Escape" });

    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: /^edit system/ })).toBeTruthy();
  });
});

describe("Systems failure semantics", () => {
  it("announces registry fetch failures in the error state", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json("registry unavailable", 500)));
    renderWithClient(<SystemsPanel />);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Failed to load systems");
    expect(alert.textContent).toContain("HTTP 500");
    expect(screen.getByRole("table", { name: "Registered systems" }).contains(alert)).toBe(true);
  });

  it("keeps SystemForm delete failures visible in the confirmation dialog", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (new URL(raw, "http://test").pathname === "/systems/1" && init?.method === "DELETE") {
        return json("delete failed", 500);
      }
      return backend(input, init);
    }));
    renderWithClient(<SystemForm mode={{ edit: SYSTEM }} onClose={() => undefined} />);

    fireEvent.click(screen.getByRole("button", { name: "delete" }));
    const confirmation = screen.getByRole("alertdialog", { name: "Delete this system?" });
    fireEvent.click(within(confirmation).getByRole("button", { name: "confirm delete" }));
    const alert = await within(confirmation).findByRole("alert");
    expect(alert.textContent).toContain("HTTP 500");
    expect(within(confirmation).getByRole("button", { name: "confirm delete" })).toHaveProperty("disabled", false);
  });
});

describe("Systems rendered interaction and containment", () => {
  it("keeps registry labels, role filtering, and visible row focus behavior", async () => {
    renderWithClient(<SystemsPanel />);

    const first = await screen.findByRole("button", { name: "select system edge-1" });
    expect(screen.getByRole("table", { name: "Registered systems" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Name" })).toBeTruthy();
    expect(screen.getByRole("searchbox", { name: "filter by role" })).toHaveProperty("disabled", false);

    first.focus();
    expect(document.activeElement).toBe(first);
    expect(first.closest("tr")?.getAttribute("data-system-id")).toBe("1");
  });

  it("exposes every SystemForm control family with an accessible name and state", () => {
    renderWithClient(<SystemForm mode={{ edit: SYSTEM }} onClose={() => undefined} />);

    expect(screen.getByRole("dialog", { name: /^edit system/ })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "system name" })).toHaveProperty("value", "edge-1");
    expect(screen.getByRole("combobox", { name: "distribution" }).textContent).toContain("ubuntu");
    expect(screen.getByRole("button", { name: "close" })).toHaveProperty("disabled", false);
    expect(screen.getByRole("button", { name: "save changes" })).toHaveProperty("disabled", false);
    expect(screen.getAllByRole("button", { name: "field help" }).length).toBeGreaterThan(0);
    expect(screen.getByRole("checkbox", { name: "clear stored key" }).getAttribute("aria-checked")).toBe("false");
  });

  it("renders finding and scan rows inside the selected system detail", async () => {
    renderWithClient(<SystemsPanel />);

    const first = await screen.findByRole("button", { name: "select system edge-1" });
    fireEvent.keyDown(first, { key: "Enter" });
    const detail = await screen.findByRole("complementary", { name: "System details edge-1" });
    expect(await within(detail).findByText("openssl")).toBeTruthy();
    expect(within(detail).getByText("Critical")).toBeTruthy();
    expect(within(detail).getByText("CVE-2026-0001")).toBeTruthy();
    expect(await within(detail).findByText("scan-1")).toBeTruthy();
    expect(within(detail).getByText("completed")).toBeTruthy();
  });

  it("keeps the named registry table and selected detail inside the systems workspace", async () => {
    renderWithClient(<SystemsPanel />);

    const first = await screen.findByRole("button", { name: "select system edge-1" });
    fireEvent.keyDown(first, { key: "Enter" });
    const detail = await screen.findByRole("complementary", { name: "System details edge-1" });
    const table = screen.getByRole("table", { name: "Registered systems" });
    const panel = screen.getByRole("region", { name: "Systems registry" });

    expect(table.contains(first)).toBe(true);
    expect(table.querySelector("thead")).not.toBeNull();
    expect(first.closest("tr")?.getAttribute("aria-selected")).toBe("true");
    expect(panel.contains(table)).toBe(true);
    expect(panel.contains(detail)).toBe(true);
  });

  it("keeps admin tag assignment contained and enables it after selecting a vocabulary key", async () => {
    useAuth.setState({
      token: "test-token",
      user: { id: "admin-1", username: "admin", role: "admin", team_id: "team-1" },
      status: "authed",
      error: null,
    });
    renderWithClient(<SystemsPanel />);

    const first = await screen.findByRole("button", { name: "select system edge-1" });
    fireEvent.click(first);
    const detail = await screen.findByRole("complementary", { name: "System details edge-1" });
    const key = await within(detail).findByRole("combobox", { name: "tag key" });
    const value = within(detail).getByRole("textbox", { name: "tag value" });
    const assign = within(detail).getByRole("button", { name: "assign" });
    expect(detail.contains(key)).toBe(true);
    expect(detail.contains(value)).toBe(true);
    expect(assign).toHaveProperty("disabled", true);

    fireEvent.click(key);
    fireEvent.click(await screen.findByRole("option", { name: "environment" }));
    fireEvent.change(value, { target: { value: "production" } });
    expect(key.textContent).toContain("environment");
    expect(value).toHaveProperty("value", "production");
    expect(assign).toHaveProperty("disabled", false);
  });
});
