/**
 * Floating viewer for one LLM interaction log row.
 *
 * The list endpoint (/admin/llm-log) ships opaque previews plus row-level
 * cost/latency. The full transcript lives behind /admin/llm-log/{id}/content,
 * which resolves in three steps:
 *   1. Paired audit seal for the (run_id, model_id) pair -> `audit_seal`,
 *      returns the full prompt + response bodies.
 *   2. Row previews when the seal path is unavailable -> `preview`, both
 *      strings capped by the backend's _make_preview ceiling.
 *   3. No stored body of either shape -> `missing`.
 *
 * When source != "audit_seal" the backend also returns `config_flag`, the
 * ConfigRegistry key an operator flips to make future rows carry the full
 * body. The banner names that flag verbatim so the fix is a copy-paste.
 */
import type { JSX, ReactNode } from "react";

import { useQuery } from "@tanstack/react-query";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";

import { apiFetch } from "../../api/client";
import { readNum, readStr } from "../../api/parse";
import { formatCost } from "./badges";
import { LlmChatTranscript } from "./LlmLogEntry";

/** Response shape of GET /admin/llm-log/{id}/content (envelope unwrapped by
 * apiFetch). Fields mirror the backend LLMLogContent contract 1:1. */
export interface LlmLogContent {
  prompt_content: string | null;
  response_content: string | null;
  source: "audit_seal" | "preview" | "missing";
  task_type: string;
  config_flag: string | null;
}

/** react-query hook for one row's stored bodies. Cached per id for 30s so
 * fullscreen/minimize toggles don't re-request. */
export function useLlmLogContent(id: string | null) {
  return useQuery({
    queryKey: ["admin-llm-log-content", id ?? ""],
    queryFn: () => apiFetch<LlmLogContent>(`/admin/llm-log/${encodeURIComponent(id ?? "")}/content`),
    enabled: Boolean(id),
    staleTime: 30_000,
    retry: false,
  });
}

function formatMs(n: number | null): string {
  if (n === null) return "\u2014";
  if (n >= 1000) return `${(n / 1000).toFixed(2)}s`;
  return `${Math.round(n)}ms`;
}

/** One chip in the row-summary strip. Label + value in the same monospace
 * cadence as the DataPage detail grid. */
function Chip({ label, value }: { label: string; value: ReactNode }): JSX.Element {
  return (
    <Badge variant="outline" className="h-auto gap-1.5 rounded-md bg-card px-2 py-1 font-mono font-normal">
      <span className="text-xs uppercase tracking-widest text-muted-foreground">{label}</span>
      <span className="text-[13px] text-card-foreground tabular-nums">{value}</span>
    </Badge>
  );
}

function ViewerEmpty({ children }: { children: string }): JSX.Element {
  return (
    <Empty className="min-h-40 flex-1 border border-dashed border-border">
      <EmptyHeader><EmptyTitle className="max-w-prose font-mono text-sm font-normal">{children}</EmptyTitle></EmptyHeader>
    </Empty>
  );
}

/** Banner shown when the returned bodies come from row previews or from
 * neither source. Names the exact ConfigRegistry flag operators flip to
 * make the seal store full bodies for this task_type next time. */
function SourceBanner({ source, taskType, configFlag }: { source: LlmLogContent["source"]; taskType: string; configFlag: string | null }): JSX.Element | null {
  if (source === "audit_seal") return null;
  const flag = configFlag ?? `llm_seal_store_content_${taskType || "<task_type>"}`;
  const message =
    source === "missing"
      ? `no stored body or preview exists for this call; enable \`${flag}=true\` in config so future calls of task_type "${taskType || "?"}" persist the full transcript`
      : `stored full bodies are disabled for task_type "${taskType || "?"}"; enable \`${flag}=true\` in config to see the full transcript. showing the row preview instead.`;
  return (
    <Alert
      role="status"
      className={source === "missing"
        ? "border-border bg-muted/30 font-mono text-[13px] text-muted-foreground"
        : "border-[var(--status-warn)] bg-card font-mono text-[13px] text-[var(--status-warn)]"}
    >
      <AlertDescription className={source === "missing" ? "font-mono text-[13px] text-muted-foreground" : "font-mono text-[13px] text-[var(--status-warn)]"}>
        {message}
      </AlertDescription>
    </Alert>
  );
}

