/** Generic worker-task completion, JSON-result, and binary-artifact helpers. */

import { ApiError, apiFetch, authorizedFetch, responseApiError } from "./client";
import { fetchTaskStatus } from "./tasks";

export interface TaskActionResponse {
  task_id: string;
  status: string;
}

const POLL_INTERVAL_MS = 2000;
const FAILED_STATES: Record<string, true> = { failed: true, cancelled: true, dead_letter: true };

interface WorkerRequestOptions {
  signal?: AbortSignal;
}

function taskPath(taskId: string): string {
  return `/tasks/${encodeURIComponent(taskId)}`;
}

function abortError(): DOMException {
  return new DOMException("The operation was aborted.", "AbortError");
}

/** Poll immediately and then every two seconds until the worker succeeds or
 * reaches a terminal failure state. Aborting clears the pending sleep and
 * propagates the same signal to every HTTP request. */
export async function waitForWorkerTask(taskId: string, options: WorkerRequestOptions = {}): Promise<void> {
  const { signal } = options;
  for (;;) {
    if (signal?.aborted) throw abortError();
    const task = await fetchTaskStatus(taskId, { signal });
    if (task.status === "done") return;
    if (FAILED_STATES[task.status] === true) {
      const detail = task.error?.trim();
      throw new Error(`worker task ${taskId} ${task.status}${detail ? `: ${detail}` : ""}`);
    }
    await new Promise<void>((resolve, reject) => {
      const onAbort = (): void => {
        window.clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        reject(abortError());
      };
      const timer = window.setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, POLL_INTERVAL_MS);
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) onAbort();
    });
  }
}

/** Wait for a worker task and return its DataEnvelope-unwrapped JSON result. */
export async function fetchWorkerResult<T>(taskId: string, options: WorkerRequestOptions = {}): Promise<T> {
  await waitForWorkerTask(taskId, options);
  return apiFetch<T>(`${taskPath(taskId)}/result`, { signal: options.signal });
}

function safeFilename(filename: string): string {
  const basename = filename.split(/[\\/]/).pop() ?? "";
  const cleaned = basename.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "_").trim();
  return cleaned === "" || cleaned === "." || cleaned === ".." ? "worker-artifact" : cleaned;
}

/** Wait for a worker task and save its streamed artifact under a local basename. */
export async function downloadWorkerArtifact(taskId: string, filename: string, options: WorkerRequestOptions = {}): Promise<void> {
  await waitForWorkerTask(taskId, options);
  const res = await authorizedFetch(`${taskPath(taskId)}/artifact`, { signal: options.signal });
  if (res.status === 401) {
    throw new ApiError(401, "Session expired -- sign in again.", true);
  }
  if (!res.ok) throw await responseApiError(res);

  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = safeFilename(filename);
    anchor.click();
  } finally {
    URL.revokeObjectURL(url);
  }
}
