import { useEffect, useRef, useState, type JSX } from "react";
import { useMutation } from "@tanstack/react-query";

import { useQueueVrPdfReport } from "../../../../api/hooks";
import { apiErrDetail } from "../../../../api/parse";
import { TASK_TERMINAL, downloadTaskResultArtifact, useTaskStatus } from "../../../../api/tasks";
import { CtlButton } from "../chrome";
import { H } from "../theme";

const feedback = { fontSize: 14, lineHeight: 1.5, overflowWrap: "anywhere" as const };

type ExportState =
  | { kind: "idle" }
  | { kind: "queueing" }
  | { kind: "polling"; taskId: string }
  | { kind: "downloading"; taskId: string }
  | { kind: "done" }
  | { kind: "failed"; reason: string };

/** Queue, poll, and download a VR PDF; a file is created only after artifact success. */
export function PdfReportExport({ invId, caseId }: { invId: string | null; caseId: string }): JSX.Element {
  const [state, setState] = useState<ExportState>({ kind: "idle" });
  const startedTask = useRef<string | null>(null);
  const queue = useQueueVrPdfReport(invId);
  const taskId = state.kind === "polling" || state.kind === "downloading" ? state.taskId : null;
  const taskQ = useTaskStatus(taskId);
  const download = useMutation({
    mutationFn: (id: string) => downloadTaskResultArtifact(id, `${caseId}.pdf`),
  });
  const { mutate: startDownload } = download;
  const status = taskQ.data?.status;
  const taskError = taskQ.data?.error;
  const pollError = taskQ.error;

  useEffect(() => {
    if (state.kind !== "polling") return;
    if (pollError) {
      setState({ kind: "failed", reason: apiErrDetail(pollError) });
      return;
    }
    if (!status || !TASK_TERMINAL[status]) return;
    if (status !== "done") {
      setState({ kind: "failed", reason: taskError ?? `PDF generation ${status}.` });
      return;
    }
    const id = state.taskId;
    if (startedTask.current === id) return;
    startedTask.current = id;
    setState({ kind: "downloading", taskId: id });
    startDownload(id, {
      onSuccess: () => setState({ kind: "done" }),
      onError: (error) => setState({ kind: "failed", reason: apiErrDetail(error) }),
    });
  }, [state, status, taskError, pollError, startDownload]);

  const busy = state.kind === "queueing" || state.kind === "polling" || state.kind === "downloading";
  const label = state.kind === "queueing" ? "Queueing PDF…"
    : state.kind === "polling" ? "Generating PDF…"
      : state.kind === "downloading" ? "Downloading PDF…"
        : "Export PDF";

  return (
    <>
      <CtlButton
        label={label}
        enabled={Boolean(invId) && !busy}
        onClick={() => {
          setState({ kind: "queueing" });
          queue.mutate(undefined, {
            onSuccess: (response) => setState({ kind: "polling", taskId: response.task_id }),
            onError: (error) => setState({ kind: "failed", reason: apiErrDetail(error) }),
          });
        }}
      />
      {busy ? <span role="status" style={{ ...feedback, color: "var(--text-muted)" }}>{label}</span> : null}
      {state.kind === "done" ? <span role="status" style={{ ...feedback, color: H.mint }}>PDF downloaded</span> : null}
      {state.kind === "failed" ? <span role="alert" style={{ ...feedback, color: H.acc }}>PDF export failed: {state.reason}</span> : null}
    </>
  );
}
