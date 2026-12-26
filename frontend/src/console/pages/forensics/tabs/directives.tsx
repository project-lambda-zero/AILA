import type { JSX } from "react";
import { useState } from "react";

import { useMutation, useQueryClient } from "@tanstack/react-query";

import { apiFetch } from "../../../../api/client";
import { parseDirective, parseRows, useForensicsQuery } from "../../../../api/forensics";
import type { Directive } from "../../../../api/forensics";
import { apiErrDetail } from "../../../../api/parse";
import { toast } from "../../../toast";
import { Panel } from "../../../ui/Panel";
import { DirectiveCreateForm } from "../forms";
import { Checkbox } from "../formControls";
import { CtlBtn, DataTable, VerdictBadge } from "../panels";
import type { TableColumn } from "../panels";
import { DownloadBtn, queryState } from "./shared";
import type { TabProps } from "./shared";

const COLS: TableColumn<Directive>[] = [
  { field: "text", label: "Directive" },
  {
    field: "investigation_id",
    label: "Scope",
    width: 130,
    render: (r) => (r.investigation_id ? `Investigation ${r.investigation_id.slice(0, 8)}` : "Project-wide"),
  },
  { field: "active", label: "Active", width: 70, render: (r) => (r.active ? "Yes" : "No") },
  { field: "verdict", label: "Verdict", width: 110, render: (r) => <VerdictBadge verdict={r.verdict} /> },
  { field: "strategy_family", label: "Strategy", width: 140 },
  { field: "created_by", label: "Created by", width: 130 },
  { field: "created_at", label: "Created", width: 170 },
];

export function DirectivesTab({ projectId }: TabProps): JSX.Element {
  const qc = useQueryClient();
  const [includeInactive, setIncludeInactive] = useState(false);
  const q = useForensicsQuery(
    projectId,
    ["directives", String(includeInactive)],
    `/forensics/projects/${projectId}/directives?include_inactive=${includeInactive}`,
    (raw) => parseRows(raw, parseDirective),
  );
  const rows = q.data ?? [];
  const [openForm, setOpenForm] = useState(false);
  const state = queryState(q, "no directives.", "/directives", rows.length === 0);
  const del = useMutation({
    mutationFn: async (id: string): Promise<void> => {
      await apiFetch<unknown>(`/forensics/projects/${projectId}/directives/${id}`, { method: "DELETE" });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["forensics", projectId, "directives"] }),
    onError: (e) => toast.fail("deactivate directive", apiErrDetail(e)),
  });
  return (
    <>
      <Panel
        title="Directives"
        eyebrow={`${rows.length}`}
        className="forensics-panel"
        actions={
          <>
            <Checkbox checked={includeInactive} onChange={setIncludeInactive} label="Include inactive" />
            <DownloadBtn
              path={`/forensics/projects/${projectId}/directives.md`}
              filename={`directives-${projectId.slice(0, 8)}.md`}
              label="Download Markdown"
            />
            <CtlBtn label="New directive" tone="accent" onClick={() => setOpenForm(true)} />
          </>
        }
      >
        {state ?? (
          <DataTable
            rows={rows}
            columns={COLS}
            rowActions={(r) =>
              r.active ? (
                <CtlBtn
                  label={del.isPending && del.variables === r.id ? "Deactivating\u2026" : "Deactivate"}
                  ariaLabel={`Deactivate directive ${r.text}`}
                  tone="danger"
                  disabled={del.isPending}
                  onClick={() => window.confirm("Soft-delete this directive?") && del.mutate(r.id)}
                />
              ) : null
            }
          />
        )}
      </Panel>
      {openForm ? <DirectiveCreateForm projectId={projectId} onClose={() => setOpenForm(false)} /> : null}
    </>
  );
}
