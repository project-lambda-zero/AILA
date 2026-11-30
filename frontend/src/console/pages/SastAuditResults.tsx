import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense, useMemo, useState, type JSX } from "react";

import { apiFetch } from "../../api/client";
import { asRecord, readNum, readRecordArray, readStr } from "../../api/parse";
import type { Investigation } from "../../api/types";
import { StatusBadge } from "./badges";
import "./SastCodeWorkbench.css";

const SastCodeWorkbench = lazy(() => import("./SastCodeWorkbench"));

export interface SastDiagnosticLocation {
  path: string | null;
  lineStart: number | null;
  lineEnd: number | null;
  columnStart: number | null;
  columnEnd: number | null;
}

export interface SastDiagnostic extends SastDiagnosticLocation {
  id: string;
  skillId: string;
  investigationId: string;
  outcomeId: string;
  message: string;
  description: string;
  severity: string;
  confidence: string | null;
  relatedLocations: SastDiagnosticLocation[];
}

interface SastResult {
  skillId: string;
  title: string;
  phase: string;
  investigationId: string;
  status: string;
  outcomeKind: string | null;
  confidence: string | null;
  summary: string | null;
}

interface SastAggregate {
  parentStatus: string;
  results: SastResult[];
  statusCounts: Record<string, number>;
  diagnostics: SastDiagnostic[];
}

type SastSortField = "phase" | "skill" | "status" | "outcome" | "summary";
type SastSortDirection = "ascending" | "descending";
type SastSort = { field: SastSortField; direction: SastSortDirection } | null;

const SAST_SORT_COLUMNS: Array<{
  field: SastSortField;
  label: string;
  value: (result: SastResult) => string | null;
}> = [
  { field: "phase", label: "Phase", value: (result) => result.phase },
  { field: "skill", label: "Skill", value: (result) => result.title },
  { field: "status", label: "State", value: (result) => result.status },
  { field: "outcome", label: "Outcome", value: (result) => result.outcomeKind },
  { field: "summary", label: "Evidence summary", value: (result) => result.summary },
];

function compareText(left: string, right: string): number {
  const compared = left.localeCompare(right, undefined, { numeric: true, sensitivity: "base" });
  if (compared !== 0) return compared;
  return left < right ? -1 : left > right ? 1 : 0;
}

function sortLoadedResults(results: SastResult[], sort: SastSort): Array<{ result: SastResult; sourceIndex: number }> {
  const identified = results.map((result, sourceIndex) => ({ result, sourceIndex }));
  if (!sort) return identified;
  const column = SAST_SORT_COLUMNS.find((candidate) => candidate.field === sort.field);
  if (!column) return identified;
  const factor = sort.direction === "ascending" ? 1 : -1;
  return identified.sort((left, right) => {
    const leftValue = column.value(left.result);
    const rightValue = column.value(right.result);
    const leftMissing = leftValue === null || leftValue.trim() === "";
    const rightMissing = rightValue === null || rightValue.trim() === "";
    if (leftMissing || rightMissing) {
      if (leftMissing !== rightMissing) return leftMissing ? 1 : -1;
    } else {
      const compared = compareText(leftValue, rightValue) * factor;
      if (compared !== 0) return compared;
    }
    const skillOrder = compareText(left.result.skillId, right.result.skillId);
    if (skillOrder !== 0) return skillOrder;
    const investigationOrder = compareText(left.result.investigationId, right.result.investigationId);
    return investigationOrder || left.sourceIndex - right.sourceIndex;
  });
}

function parseLocation(value: unknown): SastDiagnosticLocation | null {
  const row = asRecord(value);
  if (!row) return null;
  return {
    path: readStr(row, "path"),
    lineStart: readNum(row, "line_start"),
    lineEnd: readNum(row, "line_end"),
    columnStart: readNum(row, "column_start"),
    columnEnd: readNum(row, "column_end"),
  };
}

function parseDiagnostic(value: unknown): SastDiagnostic | null {
  const row = asRecord(value);
  const location = parseLocation(value);
  const id = row ? readStr(row, "id") : null;
  const skillId = row ? readStr(row, "skill_id") : null;
  const investigationId = row ? readStr(row, "investigation_id") : null;
  const outcomeId = row ? readStr(row, "outcome_id") : null;
  if (!row || !location || !id || !skillId || !investigationId || !outcomeId) return null;
  return {
    ...location,
    id,
    skillId,
    investigationId,
    outcomeId,
    message: readStr(row, "message") ?? "Untitled SAST finding",
    description: readStr(row, "description") ?? "",
    severity: readStr(row, "severity") ?? "unknown",
    confidence: readStr(row, "confidence"),
    relatedLocations: readRecordArray(row, "related_locations").flatMap((item) => {
      const related = parseLocation(item);
      return related ? [related] : [];
    }),
  };
}

function parseAggregate(value: unknown): SastAggregate {
  const row = asRecord(value);
  if (!row) return { parentStatus: "unknown", results: [], statusCounts: {}, diagnostics: [] };
  const rawResults = Array.isArray(row.results) ? row.results : [];
  const results = rawResults.flatMap((item) => {
    const result = asRecord(item);
    if (!result) return [];
    const skillId = readStr(result, "skill_id");
    const investigationId = readStr(result, "investigation_id");
    if (!skillId || !investigationId) return [];
    return [{
      skillId,
      title: readStr(result, "title") ?? skillId,
      phase: readStr(result, "phase") ?? "detection",
      investigationId,
      status: readStr(result, "status") ?? "unknown",
      outcomeKind: readStr(result, "outcome_kind"),
      confidence: readStr(result, "confidence"),
      summary: readStr(result, "summary"),
    }];
  });
  const rawCounts = asRecord(row.status_counts) ?? {};
  const statusCounts = Object.fromEntries(Object.entries(rawCounts).map(([key, count]) => [key, typeof count === "number" ? count : 0]));
  return {
    parentStatus: readStr(row, "parent_status") ?? "unknown",
    results,
    statusCounts,
    diagnostics: readRecordArray(row, "diagnostics").flatMap((item) => {
      const diagnostic = parseDiagnostic(item);
      return diagnostic ? [diagnostic] : [];
    }),
  };
}

