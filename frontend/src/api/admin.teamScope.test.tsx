import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useTeamScope, type TeamScopesResponse } from "./admin";
import { useAuth } from "./auth";
import { clearToasts, dismissToast, toast, ToastViewport } from "../console/toast";
import {
  clearTeamScope,
  getTeamScopeSnapshot,
  setTeamScope,
  syncTeamScopeIdentity,
} from "./client";

const clients: QueryClient[] = [];

function renderTeamScope() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  return renderHook(() => useTeamScope(), { wrapper: Wrapper });
}

function stubScopes(response: () => TeamScopesResponse) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ data: response() }), {
    headers: { "content-type": "application/json" },
  }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  sessionStorage.clear();
  clearTeamScope();
  syncTeamScopeIdentity(null);
  useAuth.setState({ token: "token", user: null, status: "anon", error: null, busy: false });
});

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  clearToasts();
  clearTeamScope();
  syncTeamScopeIdentity(null);
  useAuth.setState({ token: null, user: null, status: "anon", error: null, busy: false });
  vi.unstubAllGlobals();
});

describe("useTeamScope", () => {
  it("defaults god-tier to explicit platform scope and allows every returned team", async () => {
    useAuth.setState({
      user: { id: "root", username: "root", role: "admin", team_id: null },
      status: "authed",
    });
    stubScopes(() => ({
      home_team_id: null,
      is_platform_admin: true,
      teams: [{ id: "team-blue", name: "Blue" }, { id: "team-red", name: "Red" }],
      can_switch_team: true,
    }));

    const { result } = renderTeamScope();

    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current).toMatchObject({ isPlatformAdmin: true, teamId: null, hasUsableScope: true });
    expect(getTeamScopeSnapshot()).toMatchObject({ teamId: null, hasSelection: true });

    act(() => result.current.selectTeamScope("team-red"));
    expect(result.current).toMatchObject({ isPlatformAdmin: true, teamId: "team-red" });
    act(() => result.current.selectTeamScope(null));
    expect(result.current.teamId).toBeNull();
  });

  it("clears visible and historical toasts on effective team changes but not same-team selection", async () => {
    useAuth.setState({
      user: { id: "root", username: "root", role: "admin", team_id: null },
      status: "authed",
    });
    setTeamScope("team-blue");
    stubScopes(() => ({
      home_team_id: null,
      is_platform_admin: true,
      teams: [{ id: "team-blue", name: "Blue" }, { id: "team-red", name: "Red" }],
      can_switch_team: true,
    }));
    const { result } = renderTeamScope();
    await waitFor(() => expect(result.current.ready).toBe(true));
    render(<ToastViewport />);
    let dismissedId = 0;
    act(() => {
      toast.info("visible-team-blue");
      dismissedId = toast.success("history-team-blue");
    });
    act(() => dismissToast(dismissedId));
    expect(screen.getByText("visible-team-blue")).toBeTruthy();
    expect(screen.getByText("history-team-blue")).toBeTruthy();

    act(() => result.current.selectTeamScope("team-blue"));
    expect(screen.getByText("visible-team-blue")).toBeTruthy();
    expect(screen.getByText("history-team-blue")).toBeTruthy();

    act(() => result.current.selectTeamScope("team-red"));
    expect(result.current.teamId).toBe("team-red");
    expect(screen.queryByText("visible-team-blue")).toBeNull();
    expect(screen.queryByText("history-team-blue")).toBeNull();
    expect(screen.queryByRole("region", { name: "Operator notifications" })).toBeNull();

    act(() => toast.info("visible-team-red"));
    act(() => result.current.selectTeamScope(null));
    expect(screen.queryByText("visible-team-red")).toBeNull();
  });

  it("replaces stale regular membership and rejects choices outside the endpoint", async () => {
    const alice = { id: "alice", username: "alice", role: "operator", team_id: "team-blue" };
    useAuth.setState({ user: alice, status: "authed" });
    syncTeamScopeIdentity(alice);
    setTeamScope("stale-team");
    stubScopes(() => ({
      home_team_id: "team-blue",
      is_platform_admin: false,
      teams: [{ id: "team-blue", name: "Blue" }, { id: "team-red", name: "Red" }],
      can_switch_team: true,
    }));

    const { result } = renderTeamScope();

    await waitFor(() => expect(result.current.teamId).toBe("team-blue"));
    act(() => result.current.selectTeamScope("not-returned"));
    expect(result.current.teamId).toBe("team-blue");
    act(() => result.current.selectTeamScope(null));
    expect(result.current.teamId).toBe("team-blue");
    act(() => result.current.selectTeamScope("team-red"));
    expect(result.current).toMatchObject({ teamId: "team-red", isPlatformAdmin: false });
  });

  it("drops the previous account selection and resolves the new account home", async () => {
    let response: TeamScopesResponse = {
      home_team_id: "team-a",
      is_platform_admin: false,
      teams: [{ id: "team-a", name: "A" }],
      can_switch_team: false,
    };
    stubScopes(() => response);
    useAuth.setState({
      user: { id: "alice", username: "alice", role: "operator", team_id: "team-a" },
      status: "authed",
    });
    const { result } = renderTeamScope();
    await waitFor(() => expect(result.current.teamId).toBe("team-a"));
    const aliceGeneration = result.current.generation;

    response = {
      home_team_id: "team-b",
      is_platform_admin: false,
      teams: [{ id: "team-b", name: "B" }],
      can_switch_team: false,
    };
    act(() => {
      useAuth.setState({
        user: { id: "bob", username: "bob", role: "operator", team_id: "team-b" },
        status: "authed",
      });
    });

    await waitFor(() => expect(result.current.teamId).toBe("team-b"));
    expect(result.current.generation).toBeGreaterThan(aliceGeneration);
    expect(getTeamScopeSnapshot()).toMatchObject({ userId: "bob", teamId: "team-b", hasSelection: true });
  });
});
