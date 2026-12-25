/** God-tier review of synthesised patch attempts. The list owns server-side
 * filters and offset paging; opening a row uses the dedicated attempt detail
 * route so diffs, verifier output, harness data, and cost are auditable. */
import { useState } from "react";
import type { JSX, ReactNode } from "react";

import { usePatchAttempt, usePatchAttempts } from "../../../api/platformAdmin";
import type { PatchAttempt } from "../../../api/platformAdmin";
import { StructuredData } from "../../StructuredData";
import type { ModulePageProps } from "../../contract";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { StatusBadge, formatCost } from "../badges";
import { AdminWindow, Field, KvGrid, QueryState, Section, SubmitButton, Table, fmtTime } from "./kit";

const PAGE_SIZE = 50;
const VERIFY_STATUSES = ["accepted", "rejected", "skipped", "error", "pending"] as const;

function DetailBlock({ title, children }: { title: string; children: ReactNode }): JSX.Element {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="m-0 font-mono text-xs font-medium uppercase tracking-[0.12em] text-muted-foreground">{title}</h3>
      {children}
    </section>
  );
}

function Output({ label, value }: { label: string; value: string }): JSX.Element {
  return (
    <DetailBlock title={label}>
      {value ? (
        <pre className="m-0 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-muted/40 p-3 font-mono text-xs text-foreground">{value}</pre>
      ) : (
        <span className="text-sm text-muted-foreground">No {label.toLowerCase()} recorded.</span>
      )}
    </DetailBlock>
  );
}

function PatchAttemptDetail({ attempt }: { attempt: PatchAttempt }): JSX.Element {
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <KvGrid rows={[
        ["finding", attempt.finding_ref],
        ["investigation", attempt.investigation_id ?? "—"],
        ["outcome", attempt.outcome_id ?? "—"],
        ["module / team", `${attempt.module_id} / ${attempt.team_id ?? "platform"}`],
        ["files", attempt.patch_files.length > 0 ? attempt.patch_files.join(", ") : "—"],
        ["created", fmtTime(attempt.created_at)],
        ["updated", fmtTime(attempt.updated_at)],
      ]} />

      <DetailBlock title="synthesis and cost">
        <KvGrid rows={[
          ["model", attempt.synth_model],
          ["task type", attempt.synth_task_type],
          ["prompt tokens", attempt.synth_prompt_tokens.toLocaleString()],
          ["completion tokens", attempt.synth_completion_tokens.toLocaleString()],
          ["synthesis cost", formatCost(attempt.synth_cost_usd)],
          ["total cost", formatCost(attempt.total_cost_usd)],
        ]} />
      </DetailBlock>

      <DetailBlock title="verifier">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge value={attempt.verify_status} tone={attempt.verify_status === "accepted" ? "ok" : undefined} />
          <span className="font-mono text-xs text-muted-foreground">{attempt.verify_backend}</span>
        </div>
        <KvGrid rows={[
          ["exit code", attempt.verify_exit_code ?? "—"],
          ["duration", `${attempt.verify_duration_s.toFixed(3)} s`],
          ["reason", attempt.verify_reason || "—"],
        ]} />
      </DetailBlock>

      <Output label="patch diff" value={attempt.patch_diff} />
      <Output label="verifier stdout" value={attempt.verify_stdout} />
      <Output label="verifier stderr" value={attempt.verify_stderr} />
      <DetailBlock title="verifier harness">
        <StructuredData value={attempt.harness} label="Verifier harness" detail />
      </DetailBlock>
    </div>
  );
}

