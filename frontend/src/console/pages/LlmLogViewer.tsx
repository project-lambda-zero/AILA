/** Full-body viewer for one stored LLM interaction. */
import type { JSX, ReactNode } from "react";

import { useQuery } from "@tanstack/react-query";

import { apiFetch } from "../../api/client";
import { readNum, readStr } from "../../api/parse";
import { Panel, QueryState } from "../ui";
import { LlmChatTranscript } from "./LlmLogEntry";

export interface LlmLogContent {
  prompt_content: string | null;
  response_content: string | null;
  source: "audit_seal" | "preview" | "missing";
  task_type: string;
  config_flag: string | null;
}

export function useLlmLogContent(id: string | null) {
  return useQuery({
    queryKey: ["admin-llm-log-content", id ?? ""],
    queryFn: () => apiFetch<LlmLogContent>(`/admin/llm-log/${encodeURIComponent(id ?? "")}/content`),
    enabled: Boolean(id),
    staleTime: 30_000,
    retry: false,
  });
}

function formatCost(n: number | null): string {
  if (n === null) return "—";
  if (n === 0) return "$0";
  if (Math.abs(n) < 0.01) return `$${n.toFixed(6)}`;
  return `$${n.toFixed(4)}`;
}

function formatMs(n: number | null): string {
  if (n === null) return "—";
  if (n >= 1000) return `${(n / 1000).toFixed(2)} s`;
  return `${Math.round(n)} ms`;
}

function Summary({ label, value }: { label: string; value: ReactNode }): JSX.Element {
  return (
    <div className="ui-metadata__item">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function SourceBanner({
  source,
  taskType,
  configFlag,
}: {
  source: LlmLogContent["source"];
  taskType: string;
  configFlag: string | null;
}): JSX.Element | null {
  if (source === "audit_seal") return null;
  const flag = configFlag ?? `llm_seal_store_content_${taskType || "<task_type>"}`;
  return (
    <aside className="ui-banner" data-tone={source === "missing" ? "neutral" : "warning"}>
      {source === "missing" ? (
        <p>
          No stored body or preview exists for this call. To retain future transcripts for task type
          {" "}<strong>{taskType || "unknown"}</strong>, set <code>{flag}=true</code> in configuration.
        </p>
      ) : (
        <p>
          Full bodies are disabled for task type <strong>{taskType || "unknown"}</strong>; this is the stored row
          preview. To retain future transcripts, set <code>{flag}=true</code> in configuration.
        </p>
      )}
    </aside>
  );
}

export function LlmLogViewer({ row }: { row: Record<string, unknown> }): JSX.Element {
  const idRaw = row["id"];
  const id = typeof idRaw === "string" || typeof idRaw === "number" ? String(idRaw) : null;
  const q = useLlmLogContent(id);
  const data = q.data;

  return (
    <div className="ui-llm-viewer">
      <dl className="ui-metadata ui-llm-summary">
        <Summary label="Model" value={readStr(row, "model") || "—"} />
        <Summary label="Task type" value={readStr(row, "task_type") || "—"} />
        <Summary label="Input tokens" value={readNum(row, "input_tokens")?.toLocaleString() ?? "—"} />
        <Summary label="Output tokens" value={readNum(row, "output_tokens")?.toLocaleString() ?? "—"} />
        <Summary label="Cost" value={formatCost(readNum(row, "cost_usd"))} />
        <Summary label="Latency" value={formatMs(readNum(row, "duration_ms"))} />
        <Summary label="Status" value={readStr(row, "status") || "—"} />
      </dl>
      <div className="ui-llm-content">
        {!id ? (
          <QueryState error="This row has no ID, so its stored content cannot be loaded." />
        ) : q.isLoading ? (
          <QueryState loading />
        ) : q.isError && !data ? (
          <QueryState error={q.error} onRetry={() => { void q.refetch(); }} />
        ) : !data ? (
          <QueryState empty emptyTitle="Empty response" emptyText="The content endpoint returned no interaction body." />
        ) : (
          <>
            {q.isFetching ? <p className="ui-inline-status" role="status">Refreshing interaction…</p> : null}
            {q.isError ? <QueryState error={q.error} onRetry={() => { void q.refetch(); }} /> : null}
            <SourceBanner source={data.source} taskType={data.task_type} configFlag={data.config_flag} />
            <div className="ui-llm-grid">
              <Panel title="Prompt" className="ui-llm-panel">
                <LlmChatTranscript value={data.prompt_content} />
              </Panel>
              <Panel title="Response" className="ui-llm-panel">
                <LlmChatTranscript value={data.response_content} />
              </Panel>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export default LlmLogViewer;
