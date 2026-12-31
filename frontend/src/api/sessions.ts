import { useEffect, useMemo } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";

import { ApiError, apiFetch, authorizedFetch } from "./client";
import type { OperationResult, SessionOperationAction } from "./operations";

export interface OperationInvocationResponse {
  action: SessionOperationAction | null;
  result: OperationResult;
  message: SessionMessage | null;
}

export type SessionTurnStatus =
  | "queued"
  | "running"
  | "waiting_for_user"
  | "cancelling"
  | "completed"
  | "failed"
  | "cancelled";

export interface SessionTurn {
  turn_id: string;
  session_id: string;
  idempotency_key: string;
  user_message_id: string;
  assistant_message_id: string | null;
  status: SessionTurnStatus;
  attempt: number;
  task_id: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
  started_at: string | null;
  completed_at: string | null;
  parent_turn_id?: string | null;
  branch_kind?: "submit" | "edit" | "regenerate";
}

export interface SessionTurnSubmission {
  turn: SessionTurn;
  message: SessionMessage;
  cursor: number;
  created: boolean;
  active_turn_id?: string;
}

export interface SessionTurnAlternative {
  turn: SessionTurn;
  user_message: SessionMessage;
  assistant_message: SessionMessage | null;
  alternative_index: number;
  alternative_count: number;
  selected: boolean;
}

export interface SessionTurnAlternativesResponse {
  session_id: string;
  source_turn_id: string;
  parent_turn_id: string | null;
  active_turn_id: string | null;
  selected_turn_id: string | null;
  items: SessionTurnAlternative[];
}

export interface SessionBranchSelection {
  session_id: string;
  active_turn_id: string;
  cursor: number;
  changed: boolean;
}

export interface SessionTurnDetail {
  turn: SessionTurn;
  pending_question: SessionQuestion | null;
  cursor: number;
}

export interface SessionTurnState {
  active: SessionTurn | null;
  latest: SessionTurn | null;
  cursor?: number;
}

export interface SessionAttachmentMetadata {
  attachment_id: string;
  filename: string;
  media_type: string;
  size_bytes: number;
  sha256: string;
  status: "parsing" | "ready" | "failed";
  chunk_count: number;
  character_count?: number;
  error: string | null;
  session_id?: string | null;
  message_id?: string | null;
  created_at?: string | null;
  expires_at?: string | null;
}

export interface SessionQuestionOption {
  id: string;
  label: string;
  description: string;
}

export interface SessionQuestionAnswer {
  selected_option_ids: string[];
  freeform_text: string | null;
  decline: boolean;
  cancel: boolean;
}

export type SessionQuestionAnswerInput = Pick<SessionQuestionAnswer, "selected_option_ids" | "freeform_text">;

export interface SessionQuestion {
  question_id: string;
  turn_id: string;
  provider_tool_call_id: string;
  prompt: string;
  options: SessionQuestionOption[];
  allow_freeform: boolean;
  multi_select: boolean;
  dismissible: boolean;
  status: "pending" | "answered" | "declined" | "cancelled";
  response: SessionQuestionAnswer | null;
  created_at: string;
  updated_at: string;
  settled_at: string | null;
}

