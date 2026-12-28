// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  IcuHubAccountError,
  IcuHubDirectError,
  testIntegration,
  deleteConnection,
  fetchIcuHubAccount,
  fetchIcuHubLoginForm,
  getIcuHubAuthorization,
  getPublicConnectorManifest,
  listConnections,
  listCredentials,
  listPublicConnectors,
  rotateConnectionSecret,
  signInIcuHub,
  signUpIcuHub,
  startIcuHubLink,
  startVendorOauth,
  submitIcuHubConsent,
  updateConnectionOperations,
  verifyIcuHubEmail,
} from "./icuhub";
import { API_BASE, configureApi } from "./client";

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock("./client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  apiFetch,
}));

let currentToken: string | null = null;

function token(value = "icuhub-token") {
  return {
    access_token: value,
    token_type: "Bearer",
    expires_at: new Date(Date.now() + 60_000).toISOString(),
    expires_in: 60,
    service_url: "https://icuhub.example.test",
    scope: "connections:manage",
  };
}

beforeEach(() => {
  apiFetch.mockReset();
  currentToken = null;
  configureApi({ getToken: () => currentToken, renewSession: async () => null });
  vi.stubGlobal("fetch", vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ICUHUB direct transport", () => {
  it("supports explicit bootstrap and defaults to full authorization without credential fields", async () => {
    apiFetch.mockResolvedValue({
      authorization_url: "https://icuhub.example.test/oauth/authorize",
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    });

    await startIcuHubLink("bootstrap");
    await startIcuHubLink();

    expect(apiFetch.mock.calls[0][0]).toBe("/me/integrations/icuhub/link");
    expect(apiFetch.mock.calls[0][1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ authorization_mode: "bootstrap" }),
    });
    expect(apiFetch.mock.calls[1][1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ authorization_mode: "full" }),
    });
  });

  it("loads public catalog metadata without tokens, cookies, or browser-token requests", async () => {
    currentToken = "aila-access-token";
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify([{
        kind: "generic/git",
        display_name: "Generic Git",
        description: "Connect to a Git repository.",
        capabilities: ["Source"],
        operations: { read_repository: "read" },
        actions: {},
        streams: ["repository"],
      }]), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        format_version: 1,
        kind: "generic/git",
        version: "1.0.0",
        display_name: "Generic Git",
        config_schema: { type: "object", properties: {} },
        enrollment: { secret_fields: ["username"] },
        auth: ["BearerToken"],
        scopes: [],
        operations: [],
        actions: [],
      }), { status: 200 }));

    await expect(listPublicConnectors("https://icuhub.example.test/hub/")).resolves.toEqual([{
      kind: "generic/git",
      displayName: "Generic Git",
      description: "Connect to a Git repository.",
      capabilities: ["Source"],
      operations: { read_repository: "read" },
      actions: {},
    }]);
    await expect(getPublicConnectorManifest(
      "generic/git",
      "https://icuhub.example.test/hub/",
    )).resolves.toMatchObject({
      kind: "generic/git",
      displayName: "Generic Git",
      enrollment: { oauth: { supported: false, scopes: [] }, secretFields: ["username"] },
    });

    expect(apiFetch).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0][0])).toBe("https://icuhub.example.test/hub/v1/connectors");
    expect(String(fetchMock.mock.calls[1][0])).toBe("https://icuhub.example.test/hub/v1/connectors/generic%2Fgit/manifest");
    for (const [, init] of fetchMock.mock.calls) {
      expect(init).toMatchObject({
        method: "GET",
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "no-referrer",
        headers: { Accept: "application/json" },
      });
      expect(init?.headers).not.toHaveProperty("Authorization");
    }
  });

  it("rejects invalid public service URLs without token or network fallback", async () => {
    currentToken = "aila-access-token";

    await expect(listPublicConnectors("https://user:secret@icuhub.example.test")).rejects.toThrow("Invalid ICUHUB service URL");
    await expect(getPublicConnectorManifest(
      "generic",
      "https://icuhub.example.test/hub?target=https://other.example.test",
    )).rejects.toThrow("Invalid ICUHUB service URL");

    expect(apiFetch).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("sends a rotation directly to the exact ICUHUB origin without cookies or redirects", async () => {
    apiFetch.mockResolvedValue(token());
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

    await rotateConnectionSecret("connection/1", "api_token", "vendor-secret-value");

    expect(apiFetch).toHaveBeenCalledOnce();
    expect(apiFetch.mock.calls[0][0]).toBe("/me/integrations/icuhub/browser-token");
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("https://icuhub.example.test/v1/connections/connection%2F1/secrets/api_token");
    expect(init).toMatchObject({
      method: "PUT",
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
      body: JSON.stringify({ value: "vendor-secret-value" }),
    });
    expect(init?.headers).toMatchObject({ Authorization: "Bearer icuhub-token" });
    expect(JSON.stringify(init?.headers)).not.toContain("aila");
  });

  it("deletes the exact connection through ICUHUB without a browser fallback", async () => {
    apiFetch.mockResolvedValue(token());
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

    await deleteConnection("connection/1");

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("https://icuhub.example.test/v1/connections/connection%2F1");
    expect(init).toMatchObject({
      method: "DELETE",
      credentials: "omit",
      redirect: "error",
    });
    expect(init?.headers).toMatchObject({ Authorization: "Bearer icuhub-token" });
  });

  it.each(["generic/git", "jira/cloud"])("omits write_enabled for %s connection configs", async (kind) => {
    apiFetch.mockResolvedValue(token());
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValue(new Response(JSON.stringify({
      id: "connection/1",
      kind,
      slug: "one",
      display_name: "One",
      status: "active",
      allowed_operations: ["read_items", "write_items", "newly_deployed_action"],
      configured_secrets: [],
    }), { status: 200 }));

    await expect(updateConnectionOperations("connection/1", [
      "read_items",
      "write_items",
      "newly_deployed_action",
    ])).resolves.toMatchObject({
      id: "connection/1",
      allowedOperations: ["read_items", "write_items", "newly_deployed_action"],
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("https://icuhub.example.test/v1/connections/connection%2F1");
    expect(init).toMatchObject({ method: "PATCH", credentials: "omit", redirect: "error" });
    expect(JSON.parse(String(init?.body))).toEqual({
      allowed_operations: ["read_items", "write_items", "newly_deployed_action"],
    });
    expect(init?.headers).toMatchObject({ Authorization: "Bearer icuhub-token" });
  });

  it("includes write_enabled only for an explicitly enabled Fortify update", async () => {
    apiFetch.mockResolvedValue(token());
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValue(new Response(JSON.stringify({
      id: "fortify-connection",
      kind: "fortify_ssc",
      slug: "fortify",
      display_name: "Fortify SSC",
      status: "active",
      allowed_operations: ["read_items", "write_items"],
      configured_secrets: [],
    }), { status: 200 }));

    await updateConnectionOperations("fortify-connection", ["read_items", "write_items"], true);

    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      allowed_operations: ["read_items", "write_items"],
      write_enabled: true,
    });
  });

  it("obtains a fresh token for every read and never retries a mutation", async () => {
    apiFetch
      .mockResolvedValueOnce({ ...token("first"), scope: "connections:read" })
      .mockResolvedValueOnce({ ...token("second"), scope: "connections:read" });
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockImplementation(async () => new Response("[]", { status: 200 }));

    await listConnections();
    await listConnections();

    expect(apiFetch).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][1]?.headers).toMatchObject({ Authorization: "Bearer first" });
    expect(fetchMock.mock.calls[1][1]?.headers).toMatchObject({ Authorization: "Bearer second" });

    apiFetch.mockResolvedValue(token());
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ code: "unavailable" }), { status: 503 }));
    await expect(testIntegration({
      kind: "generic",
      slug: "one",
      displayName: "One",
      config: {},
      secrets: { credential: "secret" },
      allowedOperations: [],
    })).rejects.toMatchObject({ code: "unavailable" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("parses only human credential catalog metadata without values or store references", async () => {
    apiFetch.mockResolvedValue({ ...token(), scope: "connections:read" });
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValue(new Response(JSON.stringify([{
      id: "credential-id-1",
      name: "Primary vendor token",
      field_name: "credential",
      connection_id: "connection-id-1",
      connection_name: "Source GitLab",
      connection_kind: "generic",
      created_at: "2026-12-01T10:00:00Z",
      rotated_at: null,
      value: "raw-secret-must-not-survive",
      store_ref: "store-reference-must-not-survive",
    }]), { status: 200 }));

    const credentials = await listCredentials();

    expect(credentials).toEqual([{
      id: "credential-id-1",
      name: "Primary vendor token",
      fieldName: "credential",
      connectionId: "connection-id-1",
      connectionName: "Source GitLab",
      connectionKind: "generic",
      createdAt: "2026-12-01T10:00:00Z",
      rotatedAt: null,
    }]);
    expect(JSON.stringify(credentials)).not.toContain("raw-secret-must-not-survive");
    expect(JSON.stringify(credentials)).not.toContain("store-reference-must-not-survive");
    expect(String(fetchMock.mock.calls[0][0])).toBe("https://icuhub.example.test/v1/credentials");
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "GET", credentials: "omit" });
  });

  it("sends inline secrets to the universal test endpoint and parses only safe health metadata", async () => {
    apiFetch.mockResolvedValue(token());
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValue(new Response(JSON.stringify({
      status: "healthy",
      saved: true,
      connection: {
        id: "c1",
        kind: "generic",
        slug: "one",
        display_name: "One",
        status: "active",
        allowed_operations: [],
        configured_secrets: ["credential"],
      },
      health: {
        status: "healthy",
        vendor_version: "1.2.3",
        capabilities: { FindingSource: { status: "healthy" } },
      },
    }), { status: 200 }));

    await expect(testIntegration({
      kind: "generic",
      slug: "one",
      displayName: "One",
      config: { write_enabled: true },
      secrets: { credential: "inline-secret" },
      allowedOperations: [],
    })).resolves.toEqual({
      status: "healthy",
      saved: true,
      connection: expect.objectContaining({ id: "c1", configuredSecrets: ["credential"] }),
      vendorVersion: "1.2.3",
      reasons: [],
    });

    expect(String(fetchMock.mock.calls[0][0])).toBe("https://icuhub.example.test/v1/connections/test");
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body).toEqual({
      kind: "generic",
      slug: "one",
      display_name: "One",
      config: { write_enabled: true },
      secrets: { credential: "inline-secret" },
      egress_class: "vendor_tenant",
      allowed_operations: [],
    });
    expect(body).not.toHaveProperty("secret_names");
    expect(body).not.toHaveProperty("credential_ids");
  });

  it("returns a failed test with no saved connection or authorization claim", async () => {
    apiFetch.mockResolvedValue(token());
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({
      status: "failing",
      saved: false,
      connection: null,
      health: {
        status: "failing",
        capabilities: { FindingSource: { status: "failing", reason: "vendor rejected credentials" } },
      },
    }), { status: 200 }));

    await expect(testIntegration({
      kind: "fortify_fod", slug: "fod", displayName: "FoD", config: {}, secrets: {},
      allowedOperations: [],
    })).resolves.toEqual({
      status: "failing",
      saved: false,
      connection: null,
      vendorVersion: null,
      reasons: ["vendor rejected credentials"],
    });
  });

  it("allowlists connection metadata and discards config or secret response fields", async () => {
    apiFetch.mockResolvedValue({ ...token(), scope: "connections:read" });
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify([{
      id: "c1",
      kind: "generic",
      slug: "one",
      display_name: "One",
      status: "active",
      allowed_operations: ["read"],
      configured_secrets: ["credential"],
      config: { credential: "do-not-cache" },
      secrets: { credential: "do-not-cache" },
    }]), { status: 200 }));

    const connections = await listConnections();
    expect(connections).toHaveLength(1);
    expect(connections[0]).not.toHaveProperty("config");
    expect(connections[0]).not.toHaveProperty("secrets");
    expect(JSON.stringify(connections)).not.toContain("do-not-cache");
  });

  it("treats approval_required as a typed non-success", async () => {
    apiFetch.mockResolvedValue(token());
    vi.mocked(fetch).mockResolvedValue(new Response(
      JSON.stringify({ code: "approval_required", detail: "must-not-be-rendered" }),
      { status: 202 },
    ));

    // A direct mutation with a 202 is not considered successful by the transport.
    const failure = await testIntegration({
      kind: "generic", slug: "one", displayName: "One", config: {}, secrets: {},
      allowedOperations: [],
    }).catch((cause: unknown) => cause);
    expect(failure).toBeInstanceOf(IcuHubDirectError);
    if (!(failure instanceof IcuHubDirectError)) throw failure;
    expect(failure).toMatchObject({ code: "approval_required" });
    expect(failure.message).toContain("nothing was completed");
    expect(failure.message).not.toContain("must-not-be-rendered");
  });

  it("never sends Alice's in-flight secret after Bob replaces the auth session", async () => {
    currentToken = "alice-access-token";
    let resolveToken!: (value: unknown) => void;
    const issued = new Promise<unknown>((resolve) => {
      resolveToken = resolve;
    });
    apiFetch.mockImplementation(() => issued);
    const fetchMock = vi.mocked(fetch);

    const pending = rotateConnectionSecret("alice-connection", "credential", "alice-vendor-secret");
    await vi.waitFor(() => expect(apiFetch).toHaveBeenCalledOnce());
    currentToken = null;
    currentToken = "bob-access-token";
    resolveToken(token("bob-icuhub-token"));

    await expect(pending).rejects.toThrow(/identity changed|operation was cancelled/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("exposes the opaque grant id only as owner account metadata", async () => {
    apiFetch.mockResolvedValue({
      configured: true,
      service_url: "https://icuhub.example.test",
      status: "active",
      grant_id: "grant-opaque-123",
      grant_generation: 7,
      connections: [],
    });

    const account = await fetchIcuHubAccount();
    expect(account.serviceUrl).toBe("https://icuhub.example.test");
    expect(account.grantId).toBe("grant-opaque-123");
    expect(account.grantGeneration).toBe(7);
  });

  it("rejects cleartext remote vendor OAuth but permits loopback development", async () => {
    apiFetch.mockResolvedValue(token());
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      authorization_url: "http://vendor.example.test/authorize",
    }), { status: 200 }));
    await expect(startVendorOauth("c1")).rejects.toThrow("Unsafe vendor authorization URL");

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      authorization_url: "http://127.0.0.1:8765/authorize",
    }), { status: 200 }));
    await expect(startVendorOauth("c1")).resolves.toBe("http://127.0.0.1:8765/authorize");
  });
});

