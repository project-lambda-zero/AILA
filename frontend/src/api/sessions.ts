import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";

import { ApiError, apiFetch, authorizedFetch } from "./client";
import type { OperationResult, SessionOperationAction } from "./operations";
import { SseParser } from "./sse";

export interface OperationInvocationResponse {
  action: SessionOperationAction | null;
  result: OperationResult;
  message: SessionMessage | null;
}

export interface SessionMessage {
  message_id: string;
  role: "user" | "assistant" | "system";
  content: string;
  run_id?: string | null;
  created_at?: string;
  actions?: SessionOperationAction[];
}

export interface SessionSummary {
  session_id: string;
  user_id: string;
  title: string;
  created_at: string;
  archived_at?: string | null;
  last_message_at?: string | null;
  last_message_preview?: string | null;
  message_count: number;
}

export interface SessionListResponse {
  total: number;
  items: SessionSummary[];
}

export interface SessionResponse {
  session_id: string;
  user_id: string;
  title: string;
  created_at: string;
  archived_at?: string | null;
}

/** GET /sessions/{id}/messages -- backend returns PaginatedResponse[SessionMessageResponse].
 *  Messages live under `items`, NOT a `messages` key. */
export interface SessionMessagesResponse {
  total: number;
  page: number;
  page_size: number;
  pages: number;
  items: SessionMessage[];
}

const SESSION_PAGE_SIZE = 50;

export function useSessions(archived = false) {
  return useQuery<SessionListResponse>({
    queryKey: ["sessions", archived ? "archived" : "active"],
    queryFn: () => apiFetch<SessionListResponse>(
      `/sessions?page=1&page_size=${SESSION_PAGE_SIZE}&archived=${archived}`,
    ),
    staleTime: 10_000,
  });
}

export function useSession(sessionId: string | null) {
  return useQuery<SessionResponse>({
    queryKey: ["sessions", sessionId, "detail"],
    queryFn: () => apiFetch<SessionResponse>(`/sessions/${sessionId}`),
    enabled: Boolean(sessionId),
    staleTime: 10_000,
    retry: (failures, error) => (
      !(error instanceof ApiError && error.status === 404) && failures < 3
    ),
  });
}

/** Messages per page; matches the backend default. */
const SESSION_MESSAGE_PAGE_SIZE = 50;

function fetchSessionMessagePage(sessionId: string | null, page: number) {
  return apiFetch<SessionMessagesResponse>(
    `/sessions/${sessionId}/messages?page=${page}&page_size=${SESSION_MESSAGE_PAGE_SIZE}`,
  );
}

async function fetchLatestSessionMessagePage(
  sessionId: string | null,
  guess: number,
): Promise<SessionMessagesResponse> {
  const first = await fetchSessionMessagePage(sessionId, guess);
  if (first.pages === guess || first.pages === 0) return first;
  return fetchSessionMessagePage(sessionId, first.pages);
}

/** Latest-page message query. The previous response's `pages` (cached under the
 *  same key) selects the page requested first; one follow-up request corrects it
 *  when the thread grew or shrank across a page boundary. Initial loads, explicit
 *  refetches, mutation completion, and platform events drive updates. */
export function useSessionMessages(sessionId: string | null) {
  const qc = useQueryClient();
  return useQuery<SessionMessagesResponse>({
    queryKey: ["sessions", sessionId, "messages"],
    queryFn: async () => {
      const cached = qc.getQueryData<SessionMessagesResponse>(["sessions", sessionId, "messages"]);
      const guess = Math.max(cached?.pages ?? 1, 1);
      return fetchLatestSessionMessagePage(sessionId, guess);
    },
    enabled: Boolean(sessionId),
    staleTime: 5_000,
    notifyOnChangeProps: ["data", "error"],
  });
}

type SessionHistoryPage = SessionMessagesResponse & { latestPage: number };
type SessionHistoryPageParam = number | "latest";
type SessionHistoryData = InfiniteData<SessionHistoryPage, SessionHistoryPageParam>;