export interface SessionMessage {
  message_id: string;
  turn_id?: string | null;
  role: "user" | "assistant" | "system";
  content: string;
  parts?: Array<Record<string, unknown>>;
  attachments?: SessionAttachmentMetadata[];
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
  active_turn_id?: string | null;
  active_turn_status?: SessionTurnStatus | null;
  latest_turn_id?: string | null;
  latest_turn_status?: SessionTurnStatus | null;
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
  active_turn_id?: string | null;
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

type SessionListPage = SessionListResponse & { page: number };
type SessionListData = InfiniteData<SessionListPage, number>;

function flattenSessionList(data: SessionListData): SessionListResponse {
  const byId = new Map<string, SessionSummary>();
  for (const page of data.pages) {
    for (const session of page.items) byId.set(session.session_id, session);
  }
  return { total: data.pages.at(-1)?.total ?? 0, items: Array.from(byId.values()) };
}

export function useSessions(archived = false) {
  return useInfiniteQuery({
    queryKey: ["sessions", archived ? "archived" : "active"],
    queryFn: ({ pageParam }): Promise<SessionListPage> => apiFetch<SessionListResponse>(
      `/sessions?page=${pageParam}&page_size=${SESSION_PAGE_SIZE}&archived=${archived}`,
    ).then((response) => ({ ...response, page: pageParam })),
    initialPageParam: 1,
    getNextPageParam: (lastPage: SessionListPage, _pages: SessionListPage[], lastPageParam: number) => (
      lastPage.items.length === SESSION_PAGE_SIZE && lastPageParam * SESSION_PAGE_SIZE < lastPage.total
        ? lastPageParam + 1
        : undefined
    ),
    select: flattenSessionList,
    staleTime: 10_000,
    refetchInterval: (query) => query.state.data?.pages.some((page) => page.items.some((session) => (
      session.active_turn_status === "queued"
      || session.active_turn_status === "running"
      || session.active_turn_status === "waiting_for_user"
      || session.active_turn_status === "cancelling"
    ))) ? 2_000 : false,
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

export interface PendingSessionOperation {
  action: SessionOperationAction;
  createdAt?: string;
}

const OPEN_OPERATION_STATUSES: Readonly<Record<string, true>> = {
  pending: true,
  pending_approval: true,
  ready: true,
  requires_ui: true,
  running: true,
};

export function collectPendingSessionOperations(messages: readonly SessionMessage[]): PendingSessionOperation[] {
  const pending: PendingSessionOperation[] = [];
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const action of message.actions ?? []) {
      if (OPEN_OPERATION_STATUSES[action.status]) pending.push({ action, createdAt: message.created_at });
    }
  }
  return pending.reverse();
}

/** Complete server-owned open-operation history for backlog surfaces. Pages are
 * traversed explicitly rather than presenting the latest message page as all work. */
export function useSessionPendingOperations(sessionId: string | null) {
  const history = useSessionMessageHistory(sessionId);
  useEffect(() => {
    if (!history.hasNextPage || history.isFetchingNextPage || history.isError) return;
    void history.fetchNextPage();
  }, [history.hasNextPage, history.isFetchingNextPage, history.isError, history.fetchNextPage]);
  const pending = useMemo(
    () => collectPendingSessionOperations(history.data?.items ?? []),
    [history.data?.items],
  );
  return { ...history, data: pending, complete: !history.hasNextPage };
}

export function useCreateSession() {
  const qc = useQueryClient();
  return useMutation<SessionResponse, Error, { title?: string; idempotencyKey?: string; signal?: AbortSignal }>({
    mutationFn: ({ idempotencyKey = crypto.randomUUID(), signal, ...body }) =>
      apiFetch<SessionResponse>("/sessions", {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
        body: JSON.stringify(body),
        signal,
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

export function useSessionTurns(sessionId: string | null) {
  return useQuery<SessionTurnState>({
    queryKey: ["sessions", sessionId, "turns"],
    queryFn: () => apiFetch<SessionTurnState>(`/sessions/${encodeURIComponent(sessionId ?? "")}/turns`),
    enabled: Boolean(sessionId),
    staleTime: 0,
  });
}

export async function getSessionTurn(sessionId: string, turnId: string, signal?: AbortSignal): Promise<SessionTurnDetail> {
  return apiFetch<SessionTurnDetail>(
    `/sessions/${encodeURIComponent(sessionId)}/turns/${encodeURIComponent(turnId)}`,
    { signal },
  );
}

export function useSessionTurn(sessionId: string | null, turnId: string | null) {
  return useQuery<SessionTurnDetail>({
    queryKey: ["sessions", sessionId, "turn", turnId],
    queryFn: ({ signal }) => getSessionTurn(sessionId ?? "", turnId ?? "", signal),
    enabled: Boolean(sessionId && turnId),
    staleTime: 0,
  });
}

export interface SubmitSessionMessageInput {
  content: string;
  attachmentIds?: readonly string[];
  idempotencyKey: string;
  sessionId?: string;
  signal?: AbortSignal;
}

async function parseTurnSubmission(response: Response): Promise<SessionTurnSubmission> {
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new ApiError(response.status, detail || response.statusText);
  }
  if (response.status !== 202) {
    throw new Error(`AILA returned ${response.status} instead of accepting a durable session turn.`);
  }
  const body = await response.json() as { data?: SessionTurnSubmission } | SessionTurnSubmission;
  const submission = "data" in body ? body.data : body;
  if (!submission || !("turn" in submission) || !submission.turn || !submission.message || !Number.isSafeInteger(submission.cursor) || typeof submission.created !== "boolean") {
    throw new Error("AILA returned an invalid session turn submission.");
  }
  return submission;
}

/** Submit durable work. Completion is observed only through turn state/events. */
export async function submitSessionMessage(
  sessionId: string,
  input: SubmitSessionMessageInput,
): Promise<SessionTurnSubmission> {
  const response = await authorizedFetch(`/sessions/${encodeURIComponent(sessionId)}/messages`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      "Idempotency-Key": input.idempotencyKey,
    },
    body: JSON.stringify({ content: input.content, attachment_ids: input.attachmentIds ?? [] }),
    cache: "no-store",
    signal: input.signal,
  });
  return parseTurnSubmission(response);
}

export interface EditSessionTurnInput {
  content: string;
  attachmentIds?: readonly string[] | null;
  idempotencyKey: string;
  signal?: AbortSignal;
}

export async function editSessionTurn(sessionId: string, turnId: string, input: EditSessionTurnInput): Promise<SessionTurnSubmission> {
  const response = await authorizedFetch(`/sessions/${encodeURIComponent(sessionId)}/turns/${encodeURIComponent(turnId)}/edit`, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json", "Idempotency-Key": input.idempotencyKey },
    body: JSON.stringify({
      content: input.content,
      ...(input.attachmentIds === undefined ? {} : { attachment_ids: input.attachmentIds }),
    }),
    cache: "no-store",
    signal: input.signal,
  });
  return parseTurnSubmission(response);
}

export async function regenerateSessionTurn(sessionId: string, turnId: string, idempotencyKey: string): Promise<SessionTurnSubmission> {
  const response = await authorizedFetch(`/sessions/${encodeURIComponent(sessionId)}/turns/${encodeURIComponent(turnId)}/regenerate`, {
    method: "POST",
    headers: { Accept: "application/json", "Idempotency-Key": idempotencyKey },
    cache: "no-store",
  });
  return parseTurnSubmission(response);
}

export function useSessionTurnAlternatives(sessionId: string | null, turnId: string | null, enabled = true) {
  return useQuery<SessionTurnAlternativesResponse>({
    queryKey: ["sessions", sessionId, "turn-alternatives", turnId],
    queryFn: ({ signal }) => {
      if (!sessionId || !turnId) throw new Error("A session turn is required to load alternatives.");
      return apiFetch<SessionTurnAlternativesResponse>(
        `/sessions/${encodeURIComponent(sessionId)}/turns/${encodeURIComponent(turnId)}/alternatives`,
        { cache: "no-store", signal },
      );
    },
    enabled: enabled && sessionId !== null && turnId !== null,
    staleTime: 0,
  });
}

export async function selectSessionBranch(sessionId: string, turnId: string): Promise<SessionBranchSelection> {
  return apiFetch<SessionBranchSelection>(
    `/sessions/${encodeURIComponent(sessionId)}/branches/${encodeURIComponent(turnId)}/select`,
    { method: "POST" },
  );
}

export function useSubmitSessionMessage(sessionId: string | null) {
  const qc = useQueryClient();
  return useMutation<SessionTurnSubmission, Error, SubmitSessionMessageInput>({
    mutationFn: (input) => {
      const target = input.sessionId ?? sessionId;
      if (!target) throw new Error("A session is required before sending a message.");
      return submitSessionMessage(target, input);
    },
    onSuccess: (_submission, input) => {
      const target = input.sessionId ?? sessionId;
      void qc.invalidateQueries({ queryKey: ["sessions", target, "messages"] });
      void qc.invalidateQueries({ queryKey: ["sessions", target, "message-history"] });
      void qc.invalidateQueries({ queryKey: ["sessions", target, "turns"] });
      void qc.invalidateQueries({ queryKey: ["sessions", "active"] });
    },
  });
}

export async function cancelSessionTurn(sessionId: string, turnId: string, expectedAttempt?: number): Promise<SessionTurnDetail> {
  return apiFetch<SessionTurnDetail>(
    `/sessions/${encodeURIComponent(sessionId)}/turns/${encodeURIComponent(turnId)}/cancel`,
    { method: "POST", body: JSON.stringify(expectedAttempt === undefined ? {} : { expected_attempt: expectedAttempt }) },
  );
}

/** A null answer is an explicit dismissal, never an empty answer. */
export async function respondToSessionQuestion(
  sessionId: string,
  turnId: string,
  questionId: string,
  answer: SessionQuestionAnswerInput | null,
): Promise<{ question: SessionQuestion; turn: SessionTurn }> {
  const base = `/sessions/${encodeURIComponent(sessionId)}/turns/${encodeURIComponent(turnId)}/questions/${encodeURIComponent(questionId)}`;
  return apiFetch<{ question: SessionQuestion; turn: SessionTurn }>(
    `${base}/${answer === null ? "decline" : "answer"}`,
    { method: "POST", body: JSON.stringify(answer === null ? { declined: true } : answer) },
  );
}

export async function stageSessionAttachment(file: File, signal?: AbortSignal): Promise<SessionAttachmentMetadata> {
  const body = new FormData();
  body.append("file", file, file.name);
  return apiFetch<SessionAttachmentMetadata>("/sessions/attachments", {
    method: "POST",
    body,
    cache: "no-store",
    signal,
  });
}

export async function getSessionAttachment(attachmentId: string, signal?: AbortSignal): Promise<SessionAttachmentMetadata> {
  return apiFetch<SessionAttachmentMetadata>(
    `/sessions/attachments/${encodeURIComponent(attachmentId)}`,
    { cache: "no-store", signal },
  );
}

export interface SessionAttachmentDownload {
  blob: Blob;
  filename: string;
  mediaType: string;
}

export async function downloadSessionAttachment(
  attachmentId: string,
  fallbackFilename = "attachment",
  signal?: AbortSignal,
): Promise<SessionAttachmentDownload> {
  const response = await authorizedFetch(`/sessions/attachments/${encodeURIComponent(attachmentId)}/download`, {
    cache: "no-store",
    signal,
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new ApiError(response.status, detail || response.statusText || "Attachment download failed");
  }
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const encodedName = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
  let filename = fallbackFilename;
  if (encodedName) {
    try {
      filename = decodeURIComponent(encodedName);
    } catch {
      // The fallback remains a safe local name when a server filename is malformed.
    }
  }
  return {
    blob: await response.blob(),
    filename,
    mediaType: response.headers.get("Content-Type") ?? "application/octet-stream",
  };
}

export async function removeSessionAttachment(attachmentId: string): Promise<{ attachment_id: string; removed: boolean }> {
  return apiFetch<{ attachment_id: string; removed: boolean }>(
    `/sessions/attachments/${encodeURIComponent(attachmentId)}`,
    { method: "DELETE" },
  );
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error("Attachment upload was cancelled.");
}

/** Poll only a server-reported parsing state; upload completion is not parse completion. */
export async function awaitReadySessionAttachment(
  initial: SessionAttachmentMetadata,
  onUpdate: (attachment: SessionAttachmentMetadata) => void,
  signal?: AbortSignal,
): Promise<SessionAttachmentMetadata> {
  let current = initial;
  onUpdate(current);
  for (let attempt = 0; current.status === "parsing"; attempt += 1) {
    if (attempt >= 120) throw new Error("Attachment parsing is still in progress. Remove it and try again later.");
    if (signal?.aborted) throw abortError(signal);
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(resolve, 250);
      signal?.addEventListener("abort", () => {
        window.clearTimeout(timer);
        reject(abortError(signal));
      }, { once: true });
    });
    current = await getSessionAttachment(current.attachment_id, signal ?? undefined);
    onUpdate(current);
  }
  if (current.status !== "ready") {
    throw new Error(current.error || `Attachment ${current.filename} could not be parsed.`);
  }
  return current;
}
