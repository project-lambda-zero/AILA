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
import { useState } from "react";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiFetch } from "../../../api/client";
import {
  parseForensicsPanelView,
  parseOne,
  useForensicsQuery,
} from "../../../api/forensics";
import { useReasoningGraphs } from "../../../api/forensicsReasoning";
import {
  CtlBtn,
  DictPanel,
  KV,
  Panel,
  StatusBadge,
} from "./panels";
import type { ForensicsTone } from "./panels";
import { RerunForm, TagInvestigationForm } from "./forms";
import { PanelSection } from "./PanelSection";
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
  const detailStatus = detail.data?.status ?? "";
  const panelQ = useForensicsQuery(
    projectId,
    ["investigation", investigationId, "panel"],
    `/forensics/projects/${projectId}/investigations/${investigationId}/panel`,
    (raw) => parseOne(raw, parseForensicsPanelView),
    detailStatus === "running" || detailStatus === "pending" ? 5000 : false,
  );

  const [rerunOpen, setRerunOpen] = useState(false);
  const [tagOpen, setTagOpen] = useState(false);
  const [openStepIds, setOpenStepIds] = useState<Record<string, true>>({});
  const [pane, setPane] = useState<"steps" | "graphs" | "panel">("steps");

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

  if (detail.isLoading) return <div className="forensics-empty-note">{"loading investigation\u2026"}</div>;
  if (detail.isError) {
    const msg = detail.error instanceof Error ? detail.error.message : "request failed";
    return (
      <div className="forensics-empty-note forensics-query-error tone-err" role="alert">
        <span className="forensics-query-error-message">could not load investigation {investigationId}: {msg}</span>
        <CtlBtn label="Retry" ariaLabel="Retry investigation" tone="accent" onClick={() => void detail.refetch()} />
      </div>
    );
  }
  const d = detail.data;
  if (!d) return <div className="forensics-empty-note">investigation not found.</div>;

  const running = d.status === "running" || d.status === "pending";
  const paneBtn = (id: "steps" | "graphs" | "panel", label: string): JSX.Element => (
    <button
      key={id}
      type="button"
      className={`forensics-project-tab${pane === id ? " is-active" : ""}`}
      aria-pressed={pane === id}
      onClick={() => setPane(id)}
    >
      {label}
    </button>
  );

  return (
    <div className="forensics-investigation">
      {/* HEADER --------------------------------------------------- */}
      <Panel
        title="investigation"
        tag={`#${d.id.slice(0, 12)}`}
        right={
          <>
            <CtlBtn label={"\u2190 back to tabs"} tone="muted" onClick={onBackToTabs} />
          </>
        }
      >
        <div className="forensics-investigation-summary">
          <div>
            <KV
              entries={[
                ["question", d.question],
                ["status", <StatusBadge value={d.status} key="s" />],
                ["attempts", `${d.attempts_used} / ${d.max_attempts}`],
                ["confidence", d.confidence],
                ["parent inv", d.parent_investigation_id],
              ]}
            />
          </div>
          <div>
            <KV
              entries={[
                ["final answer", d.final_answer],
                ["step count", d.steps.length],
              ]}
            />
            {d.needs_reap ? (
              <div className="forensics-reap-note" role="alert">
                zombie: {d.needs_reap_reason ?? "worker task settled without cleanup"}. reap to force-flip to failed.
              </div>
            ) : null}
          </div>
        </div>
        <div className="forensics-investigation-actions">
          <CtlBtn label="rerun" tone="accent" onClick={() => setRerunOpen(true)} />
          <CtlBtn
            label={cancel.isPending ? "cancelling\u2026" : "cancel"}
            tone="warn"
            onClick={() => window.confirm(`Cancel investigation "${d.question || d.id}" (${d.id})?`) && cancel.mutate()}
            disabled={!running || cancel.isPending}
          />
          <CtlBtn
            label={reap.isPending ? "reaping\u2026" : "reap"}
            tone="danger"
            onClick={() => window.confirm(`Reap investigation "${d.question || d.id}" (${d.id}) and mark it failed?`) && reap.mutate()}
            disabled={!d.needs_reap || reap.isPending}
          />
          <CtlBtn label="tag" tone="accent" onClick={() => setTagOpen(true)} />
          <span className="forensics-panel-spacer" />
          {paneBtn("steps", "steps")}
          {paneBtn("graphs", `reasoning graphs${graphs.data ? ` \u00b7 ${graphs.data.length}` : ""}`)}
          {(panelQ.data?.branches.length ?? 0) > 0 ? paneBtn("panel", "panel") : null}
        </div>
      </Panel>

      {/* BODY: STEPS or GRAPHS ------------------------------------- */}
      {pane === "steps" ? (
        <Panel title="agent steps" tag={`${d.steps.length}`}>
          {d.steps.length === 0 ? (
            <div className="forensics-empty-note">no steps recorded yet.</div>
          ) : (
            <div className="forensics-step-list">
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
          )}
        </Panel>
      ) : pane === "graphs" ? (
        <ReasoningGraphReplay projectId={projectId} investigationId={investigationId} />
      ) : panelQ.data ? (
        <PanelSection view={panelQ.data} />
      ) : (
        <div className="forensics-empty-note">loading panel deliberation...</div>
      )}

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
  const hyp = step.hypotheses ?? [];
  const rej = step.rejected ?? [];
  const observables = step.observables ?? null;
  return (
    <div className="forensics-step">
      <button
        type="button"
        className="forensics-step-toggle"
        aria-expanded={open}
        onClick={onToggle}
      >
        <span className="forensics-step-chevron" aria-hidden="true">{open ? "\u25be" : "\u25b8"}</span>
        <span className="forensics-step-number">step {step.step_number}</span>
        <span className="forensics-step-action">{step.action}</span>
        <span className="forensics-step-summary">
          {(step.reasoning || step.expected_observation || "Not recorded").slice(0, 200)}
        </span>
        {step.submitted ? <BadgeTag tone="ok" label="submitted" /> : null}
        {step.exit_code != null ? (
          <BadgeTag tone={step.exit_code === 0 ? "ok" : "err"} label={`exit ${step.exit_code}`} />
        ) : null}
      </button>
      {open ? (
        <div className="forensics-step-body">
          <StepSection label="reasoning" tone="accent">
            <p className="forensics-prose">{step.reasoning || "Not recorded"}</p>
          </StepSection>
          {step.expected_observation ? (
            <StepSection label="expected observation" tone="warn">
              <p className="forensics-body-text">{step.expected_observation}</p>
            </StepSection>
          ) : null}
          {step.contract ? (
            <StepSection label="contract" tone="ok">
              <DictPanel data={step.contract} initialOpen />
            </StepSection>
          ) : null}
          {hyp.length > 0 ? (
            <StepSection label={`hypotheses (${hyp.length})`} tone="info">
              <div className="forensics-replay-list">
                {hyp.map((h, i) => (
                  <DictPanel key={i} data={h} />
                ))}
              </div>
            </StepSection>
          ) : null}
          {rej.length > 0 ? (
            <StepSection label={`rejected (${rej.length})`} tone="err">
              <div className="forensics-replay-list">
                {rej.map((h, i) => (
                  <DictPanel key={i} data={h} />
                ))}
              </div>
            </StepSection>
          ) : null}
          {observables ? (
            <StepSection label="observables" tone="info">
              <DictPanel data={observables} initialOpen />
            </StepSection>
          ) : null}
          {step.provenance ? (
            <StepSection label="provenance" tone="accent">
              <DictPanel data={step.provenance} />
            </StepSection>
          ) : null}
          {step.command ? <CodeSection label="command" body={step.command} /> : null}
          {step.script_content ? <CodeSection label="script" body={step.script_content} /> : null}
          {step.stdout ? <CodeSection label="stdout" body={step.stdout} /> : null}
          {step.stderr ? <CodeSection label="stderr" body={step.stderr} tone="err" /> : null}
          {step.created_at ? (
            <div className="forensics-step-timestamp">{step.created_at}</div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function StepSection({ label, tone, children }: { label: string; tone: ForensicsTone | "accent"; children: ReactNode }): JSX.Element {
  return (
    <div className={`forensics-step-section forensics-tone-${tone}`}>
      <div className="forensics-step-section-label">{label}</div>
      {children}
    </div>
  );
}

function CodeSection({ label, body, tone = "ok" }: { label: string; body: string; tone?: ForensicsTone }): JSX.Element {
  return (
    <StepSection label={label} tone={tone}>
      <pre className="forensics-code">{body}</pre>
    </StepSection>
  );
}

function BadgeTag({ tone, label }: { tone: ForensicsTone; label: string }): JSX.Element {
  return <span className={`forensics-badge-tag forensics-tone-${tone}`}>{label}</span>;
}
