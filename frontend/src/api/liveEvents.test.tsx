import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LiveEventsProvider, useLiveEvents } from "./liveEvents";
import { useAuth } from "./auth";
import { clearTeamScope, setTeamScope, syncTeamScopeIdentity } from "./client";
import type { SseMessage, SseOpenInfo, UseSseStreamOptions } from "./sse";

const transport = vi.hoisted(() => ({
  options: null as UseSseStreamOptions | null,
}));

vi.mock("./sse", () => ({
  useSseStream: (options: UseSseStreamOptions) => {
    transport.options = options;
    return { state: "open", error: null };
  },
}));

const clients: QueryClient[] = [];

function renderLive() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>
        <LiveEventsProvider>{children}</LiveEventsProvider>
      </QueryClientProvider>
    );
  }
  const rendered = renderHook(() => useLiveEvents(), { wrapper: Wrapper });
  return { client, ...rendered };
}

function frame(event: string, data: Record<string, unknown>): SseMessage {
  return {
    event,
    data: JSON.stringify({ timestamp: "2026-11-13T00:00:00Z", data }),
    lastEventId: "1",
  };
}

function seed(client: QueryClient, keys: readonly (readonly unknown[])[]): void {
  for (const key of keys) client.setQueryData(key, { seeded: true });
}

function isInvalidated(client: QueryClient, key: readonly unknown[]): boolean {
  return client.getQueryState(key)?.isInvalidated ?? false;
}

/** Advance past the invalidation batch window so the queued pass runs. */
function flushInvalidationWindow(ms = 300): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

const PROJECT_A = "project-aaaa1111";
const PROJECT_B = "project-bbbb2222";
const INVESTIGATION_1 = "investigation-1111";
const INVESTIGATION_2 = "investigation-2222";

const FORENSICS_KEYS = [
  ["forensics", PROJECT_A, "investigation", INVESTIGATION_1],
  ["forensics", PROJECT_A, "investigation", INVESTIGATION_2],
  ["forensics", PROJECT_A, "investigations"],
  ["forensics", PROJECT_B, "investigations"],
  ["forensics", PROJECT_A, "project"],
  ["forensics", PROJECT_B, "project"],
  ["forensics", "projects", "rail"],
] as const;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  clearTeamScope();
  syncTeamScopeIdentity(null);
  useAuth.setState({ token: null, user: null, status: "anon", error: null, busy: false });
  for (const client of clients.splice(0)) client.clear();
  transport.options = null;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("LiveEventsProvider forensics invalidation", () => {
  it("invalidates the matching investigation keys across projects on an investigation event", () => {
    const { client, result } = renderLive();
    seed(client, FORENSICS_KEYS);

    act(() => {
      transport.options?.onMessage(
        frame("investigation.status_changed", {
          module: "forensics",
          investigation_id: INVESTIGATION_1,
          status: "completed",
          previous_status: "running",
        }),
      );
    });
    flushInvalidationWindow();

    expect(isInvalidated(client, ["forensics", PROJECT_A, "investigation", INVESTIGATION_1])).toBe(true);
    expect(isInvalidated(client, ["forensics", PROJECT_A, "investigations"])).toBe(true);
    expect(isInvalidated(client, ["forensics", PROJECT_B, "investigations"])).toBe(true);
    expect(isInvalidated(client, ["forensics", PROJECT_A, "investigation", INVESTIGATION_2])).toBe(false);
    expect(isInvalidated(client, ["forensics", PROJECT_A, "project"])).toBe(false);
    expect(isInvalidated(client, ["forensics", "projects", "rail"])).toBe(false);
    expect(result.current.events[0]?.investigation).toEqual({
      module: "forensics",
      investigationId: INVESTIGATION_1,
      status: "completed",
      previousStatus: "running",
    });
  });

  it("invalidates one project's keys and the rail on a project status event", () => {
    const { client, result } = renderLive();
    seed(client, FORENSICS_KEYS);

    act(() => {
      transport.options?.onMessage(
        frame("project.status_changed", {
          module: "forensics",
          project_id: PROJECT_A,
          status: "analysing",
          previous_status: "draft",
        }),
      );
    });
    flushInvalidationWindow();

    expect(isInvalidated(client, ["forensics", PROJECT_A, "project"])).toBe(true);
    expect(isInvalidated(client, ["forensics", "projects", "rail"])).toBe(true);
    expect(isInvalidated(client, ["forensics", PROJECT_A, "investigations"])).toBe(true);
    expect(isInvalidated(client, ["forensics", PROJECT_B, "project"])).toBe(false);
    expect(isInvalidated(client, ["forensics", PROJECT_B, "investigations"])).toBe(false);
    expect(result.current.events[0]?.project).toEqual({
      module: "forensics",
      projectId: PROJECT_A,
      status: "analysing",
      previousStatus: "draft",
    });
    expect(result.current.events[0]?.summary).toBe("forensics project-: draft \u2192 analysing");
  });

  it("invalidates every forensics key on reconnect", () => {
    const { client } = renderLive();
    seed(client, FORENSICS_KEYS);
    const info: SseOpenInfo = { reconnected: true };

    act(() => {
      transport.options?.onOpen?.(info);
    });

    for (const key of FORENSICS_KEYS) {
      expect(isInvalidated(client, key)).toBe(true);
    }
  });

  it("batches a burst of investigation events into one invalidation pass", () => {
    const { client } = renderLive();
    seed(client, FORENSICS_KEYS);
    const invalidate = vi.spyOn(client, "invalidateQueries");

    const ids = [INVESTIGATION_1, INVESTIGATION_2, "investigation-3333", "investigation-4444", "investigation-5555"];
    for (const id of ids) {
      act(() => {
        transport.options?.onMessage(
          frame("investigation.status_changed", {
            module: "forensics",
            investigation_id: id,
            status: "running",
            previous_status: "queued",
          }),
        );
      });
      act(() => {
        vi.advanceTimersByTime(20);
      });
    }

    expect(invalidate).not.toHaveBeenCalled();
    expect(isInvalidated(client, ["forensics", PROJECT_A, "investigations"])).toBe(false);

    flushInvalidationWindow(200);

    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(isInvalidated(client, ["forensics", PROJECT_A, "investigation", INVESTIGATION_1])).toBe(true);
    expect(isInvalidated(client, ["forensics", PROJECT_A, "investigations"])).toBe(true);
    expect(isInvalidated(client, ["forensics", PROJECT_A, "project"])).toBe(false);
  });

  it("drops a queued batch when the provider unmounts before the window elapses", () => {
    const { client, unmount } = renderLive();
    seed(client, FORENSICS_KEYS);

    act(() => {
      transport.options?.onMessage(
        frame("investigation.status_changed", {
          module: "forensics",
          investigation_id: INVESTIGATION_1,
          status: "completed",
          previous_status: "running",
        }),
      );
    });
    unmount();
    flushInvalidationWindow();

    expect(isInvalidated(client, ["forensics", PROJECT_A, "investigation", INVESTIGATION_1])).toBe(false);
  });

  it("keeps the provider value identity stable across rerenders with no state change", () => {
    const { result, rerender } = renderLive();
    const first = result.current;

    rerender();

    expect(result.current).toBe(first);
  });
});

