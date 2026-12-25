// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { IcuHubDirectError } from "../api/icuhub";
import type { ConnectorManifest, IcuHubAccount, IcuHubConnection } from "../api/icuhub";
import IcuHubConnectors, { icuHubKeys } from "./IcuHubConnectors";

const api = vi.hoisted(() => ({
  fetchAccount: vi.fn(),
  listConnectors: vi.fn(),
  listConnections: vi.fn(),
  listCredentials: vi.fn(),
  getManifest: vi.fn(),
  testIntegration: vi.fn(),
  updateOperations: vi.fn(),
  rotateSecret: vi.fn(),
  checkHealth: vi.fn(),
  setPaused: vi.fn(),
  deleteConnection: vi.fn(),
  startLink: vi.fn(),
  getAuthorization: vi.fn(),
  loginForm: vi.fn(),
  verifyEmail: vi.fn(),
  startOauth: vi.fn(),
  resync: vi.fn(),
  revoke: vi.fn(),
}));

vi.mock("../api/icuhub", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchIcuHubAccount: api.fetchAccount,
  listPublicConnectors: api.listConnectors,
  listConnections: api.listConnections,
  listCredentials: api.listCredentials,
  getPublicConnectorManifest: api.getManifest,
  testIntegration: api.testIntegration,
  updateConnectionOperations: api.updateOperations,
  rotateConnectionSecret: api.rotateSecret,
  checkConnectionHealth: api.checkHealth,
  setConnectionPaused: api.setPaused,
  deleteConnection: api.deleteConnection,
  startIcuHubLink: api.startLink,
  getIcuHubAuthorization: api.getAuthorization,
  fetchIcuHubLoginForm: api.loginForm,
  verifyIcuHubEmail: api.verifyEmail,
  startVendorOauth: api.startOauth,
  resyncIcuHubAccount: api.resync,
  revokeIcuHubAccount: api.revoke,
}));

const activeAccount: IcuHubAccount = {
  configured: true,
  serviceUrl: "https://icuhub.example.test",
  status: "active",
  accountLabel: "Personal account",
  scopes: ["offline_access", "connections:read", "connections:manage"],
  grantId: "grant-1",
  grantGeneration: 1,
  linkedAt: null,
  lastVerifiedAt: null,
  revokedAt: null,
  statusReason: null,
  connections: [],
};

const authorizationUrl = "https://icuhub.example.test/oauth/authorize?response_type=code&state=opaque-state";
const emailAuthorizationUrl = "https://icuhub.example.test/oauth/authorize";
const accountRequestId = "6c826780-3f0d-4420-b3cf-46f275f62b15";
const accountCapabilities = {
  localAuth: true,
  signup: true,
  recovery: true,
  enterpriseSsoUrl: null,
};
const authenticationRequired = {
  status: "authentication_required" as const,
  requestId: accountRequestId,
  expiresAt: "2026-12-15T12:00:00Z",
  capabilities: accountCapabilities,
};
const consentRequired = {
  status: "consent_required" as const,
  requestId: accountRequestId,
  clientName: "AILA",
  userName: "Local Person",
  scopes: ["offline_access", "connections:read", "connections:manage"],
  authorizationMode: "bootstrap" as const,
  connections: [],
  consentToken: "consent-capability",
  csrfToken: "consent-csrf-capability",
  expiresAt: "2026-12-15T12:00:00Z",
};

const fortifyManifest: ConnectorManifest = {
  formatVersion: 1,
  kind: "fortify_ssc",
  version: "1.0.0",
  displayName: "Fortify SSC",
  description: "Fortify Software Security Center",
  auth: ["Basic"],
  scopes: [{ name: "vendor-read", probe: "GET /probe", requiredBy: [] }],
  configSchema: {
    type: "object",
    properties: {
      base_url: { type: "string", title: "Base URL", format: "uri" },
      username: { type: "string", title: "Username" },
      password: { type: "string", title: "Password", writeOnly: true },
      write_enabled: { type: "boolean", default: true },
    },
    required: ["base_url", "username", "password"],
  },
  operations: [
    { name: "read_items", classification: "read", inputSchema: { type: "object" } },
    { name: "search_items", classification: "search", inputSchema: { type: "object" } },
    { name: "write_items", classification: "write", inputSchema: { type: "object" } },
    { name: "delete_items", classification: "destructive", inputSchema: { type: "object" } },
  ],
  actions: [
    { name: "export_report", classification: "read", inputSchema: { type: "object" } },
    { name: "update_project", classification: "write", inputSchema: { type: "object" } },
    { name: "purge_project", classification: "destructive", inputSchema: { type: "object" } },
  ],
  enrollment: null,
};

