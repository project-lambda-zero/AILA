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

const { ROWS } = vi.hoisted(() => ({
  ROWS: [
    { entity_type: "target", entity_id: "tgt-7", title: "target-007", snippet: "elf -- active", module_id: "malware", score: 1 },
    { entity_type: "investigation", entity_id: "inv-9", title: "case alpha", snippet: "cve -- running", module_id: "vr", score: 1 },
    { entity_type: "finding", entity_id: "fnd-3", title: "unsafe copy", snippet: "high", module_id: "vulnerability", score: 1 },
    { entity_type: "target", entity_id: "tgt-8", title: "orphan target", snippet: "elf -- active", module_id: null, score: 1 },
    { entity_type: "user", entity_id: "user-1", title: "operator one", snippet: "operator", module_id: null, score: 1 },
    { entity_type: "campaign", entity_id: "campaign-1", title: "campaign one", snippet: "running", module_id: "pentest", score: 1 },
    { entity_type: "connector", entity_id: "connector-1", title: "connector one", snippet: "http", module_id: null, score: 1 },
    { entity_type: "connection", entity_id: "connection-1", title: "DLENS one", snippet: "connected", module_id: null, score: 1 },
  ] satisfies SearchResult[],
}));

const SEARCH_STATE = vi.hoisted(() => ({
  data: undefined as { results: SearchResult[]; total: number } | undefined,
  isLoading: false,
  isFetching: false,
  isError: false,
  error: null as Error | null,
  refetch: vi.fn(),
}));

vi.mock("../../../api/admin", () => ({
  useGlobalSearch: () => SEARCH_STATE,
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  SEARCH_STATE.data = { results: ROWS, total: ROWS.length };
  SEARCH_STATE.isLoading = false;
  SEARCH_STATE.isFetching = false;
  SEARCH_STATE.isError = false;
  SEARCH_STATE.error = null;
  SEARCH_STATE.refetch.mockReset();
  SEARCH_STATE.refetch.mockResolvedValue({});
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

function resultButton(title: string): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>("button", { name: new RegExp(title) });
}

async function renderPage(
  onOpenPage: ModulePageProps["onOpenPage"],
  onOpenSettings?: ModulePageProps["onOpenSettings"],
): Promise<ModulePageProps> {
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
  return props;
}

async function activate(title: string): Promise<void> {
  const button = resultButton(title);
  await act(async () => {
    button.click();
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

  it("still opens a module finding result in that module's findings page", async () => {
    const onOpenPage = vi.fn();
    await renderPage(onOpenPage);
    await activate("unsafe copy");
    const [moduleKey, section, label] = onOpenPage.mock.calls[0] ?? [];
    expect([moduleKey, section, label]).toEqual(["vulnerability", "findings", "vulnerability findings"]);
  });

  it("exposes the result title, snippet, and module metadata in the result action", async () => {
    await renderPage(vi.fn());
    const button = resultButton("target-007");
    expect(button.disabled).toBe(false);
    expect(button.textContent).toContain("target-007");
    expect(button.textContent).toContain("elf -- active");
    expect(button.textContent).toContain("malware");
  });

  it("renders a module-typed result without module_id as disabled and opens nothing", async () => {
    const onOpenPage = vi.fn();
    await renderPage(onOpenPage);
    const button = resultButton("orphan target");
    expect(button.disabled).toBe(true);
    await activate("orphan target");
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

    await activate("DLENS one");
    expect(onOpenSettings).toHaveBeenCalledWith("connectors");
    expect(onOpenPage).not.toHaveBeenCalled();
  });

  it("keeps the query through a readable failure and restores results and count on retry", async () => {
    SEARCH_STATE.data = undefined;
    SEARCH_STATE.isError = true;
    SEARCH_STATE.error = new TypeError("Failed to fetch");
    SEARCH_STATE.refetch.mockImplementation(() => {
      SEARCH_STATE.data = { results: ROWS, total: ROWS.length };
      SEARCH_STATE.isError = false;
      SEARCH_STATE.error = null;
      return Promise.resolve({});
    });
    const props = await renderPage(vi.fn());

    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "query" }).value).toBe("target");
    expect(screen.getByText("Search failed")).toBeTruthy();
    expect(screen.getByText(/your query has been kept/)).toBeTruthy();
    expect(screen.queryByText(/Failed to fetch|TypeError/)).toBeNull();
    expect(screen.queryByText(/First 100 results shown/)).toBeNull();
    expect(screen.queryByText(`${ROWS.length} results`)).toBeNull();

    await act(async () => {
      screen.getByRole("button", { name: "Retry" }).click();
    });
    expect(SEARCH_STATE.refetch).toHaveBeenCalledTimes(1);
    await act(async () => {
      root.render(<GlobalSearchPage {...props} />);
    });

    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "query" }).value).toBe("target");
    expect(screen.getByText(`${ROWS.length} results`)).toBeTruthy();
    expect(screen.getByText(/First 100 results shown/)).toBeTruthy();
    expect(screen.queryByText("Search failed")).toBeNull();
  });
});
