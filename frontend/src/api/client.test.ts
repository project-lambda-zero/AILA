import { afterEach, describe, expect, it, vi } from "vitest";

import type { VulnScanTask } from "./vulnerability";

import {
  ApiError,
  ApiSessionChangedError,
  apiFetch,
  authorizedFetch,
  clearTeamScope,
  configureApi,
  currentApiSession,
  getTeamScopeSnapshot,
  setTeamScope,
  subscribeTeamScope,
  syncTeamScopeIdentity,
} from "./client";

function stubFetch(response: Response) {
  const fetchMock = vi.fn(async () => response);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("apiFetch response handling", () => {
  afterEach(() => {
    clearTeamScope();
    syncTeamScopeIdentity(null);
    vi.unstubAllGlobals();
  });

  it("resolves a 204 labelled application/json without parsing a body", async () => {
    stubFetch(new Response(null, { status: 204, headers: { "content-type": "application/json" } }));

    await expect(apiFetch("/api/forensics/directives/x", { method: "DELETE" })).resolves.toBeUndefined();
  });

  it("resolves an empty 200 JSON body without parsing", async () => {
    stubFetch(new Response("", { status: 200, headers: { "content-type": "application/json" } }));

    await expect(apiFetch("/api/x", { method: "DELETE" })).resolves.toBeUndefined();
  });

  it("unwraps the data envelope of a JSON 200", async () => {
    stubFetch(
      new Response(JSON.stringify({ data: { id: "a1" } }), {
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8" },
      }),
    );

    await expect(apiFetch<{ id: string }>("/api/x")).resolves.toEqual({ id: "a1" });
  });

  it("rejects a 200 HTML response instead of casting it to the requested type", async () => {
    stubFetch(new Response("<html>fixture</html>", {
      status: 200,
      headers: { "content-type": "text/html" },
    }));

    const err = await apiFetch<VulnScanTask[]>("/tasks?track=vulnerability&limit=50&offset=0").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({
      status: 200,
      message: "Expected JSON response from /tasks?track=vulnerability&limit=50&offset=0 but received text/html.",
    });
  });

  it("rejects malformed JSON with an ApiError", async () => {
    stubFetch(new Response("not-json", {
      status: 200,
      headers: { "content-type": "application/json" },
    }));

    const err = await apiFetch<unknown>("/vulnerability/reports/list?limit=50").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({
      status: 200,
      message: "Invalid JSON response from /vulnerability/reports/list?limit=50.",
    });
  });

  it("unwraps valid JSON array envelopes", async () => {
    const tasks = [{ task_id: "run-valid", status: "running" }];
    stubFetch(new Response(JSON.stringify({ data: tasks }), {
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8" },
    }));

    await expect(apiFetch<typeof tasks>("/tasks?track=vulnerability&limit=50&offset=0")).resolves.toEqual(tasks);
  });

  it("keeps non-JSON bodies available to explicit download callers", async () => {
    stubFetch(new Response("plain", { status: 200, headers: { "content-type": "text/plain" } }));

    const response = await authorizedFetch("/vulnerability/reports/run-1?format=csv");
    await expect(response.text()).resolves.toBe("plain");
  });

  it("throws ApiError with the body detail on an error status", async () => {
    stubFetch(new Response('{"detail":"gone"}', { status: 404, headers: { "content-type": "application/json" } }));

    const err = await apiFetch("/api/x").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 404, message: '{"detail":"gone"}' });
  });

  it("does not retry a guarded request with Bob's token after Alice receives a 401", async () => {
    let token: string | null = "alice-token";
    const renew = vi.fn(async () => "bob-token");
    configureApi({ getToken: () => token, renewSession: renew });
    const session = currentApiSession();
    let resolveResponse!: (value: Response) => void;
    const response = new Promise<Response>((resolve) => {
      resolveResponse = resolve;
    });
    const fetchMock = vi.fn(() => response);
    vi.stubGlobal("fetch", fetchMock);

    const pending = apiFetch("/me/integrations/icuhub/browser-token", {
      method: "POST",
      authSession: session,
    });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    token = "bob-token";
    resolveResponse(new Response(null, { status: 401 }));

    await expect(pending).rejects.toBeInstanceOf(ApiSessionChangedError);
    expect(renew).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("sends one selected team on every authorized API path and none in platform scope", async () => {
    syncTeamScopeIdentity({ id: "admin", role: "admin", team_id: null });
    setTeamScope("team-blue");
    const fetchMock = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify({ data: { ok: true } }), {
      headers: { "content-type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchMock);

    await apiFetch("/vulnerability/scans");
    await apiFetch("/sessions");
    await apiFetch("/pentest/live/campaigns");

    for (const call of fetchMock.mock.calls) {
      expect(new Headers(call[1]?.headers).get("X-AILA-Team-ID")).toBe("team-blue");
    }

    setTeamScope(null);
    await authorizedFetch("/admin/teams", { headers: { "X-AILA-Team-ID": "caller-override" } });
    const platformCall = fetchMock.mock.calls.at(-1);
    expect(new Headers(platformCall?.[1]?.headers).has("X-AILA-Team-ID")).toBe(false);
    expect(getTeamScopeSnapshot()).toMatchObject({ teamId: null, hasSelection: true });
    expect(JSON.parse(sessionStorage.getItem("aila.team-scope") ?? "{}")).toMatchObject({ team_id: null });
  });

  it("emits a generation and rejects an old-scope response after a switch", async () => {
    syncTeamScopeIdentity({ id: "alice", role: "operator", team_id: "team-a" });
    setTeamScope("team-a");
    let resolveResponse!: (value: Response) => void;
    const response = new Promise<Response>((resolve) => {
      resolveResponse = resolve;
    });
    const fetchMock = vi.fn(() => response);
    vi.stubGlobal("fetch", fetchMock);
    const generations: number[] = [];
    const unsubscribe = subscribeTeamScope(() => generations.push(getTeamScopeSnapshot().generation));
    const session = currentApiSession();

    const pending = apiFetch("/vr/investigations", { authSession: session });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    setTeamScope("team-b");
    resolveResponse(new Response(JSON.stringify({ data: { secret: "team-a" } }), {
      headers: { "content-type": "application/json" },
    }));

    await expect(pending).rejects.toBeInstanceOf(ApiSessionChangedError);
    expect(generations).toEqual([session.teamScopeGeneration + 1]);
    expect(getTeamScopeSnapshot()).toMatchObject({ teamId: "team-b", hasSelection: true });
    unsubscribe();
  });

  it("clears stored selection on account and role transitions", () => {
    syncTeamScopeIdentity({ id: "alice", role: "operator", team_id: "team-a" });
    setTeamScope("team-a");

    syncTeamScopeIdentity({ id: "bob", role: "operator", team_id: "team-b" });
    expect(getTeamScopeSnapshot()).toMatchObject({ userId: "bob", teamId: null, hasSelection: false });
    expect(sessionStorage.getItem("aila.team-scope")).toBeNull();

    setTeamScope("team-b");
    syncTeamScopeIdentity({ id: "bob", role: "reader", team_id: "team-b" });
    expect(getTeamScopeSnapshot()).toMatchObject({ userId: "bob", teamId: null, hasSelection: false });
    expect(sessionStorage.getItem("aila.team-scope")).toBeNull();
  });
});