function flattenSessionHistory(data: SessionHistoryData): SessionMessagesResponse {
  const byId = new Map<string, SessionMessage>();
  for (const page of [...data.pages].reverse()) {
    for (const message of page.items) byId.set(message.message_id, message);
  }
  const latest = data.pages[0];
  return {
    total: latest?.total ?? 0,
    page: latest?.latestPage ?? 1,
    page_size: latest?.page_size ?? SESSION_MESSAGE_PAGE_SIZE,
    pages: latest?.pages ?? 0,
    items: Array.from(byId.values()),
  };
}

/** Latest-first objective history. Older pages append to the infinite query's
 * internal list and are reversed only for display, so prepends keep stable IDs.
 * A refetch refreshes every loaded page. If the latest page advances, the first
 * result consolidates refreshed intermediate pages through the old latest page;
 * subsequent refetched pages therefore retain every loaded message without
 * duplicates when a refetch crosses a pagination boundary. */
export function useSessionMessageHistory(sessionId: string | null) {
  const qc = useQueryClient();
  const queryKey = ["sessions", sessionId, "message-history"] as const;
  return useInfiniteQuery({
    queryKey,
    queryFn: async ({ pageParam }): Promise<SessionHistoryPage> => {
      if (typeof pageParam === "number") {
        const page = await fetchSessionMessagePage(sessionId, pageParam);
        return { ...page, latestPage: page.page };
      }
      const cached = qc.getQueryData<SessionHistoryData>(queryKey);
      const cachedLatest = cached?.pages[0];
      const cachedLatestOnly = qc.getQueryData<SessionMessagesResponse>(["sessions", sessionId, "messages"]);
      const guess = Math.max(cachedLatest?.latestPage ?? cachedLatestOnly?.pages ?? 1, 1);
      const latest = await fetchLatestSessionMessagePage(sessionId, guess);
      const previousLatestPage = cachedLatest?.latestPage ?? 0;
      if (previousLatestPage > 0 && latest.page > previousLatestPage) {
        const intermediate: SessionMessagesResponse[] = [];
        for (let page = previousLatestPage; page < latest.page; page += 1) {
          intermediate.push(await fetchSessionMessagePage(sessionId, page));
        }
        return {
          ...latest,
          page: previousLatestPage,
          latestPage: latest.page,
          items: [...intermediate, latest].flatMap((page) => page.items),
        };
      }
      return { ...latest, latestPage: latest.page };
    },
    initialPageParam: "latest" as SessionHistoryPageParam,
    getNextPageParam: (lastPage: SessionHistoryPage) => lastPage.page > 1 ? lastPage.page - 1 : undefined,
    select: flattenSessionHistory,
    enabled: Boolean(sessionId),
    staleTime: 5_000,
  });
}

export function useCreateSession() {
  const qc = useQueryClient();
  return useMutation<SessionResponse, Error, { title?: string }>({
    mutationFn: (body) =>
      apiFetch<SessionResponse>("/sessions", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["sessions"] });
    },
  });
}

export interface SessionUpdateInput {
  title?: string;
  archived?: boolean;
}

export interface SessionExport {
  session: SessionResponse;
  messages: SessionMessage[];
}

export function useUpdateSession() {
  const qc = useQueryClient();
  return useMutation<SessionResponse, Error, { sessionId: string; input: SessionUpdateInput }>({
    mutationFn: ({ sessionId, input }) => apiFetch<SessionResponse>(`/sessions/${sessionId}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["sessions"] }),
  });
}

export function useDeleteSession() {
  const qc = useQueryClient();
  return useMutation<{ deleted: string }, Error, string>({
    mutationFn: (sessionId) => apiFetch<{ deleted: string }>(`/sessions/${sessionId}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["sessions"] }),
  });
}

export async function exportSession(sessionId: string): Promise<SessionExport> {
  return apiFetch<SessionExport>(`/sessions/${sessionId}/export`);
}

export interface SessionStreamOptions {
  idempotencyKey: string;
  signal?: AbortSignal;
  onToken?: (token: string) => void;
}