describe("LiveEventsProvider generic investigation invalidation", () => {
  it("flushes vr and malware bursts once per module and keeps their keys separate", () => {
    const { client } = renderLive();
    seed(client, [
      ["vr", "investigations"],
      ["vr", "investigation", "vr-1"],
      ["malware", "investigations"],
      ["malware", "investigation", "mal-1"],
    ]);

    act(() => {
      transport.options?.onMessage(
        frame("investigation.status_changed", {
          module: "vr",
          investigation_id: "vr-1",
          status: "completed",
          previous_status: "running",
        }),
      );
      transport.options?.onMessage(
        frame("investigation.status_changed", {
          module: "malware",
          investigation_id: "mal-2",
          status: "running",
          previous_status: "queued",
        }),
      );
    });
    expect(isInvalidated(client, ["vr", "investigations"])).toBe(false);
    flushInvalidationWindow();

    expect(isInvalidated(client, ["vr", "investigations"])).toBe(true);
    expect(isInvalidated(client, ["vr", "investigation", "vr-1"])).toBe(true);
    expect(isInvalidated(client, ["malware", "investigations"])).toBe(true);
    expect(isInvalidated(client, ["malware", "investigation", "mal-1"])).toBe(false);
  });

  it("invalidates filtered DataPage keys for the changed module", () => {
    const { client } = renderLive();
    seed(client, [
      ["datapage", "/vr/investigations", 1],
      ["datapage", "/vr/investigations?status=running", 1],
      ["datapage", "/malware/investigations", 1],
    ]);

    act(() => {
      transport.options?.onMessage(
        frame("investigation.status_changed", {
          module: "vr",
          investigation_id: "vr-1",
          status: "completed",
          previous_status: "running",
        }),
      );
    });
    flushInvalidationWindow();

    expect(isInvalidated(client, ["datapage", "/vr/investigations", 1])).toBe(true);
    expect(isInvalidated(client, ["datapage", "/vr/investigations?status=running", 1])).toBe(true);
    expect(isInvalidated(client, ["datapage", "/malware/investigations", 1])).toBe(false);
  });
});

