import { useQuery } from "@tanstack/react-query";
import type { UseQueryResult } from "@tanstack/react-query";

import type { WorkflowTransition } from "./admin";

import { useAuth } from "./auth";
import { API_BASE, ApiError, apiFetch, apiFetchEnvelope } from "./client";
import { asRecord, readStr } from "./parse";

/** Canonical task detail envelope returned by GET /tasks/{task_id}. */
export interface TaskEnvelope<T> {
  data: T;
  error: null;
  meta: Record<string, unknown>;
}

/** Minimal task projection shared by every UI that polls background work. */
export interface TaskStatusView {
  status: string;
  error: string | null;
}

/** Terminal TaskRecord states; polling must stop on every one of these. */
export const TASK_TERMINAL: Record<string, true> = {
  done: true,
  failed: true,
  cancelled: true,
  dead_letter: true,
};

/** Ordered WorkflowStateTransition audit rows for one operator-visible task. */
export function useTaskTransitions(taskId: string | null): UseQueryResult<WorkflowTransition[]> {
  const id = taskId?.trim() ?? "";
  return useQuery<WorkflowTransition[]>({
    queryKey: ["task", id, "transitions"],
    queryFn: () => apiFetch<WorkflowTransition[]>(`/tasks/${encodeURIComponent(id)}/transitions`),
    enabled: id !== "",
    retry: false,
    refetchOnWindowFocus: false,
  });
}

/** Poll a task to a terminal state. A newly-enqueued row can briefly 404. */
export function useTaskStatus(taskId: string | null) {
  return useQuery({
    queryKey: ["task", taskId],
    queryFn: () => fetchTaskStatus(taskId ?? ""),
    enabled: taskId !== null,
    retry: (count, error) => error instanceof ApiError && error.status === 404 && count < 5,
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status && TASK_TERMINAL[status] ? false : 2000;
    },
  });
}

/** Fetch the successful task's structured result metadata. */
export function fetchTaskResult(taskId: string): Promise<unknown> {
  return apiFetch<unknown>(`/tasks/${encodeURIComponent(taskId)}/result`);
}

function responseFilename(header: string | null): string | null {
  if (!header) return null;
  const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(header)?.[1];
  if (utf8) {
    try {
      return decodeURIComponent(utf8.replace(/^"|"$/g, ""));
    } catch {
      return utf8.replace(/^"|"$/g, "");
    }
  }
  return /filename="([^"]+)"/i.exec(header)?.[1] ?? /filename=([^;]+)/i.exec(header)?.[1]?.trim() ?? null;
}

/** Download a task artifact without decoding its bytes as JSON or UTF-8. */
export async function downloadTaskArtifact(taskId: string, fallbackFilename: string): Promise<void> {
  const token = useAuth.getState().token;
  const response = await fetch(`${API_BASE}/tasks/${encodeURIComponent(taskId)}/artifact`, {
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
  });
  if (response.status === 401) {
    useAuth.getState().logout();
    throw new ApiError(401, "Session expired -- sign in again.");
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new ApiError(response.status, detail || response.statusText);
  }

  const blob = await response.blob();
  const filename = responseFilename(response.headers.get("content-disposition")) ?? fallbackFilename;
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Resolve result metadata first, then fetch the artifact exactly once. */
export async function downloadTaskResultArtifact(taskId: string, fallbackFilename: string): Promise<void> {
  const result = asRecord(await fetchTaskResult(taskId));
  const filename = result
    ? readStr(result, "filename") ?? readStr(result, "file_name") ?? readStr(result, "artifact_filename")
    : null;
  await downloadTaskArtifact(taskId, filename ?? fallbackFilename);
}

/** Fetch and unwrap one task status without exposing transport metadata to pollers. */
export async function fetchTaskStatus(taskId: string): Promise<TaskStatusView> {
  const envelope = await apiFetchEnvelope<TaskEnvelope<TaskStatusView>>(`/tasks/${encodeURIComponent(taskId)}`);
  return envelope.data;
}
