import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useSessionMessageHistory, useSessionMessages, useSessions, downloadSessionAttachment, type SessionListResponse, type SessionMessagesResponse } from "./sessions";
import { ApiError } from "./client";

type FetchInput = RequestInfo | URL;

const SESSION_ID = "synthetic-session";
const MESSAGES_PATH = `/sessions/${SESSION_ID}/messages`;
const MESSAGES_KEY = ["sessions", SESSION_ID, "messages"];

const clients: QueryClient[] = [];

function requestUrl(input: FetchInput): URL {
  if (typeof input === "string") return new URL(input, "http://localhost");
  if (input instanceof URL) return input;
  return new URL(input.url);
}

/** Session messages route mirroring the backend contract: 1-based page, page_size
 *  clamped by the caller, `pages` = ceil(total / page_size) or 0, ascending items.
 *  `count` is read per request so a test can grow or shrink the thread. */
function stubMessagesRoute(count: () => number, status = 200) {
  const fetchMock = vi.fn(async (input: FetchInput) => {
    const url = requestUrl(input);
    if (url.pathname !== MESSAGES_PATH) return new Response("{}", { status: 404 });
    if (status !== 200) return new Response("{}", { status });
    const total = count();
    const page = Number(url.searchParams.get("page") ?? 1);
    const pageSize = Number(url.searchParams.get("page_size") ?? 50);
    const start = (page - 1) * pageSize;
    const size = Math.max(0, Math.min(pageSize, total - start));
    const body: SessionMessagesResponse = {
      total,
      page,
      page_size: pageSize,
      pages: total > 0 ? Math.ceil(total / pageSize) : 0,
      items: Array.from({ length: size }, (_, i) => ({
        message_id: `m${start + i}`,
        role: "user" as const,
        content: `message-${start + i}`,
        actions: [],
      })),
    };
    return new Response(JSON.stringify({ data: body, error: null, meta: {} }), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function requestedPages(fetchMock: { mock: { calls: [FetchInput, RequestInit?][] } }): number[] {
  return fetchMock.mock.calls
    .filter(([input]) => requestUrl(input).pathname === MESSAGES_PATH)
    .map(([input]) => Number(requestUrl(input).searchParams.get("page") ?? 1));
}

function renderWithClient() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  const rendered = renderHook(() => useSessionMessages(SESSION_ID), { wrapper: Wrapper });
  return { ...rendered, client };
}

function renderMessageHistoryWithClient() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  const rendered = renderHook(() => useSessionMessageHistory(SESSION_ID), { wrapper: Wrapper });
  return { ...rendered, client };
}

function renderSessionsWithClient() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  return renderHook(() => useSessions(), { wrapper: Wrapper });
}

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
});

