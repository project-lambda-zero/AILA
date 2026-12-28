// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useCreateScheduledReport, useScheduledReportKinds } from "./scheduledReports";
import type { ScheduledReportCreate } from "./scheduledReports";

const clients: QueryClient[] = [];

function clientWrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  clients.push(client);
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

const createBody: ScheduledReportCreate = {
  name: "Fleet weekly",
  report_type: "fleet_health",
  cron_expression: "0 9 * * 1",
  recipient_emails_json: '["ops@example.test"]',
  config_json: "{}",
  is_active: true,
};

const created = {
  id: "report-1",
  ...createBody,
  last_run_at: null,
  created_by: "operator",
  created_at: "2026-12-27T00:00:00Z",
  updated_at: "2026-12-27T00:00:00Z",
};

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
});

describe("scheduled report response validation", () => {
  it("accepts the valid report-kind catalog including select options", async () => {
    const kinds = [{
      report_type: "fleet_health",
      name: "Fleet health",
      description: "Weekly fleet summary",
      config_schema: [{
        key: "severity",
        type: "select",
        label: "Severity",
        default: "high",
        required: true,
        options: ["high", "medium"],
      }],
    }];
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: kinds, error: null, meta: {} })));
    const { result } = renderHook(() => useScheduledReportKinds(), { wrapper: clientWrapper() });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual(kinds);
  });

  it.each<[unknown, string]>([
    [{}, "GET /scheduled-reports/kinds: expected a JSON array."],
    [[null], "GET /scheduled-reports/kinds[0]: expected a JSON object."],
    [[{ config_schema: {} }], "GET /scheduled-reports/kinds[0].config_schema: expected a JSON array."],
    [[{ config_schema: [{ options: ["high", 2] }] }], "GET /scheduled-reports/kinds[0].config_schema[0].options: expected an array of strings."],
  ])("rejects malformed catalog containers and option lists", async (data, message) => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data, error: null, meta: {} })));
    const { result } = renderHook(() => useScheduledReportKinds(), { wrapper: clientWrapper() });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.message).toContain(message);
    expect(result.current.data).toBeUndefined();
  });

  it("returns a valid create response unchanged", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({ data: created, error: null, meta: {} }));
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() => useCreateScheduledReport(), { wrapper: clientWrapper() });
    await act(async () => { await result.current.mutateAsync(createBody); });
    await waitFor(() => expect(result.current.data).toEqual(created));
    const [, init] = fetchMock.mock.calls[0];
    expect(JSON.parse(String(init?.body))).toEqual(createBody);
  });

  it("rejects a malformed create response instead of inventing a report row", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: [], error: null, meta: {} })));
    const { result } = renderHook(() => useCreateScheduledReport(), { wrapper: clientWrapper() });
    await act(async () => {
      await expect(result.current.mutateAsync(createBody)).rejects.toThrow("POST /scheduled-reports: expected a JSON object.");
    });
    expect(result.current.data).toBeUndefined();
  });
});