export default function SastAuditResults({ targetId, onOpenXray }: {
  targetId: string;
  onOpenXray: (investigation: Investigation) => void;
}): JSX.Element {
  const [workbenchOpen, setWorkbenchOpen] = useState(false);
  const [sort, setSort] = useState<SastSort>(null);
  const auditsQ = useQuery({
    queryKey: ["sast-audit", "parents", targetId],
    queryFn: async () => {
      const data = await apiFetch<unknown>(`/vr/investigations?target_id=${encodeURIComponent(targetId)}&kind=sast_audit&limit=20`);
      return (Array.isArray(data) ? data : []).map(asRecord).filter((row): row is Record<string, unknown> => row !== null);
    },
    refetchInterval: 15000,
  });
  const auditId = auditsQ.data?.map((row) => readStr(row, "id")).find((id) => id !== null) ?? null;
  const aggregateQ = useQuery({
    queryKey: ["sast-audit", "aggregate", auditId],
    queryFn: async () => parseAggregate(await apiFetch<unknown>(
      `/vr/targets/${encodeURIComponent(targetId)}/sast-audit-aggregate?audit_id=${encodeURIComponent(auditId ?? "")}`,
    )),
    enabled: auditId !== null,
    refetchInterval: 5000,
  });
  const orderedResults = useMemo(
    () => sortLoadedResults(aggregateQ.data?.results ?? [], sort),
    [aggregateQ.data?.results, sort],
  );
  const cycleSort = (field: SastSortField): void => {
    setSort((current) => {
      if (!current || current.field !== field) return { field, direction: "ascending" };
      return current.direction === "ascending" ? { field, direction: "descending" } : null;
    });
  };
  if (auditsQ.isPending) return <p className="sast-audit-results__message">Loading prepared SAST audits...</p>;
  if (auditsQ.isError) return (
    <div className="sast-audit-results__message tone-err" role="alert">
      <span>Could not load prepared SAST audits: {auditsQ.error instanceof Error ? auditsQ.error.message : "Request failed."}</span>
      <button type="button" className="button-ghost" onClick={() => void auditsQ.refetch()} disabled={auditsQ.isFetching}>Retry</button>
    </div>
  );
  if (auditId === null) return <p className="sast-audit-results__message">No SAST prepared audit has been dispatched for this source target.</p>;
  if (aggregateQ.isError) return <p className="sast-audit-results__message">The SAST audit aggregate could not be loaded.</p>;
  const aggregate = aggregateQ.data;
  if (!aggregate) return <p className="sast-audit-results__message">Loading all 16 skill investigations...</p>;
  return (
    <div className="sast-audit-results">
      <div className="sast-audit-results__status">
        <StatusBadge value={aggregate.parentStatus} />
        <span>{aggregate.results.length} skills · {aggregate.results.filter((result) => result.phase === "detection").length} detectors</span>
        {Object.entries(aggregate.statusCounts).map(([status, count]) => <span key={status}>{status}: {count}</span>)}
        <button type="button" className="button-ghost" onClick={() => setWorkbenchOpen(true)}>Open code workbench ({aggregate.diagnostics.length} problems)</button>
      </div>
      <div className="data-table-scroll sast-audit-results__table-scroll">
        <table className="dp-table sast-audit-results__table" aria-label="SAST prepared skill results">
          <thead><tr>{SAST_SORT_COLUMNS.map((column) => {
            const direction = sort?.field === column.field ? sort.direction : null;
            return <th key={column.field} scope="col" aria-sort={direction ?? "none"}>
              <button
                type="button"
                className="dp-sort-button"
                aria-label={`Sort by ${column.label}`}
                title={direction === "ascending" ? "Sort descending" : direction === "descending" ? "Clear sort" : "Sort ascending"}
                onClick={() => cycleSort(column.field)}
              >
                <span>{column.label}</span>
                <span aria-hidden="true">{direction === "ascending" ? "▲" : direction === "descending" ? "▼" : "↕"}</span>
              </button>
            </th>;
          })}</tr></thead>
          <tbody>{orderedResults.map(({ result, sourceIndex }) => <tr
            key={`${result.skillId}:${result.investigationId}:${sourceIndex}`}
            data-skill-id={result.skillId}
            data-investigation-id={result.investigationId}
          >
            <td>{result.phase}</td>
            <td>
              <button type="button" className="sast-audit-results__link" onClick={() => onOpenXray({ id: result.investigationId, title: result.title, target_id: targetId, status: result.status, kind: "audit" })}>{result.title}</button>
              <code className="sast-audit-results__skill-id">{result.skillId}</code>
            </td>
            <td><StatusBadge value={result.status} /></td>
            <td>{result.outcomeKind ?? "pending"}{result.confidence ? ` · ${result.confidence}` : ""}</td>
            <td className="sast-audit-results__summary">{result.summary ?? "No primary outcome yet."}</td>
          </tr>)}</tbody>
        </table>
      </div>
      {workbenchOpen ? <Suspense fallback={<p className="sast-audit-results__message">Loading code workbench...</p>}>
        <SastCodeWorkbench targetId={targetId} auditId={auditId} diagnostics={aggregate.diagnostics} onClose={() => setWorkbenchOpen(false)} />
      </Suspense> : null}
    </div>
  );
}
