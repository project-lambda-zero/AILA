// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  IcuHubDirectError,
  createConnection,
  fetchIcuHubAccount,
  listConnections,
  listConnectors,
  rotateConnectionSecret,
  startIcuHubLink,
  startVendorOauth,
} from "./icuhub";
import { configureApi } from "./client";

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
  it("starts only named bootstrap or full authorization without credential fields", async () => {
    apiFetch.mockResolvedValue({
      authorization_url: "https://icuhub.example.test/oauth/authorize",
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    });

    await startIcuHubLink("full");
    await startIcuHubLink();

    expect(apiFetch.mock.calls[0][0]).toBe("/me/integrations/icuhub/link");
    expect(apiFetch.mock.calls[0][1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ authorization_mode: "full" }),
    });
    expect(apiFetch.mock.calls[1][1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ authorization_mode: "bootstrap" }),
    });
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

  it("obtains a fresh token for every read and never retries a mutation", async () => {
    apiFetch
      .mockResolvedValueOnce({ ...token("first"), scope: "connections:read" })
      .mockResolvedValueOnce({ ...token("second"), scope: "connections:read" });
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockImplementation(async () => new Response("[]", { status: 200 }));

    await listConnectors();
    await listConnectors();

    expect(apiFetch).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][1]?.headers).toMatchObject({ Authorization: "Bearer first" });
    expect(fetchMock.mock.calls[1][1]?.headers).toMatchObject({ Authorization: "Bearer second" });

    apiFetch.mockResolvedValue(token());
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ code: "unavailable" }), { status: 503 }));
    await expect(createConnection({
      kind: "generic",
      slug: "one",
      displayName: "One",
      config: {},
      secrets: { credential: "secret" },
      allowedOperations: [],
    })).rejects.toMatchObject({ code: "unavailable" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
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
    const failure = await createConnection({
      kind: "generic", slug: "one", displayName: "One", config: {}, secrets: {}, allowedOperations: [],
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
      status: "active",
      grant_id: "grant-opaque-123",
      grant_generation: 7,
      connections: [],
    });

    const account = await fetchIcuHubAccount();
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
