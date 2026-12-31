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
import { ArrowLeft } from "lucide-react";

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Alert, AlertAction, AlertDescription } from "@/components/ui/alert";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

import { apiFetch } from "../../../api/client";
import { apiErrDetail } from "../../../api/parse";
import {
  parseForensicsPanelView,
  parseOne,
  useForensicsQuery,
} from "../../../api/forensics";
import { useReasoningGraphs } from "../../../api/forensicsReasoning";
import {
  ConfirmBtn,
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

  if (detail.isLoading) return (
    <div className="forensics-empty-note gap-2" role="status">
      <Spinner aria-hidden="true" />
      <span>{"loading investigation…"}</span>
    </div>
  );
  if (detail.isError) {
    const msg = detail.error instanceof Error ? detail.error.message : "request failed";
    return (
      <Alert variant="destructive" className="forensics-empty-note forensics-query-error tone-err">
        <AlertDescription className="forensics-query-error-message">could not load investigation {investigationId}: {msg}</AlertDescription>
        <AlertAction className="static">
          <CtlBtn label="Retry" ariaLabel="Retry investigation" tone="accent" onClick={() => void detail.refetch()} />
        </AlertAction>
      </Alert>
    );
  }
  const d = detail.data;
  if (!d) return (
    <Empty className="forensics-empty-note border-0">
      <EmptyHeader><EmptyTitle>investigation not found.</EmptyTitle></EmptyHeader>
    </Empty>
  );

  const running = d.status === "running" || d.status === "pending";

  return (
    <Tabs
      value={pane}
      onValueChange={(next) => setPane(next as "steps" | "graphs" | "panel")}
      className="contents"
    >
    <div className="forensics-investigation">
      {/* HEADER --------------------------------------------------- */}
      <Panel
        title="investigation"
        tag={`#${d.id.slice(0, 12)}`}
        right={
          <>
            <CtlBtn label={<><ArrowLeft aria-hidden="true" />back to tabs</>} ariaLabel="← back to tabs" tone="muted" onClick={onBackToTabs} />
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
              <Alert variant="destructive" className="forensics-reap-note mt-2">
                <AlertDescription>
                  zombie: {d.needs_reap_reason ?? "worker task settled without cleanup"}. reap to force-flip to failed.
                </AlertDescription>
              </Alert>
            ) : null}
          </div>
        </div>
        <div className="forensics-investigation-actions">
          <CtlBtn label="rerun" tone="accent" onClick={() => setRerunOpen(true)} />
          <ConfirmBtn
            label={cancel.isPending ? "cancelling…" : "cancel"}
            tone="warn"
            description={`Cancel investigation "${d.question || d.id}" (${d.id})? Active work stops when the worker acknowledges the request. The authoritative status updates after refresh; cancellation cannot be undone, but rerun starts a new investigation.`}
            onConfirm={() => cancel.mutate()}
            disabled={!running || cancel.isPending}
          />
          <ConfirmBtn
            label={reap.isPending ? "recovering…" : "recover stalled"}
            ariaLabel="Recover stalled investigation"
            confirmLabel="Confirm recovery"
            tone="danger"
            description={`Recover stalled investigation "${d.question || d.id}" (${d.id})? This force-marks the settled run failed after worker cleanup disappeared. It cannot be undone; rerun creates a new investigation.`}
            onConfirm={() => reap.mutate()}
            disabled={!d.needs_reap || reap.isPending}
          />
          <CtlBtn label="tag" tone="accent" onClick={() => setTagOpen(true)} />
          <span className="forensics-panel-spacer" />
          <TabsList variant="line" aria-label="Investigation views" className="h-auto min-h-8">
            <TabsTrigger value="steps" className="forensics-project-tab min-h-8">steps</TabsTrigger>
            <TabsTrigger value="graphs" className="forensics-project-tab min-h-8">
              reasoning graphs{graphs.data ? ` · ${graphs.data.length}` : ""}
            </TabsTrigger>
            {(panelQ.data?.branches.length ?? 0) > 0 ? (
              <TabsTrigger value="panel" className="forensics-project-tab min-h-8">panel</TabsTrigger>
            ) : null}
          </TabsList>
        </div>
        {cancel.isPending ? <span role="status" className="forensics-detail-caption">Cancellation request in progress.</span> : null}
        {cancel.isSuccess ? <span role="status" className="forensics-detail-caption">Cancellation request accepted; waiting for the authoritative investigation refresh.</span> : null}
        {cancel.isError ? (
          <Alert variant="destructive" className="forensics-query-error tone-err">
            <AlertDescription>Could not cancel investigation {d.id}: {apiErrDetail(cancel.error)}</AlertDescription>
            <AlertAction><CtlBtn label="Retry cancel" ariaLabel="Retry cancel investigation" tone="accent" onClick={() => cancel.mutate()} disabled={cancel.isPending} /></AlertAction>
          </Alert>
        ) : null}
        {reap.isPending ? <span role="status" className="forensics-detail-caption">Stalled investigation recovery in progress.</span> : null}
        {reap.isSuccess ? <span role="status" className="forensics-detail-caption">Recovery request accepted; waiting for the authoritative investigation refresh.</span> : null}
        {reap.isError ? (
          <Alert variant="destructive" className="forensics-query-error tone-err">
            <AlertDescription>Could not recover stalled investigation {d.id}: {apiErrDetail(reap.error)}</AlertDescription>
            <AlertAction><CtlBtn label="Retry recovery" ariaLabel="Retry stalled investigation recovery" tone="accent" onClick={() => reap.mutate()} disabled={reap.isPending} /></AlertAction>
          </Alert>
        ) : null}
      </Panel>

      {/* BODY: STEPS, GRAPHS, OR PANEL ----------------------------- */}
      <TabsContent value="steps" className="contents">
        <Panel title="agent steps" tag={`${d.steps.length}`}>
          {d.steps.length === 0 ? (
            <Empty className="forensics-empty-note border-0">
              <EmptyHeader><EmptyTitle>no steps recorded yet.</EmptyTitle></EmptyHeader>
            </Empty>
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
      </TabsContent>
      <TabsContent value="graphs" className="contents">
        <ReasoningGraphReplay key={`${projectId}:${investigationId}`} projectId={projectId} investigationId={investigationId} />
      </TabsContent>
      <TabsContent value="panel" className="contents">
        {panelQ.data ? (
          <PanelSection view={panelQ.data} />
        ) : (
          <div className="forensics-empty-note gap-2" role="status">
            <Spinner aria-hidden="true" />
            <span>loading panel deliberation...</span>
          </div>
        )}
      </TabsContent>

      {rerunOpen ? (
        <RerunForm projectId={projectId} investigationId={investigationId} onClose={() => setRerunOpen(false)} />
      ) : null}
      {tagOpen ? (
        <TagInvestigationForm projectId={projectId} investigationId={investigationId} onClose={() => setTagOpen(false)} />
      ) : null}
    </div>
    </Tabs>
  );
}

function StepRow({ step, open, onToggle }: { step: AgentStep; open: boolean; onToggle: () => void }): JSX.Element {
  const hyp = step.hypotheses ?? [];
  const rej = step.rejected ?? [];
  const observables = step.observables ?? null;
  return (
    <Accordion
      className="forensics-step"
      value={open ? ["step"] : []}
      onValueChange={(values) => {
        if (values.includes("step") !== open) onToggle();
      }}
    >
      <AccordionItem value="step" className="border-0">
      <AccordionTrigger className="forensics-step-toggle">
        <span className="forensics-step-number">step {step.step_number}</span>
        <span className="forensics-step-action">{step.action}</span>
        <span className="forensics-step-summary">
          {(step.reasoning || step.expected_observation || "Not recorded").slice(0, 200)}
        </span>
        {step.submitted ? <BadgeTag tone="ok" label="submitted" /> : null}
        {step.exit_code != null ? (
          <BadgeTag tone={step.exit_code === 0 ? "ok" : "err"} label={`exit ${step.exit_code}`} />
        ) : null}
      </AccordionTrigger>
      <AccordionContent className="forensics-step-body">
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
      </AccordionContent>
      </AccordionItem>
    </Accordion>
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
  return <StatusBadge value={label} tone={tone} />;
}