export default function PatchAttemptsPage(props: ModulePageProps): JSX.Element {
  const [investigationDraft, setInvestigationDraft] = useState("");
  const [moduleDraft, setModuleDraft] = useState("");
  const [statusDraft, setStatusDraft] = useState("");
  const [filters, setFilters] = useState({ investigationId: "", moduleId: "", verifyStatus: "", offset: 0 });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const attemptsQ = usePatchAttempts({ ...filters, limit: PAGE_SIZE });
  const detailQ = usePatchAttempt(selectedId);

  const columns = [
    { label: "created", cell: (attempt: PatchAttempt) => fmtTime(attempt.created_at) },
    { label: "finding", cell: (attempt: PatchAttempt) => attempt.finding_ref },
    { label: "module", cell: (attempt: PatchAttempt) => attempt.module_id },
    {
      label: "verifier",
      cell: (attempt: PatchAttempt) => (
        <div className="flex flex-col gap-1">
          <StatusBadge value={attempt.verify_status} tone={attempt.verify_status === "accepted" ? "ok" : undefined} />
          <span className="text-xs text-muted-foreground">{attempt.verify_backend}</span>
        </div>
      ),
    },
    { label: "files", cell: (attempt: PatchAttempt) => attempt.patch_files.length, numeric: true },
    { label: "total cost", cell: (attempt: PatchAttempt) => formatCost(attempt.total_cost_usd), numeric: true },
    {
      label: "detail",
      cell: (attempt: PatchAttempt) => (
        <Button type="button" variant="outline" size="sm" onClick={() => setSelectedId(attempt.id)}>
          Inspect {attempt.id}
        </Button>
      ),
    },
  ] as const;

  const attempts = attemptsQ.data?.attempts ?? [];
  const count = attemptsQ.data?.count ?? 0;
  const page = Math.floor(filters.offset / PAGE_SIZE) + 1;

  return (
    <AdminWindow page={props}>
      <Section title="patch attempts" aside={<span className="text-xs text-muted-foreground">auto-patch audit</span>}>
        <form
          className="grid gap-3 md:grid-cols-[minmax(180px,1fr)_minmax(140px,0.6fr)_minmax(140px,0.6fr)_auto] md:items-end"
          onSubmit={(event) => {
            event.preventDefault();
            setFilters({
              investigationId: investigationDraft.trim(),
              moduleId: moduleDraft.trim(),
              verifyStatus: statusDraft,
              offset: 0,
            });
          }}
        >
          <Field label="investigation id">
            <Input value={investigationDraft} onChange={(event) => setInvestigationDraft(event.target.value)} placeholder="all investigations" />
          </Field>
          <Field label="module id">
            <Input value={moduleDraft} onChange={(event) => setModuleDraft(event.target.value)} placeholder="all modules" />
          </Field>
          <Field label="verify status">
            <select
              className="h-8 min-w-0 rounded-lg border border-input bg-transparent px-2 text-sm text-foreground"
              value={statusDraft}
              onChange={(event) => setStatusDraft(event.target.value)}
            >
              <option value="">all verdicts</option>
              {VERIFY_STATUSES.map((status) => <option key={status} value={status}>{status}</option>)}
            </select>
          </Field>
          <SubmitButton label="apply filters" disabled={false} pending={attemptsQ.isFetching} />
        </form>

        <QueryState
          loading={attemptsQ.isLoading}
          error={attemptsQ.error}
          empty={attemptsQ.data !== undefined && attempts.length === 0}
          emptyText="No patch attempts match these filters."
        />
        {attempts.length > 0 ? (
          <Table rows={attempts} columns={columns} rowKey={(attempt) => attempt.id} caption="Auto-patch attempts, newest first" />
        ) : null}
        {attemptsQ.data ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label="Previous patch attempts page"
              disabled={filters.offset === 0 || attemptsQ.isFetching}
              onClick={() => setFilters((current) => ({ ...current, offset: Math.max(0, current.offset - PAGE_SIZE) }))}
            >
              Previous
            </Button>
            <span className="font-mono text-xs text-muted-foreground">
              page {page} · {count === 0 ? 0 : filters.offset + 1}–{filters.offset + count} on this page
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label="Next patch attempts page"
              disabled={count < PAGE_SIZE || attemptsQ.isFetching}
              onClick={() => setFilters((current) => ({ ...current, offset: current.offset + PAGE_SIZE }))}
            >
              Next
            </Button>
          </div>
        ) : null}
      </Section>

      <Dialog open={selectedId !== null} onOpenChange={(open) => { if (!open) setSelectedId(null); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-5xl" aria-label="Patch attempt detail">
          <DialogHeader>
            <DialogTitle>Patch attempt {selectedId ?? ""}</DialogTitle>
            <DialogDescription>Synthesised changes, verification evidence, and model spend.</DialogDescription>
          </DialogHeader>
          <QueryState loading={detailQ.isLoading} error={detailQ.error} empty={false} emptyText="" />
          {detailQ.data ? <PatchAttemptDetail attempt={detailQ.data} /> : null}
        </DialogContent>
      </Dialog>
    </AdminWindow>
  );
}