describe("useSessions page-bounded history", () => {
  it("loads only the first page instead of eagerly prefetching every session", async () => {
    const total = 121;
    const fetchMock = vi.fn(async (input: FetchInput) => {
      const url = requestUrl(input);
      if (url.pathname !== "/sessions") return new Response("{}", { status: 404 });
      const page = Number(url.searchParams.get("page") ?? 1);
      const pageSize = Number(url.searchParams.get("page_size") ?? 50);
      const start = (page - 1) * pageSize;
      const size = Math.max(0, Math.min(pageSize, total - start));
      const body: SessionListResponse = {
        total,
        items: Array.from({ length: size }, (_, index) => {
          const sessionNumber = start + index + 1;
          return {
            session_id: `session-${sessionNumber}`,
            user_id: "user-1",
            title: `Research ${sessionNumber}`,
            created_at: new Date(2026, 0, 1, 0, 0, -sessionNumber).toISOString(),
            message_count: 1,
          };
        }),
      };
      return new Response(JSON.stringify({ data: body, error: null, meta: {} }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderSessionsWithClient();

    await waitFor(() => expect(result.current.data?.items).toHaveLength(50));
    expect(result.current.data?.total).toBe(total);
    expect(result.current.data?.items.at(-1)?.session_id).toBe("session-50");
    expect(fetchMock.mock.calls.map(([input]) => Number(requestUrl(input).searchParams.get("page")))).toEqual([1]);
  });
});

describe("useSessionMessageHistory earlier pages", () => {
  it("starts at the latest page, prepends older messages, and keeps all IDs unique across refetches", async () => {
    let total = 72;
    const fetchMock = stubMessagesRoute(() => total);
    const { result } = renderMessageHistoryWithClient();

    await waitFor(() => expect(result.current.data?.items).toHaveLength(22));
    expect(result.current.data?.items[0].content).toBe("message-50");
    expect(result.current.data?.items.at(-1)?.content).toBe("message-71");
    expect(result.current.hasNextPage).toBe(true);
    expect(requestedPages(fetchMock)).toEqual([1, 2]);

    await act(async () => {
      await result.current.fetchNextPage();
    });
    await waitFor(() => expect(result.current.data?.items).toHaveLength(72));
    expect(result.current.data?.items[0].content).toBe("message-0");
    expect(result.current.hasNextPage).toBe(false);

    let before = requestedPages(fetchMock).length;
    await act(async () => {
      await result.current.refetch();
    });
    expect(requestedPages(fetchMock).slice(before)).toEqual([2, 1]);
    expect(result.current.data?.items).toHaveLength(72);
    expect(new Set(result.current.data?.items.map((message) => message.message_id)).size).toBe(72);

    total = 122;
    before = requestedPages(fetchMock).length;
    await act(async () => {
      await result.current.refetch();
    });
    expect(requestedPages(fetchMock).slice(before)).toEqual([2, 3, 2, 1]);
    await waitFor(() => expect(result.current.data?.items).toHaveLength(122));
    expect(result.current.data?.items[0].content).toBe("message-0");
    expect(result.current.data?.items.at(-1)?.content).toBe("message-121");
    expect(new Set(result.current.data?.items.map((message) => message.message_id)).size).toBe(122);
  });
});

describe("useSessionMessages latest-page delivery", () => {
  it.each([
    { count: 0, page: 1, items: 0 },
    { count: 1, page: 1, items: 1 },
    { count: 50, page: 1, items: 50 },
    { count: 51, page: 2, items: 1 },
    { count: 100, page: 2, items: 50 },
    { count: 101, page: 3, items: 1 },
  ])("delivers the latest page for $count messages", async ({ count, page, items }) => {
    stubMessagesRoute(() => count);
    const { result } = renderWithClient();

    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(result.current.data?.total).toBe(count);
    expect(result.current.data?.page).toBe(page);
    expect(result.current.data?.items).toHaveLength(items);
    expect(result.current.data?.items.at(-1)?.content).toBe(
      count > 0 ? `message-${count - 1}` : undefined,
    );
  });

  it("issues exactly one request per steady-state refetch", async () => {
    const fetchMock = stubMessagesRoute(() => 101);
    const { result, client } = renderWithClient();
    await waitFor(() => expect(result.current.data?.page).toBe(3));
    expect(requestedPages(fetchMock)).toEqual([1, 3]);

    const before = requestedPages(fetchMock).length;
    await act(async () => {
      await client.refetchQueries({ queryKey: MESSAGES_KEY });
    });

    expect(requestedPages(fetchMock).slice(before)).toEqual([3]);
    expect(result.current.data?.page).toBe(3);
  });

  it("follows the thread onto a new page when messages cross a boundary", async () => {
    let total = 100;
    const fetchMock = stubMessagesRoute(() => total);
    const { result, client } = renderWithClient();
    await waitFor(() => expect(result.current.data?.page).toBe(2));

    total = 101;
    const before = requestedPages(fetchMock).length;
    await act(async () => {
      await client.refetchQueries({ queryKey: MESSAGES_KEY });
    });

    expect(requestedPages(fetchMock).slice(before)).toEqual([2, 3]);
    await waitFor(() => expect(result.current.data?.page).toBe(3));
    expect(result.current.data?.items.map((m) => m.content)).toEqual(["message-100"]);
  });

  it("falls back to the new last page when the thread shrinks", async () => {
    let total = 101;
    const fetchMock = stubMessagesRoute(() => total);
    const { result, client } = renderWithClient();
    await waitFor(() => expect(result.current.data?.page).toBe(3));

    total = 50;
    const before = requestedPages(fetchMock).length;
    await act(async () => {
      await client.refetchQueries({ queryKey: MESSAGES_KEY });
    });

    expect(requestedPages(fetchMock).slice(before)).toEqual([3, 1]);
    await waitFor(() => expect(result.current.data?.page).toBe(1));
    expect(result.current.data?.items).toHaveLength(50);
  });

  it("does not configure polling for latest-page or infinite-history queries", async () => {
    stubMessagesRoute(() => 51);
    const latest = renderWithClient();
    await waitFor(() => expect(latest.result.current.data?.page).toBe(2));
    const latestOptions = latest.client.getQueryCache().find({ queryKey: MESSAGES_KEY })?.options;
    expect(latestOptions && "refetchInterval" in latestOptions ? latestOptions.refetchInterval : undefined).toBeUndefined();
    latest.unmount();

    const history = renderMessageHistoryWithClient();
    await waitFor(() => expect(history.result.current.data?.items).toHaveLength(1));
    const historyKey = ["sessions", SESSION_ID, "message-history"];
    const historyOptions = history.client.getQueryCache().find({ queryKey: historyKey })?.options;
    expect(historyOptions && "refetchInterval" in historyOptions ? historyOptions.refetchInterval : undefined).toBeUndefined();
  });

  it("propagates a failed messages request as a query error", async () => {
    stubMessagesRoute(() => 0, 500);
    const { result } = renderWithClient();

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
  });
});

describe("session attachment downloads", () => {
  it("uses the authenticated download route and safely decodes the server filename", async () => {
    const fetchMock = vi.fn(async (_input: FetchInput) => new Response("evidence", {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": "attachment; filename*=UTF-8''case%20notes.pdf",
      },
    }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await downloadSessionAttachment("attachment/1", "fallback.txt");
    expect(requestUrl(fetchMock.mock.calls[0][0]).pathname).toBe("/sessions/attachments/attachment%2F1/download");
    expect(await result.blob.text()).toBe("evidence");
    expect(result.filename).toBe("case notes.pdf");
    expect(result.mediaType).toBe("application/pdf");
  });

  it("keeps the fallback for malformed filenames and propagates denied downloads", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(new Response(new Blob(["x"]), {
        status: 200,
        headers: { "Content-Disposition": "attachment; filename*=UTF-8''%E0%A4%A" },
      }))
      .mockResolvedValueOnce(new Response("denied", { status: 403 })));
    const downloaded = await downloadSessionAttachment("attachment-1", "notes.txt");
    expect(downloaded.filename).toBe("notes.txt");
    const denial = downloadSessionAttachment("attachment-2");
    await expect(denial).rejects.toBeInstanceOf(ApiError);
    await expect(denial).rejects.toMatchObject({ status: 403 });
  });
});
