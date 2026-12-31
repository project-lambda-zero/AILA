/** Eval benchmarks + runs over /admin/eval (god-tier admin): register a
 * benchmark of pre-scored cases, score a candidate prompt version against a
 * benchmark, and list the scored runs for a key with their verdict and report.
 * The backend has no benchmark list route, so a registered benchmark's id is
 * surfaced from the register response and from each run row. */
import { useEffect, useRef, useState } from "react";
import type { JSX } from "react";

import { useEvalRuns, usePromptKeys, useRegisterBenchmark, useStartEvalRun } from "../../../api/admin";
import type { BenchmarkCase, BenchmarkInfo, EvalRun } from "../../../api/admin";
import type { ModulePageProps } from "../../contract";
import { toast } from "../../toast";
import { StructuredData } from "../../StructuredData";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ActButton } from "../xray/actions";
import { StatusBadge } from "../badges";
import { AdminWindow, Field, KvGrid, QueryState, Section, SubmitButton, Table, fmtTime } from "./kit";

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
  ["outcome_kind", "outcome kind"],
  ["predicted_verdict", "predicted"],
  ["verified_verdict", "verified"],
  ["confidence", "confidence 0..1"],
  ["version", "version (optional)"],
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
  const caseButtonRefs = useRef(new Map<number, HTMLButtonElement>());
  const addCaseRef = useRef<HTMLButtonElement>(null);
  const [focusAfterRemove, setFocusAfterRemove] = useState<number | "add" | null>(null);
  const [registered, setRegistered] = useState<BenchmarkInfo | null>(null);

  useEffect(() => {
    if (focusAfterRemove === null) return;
    const target = focusAfterRemove === "add" ? addCaseRef.current : caseButtonRefs.current.get(focusAfterRemove);
    target?.focus();
    setFocusAfterRemove(null);
  }, [focusAfterRemove]);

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

  const removeCase = (index: number, id: number): void => {
    const successor = cases[index + 1] ?? cases[index - 1];
    setFocusAfterRemove(successor?.id ?? "add");
    setCases((cur) => cur.filter((item) => item.id !== id));
  };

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
    { label: "when", cell: (r: EvalRun) => fmtTime(r.created_at) },
    { label: "candidate", cell: (r: EvalRun) => r.candidate_version },
    { label: "baseline", cell: (r: EvalRun) => r.baseline_version ?? "—" },
    { label: "benchmark", cell: (r: EvalRun) => r.benchmark_id },
    {
      label: "verdict",
      cell: (r: EvalRun) => (
        <StatusBadge value={r.verdict} tone={r.verdict === "pass" ? "ok" : r.verdict === "fail" ? "warn" : "muted"} />
      ),
    },
    { label: "actor", cell: (r: EvalRun) => r.actor },
  ] as const;

  const opened = (runsQ.data ?? []).find((r) => r.id === openRun) ?? null;

  return (
    <AdminWindow page={props}>
      <datalist id="eval-keys">
        {(keysQ.data ?? []).map((k) => (
          <option key={k.key} value={k.key} />
        ))}
      </datalist>

      <Section title="register benchmark">
        <div className="grid gap-2 md:grid-cols-2">
          <Field label="prompt key">
            <Input list="eval-keys" value={bKey} onChange={(e) => setBKey(e.target.value)} maxLength={256} />
          </Field>
          <Field label="name">
            <Input value={bName} onChange={(e) => setBName(e.target.value)} maxLength={256} />
          </Field>
        </div>
        <div className="flex flex-col gap-2">
          <span className="text-xs font-medium text-muted-foreground">{`cases (${cases.length})`}</span>
          {cases.map((c, index) => (
            <div key={c.id} className="grid items-end gap-2 md:grid-cols-2 xl:grid-cols-[repeat(5,minmax(0,1fr))_auto]">
              {CASE_FIELDS.map(([field, label]) => (
                <Field key={field} label={`${label} (case ${index + 1})`}>
                  <Input
                    type={field === "confidence" ? "number" : "text"}
                    min={field === "confidence" ? 0 : undefined}
                    max={field === "confidence" ? 1 : undefined}
                    step={field === "confidence" ? "0.01" : undefined}
                    value={c[field]}
                    onChange={(e) => setCase(c.id, field, e.target.value)}
                   
                  />
                </Field>
              ))}
              <Button
                ref={(element) => {
                  if (element) caseButtonRefs.current.set(c.id, element);
                  else caseButtonRefs.current.delete(c.id);
                }}
                type="button"
                variant="outline"
                size="sm"
                aria-label={`Remove case ${index + 1}`}
                disabled={cases.length === 1}
                onClick={() => removeCase(index, c.id)}
              >
                Remove
              </Button>
            </div>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button ref={addCaseRef} type="button" variant="outline" size="sm" onClick={() => setCases((cur) => [...cur, blankCase()])}>+ case</Button>
          <span className="flex-1" />
          <ActButton label="register" tone="accent" pending={register.isPending} disabled={!canRegister} onClick={submitBenchmark} />
        </div>
        {registered ? (
          <div className="flex flex-col gap-2 border-t border-border pt-2">
            <KvGrid
              rows={[
                ["benchmark id", registered.id],
                ["key", registered.key],
                ["name", registered.name],
                ["cases", String(registered.case_count)],
                ["created", `${fmtTime(registered.created_at)} by ${registered.created_by}`],
              ]}
            />
            <div className="flex flex-wrap items-center gap-2">
              <ActButton
                label="use for a run"
                onClick={() => {
                  setRKey(registered.key);
                  setRBenchmark(registered.id);
                }}
              />
            </div>
          </div>
        ) : null}
      </Section>

      <Section title="start eval run">
        <div className="grid gap-2 lg:grid-cols-3">
          <Field label="prompt key">
            <Input list="eval-keys" value={rKey} onChange={(e) => setRKey(e.target.value)} maxLength={256} />
          </Field>
          <Field label="candidate version">
            <Input value={rVersion} onChange={(e) => setRVersion(e.target.value)} maxLength={32} />
          </Field>
          <Field label="benchmark id">
            <Input value={rBenchmark} onChange={(e) => setRBenchmark(e.target.value)} maxLength={64} />
          </Field>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex-1" />
          <ActButton
            label="start run"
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
      </Section>

      <Section title="runs">
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setListKey(listDraft.trim());
            setOpenRun(null);
          }}
        >
          <Input className="w-[min(340px,100%)]" aria-label="prompt key" list="eval-keys" value={listDraft} onChange={(e) => setListDraft(e.target.value)} placeholder="prompt key" />
          <SubmitButton label="list runs" disabled={listDraft.trim() === ""} pending={runsQ.isFetching} />
        </form>
        {listKey === "" ? (
          <div className="text-sm text-muted-foreground">Runs are listed per prompt key.</div>
        ) : (
          <>
            <QueryState loading={runsQ.isLoading} error={runsQ.error} empty={(runsQ.data ?? []).length === 0} emptyText="no eval runs for this key" />
            {(runsQ.data ?? []).length > 0 ? (
              <Table rows={runsQ.data ?? []} columns={runColumns} rowKey={(r) => r.id} selectedKey={openRun} onRowClick={(r) => setOpenRun(r.id === openRun ? null : r.id)} />
            ) : null}
            {opened ? (
              <StructuredData label="Evaluation report" value={opened.report} />
            ) : null}
          </>
        )}
      </Section>
    </AdminWindow>
  );
}
