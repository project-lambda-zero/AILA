/**
 * Investigation drill-down: opens from an Investigations-tab row and
 * mirrors the X-Ray gestalt for a single free-flow forensics investigation.
 * Header + status + attempts + confidence + reap banner + operator actions
 * (rerun/cancel/reap/tag). Body is a scrollable list of AgentStep panels:
 * reasoning + optional contract / hypotheses / rejected / observables /
 * provenance / expected_observation / submitted flag, plus the raw
 * command / script / stdout / stderr in code blocks. A "reasoning graphs"
 * pane replays the durable ReasoningGraphSnapshot list step by step and
 * diffs two chosen steps (ReasoningGraphReplay).
 *
 * Every action hits a real endpoint; no fabricated fallbacks. Auto-refresh
 * every 5s while status is running/pending.
 */
import type { JSX, ReactNode } from "react";
import { useId, useState } from "react";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiFetch } from "../../../api/client";
import { useReasoningGraphs } from "../../../api/forensicsReasoning";
import { css } from "../../css";
import { QueryState } from "../../ui/QueryState";
import { Panel } from "../../ui/Panel";
import { Tabs } from "../../ui/Tabs";
import { StatusBadge as SharedStatusBadge } from "../badges";
import CodeBlock from "../CodeBlock";
import {
  CtlBtn,
  DictPanel,
  KV,
  H,
} from "./panels";
import { RerunForm, TagInvestigationForm } from "./forms";
import { ReasoningGraphReplay } from "./ReasoningGraphReplay";

interface AgentStep {
  id: string;
  step_number: number;
  action: string;
  script_content: string | null;
  command: string | null;
  stdout: string | null;
  stderr: string | null;
  exit_code: number | null;
  reasoning: string;
  created_at: string | null;
  contract: Record<string, unknown> | null;
  hypotheses: Record<string, unknown>[];
  rejected: Record<string, unknown>[];
  observables: Record<string, unknown> | null;
  provenance: Record<string, unknown> | null;
  expected_observation: string | null;
  submitted: boolean;
}

interface InvestigationDetail {
  id: string;
  project_id: string;
  question: string;
  status: string;
  attempts_used: number;
  max_attempts: number;
  final_answer: string | null;
  confidence: string | null;
  parent_investigation_id: string | null;
  steps: AgentStep[];
  needs_reap: boolean;
  needs_reap_reason: string | null;
}