describe("ICUHUB manual account transport", () => {
  const requestId = "6c826780-3f0d-4420-b3cf-46f275f62b15";
  const authorizationUrl = `https://icuhub.example.test/oauth/authorize?response_type=code&state=opaque-state`;
  const capabilities = {
    local_auth: true,
    signup: true,
    recovery: true,
    email_delivery: true,
    enterprise_sso_url: null,
  };

  it("uses exact credentialed JSON GETs without AILA bearer credentials or redirects", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({
        status: "authentication_required",
        request_id: requestId,
        expires_at: "2026-12-15T12:00:00Z",
        capabilities,
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        status: "form",
        request_id: requestId,
        form_csrf: "form-csrf-capability",
        capabilities,
      }), { status: 200 }));

    await expect(getIcuHubAuthorization(authorizationUrl)).resolves.toMatchObject({
      status: "authentication_required",
      requestId,
    });
    await expect(fetchIcuHubLoginForm(authorizationUrl, requestId)).resolves.toMatchObject({
      status: "form",
      requestId,
      formCsrf: "form-csrf-capability",
    });

    expect(String(fetchMock.mock.calls[0][0])).toBe(authorizationUrl);
    expect(String(fetchMock.mock.calls[1][0])).toBe(
      `https://icuhub.example.test/auth/login?request_id=${requestId}`,
    );
    for (const [, init] of fetchMock.mock.calls) {
      expect(init).toMatchObject({
        credentials: "include",
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "no-referrer",
        mode: "cors",
      });
      expect(init?.headers).toMatchObject({ Accept: "application/json" });
      expect(init?.headers).not.toHaveProperty("Authorization");
    }
  });

  it("posts hosted field names as JSON for sign-in, verification, and selected consent", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: "authenticated", request_id: requestId }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: "verified", request_id: requestId }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        status: "approved",
        redirect_uri: `${window.location.origin}/me/integrations/icuhub/callback?code=opaque&state=opaque`,
      }), { status: 200 }));

    await signInIcuHub(authorizationUrl, {
      requestId,
      email: "person@example.test",
      password: "account-password",
      formCsrf: "form-csrf-capability",
    });
    await verifyIcuHubEmail(authorizationUrl, { requestId, token: "email-capability" });
    await submitIcuHubConsent(authorizationUrl, {
      requestId,
      consentToken: "consent-capability",
      csrfToken: "consent-csrf-capability",
      decision: "approve",
      connectionIds: ["connection-1", "connection-2"],
    });

    expect(fetchMock.mock.calls[0][1]?.body).toBe(JSON.stringify({
      request_id: requestId,
      email: "person@example.test",
      password: "account-password",
      form_csrf: "form-csrf-capability",
    }));
    expect(fetchMock.mock.calls[1][1]?.body).toBe(JSON.stringify({
      request_id: requestId,
      token: "email-capability",
    }));
    expect(fetchMock.mock.calls[2][1]?.body).toBe(JSON.stringify({
      request_id: requestId,
      consent_token: "consent-capability",
      csrf_token: "consent-csrf-capability",
      consent: "approve",
      connection_id: ["connection-1", "connection-2"],
    }));
    for (const [, init] of fetchMock.mock.calls) {
      expect(init).toMatchObject({ method: "POST", credentials: "include", redirect: "error" });
      expect(init?.headers).toMatchObject({
        Accept: "application/json",
        "Content-Type": "application/json",
      });
      expect(init?.headers).not.toHaveProperty("Authorization");
    }
  });

  it("parses account_created without inventing verification delivery", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({
      status: "account_created",
      request_id: requestId,
    }), { status: 200 }));

    await expect(signUpIcuHub(authorizationUrl, {
      requestId,
      email: "person@example.test",
      displayName: "Local Person",
      password: "account-password-15",
      formCsrf: "form-csrf-capability",
    })).resolves.toEqual({ status: "account_created", requestId });
  });

  it("accepts enterprise consent without CSRF and omits the JSON field on submission", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({
        status: "consent_required",
        request_id: requestId,
        client_name: "AILA",
        user_name: "Enterprise Person",
        scopes: ["connections:read"],
        authorization_mode: "full",
        connections: [],
        consent_token: "enterprise-consent-capability",
        csrf_token: null,
        expires_at: "2026-12-15T12:00:00Z",
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        status: "approved",
        redirect_uri: `${window.location.origin}/me/integrations/icuhub/callback?code=opaque&state=opaque`,
      }), { status: 200 }));

    const consent = await getIcuHubAuthorization(authorizationUrl);
    expect(consent).toMatchObject({ status: "consent_required", csrfToken: null });
    await submitIcuHubConsent(authorizationUrl, {
      requestId,
      consentToken: "enterprise-consent-capability",
      csrfToken: null,
      decision: "approve",
      connectionIds: [],
    });

    const body = JSON.parse(String(fetchMock.mock.calls[1][1]?.body)) as Record<string, unknown>;
    expect(body).toEqual({
      request_id: requestId,
      consent_token: "enterprise-consent-capability",
      consent: "approve",
      connection_id: [],
    });
    expect(body).not.toHaveProperty("csrf_token");
  });

  it("maps JSON errors without surfacing server messages or submitted secrets", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({
      error: "credentials",
      message: "do-not-render account-password",
    }), { status: 401 }));

    const failure = await signInIcuHub(authorizationUrl, {
      requestId,
      email: "person@example.test",
      password: "account-password",
      formCsrf: "form-csrf-capability",
    }).catch((cause: unknown) => cause);
    expect(failure).toBeInstanceOf(IcuHubAccountError);
    if (!(failure instanceof IcuHubAccountError)) throw failure;
    expect(failure).toMatchObject({ code: "credentials", status: 401 });
    expect(failure.message).toBe("Invalid email or password.");
    expect(failure.message).not.toContain("account-password");
    expect(failure.message).not.toContain("do-not-render");
  });

  it("rejects foreign-origin and wrong-path consent callbacks", async () => {
    const fetchMock = vi.mocked(fetch);
    for (const redirectUri of [
      "https://attacker.example.test/me/integrations/icuhub/callback?code=opaque",
      `${window.location.origin}/wrong/callback?code=opaque`,
    ]) {
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
        status: "approved",
        redirect_uri: redirectUri,
      }), { status: 200 }));
      await expect(submitIcuHubConsent(authorizationUrl, {
        requestId,
        consentToken: "consent-capability",
        csrfToken: "consent-csrf-capability",
        decision: "approve",
        connectionIds: ["connection-1"],
      })).rejects.toMatchObject({ code: "invalid_callback" });
    }

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      status: "approved",
      redirect_uri: `${API_BASE}/me/integrations/icuhub/callback?code=opaque`,
    }), { status: 200 }));
    await expect(submitIcuHubConsent(authorizationUrl, {
      requestId,
      consentToken: "consent-capability",
      csrfToken: "consent-csrf-capability",
      decision: "approve",
      connectionIds: ["connection-1"],
    })).resolves.toMatchObject({
      status: "approved",
      redirectUri: `${API_BASE}/me/integrations/icuhub/callback?code=opaque`,
    });
  });

  it("rejects malformed and hosted-HTML success responses", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(new Response("<html>hosted login</html>", { status: 200 }));
    await expect(getIcuHubAuthorization(authorizationUrl)).rejects.toThrow("invalid account response");

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      status: "consent_required",
      request_id: requestId,
    }), { status: 200 }));
    await expect(getIcuHubAuthorization(authorizationUrl)).rejects.toThrow();
  });
});
