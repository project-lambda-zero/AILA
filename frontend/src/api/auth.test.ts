import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { render, screen } from "@testing-library/react";

import { completeOidcSignIn, restoreSession, startOidcSignIn, useAuth } from "./auth";
import { ToastViewport, toast } from "../console/toast";
import {
  ApiError,
  apiFetch,
  clearTeamScope,
  getTeamScopeSnapshot,
  setTeamScope,
  syncTeamScopeIdentity,
} from "./client";

interface Sent {
  path: string;
  authorization: string | null;
  csrf: string | null;
  credentials: RequestCredentials | undefined;
}

const jwt = (claims: Record<string, string>): string => `h.${btoa(JSON.stringify(claims))}.s`;

const OLD = jwt({ user_id: "u1", role: "operator" });
const NEW = jwt({ user_id: "u1", role: "operator", n: "2" });

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// The API at the network boundary: a protected route that accepts only the
// current access token, and the session routes keyed on the refresh cookie.
function api(opts: { refreshOk: boolean; refreshGate?: Promise<void>; rejectProtected?: boolean }) {
  const sent: Sent[] = [];
  const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const path = new URL(String(input)).pathname;

    sent.push({ path, authorization: headers.get("Authorization"), csrf: headers.get("X-CSRF-Token"), credentials: init?.credentials });

    if (path === "/auth/refresh/user") {
      await opts.refreshGate;

      return opts.refreshOk
        ? json(200, { data: { access_token: NEW, token_type: "bearer", expires_in: 3600 } })
        : json(401, { detail: "Invalid or expired refresh token" });
    }

    if (path === "/auth/login") return json(200, { data: { access_token: NEW, token_type: "bearer", expires_in: 3600 } });

    if (path === "/auth/logout") return json(200, { data: { revoked: true } });

    if (opts.rejectProtected) return json(401, { detail: "revoked" });

    return headers.get("Authorization") === `Bearer ${NEW}` ? json(200, { data: { ok: true } }) : json(401, { detail: "expired" });
  });

  vi.stubGlobal("fetch", fetchMock);

  return { sent, refreshes: () => sent.filter((s) => s.path === "/auth/refresh/user") };
}

afterEach(() => {
  clearTeamScope();
  useAuth.setState({ token: null, user: null, status: "anon", error: null, busy: false, reason: null, logoutStatus: null });
  syncTeamScopeIdentity(null);
});

describe("access token renewal", () => {
  beforeEach(() => {
    document.cookie = "aila_csrf=csrf-1; path=/";
    localStorage.clear();
    useAuth.setState({ token: OLD, user: { id: "u1", username: "ana", role: "operator" }, status: "authed", error: null, busy: false });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renews once on 401 and retries the request with the new token", async () => {
    const { sent, refreshes } = api({ refreshOk: true });

    await expect(apiFetch<{ ok: boolean }>("/systems")).resolves.toEqual({ ok: true });

    expect(refreshes()).toHaveLength(1);
    expect(refreshes()[0]).toMatchObject({ credentials: "include", csrf: "csrf-1", authorization: null });
    expect(sent.filter((s) => s.path === "/systems").map((s) => s.authorization)).toEqual([`Bearer ${OLD}`, `Bearer ${NEW}`]);
    expect(useAuth.getState()).toMatchObject({ token: NEW, status: "authed", user: { username: "ana" } });
  });

  it("shares one refresh across concurrent 401s", async () => {
    let open = (): void => {};
    const refreshGate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const { sent, refreshes } = api({ refreshOk: true, refreshGate });

    const calls = Promise.all([apiFetch("/a"), apiFetch("/b"), apiFetch("/c")]);

    await vi.waitFor(() => expect(sent.filter((s) => s.authorization === `Bearer ${OLD}`)).toHaveLength(3));
    open();
    await calls;

    expect(refreshes()).toHaveLength(1);
    expect(sent.filter((s) => s.authorization === `Bearer ${NEW}`).map((s) => s.path).sort()).toEqual(["/a", "/b", "/c"]);
  });

  it("signs the user out when the refresh fails", async () => {
    const { refreshes } = api({ refreshOk: false });

    const err = await apiFetch("/systems").catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 401 });
    expect(refreshes()).toHaveLength(1);
    expect(useAuth.getState()).toMatchObject({ token: null, user: null, status: "anon" });
  });

  it("locks the console and notifies peer tabs when the refreshed token is still rejected", async () => {
    api({ refreshOk: true, rejectProtected: true });

    await expect(apiFetch("/systems")).rejects.toMatchObject({ status: 401 });

    expect(useAuth.getState()).toMatchObject({ token: null, user: null, status: "anon", busy: false });
    expect(localStorage.getItem("aila.auth.signout")).not.toBeNull();
  });
});