function parsedSessionMessage(value: unknown): SessionMessage {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("AILA returned an invalid streaming message.");
  }
  const item = value as Record<string, unknown>;
  if (
    typeof item.message_id !== "string"
    || !["user", "assistant", "system"].includes(String(item.role))
    || typeof item.content !== "string"
  ) {
    throw new Error("AILA returned an invalid streaming message.");
  }
  return {
    message_id: item.message_id,
    role: item.role as SessionMessage["role"],
    content: item.content,
    run_id: typeof item.run_id === "string" || item.run_id === null ? item.run_id : undefined,
    created_at: typeof item.created_at === "string" ? item.created_at : undefined,
    actions: Array.isArray(item.actions) ? item.actions as SessionOperationAction[] : undefined,
  };
}

export async function streamSessionMessage(
  sessionId: string,
  content: string,
  options: SessionStreamOptions,
): Promise<SessionMessage> {
  const response = await authorizedFetch(`/sessions/${sessionId}/messages`, {
    method: "POST",
    headers: {
      Accept: "text/event-stream",
      "Content-Type": "application/json",
      "Idempotency-Key": options.idempotencyKey,
    },
    body: JSON.stringify({ content }),
    cache: "no-store",
    signal: options.signal,
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new ApiError(response.status, detail || response.statusText);
  }
  if (!response.body || !(response.headers.get("content-type") ?? "").includes("text/event-stream")) {
    throw new Error("AILA did not open the session reply stream.");
  }

  const parser = new SseParser();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let finalMessage: SessionMessage | null = null;
  const streamedParts: string[] = [];
  const consume = (chunk: string): void => {
    for (const event of parser.feed(chunk)) {
      let payload: unknown;
      try {
        payload = JSON.parse(event.data);
      } catch {
        throw new Error("AILA returned an invalid session stream event.");
      }
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        throw new Error("AILA returned an invalid session stream event.");
      }
      const data = payload as Record<string, unknown>;
      if (data.type === "token") {
        if (typeof data.token !== "string") throw new Error("AILA returned an invalid reply token.");
        streamedParts.push(data.token);
        options.onToken?.(data.token);
      } else if (data.type === "done") {
        const message = parsedSessionMessage(data.message);
        if (message.role !== "assistant" && message.role !== "system") {
          throw new Error("AILA returned an invalid final streaming message.");
        }
        finalMessage = message;
      } else if (data.type === "error" || event.event === "error") {
        throw new Error("AILA could not complete the streamed reply.");
      }
    }
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      consume(decoder.decode(value, { stream: true }));
    }
    consume(decoder.decode());
    consume("\n\n");
  } finally {
    reader.releaseLock();
  }
  const streamedText = streamedParts.join("");
  const durableMessage = finalMessage as SessionMessage | null;
  if (!durableMessage) throw new Error("The session reply stream ended before completion.");
  if (streamedText && streamedText !== durableMessage.content) {
    throw new Error("The streamed reply did not match its durable final message.");
  }
  return durableMessage;
}

export function useStreamSessionMessage(sessionId: string | null) {
  const qc = useQueryClient();
  return useMutation<SessionMessage, Error, {
    content: string;
    idempotencyKey: string;
    sessionId?: string;
    onToken?: (token: string) => void;
    signal?: AbortSignal;
  }>({
    // The override targets a session created in the same tick, before the
    // workstream prop has re-rendered with its new durable session id.
    mutationFn: ({ content, idempotencyKey, sessionId: override, onToken, signal }) => {
      const target = override ?? sessionId;
      if (!target) throw new Error("A session is required before sending a message.");
      return streamSessionMessage(target, content, { idempotencyKey, onToken, signal });
    },
    onSuccess: (_data, vars) => {
      const sid = vars.sessionId ?? sessionId;
      qc.invalidateQueries({ queryKey: ["sessions", sid, "messages"] });
      qc.invalidateQueries({ queryKey: ["sessions"] });
    },
  });
}
