/** Eval benchmarks + runs over /admin/eval (god-tier admin): register a
 * benchmark of pre-scored cases, score a candidate prompt version against a
 * benchmark, and list the scored runs for a key with their verdict and report.
 * The backend has no benchmark list route, so a registered benchmark's id is
 * surfaced from the register response and from each run row. */
import { useState } from "react";
import type { JSX } from "react";

import { useEvalRuns, usePromptKeys, useRegisterBenchmark, useStartEvalRun } from "../../../api/admin";
import type { BenchmarkCase, BenchmarkInfo, EvalRun } from "../../../api/admin";
import type { ModulePageProps } from "../../contract";
import { css } from "../../css";
import { toast } from "../../toast";
import { Panel, QueryState } from "../../ui";
import StructuredValue from "../StructuredValue";
import { ActionButton, AdminWindow, FAINT, Field, KvGrid, SubmitButton, Table, actionRow, controlStyle, fmtTime } from "./kit";

interface CaseDraft {
  id: number;
  outcome_kind: string;
  predicted_verdict: string;
  verified_verdict: string;
  confidence: string;
  version: string;
}

let caseSeq = 0;
function blankCase(): CaseDraft {
  caseSeq += 1;
  return { id: caseSeq, outcome_kind: "", predicted_verdict: "", verified_verdict: "", confidence: "0", version: "" };
}

const CASE_FIELDS = [
  ["outcome_kind", "Outcome kind"],
  ["predicted_verdict", "Predicted"],
  ["verified_verdict", "Verified"],
  ["confidence", "Confidence (0–1)"],
  ["version", "Version (optional)"],
] as const satisfies readonly (readonly [keyof Omit<CaseDraft, "id">, string])[];

function caseValid(c: CaseDraft): boolean {
  const conf = Number(c.confidence);
  return c.outcome_kind.trim() !== "" && c.predicted_verdict.trim() !== "" && c.verified_verdict.trim() !== "" && c.confidence !== "" && conf >= 0 && conf <= 1;
}