describe("session persistence", () => {
  beforeEach(() => {
    document.cookie = "aila_csrf=csrf-2; path=/";
    localStorage.clear();
    useAuth.setState({ token: null, user: null, status: "anon", error: null, busy: false, reason: null, logoutStatus: null });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps the access token out of localStorage and sends the login with cookies", async () => {
    const { sent } = api({ refreshOk: true });

    await useAuth.getState().login("ana", "pw");

    expect(useAuth.getState()).toMatchObject({ token: NEW, status: "authed" });
    expect(sent.find((s) => s.path === "/auth/login")?.credentials).toBe("include");
    const stored = Array.from({ length: localStorage.length }, (_, i) => localStorage.getItem(localStorage.key(i) ?? "") ?? "");

    expect(stored).not.toContain(NEW);
  });

  it("clears stale scope on explicit login and logout", async () => {
    syncTeamScopeIdentity({ id: "u1", role: "operator", team_id: "team-old" });
    setTeamScope("team-old");
    api({ refreshOk: true });

    await useAuth.getState().login("ana", "pw");
    expect(getTeamScopeSnapshot()).toMatchObject({ userId: "u1", hasSelection: false });
    expect(sessionStorage.getItem("aila.team-scope")).toBeNull();

    setTeamScope("team-new");
    useAuth.getState().logout();
    expect(getTeamScopeSnapshot()).toMatchObject({ userId: null, hasSelection: false });
    expect(sessionStorage.getItem("aila.team-scope")).toBeNull();
  });

  it("sends the current access token to logout and locks the local console", async () => {
    useAuth.setState({ token: OLD, user: { id: "u1", role: "operator" }, status: "authed" });
    const { sent } = api({ refreshOk: true });

    useAuth.getState().logout();

    await vi.waitFor(() => expect(sent.some((s) => s.path === "/auth/logout")).toBe(true));
    await vi.waitFor(() => expect(useAuth.getState().logoutStatus).toBe("confirmed"));
    expect(sent.find((s) => s.path === "/auth/logout")).toMatchObject({
      authorization: `Bearer ${OLD}`,
      credentials: "include",
    });
    expect(useAuth.getState()).toMatchObject({ token: null, user: null, status: "anon", busy: false });
    expect(localStorage.getItem("aila.auth.signout")).not.toBeNull();
  });

  it("locks an authed tab when a peer tab publishes the sign-out event", () => {
    useAuth.setState({ token: OLD, user: { id: "u1", role: "operator" }, status: "authed", busy: true });

    window.dispatchEvent(new StorageEvent("storage", { key: "aila.auth.signout", newValue: "2026-12-16T00:00:00Z" }));

    expect(useAuth.getState()).toMatchObject({ token: null, user: null, status: "anon", busy: false });
    expect(localStorage.length).toBe(0);
  });

  it("keeps failed server revocation visible, purges sensitive UI state, and blocks silent restore", async () => {
    useAuth.setState({ token: OLD, user: { id: "u1", role: "operator" }, status: "authed" });
    localStorage.setItem("aila.workstreams.v2:u1", JSON.stringify({ draft: "synthetic-private-canary" }));
    toast.error("synthetic-error-canary");
    render(createElement(ToastViewport));
    expect(screen.getByText("synthetic-error-canary")).toBeTruthy();
    const fetchMock = vi.fn(async (input: string | URL) => {
      const path = new URL(String(input)).pathname;
      if (path === "/auth/logout") return json(503, { detail: "synthetic-server-canary" });
      return json(200, { data: { access_token: NEW, token_type: "bearer" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    useAuth.getState().logout();
    await vi.waitFor(() => expect(useAuth.getState().logoutStatus).toBe("unconfirmed"));

    expect(useAuth.getState()).toMatchObject({ token: null, status: "anon", reason: "logout_unconfirmed" });
    expect(useAuth.getState().error).toContain("server sign-out could not be confirmed");
    expect(useAuth.getState().error).not.toContain("synthetic-server-canary");
    expect(localStorage.getItem("aila.auth.logout-unconfirmed")).toBe("1");
    expect(localStorage.getItem("aila.workstreams.v2:u1")).toBeNull();
    expect(screen.queryByText("synthetic-error-canary")).toBeNull();
    const callsBeforeRestore = fetchMock.mock.calls.length;
    await expect(restoreSession()).resolves.toBeNull();
    expect(fetchMock.mock.calls).toHaveLength(callsBeforeRestore);
    expect(useAuth.getState()).toMatchObject({ token: null, status: "anon", reason: "logout_unconfirmed" });
  });

  it("keeps the old-cookie restoration guard after failed logout and failed password replacement", async () => {
    useAuth.setState({ token: OLD, user: { id: "u1", role: "operator" }, status: "authed" });
    const fetchMock = vi.fn(async (input: string | URL) => {
      const path = new URL(String(input)).pathname;
      if (path === "/auth/logout" || path === "/auth/login") return json(503, { detail: "unavailable" });
      return json(200, { data: { access_token: NEW, token_type: "bearer" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    useAuth.getState().logout();
    await vi.waitFor(() => expect(useAuth.getState().logoutStatus).toBe("unconfirmed"));
    await useAuth.getState().login("ana", "wrong-password");

    expect(localStorage.getItem("aila.auth.logout-unconfirmed")).toBe("1");
    expect(useAuth.getState()).toMatchObject({ status: "anon", token: null, reason: "logout_unconfirmed", logoutStatus: "unconfirmed" });
    const callsBeforeReload = fetchMock.mock.calls.length;
    await expect(restoreSession()).resolves.toBeNull();
    expect(fetchMock.mock.calls).toHaveLength(callsBeforeReload);
  });

  it("clears the restoration guard only after successful password replacement", async () => {
    useAuth.setState({ token: OLD, user: { id: "u1", role: "operator" }, status: "authed" });
    const fetchMock = vi.fn(async (input: string | URL) => {
      const path = new URL(String(input)).pathname;
      if (path === "/auth/logout") return json(503, { detail: "unavailable" });
      if (path === "/auth/login") return json(200, { data: { access_token: NEW, token_type: "bearer" } });
      return json(200, { data: {} });
    });
    vi.stubGlobal("fetch", fetchMock);

    useAuth.getState().logout();
    await vi.waitFor(() => expect(useAuth.getState().logoutStatus).toBe("unconfirmed"));
    await useAuth.getState().login("ana", "correct-password");

    expect(useAuth.getState()).toMatchObject({ status: "authed", token: NEW, reason: null, logoutStatus: null });
    expect(localStorage.getItem("aila.auth.logout-unconfirmed")).toBeNull();
  });

  it("restores the session on load through the refresh cookie", async () => {
    useAuth.setState({ status: "restoring" });
    const { refreshes } = api({ refreshOk: true });

    await restoreSession();

    expect(refreshes()).toHaveLength(1);
    expect(useAuth.getState()).toMatchObject({ token: NEW, status: "authed", user: { id: "u1", role: "operator" } });
  });
});

describe("OIDC sign-in", () => {
  const TEAM_JWT = jwt({ user_id: "u9", role: "operator", team_id: "team-x" });

  beforeEach(() => {
    window.history.replaceState(null, "", "/auth/callback?code=c&state=s");
    localStorage.clear();
    useAuth.setState({ token: null, user: null, status: "restoring", error: null, busy: true, reason: null, logoutStatus: null });
  });

  afterEach(() => {
    window.history.replaceState(null, "", "/");
    vi.unstubAllGlobals();
  });

  async function failServerLogout(): Promise<void> {
    useAuth.setState({ token: OLD, user: { id: "u1", role: "operator" }, status: "authed" });
    useAuth.getState().logout();
    await vi.waitFor(() => expect(useAuth.getState().logoutStatus).toBe("unconfirmed"));
  }

  it("keeps the old-cookie restoration guard after failed OIDC initiation", async () => {
    const fetchMock = vi.fn(async () => json(503, { detail: "unavailable" }));
    vi.stubGlobal("fetch", fetchMock);
    await failServerLogout();

    await startOidcSignIn("provider-1");

    expect(localStorage.getItem("aila.auth.logout-unconfirmed")).toBe("1");
    expect(useAuth.getState()).toMatchObject({ status: "anon", token: null, reason: "logout_unconfirmed", logoutStatus: "unconfirmed" });
    const callsBeforeReload = fetchMock.mock.calls.length;
    await expect(restoreSession()).resolves.toBeNull();
    expect(fetchMock.mock.calls).toHaveLength(callsBeforeReload);
  });

  it("clears the address bar, exchanges the code, and signs in with the returned token", async () => {
    const fetchMock = vi.fn(async (input: string | URL) => {
      const path = new URL(String(input)).pathname;
      return path === "/auth/logout"
        ? json(503, { detail: "unavailable" })
        : json(200, { data: { access_token: TEAM_JWT, token_type: "bearer" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    await failServerLogout();

    await completeOidcSignIn("?code=the-code&state=the-state");

    expect(window.location.pathname + window.location.search).toBe("/");
    const callbackCall = fetchMock.mock.calls.find(([input]) => new URL(String(input)).pathname === "/auth/oidc/callback");
    expect(callbackCall).toBeDefined();
    const requested = new URL(String(callbackCall?.[0]));
    expect(requested.pathname).toBe("/auth/oidc/callback");
    expect(requested.searchParams.get("code")).toBe("the-code");
    expect(requested.searchParams.get("state")).toBe("the-state");
    expect(requested.searchParams.get("redirect_uri")).toBe(`${window.location.origin}/auth/callback`);
    expect(useAuth.getState()).toMatchObject({
      token: TEAM_JWT,
      status: "authed",
      error: null,
      busy: false,
      user: { id: "u9", role: "operator", team_id: "team-x" },
    });
    expect(localStorage.getItem("aila.auth.logout-unconfirmed")).toBeNull();
  });

  it("maps the identity provider error locally without calling the backend", async () => {
    const fetchMock = vi.fn(async () => json(200, { data: {} }));
    vi.stubGlobal("fetch", fetchMock);

    await completeOidcSignIn("?error=access_denied&error_description=User%20cancelled%20%E2%80%94%20internal%20details");

    expect(fetchMock).not.toHaveBeenCalled();
    expect(useAuth.getState()).toMatchObject({
      status: "anon",
      token: null,
      error: "Sign-in was cancelled at the identity provider. You can try again.",
      busy: false,
    });
    expect(useAuth.getState().error).not.toContain("internal details");
  });

  it("keeps the old-cookie restoration guard after cancelled OIDC replacement", async () => {
    const fetchMock = vi.fn(async (input: string | URL) => {
      const path = new URL(String(input)).pathname;
      return path === "/auth/logout" ? json(503, { detail: "unavailable" }) : json(200, { data: {} });
    });
    vi.stubGlobal("fetch", fetchMock);
    await failServerLogout();
    fetchMock.mockClear();

    await completeOidcSignIn("?error=access_denied&error_description=cancelled");

    expect(fetchMock).not.toHaveBeenCalled();
    expect(localStorage.getItem("aila.auth.logout-unconfirmed")).toBe("1");
    expect(useAuth.getState()).toMatchObject({ status: "anon", token: null, reason: "logout_unconfirmed", logoutStatus: "unconfirmed" });
    await expect(restoreSession()).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows the server's team refusal and stays signed out", async () => {
    const detail = "OIDC sign-in requires a team. Set a default team on this identity provider.";
    vi.stubGlobal("fetch", vi.fn(async () => json(403, { detail })));

    await completeOidcSignIn("?code=c&state=s");

    expect(useAuth.getState()).toMatchObject({ status: "anon", token: null, user: null, error: detail, busy: false });
  });

  it("keeps the old-cookie restoration guard after failed OIDC exchange", async () => {
    const fetchMock = vi.fn(async () => json(503, { detail: "unavailable" }));
    vi.stubGlobal("fetch", fetchMock);
    await failServerLogout();

    await completeOidcSignIn("?code=c&state=s");

    expect(localStorage.getItem("aila.auth.logout-unconfirmed")).toBe("1");
    expect(useAuth.getState()).toMatchObject({ status: "anon", token: null, reason: "logout_unconfirmed", logoutStatus: "unconfirmed" });
    const callsBeforeReload = fetchMock.mock.calls.length;
    await expect(restoreSession()).resolves.toBeNull();
    expect(fetchMock.mock.calls).toHaveLength(callsBeforeReload);
  });

  it("does not call the backend when the callback has no state", async () => {
    const fetchMock = vi.fn(async () => json(200, { data: {} }));
    vi.stubGlobal("fetch", fetchMock);

    await completeOidcSignIn("?code=abc");

    expect(fetchMock).not.toHaveBeenCalled();
    expect(useAuth.getState()).toMatchObject({ status: "anon", token: null, busy: false });
    expect(useAuth.getState().error).toBeTruthy();
  });
});
