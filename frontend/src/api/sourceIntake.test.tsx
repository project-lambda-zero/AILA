// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { IcuHubAccount, IcuHubConnection } from "./icuhub";
import {
  buildVRSourceDescriptor,
  isSourceControlConnection,
  resetIcuHubSourceIntake,
  useIcuHubSourceConnections,
  validateIcuHubRef,
  validateIcuHubRepository,
} from "./sourceIntake";

const transport = vi.hoisted(() => ({
  account: vi.fn(),
  connections: vi.fn(),
}));

vi.mock("./icuhub", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchIcuHubAccount: transport.account,
  listConnections: transport.connections,
}));

function account(grantId: string | null, grantGeneration: number | null, status: IcuHubAccount["status"] = "active"): IcuHubAccount {
  return {
    configured: true,
    serviceUrl: "https://icuhub.example.test",
    status,
    accountLabel: "operator",
    scopes: ["operations:execute"],
    grantId,
    grantGeneration,
    linkedAt: null,
    lastVerifiedAt: null,
    revokedAt: status === "revoked" ? "2026-12-21T00:00:00Z" : null,
    statusReason: null,
    connections: [],
  };
}

beforeEach(() => {
  transport.account.mockReset();
  transport.connections.mockReset();
});

function connection(kind: string, overrides: Partial<IcuHubConnection> = {}): IcuHubConnection {
  return {
    id: `conn-${kind}`,
    kind,
    slug: kind,
    displayName: kind,
    status: "active",
    allowedOperations: ["source_archive"],
    manifestVersion: "1",
    healthStatus: "healthy",
    lastHealthAt: null,
    enrollmentStatus: "active",
    configuredSecrets: [],
    lastSyncedAt: null,
    ...overrides,
  };
}

describe("VR source intake contracts", () => {
  it("filters to active grant-selected source-control connections with archive permission", () => {
    expect(isSourceControlConnection(connection("github"))).toBe(true);
    expect(isSourceControlConnection(connection("bitbucket_cloud"))).toBe(true);
    expect(isSourceControlConnection(connection("generic_git"))).toBe(true);
    expect(isSourceControlConnection(connection("jira_cloud"))).toBe(false);
    expect(isSourceControlConnection(connection("github", { status: "paused" }))).toBe(false);
    expect(isSourceControlConnection(connection("github", { allowedOperations: ["list_repositories"] }))).toBe(false);
  });

  it.each([
    ["github", "owner/repo"],
    ["github_enterprise_server", "owner/repo"],
    ["gitlab", "nested/group/project"],
    ["gitlab_self_managed", "nested/group/project"],
    ["bitbucket_cloud", "workspace/repo"],
  ])("submits canonical %s repository and ref fields", (kind, repository) => {
    expect(buildVRSourceDescriptor({
      sourceType: "icuhub",
      connection: connection(kind),
      repository,
      ref: "release/1.0",
    })).toEqual({
      source_type: "icuhub",
      icuhub_connection_id: `conn-${kind}`,
      icuhub_repository: repository,
      ref: "release/1.0",
    });
  });

  it("omits repository for generic Git and emits explicit Direct Git", () => {
    expect(buildVRSourceDescriptor({
      sourceType: "icuhub",
      connection: connection("generic_git"),
      repository: "",
      ref: "main",
    })).toEqual({
      source_type: "icuhub",
      icuhub_connection_id: "conn-generic_git",
      ref: "main",
    });
    expect(buildVRSourceDescriptor({ sourceType: "git", repoUrl: "https://example.test/o/r.git" })).toEqual({
      source_type: "git",
      repo_url: "https://example.test/o/r.git",
    });
  });

  it("drops old-grant choices on relink and revoke and passes abort signals", async () => {
    const oldConnection = connection("github", { id: "old-connection" });
    const newConnection = connection("gitlab", { id: "new-connection" });
    let currentAccount = account("grant-old", 1);
    let currentConnections = [oldConnection];
    transport.account.mockImplementation((options: { signal?: AbortSignal }) => {
      expect(options.signal).toBeInstanceOf(AbortSignal);
      return Promise.resolve(currentAccount);
    });
    transport.connections.mockImplementation((options: { signal?: AbortSignal }) => {
      expect(options.signal).toBeInstanceOf(AbortSignal);
      return Promise.resolve(currentConnections);
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useIcuHubSourceConnections(true), {
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    await waitFor(() => expect(result.current.data?.map((item) => item.id)).toEqual(["old-connection"]));

    currentAccount = account("grant-new", 2);
    currentConnections = [newConnection];
    await resetIcuHubSourceIntake(client);
    await waitFor(() => expect(result.current.data?.map((item) => item.id)).toEqual(["new-connection"]));
    expect(result.current.data?.some((item) => item.id === oldConnection.id)).toBe(false);

    currentAccount = account(null, null, "revoked");
    currentConnections = [oldConnection];
    await resetIcuHubSourceIntake(client);
    await waitFor(() => expect(result.current.data).toEqual([]));
    const selectedOldConnection = (result.current.data ?? []).find((item) => item.id === oldConnection.id);
    expect(selectedOldConnection).toBeUndefined();
    expect(() => buildVRSourceDescriptor({
      sourceType: "icuhub",
      connection: selectedOldConnection,
      repository: "owner/repo",
    })).toThrow("select an active ICUHUB source connection");
    expect(transport.connections.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});