export function InvestigationSubView({
  projectId,
  investigationId,
  onBackToTabs,
}: {
  projectId: string;
  investigationId: string;
  onBackToTabs: () => void;
}): JSX.Element {
  const qc = useQueryClient();
  const detail = useQuery<InvestigationDetail>({
    queryKey: ["forensics", projectId, "investigation", investigationId],
    queryFn: () =>
      apiFetch<InvestigationDetail>(`/forensics/projects/${projectId}/investigations/${investigationId}`),
    enabled: Boolean(projectId && investigationId),
    retry: false,
    refetchInterval: (query) => {
      const s = (query.state.data?.status ?? "").toLowerCase();
      return s === "running" || s === "pending" ? 5000 : false;
    },
  });

  const graphs = useReasoningGraphs(projectId, investigationId);

  const [rerunOpen, setRerunOpen] = useState(false);
  const [tagOpen, setTagOpen] = useState(false);
  const [openStepIds, setOpenStepIds] = useState<Record<string, true>>({});
  const [pane, setPane] = useState<"steps" | "graphs">("steps");

  const cancel = useMutation({
    mutationFn: () =>
      apiFetch(`/forensics/projects/${projectId}/investigations/${investigationId}/cancel`, {
        method: "POST",
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["forensics", projectId, "investigation", investigationId] });
      void qc.invalidateQueries({ queryKey: ["forensics", projectId, "investigations"] });
    },
  });
  const reap = useMutation({
    mutationFn: () =>
      apiFetch(`/forensics/projects/${projectId}/investigations/${investigationId}/reap`, {
        method: "POST",
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["forensics", projectId, "investigation", investigationId] });
      void qc.invalidateQueries({ queryKey: ["forensics", projectId, "investigations"] });
    },
  });

  if (detail.isLoading) return <QueryState loading />;
  if (detail.isError) {
    const msg = detail.error instanceof Error ? detail.error.message : "Request failed";
    return (
      <QueryState
        error={new Error(`Could not load investigation ${investigationId}: ${msg}`)}
        onRetry={() => { void detail.refetch(); }}
      />
    );
  }
  const d = detail.data;
  if (!d) return <QueryState empty emptyTitle="Investigation not found" emptyText="Return to investigations and refresh the list." />;

  const running = d.status === "running" || d.status === "pending";
  const actionError = cancel.error ?? reap.error;

  return (
    <div style={css("flex:1;min-height:0;display:flex;flex-direction:column;gap:10px;")}>
      {/* HEADER --------------------------------------------------- */}
      <Panel
        title="Investigation"
        eyebrow={`#${d.id.slice(0, 12)}`}
        className="forensics-panel"
        actions={<CtlBtn label="Back to investigations" tone="muted" onClick={onBackToTabs} />}
      >
        <div style={css("padding:12px 14px;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,20rem),1fr));gap:16px;min-width:0;")}>
          <div>
            <KV
              entries={[
                ["question", d.question],
                ["status", <SharedStatusBadge value={d.status} key="s" />],
                ["attempts", `${d.attempts_used} / ${d.max_attempts}`],
                ["confidence", d.confidence ?? "Unavailable"],
                ["parent inv", d.parent_investigation_id ?? "Unavailable"],
              ]}
            />
          </div>
          <div>
            <KV
              entries={[
                ["final answer", d.final_answer ?? "Unavailable"],
                ["step count", d.steps.length],
              ]}
            />
            {d.needs_reap ? (
              <div
                style={css(
                  `margin:12px 0 0;padding:10px 12px;border:1px solid ${H.warn};border-radius:var(--radius-md,3px);background:color-mix(in srgb,${H.warn} 12%,transparent);color:var(--text-primary);font-size:var(--text-body,0.875rem);line-height:1.5;overflow-wrap:anywhere;`,
                )}
              >
                zombie: {d.needs_reap_reason ?? "worker task settled without cleanup"}. reap to force-flip to failed.
              </div>
            ) : null}
          </div>
        </div>
        <div
          style={css(
            "display:flex;flex-wrap:wrap;gap:8px;padding:8px 14px 14px;border-top:1px solid var(--border-soft);",
          )}
        >
          <CtlBtn label="Rerun" tone="accent" onClick={() => setRerunOpen(true)} />
          <CtlBtn label="Cancel investigation" tone="warn" onClick={() => window.confirm("Cancel this investigation?") && cancel.mutate()} disabled={!running || cancel.isPending} />
          <CtlBtn label={reap.isPending ? "Reaping\u2026" : "Reap"} tone="danger" onClick={() => reap.mutate()} disabled={!d.needs_reap || reap.isPending} />
          <CtlBtn label="Tag as evidence" tone="accent" onClick={() => setTagOpen(true)} />
        </div>
        {actionError ? (
          <div role="alert" style={css("margin:0 14px 14px;color:var(--status-err);font-size:var(--text-body,0.875rem);")}>
            {actionError instanceof Error ? actionError.message : "Request failed"}
          </div>
        ) : null}
      </Panel>

      <div className="forensics-tabs-frame">
        <Tabs
          idPrefix={`forensics-investigation-${investigationId}`}
        items={[
          { id: "steps", label: "Agent steps", count: d.steps.length },
          { id: "graphs", label: "Reasoning graphs", count: graphs.data?.length },
        ]}
        activeId={pane}
        onChange={(id) => {
          if (id === "steps" || id === "graphs") setPane(id);
        }}
        ariaLabel="Investigation details"
        activation="manual"
      >
        {pane === "steps" ? (
          <Panel title="Agent steps" eyebrow={`${d.steps.length}`} className="forensics-panel">
            <QueryState
              empty={d.steps.length === 0}
              emptyTitle="No steps recorded yet"
              emptyText="Steps appear after the investigation worker starts."
            >
              <div style={css("padding:12px;display:flex;flex-direction:column;gap:12px;")}>
                {d.steps.map((s) => (
                  <StepRow
                    key={s.id}
                    step={s}
                    open={Boolean(openStepIds[s.id])}
                    onToggle={() =>
                      setOpenStepIds((cur) => {
                        const next = { ...cur };
                        if (next[s.id]) delete next[s.id];
                        else next[s.id] = true;
                        return next;
                      })
                    }
                  />
                ))}
              </div>
            </QueryState>
          </Panel>
        ) : (
          <ReasoningGraphReplay projectId={projectId} investigationId={investigationId} />
        )}
        </Tabs>
      </div>

      {rerunOpen ? (
        <RerunForm projectId={projectId} investigationId={investigationId} onClose={() => setRerunOpen(false)} />
      ) : null}
      {tagOpen ? (
        <TagInvestigationForm projectId={projectId} investigationId={investigationId} onClose={() => setTagOpen(false)} />
      ) : null}
    </div>
  );
}

