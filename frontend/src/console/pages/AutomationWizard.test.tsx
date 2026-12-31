// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import AutomationWizard, { parseAutomationPrefill } from "./AutomationWizard";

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

describe("automation action catalog recovery", () => {
  it("distinguishes an outage from an empty registry and preserves a prefilled target through retry", async () => {
    let actionRequests = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.pathname === "/automation/actions") {
        actionRequests += 1;
        return actionRequests === 1
          ? Response.json({ detail: "catalog unavailable" }, { status: 503 })
          : Response.json({ data: [{ ...ACTION, target_kind: "managed_system", requires_icuhub_grant: false }] });
      }
      if (url.pathname === "/systems") {
        return Response.json({ data: { items: [SYSTEM], total: 1, page: 1, page_size: 200, pages: 1 } });
      }
      return Response.json({ detail: "not found" }, { status: 404 });
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    clients.push(client);
    render(<QueryClientProvider client={client}><AutomationWizard
      investigationId={ACTION.action_id}
      windowId="new-automation"
      title="new automation"
      onBack={() => undefined}
      onMinimize={() => undefined}
    /></QueryClientProvider>);

    expect(await screen.findByRole("combobox", { name: "target system" })).toBeTruthy();
    expect(screen.queryByText(/Unknown automation action/)).toBeNull();
    expect(screen.queryByText(/no actions registered/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "back" }));
    expect(await screen.findByText("Could not load the automation action catalog")).toBeTruthy();
    expect(screen.queryByText(/no actions registered/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry catalog" }));

    expect(await screen.findByRole("button", { name: /icuhub.list_items/ })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "next" }));
    expect(await screen.findByRole("combobox", { name: "target system" })).toHaveTextContent("integration-target");
    expect(actionRequests).toBe(2);
  });
});

