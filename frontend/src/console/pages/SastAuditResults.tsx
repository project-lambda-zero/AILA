import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense, useMemo, useState, type JSX } from "react";

import { apiFetch } from "../../api/client";
import { apiErrDetail, asRecord, readNum, readRecordArray, readStr } from "../../api/parse";
import type { Investigation } from "../../api/types";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { StatusBadge } from "./badges";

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
  const location = {
    path: readStr(row, "path"),
    lineStart: readNum(row, "line_start"),
    lineEnd: readNum(row, "line_end"),
    columnStart: readNum(row, "column_start"),
    columnEnd: readNum(row, "column_end"),
  };
  return Object.values(location).some((value) => value !== null) ? location : null;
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
  if (!row) throw new Error("Malformed SAST audit aggregate: expected a JSON object.");
  const parentStatus = readStr(row, "parent_status");
  if (!parentStatus) throw new Error("Malformed SAST audit aggregate: parent_status is required.");
  if (!Array.isArray(row.results)) throw new Error("Malformed SAST audit aggregate: results must be an array.");
  const results = row.results.map((item, index): SastResult => {
    const result = asRecord(item);
    const skillId = result ? readStr(result, "skill_id") : null;
    const investigationId = result ? readStr(result, "investigation_id") : null;
    if (!result || !skillId || !investigationId) {
      throw new Error(`Malformed SAST audit aggregate: invalid result at index ${index}.`);
    }
    return {
      skillId,
      title: readStr(result, "title") ?? skillId,
      phase: readStr(result, "phase") ?? "detection",
      investigationId,
      status: readStr(result, "status") ?? "unknown",
      outcomeKind: readStr(result, "outcome_kind"),
      confidence: readStr(result, "confidence"),
      summary: readStr(result, "summary"),
    };
  });
  const rawCounts = asRecord(row.status_counts);
  if (!rawCounts) throw new Error("Malformed SAST audit aggregate: status_counts must be an object.");
  const statusCounts = Object.fromEntries(Object.entries(rawCounts).map(([key, count]) => {
    if (typeof count !== "number" || !Number.isInteger(count) || count < 0) {
      throw new Error(`Malformed SAST audit aggregate: invalid status count for ${key}.`);
    }
    return [key, count];
  }));
  if (row.diagnostics !== undefined && !Array.isArray(row.diagnostics)) {
    throw new Error("Malformed SAST audit aggregate: diagnostics must be an array.");
  }
  const diagnostics = (Array.isArray(row.diagnostics) ? row.diagnostics : []).map((item, index) => {
    const diagnostic = parseDiagnostic(item);
    if (!diagnostic) throw new Error(`Malformed SAST audit aggregate: invalid diagnostic at index ${index}.`);
    const source = asRecord(item);
    const related = source?.related_locations;
    if (related !== undefined && !Array.isArray(related)) {
      throw new Error(`Malformed SAST audit aggregate: invalid related locations at diagnostic ${index}.`);
    }
    if (Array.isArray(related) && related.some((location) => parseLocation(location) === null)) {
      throw new Error(`Malformed SAST audit aggregate: invalid related location at diagnostic ${index}.`);
    }
    return diagnostic;
  });
  return { parentStatus, results, statusCounts, diagnostics };
}

