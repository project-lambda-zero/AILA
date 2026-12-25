// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import FieldForm from "./FieldForm";
import type { FormSpec } from "./FieldForm";
import { CREATE_FORMS } from "./formSpecs";

const SPEC: FormSpec = {
  title: "Create integration",
  endpoint: "/integrations",
  method: "POST",
  fields: [{ name: "name", label: "Name", type: "text", required: true, placeholder: "display name", help: "Shown to operators" }],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("FieldForm operational primitives", () => {
  it("labels controls and exposes a semantic validation error", () => {
    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <FieldForm spec={SPEC} initial={null} onCancel={() => {}} />
      </QueryClientProvider>,
    );

    const input = screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement;
    const close = screen.getByRole("button", { name: "close" });
    const create = screen.getByRole("button", { name: "create" });
    expect(input.required).toBe(true);
    expect(input.getAttribute("aria-describedby")).toBe(screen.getByText("Shown to operators").id);
    expect(close).toBeTruthy();
    expect((create as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(create);
    const error = screen.getByRole("alert");
    expect(error.textContent).toBe("Name is required.");
    fireEvent.change(input, { target: { value: "Integration A" } });
    expect((create as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole("alert")).toBeNull();
    queryClient.clear();
  });

  it("exposes required select semantics while preserving its description", () => {
    const queryClient = new QueryClient();
    const spec: FormSpec = {
      title: "Create integration",
      endpoint: "/integrations",
      method: "POST",
      fields: [{
        name: "kind",
        label: "Kind",
        type: "select",
        required: true,
        options: [{ value: "source", label: "Source" }],
        help: "Used for routing",
      }],
    };
    render(<QueryClientProvider client={queryClient}><FieldForm spec={spec} initial={null} onCancel={() => {}} /></QueryClientProvider>);

    const select = screen.getByRole("combobox", { name: "Kind" });
    expect(select.getAttribute("aria-required")).toBe("true");
    expect(select.getAttribute("aria-describedby")).toBe(screen.getByText("Used for routing").id);
    queryClient.clear();
  });
});

describe("administrator account forms", () => {
  it("uses email semantics and explains local account access boundaries", () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: [] })));
    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <FieldForm spec={CREATE_FORMS["admin:users"]} initial={null} onCancel={() => {}} />
      </QueryClientProvider>,
    );

    const email = screen.getByLabelText(/contact email/) as HTMLInputElement;
    expect(email.type).toBe("email");
    expect(email.autocomplete).toBe("email");
    expect(screen.getByText(/Sign-in still uses the username/)).toBeTruthy();
    expect(screen.getByText(/Admin manages users and settings/)).toBeTruthy();
    expect(screen.getByText(/data-isolation boundary/)).toBeTruthy();
    queryClient.clear();
  });

  it("shows the exact configured callback and only provider-specific required fields", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: [] })));
    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <FieldForm spec={CREATE_FORMS["admin:oidc-providers"]} initial={null} onCancel={() => {}} />
      </QueryClientProvider>,
    );

    expect(screen.getByText(`Register this exact callback URL with the identity provider: ${window.location.origin}/auth/callback`)).toBeTruthy();
    expect(screen.queryByLabelText(/OIDC issuer URL/)).toBeNull();
    expect(screen.queryByLabelText(/Microsoft Entra tenant ID/)).toBeNull();

    await user.click(screen.getByRole("combobox", { name: "provider type" }));
    await user.click(await screen.findByRole("option", { name: "generic" }));
    expect(screen.getByLabelText(/OIDC issuer URL/)).toBeTruthy();
    expect(screen.queryByLabelText(/Microsoft Entra tenant ID/)).toBeNull();

    await user.type(screen.getByLabelText(/internal provider name/), "keycloak");
    await user.type(screen.getByLabelText(/OIDC client ID/), "aila-console");
    await user.type(screen.getByLabelText(/OIDC client secret/), "synthetic-secret");
    await user.click(screen.getByRole("button", { name: "create" }));
    expect(screen.getByRole("alert").textContent).toBe("OIDC issuer URL is required.");

    await user.click(screen.getByRole("combobox", { name: "provider type" }));
    await user.click(await screen.findByRole("option", { name: "microsoft" }));
    expect(screen.queryByLabelText(/OIDC issuer URL/)).toBeNull();
    const tenant = screen.getByLabelText(/Microsoft Entra tenant ID/) as HTMLInputElement;
    expect(tenant.required).toBe(true);
    queryClient.clear();
  });
});

describe("MCP instance creation", () => {
  it("defaults to HTTP, switches to an explicit stdio command, and submits the selected team", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/admin/teams")) {
        return Response.json({ data: [{ id: "team-blue", name: "Blue team" }] });
      }
      if (url.endsWith("/platform/mcp/instances")) {
        return Response.json({ data: { id: "mcp-local" } }, { status: 201 });
      }
      throw new Error(`Unexpected request: ${url} ${init?.method ?? "GET"}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <FieldForm spec={CREATE_FORMS["admin:mcp-instances"]} initial={null} onDone={onDone} onCancel={() => {}} />
      </QueryClientProvider>,
    );

    expect(screen.getByLabelText(/HTTP endpoint/)).toBeTruthy();
    expect(screen.queryByLabelText(/Stdio command/)).toBeNull();
    await user.click(screen.getByRole("combobox", { name: "transport" }));
    await user.click(await screen.findByRole("option", { name: "stdio" }));
    expect(screen.queryByLabelText(/HTTP endpoint/)).toBeNull();
    expect(screen.getByLabelText(/Stdio command/)).toBeTruthy();
    expect(screen.getByText(/not a URL/)).toBeTruthy();

    await user.type(screen.getByLabelText(/instance name/), "local analysis");
    await user.type(screen.getByLabelText(/Stdio command/), "python -m example_mcp.server");
    await user.click(screen.getByRole("combobox", { name: "team" }));
    await user.click(await screen.findByRole("option", { name: "Blue team" }));
    await user.click(screen.getByRole("button", { name: "create" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledOnce());

    const createCall = fetchMock.mock.calls.find(([input]) => String(input).endsWith("/platform/mcp/instances"));
    expect(createCall).toBeTruthy();
    expect(JSON.parse(String(createCall?.[1]?.body))).toMatchObject({
      name: "local analysis",
      transport: "stdio",
      endpoint: "python -m example_mcp.server",
      team_id: "team-blue",
    });
    queryClient.clear();
  });
});