describe("target-kind automation prefill", () => {
  it("parses only the allowlisted target context and preserves legacy action ids", () => {
    expect(parseAutomationPrefill("icuhub.list_items")).toEqual({
      actionId: "icuhub.list_items", targetKind: null, targetId: "", error: null,
    });
    expect(parseAutomationPrefill("pentest.litellm_inventory_sync?target_kind=litellm_integration&target_id=integration%201&virtual_key=secret")).toEqual({
      actionId: "pentest.litellm_inventory_sync", targetKind: "litellm_integration", targetId: "integration 1", error: null,
    });
    expect(parseAutomationPrefill("pentest.litellm_inventory_sync?target_kind=unknown&target_id=x").error).toContain("unsupported target kind");
  });

  it("preselects the exact saved integration and creates a paused no-argument refresh", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.pathname === "/automation/actions") return Response.json({ data: [{
        action_id: "pentest.litellm_inventory_sync", description: "Refresh agent inventory",
        module_id: "pentest", target_kind: "litellm_integration", param_schema: null,
        requires_icuhub_grant: true,
      }] });
      if (url.pathname === "/systems") return Response.json({ data: { items: [], total: 0, page: 1, page_size: 200, pages: 0 } });
      if (url.pathname === "/pentest/integrations/litellm") return Response.json({ data: [{
        integration_id: "integration-1", configured: true, enabled: true, gateway_url: "https://gateway-one.example",
        credential_stored: true, credential_generation: 2, last_checked_at: null, last_check_status: null,
        last_discovery_at: null, last_error: null,
        counts: { visible: 1, imported: 1, targets: 1, schedules: 0, active_work: 0 },
      }, {
        integration_id: "integration-2", configured: true, enabled: true, gateway_url: "https://gateway-two.example",
        credential_stored: true, credential_generation: 1, last_checked_at: null, last_check_status: null,
        last_discovery_at: null, last_error: null,
        counts: { visible: 1, imported: 1, targets: 1, schedules: 0, active_work: 0 },
      }] });
      if (url.pathname === "/me/integrations/icuhub") return Response.json({ data: {
        configured: true, status: "active", grant_id: "grant-security", grant_generation: 1,
        account_label: null, scopes: [], linked_at: null, last_verified_at: null,
        revoked_at: null, status_reason: null, connections: [],
      } });
      if (url.pathname === "/automation/schedules" && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        bodies.push(body);
        return Response.json({ data: {
          id: "schedule-security", action_id: body.action_id, target_name: body.target_name,
          cron_expression: body.cron_expression, cron_timezone: "UTC", enabled: body.enabled,
          action_kwargs: {}, revision: 1,
        } });
      }
      return Response.json({ detail: "not found" }, { status: 404 });
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    clients.push(client);
    render(<QueryClientProvider client={client}><AutomationWizard
      investigationId="pentest.litellm_inventory_sync?target_kind=litellm_integration&target_id=integration-1&virtual_key=do-not-submit"
      windowId="new-automation"
      title="new automation"
      onBack={() => undefined}
      onMinimize={() => undefined}
    /></QueryClientProvider>);

    const target = await screen.findByRole("combobox", { name: "LiteLLM integration" });
    expect(target.textContent).toContain("integration-1");
    expect(target.textContent).not.toContain("integration-2");
    fireEvent.click(target);
    expect(await screen.findAllByRole("option")).toHaveLength(2);
    const selected = screen.getByRole("option", { name: /integration-1/ });
    fireEvent.pointerDown(selected, { pointerType: "mouse", button: 0, buttons: 1 });
    fireEvent.pointerUp(selected, { pointerType: "mouse", button: 0, buttons: 0 });
    fireEvent.click(selected, { pointerType: "mouse", button: 0, detail: 1 });
    await waitFor(() => expect(target.getAttribute("aria-expanded")).toBe("false"));
    for (const step of [3, 4, 5]) {
      fireEvent.click(screen.getByRole("button", { name: "next" }));
      await screen.findByText(new RegExp(`step ${step} of 5`));
    }
    expect(screen.getByText("no -- created paused; enable explicitly from Admin Automation")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "create schedule" }));
    await screen.findByText("schedule created");
    expect(bodies).toEqual([expect.objectContaining({
      action_id: "pentest.litellm_inventory_sync", target_name: "integration-1",
      enabled: false, cron_timezone: "UTC", icuhub_grant_id: "grant-security",
    })]);
    expect(bodies[0]).not.toHaveProperty("action_kwargs");
    expect(JSON.stringify(bodies[0])).not.toContain("do-not-submit");
  });

  it("validates enablement on the selected item rather than another collection entry", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.pathname === "/automation/actions") return Response.json({ data: [{
        action_id: "pentest.litellm_inventory_sync", description: "Refresh agent inventory",
        module_id: "pentest", target_kind: "litellm_integration", param_schema: null,
        requires_icuhub_grant: false,
      }] });
      if (url.pathname === "/systems") return Response.json({ data: { items: [], total: 0, page: 1, page_size: 200, pages: 0 } });
      if (url.pathname === "/pentest/integrations/litellm") return Response.json({ data: [
        { integration_id: "integration-1", configured: true, enabled: true, gateway_url: "https://one.example", credential_stored: true, credential_generation: 1, last_checked_at: null, last_check_status: null, last_discovery_at: null, last_error: null, counts: {} },
        { integration_id: "integration-2", configured: true, enabled: false, gateway_url: "https://two.example", credential_stored: true, credential_generation: 1, last_checked_at: null, last_check_status: null, last_discovery_at: null, last_error: null, counts: {} },
      ] });
      return Response.json({ detail: "not found" }, { status: 404 });
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    clients.push(client);
    render(<QueryClientProvider client={client}><AutomationWizard
      investigationId="pentest.litellm_inventory_sync?target_kind=litellm_integration&target_id=integration-2"
      windowId="new-automation"
      title="new automation"
      onBack={() => undefined}
      onMinimize={() => undefined}
    /></QueryClientProvider>);

    const target = await screen.findByRole("combobox", { name: "LiteLLM integration" });
    expect(target.textContent).toContain("integration-2");
    expect(await screen.findByText("The selected integration is disabled.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "next" }).getAttribute("aria-disabled")).toBe("true");

    fireEvent.click(target);
    const enabled = await screen.findByRole("option", { name: /integration-1/ });
    fireEvent.pointerDown(enabled, { pointerType: "mouse", button: 0, buttons: 1 });
    fireEvent.pointerUp(enabled, { pointerType: "mouse", button: 0, buttons: 0 });
    fireEvent.click(enabled, { pointerType: "mouse", button: 0, detail: 1 });
    await waitFor(() => expect(screen.getByRole("button", { name: "next" }).getAttribute("aria-disabled")).toBe("false"));
    fireEvent.click(screen.getByRole("button", { name: "next" }));
    expect(await screen.findByText(/step 3 of 5/)).toBeTruthy();
  });
});
