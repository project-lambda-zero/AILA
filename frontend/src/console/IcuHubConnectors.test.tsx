// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { IcuHubDirectError } from "../api/icuhub";
import type { ConnectorManifest, IcuHubAccount } from "../api/icuhub";
import IcuHubConnectors, { icuHubKeys } from "./IcuHubConnectors";

const api = vi.hoisted(() => ({
  fetchAccount: vi.fn(),
  listConnectors: vi.fn(),
  listConnections: vi.fn(),
  getManifest: vi.fn(),
  createConnection: vi.fn(),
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
  getPublicConnectorManifest: api.getManifest,
  createConnection: api.createConnection,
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

const manifest: ConnectorManifest = {
  formatVersion: 1,
  kind: "generic",
  version: "1.0.0",
  displayName: null,
  description: null,
  auth: ["BearerToken"],
  scopes: [{ name: "read", probe: "GET /health", requiredBy: [] }],
  configSchema: {
    $defs: {
      SecretRef: { type: "object", writeOnly: true },
      Nested: {
        type: "object",
        properties: {
          endpoint: { type: "string", title: "Nested endpoint" },
          retries: { type: "integer", default: 2 },
        },
        required: ["endpoint"],
      },
    },
    type: "object",
    properties: {
      base_url: { type: "string", title: "Base URL" },
      nested: { $ref: "#/$defs/Nested" },
      tags: { type: "array", items: { type: "string" }, default: [] },
      credential: {
        title: "Credential",
        writeOnly: true,
        anyOf: [{ $ref: "#/$defs/SecretRef" }, { type: "null" }],
      },
      mode: { type: "string", enum: ["safe", "write"], default: "safe" },
    },
    required: ["base_url", "nested", "credential"],
  },
  operations: [
    { name: "read_items", classification: "read", inputSchema: { type: "object" } },
    { name: "write_items", classification: "write", inputSchema: { type: "object" } },
  ],
  actions: [],
  enrollment: null,
};

function createQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function renderWithClient(userId = "user-1") {
  const client = createQueryClient();
  return { client, ...render(<QueryClientProvider client={client}><IcuHubConnectors userId={userId} /></QueryClientProvider>) };
}

async function selectConnector() {
  fireEvent.click(await screen.findByRole("button", { name: "Select generic" }));
}

async function selectManifest() {
  await selectConnector();
  await screen.findByLabelText("Base URL");
}

beforeEach(() => {
  for (const mock of Object.values(api)) mock.mockReset();
  api.fetchAccount.mockResolvedValue(activeAccount);
  api.listConnectors.mockResolvedValue([{ kind: "generic", capabilities: [], operations: {}, actions: {} }]);
  api.listConnections.mockResolvedValue([]);
  api.getManifest.mockResolvedValue(manifest);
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

afterEach(() => cleanup());

describe("manifest-driven personal connector settings", () => {
  it("loads real summaries and manifests while unlinked without starting account authorization", async () => {
    api.fetchAccount.mockResolvedValue({
      ...activeAccount,
      status: "unlinked",
      scopes: [],
      grantId: null,
      grantGeneration: null,
    });
    api.listConnectors.mockResolvedValue([{
      kind: "generic",
      capabilities: ["Tickets"],
      operations: { read_items: "read" },
      actions: {},
    }]);
    renderWithClient();

    expect(await screen.findByText("Capabilities: Tickets")).toBeTruthy();
    expect(screen.getByText("Operations: read_items")).toBeTruthy();
    expect(api.listConnectors).toHaveBeenCalledWith(activeAccount.serviceUrl, expect.anything());
    expect(api.listConnections).not.toHaveBeenCalled();
    expect(api.startLink).not.toHaveBeenCalled();
    expect(screen.queryByRole("heading", { name: "Sign in to authorize the connection" })).toBeNull();

    await selectManifest();

    expect(api.getManifest).toHaveBeenCalledWith("generic", activeAccount.serviceUrl, expect.anything());
    expect(screen.getByText(/This manifest remains read-only/)).toBeTruthy();
    const submit = screen.getByRole("button", { name: "Create personal connection" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.submit(submit.closest("form")!);
    expect(api.createConnection).not.toHaveBeenCalled();
    expect(api.startLink).not.toHaveBeenCalled();
  });

  it("offers explicit account connection with an AILA-rendered bootstrap sign-in", async () => {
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
    expect(api.startLink).toHaveBeenCalledWith("bootstrap", expect.anything());
    expect(api.getAuthorization).toHaveBeenCalledWith(authorizationUrl, expect.anything());
    expect(api.loginForm).toHaveBeenCalledWith(authorizationUrl, accountRequestId, expect.anything());
    expect(screen.getByLabelText("Email")).toBeTruthy();
    expect(screen.getByLabelText("Password")).toBeTruthy();
  });

  it("renders full reauthorization in AILA instead of redirecting", async () => {
    api.fetchAccount.mockResolvedValue({ ...activeAccount, status: "reauthorization_required" });
    api.startLink.mockResolvedValue({ authorizationUrl, expiresAt: "2026-12-15T12:00:00Z" });
    renderWithClient();

    expect(await screen.findByRole("button", { name: "Select generic" })).toBeTruthy();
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
    expect(api.getAuthorization).toHaveBeenCalledWith(
      emailAuthorizationUrl,
      expect.anything(),
      accountRequestId,
    );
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

  it("partitions writeOnly secrets and starts full consent after creation", async () => {
    api.createConnection.mockResolvedValue({
      id: "c1", kind: "generic", slug: "one", displayName: "One", status: "active",
      allowedOperations: ["read_items"], manifestVersion: "1.0.0", healthStatus: null,
      lastHealthAt: null, enrollmentStatus: null, configuredSecrets: ["credential"], lastSyncedAt: null,
    });
    const { client } = renderWithClient();
    await selectManifest();

    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: "https://vendor.example.test" } });
    fireEvent.change(screen.getByLabelText("Nested endpoint"), { target: { value: "/v2" } });
    fireEvent.change(screen.getByLabelText("Slug"), { target: { value: "one" } });
    fireEvent.change(screen.getByLabelText("Display name"), { target: { value: "One" } });
    const secret = screen.getByLabelText("Credential") as HTMLInputElement;
    expect(secret.value).toBe("");
    expect(secret.autocomplete).toBe("new-password");
    fireEvent.change(secret, { target: { value: "vendor-secret" } });
    fireEvent.submit(screen.getByRole("button", { name: "Create personal connection" }).closest("form")!);

    await waitFor(() => expect(api.createConnection).toHaveBeenCalledOnce());
    const input = api.createConnection.mock.calls[0][0];
    expect(input.config).toEqual({
      base_url: "https://vendor.example.test",
      nested: { endpoint: "/v2" },
    });
    expect(input.config).not.toHaveProperty("nested.retries");
    expect(input.config).not.toHaveProperty("tags");
    expect(input.config).not.toHaveProperty("mode");
    expect(input.config).not.toHaveProperty("credential");
    expect(input.secrets).toEqual({ credential: "vendor-secret" });
    expect(input.allowedOperations).toEqual(["read_items"]);
    await waitFor(() => expect(api.checkHealth).toHaveBeenCalledWith("c1", expect.anything()));
    await waitFor(() => expect(api.startLink).toHaveBeenCalledOnce());
    expect(api.startLink.mock.calls[0][0]).toBe("full");
    expect(await screen.findByText(/created and connectivity validated \(healthy\)/)).toBeTruthy();
    expect(JSON.stringify(api.startLink.mock.calls)).not.toContain("vendor-secret");
    await waitFor(() => expect(secret.value).toBe(""));
    expect(JSON.stringify(client.getQueryCache().getAll())).not.toContain("vendor-secret");
    expect(localStorage.getItem("credential")).toBeNull();
  });

  it("shows unsupported-schema instead of a raw JSON fallback for ambiguous variants", async () => {
    api.getManifest.mockResolvedValue({
      ...manifest,
      configSchema: {
        type: "object",
        properties: { choice: { anyOf: [{ type: "string" }, { type: "integer" }] } },
      },
    });
    renderWithClient();
    await selectConnector();
    await waitFor(() => expect(api.getManifest).toHaveBeenCalled());

    expect(await screen.findByText(/unsupported-schema/)).toBeTruthy();
    expect(screen.queryByLabelText(/JSON/i)).toBeNull();
    expect(screen.queryByRole("textbox", { name: "choice" })).toBeNull();
  });

  it("blocks minItems and exclusive numeric violations before creating a connection", async () => {
    api.getManifest.mockResolvedValue({
      ...manifest,
      configSchema: {
        type: "object",
        properties: {
          tags: { type: "array", title: "Tags", items: { type: "string" }, minItems: 1 },
          ratio: { type: "number", title: "Ratio", exclusiveMinimum: 1, exclusiveMaximum: 2 },
        },
        required: ["tags", "ratio"],
      },
    });
    renderWithClient();
    await selectConnector();
    const ratio = await screen.findByLabelText("Ratio") as HTMLInputElement;
    expect(ratio.hasAttribute("min")).toBe(false);
    expect(ratio.hasAttribute("max")).toBe(false);
    fireEvent.change(ratio, { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("Slug"), { target: { value: "one" } });
    fireEvent.change(screen.getByLabelText("Display name"), { target: { value: "One" } });

    const submit = screen.getByRole("button", { name: "Create personal connection" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.submit(submit.closest("form")!);

    expect((await screen.findAllByText(/minItems 1/)).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/exclusiveMinimum 1/).length).toBeGreaterThan(0);
    expect(api.createConnection).not.toHaveBeenCalled();
  });

  it("does not report success when ICUHUB returns pending approval", async () => {
    api.createConnection.mockRejectedValue(new IcuHubDirectError("approval_required", 202));
    renderWithClient();
    await selectManifest();
    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: "https://vendor.example.test" } });
    fireEvent.change(screen.getByLabelText("Nested endpoint"), { target: { value: "/v2" } });
    fireEvent.change(screen.getByLabelText("Slug"), { target: { value: "one" } });
    fireEvent.change(screen.getByLabelText("Display name"), { target: { value: "One" } });
    fireEvent.change(screen.getByLabelText("Credential"), { target: { value: "secret" } });
    fireEvent.submit(screen.getByRole("button", { name: "Create personal connection" }).closest("form")!);

    expect((await screen.findByRole("alert")).textContent).toContain("requires approval");
    expect(screen.queryByText(/Connection .* created/)).toBeNull();
  });

  it("validates connectivity after creation and never starts consent for an unhealthy connection", async () => {
    api.createConnection.mockResolvedValue({
      id: "c1", kind: "generic", slug: "one", displayName: "One", status: "active",
      allowedOperations: ["read_items"], manifestVersion: "1.0.0", healthStatus: null,
      lastHealthAt: null, enrollmentStatus: null, configuredSecrets: ["credential"], lastSyncedAt: null,
    });
    api.checkHealth.mockResolvedValue({ status: "unhealthy", vendorVersion: null });
    renderWithClient();
    await selectManifest();
    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: "https://vendor.example.test" } });
    fireEvent.change(screen.getByLabelText("Nested endpoint"), { target: { value: "/v2" } });
    fireEvent.change(screen.getByLabelText("Slug"), { target: { value: "one" } });
    fireEvent.change(screen.getByLabelText("Display name"), { target: { value: "One" } });
    fireEvent.change(screen.getByLabelText("Credential"), { target: { value: "secret" } });
    fireEvent.submit(screen.getByRole("button", { name: "Create personal connection" }).closest("form")!);

    expect((await screen.findByRole("alert")).textContent).toContain("was created, but connectivity validation returned unhealthy");
    expect(api.checkHealth).toHaveBeenCalledWith("c1", expect.anything());
    expect(api.startLink).not.toHaveBeenCalled();
  });

  it("partitions every query key by user and removes cached data on unmount", async () => {
    const { client, unmount } = renderWithClient("alice");
    await waitFor(() => expect(client.getQueryData(icuHubKeys("alice").account)).toEqual(activeAccount));
    expect(icuHubKeys("alice").account).not.toEqual(icuHubKeys("bob").account);
    expect(client.getQueryData(icuHubKeys("bob").account)).toBeUndefined();

    unmount();
    expect(client.getQueryData(icuHubKeys("alice").account)).toBeUndefined();
  });

  it("cancels the old team cache and clears secret forms on a same-user team switch", async () => {
    const client = createQueryClient();
    const view = render(
      <QueryClientProvider client={client}><IcuHubConnectors userId="alice" teamId="team-a" /></QueryClientProvider>,
    );
    await waitFor(() => expect(client.getQueryData(icuHubKeys("alice", "team-a").account)).toEqual(activeAccount));
    await selectManifest();
    fireEvent.change(screen.getByLabelText("Credential"), { target: { value: "team-a-secret" } });
    fireEvent.change(screen.getByLabelText("Slug"), { target: { value: "team-a-slug" } });

    view.rerender(
      <QueryClientProvider client={client}><IcuHubConnectors userId="alice" teamId="team-b" /></QueryClientProvider>,
    );

    expect(client.getQueryData(icuHubKeys("alice", "team-a").account)).toBeUndefined();
    expect(icuHubKeys("alice", "team-a").account).not.toEqual(icuHubKeys("alice", "team-b").account);
    await waitFor(() => expect(client.getQueryData(icuHubKeys("alice", "team-b").account)).toEqual(activeAccount));
    expect(screen.queryByDisplayValue("team-a-secret")).toBeNull();
    expect(screen.queryByDisplayValue("team-a-slug")).toBeNull();
    expect(screen.queryByLabelText("Credential")).toBeNull();

    await selectManifest();
    expect((screen.getByLabelText("Credential") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("Slug") as HTMLInputElement).value).toBe("");
  });

  it("deletes a selected connection through the real management action", async () => {
    api.listConnections.mockResolvedValue([{
      id: "c1", kind: "generic", slug: "one", displayName: "One", status: "active",
      allowedOperations: ["read_items"], manifestVersion: "1.0.0", healthStatus: null,
      lastHealthAt: null, enrollmentStatus: null, configuredSecrets: ["credential"], lastSyncedAt: null,
    }]);
    renderWithClient();
    fireEvent.click(await screen.findByRole("button", { name: "Manage" }));
    await screen.findByLabelText("Base URL");

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));

    await waitFor(() => expect(api.deleteConnection).toHaveBeenCalledWith("c1", expect.anything()));
    expect(await screen.findByText("Connection deleted.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Confirm delete" })).toBeNull();
  });

  it("resynchronizes the real account after upstream grant revocation", async () => {
    api.listConnections.mockResolvedValue([{
      id: "c1", kind: "generic", slug: "one", displayName: "One", status: "active",
      allowedOperations: ["read_items"], manifestVersion: "1.0.0", healthStatus: null,
      lastHealthAt: null, enrollmentStatus: null, configuredSecrets: ["credential"], lastSyncedAt: null,
    }]);
    api.rotateSecret.mockRejectedValue(new IcuHubDirectError("grant_revoked", 403));
    api.resync.mockResolvedValue({ ...activeAccount, status: "revoked", grantId: null, grantGeneration: null });
    const { client } = renderWithClient();
    fireEvent.click(await screen.findByRole("button", { name: "Manage" }));
    const rotation = await screen.findByLabelText("credential");
    fireEvent.change(rotation, { target: { value: "replacement-secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Rotate credential" }));

    await waitFor(() => expect(api.resync).toHaveBeenCalledOnce());
    await waitFor(() => expect(client.getQueryData<IcuHubAccount>(icuHubKeys("user-1").account)?.status).toBe("revoked"));
    expect(api.fetchAccount).toHaveBeenCalledOnce();
    expect((rotation as HTMLInputElement).value).toBe("");
    expect(screen.queryByRole("button", { name: "Rotate credential" })).toBeNull();
  });

  it("shows vendor OAuth only when enrollment metadata explicitly supports it", async () => {
    api.listConnections.mockResolvedValue([{
      id: "c1", kind: "generic", slug: "one", displayName: "One", status: "active",
      allowedOperations: ["read_items"], manifestVersion: "1.0.0", healthStatus: null,
      lastHealthAt: null, enrollmentStatus: null, configuredSecrets: ["credential"], lastSyncedAt: null,
    }]);
    api.startOauth.mockResolvedValue("https://vendor.example.test/authorize");
    renderWithClient();
    fireEvent.click(await screen.findByRole("button", { name: "Manage" }));
    await screen.findByLabelText("Base URL");
    expect(screen.queryByRole("button", { name: "Authorize with vendor" })).toBeNull();

    cleanup();
    api.getManifest.mockResolvedValue({
      ...manifest,
      enrollment: { oauth: { supported: true, scopes: ["read"] } },
    });
    renderWithClient();
    fireEvent.click(await screen.findByRole("button", { name: "Manage" }));
    expect(await screen.findByRole("button", { name: "Authorize with vendor" })).toBeTruthy();
  });
});
