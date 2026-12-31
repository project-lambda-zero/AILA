// @vitest-environment jsdom
/** Issue #367: global search results open the existing window for their record.
 * Only the search hook is faked; the page, its chrome, and the routing run
 * unmodified. Synthetic rows only. */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SearchResult } from "../../../api/admin";
import type { ModulePageProps } from "../../contract";
import GlobalSearchPage from "./GlobalSearchPage";

const { ROWS, searchState } = vi.hoisted(() => ({
  ROWS: [
    { entity_type: "target", entity_id: "tgt-7", title: "target-007", snippet: "elf -- active", module_id: "malware", score: 1 },
    { entity_type: "investigation", entity_id: "inv-9", title: "case alpha", snippet: "cve -- running", module_id: "vr", score: 1 },
    { entity_type: "finding", entity_id: "fnd-3", title: "unsafe copy", snippet: "high", module_id: "vulnerability", score: 1 },
    { entity_type: "system", entity_id: "17", title: "edge-17", snippet: "192.0.2.17", module_id: null, score: 1 },
    { entity_type: "session", entity_id: "session-9", title: "operator session", snippet: "active", module_id: null, score: 1 },
    { entity_type: "target", entity_id: "tgt-8", title: "orphan target", snippet: "elf -- active", module_id: null, score: 1 },
    { entity_type: "user", entity_id: "user-1", title: "operator one", snippet: "operator", module_id: null, score: 1 },
    { entity_type: "campaign", entity_id: "campaign-1", title: "campaign one", snippet: "running", module_id: "pentest", score: 1 },
    { entity_type: "connector", entity_id: "connector-1", title: "connector one", snippet: "http", module_id: null, score: 1 },
    { entity_type: "connection", entity_id: "connection-1", title: "DLENS one", snippet: "connected", module_id: null, score: 1 },
  ] satisfies SearchResult[],
  searchState: { current: { results: [] as SearchResult[], total: 0 } },
}));

