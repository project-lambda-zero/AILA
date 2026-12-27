// @vitest-environment jsdom

import { readFileSync } from "node:fs";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { apiFetch } from "../../api/client";
import type { Investigation } from "../../api/types";
import TargetInvestigations from "./TargetInvestigations";

vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  apiFetch: vi.fn(),
}));

const apiFetchMock = vi.mocked(apiFetch<Investigation[]>);
const investigationsCss = readFileSync("src/console/pages/TargetInvestigations.css", "utf8");
let investigationsStyle: HTMLStyleElement | null = null;

const ROWS: Investigation[] = [
  { id: "inv-running", title: "Running investigation", kind: "research", status: "running", branch_count: 2 },
  { id: "inv-paused", title: "Paused investigation", kind: "malware", status: "paused", branch_count: 1 },
  { id: "inv-completed", title: "Completed investigation", kind: "research", status: "completed", branch_count: 0 },
];

function renderInvestigations(onOpenXray: (inv: Investigation) => void = vi.fn(), targetId = "target/one", onNewInvestigation?: () => void) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TargetInvestigations targetId={targetId} endpoint="/vr/investigations" onOpenXray={onOpenXray} onNewInvestigation={onNewInvestigation} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  apiFetchMock.mockReset();
  investigationsStyle = null;
});

afterEach(() => {
  cleanup();
  investigationsStyle?.remove();
});

describe("TargetInvestigations", () => {
  it("keeps the target-filtered query and opens the selected investigation", async () => {
    apiFetchMock.mockResolvedValue(ROWS);
    const onOpenXray = vi.fn();
    renderInvestigations(onOpenXray);

    const row = await screen.findByRole("button", { name: "Open X-Ray for Running investigation" });
    expect(row).toHaveTextContent("Open X-Ray");
    expect(row).not.toHaveTextContent("→");
    expect(apiFetchMock).toHaveBeenCalledWith("/vr/investigations?target_id=target%2Fone&limit=100");
    fireEvent.click(row);
    expect(onOpenXray).toHaveBeenCalledOnce();
    expect(onOpenXray).toHaveBeenCalledWith(ROWS[0]);
  });

  it("renders investigation metadata and lifecycle state in each row", async () => {
    apiFetchMock.mockResolvedValue(ROWS);
    renderInvestigations();

    for (const rowData of ROWS) {
      const row = await screen.findByRole("button", { name: new RegExp(rowData.title) });
      expect(within(row).getByText(rowData.status ?? "unknown")).toBeTruthy();
      expect(within(row).getByText(`${rowData.branch_count} br`)).toBeTruthy();
      expect(within(row).getByText(rowData.kind ?? "—")).toBeTruthy();
    }
    expect(screen.getByText("investigations (3)")).toBeTruthy();
    const first = screen.getByRole("button", { name: /Running investigation/ });
    first.focus();
    expect(document.activeElement).toBe(first);
  });

  it("distinguishes loading, failure with retry, and empty states", async () => {
    // The ES2022 test lib predates Promise.withResolvers; this query stays pending until unmount.
    apiFetchMock.mockReturnValue(new Promise<Investigation[]>(() => {}));
    const view = renderInvestigations();
    expect(screen.getByRole("status", { name: "" }).textContent).toContain("loading investigations…");
    view.unmount();

    apiFetchMock.mockRejectedValue(new Error("service unavailable"));
    renderInvestigations();
    const error = await screen.findByRole("alert");
    expect(error.textContent).toContain("could not load investigations");
    expect(error.textContent).toContain("service unavailable");

    apiFetchMock.mockResolvedValue([]);
    fireEvent.click(screen.getByRole("button", { name: "Retry investigations" }));
    expect(await screen.findByText(/No investigations for this target yet/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("opens target-prefilled creation from the empty state", async () => {
    apiFetchMock.mockResolvedValue([]);
    const onNewInvestigation = vi.fn();
    renderInvestigations(vi.fn(), "target/one", onNewInvestigation);

    fireEvent.click(await screen.findByRole("button", { name: "New investigation" }));
    expect(onNewInvestigation).toHaveBeenCalledOnce();
  });

  it("does not present a malformed investigation response as an empty collection", async () => {
    apiFetchMock.mockResolvedValue({ unexpected: true } as unknown as Investigation[]);
    renderInvestigations();

    expect(await screen.findByText(/Investigation list: expected a JSON array/)).toBeTruthy();
    expect(screen.queryByText(/No investigations for this target yet/)).toBeNull();
    expect(screen.getByRole("button", { name: "Retry investigations" })).toBeTruthy();
  });

  it("uses a 44px investigation action target for coarse pointers", async () => {
    investigationsStyle = document.createElement("style");
    // jsdom has no pointer device; enable the real coarse-pointer block so the
    // rendered target-size contract is exercised without testing class names.
    investigationsStyle.textContent = investigationsCss.replace("@media (pointer: coarse)", "@media all");
    document.head.append(investigationsStyle);
    apiFetchMock.mockResolvedValue([ROWS[0]]);
    renderInvestigations();

    const row = await screen.findByRole("button", { name: /Running investigation/ });
    expect(window.getComputedStyle(row).minHeight).toBe("44px");
  });
});