describe("LiveEventsProvider session invalidation", () => {
  const SESSION_A = "session-aaaa";
  const SESSION_B = "session-bbbb";
  const SESSION_KEYS = [
    ["sessions", "active"],
    ["sessions", "archived"],
    ["sessions", SESSION_A, "messages"],
    ["sessions", SESSION_A, "message-history"],
    ["sessions", SESSION_A, "detail"],
    ["sessions", SESSION_B, "messages"],
    ["sessions", SESSION_B, "message-history"],
    ["sessions", SESSION_B, "detail"],
  ] as const;

  it("invalidates only the changed session's message queries plus both page-bounded lists", () => {
    const { client, result } = renderLive();
    seed(client, SESSION_KEYS);

    act(() => {
      transport.options?.onMessage(
        frame("session.message_changed", {
          session_id: SESSION_A,
          message_id: "message-1",
          role: "assistant",
          change: "created",
        }),
      );
    });
    flushInvalidationWindow();

    expect(isInvalidated(client, ["sessions", SESSION_A, "messages"])).toBe(true);
    expect(isInvalidated(client, ["sessions", SESSION_A, "message-history"])).toBe(true);
    expect(isInvalidated(client, ["sessions", "active"])).toBe(true);
    expect(isInvalidated(client, ["sessions", "archived"])).toBe(true);
    expect(isInvalidated(client, ["sessions", SESSION_B, "messages"])).toBe(false);
    expect(isInvalidated(client, ["sessions", SESSION_B, "message-history"])).toBe(false);
    expect(isInvalidated(client, ["sessions", SESSION_A, "detail"])).toBe(false);
    expect(result.current.events[0]?.session).toEqual({
      sessionId: SESSION_A,
      messageId: "message-1",
      change: "created",
    });
    expect(result.current.events[0]?.summary).not.toContain("message-1");
  });

  it("invalidates active and archived lists for lifecycle changes without touching message queries", () => {
    const { client } = renderLive();
    seed(client, SESSION_KEYS);

    act(() => {
      transport.options?.onMessage(
        frame("session.changed", { session_id: SESSION_A, change: "archived" }),
      );
    });
    flushInvalidationWindow();

    expect(isInvalidated(client, ["sessions", "active"])).toBe(true);
    expect(isInvalidated(client, ["sessions", "archived"])).toBe(true);
    expect(isInvalidated(client, ["sessions", SESSION_A, "messages"])).toBe(false);
    expect(isInvalidated(client, ["sessions", SESSION_A, "message-history"])).toBe(false);
    expect(isInvalidated(client, ["sessions", SESSION_A, "detail"])).toBe(true);
    expect(isInvalidated(client, ["sessions", SESSION_B, "detail"])).toBe(false);
  });

  it("invalidates session caches on reconnect because missed events are not replayed", () => {
    const { client } = renderLive();
    seed(client, SESSION_KEYS);

    act(() => {
      transport.options?.onOpen?.({ reconnected: true });
    });

    for (const key of SESSION_KEYS) expect(isInvalidated(client, key)).toBe(true);
  });
});

describe("LiveEventsProvider team scope isolation", () => {
  it("cancels and clears old-scope queries and feed events while preserving scope metadata", async () => {
    const { client, result } = renderLive();
    const oldKey = ["vr", "investigation", "old-scope"] as const;
    const scopesKey = ["me", "team-scopes", "root"] as const;
    seed(client, [oldKey, scopesKey]);
    act(() => {
      transport.options?.onMessage(frame("investigation.status_changed", {
        module: "vr",
        investigation_id: "old-scope",
        status: "running",
        previous_status: "queued",
      }));
    });
    expect(result.current.events).toHaveLength(1);

    act(() => {
      syncTeamScopeIdentity({ id: "root", role: "admin", team_id: null });
      setTeamScope("team-new");
    });
    await act(async () => {});

    expect(client.getQueryData(oldKey)).toBeUndefined();
    expect(client.getQueryData(scopesKey)).toEqual({ seeded: true });
    expect(result.current.events).toEqual([]);
  });

  it("opens the global stream only with a validated team and changes its query on switch", async () => {
    vi.useRealTimers();
    useAuth.setState({
      token: "root-token",
      user: { id: "root", username: "root", role: "admin", team_id: null },
      status: "authed",
    });
    syncTeamScopeIdentity({ id: "root", role: "admin", team_id: null });
    setTeamScope("team-blue");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      data: {
        home_team_id: null,
        is_platform_admin: true,
        teams: [{ id: "team-blue", name: "Blue" }, { id: "team-red", name: "Red" }],
        can_switch_team: true,
      },
    }), { headers: { "content-type": "application/json" } })));

    renderLive();
    await waitFor(() => expect(transport.options?.path).toBe("/events/stream"));
    expect(transport.options?.teamId).toBe("team-blue");

    act(() => setTeamScope("team-red"));
    await waitFor(() => expect(transport.options?.teamId).toBe("team-red"));
    expect(transport.options?.path).toBe("/events/stream");
  });
});