/** Two-pane viewer. The row summary sits above; the panes below stack on
 * narrow widths (container query on the outer wrap) and split 50/50
 * otherwise. `LlmChatTranscript` picks the chat-bubble shape when the body
 * parses as a role/content array and falls back to a mono block otherwise,
 * so structured-output responses still read honestly. */
export function LlmLogViewer({ row }: { row: Record<string, unknown> }): JSX.Element {
  const rec = row;
  const idRaw = rec["id"];
  const id = typeof idRaw === "string" || typeof idRaw === "number" ? String(idRaw) : null;
  const q = useLlmLogContent(id);

  const chips: ReactNode = (
    <div className="flex shrink-0 flex-wrap gap-x-3 gap-y-1.5 border-b border-border bg-muted/40 px-3.5 py-2.5">
      <Chip label="model" value={readStr(rec, "model") || "\u2014"} />
      <Chip label="persona" value={readStr(rec, "task_type") || "\u2014"} />
      <Chip label="in" value={readNum(rec, "input_tokens")?.toLocaleString() ?? "\u2014"} />
      <Chip label="out" value={readNum(rec, "output_tokens")?.toLocaleString() ?? "\u2014"} />
      <Chip label="cost" value={formatCost(readNum(rec, "cost_usd"))} />
      <Chip label="latency" value={formatMs(readNum(rec, "duration_ms"))} />
      <Chip label="status" value={readStr(rec, "status") || "\u2014"} />
    </div>
  );

  let paneBody: ReactNode;
  if (!id) {
    paneBody = <ViewerEmpty>this row has no id; cannot fetch stored content.</ViewerEmpty>;
  } else if (q.isLoading) {
    paneBody = (
      <div role="status" className="flex min-h-40 flex-col justify-center gap-2 font-mono text-[13px] text-muted-foreground">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
        <span>loading…</span>
      </div>
    );
  } else if (q.isError) {
    paneBody = (
      <Alert variant="destructive" className="font-mono text-[13px]">
        <AlertDescription className="break-words font-mono text-[13px] text-destructive">
          could not load /admin/llm-log/{id}/content{q.error instanceof Error ? ` — ${q.error.message}` : ""}
        </AlertDescription>
      </Alert>
    );
  } else {
    const data: LlmLogContent | undefined = q.data;
    if (!data) {
      paneBody = <ViewerEmpty>empty response.</ViewerEmpty>;
    } else {
      paneBody = (
        <div className="flex min-h-0 flex-col gap-2.5">
          <SourceBanner source={data.source} taskType={data.task_type} configFlag={data.config_flag} />
          <div className="flex min-h-0 flex-wrap items-stretch gap-2.5">
            <Card className="min-w-[280px] flex-[1_1_320px] gap-0 rounded-lg py-0">
              <h3 className="m-0 border-b border-border bg-muted/40 px-3 py-2 font-mono text-xs font-normal uppercase tracking-widest text-muted-foreground">prompt</h3>
              <div className="min-h-0 flex-1 overflow-auto px-3 py-2.5">
                <LlmChatTranscript value={data.prompt_content} />
              </div>
            </Card>
            <Card className="min-w-[280px] flex-[1_1_320px] gap-0 rounded-lg py-0">
              <h3 className="m-0 border-b border-border bg-muted/40 px-3 py-2 font-mono text-xs font-normal uppercase tracking-widest text-muted-foreground">response</h3>
              <div className="min-h-0 flex-1 overflow-auto px-3 py-2.5">
                <LlmChatTranscript value={data.response_content} />
              </div>
            </Card>
          </div>
        </div>
      );
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
      {chips}
      <div className="min-h-0 flex-1 overflow-auto px-3.5 py-3">{paneBody}</div>
    </div>
  );
}

export default LlmLogViewer;
