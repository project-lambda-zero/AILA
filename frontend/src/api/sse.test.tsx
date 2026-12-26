import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { clearTeamScope, setTeamScope, syncTeamScopeIdentity } from "./client";
import { useSseStream } from "./sse";

afterEach(() => {
  clearTeamScope();
  syncTeamScopeIdentity(null);
  vi.unstubAllGlobals();
});

describe("useSseStream team scope", () => {
  it("reconnects with team query/header and discards the old scope response", async () => {
    syncTeamScopeIdentity({ id: "root", role: "admin", team_id: null });
    setTeamScope("team-blue");
    let resolveOld!: (response: Response) => void;
    const oldResponse = new Promise<Response>((resolve) => {
      resolveOld = resolve;
    });
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => oldResponse)
      .mockImplementation(async () => new Response(new ReadableStream<Uint8Array>(), {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      }));
    vi.stubGlobal("fetch", fetchMock);
    const onMessage = vi.fn();
    const onOpen = vi.fn();

    const { rerender, unmount } = renderHook(
      ({ teamId }) => useSseStream({ path: "/events/stream", teamId, onMessage, onOpen }),
      { initialProps: { teamId: "team-blue" as string | null } },
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    const oldSignal = fetchMock.mock.calls[0]?.[1]?.signal as AbortSignal;

    act(() => {
      setTeamScope("team-red");
      rerender({ teamId: "team-red" });
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const newUrl = new URL(String(fetchMock.mock.calls[1]?.[0]));
    const newHeaders = new Headers(fetchMock.mock.calls[1]?.[1]?.headers);
    expect(newUrl.searchParams.get("team_id")).toBe("team-red");
    expect(newHeaders.get("X-AILA-Team-ID")).toBe("team-red");
    expect(oldSignal.aborted).toBe(true);

    resolveOld(new Response("event: investigation.status_changed\ndata: old-scope\n\n", {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    }));
    await waitFor(() => expect(onOpen).toHaveBeenCalledOnce());

    expect(new URL(String(fetchMock.mock.calls[0]?.[0])).searchParams.get("team_id")).toBe("team-blue");
    expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get("X-AILA-Team-ID")).toBe("team-blue");
    expect(onMessage).not.toHaveBeenCalled();
    unmount();
  });
});