export default function EvalBenchmarksPage(props: ModulePageProps): JSX.Element {
  const keysQ = usePromptKeys();
  const register = useRegisterBenchmark();
  const start = useStartEvalRun();

  const [bKey, setBKey] = useState("");
  const [bName, setBName] = useState("");
  const [cases, setCases] = useState<CaseDraft[]>(() => [blankCase()]);
  const [registered, setRegistered] = useState<BenchmarkInfo | null>(null);

  const [rKey, setRKey] = useState("");
  const [rVersion, setRVersion] = useState("");
  const [rBenchmark, setRBenchmark] = useState("");

  const [listDraft, setListDraft] = useState("");
  const [listKey, setListKey] = useState("");
  const [openRun, setOpenRun] = useState<string | null>(null);
  const runsQ = useEvalRuns(listKey);

  const canRegister = bKey.trim() !== "" && bName.trim() !== "" && cases.length > 0 && cases.every(caseValid);
  const canRun = rKey.trim() !== "" && rVersion.trim() !== "" && rBenchmark.trim() !== "";

  const setCase = (id: number, field: keyof Omit<CaseDraft, "id">, value: string): void =>
    setCases((cur) => cur.map((c) => (c.id === id ? { ...c, [field]: value } : c)));

  const submitBenchmark = (): void => {
    const payload: BenchmarkCase[] = cases.map((c) => ({
      outcome_kind: c.outcome_kind.trim(),
      predicted_verdict: c.predicted_verdict.trim(),
      verified_verdict: c.verified_verdict.trim(),
      confidence: Number(c.confidence),
      version: c.version.trim() || null,
    }));
    register.mutate(
      { key: bKey.trim(), name: bName.trim(), cases: payload },
      {
        onSuccess: (b) => {
          setRegistered(b);
          toast.success(`benchmark ${b.name} registered (${b.case_count} cases)`);
        },
        onError: (e) => toast.fail("register benchmark", e),
      },
    );
  };

  const runColumns = [
    { label: "When", cell: (r: EvalRun) => fmtTime(r.created_at), sortValue: (r: EvalRun) => r.created_at },
    { label: "Candidate", cell: (r: EvalRun) => r.candidate_version },
    { label: "Baseline", cell: (r: EvalRun) => r.baseline_version ?? "—" },
    { label: "Benchmark", cell: (r: EvalRun) => r.benchmark_id },
    {
      label: "Verdict",
      cell: (r: EvalRun) => (
        <span style={css(`color:${r.verdict === "pass" ? "var(--status-ok)" : r.verdict === "fail" ? "var(--status-warn)" : "var(--text-primary)"};`)}>{r.verdict}</span>
      ),
    },
    { label: "Actor", cell: (r: EvalRun) => r.actor },
  ] as const;

  const opened = (runsQ.data ?? []).find((r) => r.id === openRun) ?? null;

  return (
    <AdminWindow page={props}>
      <datalist id="eval-keys">
        {(keysQ.data ?? []).map((k) => (
          <option key={k.key} value={k.key} />
        ))}
      </datalist>

      <Panel title="Register benchmark">
        <div style={css("display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr));gap:8px;")}>
          <Field label="Prompt key">
            <input list="eval-keys" value={bKey} onChange={(e) => setBKey(e.target.value)} maxLength={256} style={controlStyle} />
          </Field>
          <Field label="Benchmark name">
            <input value={bName} onChange={(e) => setBName(e.target.value)} maxLength={256} style={controlStyle} />
          </Field>
        </div>
        <div style={css("display:flex;flex-direction:column;gap:8px;")}>
          <span style={css("font-size:0.875rem;font-weight:600;color:var(--text-muted);")}>{`Cases (${cases.length})`}</span>
          {cases.map((c) => (
            <div key={c.id} style={css("display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,160px),1fr));gap:8px;align-items:end;")}>
              {CASE_FIELDS.map(([field, label]) => (
                <Field key={field} label={label}>
                  <input
                    type={field === "confidence" ? "number" : "text"}
                    min={field === "confidence" ? 0 : undefined}
                    max={field === "confidence" ? 1 : undefined}
                    step={field === "confidence" ? "0.01" : undefined}
                    value={c[field]}
                    onChange={(e) => setCase(c.id, field, e.target.value)}
                    style={controlStyle}
                  />
                </Field>
              ))}
              <ActionButton label="Remove case" disabled={cases.length === 1} onClick={() => setCases((cur) => cur.filter((x) => x.id !== c.id))} />
            </div>
          ))}
        </div>
        <div style={actionRow}>
          <ActionButton label="Add case" onClick={() => setCases((cur) => [...cur, blankCase()])} />
          <span style={css("flex:1;")} />
          <ActionButton label="Register benchmark" tone="accent" pending={register.isPending} disabled={!canRegister} onClick={submitBenchmark} />
        </div>
        {registered ? (
          <div style={css("display:flex;flex-direction:column;gap:8px;padding-top:8px;border-top:1px solid var(--border-soft);")}>
            <KvGrid
              rows={[
                ["benchmark id", registered.id],
                ["key", registered.key],
                ["name", registered.name],
                ["cases", String(registered.case_count)],
                ["created", `${fmtTime(registered.created_at)} by ${registered.created_by}`],
              ]}
            />
            <div style={actionRow}>
              <ActionButton
                label="Use for a run"
                onClick={() => {
                  setRKey(registered.key);
                  setRBenchmark(registered.id);
                }}
              />
            </div>
          </div>
        ) : null}
      </Panel>

      <Panel title="Start evaluation run">
        <div style={css("display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr));gap:8px;")}>
          <Field label="Prompt key">
            <input list="eval-keys" value={rKey} onChange={(e) => setRKey(e.target.value)} maxLength={256} style={controlStyle} />
          </Field>
          <Field label="Candidate version">
            <input value={rVersion} onChange={(e) => setRVersion(e.target.value)} maxLength={32} style={controlStyle} />
          </Field>
          <Field label="Benchmark ID">
            <input value={rBenchmark} onChange={(e) => setRBenchmark(e.target.value)} maxLength={64} style={controlStyle} />
          </Field>
        </div>
        <div style={actionRow}>
          <span style={css("flex:1;")} />
          <ActionButton
            label="Start run"
            tone="accent"
            pending={start.isPending}
            disabled={!canRun}
            onClick={() =>
              start.mutate(
                { key: rKey.trim(), candidate_version: rVersion.trim(), benchmark_id: rBenchmark.trim() },
                {
                  onSuccess: (r) => {
                    toast.success(`eval run ${r.candidate_version}: ${r.verdict}`);
                    setListDraft(r.key);
                    setListKey(r.key);
                    setOpenRun(r.id);
                  },
                  onError: (e) => toast.fail("eval run", e),
                },
              )
            }
          />
        </div>
      </Panel>

      <Panel title="Evaluation runs">
        <form
          style={actionRow}
          onSubmit={(e) => {
            e.preventDefault();
            setListKey(listDraft.trim());
            setOpenRun(null);
          }}
        >
          <Field label="Prompt key">
            <input list="eval-keys" value={listDraft} onChange={(e) => setListDraft(e.target.value)} placeholder="vr.researcher.system" style={{ ...controlStyle, maxWidth: 560 }} />
          </Field>
          <SubmitButton label="List runs" disabled={listDraft.trim() === ""} pending={runsQ.isFetching} />
        </form>
        {listKey === "" ? (
          <div style={css(FAINT + "font-size:0.875rem;")}>Runs are listed per prompt key.</div>
        ) : (
          <>
            <QueryState loading={runsQ.isLoading} error={runsQ.error} empty={(runsQ.data ?? []).length === 0} emptyTitle="No evaluation runs" emptyText="No evaluation runs were found for this prompt key." onRetry={() => void runsQ.refetch()} />
            {(runsQ.data ?? []).length > 0 ? (
              <Table caption="Evaluation runs" rows={runsQ.data ?? []} columns={runColumns} rowKey={(r) => r.id} selectedKey={openRun} onRowClick={(r) => setOpenRun(r.id === openRun ? null : r.id)} />
            ) : null}
            {opened ? (
              <section aria-labelledby="eval-run-report" style={css("display:flex;flex-direction:column;gap:8px;min-width:0;")}>
                <h3 id="eval-run-report" style={css("margin:0;font-size:0.875rem;color:var(--text-primary);")}>Report for {opened.candidate_version}</h3>
                <StructuredValue value={opened.report} />
              </section>
            ) : null}
          </>
        )}
      </Panel>
    </AdminWindow>
  );
}
