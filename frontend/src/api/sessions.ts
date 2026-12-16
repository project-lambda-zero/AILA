import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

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

export function useSessions() {
  return useQuery<SessionListResponse>({
    queryKey: ["sessions"],
    queryFn: () => apiFetch<SessionListResponse>("/sessions?page=1&page_size=50"),
    staleTime: 10_000,
  });
}

/** Messages per page; matches the backend default. */
const SESSION_MESSAGE_PAGE_SIZE = 50;

function fetchSessionMessagePage(sessionId: string | null, page: number) {
  return apiFetch<SessionMessagesResponse>(
    `/sessions/${sessionId}/messages?page=${page}&page_size=${SESSION_MESSAGE_PAGE_SIZE}`,
  );
}

/** Latest-page message query. The previous response's `pages` (cached under the
 *  same key) selects the page requested first; one follow-up request corrects it
 *  when the thread grew or shrank across a page boundary. Steady state is one
 *  request per poll; a cold start is two (discovery, then latest page). */
export function useSessionMessages(sessionId: string | null) {
  const qc = useQueryClient();
  return useQuery<SessionMessagesResponse>({
    queryKey: ["sessions", sessionId, "messages"],
    queryFn: async () => {
      const cached = qc.getQueryData<SessionMessagesResponse>(["sessions", sessionId, "messages"]);
      const guess = Math.max(cached?.pages ?? 1, 1);
      const first = await fetchSessionMessagePage(sessionId, guess);
      if (first.pages === guess || first.pages === 0) return first;
      return fetchSessionMessagePage(sessionId, first.pages);
    },
    enabled: Boolean(sessionId),
    staleTime: 5_000,
    refetchInterval: 10_000,
    notifyOnChangeProps: ["data", "error"],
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
