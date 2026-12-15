import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiFetch } from "./client";
import type { OperationResult, SessionOperationAction } from "./operations";

export interface OperationInvocationResponse {
  action: SessionOperationAction | null;
  result: OperationResult;
  message: SessionMessage | null;
}

export interface LayoutContext {
  workstream_id: string;
  module_id: string;
  active_pane_id: string;
  panes: Array<{
    id: string;
    kind: "orchestrator" | "specialist" | "page";
    title: string;
    module_id: string;
    registry_key: string | null;
    section: string | null;
    investigation_id: string | null;
    branch_id: string | null;
    pinned: boolean;
  }>;
}

export interface LayoutAction {
  id: string;
  action: "open" | "split" | "focus" | "close" | "arrange";
  pane_id?: string;
  /** Full visible-pane order for arrange actions. */
  pane_ids?: string[];
  pane?: {
    kind: "specialist" | "page";
    title: string;
    module_id: string;
    registry_key?: string;
    section?: string;
    investigation_id?: string;
    branch_id?: string;
  };
  focus?: boolean;
}

export interface PostSessionMessageRequest {
  content: string;
  /** Posts to a session created in the same tick, before the hook re-binds. */
  sessionId?: string;
  layout_context?: LayoutContext;
}

export interface SessionMessage {
  message_id: string;
  role: "user" | "assistant" | "system";
  content: string;
  run_id?: string | null;
  created_at?: string;
  actions?: SessionOperationAction[];
  layout_actions?: LayoutAction[];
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

export function usePostSessionMessage(sessionId: string | null) {
  const qc = useQueryClient();
  return useMutation<SessionMessage, Error, PostSessionMessageRequest>({
    mutationFn: (body) => {
      const request: { content: string; layout_context?: LayoutContext } = { content: body.content };
      if (body.layout_context) request.layout_context = body.layout_context;
      return apiFetch<SessionMessage>(`/sessions/${body.sessionId ?? sessionId}/messages`, {
        method: "POST",
        body: JSON.stringify(request),
      });
    },
    onSuccess: (_data, vars) => {
      const sid = vars.sessionId ?? sessionId;
      qc.invalidateQueries({ queryKey: ["sessions", sid, "messages"] });
      qc.invalidateQueries({ queryKey: ["sessions"] });
    },
  });
}
