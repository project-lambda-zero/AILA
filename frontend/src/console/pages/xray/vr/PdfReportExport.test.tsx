import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PdfReportExport } from "./PdfReportExport";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function renderExport() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <PdfReportExport invId="inv-1" caseId="VR-INV-1" />
    </QueryClientProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("VR PDF report export", () => {
  it("polls the queued task, reads its result, and downloads the artifact on success", async () => {
    const createObjectURL = vi.fn(() => "blob:vr-report");
    const revokeObjectURL = vi.fn();
    class TestURL extends URL {}
    Object.defineProperties(TestURL, {
      createObjectURL: { configurable: true, value: createObjectURL },
      revokeObjectURL: { configurable: true, value: revokeObjectURL },
    });
    vi.stubGlobal("URL", TestURL);
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === "/vr/investigations/inv-1/report.pdf" && init?.method === "POST") {
        return json({ data: { task_id: "task-1", status: "queued" } }, 202);
      }
      if (url.pathname === "/tasks/task-1" && !init?.method) {
        return json({ data: { status: "done", error: null }, error: null, meta: {} });
      }
      if (url.pathname === "/tasks/task-1/result") return json({ data: { filename: "investigation.pdf" } });
      if (url.pathname === "/tasks/task-1/artifact") {
        return new Response("%PDF-1.4", {
          status: 200,
          headers: { "Content-Type": "application/pdf", "Content-Disposition": 'attachment; filename="investigation.pdf"' },
        });
      }
      throw new Error(`Unexpected request: ${init?.method ?? "GET"} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderExport();

    await user.click(screen.getByRole("button", { name: "Export PDF" }));
    expect(await screen.findByText("PDF downloaded")).toBeInTheDocument();
    expect(click).toHaveBeenCalledTimes(1);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:vr-report");
    expect(fetchMock.mock.calls.map(([input, init]) => `${init?.method ?? "GET"} ${new URL(String(input)).pathname}`)).toEqual([
      "POST /vr/investigations/inv-1/report.pdf",
      "GET /tasks/task-1",
      "GET /tasks/task-1/result",
      "GET /tasks/task-1/artifact",
    ]);
  });

  it("reports a failed task without requesting an artifact or triggering a download", async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === "/vr/investigations/inv-1/report.pdf" && init?.method === "POST") {
        return json({ data: { task_id: "task-failed", status: "queued" } }, 202);
      }
      if (url.pathname === "/tasks/task-failed") {
        return json({ data: { status: "failed", error: "Report writer unavailable" }, error: null, meta: {} });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderExport();

    await user.click(screen.getByRole("button", { name: "Export PDF" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Report writer unavailable");
    await waitFor(() => expect(screen.getByRole("button", { name: "Export PDF" })).toBeEnabled());
    expect(click).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.every(([input]) => !String(input).includes("/artifact"))).toBe(true);
  });
});