function StepRow({ step, open, onToggle }: { step: AgentStep; open: boolean; onToggle: () => void }): JSX.Element {
  const contentId = useId();
  const hyp = step.hypotheses ?? [];
  const rej = step.rejected ?? [];
  const observables = step.observables ?? null;
  return (
    <div
      style={css(
        "border:1px solid var(--border-soft);border-radius:2px;background:var(--surface-sunk);overflow:hidden;",
      )}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={contentId}
        style={css(
          "width:100%;min-height:40px;text-align:left;display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;padding:8px 12px;background:var(--surface-chrome);border:0;color:var(--text-primary);cursor:pointer;font-family:var(--font-sans,system-ui);font-size:var(--text-body,0.875rem);line-height:1.4;",
        )}
      >
        <span aria-hidden="true" style={css("color:var(--accent);")}>{open ? "\u25be" : "\u25b8"}</span>
        <span style={css("color:var(--text-muted);font-weight:600;")}>Step {step.step_number}</span>
        <span style={css("color:var(--accent);font-weight:600;overflow-wrap:anywhere;")}>{step.action}</span>
        <span style={css("flex:1 1 16rem;min-width:0;color:var(--text-primary);white-space:normal;overflow-wrap:anywhere;")}>
          {step.reasoning || step.expected_observation || "No step summary"}
        </span>
        {step.submitted ? <SharedStatusBadge value="Submitted" tone="ok" /> : null}
        {step.exit_code != null ? (
          <SharedStatusBadge value={`Exit ${step.exit_code}`} tone={step.exit_code === 0 ? "ok" : "err"} />
        ) : null}
      </button>
      {open ? (
        <div id={contentId} style={css("padding:12px;display:flex;flex-direction:column;gap:16px;border-top:1px solid var(--border-soft);")}>
          <StepSection label="reasoning" color={H.cream}>
            <p style={css("margin:0;font-family:var(--font-sans,system-ui);font-size:var(--text-prose,1rem);line-height:1.5;color:var(--text-primary);white-space:pre-wrap;text-wrap:pretty;max-width:80ch;overflow-wrap:anywhere;")}>{step.reasoning || "Unavailable"}</p>
          </StepSection>
          {step.expected_observation ? (
            <StepSection label="expected observation" color={H.amber}>
              <p style={css("margin:0;font-family:var(--font-sans,system-ui);font-size:var(--text-prose,1rem);line-height:1.5;color:var(--text-primary);white-space:pre-wrap;overflow-wrap:anywhere;max-width:80ch;")}>{step.expected_observation}</p>
            </StepSection>
          ) : null}
          {step.contract ? (
            <StepSection label="contract" color={H.mint}>
              <DictPanel data={step.contract} initialOpen />
            </StepSection>
          ) : null}
          {hyp.length > 0 ? (
            <StepSection label={`hypotheses (${hyp.length})`} color={H.lav}>
              <div style={css("display:flex;flex-direction:column;gap:5px;")}>
                {hyp.map((h, i) => (
                  <DictPanel key={i} data={h} />
                ))}
              </div>
            </StepSection>
          ) : null}
          {rej.length > 0 ? (
            <StepSection label={`rejected (${rej.length})`} color={H.danger}>
              <div style={css("display:flex;flex-direction:column;gap:5px;")}>
                {rej.map((h, i) => (
                  <DictPanel key={i} data={h} />
                ))}
              </div>
            </StepSection>
          ) : null}
          {observables ? (
            <StepSection label="observables" color={H.sig}>
              <DictPanel data={observables} initialOpen />
            </StepSection>
          ) : null}
          {step.provenance ? (
            <StepSection label="provenance" color={H.acc}>
              <DictPanel data={step.provenance} />
            </StepSection>
          ) : null}
          {step.command ? <CodeSection label="command" body={step.command} /> : null}
          {step.script_content ? <CodeSection label="script" body={step.script_content} /> : null}
          {step.stdout ? <CodeSection label="stdout" body={step.stdout} /> : null}
          {step.stderr ? <CodeSection label="stderr" body={step.stderr} tone={H.danger} /> : null}
          {step.created_at ? (
            <div style={css("font-family:var(--font-mono);font-size:var(--text-meta,0.75rem);color:var(--text-muted);overflow-wrap:anywhere;")}>{step.created_at}</div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function StepSection({ label, color, children }: { label: string; color: string; children: ReactNode }): JSX.Element {
  return (
    <div
      style={css(
        `border-left:2px solid ${color}88;padding:2px 0 2px 10px;display:flex;flex-direction:column;gap:5px;`,
      )}
    >
      <div style={css(`font-family:var(--font-sans,system-ui);font-size:var(--text-body,0.875rem);font-weight:600;line-height:1.4;color:${color};`)}>{label}</div>
      {children}
    </div>
  );
}

function CodeSection({ label, body, tone }: { label: string; body: string; tone?: string }): JSX.Element {
  return (
    <StepSection label={label} color={tone ?? H.mint}>
      <div
        role="region"
        aria-label={`${label} output`}
        tabIndex={0}
        style={css("max-width:100%;min-width:0;overflow:auto;border:1px solid var(--border-soft);border-radius:var(--radius-md,3px);")}
      >
        <CodeBlock code={body} language={label === "command" ? "shell" : "plaintext"} />
      </div>
    </StepSection>
  );
}
