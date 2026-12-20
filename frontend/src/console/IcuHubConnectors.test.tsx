// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { IcuHubDirectError } from "../api/icuhub";
import type { ConnectorManifest, IcuHubAccount, IcuHubCredential, JsonSchema } from "../api/icuhub";
import IcuHubConnectors, { icuHubKeys } from "./IcuHubConnectors";

const api = vi.hoisted(() => ({
  fetchAccount: vi.fn(),
  listConnectors: vi.fn(),
  listConnections: vi.fn(),
  listCredentials: vi.fn(),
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
  listCredentials: api.listCredentials,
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

const savedCredential: IcuHubCredential = {
  id: "credential-id-1",
  name: "Primary vendor token",
  fieldName: "credential",
  connectionId: "source-connection-id",
  connectionName: "Source GitLab",
  connectionKind: "generic",
  createdAt: "2026-12-01T10:00:00Z",
  rotatedAt: null,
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

const realSecretRef: JsonSchema = {
  title: "SecretRef",
  description: "An opaque credential-broker reference, never secret material.",
  type: "object",
  writeOnly: true,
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
      SecretRef: realSecretRef,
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

const conditionalSecretManifest: ConnectorManifest = {
  ...manifest,
  configSchema: {
    $defs: { SecretRef: realSecretRef },
    type: "object",
    properties: {
      auth_method: {
        type: "string",
        title: "Authentication method",
        enum: ["basic", "bearer", "oauth2_3lo"],
        default: "basic",
      },
      api_token: {
        anyOf: [{ $ref: "#/$defs/SecretRef" }, { type: "null" }],
        description: "The API token used for Jira basic authentication.",
        "x-required-when": { field: "auth_method", equals: "basic" },
      },
      access_token: {
        anyOf: [{ $ref: "#/$defs/SecretRef" }, { type: "null" }],
        "x-required-when": { field: "auth_method", equals: "bearer" },
      },
      client_secret: {
        anyOf: [{ $ref: "#/$defs/SecretRef" }, { type: "null" }],
        "x-required-when": { field: "auth_method", equals: "oauth2_3lo" },
      },
    },
  },
};

const jiraCloudManifest: ConnectorManifest = {
  ...conditionalSecretManifest,
  kind: "jira/cloud",
  displayName: "Jira Cloud",
};

function createQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function renderWithClient(userId = "user-1") {
  const client = createQueryClient();
  return { client, ...render(<QueryClientProvider client={client}><IcuHubConnectors userId={userId} /></QueryClientProvider>) };
}

async function selectConnector() {
  fireEvent.click(await screen.findByRole("button", { name: "Select Generic" }));
}

async function advanceToConfiguration() {
  await selectConnector();
  await screen.findByLabelText("Slug");
  fillConnectionIdentity();
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  await screen.findByText("step 2 of 3 · Configure the product");
}

async function selectManifest() {
  await advanceToConfiguration();
  await screen.findByLabelText("Base URL");
}

async function selectConditionalManifest() {
  await advanceToConfiguration();
  await screen.findByLabelText("API token");
}

function fillConnectionIdentity() {
  const slugInput = screen.queryByLabelText("Slug");
  const nameInput = screen.queryByLabelText("Display name");
  if (slugInput) fireEvent.change(slugInput, { target: { value: "one" } });
  if (nameInput) fireEvent.change(nameInput, { target: { value: "One" } });
}

function secretField(label: string): HTMLElement {
  return screen.getByRole("group", { name: `${label} credential` });
}

function openSavedCredential(label = "Credential"): void {
  fireEvent.click(within(secretField(label)).getByRole("combobox", { name: "Saved credential" }));
}

function activateOption(option: HTMLElement): void {
  fireEvent.pointerDown(option, { pointerType: "mouse", button: 0 });
  fireEvent.click(option, { detail: 1 });
}

async function chooseSavedCredential(label: string, optionName: string): Promise<void> {
  openSavedCredential(label);
  activateOption(await screen.findByRole("option", { name: optionName }));
}

function fillConnectionDetails() {
  fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: "https://vendor.example.test" } });
  fireEvent.change(screen.getByLabelText("Nested endpoint"), { target: { value: "/v2" } });
  fillConnectionIdentity();
}

function submitConnectionForm() {
  const next = screen.queryByRole("button", { name: "Next" }) as HTMLButtonElement | null;
  if (next && !next.disabled) fireEvent.click(next);
  fireEvent.submit(screen.getByRole("form", { name: /^Create .+ connection$/ }));
}

beforeEach(() => {
  for (const mock of Object.values(api)) mock.mockReset();
  api.fetchAccount.mockResolvedValue(activeAccount);
  api.listConnectors.mockResolvedValue([{ kind: "generic", capabilities: [], operations: {}, actions: {} }]);
  api.listConnections.mockResolvedValue([]);
  api.listCredentials.mockResolvedValue([]);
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
    expect(api.listCredentials).not.toHaveBeenCalled();
    expect(api.startLink).not.toHaveBeenCalled();
    expect(screen.queryByRole("heading", { name: "Sign in to authorize the connection" })).toBeNull();

    await selectManifest();

    expect(api.getManifest).toHaveBeenCalledWith("generic", activeAccount.serviceUrl, expect.anything());
    expect(screen.getByText(/This manifest remains read-only/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    const submit = screen.getByRole("button", { name: "Create personal connection" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    expect(screen.getByText(/connect or reauthorize the account before creating a connection/)).toBeTruthy();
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

    expect(await screen.findByRole("button", { name: "Select Generic" })).toBeTruthy();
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
    fillConnectionIdentity();
    const secret = screen.getByLabelText("Credential") as HTMLInputElement;
    expect(secret.value).toBe("");
    expect(secret.autocomplete).toBe("new-password");
    fireEvent.change(secret, { target: { value: "vendor-secret" } });
    const secretName = screen.getByLabelText("Secret name") as HTMLInputElement;
    fireEvent.change(secretName, { target: { value: "Friendly vendor token" } });
    submitConnectionForm();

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
    expect(input.secretNames).toEqual({ credential: "Friendly vendor token" });
    expect(input.credentialIds).toEqual({});
    expect(input.allowedOperations).toEqual(["read_items"]);
    await waitFor(() => expect(api.checkHealth).toHaveBeenCalledWith("c1", expect.anything()));
    await waitFor(() => expect(api.startLink).toHaveBeenCalledOnce());
    expect(api.startLink.mock.calls[0][0]).toBe("full");
    expect(await screen.findByText(/created and connectivity validated \(healthy\)/)).toBeTruthy();
    expect(JSON.stringify(api.startLink.mock.calls)).not.toContain("vendor-secret");
    await waitFor(() => expect(secret.value).toBe(""));
    expect(secretName.value).toBe("");
    await waitFor(() => expect(api.listCredentials).toHaveBeenCalledTimes(2));
    expect(JSON.stringify(client.getQueryCache().getAll())).not.toContain("vendor-secret");
    expect(localStorage.getItem("credential")).toBeNull();
  });

  it("offers human saved-secret entries and submits only the existing selection", async () => {
    api.listCredentials.mockResolvedValue([
      savedCredential,
      { ...savedCredential, id: "other-credential-id", name: "Other field", fieldName: "other_field" },
    ]);
    api.createConnection.mockResolvedValue({
      id: "c1", kind: "generic", slug: "one", displayName: "One", status: "active",
      allowedOperations: ["read_items"], manifestVersion: "1.0.0", healthStatus: null,
      lastHealthAt: null, enrollmentStatus: null, configuredSecrets: ["credential"], lastSyncedAt: null,
    });
    renderWithClient();
    await selectManifest();

    openSavedCredential();
    expect(screen.getByRole("option", { name: "Create new secret" })).toBeTruthy();
    expect(await screen.findByRole("option", {
      name: "Primary vendor token · Source GitLab",
    })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /Other field/ })).toBeNull();
    expect(document.body.textContent).not.toContain(savedCredential.id);
    expect(document.body.textContent).not.toContain(savedCredential.connectionId);
    expect(screen.queryByLabelText(/store id|secret ref|credential id/i)).toBeNull();

    activateOption(screen.getByRole("option", { name: "Primary vendor token · Source GitLab" }));
    expect(screen.queryByLabelText("Credential")).toBeNull();
    expect(screen.queryByLabelText("Secret name")).toBeNull();
    fillConnectionDetails();
    submitConnectionForm();

    await waitFor(() => expect(api.createConnection).toHaveBeenCalledOnce());
    const input = api.createConnection.mock.calls[0][0];
    expect(input.credentialIds).toEqual({ credential: savedCredential.id });
    expect(input.secrets).toEqual({});
    expect(input.secretNames).toEqual({});
  });

  it("requires either a named new value or an existing selection for required secrets", async () => {
    renderWithClient();
    await selectManifest();
    fillConnectionDetails();

    submitConnectionForm();
    expect(await screen.findByText("Credential: choose a saved credential or enter a new secret.")).toBeTruthy();
    expect(api.createConnection).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Credential"), { target: { value: "new-secret" } });
    submitConnectionForm();
    expect(await screen.findByText("Credential: enter a name for the new secret.")).toBeTruthy();
    expect(api.createConnection).not.toHaveBeenCalled();
  });

  it("uses human labels without descriptions, raw fields, or condition internals", async () => {
    api.getManifest.mockResolvedValue(conditionalSecretManifest);
    renderWithClient();
    await selectConditionalManifest();

    expect(screen.getByRole("button", { name: "Add Authentication method" })).toBeTruthy();
    expect((screen.getByLabelText("API token") as HTMLInputElement).required).toBe(true);
    for (const [, label] of [
      ["api_token", "API token"],
      ["access_token", "Access token"],
      ["client_secret", "Client secret"],
    ] as const) {
      const group = secretField(label);
      expect(within(group).getByLabelText(label)).toBeTruthy();
      expect(within(group).getByLabelText("Saved credential")).toBeTruthy();
      expect(within(group).getByLabelText("Secret name")).toBeTruthy();
      expect(within(group).getByText("Required for the selected authentication method.")).toBeTruthy();
      expect(group.textContent).not.toMatch(/SecretRef|ref|broker|api_token|access_token|client_secret|auth_method|basic|bearer|oauth2_3lo/i);
    }
    expect(screen.getByText("Personal connections").parentElement?.textContent).not.toMatch(/grant reference/i);
    expect(document.body.textContent).not.toContain("An opaque credential-broker reference, never secret material.");
    expect(document.body.textContent).not.toContain("The API token used for Jira basic authentication.");
  });

  it("blocks a blank real Jira basic API token with a human error", async () => {
    api.listConnectors.mockResolvedValue([{ kind: "jira/cloud", capabilities: [], operations: {}, actions: {} }]);
    api.getManifest.mockResolvedValue(jiraCloudManifest);
    renderWithClient();
    fireEvent.click(await screen.findByRole("button", { name: "Select Jira Cloud" }));
    await screen.findByLabelText("Slug");
    fillConnectionIdentity();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    const secret = await screen.findByLabelText("API token") as HTMLInputElement;

    expect(screen.getByRole("button", { name: "Add Authentication method" })).toBeTruthy();
    expect(secret.required).toBe(true);
    fillConnectionIdentity();
    submitConnectionForm();

    const error = await screen.findByText("API token: choose a saved credential or enter a new secret.");
    expect(error.textContent).not.toMatch(/api_token|auth_method|basic|SecretRef|broker/i);
    expect(secretField("API token").textContent).not.toContain("The API token used for Jira basic authentication.");
    expect(api.createConnection).not.toHaveBeenCalled();
  });

  it.each([
    { method: "basic", field: "api_token", label: "API token", optionalLabels: ["Access token", "Client secret"] },
    { method: "bearer", field: "access_token", label: "Access token", optionalLabels: ["API token", "Client secret"] },
    { method: "oauth2_3lo", field: "client_secret", label: "Client secret", optionalLabels: ["API token", "Access token"] },
  ])("requires $field for $method and leaves nonmatching secrets optional", async ({
    method,
    field,
    label,
    optionalLabels,
  }) => {
    api.getManifest.mockResolvedValue(conditionalSecretManifest);
    api.createConnection.mockResolvedValue({
      id: "c1", kind: "generic", slug: "one", displayName: "One", status: "active",
      allowedOperations: ["read_items"], manifestVersion: "1.0.0", healthStatus: null,
      lastHealthAt: null, enrollmentStatus: null, configuredSecrets: [field], lastSyncedAt: null,
    });
    renderWithClient();
    await selectConditionalManifest();
    if (method !== "basic") {
      fireEvent.click(screen.getByRole("button", { name: "Add Authentication method" }));
      fireEvent.click(screen.getByRole("radio", { name: method }));
    }

    const group = secretField(label);
    const secret = within(group).getByLabelText(label) as HTMLInputElement;
    const secretName = within(group).getByLabelText("Secret name") as HTMLInputElement;
    expect(secret.required).toBe(true);
    expect(secretName.required).toBe(true);
    for (const optionalLabel of optionalLabels) {
      const optionalGroup = secretField(optionalLabel);
      expect((within(optionalGroup).getByLabelText(optionalLabel) as HTMLInputElement).required).toBe(false);
      expect((within(optionalGroup).getByLabelText("Secret name") as HTMLInputElement).required).toBe(false);
    }
    fillConnectionIdentity();
    submitConnectionForm();
    expect(await screen.findByText(`${label}: choose a saved credential or enter a new secret.`)).toBeTruthy();
    expect(api.createConnection).not.toHaveBeenCalled();

    fireEvent.change(secret, { target: { value: `${field}-raw` } });
    fireEvent.change(secretName, { target: { value: `${label} friendly` } });
    submitConnectionForm();

    await waitFor(() => expect(api.createConnection).toHaveBeenCalledOnce());
    const input = api.createConnection.mock.calls[0][0];
    expect(input.config).toEqual(method === "basic" ? {} : { auth_method: method });
    expect(input.secrets).toEqual({ [field]: `${field}-raw` });
    expect(input.secretNames).toEqual({ [field]: `${label} friendly` });
    expect(input.credentialIds).toEqual({});
  });

  it("accepts an existing credential for a conditionally required secret", async () => {
    const existing = {
      ...savedCredential,
      id: "basic-credential-id",
      name: "Existing API token",
      fieldName: "api_token",
    };
    api.getManifest.mockResolvedValue(conditionalSecretManifest);
    api.listCredentials.mockResolvedValue([existing]);
    api.createConnection.mockResolvedValue({
      id: "c1", kind: "generic", slug: "one", displayName: "One", status: "active",
      allowedOperations: ["read_items"], manifestVersion: "1.0.0", healthStatus: null,
      lastHealthAt: null, enrollmentStatus: null, configuredSecrets: ["api_token"], lastSyncedAt: null,
    });
    renderWithClient();
    await selectConditionalManifest();

    const group = secretField("API token");
    expect((within(group).getByLabelText("API token") as HTMLInputElement).required).toBe(true);
    await chooseSavedCredential("API token", "Existing API token · Source GitLab");
    expect(within(group).queryByLabelText("API token")).toBeNull();
    expect(within(group).queryByLabelText("Secret name")).toBeNull();
    fillConnectionIdentity();
    submitConnectionForm();

    await waitFor(() => expect(api.createConnection).toHaveBeenCalledOnce());
    expect(api.createConnection.mock.calls[0][0].credentialIds).toEqual({ api_token: existing.id });
    expect(api.createConnection.mock.calls[0][0].secrets).toEqual({});
    expect(api.createConnection.mock.calls[0][0].secretNames).toEqual({});
  });

  it("keeps named inline creation available while the saved catalog loads", async () => {
    api.listCredentials.mockReturnValue(new Promise(() => {}));
    api.createConnection.mockRejectedValue(new IcuHubDirectError("unavailable", 503));
    renderWithClient();
    await selectManifest();
    fillConnectionDetails();

    expect(screen.getByText("Loading saved secrets…")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Credential"), { target: { value: "loading-secret" } });
    fireEvent.change(screen.getByLabelText("Secret name"), { target: { value: "Loading token" } });
    submitConnectionForm();

    await waitFor(() => expect(api.createConnection).toHaveBeenCalledOnce());
    expect(api.createConnection.mock.calls[0][0].secrets).toEqual({ credential: "loading-secret" });
    expect(api.createConnection.mock.calls[0][0].secretNames).toEqual({ credential: "Loading token" });
    expect(api.createConnection.mock.calls[0][0].credentialIds).toEqual({});
  });

  it("shows an empty catalog without removing the create-new choice", async () => {
    renderWithClient();
    await selectManifest();

    expect(await screen.findByText("No saved secrets are available. You can create new secrets below.")).toBeTruthy();
    openSavedCredential();
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Create new secret"]);
    activateOption(screen.getByRole("option", { name: "Create new secret" }));
    expect(screen.getByLabelText("Credential")).toBeTruthy();
    expect(screen.getByLabelText("Secret name")).toBeTruthy();
  });

  it("retries a failed catalog without disabling inline secret inputs", async () => {
    api.listCredentials
      .mockRejectedValueOnce(new Error("catalog unavailable"))
      .mockResolvedValueOnce([savedCredential]);
    renderWithClient();
    await selectManifest();

    expect(await screen.findByText("Saved secrets could not be loaded. You can still create new secrets.")).toBeTruthy();
    expect((screen.getByLabelText("Credential") as HTMLInputElement).disabled).toBe(false);
    expect((screen.getByLabelText("Secret name") as HTMLInputElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Retry saved secrets" }));

    openSavedCredential();
    expect(await screen.findByRole("option", {
      name: "Primary vendor token · Source GitLab",
    })).toBeTruthy();
    expect(api.listCredentials).toHaveBeenCalledTimes(2);
    activateOption(screen.getByRole("option", { name: "Create new secret" }));
    expect(screen.getByRole("combobox", { name: "Saved credential" }).textContent).toContain("Create new secret");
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
    await advanceToConfiguration();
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
    await advanceToConfiguration();
    const ratio = await screen.findByLabelText("Ratio") as HTMLInputElement;
    expect(ratio.hasAttribute("min")).toBe(false);
    expect(ratio.hasAttribute("max")).toBe(false);
    fireEvent.change(ratio, { target: { value: "1" } });

    const next = screen.getByRole("button", { name: "Next" }) as HTMLButtonElement;
    expect(next.disabled).toBe(true);
    expect(screen.getByText("Tags: must contain at least 1 item; add 1 more.")).toBeTruthy();
    expect(screen.getByText("Ratio: must be greater than 1.")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/minItems|exclusiveMinimum|exclusiveMaximum/);
    submitConnectionForm();
    expect(api.createConnection).not.toHaveBeenCalled();
  });

  it("does not report success when ICUHUB returns pending approval", async () => {
    api.createConnection.mockRejectedValue(new IcuHubDirectError("approval_required", 202));
    renderWithClient();
    await selectManifest();
    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: "https://vendor.example.test" } });
    fireEvent.change(screen.getByLabelText("Nested endpoint"), { target: { value: "/v2" } });
    fillConnectionIdentity();
    fireEvent.change(screen.getByLabelText("Credential"), { target: { value: "secret" } });
    fireEvent.change(screen.getByLabelText("Secret name"), { target: { value: "Friendly credential" } });
    submitConnectionForm();

    expect((await screen.findByRole("alert")).textContent).toContain("requires approval");
    expect((screen.getByLabelText("Credential") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("Secret name") as HTMLInputElement).value).toBe("");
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
    fillConnectionIdentity();
    fireEvent.change(screen.getByLabelText("Credential"), { target: { value: "secret" } });
    fireEvent.change(screen.getByLabelText("Secret name"), { target: { value: "Friendly credential" } });
    submitConnectionForm();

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
    api.listCredentials.mockResolvedValue([savedCredential]);
    const client = createQueryClient();
    const view = render(
      <QueryClientProvider client={client}><IcuHubConnectors userId="alice" teamId="team-a" /></QueryClientProvider>,
    );
    await waitFor(() => expect(client.getQueryData(icuHubKeys("alice", "team-a").account)).toEqual(activeAccount));
    await selectManifest();
    const teamASecret = screen.getByLabelText("Credential") as HTMLInputElement;
    const teamASecretName = screen.getByLabelText("Secret name") as HTMLInputElement;
    fireEvent.change(teamASecret, { target: { value: "team-a-secret" } });
    fireEvent.change(teamASecretName, { target: { value: "Team A token" } });
    await chooseSavedCredential("Credential", "Primary vendor token · Source GitLab");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.change(screen.getByLabelText("Slug"), { target: { value: "team-a-slug" } });
    expect(teamASecret.value).toBe("");
    expect(teamASecretName.value).toBe("");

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
    openSavedCredential();
    await screen.findByRole("option", { name: "Primary vendor token · Source GitLab" });
    activateOption(screen.getByRole("option", { name: "Create new secret" }));
    expect(screen.getByRole("combobox", { name: "Saved credential" }).textContent).toContain("Create new secret");
    expect((screen.getByLabelText("Credential") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("Secret name") as HTMLInputElement).value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect((screen.getByLabelText("Slug") as HTMLInputElement).value).toBe("one");
  });

  it("deletes a selected connection through the real management action", async () => {
    api.listConnections.mockResolvedValue([{
      id: "c1", kind: "generic", slug: "one", displayName: "One", status: "active",
      allowedOperations: ["read_items"], manifestVersion: "1.0.0", healthStatus: null,
      lastHealthAt: null, enrollmentStatus: null, configuredSecrets: ["credential"], lastSyncedAt: null,
    }]);
    renderWithClient();
    fireEvent.click(await screen.findByRole("button", { name: "Manage" }));
    await screen.findByLabelText("Slug");

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));

    await waitFor(() => expect(api.deleteConnection).toHaveBeenCalledWith("c1", expect.anything()));
    expect(await screen.findByText("Connection deleted.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Confirm delete" })).toBeNull();
  });

  it("rotates a raw value with a human label and refreshes credential metadata", async () => {
    api.listConnections.mockResolvedValue([{
      id: "c1", kind: "generic", slug: "one", displayName: "One", status: "active",
      allowedOperations: ["read_items"], manifestVersion: "1.0.0", healthStatus: null,
      lastHealthAt: null, enrollmentStatus: null, configuredSecrets: ["credential"], lastSyncedAt: null,
    }]);
    api.rotateSecret.mockResolvedValue(undefined);
    renderWithClient();
    fireEvent.click(await screen.findByRole("button", { name: "Manage" }));

    const rotation = await screen.findByLabelText("New Credential value") as HTMLInputElement;
    expect(rotation.type).toBe("password");
    expect(screen.queryByLabelText(/rotation.*ref|rotation.*store/i)).toBeNull();
    fireEvent.change(rotation, { target: { value: "replacement-secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Rotate Credential" }));

    await waitFor(() => expect(api.rotateSecret).toHaveBeenCalledWith("c1", "credential", "replacement-secret", expect.anything()));
    await waitFor(() => expect(api.listCredentials).toHaveBeenCalledTimes(2));
    expect(rotation.value).toBe("");
    expect(await screen.findByText("Credential rotated. The value was not retained.")).toBeTruthy();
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
    const rotation = await screen.findByLabelText("New Credential value");
    fireEvent.change(rotation, { target: { value: "replacement-secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Rotate Credential" }));

    await waitFor(() => expect(api.resync).toHaveBeenCalledOnce());
    await waitFor(() => expect(client.getQueryData<IcuHubAccount>(icuHubKeys("user-1").account)?.status).toBe("revoked"));
    expect(api.fetchAccount).toHaveBeenCalledOnce();
    expect((rotation as HTMLInputElement).value).toBe("");
    expect(screen.queryByRole("button", { name: "Rotate Credential" })).toBeNull();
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
    await screen.findByLabelText("Slug");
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

  it("navigates with Back and cancels without retaining the product draft", async () => {
    renderWithClient();
    await selectConnector();
    await screen.findByLabelText("Slug");
    const next = screen.getByRole("button", { name: "Next" }) as HTMLButtonElement;
    expect(next.disabled).toBe(true);
    expect(screen.getByText("2 fields need attention")).toBeTruthy();
    expect(screen.getByText("Slug: is required.")).toBeTruthy();
    expect(screen.getAllByText("(required)").length).toBeGreaterThan(0);

    fillConnectionIdentity();
    expect(next.disabled).toBe(false);
    fireEvent.click(next);
    const url = await screen.findByLabelText("Base URL") as HTMLInputElement;
    fireEvent.change(url, { target: { value: "https://vendor.example.test" } });
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect((screen.getByLabelText("Slug") as HTMLInputElement).value).toBe("one");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect((screen.getByLabelText("Base URL") as HTMLInputElement).value).toBe("https://vendor.example.test");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("form", { name: /^Create .+ connection$/ })).toBeNull();
    await selectConnector();
    expect((await screen.findByLabelText("Slug") as HTMLInputElement).value).toBe("");
  });

  it("validates URLs inline and gives operation choices 24-pixel controls", async () => {
    renderWithClient();
    await selectManifest();
    const url = screen.getByLabelText("Base URL");
    fireEvent.change(url, { target: { value: "vendor.example.test" } });
    expect(screen.getByText("Base URL: must be a valid URL beginning with http:// or https://.")).toBeTruthy();
    expect(url.getAttribute("aria-invalid")).toBe("true");
    expect((screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(url, { target: { value: "https://vendor.example.test" } });
    fireEvent.change(screen.getByLabelText("Nested endpoint"), { target: { value: "/v2" } });
    fireEvent.change(screen.getByLabelText("Credential"), { target: { value: "secret" } });
    fireEvent.change(screen.getByLabelText("Secret name"), { target: { value: "Friendly credential" } });
    const next = screen.getByRole("button", { name: "Next" }) as HTMLButtonElement;
    expect(next.disabled).toBe(false);
    fireEvent.click(next);

    const operation = screen.getByRole("checkbox", { name: "read_items (read)" });
    expect(operation.className).toMatch(/size-6/);
    expect(operation.className).toMatch(/min-h-6/);
    expect(operation.className).toMatch(/min-w-6/);
    operation.focus();
    expect(document.activeElement).toBe(operation);
    expect((screen.getByRole("button", { name: "Create personal connection" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("isolates Fortify and Archer drafts and renders only product-correct help", async () => {
    const fortifyManifest: ConnectorManifest = {
      ...manifest,
      kind: "fortify_ssc",
      displayName: "Fortify SSC",
      description: "Fortify Software Security Center",
      configSchema: {
        type: "object",
        properties: {
          base_url: {
            type: "string",
            title: "Fortify SSC URL",
            description: "Fortify SSC address, for example https://fortify.example.test/ssc.",
          },
        },
        required: ["base_url"],
      },
    };
    const archerManifest: ConnectorManifest = {
      ...manifest,
      kind: "archer",
      displayName: "Archer",
      description: "Archer GRC",
      configSchema: {
        type: "object",
        properties: {
          base_url: {
            type: "string",
            title: "Archer URL",
            description: "Archer instance address, for example https://archer.example.test.",
          },
        },
        required: ["base_url"],
      },
    };
    api.listConnectors.mockResolvedValue([
      { kind: "fortify_ssc", displayName: "Fortify SSC", description: "Fortify Software Security Center", capabilities: [], operations: {}, actions: {} },
      { kind: "archer", displayName: "Archer", description: "Archer GRC", capabilities: [], operations: {}, actions: {} },
    ]);
    api.getManifest.mockImplementation(async (kind: string) => kind === "fortify_ssc" ? fortifyManifest : archerManifest);
    renderWithClient();

    fireEvent.click(await screen.findByRole("button", { name: "Select Fortify SSC" }));
    await screen.findByLabelText("Slug");
    fireEvent.change(screen.getByLabelText("Slug"), { target: { value: "fortify-draft" } });
    fireEvent.change(screen.getByLabelText("Display name"), { target: { value: "Fortify draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    const fortifyUrl = await screen.findByLabelText("Fortify SSC URL") as HTMLInputElement;
    fireEvent.change(fortifyUrl, { target: { value: "https://fortify.example.test/ssc" } });
    expect(screen.getByText(/Fortify SSC address, for example/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Select Archer" }));
    expect((await screen.findByLabelText("Slug") as HTMLInputElement).value).toBe("");
    fillConnectionIdentity();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    const archerUrl = await screen.findByLabelText("Archer URL") as HTMLInputElement;
    expect(archerUrl.value).toBe("");
    expect(screen.getByText(/Archer instance address, for example/)).toBeTruthy();
    expect(screen.queryByText(/Fortify SSC address, for example/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Select fortify_ssc" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Select Fortify SSC" }));
    expect((await screen.findByLabelText("Slug") as HTMLInputElement).value).toBe("");
  });
});
