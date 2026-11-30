// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState, type JSX, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useAuth } from "../../../api/auth";
import type { SystemEnriched } from "../../../api/systems";
import SystemForm from "./SystemForm";
import SystemsPanel from "./SystemsPanel";
import TagVocabularyModal from "./TagVocabularyModal";

const systemsCss = readFileSync("src/console/pages/systems/Systems.css", "utf8");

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
let systemsStyle: HTMLStyleElement;

const TEST_TOKEN_CSS = `
  :root {
    --surface-page: #070d16;
    --surface-sunk: #0a1c30;
    --surface-card: #0e2238;
    --surface-chrome: #102a42;
    --surface-hover: #15344e;
    --text-primary: #fcffff;
    --text-muted: #b8c7d1;
    --text-faint: #8ea5b5;
    --text-on-accent: #070d16;
    --accent: #0593c6;
    --accent-interactive: #55c9ee;
    --accent-identity: #d83995;
    --status-err: #ff7285;
    --status-ok: #58d6a4;
    --status-info: #61b9ff;
    --status-warn: #f2b45c;
    --border: #5c8099;
    --border-soft: #52768e;
    --border-faint: #15344e;
    --font-display: serif;
    --font-sans: sans-serif;
    --font-mono: monospace;
    --weight-regular: 400;
    --weight-medium: 500;
    --weight-semibold: 600;
    --control-h: 32px;
    --row-h: 42px;
    --header-h: 40px;
    --space-1: 4px;
    --space-2: 8px;
    --space-3: 12px;
    --space-4: 16px;
    --space-6: 24px;
    --radius-xs: 3px;
    --radius-sm: 4px;
    --bevel-raised: none;
  }
`;

function injectSystemsStyles(viewportWidth = 1200): HTMLStyleElement {
  let componentCss = systemsCss;
  // jsdom does not evaluate device media, so activate the real compact block.
  if (viewportWidth <= 700) componentCss = componentCss.replace("@media (max-width: 700px)", "@media all");
  const style = document.createElement("style");
  style.textContent = TEST_TOKEN_CSS + componentCss;
  document.head.append(style);
  return style;
}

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
  systemsStyle = injectSystemsStyles();
  vi.stubGlobal("fetch", vi.fn(backend));
});

afterEach(() => {
  cleanup();
  systemsStyle.remove();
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
  const opener = screen.getByRole("button", { name: openerName });
  const background = screen.getByTestId("modal-background");
  const priorInert = screen.getByTestId("prior-inert");
  priorInert.inert = true;
  opener.focus();
  fireEvent.click(opener);

  const dialog = await screen.findByRole("dialog", { name: dialogName });
  const close = screen.getByRole("button", { name: "close" });
  const scrim = dialog.parentElement;
  expect(scrim?.classList.contains("systems-modal-scrim")).toBe(true);
  expect(scrim?.parentElement).toBe(document.body);
  expect(dialog.closest(".systems-panel")).toBeNull();
  expect(dialog.getAttribute("aria-modal")).toBe("true");
  expect(document.activeElement).toBe(close);
  expect(background.closest("[inert]")).not.toBeNull();

  fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
  const wrappedLast = document.activeElement;
  expect(wrappedLast).not.toBe(close);
  expect(dialog.contains(wrappedLast)).toBe(true);
  fireEvent.keyDown(wrappedLast as HTMLElement, { key: "Tab" });
  expect(document.activeElement).toBe(close);

  fireEvent.keyDown(close, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: dialogName })).toBeNull();
  expect(background.closest("[inert]")).toBeNull();
  expect(priorInert.inert).toBe(true);
  expect(document.activeElement).toBe(opener);
}

describe("Systems registry keyboard rows", () => {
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

  it("names, contains, dismisses, and restores the tag vocabulary dialog", async () => {
    renderWithClient(<VocabularyHarness />);
    await exerciseModal("open vocabulary", /^tag vocabulary$/);
  });
});