function SastQueryError({ message, detail, onRetry, retrying }: {
  message: string;
  detail?: string;
  onRetry: () => void;
  retrying: boolean;
}): JSX.Element {
  return (
    <Alert variant="destructive">
      <AlertTitle>{message}</AlertTitle>
      {detail ? <AlertDescription>{detail}</AlertDescription> : null}
      <AlertAction>
        <Button variant="outline" size="sm" onClick={onRetry} disabled={retrying}>
          Retry
        </Button>
      </AlertAction>
    </Alert>
  );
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
  if (auditsQ.isPending) return (
    <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
      <Spinner aria-label="Loading prepared SAST audits" />
      <span>Loading prepared SAST audits...</span>
    </div>
  );
  if (auditsQ.isError) return (
    <SastQueryError
      message={`Could not load prepared SAST audits: ${apiErrDetail(auditsQ.error)}`}
      onRetry={() => void auditsQ.refetch()}
      retrying={auditsQ.isFetching}
    />
  );
  if (auditId === null) return (
    <Alert>
      <AlertTitle>No SAST prepared audit has been dispatched for this source target.</AlertTitle>
    </Alert>
  );
  if (aggregateQ.isError) return (
    <SastQueryError
      message="The SAST audit aggregate could not be loaded."
      detail={apiErrDetail(aggregateQ.error)}
      onRetry={() => void aggregateQ.refetch()}
      retrying={aggregateQ.isFetching}
    />
  );
  const aggregate = aggregateQ.data;
  if (!aggregate) return (
    <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
      <Spinner aria-label="Loading all skill investigations" />
      <span>Loading all 16 skill investigations...</span>
    </div>
  );
  return (
    <div className="flex min-w-0 max-w-full flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
        <StatusBadge value={aggregate.parentStatus} />
        <span>{aggregate.results.length} skills · {aggregate.results.filter((result) => result.phase === "detection").length} detectors</span>
        {Object.entries(aggregate.statusCounts).map(([status, count]) => <span key={status}>{status}: {count}</span>)}
        <Button variant="outline" size="sm" onClick={() => setWorkbenchOpen(true)}>
          Open code workbench ({aggregate.diagnostics.length} problems)
        </Button>
      </div>
      {aggregate.results.length === 0 ? (
        <Empty className="max-w-full border-0 p-4">
          <EmptyHeader>
            <EmptyTitle>No SAST skill results</EmptyTitle>
            <EmptyDescription>The prepared audit returned no skill investigation results.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div
          className="min-w-0 max-w-full overflow-auto overscroll-contain rounded-md border border-border bg-card"
          role="region"
          aria-label="SAST prepared skill results"
          tabIndex={0}
        >
          <Table aria-label="SAST prepared skill results">
            <TableHeader>
              <TableRow>
                {SAST_SORT_COLUMNS.map((column) => {
                  const direction = sort?.field === column.field ? sort.direction : null;
                  return (
                    <TableHead
                      key={column.field}
                      scope="col"
                      aria-sort={direction === "ascending" ? "ascending" : direction === "descending" ? "descending" : "none"}
                    >
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="-ml-2 font-medium"
                        aria-label={`Sort by ${column.label}`}
                        title={direction === "ascending" ? "Sort descending" : direction === "descending" ? "Clear sort" : "Sort ascending"}
                        onClick={() => cycleSort(column.field)}
                      >
                        {column.label}
                        {direction === "ascending" ? " ↑" : direction === "descending" ? " ↓" : ""}
                      </Button>
                    </TableHead>
                  );
                })}
              </TableRow>
            </TableHeader>
            <TableBody>
              {orderedResults.map(({ result, sourceIndex }) => (
                <TableRow
                  key={`${result.skillId}:${result.investigationId}:${sourceIndex}`}
                  data-skill-id={result.skillId}
                  data-investigation-id={result.investigationId}
                >
                  <TableCell>{result.phase}</TableCell>
                  <TableCell>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-auto max-w-full min-h-8 justify-start whitespace-normal break-words px-0 text-left text-[13px] font-normal"
                      onClick={() => onOpenXray({ id: result.investigationId, title: result.title, target_id: targetId, status: result.status, kind: "audit" })}
                    >
                      {result.title}
                    </Button>
                    <code className="mt-0.5 block font-mono text-xs tabular-nums text-muted-foreground">{result.skillId}</code>
                  </TableCell>
                  <TableCell><StatusBadge value={result.status} /></TableCell>
                  <TableCell>{result.outcomeKind ?? "pending"}{result.confidence ? ` · ${result.confidence}` : ""}</TableCell>
                  <TableCell className="max-w-[420px] break-words">{result.summary ?? "No primary outcome yet."}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {workbenchOpen ? <Suspense fallback={<div className="flex items-center gap-2" role="status"><Spinner aria-label="Loading code workbench" /><span>Loading code workbench...</span></div>}>
        <SastCodeWorkbench targetId={targetId} auditId={auditId} diagnostics={aggregate.diagnostics} onClose={() => setWorkbenchOpen(false)} />
      </Suspense> : null}
    </div>
  );
}
