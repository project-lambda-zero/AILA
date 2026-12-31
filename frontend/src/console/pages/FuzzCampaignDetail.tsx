/**
 * Merged in-window drill-down for a fuzz campaign row: keyboard-operable
 * accordion with three sections -- the campaign's telemetry chart, the
 * proposals for the target that owns the campaign (pending ones carry
 * accept/reject controls), and the crashes recorded against the campaign
 * itself (each with a triage control that appends to its triage chain).
 *
 * Renders with shared stock primitives and semantic theme tokens. All
 * sections are collapsed by default; the button header carries aria-expanded
 * and toggles on click / Enter / Space (button defaults handle both keys).
 */

import { useState } from "react";
import type { JSX, KeyboardEvent } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

import { useAuth } from "../../api/auth";
import {
  CRASH_TRIAGE_VERDICTS,
  useAcceptFuzzProposal,
  useFuzzCrashes,
  useFuzzProposals,
  useRejectFuzzProposal,
  useTriageFuzzCrash,
  type CrashTriageVerdict,
  type FuzzCrashRow,
  type FuzzProposalAcceptBody,
  type FuzzProposalRow,
} from "../../api/fuzz";
import { asRecord } from "../../api/parse";
import { errorText, toast } from "../toast";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { SeverityBadge, StatusBadge } from "./badges";
import CodeBlock from "./CodeBlock";
import FuzzTelemetryChart from "./FuzzTelemetryChart";
import { CopyButton } from "./PromptViewer";

export interface FuzzCampaignDetailProps {
  campaignId: string;
  targetId: string;
  /** Campaign status from the list row; telemetry polls while "running". */
  campaignStatus: string;
}

type SectionKey = "telemetry" | "proposals" | "crashes";

const HEADER_CSS = "flex h-auto w-full items-center justify-start gap-2 rounded-none border-b border-border bg-muted/40 px-2.5 py-2 text-left font-mono text-[13px] uppercase tracking-wider";
const SECTION_BODY_CSS = "flex flex-col gap-2.5 bg-card px-3 py-2.5 text-card-foreground";
const ROW_CSS = "flex flex-col gap-1.5 rounded-md border border-border bg-muted/30 px-2.5 py-2";
const META_LINE_CSS = "flex flex-wrap gap-2.5 font-mono text-xs text-muted-foreground";
const KEY_CSS = "mr-1 text-xs uppercase tracking-wider text-muted-foreground";
const CODE_LABEL_CSS = "text-xs uppercase tracking-wider text-muted-foreground";
const STATUS_LINE_CSS = "px-2.5 py-2 font-mono text-[13px] text-muted-foreground";
const EMPTY_CSS = "gap-0 border-0 px-2.5 py-2 font-mono text-[13px]";
const PANEL_CSS = "flex flex-col gap-2 rounded-md border border-border bg-card p-2.5 text-card-foreground";
const FORM_GRID_CSS = "grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-2";

function metaChip(label: string, value: string | number | null | undefined): JSX.Element | null {
  if (value === null || value === undefined || value === "") return null;
  return (
    <Badge key={label} variant="outline">
      <span className={KEY_CSS}>{label}</span>
      <span>{String(value)}</span>
    </Badge>
  );
}

function CodeEvidence({ label, code, language = "text" }: { label: string; code: string; language?: string }): JSX.Element {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className={CODE_LABEL_CSS}>{label}</div>
        <CopyButton text={code} label={`Copy ${label.split(" · ")[0].toLowerCase()}`} />
      </div>
      <CodeBlock code={code} language={language} />
    </div>
  );
}

/** Parse an optional JSON-object textarea. Empty -> undefined; anything but a
 * JSON object -> an error string for the inline validation line. */
function parseJsonObject(text: string, label: string): Record<string, unknown> | undefined | string {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return `${label} is not valid JSON`;
  }
  const obj = asRecord(parsed);
  return obj ?? `${label} must be a JSON object`;
}

/** Inclusive integer range check for optional numeric overrides. Empty ->
 * undefined; out of range / non-integer -> error string. */
function parseIntField(text: string, label: string, min: number, max: number): number | undefined | string {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const n = Number(trimmed);
  if (!Number.isInteger(n) || n < min || n > max) return `${label} must be a whole number from ${min} to ${max}.`;
  return n;
}

