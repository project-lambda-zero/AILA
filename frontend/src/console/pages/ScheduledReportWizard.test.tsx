// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import ScheduledReportWizard from "./ScheduledReportWizard";

vi.mock("../window", () => ({
  ConsoleWindow: ({ children }: { children: ReactNode }) => <section>{children}</section>,
}));

const clients: QueryClient[] = [];

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
});

describe("ScheduledReportWizard", () => {
  it("preserves recipient Enter, custom cron preview, and the pending submission lock", async () => {
    const postBodies: Record<string, unknown>[] = [];
    const pendingCreates: Array<(response: Response) => void> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://test.local");
      if (url.pathname === "/scheduled-reports/kinds") {
        return Response.json({
          data: [{ report_type: "fleet_health", name: "Fleet health", description: "Fleet health summary", config_schema: [] }],
          error: null,
          meta: {},
        });
      }
      if (url.pathname === "/scheduled-reports" && init?.method === "POST") {
        postBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        // The ES2022 test lib predates Promise.withResolvers.
        return new Promise<Response>((resolve) => {
          pendingCreates.push(resolve);
        });
      }
      return Response.json({ detail: "not found" }, { status: 404 });
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    clients.push(client);
    render(
      <QueryClientProvider client={client}>
        <ScheduledReportWizard windowId="new-report" title="new scheduled report" onBack={vi.fn()} onMinimize={vi.fn()} />
      </QueryClientProvider>,
    );

    fireEvent.change(screen.getByLabelText("report name"), { target: { value: "weekly fleet" } });
    fireEvent.click(await screen.findByRole("button", { name: /Fleet health/ }));
    fireEvent.click(screen.getByRole("button", { name: "next" }));
    expect(screen.getByText(/step 2 of 5/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "next" }));

    const recipient = screen.getByPlaceholderText("ops@example.com") as HTMLInputElement;
    fireEvent.change(recipient, { target: { value: "security@example.com" } });
    fireEvent.keyDown(recipient, { key: "Enter" });
    expect(recipient.value).toBe("");
    expect(screen.getByRole("button", { name: "remove security@example.com" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "next" }));

    fireEvent.click(screen.getByRole("combobox", { name: "preset" }));
    const customCron = await screen.findByRole("option", { name: "custom cron (5 fields, utc)" });
    fireEvent.pointerDown(customCron);
    fireEvent.click(customCron);
    fireEvent.change(screen.getByLabelText("custom cron (minute hour dom month dow)"), { target: { value: "30 10 * * 1-5" } });
    expect(screen.getAllByText("30 10 * * 1-5").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "next" }));

    fireEvent.click(screen.getByRole("button", { name: "create report" }));
    await waitFor(() => expect(postBodies).toHaveLength(1));
    const working = screen.getByRole("button", { name: "working…" }) as HTMLButtonElement;
    expect(working.disabled).toBe(true);
    fireEvent.click(working);
    expect(postBodies).toHaveLength(1);
    expect(postBodies[0]).toMatchObject({
      name: "weekly fleet",
      report_type: "fleet_health",
      cron_expression: "30 10 * * 1-5",
      recipient_emails_json: JSON.stringify(["security@example.com"]),
      config_json: "{}",
      is_active: true,
    });

    const finishCreate = pendingCreates.shift();
    if (!finishCreate) throw new Error("scheduled report creation did not start");
    finishCreate(Response.json({
      data: {
        id: "report-1",
        name: "weekly fleet",
        report_type: "fleet_health",
        cron_expression: "30 10 * * 1-5",
        recipient_emails_json: JSON.stringify(["security@example.com"]),
        config_json: "{}",
        is_active: true,
        last_run_at: null,
        created_by: "operator",
        created_at: "2026-12-17T08:00:00Z",
        updated_at: "2026-12-17T08:00:00Z",
      },
      error: null,
      meta: {},
    }));
    expect(await screen.findByText("report created")).toBeTruthy();
    expect(postBodies).toHaveLength(1);
  });

  it("reports malformed kind catalogs and retries without rendering a blank wizard", async () => {
    let attempt = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      attempt += 1;
      return Response.json({
        data: attempt === 1
          ? { kinds: [] }
          : [{ report_type: "fleet_health", name: "Fleet health", description: "Fleet health summary", config_schema: [] }],
        error: null,
        meta: {},
      });
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    clients.push(client);
    render(
      <QueryClientProvider client={client}>
        <ScheduledReportWizard windowId="new-report" title="new scheduled report" onBack={vi.fn()} onMinimize={vi.fn()} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText(/GET \/scheduled-reports\/kinds: expected a JSON array/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Fleet health/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry report kinds" }));

    expect(await screen.findByRole("button", { name: /Fleet health/ })).toBeTruthy();
    expect(attempt).toBe(2);
  });
});