describe("Systems failure semantics", () => {
  it("announces registry fetch failures in the error state", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json("registry unavailable", 500)));
    renderWithClient(<SystemsPanel />);

    const alert = await screen.findByRole("alert");
    expect(alert.classList.contains("systems-state--error")).toBe(true);
    expect(alert.textContent).toContain("failed to load systems");
    expect(window.getComputedStyle(alert).color).toBe("rgb(255, 114, 133)");
  });

  it("routes SystemForm mutation failures through the scoped WizardShell error treatment", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (new URL(raw, "http://test").pathname === "/systems/1" && init?.method === "DELETE") {
        return json("delete failed", 500);
      }
      return backend(input, init);
    }));
    renderWithClient(<SystemForm mode={{ edit: SYSTEM }} onClose={() => undefined} />);

    fireEvent.click(screen.getByRole("button", { name: "delete" }));
    fireEvent.click(screen.getByRole("button", { name: "confirm delete" }));
    const alert = await screen.findByRole("alert");
    expect(alert.closest(".systems-wizard")).not.toBeNull();
    const alertStyle = window.getComputedStyle(alert);
    expect(alertStyle.color).toBe("rgb(255, 114, 133)");
    expect(alertStyle.borderTopColor).toBe("rgb(255, 114, 133)");
    expect(alertStyle.borderTopWidth).toBe("1px");
  });
});