function AcceptProposalForm({
  row,
  targetId,
  onClose,
}: {
  row: FuzzProposalRow;
  targetId: string;
  onClose: () => void;
}): JSX.Element {
  const accept = useAcceptFuzzProposal(targetId);
  const [name, setName] = useState("");
  const [engineId, setEngineId] = useState("");
  const [strategyId, setStrategyId] = useState("");
  const [duration, setDuration] = useState("");
  const [systemId, setSystemId] = useState("");
  const [engineConfig, setEngineConfig] = useState("");
  const [strategyConfig, setStrategyConfig] = useState("");
  const [autoLaunch, setAutoLaunch] = useState(true);
  const [skipPrepare, setSkipPrepare] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submit = (): void => {
    const body: FuzzProposalAcceptBody = { auto_launch: autoLaunch, skip_prepare: skipPrepare };
    if (name.trim()) body.name = name.trim();
    if (engineId.trim()) body.engine_id = engineId.trim();
    if (strategyId.trim()) body.strategy_id = strategyId.trim();
    if (reason.trim()) body.decision_reason = reason.trim();
    const dur = parseIntField(duration, "Duration (hours)", 1, 720);
    const sys = parseIntField(systemId, "analysis system id", 1, Number.MAX_SAFE_INTEGER);
    const ec = parseJsonObject(engineConfig, "engine config");
    const sc = parseJsonObject(strategyConfig, "strategy config");
    for (const v of [dur, sys, ec, sc]) {
      if (typeof v === "string") {
        setError(v);
        return;
      }
    }
    if (typeof dur === "number") body.duration_hours = dur;
    if (typeof sys === "number") body.analysis_system_id = sys;
    if (ec && typeof ec === "object") body.engine_config = ec;
    if (sc && typeof sc === "object") body.strategy_config = sc;
    setError(null);
    accept.mutate(
      { proposalId: row.id, body },
      {
        onSuccess: (res) => {
          toast.success(
            `proposal accepted · campaign ${res.campaign_id.slice(0, 8)} ${res.auto_launched ? "launched" : "created"}`,
          );
          onClose();
        },
        onError: (e) => toast.fail("accept proposal", e),
      },
    );
  };

  return (
    <FieldGroup role="group" aria-label="accept proposal" className={PANEL_CSS}>
      <div className="font-mono text-[13px] text-muted-foreground">accept — blank fields use the proposal / target / project defaults</div>
      <div className={FORM_GRID_CSS}>
        <Field>
          <FieldLabel htmlFor={`accept-name-${row.id}`}>campaign name</FieldLabel>
          <Input id={`accept-name-${row.id}`} value={name} maxLength={255} onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor={`accept-engine-${row.id}`}>engine id</FieldLabel>
          <Input id={`accept-engine-${row.id}`} value={engineId} maxLength={32} placeholder={row.suggested_engine_id ?? ""} onChange={(event) => setEngineId(event.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor={`accept-strategy-${row.id}`}>strategy id</FieldLabel>
          <Input id={`accept-strategy-${row.id}`} value={strategyId} maxLength={32} placeholder={row.suggested_strategy_id ?? ""} onChange={(event) => setStrategyId(event.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor={`accept-duration-${row.id}`}>Duration (hours)</FieldLabel>
          <Input id={`accept-duration-${row.id}`} type="number" min={1} max={720} value={duration} placeholder={row.suggested_duration_hours !== null ? String(row.suggested_duration_hours) : ""} aria-describedby={`accept-duration-help-${row.id}`} onChange={(event) => setDuration(event.target.value)} />
          <FieldDescription id={`accept-duration-help-${row.id}`}>Enter a whole number from 1 to 720 hours.</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor={`accept-system-${row.id}`}>analysis system id</FieldLabel>
          <Input id={`accept-system-${row.id}`} type="number" min={1} value={systemId} placeholder="project default" onChange={(event) => setSystemId(event.target.value)} />
        </Field>
      </div>
      <div className={FORM_GRID_CSS}>
        <Field>
          <FieldLabel htmlFor={`accept-engine-config-${row.id}`}>engine config (JSON object)</FieldLabel>
          <Textarea id={`accept-engine-config-${row.id}`} className="min-h-14 resize-y" value={engineConfig} onChange={(event) => setEngineConfig(event.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor={`accept-strategy-config-${row.id}`}>strategy config (JSON object)</FieldLabel>
          <Textarea id={`accept-strategy-config-${row.id}`} className="min-h-14 resize-y" value={strategyConfig} onChange={(event) => setStrategyConfig(event.target.value)} />
        </Field>
      </div>
      <Field>
        <FieldLabel htmlFor={`accept-reason-${row.id}`}>decision reason</FieldLabel>
        <Textarea id={`accept-reason-${row.id}`} className="min-h-12 resize-y" value={reason} maxLength={2048} onChange={(event) => setReason(event.target.value)} />
      </Field>
      <div className="flex flex-wrap items-center gap-3.5 font-mono text-[13px] text-muted-foreground">
        <div className="flex items-center gap-1.5">
          <Checkbox id={`auto-launch-${row.id}`} checked={autoLaunch} onCheckedChange={setAutoLaunch} />
          <Label htmlFor={`auto-launch-${row.id}`}>auto-launch after prepare</Label>
        </div>
        <div className="flex items-center gap-1.5">
          <Checkbox id={`skip-prepare-${row.id}`} checked={skipPrepare} onCheckedChange={setSkipPrepare} />
          <Label htmlFor={`skip-prepare-${row.id}`}>skip prepare (harness already on the workstation)</Label>
        </div>
      </div>
      {error ? <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert> : null}
      {accept.isError ? <Alert variant="destructive"><AlertDescription>Could not accept the proposal: {errorText(accept.error)}. Your entries are preserved; try again.</AlertDescription></Alert> : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onClose} disabled={accept.isPending}>cancel</Button>
        <Button type="button" onClick={submit} disabled={accept.isPending}>{accept.isPending ? "Preparing…" : "Accept proposal"}</Button>
      </div>
    </FieldGroup>
  );
}

function RejectProposalForm({
  row,
  targetId,
  onClose,
}: {
  row: FuzzProposalRow;
  targetId: string;
  onClose: () => void;
}): JSX.Element {
  const reject = useRejectFuzzProposal(targetId);
  const [reason, setReason] = useState("");
  const trimmed = reason.trim();
  const submit = (): void => {
    reject.mutate(
      { proposalId: row.id, decisionReason: trimmed },
      {
        onSuccess: () => {
          toast.success("proposal rejected");
          onClose();
        },
        onError: (e) => toast.fail("reject proposal", e),
      },
    );
  };
  return (
    <FieldGroup role="group" aria-label="reject proposal" className={PANEL_CSS}>
      <Field>
        <FieldLabel htmlFor={`reject-reason-${row.id}`}>reason (required)</FieldLabel>
        <Textarea id={`reject-reason-${row.id}`} className="min-h-12 resize-y" value={reason} maxLength={2048} onChange={(event) => setReason(event.target.value)} />
      </Field>
      {reject.isError ? <Alert variant="destructive"><AlertDescription>Could not reject the proposal: {errorText(reject.error)}. Your reason is preserved; try again.</AlertDescription></Alert> : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onClose} disabled={reject.isPending}>cancel</Button>
        <Button type="button" variant="destructive" onClick={submit} disabled={reject.isPending || !trimmed}>{reject.isPending ? "Rejecting…" : "Reject proposal"}</Button>
      </div>
    </FieldGroup>
  );
}

function ProposalCard({ row, targetId }: { row: FuzzProposalRow; targetId: string }): JSX.Element {
  const [decision, setDecision] = useState<"accept" | "reject" | null>(null);
  const pending = row.status === "pending";
  return (
    <div className={ROW_CSS}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <code className="break-all text-xs text-muted-foreground">{row.id}</code>
        <CopyButton text={row.id} label="Copy proposal ID" />
      </div>
      <div className={META_LINE_CSS}>
        <StatusBadge value={row.status} />
        {metaChip("profile", row.profile)}
        {metaChip("confidence", row.confidence)}
        {metaChip("language", row.harness_language)}
        {metaChip("engine", row.suggested_engine_id)}
        {metaChip("strategy", row.suggested_strategy_id)}
      </div>
      {row.harness_build_command ? <CodeEvidence label="Build command" code={row.harness_build_command} language="bash" /> : null}
      {row.harness_source ? (
        <CodeEvidence
          label={`Harness source${row.harness_target_path ? ` · ${row.harness_target_path}` : ""}`}
          code={row.harness_source}
          language={row.harness_language ?? "text"}
        />
      ) : null}
      {row.rationale ? <div className="font-mono text-[13px] text-muted-foreground">{row.rationale}</div> : null}
      {row.accepted_campaign_id ? <div className={META_LINE_CSS}>{metaChip("campaign", row.accepted_campaign_id)}</div> : null}
      {pending && decision === null ? (
        <div className="flex gap-2">
          <Button type="button" size="sm" onClick={() => setDecision("accept")}>Review proposal acceptance</Button>
          <Button type="button" size="sm" variant="destructive" onClick={() => setDecision("reject")}>Review proposal rejection</Button>
        </div>
      ) : null}
      {pending && decision === "accept" ? (
        <AcceptProposalForm row={row} targetId={targetId} onClose={() => setDecision(null)} />
      ) : null}
      {pending && decision === "reject" ? (
        <RejectProposalForm row={row} targetId={targetId} onClose={() => setDecision(null)} />
      ) : null}
    </div>
  );
}

const VERDICT_LABEL = {
  untriaged: "untriaged",
  security_relevant: "security relevant",
  likely_harmless: "likely harmless",
  duplicate: "duplicate",
  needs_manual_review: "needs manual review",
} satisfies Record<CrashTriageVerdict, string>;

function isVerdict(v: string): v is CrashTriageVerdict {
  return CRASH_TRIAGE_VERDICTS.some((k) => k === v);
}

function CrashTriageControl({ row }: { row: FuzzCrashRow }): JSX.Element {
  const triage = useTriageFuzzCrash(row.campaign_id);
  const actor = useAuth((s) => s.user?.username ?? s.user?.id ?? "");
  const [verdict, setVerdict] = useState<CrashTriageVerdict>(row.triage_verdict);
  const [reason, setReason] = useState("");
  const [notes, setNotes] = useState("");
  const submit = (): void => {
    triage.mutate(
      {
        crashId: row.id,
        event: { at: new Date().toISOString(), actor, verdict, reason: reason.trim(), notes: notes.trim() },
      },
      {
        onSuccess: () => {
          toast.success(`crash triaged · ${VERDICT_LABEL[verdict]}`);
          setReason("");
          setNotes("");
        },
        onError: (e) => toast.fail("triage crash", e),
      },
    );
  };
  return (
    <FieldGroup role="group" aria-label="triage crash" className={PANEL_CSS}>
      <div className={FORM_GRID_CSS}>
        <Field>
          <FieldLabel htmlFor={`triage-verdict-${row.id}`}>verdict</FieldLabel>
          <Select value={verdict} onValueChange={(value) => { if (value !== null && isVerdict(value)) setVerdict(value); }}>
            <SelectTrigger id={`triage-verdict-${row.id}`} className="w-full" aria-label="verdict"><SelectValue /></SelectTrigger>
            <SelectContent>
              {CRASH_TRIAGE_VERDICTS.map((v) => <SelectItem key={v} value={v}>{VERDICT_LABEL[v]}</SelectItem>)}
            </SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel htmlFor={`triage-reason-${row.id}`}>reason</FieldLabel>
          <Input id={`triage-reason-${row.id}`} value={reason} onChange={(event) => setReason(event.target.value)} />
        </Field>
      </div>
      <Field>
        <FieldLabel htmlFor={`triage-notes-${row.id}`}>notes</FieldLabel>
        <Textarea id={`triage-notes-${row.id}`} className="min-h-10 resize-y" value={notes} onChange={(event) => setNotes(event.target.value)} />
      </Field>
      {triage.isError ? <Alert variant="destructive"><AlertDescription>Could not record triage: {errorText(triage.error)}. Your entries are preserved; try again.</AlertDescription></Alert> : null}
      <div className="flex justify-end">
        <Button type="button" onClick={submit} disabled={triage.isPending || !actor}>{triage.isPending ? "saving…" : "record triage"}</Button>
      </div>
    </FieldGroup>
  );
}

function CrashCard({ row }: { row: FuzzCrashRow }): JSX.Element {
  const [triageOpen, setTriageOpen] = useState(false);
  const hexNote =
    row.reproducer_head_truncated_size !== null && row.reproducer_head_truncated_size !== undefined
      ? ` (first ${row.reproducer_head_truncated_size} bytes)`
      : "";
  return (
    <div className={ROW_CSS}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <code className="break-all text-xs text-muted-foreground">{row.id}</code>
        <CopyButton text={row.id} label="Copy crash ID" />
      </div>
      <div className={META_LINE_CSS}>
        <SeverityBadge value={row.severity} />
        <StatusBadge value={VERDICT_LABEL[row.triage_verdict]} />
        {metaChip("stack_hash", row.stack_hash)}
        {metaChip("type", row.crash_type)}
      </div>
      {row.triage_reason ? <div className="font-mono text-[13px] text-muted-foreground">{row.triage_reason}</div> : null}
      {row.stack_trace ? <CodeEvidence label="Stack trace" code={row.stack_trace} /> : null}
      {row.reproducer_head_hex ? <CodeEvidence label={`Reproducer head (hex)${hexNote}`} code={row.reproducer_head_hex} /> : null}
      {row.triage_chain.length > 0 ? (
        <div>
          <div className={CODE_LABEL_CSS}>triage chain</div>
          <ol className="m-0 flex flex-col gap-0.5 pl-5 font-mono text-[13px] text-muted-foreground">
            {row.triage_chain.map((ev, i) => (
              <li key={`${ev.at}-${i}`}>
                {new Date(ev.at).toLocaleString()} · {ev.actor} · {VERDICT_LABEL[ev.verdict]}
                {ev.reason ? ` · ${ev.reason}` : ""}
                {ev.notes ? ` · ${ev.notes}` : ""}
              </li>
            ))}
          </ol>
        </div>
      ) : null}
      <div>
        <Button type="button" variant="outline" size="sm" aria-expanded={triageOpen} onClick={() => setTriageOpen((v) => !v)}>
          {triageOpen ? "close triage" : "triage…"}
        </Button>
      </div>
      {triageOpen ? <CrashTriageControl row={row} /> : null}
    </div>
  );
}

interface SectionProps {
  sectionKey: SectionKey;
  label: string;
  count: number | null;
  expanded: boolean;
  onToggle: () => void;
  children: JSX.Element;
}

function Section({ sectionKey, label, count, expanded, onToggle, children }: SectionProps): JSX.Element {
  const bodyId = `fuzz-detail-${sectionKey}-body`;
  const headerId = `${bodyId}-header`;
  const onKey = (e: KeyboardEvent<HTMLButtonElement>): void => {
    // <button> already handles Enter/Space activation; keep the handler for
    // clarity + to guard against user-agent quirks that swallow one of them.
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onToggle();
    }
  };
  return (
    <div className="flex flex-col border border-border bg-card text-card-foreground">
      <Button
        type="button"
        variant="ghost"
        id={headerId}
        aria-expanded={expanded}
        aria-controls={bodyId}
        onClick={onToggle}
        onKeyDown={onKey}
        className={HEADER_CSS}
      >
        {expanded ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
        <span className="flex-1 text-left">{label}</span>
        {count !== null ? <Badge variant="secondary">{count}</Badge> : null}
      </Button>
      {expanded ? <div id={bodyId} role="region" aria-labelledby={headerId} className={SECTION_BODY_CSS}>{children}</div> : null}
    </div>
  );
}

export default function FuzzCampaignDetail({ campaignId, targetId, campaignStatus }: FuzzCampaignDetailProps): JSX.Element {
  const [open, setOpen] = useState<Record<SectionKey, boolean>>({ telemetry: false, proposals: false, crashes: false });
  const toggle = (k: SectionKey): void => setOpen((prev) => ({ ...prev, [k]: !prev[k] }));

  const proposalsQ = useFuzzProposals(targetId);
  const crashesQ = useFuzzCrashes(campaignId);

  const proposals = proposalsQ.data ?? [];
  const crashes = crashesQ.data ?? [];

  const proposalsBody = ((): JSX.Element => {
    if (!targetId) return <Empty className={EMPTY_CSS}><EmptyDescription>no target bound to this campaign.</EmptyDescription></Empty>;
    if (proposalsQ.isLoading && !proposalsQ.data) return <div className={`${STATUS_LINE_CSS} flex items-center gap-2`} role="status"><Spinner aria-label="Loading proposals" /><span>loading proposals…</span></div>;
    if (proposalsQ.isError && proposals.length === 0) {
      const msg = proposalsQ.error instanceof Error ? proposalsQ.error.message : "request failed";
      return <Alert variant="destructive"><AlertTitle>could not load proposals</AlertTitle><AlertDescription>{msg}</AlertDescription><AlertAction><Button type="button" variant="outline" size="sm" disabled={proposalsQ.isFetching} onClick={() => void proposalsQ.refetch()}>Retry proposals</Button></AlertAction></Alert>;
    }
    if (!proposalsQ.isError && proposals.length === 0) {
      return <Empty className={EMPTY_CSS}><EmptyDescription>no fuzz proposals for this target yet.</EmptyDescription></Empty>;
    }
    return (
      <>
        {proposalsQ.isError ? (
          <Alert variant="destructive">
            <AlertTitle>Showing the last loaded proposals</AlertTitle>
            <AlertDescription>{proposalsQ.error instanceof Error ? proposalsQ.error.message : "The latest refresh failed."}</AlertDescription>
            <AlertAction><Button type="button" variant="outline" size="sm" disabled={proposalsQ.isFetching} onClick={() => void proposalsQ.refetch()}>Retry proposals</Button></AlertAction>
          </Alert>
        ) : null}
        {proposals.map((p) => (
          <ProposalCard key={p.id} row={p} targetId={targetId} />
        ))}
      </>
    );
  })();

  const crashesBody = ((): JSX.Element => {
    if (!campaignId) return <Empty className={EMPTY_CSS}><EmptyDescription>no campaign selected.</EmptyDescription></Empty>;
    if (crashesQ.isLoading && !crashesQ.data) return <div className={`${STATUS_LINE_CSS} flex items-center gap-2`} role="status"><Spinner aria-label="Loading crashes" /><span>loading crashes…</span></div>;
    if (crashesQ.isError && crashes.length === 0) {
      const msg = crashesQ.error instanceof Error ? crashesQ.error.message : "request failed";
      return <Alert variant="destructive"><AlertTitle>could not load crashes</AlertTitle><AlertDescription>{msg}</AlertDescription><AlertAction><Button type="button" variant="outline" size="sm" disabled={crashesQ.isFetching} onClick={() => void crashesQ.refetch()}>Retry crashes</Button></AlertAction></Alert>;
    }
    if (!crashesQ.isError && crashes.length === 0) {
      return <Empty className={EMPTY_CSS}><EmptyDescription>no crashes recorded for this campaign yet.</EmptyDescription></Empty>;
    }
    return (
      <>
        {crashesQ.isError ? (
          <Alert variant="destructive">
            <AlertTitle>Showing the last loaded crashes</AlertTitle>
            <AlertDescription>{crashesQ.error instanceof Error ? crashesQ.error.message : "The latest refresh failed."}</AlertDescription>
            <AlertAction><Button type="button" variant="outline" size="sm" disabled={crashesQ.isFetching} onClick={() => void crashesQ.refetch()}>Retry crashes</Button></AlertAction>
          </Alert>
        ) : null}
        {crashes.map((c) => (
          <CrashCard key={c.id} row={c} />
        ))}
      </>
    );
  })();

  const proposalsCount = proposalsQ.isSuccess ? proposals.length : null;
  const crashesCount = crashesQ.isSuccess ? crashes.length : null;

  return (
    <div className="col-span-full flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 px-1">
        <StatusBadge value={campaignStatus || "Unknown"} />
        {campaignId ? <><code className="break-all text-xs text-muted-foreground">Campaign {campaignId}</code><CopyButton text={campaignId} label="Copy campaign ID" /></> : null}
        {targetId ? <><code className="break-all text-xs text-muted-foreground">Target {targetId}</code><CopyButton text={targetId} label="Copy target ID" /></> : null}
      </div>
      <Section
        sectionKey="telemetry"
        label="telemetry"
        count={null}
        expanded={open.telemetry}
        onToggle={() => toggle("telemetry")}
      >
        {campaignId ? (
          <FuzzTelemetryChart campaignId={campaignId} live={campaignStatus === "running"} />
        ) : (
          <Empty className={EMPTY_CSS}><EmptyDescription>no campaign selected.</EmptyDescription></Empty>
        )}
      </Section>
      <Section
        sectionKey="proposals"
        label="proposals"
        count={proposalsCount}
        expanded={open.proposals}
        onToggle={() => toggle("proposals")}
      >
        {proposalsBody}
      </Section>
      <Section
        sectionKey="crashes"
        label="crashes"
        count={crashesCount}
        expanded={open.crashes}
        onToggle={() => toggle("crashes")}
      >
        {crashesBody}
      </Section>
    </div>
  );
}
