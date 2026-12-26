import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useCreateVrOutcomeReview, useInvestigationControl } from "./hooks";
import { useCreateMalwareOutcomeReview, useMalwareControl } from "./malwareHooks";

const clients: QueryClient[] = [];

type FetchCall = [RequestInfo | URL, RequestInit?];

function pathOf(input: RequestInfo | URL): string {
  if (typeof input === "string") return new URL(input).pathname;
  if (input instanceof URL) return input.pathname;
  return new URL(input.url).pathname;
}

function accountPayload(status: string, grantId: string | null) {
  return {
    configured: true,
    status,
    account_label: "owner",
    scopes: [],
    grant_id: grantId,
    grant_generation: grantId ? 1 : null,
    linked_at: null,
    last_verified_at: null,
    revoked_at: null,
    status_reason: null,
    connections: [],
  };
}

function stubTransport(status = "active", grantId: string | null = "grant-current") {
  const calls: FetchCall[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push([input, init]);
    const path = pathOf(input);
    if (path === "/me/integrations/icuhub") {
      return Response.json({ data: accountPayload(status, grantId) });
    }
    return Response.json({ data: { id: "result", path } });
  });
  vi.stubGlobal("fetch", fetchMock);
  return calls;
}

function renderWithClient<T>(hook: () => T) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  clients.push(client);
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  return renderHook(hook, { wrapper: Wrapper });
}

function posts(calls: FetchCall[], suffix: string): RequestInit {
  const call = calls.find(([input, init]) => pathOf(input).endsWith(suffix) && init?.method === "POST");
  if (!call) throw new Error(`Missing POST ${suffix}`);
  return call[1] ?? {};
}

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ICUHUB lifecycle grant payloads", () => {
  it("attaches the exact grant to VR resume and re-enqueue but not pause", async () => {
    const calls = stubTransport();
    const { result } = renderWithClient(() => useInvestigationControl("inv-1"));

    await act(async () => { await result.current.mutateAsync("resume"); });
    await act(async () => { await result.current.mutateAsync("re-enqueue"); });
    await act(async () => { await result.current.mutateAsync("pause"); });

    expect(JSON.parse(String(posts(calls, "/resume").body))).toEqual({ icuhub_grant_id: "grant-current" });
    expect(JSON.parse(String(posts(calls, "/re-enqueue").body))).toEqual({ icuhub_grant_id: "grant-current" });
    expect(posts(calls, "/pause").body).toBeUndefined();
  });

  it("keeps legacy VR resume bodiless when no active account exists", async () => {
    const calls = stubTransport("unlinked", null);
    const { result } = renderWithClient(() => useInvestigationControl("legacy-inv"));

    await act(async () => { await result.current.mutateAsync("resume"); });

    expect(posts(calls, "/resume").body).toBeUndefined();
  });

  it("preserves VR review fields and adds the current grant", async () => {
    const calls = stubTransport();
    const { result } = renderWithClient(() => useCreateVrOutcomeReview("inv-1"));

    await act(async () => {
      await result.current.mutateAsync({
        outcomeId: "outcome-1",
        reviewer_branch_id: "branch-1",
        vote: "support",
        comment: "verified",
      });
    });

    expect(JSON.parse(String(posts(calls, "/outcomes/outcome-1/reviews").body))).toEqual({
      reviewer_branch_id: "branch-1",
      vote: "support",
      comment: "verified",
      icuhub_grant_id: "grant-current",
    });
  });

  it("attaches grants to malware resume, re-enqueue, and outcome review", async () => {
    const calls = stubTransport();
    const control = renderWithClient(() => useMalwareControl("inv-malware"));
    const review = renderWithClient(() => useCreateMalwareOutcomeReview("inv-malware"));

    await act(async () => { await control.result.current.mutateAsync("resume"); });
    await act(async () => { await control.result.current.mutateAsync("re-enqueue"); });
    await act(async () => {
      await review.result.current.mutateAsync({
        outcomeId: "outcome-malware",
        reviewer_branch_id: "branch-malware",
        vote: "oppose",
        comment: "needs evidence",
      });
    });

    expect(JSON.parse(String(posts(calls, "/resume").body))).toEqual({ icuhub_grant_id: "grant-current" });
    expect(JSON.parse(String(posts(calls, "/re-enqueue").body))).toEqual({ icuhub_grant_id: "grant-current" });
    expect(JSON.parse(String(posts(calls, "/outcomes/outcome-malware/reviews").body))).toEqual({
      reviewer_branch_id: "branch-malware",
      vote: "oppose",
      comment: "needs evidence",
      icuhub_grant_id: "grant-current",
    });
  });
});
