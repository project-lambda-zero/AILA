/** ML-Ops lifecycle console over /admin/lifecycle/* (god-tier admin): pick a
 * prompt key, inspect its per-version metrics, transition journal, shadow
 * report and cohort routing, and drive every lifecycle action the router
 * exposes. Promote, rollback and canary change what production traffic runs,
 * so they arm on the first click and commit on the second. */
import { useState } from "react";
import type { JSX } from "react";

import {
  useCanarySignal,
  useCohortRoute,
  useLifecycleAction,
  useLifecycleTransitions,
  usePromptKeys,
  useShadowReport,
  useShadowRun,
  useVersionMetrics,
} from "../../../api/admin";
import type { LifecycleAction, LifecycleTransition, VersionMetricsRow } from "../../../api/admin";
import type { ModulePageProps } from "../../contract";
import { css } from "../../css";
import { toast } from "../../toast";
import { Panel, QueryState } from "../../ui";
import StructuredValue from "../StructuredValue";
import { ActionButton, AdminWindow, ConfirmActionButton, FAINT, Field, KvGrid, SubmitButton, Table, actionRow, controlStyle, fmtTime } from "./kit";

export default function LifecyclePage(props: ModulePageProps): JSX.Element {
  const keysQ = usePromptKeys();
  const [keyDraft, setKeyDraft] = useState("");
  const [key, setKey] = useState("");
  const [version, setVersion] = useState("");
  const [reason, setReason] = useState("");
  const [benchmarkId, setBenchmarkId] = useState("");
  const [targetVersion, setTargetVersion] = useState("");
  const [cohort, setCohort] = useState("10");
  const [drift, setDrift] = useState("0");
  const [cost, setCost] = useState("0");
  const [sampleN, setSampleN] = useState("5");
  const [invDraft, setInvDraft] = useState("");
  const [invId, setInvId] = useState("");

  const metricsQ = useVersionMetrics(key);
  const transitionsQ = useLifecycleTransitions(key);
  const shadowQ = useShadowReport(key, version);
  const routeQ = useCohortRoute(key, invId);
  const action = useLifecycleAction();
  const signal = useCanarySignal();
  const shadowRun = useShadowRun();

  const busy = action.isPending;
  const canAct = key !== "" && version.trim() !== "";
  const cohortN = Number(cohort);
  const pendingAction = action.isPending ? (action.variables?.action ?? null) : null;

  const run = (a: LifecycleAction): void => {
    action.mutate(a, {
      onSuccess: (t) => toast.success(`${a.action}: ${t.key} v${t.version} ${t.from_stage} → ${t.to_stage}`),
      onError: (e) => toast.fail(a.action, e),
    });
  };
  const base = { key, version: version.trim(), reason };

  const metricColumns = [
    { label: "Version", cell: (r: VersionMetricsRow) => r.version },
    { label: "Stage", cell: (r: VersionMetricsRow) => r.latest_stage ?? "—" },
    { label: "Evaluation", cell: (r: VersionMetricsRow) => r.eval_verdict ?? "—" },
    { label: "Approvers", cell: (r: VersionMetricsRow) => `${r.approver_count} / ${r.evaluated_count}` },
    { label: "Quorum", cell: (r: VersionMetricsRow) => `${(r.quorum_accept_rate * 100).toFixed(0)}%`, numeric: true },
    { label: "Cost", cell: (r: VersionMetricsRow) => `$${r.cost_usd_total.toFixed(4)} (${r.cost_call_count})`, numeric: true },
    { label: "Drift", cell: (r: VersionMetricsRow) => r.drift_status ?? "—" },
  ] as const;

  const transitionColumns = [
    { label: "When", cell: (t: LifecycleTransition) => fmtTime(t.created_at), sortValue: (t: LifecycleTransition) => t.created_at },
    { label: "Version", cell: (t: LifecycleTransition) => t.version },
    { label: "Transition", cell: (t: LifecycleTransition) => `${t.from_stage} → ${t.to_stage}` },
    { label: "Actor", cell: (t: LifecycleTransition) => t.actor },
    { label: "Reason", cell: (t: LifecycleTransition) => t.reason || "—" },
  ] as const;

  return (
    <AdminWindow page={props}>
      <form
        style={actionRow}
        onSubmit={(e) => {
          e.preventDefault();
          setKey(keyDraft.trim());
          setVersion("");
          setInvId("");
        }}
      >
        <Field label="Prompt key">
          <input
            list="lifecycle-keys"
            value={keyDraft}
            onChange={(e) => setKeyDraft(e.target.value)}
            placeholder="e.g. vr.researcher.system"
            style={{ ...controlStyle, maxWidth: 560 }}
          />
        </Field>
        <datalist id="lifecycle-keys">
          {(keysQ.data ?? []).map((k) => (
            <option key={k.key} value={k.key} />
          ))}
        </datalist>
        <SubmitButton label="Load lifecycle" disabled={keyDraft.trim() === ""} />
      </form>

      {key === "" ? (
        <div style={css(FAINT + "font-size:0.875rem;")}>Load a prompt key to inspect its lifecycle.</div>
      ) : (
        <>
          <Panel title={`Versions · ${key}`}>
            <QueryState loading={metricsQ.isLoading} error={metricsQ.error} empty={(metricsQ.data ?? []).length === 0} emptyTitle="No lifecycle activity" emptyText="No lifecycle activity was recorded for this prompt key." onRetry={() => void metricsQ.refetch()} />
            {(metricsQ.data ?? []).length > 0 ? (
              <Table
                caption="Prompt lifecycle versions"
                rows={metricsQ.data ?? []}
                columns={metricColumns}
                rowKey={(r) => r.version}
                selectedKey={version}
                onRowClick={(r) => setVersion(r.version)}
              />
            ) : null}
          </Panel>

          <Panel title="Lifecycle actions">
            <div style={css("display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,180px),1fr));gap:8px;")}>
              <Field label="Version">
                <input value={version} onChange={(e) => setVersion(e.target.value)} style={controlStyle} />
              </Field>
              <Field label="Benchmark ID (evaluate)">
                <input value={benchmarkId} onChange={(e) => setBenchmarkId(e.target.value)} style={controlStyle} />
              </Field>
              <Field label="Rollback target (optional)">
                <input value={targetVersion} onChange={(e) => setTargetVersion(e.target.value)} style={controlStyle} />
              </Field>
              <Field label="Canary cohort (%)">
                <input type="number" min={1} max={100} value={cohort} onChange={(e) => setCohort(e.target.value)} style={controlStyle} />
              </Field>
            </div>
            <Field label="Reason">
              <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={4096} style={controlStyle} />
            </Field>
            <div style={actionRow}>
              <ActionButton
                label="Evaluate"
                tone="accent"
                pending={pendingAction === "evaluate"}
                disabled={!canAct || benchmarkId.trim() === "" || busy}
                onClick={() => run({ action: "evaluate", body: { key, version: version.trim(), benchmark_id: benchmarkId.trim() } })}
              />
              <ActionButton label="Approve" tone="ok" pending={pendingAction === "approve"} disabled={!canAct || busy} onClick={() => run({ action: "approve", body: base })} />
              <ActionButton label="Run shadow" pending={pendingAction === "shadow"} disabled={!canAct || busy} onClick={() => run({ action: "shadow", body: base })} />
              <ConfirmActionButton
                label="Start canary"
                confirmLabel={`Confirm canary ${cohortN}%`}
                pending={pendingAction === "canary"}
                disabled={!canAct || busy || !Number.isInteger(cohortN) || cohortN < 1 || cohortN > 100}
                onConfirm={() => run({ action: "canary", body: { ...base, cohort_percent: cohortN } })}
              />
              <ConfirmActionButton
                label="Promote"
                confirmLabel="Confirm promote to production"
                pending={pendingAction === "promote"}
                disabled={!canAct || busy}
                onConfirm={() => run({ action: "promote", body: base })}
              />
              <ConfirmActionButton
                label="Roll back"
                confirmLabel="Confirm rollback"
                pending={pendingAction === "rollback"}
                disabled={!canAct || busy}
                onConfirm={() => run({ action: "rollback", body: { ...base, target_version: targetVersion.trim() || null } })}
              />
            </div>
            <div style={css("display:flex;gap:16px;flex-wrap:wrap;align-items:flex-end;padding-top:8px;border-top:1px solid var(--border-soft);")}>
              <div style={actionRow}>
                <Field label="Drift">
                  <input type="number" min={0} step="any" value={drift} onChange={(e) => setDrift(e.target.value)} style={{ ...controlStyle, width: 120 }} />
                </Field>
                <Field label="Cost (USD)">
                  <input type="number" min={0} step="any" value={cost} onChange={(e) => setCost(e.target.value)} style={{ ...controlStyle, width: 120 }} />
                </Field>
                <ActionButton
                  label="Send canary signal"
                  pending={signal.isPending}
                  disabled={key === "" || Number(drift) < 0 || Number(cost) < 0 || drift === "" || cost === ""}
                  onClick={() =>
                    signal.mutate(
                      { key, drift: Number(drift), cost: Number(cost) },
                      {
                        onSuccess: (r) => (r.fired ? toast.error(`canary held: ${r.reason}`) : toast.info(`canary signal: ${r.reason || "within limits"}`)),
                        onError: (e) => toast.fail("canary signal", e),
                      },
                    )
                  }
                />
              </div>
              <div style={actionRow}>
                <Field label="Shadow samples">
                  <input type="number" min={1} max={100} value={sampleN} onChange={(e) => setSampleN(e.target.value)} style={{ ...controlStyle, width: 120 }} />
                </Field>
                <ActionButton
                  label="Run shadow comparison"
                  pending={shadowRun.isPending}
                  disabled={!canAct || Number(sampleN) < 1 || Number(sampleN) > 100}
                  onClick={() =>
                    shadowRun.mutate(
                      { key, version: version.trim(), sample_n: Number(sampleN) },
                      {
                        onSuccess: (r) => toast.success(`shadow run: ${r.sample_succeeded}/${r.sample_attempted} samples, ${r.regressions} regressions`),
                        onError: (e) => toast.fail("shadow run", e),
                      },
                    )
                  }
                />
              </div>
            </div>
          </Panel>

          {version !== "" ? (
            <Panel title={`Shadow report · v${version}`}>
              <QueryState loading={shadowQ.isLoading} error={shadowQ.error} empty={shadowQ.isSuccess && shadowQ.data === null} emptyTitle="No shadow report" emptyText="No shadow report was recorded for this version." onRetry={() => void shadowQ.refetch()} />
              {shadowQ.data ? (
                <>
                  <KvGrid
                    rows={[
                      ["Samples", `${shadowQ.data.sample_succeeded} / ${shadowQ.data.sample_attempted}`],
                      ["Faithfulness", shadowQ.data.mean_faithfulness.toFixed(3)],
                      ["Determinism", shadowQ.data.mean_determinism.toFixed(3)],
                      ["Regressions", String(shadowQ.data.regressions)],
                      ["Actor", shadowQ.data.actor],
                      ["Recorded", fmtTime(shadowQ.data.created_at)],
                    ]}
                  />
                  <section aria-labelledby="lifecycle-diff-summary" style={css("display:flex;flex-direction:column;gap:8px;min-width:0;")}>
                    <h3 id="lifecycle-diff-summary" style={css("margin:0;font-size:0.875rem;color:var(--text-primary);")}>Diff summary</h3>
                    <StructuredValue value={shadowQ.data.diff_summary} />
                  </section>
                </>
              ) : null}
            </Panel>
          ) : null}

          <Panel title="Cohort route">
            <form
              style={actionRow}
              onSubmit={(e) => {
                e.preventDefault();
                setInvId(invDraft.trim());
              }}
            >
              <Field label="Investigation ID">
                <input value={invDraft} onChange={(e) => setInvDraft(e.target.value)} placeholder="Investigation identifier" style={{ ...controlStyle, maxWidth: 560 }} />
              </Field>
              <SubmitButton label="Resolve" disabled={invDraft.trim() === ""} pending={routeQ.isFetching} />
            </form>
            {invId !== "" ? (
              <>
                <QueryState loading={routeQ.isLoading} error={routeQ.error} empty={false} onRetry={() => void routeQ.refetch()} />
                {routeQ.data ? (
                  <KvGrid
                    rows={[
                      ["Resolved version", routeQ.data.version ?? "—"],
                      ["Bucket", String(routeQ.data.bucket)],
                      ["On canary", routeQ.data.on_canary ? "yes" : "no"],
                      ["Canary version", routeQ.data.canary_version ?? "—"],
                      ["Production version", routeQ.data.production_version ?? "—"],
                      ["Cohort (%)", routeQ.data.cohort_percent == null ? "—" : String(routeQ.data.cohort_percent)],
                    ]}
                  />
                ) : null}
              </>
            ) : null}
          </Panel>

          <Panel title="Transition journal">
            <QueryState loading={transitionsQ.isLoading} error={transitionsQ.error} empty={(transitionsQ.data ?? []).length === 0} emptyTitle="No transitions" emptyText="No lifecycle transitions have been journaled for this prompt key." onRetry={() => void transitionsQ.refetch()} />
            {(transitionsQ.data ?? []).length > 0 ? (
              <Table caption="Lifecycle transition journal" rows={transitionsQ.data ?? []} columns={transitionColumns} rowKey={(t) => t.id} onRowClick={(t) => setVersion(t.version)} selectedKey={null} />
            ) : null}
          </Panel>
        </>
      )}
    </AdminWindow>
  );
}
