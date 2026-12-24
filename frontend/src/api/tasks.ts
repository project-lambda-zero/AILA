import { apiFetchEnvelope } from "./client";

/** Canonical task detail envelope returned by GET /tasks/{task_id}. */
export interface TaskEnvelope<T> {
  data: T;
  error: null;
  meta: Record<string, unknown>;
}

export interface TaskStatusView {
  status: string;
  error: string | null;
}

/** Fetch and unwrap one task status without exposing transport metadata to pollers. */
export async function fetchTaskStatus(taskId: string): Promise<TaskStatusView> {
  const envelope = await apiFetchEnvelope<TaskEnvelope<TaskStatusView>>(`/tasks/${encodeURIComponent(taskId)}`);
  return envelope.data;
}