vi.mock("../../../api/admin", () => ({
  useGlobalSearch: () => ({
    data: searchState.current,
    isLoading: false,
    isFetching: false,
    error: null,
  }),
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  searchState.current = { results: ROWS, total: ROWS.length };
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
});

/** Type a query and submit the search form so the results render. */
async function search(text: string): Promise<void> {
  const input = screen.getByRole<HTMLInputElement>("textbox", { name: "query" });
  const form = input.closest("form");
  if (!form) throw new Error("search form not rendered");
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  if (!setValue) throw new Error("input value setter unavailable");
  await act(async () => {
    setValue.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

function resultLink(title: string): HTMLAnchorElement {
  return screen.getByRole<HTMLAnchorElement>("link", { name: new RegExp(title) });
}

async function renderPage(
  onOpenPage: ModulePageProps["onOpenPage"],
  onOpenSettings?: ModulePageProps["onOpenSettings"],
): Promise<void> {
  const props: ModulePageProps = {
    windowId: "global-search",
    title: "search",
    section: null,
    onNavigate: () => undefined,
    onBack: () => undefined,
    onMinimize: () => undefined,
    onOpenPage,
    onOpenSettings,
  };
  await act(async () => {
    root.render(<GlobalSearchPage {...props} />);
  });
  await search("target");
}

async function activate(title: string): Promise<void> {
  const link = resultLink(title);
  await act(async () => {
    link.click();
  });
}

describe("GlobalSearchPage result routing", () => {
  it("opens a malware target result in the malware targets window for that record", async () => {
    const onOpenPage = vi.fn();
    await renderPage(onOpenPage);
    await activate("target-007");
    expect(onOpenPage).toHaveBeenCalledWith("malware", "targets", "target-007", "tgt-7");
  });

  it("opens a VR investigation result in the VR x-ray window for that investigation", async () => {
    const onOpenPage = vi.fn();
    await renderPage(onOpenPage);
    await activate("case alpha");
    expect(onOpenPage).toHaveBeenCalledWith("vr", "xray", "x-ray", "inv-9");
  });

  it("opens the exact module finding and exposes its entity deep link", async () => {
    const onOpenPage = vi.fn();
    await renderPage(onOpenPage);
    const link = resultLink("unsafe copy");
    expect(link.href).toContain("page=vulnerability%3Afindings");
    expect(link.href).toContain("entity=fnd-3");
    await activate("unsafe copy");
    expect(onOpenPage).toHaveBeenCalledWith("vulnerability", "findings", "vulnerability findings", "fnd-3");
  });

  it("exposes the result title, snippet, and module metadata in the result action", async () => {
    await renderPage(vi.fn());
    const link = resultLink("target-007");
    expect(link.getAttribute("href")).toContain("entity=tgt-7");
    expect(link.textContent).toContain("target-007");
    expect(link.textContent).toContain("elf -- active");
    expect(link.textContent).toContain("malware");
  });

  it("explains when a module-typed result has no detail route instead of exposing a dead action", async () => {
    const onOpenPage = vi.fn();
    await renderPage(onOpenPage);
    expect(screen.queryByRole("link", { name: /orphan target/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /orphan target/ })).toBeNull();
    expect(screen.getByText(/orphan target/).parentElement?.textContent).toContain("No detail view available");
    expect(onOpenPage).not.toHaveBeenCalled();
  });

  it("opens admin users, pentest campaigns, and MCP connectors in their owning pages", async () => {
    const onOpenPage = vi.fn();
    await renderPage(onOpenPage);

    await activate("operator one");
    expect(onOpenPage).toHaveBeenLastCalledWith("admin", "users", "users", "user-1");
    await activate("campaign one");
    expect(onOpenPage).toHaveBeenLastCalledWith("pentest", "campaigns", "campaigns", "campaign-1");
    await activate("connector one");
    expect(onOpenPage).toHaveBeenLastCalledWith("admin", "mcp-instances", "MCP instances", "connector-1");
  });

  it("opens personal DLENS connections on the connectors settings tab", async () => {
    const onOpenPage = vi.fn();
    const onOpenSettings = vi.fn();
    await renderPage(onOpenPage, onOpenSettings);

    await act(async () => {
      screen.getByRole<HTMLButtonElement>("button", { name: /DLENS one/ }).click();
    });
    expect(onOpenSettings).toHaveBeenCalledWith("connectors");
    expect(onOpenPage).not.toHaveBeenCalled();
  });

  it("routes systems and sessions to their exact entity IDs", async () => {
    const onOpenPage = vi.fn();
    await renderPage(onOpenPage);
    await activate("edge-17");
    expect(onOpenPage).toHaveBeenLastCalledWith("admin", "systems", "systems", "17");
    await activate("operator session");
    expect(onOpenPage).toHaveBeenLastCalledWith("admin", "sessions", "sessions", "session-9");
  });

  it("retains native modified-click behavior on a real result anchor", async () => {
    const onOpenPage = vi.fn();
    await renderPage(onOpenPage);
    const link = resultLink("target-007");
    const event = new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true, button: 0 });
    await act(async () => {
      link.dispatchEvent(event);
    });
    expect(onOpenPage).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
    expect(link.href).toContain("page=malware%3Atargets");
  });

  it("shows a truncation notice only when total exceeds the returned rows", async () => {
    searchState.current = { results: ROWS.slice(0, 1), total: 101 };
    await renderPage(vi.fn());
    expect(screen.getByText("Showing 1 of 101 results; narrow the query for more precision.")).toBeTruthy();
  });

  it("omits the cap notice for a complete empty response", async () => {
    searchState.current = { results: [], total: 0 };
    await renderPage(vi.fn());
    expect(screen.queryByText(/results; narrow the query/)).toBeNull();
    expect(screen.queryByText(/First 100 results/)).toBeNull();
  });
});