const tokenManifest: ConnectorManifest = {
  formatVersion: 1,
  kind: "generic",
  version: "2.0.0",
  displayName: null,
  description: null,
  auth: ["BearerToken"],
  scopes: [],
  configSchema: {
    type: "object",
    properties: {
      base_url: { type: "string", title: "Base URL", format: "uri" },
      api_token: { type: "string", title: "API token", writeOnly: true },
    },
    required: ["base_url", "api_token"],
  },
  operations: [
    { name: "read_items", classification: "read", inputSchema: { type: "object" } },
    { name: "write_items", classification: "write", inputSchema: { type: "object" } },
  ],
  actions: [
    { name: "export_items", classification: "read", inputSchema: { type: "object" } },
    { name: "delete_items", classification: "destructive", inputSchema: { type: "object" } },
  ],
  enrollment: null,
};

function connection(overrides: Partial<IcuHubConnection> = {}): IcuHubConnection {
  return {
    id: "c1",
    kind: "generic",
    slug: "generic",
    displayName: "Generic",
    status: "active",
    allowedOperations: ["read_items"],
    manifestVersion: "2.0.0",
    healthStatus: null,
    lastHealthAt: null,
    enrollmentStatus: null,
    configuredSecrets: ["api_token"],
    lastSyncedAt: null,
    ...overrides,
  };
}

function createQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function renderWithClient(userId = "user-1") {
  const client = createQueryClient();
  return { client, ...render(<QueryClientProvider client={client}><IcuHubConnectors userId={userId} /></QueryClientProvider>) };
}

function useFortifyConnector(): void {
  api.listConnectors.mockResolvedValue([{
    kind: "fortify_ssc",
    displayName: "Fortify SSC",
    description: "Fortify Software Security Center",
    capabilities: ["Tickets"],
    operations: { read_items: "read", write_items: "write" },
    actions: { export_report: "read" },
  }]);
  api.getManifest.mockResolvedValue(fortifyManifest);
}

function useTokenConnector(): void {
  api.listConnectors.mockResolvedValue([{ kind: "generic", capabilities: [], operations: {}, actions: {} }]);
  api.getManifest.mockResolvedValue(tokenManifest);
}

async function selectFortify(): Promise<void> {
  fireEvent.click(await screen.findByRole("button", { name: "Select Fortify SSC" }));
  await screen.findByLabelText("Base URL");
}

async function selectTokenConnector(): Promise<void> {
  fireEvent.click(await screen.findByRole("button", { name: "Select Generic" }));
  await screen.findByLabelText("Base URL");
}

function fillFortify(): void {
  fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: "https://fortify.example.test/ssc" } });
  fireEvent.change(screen.getByLabelText("Username"), { target: { value: "integration-user" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "fortify-secret" } });
}

function fillToken(): void {
  fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: "https://vendor.example.test" } });
  fireEvent.change(screen.getByLabelText("API token"), { target: { value: "vendor-token" } });
}

function submitConnection(): void {
  fireEvent.click(screen.getByRole("button", { name: "Test integration" }));
}

