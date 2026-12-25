import { useQuery } from "@tanstack/react-query";
import type { UseQueryResult } from "@tanstack/react-query";

import type { WorkflowTransition } from "./admin";
import { apiFetch, apiFetchEnvelope } from "./client";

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

/** Fetch and unwrap one task status without exposing transport metadata to pollers. */
export async function fetchTaskStatus(taskId: string): Promise<TaskStatusView> {
  const envelope = await apiFetchEnvelope<TaskEnvelope<TaskStatusView>>(`/tasks/${encodeURIComponent(taskId)}`);
  return envelope.data;
}
