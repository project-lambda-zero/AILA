// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import AutomationWizard from "./AutomationWizard";

const clients: QueryClient[] = [];
const ACTION = {
  action_id: "icuhub.list_items",
  description: "List integration items",
  module_id: "icuhub",
  param_schema: null,
  requires_icuhub_grant: true,
};
const SYSTEM = {
  id: 1,
  name: "integration-target",
  host: "target.example",
  username: "operator",
  port: 22,
  distro: "linux",
  description: "",
  role: "analysis",
  created_at: null,
  updated_at: null,
  connectivity_status: null,
  last_checked_at: null,
  tags: [],
  last_scan_at: null,
  last_scan_status: null,
  top_severity: null,
};

function stubWizardTransport(accountStatus: string, grantId: string | null) {
  const scheduleBodies: Record<string, unknown>[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.pathname === "/automation/actions") return Response.json({ data: [ACTION] });
    if (url.pathname === "/systems") {
      return Response.json({ data: { items: [SYSTEM], total: 1, page: 1, page_size: 200, pages: 1 }, error: null, meta: {} });
    }
    if (url.pathname === "/me/integrations/icuhub") {
      return Response.json({
        data: {
          configured: true,
          status: accountStatus,
          account_label: null,
          scopes: [],
          grant_id: grantId,
          grant_generation: grantId ? 3 : null,
          linked_at: null,
          last_verified_at: null,
          revoked_at: null,
          status_reason: null,
          connections: [],
        },
      });
    }
    if (url.pathname === "/automation/schedules" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      scheduleBodies.push(body);
      return Response.json({
        data: {
          id: 9,
          action_id: ACTION.action_id,
          target_name: SYSTEM.name,
          cron_expression: body.cron_expression,
          enabled: body.enabled,
          action_kwargs: null,
          last_run_at: null,
          last_run_result: null,
          created_at: null,
          updated_at: null,
        },
      });
    }
    return Response.json({ detail: "not found" });
  });
  vi.stubGlobal("fetch", fetchMock);
  return scheduleBodies;
}

async function renderIntegrationReview() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <AutomationWizard
        investigationId={ACTION.action_id}
        windowId="new-automation"
        title="new automation"
        onBack={() => undefined}
        onMinimize={() => undefined}
      />
    </QueryClientProvider>,
  );
  await screen.findByRole("combobox", { name: "target system" });
  for (const step of [3, 4, 5]) {
    fireEvent.click(screen.getByRole("button", { name: "next" }));
    await screen.findByText(new RegExp(`step ${step} of 5`));
  }
  expect(screen.getByText("current active personal grant -- validated and attached on create")).toBeTruthy();
}

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("integration automation schedule grants", () => {
  it("keeps the schedule enabled and submits the current exact grant", async () => {
    const bodies = stubWizardTransport("active", "grant-schedule");
    await renderIntegrationReview();

    fireEvent.click(screen.getByRole("button", { name: "create schedule" }));

    await screen.findByText("schedule created");
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({
      action_id: ACTION.action_id,
      target_name: SYSTEM.name,
      enabled: true,
      icuhub_grant_id: "grant-schedule",
    });
  });

  it("fails closed without creating an enabled grantless integration schedule", async () => {
    const bodies = stubWizardTransport("unlinked", null);
    await renderIntegrationReview();

    fireEvent.click(screen.getByRole("button", { name: "create schedule" }));

    await screen.findByRole("alert");
    expect(screen.getByRole("alert").textContent).toContain("Link and activate your personal ICUHUB account");
    expect(bodies).toHaveLength(0);
  });
});