beforeEach(() => {
  for (const mock of Object.values(api)) mock.mockReset();
  api.fetchAccount.mockResolvedValue(activeAccount);
  useFortifyConnector();
  api.listConnections.mockResolvedValue([]);
  api.listCredentials.mockResolvedValue([]);
  api.testIntegration.mockResolvedValue({
    status: "healthy",
    saved: true,
    connection: connection(),
    vendorVersion: null,
    reasons: [],
  });
  api.updateOperations.mockResolvedValue(connection());
  api.checkHealth.mockResolvedValue({ status: "healthy", vendorVersion: null });
  api.deleteConnection.mockResolvedValue(undefined);
  api.getAuthorization.mockImplementation(async (_url: string, _options: unknown, continuation?: string) => (
    continuation ? consentRequired : authenticationRequired
  ));
  api.loginForm.mockResolvedValue({
    status: "form",
    requestId: accountRequestId,
    formCsrf: "form-csrf-capability",
    capabilities: accountCapabilities,
  });
  api.verifyEmail.mockResolvedValue({ status: "authenticated", requestId: accountRequestId });
  api.startLink.mockReturnValue(new Promise(() => {}));
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("simple ICUHUB connector setup", () => {
  it("loads products while unlinked without saved credentials or account authorization", async () => {
    api.fetchAccount.mockResolvedValue({
      ...activeAccount,
      status: "unlinked",
      scopes: [],
      grantId: null,
      grantGeneration: null,
    });
    renderWithClient();

    expect(await screen.findByRole("button", { name: "Select Fortify SSC" })).toBeTruthy();
    expect(api.listConnectors).toHaveBeenCalledWith(activeAccount.serviceUrl, expect.anything());
    expect(api.listConnections).not.toHaveBeenCalled();
    expect(api.listCredentials).not.toHaveBeenCalled();
    expect(api.startLink).not.toHaveBeenCalled();
    expect(screen.queryByRole("heading", { name: "Sign in to authorize the connection" })).toBeNull();

    await selectFortify();

    expect(api.getManifest).toHaveBeenCalledWith("fortify_ssc", activeAccount.serviceUrl, expect.anything());
    expect((screen.getByLabelText("Base URL") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Test integration" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.submit(screen.getByRole("form", { name: "Connect Fortify SSC" }));
    expect(api.testIntegration).not.toHaveBeenCalled();
    expect(api.startLink).not.toHaveBeenCalled();
  });

  it("uses explicit brand names, searches the catalog, and focuses the selected setup", async () => {
    const brands: Array<[string, string]> = [
      ["f5_bigip", "F5 BIG-IP"],
      ["github", "GitHub"],
      ["jira_dc", "Jira DC"],
      ["mend_sca", "Mend SCA"],
      ["openshift", "OpenShift"],
      ["smtp", "SMTP"],
    ];
    api.listConnectors.mockResolvedValue(brands.map(([kind]) => ({
      kind,
      displayName: null,
      description: `${kind} integration`,
      capabilities: [],
      operations: {},
      actions: {},
    })));
    api.getManifest.mockImplementation(async (kind: string) => ({ ...tokenManifest, kind }));
    const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");
    renderWithClient();

    for (const [, name] of brands) {
      expect(await screen.findByRole("button", { name: `Select ${name}` })).toBeTruthy();
    }
    const search = screen.getByRole("searchbox", { name: "Search connectors" });
    fireEvent.change(search, { target: { value: "github" } });
    expect(screen.getByRole("button", { name: "Select GitHub" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Select SMTP" })).toBeNull();
    fireEvent.change(search, { target: { value: "not-a-product" } });
    expect(screen.getByRole("status").textContent).toContain("No connectors match");
    fireEvent.change(search, { target: { value: "github" } });
    fireEvent.click(screen.getByRole("button", { name: "Select GitHub" }));

    const heading = await screen.findByRole("heading", { name: "Connect GitHub" });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "start" });
  });

  it("keeps long saved-connection and catalog content readable and actionable", async () => {
    const productName = "Enterprise security findings and remediation orchestration with an intentionally long product name";
    const description = "Connects long-lived workspaces, findings, remediation tasks, and audit evidence without hiding the connection action.";
    api.listConnectors.mockResolvedValue([{
      kind: "fortify_ssc",
      displayName: productName,
      description,
      capabilities: ["Tickets"],
      operations: { read_items: "read", write_items: "write" },
      actions: { export_report: "read" },
    }]);
    api.listConnections.mockResolvedValue([connection({
      kind: "fortify_ssc",
      slug: "enterprise-security",
      displayName: "Production security workspace with a complete unabbreviated connection label",
    })]);
    renderWithClient();

    expect(await screen.findByText(description)).toBeTruthy();
    const select = screen.getByRole("button", { name: `Select ${productName}` });
    fireEvent.click(select);
    expect(await screen.findByRole("form", { name: "Connect Fortify SSC" })).toBeTruthy();

    const manage = screen.getByRole("button", { name: "Manage" });
    fireEvent.click(manage);
    expect(await screen.findByRole("button", { name: "Check health" })).toBeTruthy();
    expect(screen.queryByRole("form", { name: "Connect Fortify SSC" })).toBeNull();
    expect(screen.getByText("Production security workspace with a complete unabbreviated connection label")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: `Select ${productName}` }));
    expect(await screen.findByRole("form", { name: "Connect Fortify SSC" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check health" })).toBeNull();
  });

  it("offers explicit account connection with an AILA-rendered full sign-in", async () => {
    api.fetchAccount.mockResolvedValue({
      ...activeAccount,
      status: "unlinked",
      scopes: [],
      grantId: null,
      grantGeneration: null,
    });
    api.startLink.mockResolvedValue({ authorizationUrl, expiresAt: "2026-12-15T12:00:00Z" });
    renderWithClient();

    fireEvent.click(await screen.findByRole("button", { name: "Connect ICUHUB account" }));

    expect(await screen.findByRole("heading", { name: "Sign in to authorize the connection" })).toBeTruthy();
    expect(api.startLink).toHaveBeenCalledWith("full", expect.anything());
    expect(api.getAuthorization).toHaveBeenCalledWith(authorizationUrl, expect.anything());
    expect(api.loginForm).toHaveBeenCalledWith(authorizationUrl, accountRequestId, expect.anything());
    expect(screen.getByLabelText("Email")).toBeTruthy();
    expect(screen.getByLabelText("Password")).toBeTruthy();
  });

  it("renders full reauthorization in AILA instead of redirecting", async () => {
    api.fetchAccount.mockResolvedValue({ ...activeAccount, status: "reauthorization_required" });
    api.startLink.mockResolvedValue({ authorizationUrl, expiresAt: "2026-12-15T12:00:00Z" });
    renderWithClient();

    expect(await screen.findByRole("button", { name: "Select Fortify SSC" })).toBeTruthy();
    expect(api.listConnections).not.toHaveBeenCalled();
    expect(api.startLink).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Reauthorize ICUHUB account" }));

    expect(await screen.findByRole("heading", { name: "Sign in to authorize the connection" })).toBeTruthy();
    expect(api.startLink).toHaveBeenCalledWith("full", expect.anything());
  });

  it("resumes an emailed capability without starting a transaction or replacing its request ID", async () => {
    window.history.replaceState(
      null,
      "",
      `/?settings=icuhub&icuhub_auth=verify#token=email-capability&request_id=${accountRequestId}`,
    );
    const { client } = renderWithClient();

    fireEvent.click(await screen.findByRole("button", { name: "Verify email" }));
    expect(await screen.findByRole("heading", { name: "Authorize ICUHUB connections" })).toBeTruthy();
    await waitFor(() => expect(window.location.hash).toBe(""));
    expect(window.location.search).toBe("");
    expect(api.startLink).not.toHaveBeenCalled();
    expect(api.verifyEmail).toHaveBeenCalledWith(emailAuthorizationUrl, {
      requestId: accountRequestId,
      token: "email-capability",
    }, expect.anything());
    expect(api.getAuthorization).toHaveBeenCalledWith(emailAuthorizationUrl, expect.anything(), accountRequestId);
    expect(JSON.stringify(client.getQueryCache().getAll())).not.toContain("email-capability");
    expect(JSON.stringify(client.getQueryCache().getAll())).not.toContain("consent-capability");
    expect(JSON.stringify(client.getQueryCache().getAll())).not.toContain("consent-csrf-capability");
    expect(document.documentElement.innerHTML).not.toContain("email-capability");
    expect(localStorage.getItem("token")).toBeNull();
    expect(sessionStorage.getItem("token")).toBeNull();
  });

  it("reports a missing service URL without starting another transaction", async () => {
    api.fetchAccount.mockResolvedValue({ ...activeAccount, serviceUrl: null });
    window.history.replaceState(
      null,
      "",
      `/?settings=icuhub&icuhub_auth=verify#token=email-capability&request_id=${accountRequestId}`,
    );
    renderWithClient();

    expect((await screen.findByRole("alert")).textContent).toContain("service URL is unavailable");
    expect(api.startLink).not.toHaveBeenCalled();
    expect(api.verifyEmail).not.toHaveBeenCalled();
  });

  it("creates Fortify with username and password and enables non-destructive advanced operations", async () => {
    const { client } = renderWithClient();
    await selectFortify();

    expect(screen.queryByLabelText("Slug")).toBeNull();
    expect(screen.queryByLabelText("Display name")).toBeNull();
    expect(screen.queryByLabelText("Secret name")).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Saved credential" })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(document.body.textContent).not.toMatch(/Capabilities:|Operations:|Actions:|Authentication:|Allowed operations|Required vendor scopes/);
    expect(document.body.textContent).not.toContain("Version 1.0.0");
    expect(document.body.textContent).not.toContain("read_items");
    expect(document.body.textContent).not.toContain("vendor-read");
    expect(document.body.textContent).not.toContain("GET /probe");

    const password = screen.getByLabelText("Password") as HTMLInputElement;
    expect(password.type).toBe("password");
    expect(password.autocomplete).toBe("new-password");
    fillFortify();
    submitConnection();

    await waitFor(() => expect(api.testIntegration).toHaveBeenCalledOnce());
    const input = api.testIntegration.mock.calls[0][0];
    expect(input).toEqual({
      kind: "fortify_ssc",
      slug: "fortify-ssc",
      displayName: "Fortify SSC",
      config: {
        base_url: "https://fortify.example.test/ssc",
        username: "integration-user",
        write_enabled: true,
      },
      secrets: { password: "fortify-secret" },
      allowedOperations: ["read_items", "search_items", "write_items", "export_report", "update_project"],
    });
    expect(input.allowedOperations).not.toContain("delete_items");
    expect(input.allowedOperations).not.toContain("purge_project");
    await waitFor(() => expect(api.startLink).toHaveBeenCalledOnce());
    expect(api.startLink.mock.calls[0][0]).toBe("full");
    expect(api.checkHealth).not.toHaveBeenCalled();
    expect(api.testIntegration.mock.invocationCallOrder[0]).toBeLessThan(api.startLink.mock.invocationCallOrder[0]);
    expect(await screen.findByText(/Integration test passed\..*was saved securely\. Select it in the authorization panel/)).toBeTruthy();
    await waitFor(() => expect(password.value).toBe(""));
    expect(JSON.stringify(client.getQueryCache().getAll())).not.toContain("fortify-secret");
    expect(api.listCredentials).toHaveBeenCalled();
  });

  it("creates a base URL and token connection with a unique generated identity", async () => {
    useTokenConnector();
    api.listConnections.mockResolvedValue([connection({ id: "existing", slug: "generic", displayName: "Generic" })]);
    renderWithClient();
    await selectTokenConnector();
    fillToken();
    submitConnection();

    await waitFor(() => expect(api.testIntegration).toHaveBeenCalledOnce());
    const input = api.testIntegration.mock.calls[0][0];
    expect(input).toEqual({
      kind: "generic",
      slug: "generic-2",
      displayName: "Generic 2",
      config: { base_url: "https://vendor.example.test" },
      secrets: { api_token: "vendor-token" },
      allowedOperations: ["read_items", "write_items", "export_items"],
    });
    expect(input.allowedOperations).not.toContain("delete_items");
  });

  it("requires a password without exposing a secret-name or saved-credential fallback", async () => {
    renderWithClient();
    await selectFortify();
    expect(screen.queryByText("Password is required.")).toBeNull();
    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: "https://fortify.example.test/ssc" } });
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "integration-user" } });
    fireEvent.submit(screen.getByRole("form", { name: "Connect Fortify SSC" }));

    expect(screen.getByRole("alert").textContent).toContain("Password");
    expect(api.testIntegration).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("Secret name")).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Saved credential" })).toBeNull();
  });

  it("does not health-check again when authorization cannot start after a successful test", async () => {
    api.checkHealth.mockResolvedValue({ status: "unhealthy", vendorVersion: null });
    api.startLink.mockRejectedValue(new IcuHubDirectError("unavailable", 503));
    renderWithClient();
    await selectFortify();
    fillFortify();
    submitConnection();

    expect((await screen.findByRole("alert")).textContent).toContain("was tested and saved, but authorization could not be started");
    expect(api.checkHealth).not.toHaveBeenCalled();
    expect(api.startLink).toHaveBeenCalledWith("full", expect.anything());
    expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe("");
  });

  it("does not report success or retain the password when creation needs approval", async () => {
    api.testIntegration.mockRejectedValue(new IcuHubDirectError("approval_required", 202));
    renderWithClient();
    await selectFortify();
    fillFortify();
    submitConnection();

    expect((await screen.findByRole("alert")).textContent).toContain("requires approval");
    expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe("");
    expect(screen.queryByText(/Connection .* created/)).toBeNull();
    expect(api.startLink).not.toHaveBeenCalled();
  });

  it("reports rejected credentials, saves nothing, and retries without changing connection identity", async () => {
    api.testIntegration
      .mockResolvedValueOnce({
        status: "failing",
        saved: false,
        connection: null,
        vendorVersion: null,
        reasons: ["vendor rejected credentials"],
      })
      .mockResolvedValueOnce({
        status: "healthy",
        saved: true,
        connection: connection({ kind: "fortify_ssc", slug: "fortify-ssc", displayName: "Fortify SSC" }),
        vendorVersion: null,
        reasons: [],
      });
    renderWithClient();
    await selectFortify();
    fillFortify();
    submitConnection();

    expect((await screen.findByRole("alert")).textContent).toContain("vendor rejected credentials");
    expect(screen.getByText(/Nothing was saved/)).toBeTruthy();
    expect(api.startLink).not.toHaveBeenCalled();
    expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe("");

    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "corrected-secret" } });
    submitConnection();
    await waitFor(() => expect(api.testIntegration).toHaveBeenCalledTimes(2));
    expect(api.testIntegration.mock.calls[0][0].slug).toBe("fortify-ssc");
    expect(api.testIntegration.mock.calls[1][0].slug).toBe("fortify-ssc");
    expect(api.testIntegration.mock.calls[1][0].secrets).toEqual({ password: "corrected-secret" });
    await waitFor(() => expect(api.startLink).toHaveBeenCalledOnce());
  });

  it("reports degraded reachability as warnings instead of clean success", async () => {
    api.testIntegration.mockResolvedValue({
      status: "degraded",
      saved: true,
      connection: connection({ kind: "fortify_ssc", slug: "fortify-ssc", displayName: "Fortify SSC" }),
      vendorVersion: null,
      reasons: ["vendor unavailable"],
    });
    renderWithClient();
    await selectFortify();
    fillFortify();
    submitConnection();

    expect(await screen.findByText(/Integration connected with warnings\. vendor unavailable/)).toBeTruthy();
    expect(screen.queryByText(/Integration test passed/)).toBeNull();
    await waitFor(() => expect(api.startLink).toHaveBeenCalledOnce());
  });

  it("renders unknown required scalar settings with human labels and empty values", async () => {
    useTokenConnector();
    api.getManifest.mockResolvedValue({
      ...tokenManifest,
      configSchema: {
        ...tokenManifest.configSchema,
        properties: {
          ...tokenManifest.configSchema.properties,
          region: { type: "string", title: "Internal region" },
        },
        required: [...(tokenManifest.configSchema.required ?? []), "region"],
      },
    });
    renderWithClient();
    fireEvent.click(await screen.findByRole("button", { name: "Select Generic" }));

    const region = await screen.findByLabelText("Internal Region") as HTMLInputElement;
    expect(region.value).toBe("");
    expect(screen.getByLabelText("Base URL")).toBeTruthy();
    expect(screen.getByLabelText("API token")).toBeTruthy();
    expect(screen.queryByText(/Simple setup is unavailable/)).toBeNull();
    const submit = screen.getByRole("button", { name: "Test integration" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    expect(screen.getByText("Internal Region is required.")).toBeTruthy();
    expect(api.testIntegration).not.toHaveBeenCalled();
  });

  it("cancels setup without retaining connection values", async () => {
    renderWithClient();
    await selectFortify();
    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: "https://fortify.example.test/ssc" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "discard-me" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("form", { name: "Connect Fortify SSC" })).toBeNull();

    await selectFortify();
    expect((screen.getByLabelText("Base URL") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe("");
  });

  it("health-checks a grant-selected connection from management", async () => {
    useTokenConnector();
    api.listConnections.mockResolvedValue([connection()]);
    renderWithClient();
    fireEvent.click(await screen.findByRole("button", { name: "Manage" }));
    fireEvent.click(await screen.findByRole("button", { name: "Check health" }));

    await waitFor(() => expect(api.checkHealth).toHaveBeenCalledWith("c1", expect.anything()));
    expect(await screen.findByText("Connection health: healthy.")).toBeTruthy();
  });

  it("deletes a selected connection through the existing management action", async () => {
    useTokenConnector();
    api.listConnections.mockResolvedValue([connection()]);
    renderWithClient();
    fireEvent.click(await screen.findByRole("button", { name: "Manage" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));

    await waitFor(() => expect(api.deleteConnection).toHaveBeenCalledWith("c1", expect.anything()));
    expect(await screen.findByText("Connection deleted.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Confirm delete" })).toBeNull();
  });

  it("adopts newly deployed non-destructive actions without recreating a connection", async () => {
    useTokenConnector();
    api.listConnections.mockResolvedValue([connection({ allowedOperations: ["read_items"] })]);
    api.updateOperations.mockResolvedValue(connection({
      allowedOperations: ["read_items", "write_items", "export_items"],
    }));
    renderWithClient();
    fireEvent.click(await screen.findByRole("button", { name: "Manage" }));
    const enable = await screen.findByRole("button", { name: "Enable all non-destructive capabilities" });
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
    expect(enable.className).toMatch(/w-full/);
    expect(enable.className).toMatch(/max-w-full/);
    expect(enable.className).toMatch(/whitespace-normal/);
    const rotation = screen.getByLabelText("New API token value");
    const rotate = screen.getByRole("button", { name: "Rotate API token" });
    expect(rotation.className).toMatch(/min-w-0/);
    expect(rotation.className).toMatch(/max-w-full/);
    expect(rotation.closest("fieldset")?.className).toMatch(/min-w-0/);
    expect(rotate.className).toMatch(/w-full/);
    expect(rotate.className).toMatch(/whitespace-normal/);
    fireEvent.click(enable);

    await waitFor(() => expect(api.updateOperations).toHaveBeenCalledWith(
      "c1",
      ["read_items", "write_items", "export_items"],
      false,
      expect.anything(),
    ));
    expect(api.updateOperations.mock.calls[0][1]).not.toContain("delete_items");
    expect(await screen.findByText("Enabled 3 non-destructive capabilities.")).toBeTruthy();
    expect(api.testIntegration).not.toHaveBeenCalled();
  });

  it("enables writes during capability adoption only when Fortify declares the setting", async () => {
    api.listConnections.mockResolvedValue([connection({
      kind: "fortify_ssc",
      slug: "fortify-ssc",
      displayName: "Fortify SSC",
      allowedOperations: ["read_items"],
    })]);
    renderWithClient();
    fireEvent.click(await screen.findByRole("button", { name: "Manage" }));
    fireEvent.click(await screen.findByRole("button", { name: "Enable all non-destructive capabilities" }));

    await waitFor(() => expect(api.updateOperations).toHaveBeenCalledWith(
      "c1",
      ["read_items", "search_items", "write_items", "export_report", "update_project"],
      true,
      expect.anything(),
    ));
  });

  it("lists saved credential names and ownership metadata without values or references", async () => {
    api.listCredentials.mockResolvedValue([{
      id: "credential-1",
      name: "Primary Fortify token",
      fieldName: "api_token",
      connectionId: "c1",
      connectionName: "Production Fortify",
      connectionKind: "fortify_ssc",
      createdAt: "2026-12-01T10:00:00Z",
      rotatedAt: null,
      value: "must-not-render",
      ref: "must-not-render-either",
    }]);
    renderWithClient();

    expect(await screen.findByText("Primary Fortify token")).toBeTruthy();
    expect(screen.getByText("Production Fortify · Fortify SSC")).toBeTruthy();
    expect(screen.getByText("Added 01 Dec 2026, 10:00:00 UTC")).toBeTruthy();
    expect(document.body.textContent).not.toContain("must-not-render");
    expect(document.body.textContent).not.toContain("must-not-render-either");
    expect(document.body.textContent).not.toContain("scope:key");
  });

  it("rotates a token with a simple human label and write-only value", async () => {
    useTokenConnector();
    api.listConnections.mockResolvedValue([connection()]);
    api.rotateSecret.mockResolvedValue(undefined);
    renderWithClient();
    fireEvent.click(await screen.findByRole("button", { name: "Manage" }));

    const rotation = await screen.findByLabelText("New API token value") as HTMLInputElement;
    expect(rotation.type).toBe("password");
    const rotate = screen.getByRole("button", { name: "Rotate API token" }) as HTMLButtonElement;
    expect(rotate.disabled).toBe(true);
    fireEvent.click(rotate);
    expect(api.rotateSecret).not.toHaveBeenCalled();
    fireEvent.change(rotation, { target: { value: "replacement-token" } });
    expect(rotate.disabled).toBe(false);
    fireEvent.click(rotate);

    await waitFor(() => expect(api.rotateSecret).toHaveBeenCalledWith("c1", "api_token", "replacement-token", expect.anything()));
    expect(rotation.value).toBe("");
    expect(rotate.disabled).toBe(true);
    expect(await screen.findByText("Credential rotated. The value was not retained.")).toBeTruthy();
    expect(api.listCredentials).toHaveBeenCalled();
  });

  it("confirms grant revocation with its connection consequences", async () => {
    renderWithClient();
    const revoke = await screen.findByRole("button", { name: "Revoke ICUHUB grant" });
    fireEvent.click(revoke);

    expect(api.revoke).not.toHaveBeenCalled();
    expect(screen.getByText(/lose access to every selected connection and saved credential/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Keep grant" }));
    expect(screen.queryByRole("button", { name: "Confirm grant revocation" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Revoke ICUHUB grant" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm grant revocation" }));
    await waitFor(() => expect(api.revoke).toHaveBeenCalledOnce());
    expect(await screen.findByText("ICUHUB grant revoked.")).toBeTruthy();
  });

  it("resynchronizes the account after upstream grant revocation", async () => {
    useTokenConnector();
    api.listConnections.mockResolvedValue([connection()]);
    api.rotateSecret.mockRejectedValue(new IcuHubDirectError("grant_revoked", 403));
    api.resync.mockResolvedValue({ ...activeAccount, status: "revoked", grantId: null, grantGeneration: null });
    const { client } = renderWithClient();
    fireEvent.click(await screen.findByRole("button", { name: "Manage" }));
    const rotation = await screen.findByLabelText("New API token value");
    fireEvent.change(rotation, { target: { value: "replacement-token" } });
    fireEvent.click(screen.getByRole("button", { name: "Rotate API token" }));

    await waitFor(() => expect(api.resync).toHaveBeenCalledOnce());
    await waitFor(() => expect(client.getQueryData<IcuHubAccount>(icuHubKeys("user-1").account)?.status).toBe("revoked"));
    expect(api.fetchAccount).toHaveBeenCalledOnce();
    expect((rotation as HTMLInputElement).value).toBe("");
    expect(screen.queryByRole("button", { name: "Rotate API token" })).toBeNull();
  });

  it("shows vendor OAuth only when enrollment metadata explicitly supports it", async () => {
    useTokenConnector();
    api.listConnections.mockResolvedValue([connection()]);
    api.startOauth.mockResolvedValue("https://vendor.example.test/authorize");
    renderWithClient();
    fireEvent.click(await screen.findByRole("button", { name: "Manage" }));
    await screen.findByLabelText("New API token value");
    expect(screen.queryByRole("button", { name: "Authorize with vendor" })).toBeNull();

    cleanup();
    api.getManifest.mockResolvedValue({
      ...tokenManifest,
      enrollment: { oauth: { supported: true, scopes: ["read"] } },
    });
    renderWithClient();
    fireEvent.click(await screen.findByRole("button", { name: "Manage" }));
    expect(await screen.findByRole("button", { name: "Authorize with vendor" })).toBeTruthy();
  });

  it("partitions every query key by user and removes cached data on unmount", async () => {
    const { client, unmount } = renderWithClient("alice");
    await waitFor(() => expect(client.getQueryData(icuHubKeys("alice").account)).toEqual(activeAccount));
    expect(icuHubKeys("alice").account).not.toEqual(icuHubKeys("bob").account);
    expect(client.getQueryData(icuHubKeys("bob").account)).toBeUndefined();

    unmount();
    expect(client.getQueryData(icuHubKeys("alice").account)).toBeUndefined();
  });

  it("cancels the old team cache and clears connection secrets on a team switch", async () => {
    const client = createQueryClient();
    const view = render(
      <QueryClientProvider client={client}><IcuHubConnectors userId="alice" teamId="team-a" /></QueryClientProvider>,
    );
    await waitFor(() => expect(client.getQueryData(icuHubKeys("alice", "team-a").account)).toEqual(activeAccount));
    await selectFortify();
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "team-a-secret" } });

    view.rerender(
      <QueryClientProvider client={client}><IcuHubConnectors userId="alice" teamId="team-b" /></QueryClientProvider>,
    );

    expect(client.getQueryData(icuHubKeys("alice", "team-a").account)).toBeUndefined();
    expect(icuHubKeys("alice", "team-a").account).not.toEqual(icuHubKeys("alice", "team-b").account);
    await waitFor(() => expect(client.getQueryData(icuHubKeys("alice", "team-b").account)).toEqual(activeAccount));
    expect(screen.queryByDisplayValue("team-a-secret")).toBeNull();
    expect(screen.queryByLabelText("Password")).toBeNull();

    await selectFortify();
    expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe("");
  });
});