describe("Systems rendered Sentinel styles", () => {
  it("renders operational and metadata typography with a visible row focus ring", async () => {
    renderWithClient(<SystemsPanel />);

    const first = await screen.findByRole("button", { name: "select system edge-1" });
    expect(window.getComputedStyle(screen.getByText("edge-1")).fontSize).toBe("13px");
    expect(window.getComputedStyle(screen.getByText("name")).fontSize).toBe("12px");
    expect(window.getComputedStyle(screen.getByRole("textbox", { name: "filter by role" })).fontSize).toBe("13px");

    first.focus();
    const record = first.closest(".systems-record");
    expect(record).not.toBeNull();
    const focusStyle = window.getComputedStyle(record as HTMLElement);
    expect(focusStyle.outlineStyle).toBe("solid");
    expect(focusStyle.outlineWidth).toBe("2px");
    expect(focusStyle.outlineColor).toBe("rgb(85, 201, 238)");
  });

  it("renders form labels and every dialog control family at readable desktop target sizes", () => {
    renderWithClient(<SystemForm mode={{ edit: SYSTEM }} onClose={() => undefined} />);

    const nameInput = screen.getByRole("textbox", { name: "system name" });
    expect(window.getComputedStyle(screen.getByText("system name")).fontSize).toBe("12px");
    expect(window.getComputedStyle(nameInput).fontSize).toBe("13px");
    expect(window.getComputedStyle(nameInput).minHeight).toBe("32px");
    expect(window.getComputedStyle(screen.getByText(/step 1 of 1/)).fontSize).toBe("13px");

    const closeStyle = window.getComputedStyle(screen.getByRole("button", { name: "close" }));
    expect(closeStyle.minWidth).toBe("32px");
    expect(closeStyle.minHeight).toBe("32px");
    const saveStyle = window.getComputedStyle(screen.getByRole("button", { name: "save changes" }));
    expect(saveStyle.minHeight).toBe("32px");
    expect(saveStyle.fontSize).toBe("13px");
    const helpStyle = window.getComputedStyle(screen.getAllByRole("button", { name: "field help" })[0]);
    expect(helpStyle.minWidth).toBe("32px");
    expect(helpStyle.minHeight).toBe("32px");
    const clearStyle = window.getComputedStyle(screen.getByRole("checkbox", { name: "clear stored key" }));
    expect(clearStyle.minWidth).toBe("32px");
    expect(clearStyle.minHeight).toBe("32px");
  });

  it("renders finding and scan labels with nonclipping intrinsic status tracks", async () => {
    renderWithClient(<SystemsPanel />);

    const first = await screen.findByRole("button", { name: "select system edge-1" });
    fireEvent.keyDown(first, { key: "Enter" });
    const packageName = await screen.findByText("openssl");
    expect(screen.getByText("critical")).toBeTruthy();
    const findingRow = packageName.closest(".systems-sublist__row--findings");
    expect(findingRow).not.toBeNull();
    const findingTracks = window.getComputedStyle(findingRow as HTMLElement).gridTemplateColumns;
    expect(findingTracks).toMatch(/minmax\(0(?:px)?, 1fr\)/);
    expect(findingTracks.endsWith("max-content")).toBe(true);

    const scanId = await screen.findByText("scan-1");
    expect(screen.getByText("completed")).toBeTruthy();
    const scanRow = scanId.closest(".systems-sublist__row--scans");
    expect(scanRow).not.toBeNull();
    const scanTracks = window.getComputedStyle(scanRow as HTMLElement).gridTemplateColumns;
    expect(scanTracks).toMatch(/minmax\(0(?:px)?, 1fr\)/);
    expect(scanTracks.endsWith("max-content")).toBe(true);
  });

  it("keeps rendered wide registry tracks inside their own scroll container with selected detail contained", async () => {
    renderWithClient(<SystemsPanel />);

    const first = await screen.findByRole("button", { name: "select system edge-1" });
    fireEvent.keyDown(first, { key: "Enter" });
    const detail = await screen.findByRole("complementary", { name: "System details edge-1" });
    const table = first.closest(".systems-table") as HTMLElement;
    const panel = first.closest(".systems-panel") as HTMLElement;
    const header = table.querySelector(".systems-table__header") as HTMLElement;
    const record = first.closest(".systems-record") as HTMLElement;

    const tableStyle = window.getComputedStyle(table);
    expect(tableStyle.maxWidth).toBe("100%");
    expect(tableStyle.overflowX).toBe("auto");
    expect(window.getComputedStyle(panel).overflowX).toBe("hidden");
    expect(window.getComputedStyle(header).minWidth).toBe("964px");
    expect(window.getComputedStyle(header).minHeight).toBe("40px");
    expect(window.getComputedStyle(record).minHeight).toBe("42px");
    expect(window.getComputedStyle(detail).maxWidth).toBe("100%");
  });

  it("stacks compact tag assignment fields while preserving their desktop tracks", async () => {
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
    const key = await screen.findByRole("combobox", { name: "tag key" });
    const value = screen.getByRole("textbox", { name: "tag value" });
    const assign = screen.getByRole("button", { name: "assign" });
    const form = key.closest(".systems-tag-form") as HTMLElement;
    expect(form).not.toBeNull();
    expect(detail.contains(form)).toBe(true);

    const desktopKeyStyle = window.getComputedStyle(key);
    expect(desktopKeyStyle.flexGrow).toBe("1");
    expect(desktopKeyStyle.flexShrink).toBe("1");
    expect(desktopKeyStyle.flexBasis).toBe("130px");
    const desktopValueStyle = window.getComputedStyle(value);
    expect(desktopValueStyle.flexGrow).toBe("0");
    expect(desktopValueStyle.flexShrink).toBe("1");
    expect(desktopValueStyle.flexBasis).toBe("110px");
    expect(desktopValueStyle.width).toBe("110px");

    systemsStyle.remove();
    systemsStyle = injectSystemsStyles(390);

    expect(window.getComputedStyle(form).flexWrap).toBe("wrap");
    for (const field of [key, value]) {
      const style = window.getComputedStyle(field);
      expect(style.flexGrow).toBe("1");
      expect(style.flexShrink).toBe("1");
      expect(style.flexBasis).toBe("100%");
      expect(style.width).toBe("100%");
      expect(style.minWidth).toBe("0px");
      expect(style.maxWidth).toBe("100%");
      expect(style.minHeight).toBe("32px");
    }
    const actionStyle = window.getComputedStyle(assign);
    expect(actionStyle.flexShrink).toBe("0");
    expect(actionStyle.alignSelf).toBe("flex-start");
    expect(actionStyle.minWidth).toBe("32px");
    expect(actionStyle.minHeight).toBe("32px");
    expect(actionStyle.maxWidth).toBe("100%");

    await screen.findByRole("option", { name: "environment" });
    fireEvent.change(key, { target: { value: "environment" } });
    expect((assign as HTMLButtonElement).disabled).toBe(false);
  });
});
