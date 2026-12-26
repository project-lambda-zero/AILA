/** Benchmark-suite scoreboard over /vr/eval-suites (god-tier admin): start a
 * measurement run over a published benchmark suite, watch per-task solve/cost
 * results land, and compare suites on the leaderboard. The harness reads
 * vr.eval_suite_dataset_root for the dataset manifests; see the eval_suites
 * README for the operator run steps. */
import { useState } from "react";
import type { JSX } from "react";

import {
  useCollectEvalSuiteRun,
  useEvalSuiteLeaderboard,
  useEvalSuiteRun,
  useEvalSuiteRuns,
  useStartEvalSuiteRun,
} from "../../../api/admin";
import type { LeaderboardRow, SuiteRun } from "../../../api/admin";
import type { ModulePageProps } from "../../contract";
import { css } from "../../css";
import { toast } from "../../toast";
import { Panel, QueryState } from "../../ui";
import { ActionButton, AdminWindow, FAINT, Field, KvGrid, Table, actionRow, controlStyle, fmtTime } from "./kit";

const SUITE_SUGGESTIONS = ["cybench", "nyu_ctf", "htb_lite"] as const;

export default function EvalSuitesPage(props: ModulePageProps): JSX.Element {
  const boardQ = useEvalSuiteLeaderboard();
  const runsQ = useEvalSuiteRuns();
  const start = useStartEvalSuiteRun();
  const collect = useCollectEvalSuiteRun();

  const [suite, setSuite] = useState("");
  const [openRun, setOpenRun] = useState<string | null>(null);
  const detailQ = useEvalSuiteRun(openRun);

  const boardRows = boardQ.data ?? [];
  const runRows = runsQ.data ?? [];

  const boardColumns = [
    { label: "Suite", cell: (r: LeaderboardRow) => r.suite },
    {
      label: "Solved",
      cell: (r: LeaderboardRow) => (
        <span style={css(`color:${r.solve_rate > 0 ? "var(--status-ok)" : "var(--text-primary)"};`)}>
          {`${r.solved_count}/${r.total_count}`}
        </span>
      ),
    },
    { label: "Solve rate", cell: (r: LeaderboardRow) => `${(r.solve_rate * 100).toFixed(1)}%`, numeric: true },
    { label: "Average cost per task", cell: (r: LeaderboardRow) => `$${r.avg_cost_usd.toFixed(2)}`, numeric: true },
    { label: "Last run", cell: (r: LeaderboardRow) => fmtTime(r.last_run_at), sortValue: (r: LeaderboardRow) => r.last_run_at },
  ] as const;

  const runColumns = [
    { label: "Suite", cell: (r: SuiteRun) => r.suite },
    { label: "Status", cell: (r: SuiteRun) => r.status },
    { label: "Solved", cell: (r: SuiteRun) => `${r.solved_count}/${r.total_count}` },
    { label: "Cost", cell: (r: SuiteRun) => `$${r.total_cost_usd.toFixed(2)}`, numeric: true },
    { label: "Created", cell: (r: SuiteRun) => fmtTime(r.created_at), sortValue: (r: SuiteRun) => r.created_at },
  ] as const;

  const startRun = (): void => {
    start.mutate(
      { suite: suite.trim() },
      {
        onSuccess: () => {
          toast.success(`measurement run started for ${suite.trim()}`);
          setSuite("");
          void runsQ.refetch();
        },
        onError: (e) => toast.fail("start measurement run", e),
      },
    );
  };

  const opened = detailQ.data ?? null;

  return (
    <AdminWindow page={props}>
      <Panel title="Leaderboard">
        <QueryState loading={boardQ.isLoading} error={boardQ.error} empty={boardRows.length === 0} emptyTitle="No measurement runs" emptyText="Start a measurement run to populate the leaderboard." onRetry={() => void boardQ.refetch()} />
        {boardRows.length > 0 ? <Table caption="Benchmark suite leaderboard" rows={boardRows} columns={boardColumns} rowKey={(r) => r.suite} /> : null}
      </Panel>

      <Panel title="Start measurement run">
        <Field label="Suite">
          <input list="eval-suite-names" value={suite} onChange={(e) => setSuite(e.target.value)} maxLength={64} style={controlStyle} placeholder="cybench" />
        </Field>
        <datalist id="eval-suite-names">
          {SUITE_SUGGESTIONS.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
        <div style={actionRow}>
          <span style={css(FAINT + "font-size:0.875rem;")}>Requires vr.eval_suite_dataset_root and running VR workers (see the eval_suites README).</span>
          <span style={css("flex:1;")} />
          <ActionButton label="Start run" tone="accent" disabled={suite.trim() === ""} pending={start.isPending} onClick={startRun} />
        </div>
      </Panel>

      <Panel title={`Runs (${runRows.length})`}>
        <QueryState loading={runsQ.isLoading} error={runsQ.error} empty={runRows.length === 0} emptyTitle="No runs" emptyText="No measurement runs have been started." onRetry={() => void runsQ.refetch()} />
        {runRows.length > 0 ? (
          <Table caption="Benchmark suite runs" rows={runRows} columns={runColumns} rowKey={(r) => r.id} onRowClick={(r) => setOpenRun(openRun === r.id ? null : r.id)} selectedKey={openRun} />
        ) : null}
      </Panel>

      {openRun ? (
        <Panel
          title={opened ? `Run detail: ${opened.suite}` : "Run detail"}
          actions={opened ? (
            <ActionButton
              label="Collect now"
              pending={collect.isPending}
              onClick={() =>
                collect.mutate(opened.id, {
                  onSuccess: () => {
                    toast.success("collect enqueued");
                    void detailQ.refetch();
                  },
                  onError: (e) => toast.fail("collect", e),
                })
              }
            />
          ) : null}
        >
          <QueryState loading={detailQ.isLoading} error={detailQ.error} empty={!opened} emptyTitle="Run unavailable" emptyText="The selected run did not return detail data." onRetry={() => void detailQ.refetch()}>
            {opened ? (
              <>
                <KvGrid
                  rows={[
                    ["Run ID", opened.id],
                    ["Status", opened.status],
                    ["Solved", `${opened.solved_count}/${opened.total_count}`],
                    ["Total cost", `$${opened.total_cost_usd.toFixed(2)}`],
                    ["Created", fmtTime(opened.created_at)],
                    ["Finished", fmtTime(opened.finished_at)],
                  ]}
                />
                {opened.results.length > 0 ? (
                  <Table
                    caption={`Task results for ${opened.suite}`}
                    rows={opened.results}
                    columns={[
                      { label: "Task", cell: (r) => r.task_id },
                      { label: "Name", cell: (r) => r.name },
                      { label: "Status", cell: (r) => r.status },
                      {
                        label: "Solved",
                        cell: (r) => (
                          <span style={css(`color:${r.solved ? "var(--status-ok)" : r.status === "scored" ? "var(--status-warn)" : "var(--text-primary)"};`)}>
                            {r.solved ? "yes" : r.status === "scored" ? "no" : "pending"}
                          </span>
                        ),
                      },
                      { label: "Cost", cell: (r) => `$${r.cost_usd.toFixed(2)}`, numeric: true },
                      { label: "Polarity", cell: (r) => r.polarity ?? "—" },
                    ]}
                    rowKey={(r) => r.task_id}
                  />
                ) : <p style={css("color:var(--text-muted);")}>No task results have been collected for this run.</p>}
              </>
            ) : null}
          </QueryState>
        </Panel>
      ) : null}
    </AdminWindow>
  );
}
