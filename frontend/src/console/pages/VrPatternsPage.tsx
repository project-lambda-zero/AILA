import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { FormEvent, JSX } from "react";

import { apiFetch } from "../../api/client";
import { fetchFieldOptions } from "../../api/mutations";
import type { FieldOption } from "../../api/mutations";
import { asRecord } from "../../api/parse";
import type { PageOpenerProps, WindowChromeProps } from "../contract";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { StatusBadge } from "./badges";
import { PAGE_CONFIGS } from "./configs";
import DataPage from "./DataPage";

/** One `/vr/patterns/applicable` result: the pattern plus its retrieval score
 * and the signals that matched it. */
interface Ranked {
  pattern: Record<string, unknown>;
  score: number;
  matched_by: string[];
}

function toRanked(raw: unknown): Ranked[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((r) => {
    const rec = asRecord(r) ?? {};
    return {
      pattern: asRecord(rec["pattern"]) ?? {},
      score: typeof rec["score"] === "number" ? (rec["score"] as number) : 0,
      matched_by: Array.isArray(rec["matched_by"]) ? (rec["matched_by"] as unknown[]).map((m) => String(m)) : [],
    };
  });
}

/** Modal tool over `GET /vr/patterns/applicable`: the operator picks a
 * workspace + free-text question (plus optional target_kind / primary_language
 * / k) and sees the ranked patterns the retrieval gate would surface to an
 * agent. Read-only -- it never mutates a pattern. */
function ApplicablePreview({
  onClose,
  onCreateWorkspace,
}: {
  onClose: () => void;
  onCreateWorkspace?: () => void;
}): JSX.Element {
  const wsQ = useQuery<FieldOption[]>({
    queryKey: ["vr-workspaces-options"],
    queryFn: () => fetchFieldOptions({ endpoint: "/vr/workspaces", valueField: "id", labelField: "name" }),
    retry: false,
    refetchOnWindowFocus: false,
  });
  const workspaces = wsQ.data ?? [];

  const [workspaceId, setWorkspaceId] = useState("");
  const [query, setQuery] = useState("");
  const [targetKind, setTargetKind] = useState("");
  const [primaryLanguage, setPrimaryLanguage] = useState("");
  const [k, setK] = useState("5");
  const [results, setResults] = useState<Ranked[] | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const invokerRef = useRef<HTMLElement | null>(
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  useEffect(() => () => {
    invokerRef.current?.focus({ preventScroll: true });
  }, []);

  const canRun = workspaceId !== "" && query.trim() !== "" && !running;

  const run = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!canRun) return;
    setRunning(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set("workspace_id", workspaceId);
      params.set("query", query.trim());
      if (targetKind.trim() !== "") params.set("target_kind", targetKind.trim());
      if (primaryLanguage.trim() !== "") params.set("primary_language", primaryLanguage.trim());
      params.set("k", k.trim() === "" ? "5" : k.trim());
      const raw = await apiFetch<unknown>(`/vr/patterns/applicable?${params.toString()}`);
      setResults(toRanked(raw));
    } catch (err) {
      setError(err instanceof Error ? err.message : "request failed");
      setResults(null);
    } finally {
      setRunning(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        aria-modal="true"
        finalFocus={false}
        aria-label="applicable patterns preview"
        showCloseButton={false}
        className="flex max-h-[85vh] w-[min(720px,94vw)] flex-col overflow-hidden p-0 sm:max-w-3xl"
      >
        <DialogHeader className="flex-none flex-row items-center justify-between border-b border-border px-4 py-3">
          <DialogTitle>applicable patterns preview</DialogTitle>
          <DialogClose render={<Button type="button" variant="ghost" size="icon-sm" aria-label="close" autoFocus />}>
            <span aria-hidden="true">×</span>
          </DialogClose>
        </DialogHeader>

        <form onSubmit={run} className="flex flex-none flex-col gap-3 border-b border-border px-4 py-3">
          <DialogDescription>
            simulate the retrieval gate an agent hits: only active patterns in the workspace/team/global scope chain are ranked and returned.
          </DialogDescription>
          <FieldGroup className="gap-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="pattern-preview-workspace">workspace *</FieldLabel>
                <Select
                  value={workspaceId || null}
                  onValueChange={(value) => setWorkspaceId(value ?? "")}
                  disabled={wsQ.isLoading || wsQ.isError || workspaces.length === 0}
                >
                  <SelectTrigger id="pattern-preview-workspace" className="w-full" aria-label="workspace">
                    <SelectValue placeholder={wsQ.isLoading ? "Loading workspaces…" : "Select a workspace"} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={null} disabled={wsQ.isLoading}>{wsQ.isLoading ? "Loading…" : "Select a workspace"}</SelectItem>
                    {workspaces.map((w) => <SelectItem key={w.value} value={w.value}>{w.label}</SelectItem>)}
                  </SelectContent>
                </Select>
                {wsQ.isError ? (
                  <Alert variant="destructive">
                    <AlertTitle>Could not load workspaces</AlertTitle>
                    <AlertDescription>{wsQ.error instanceof Error ? wsQ.error.message : "The request failed."}</AlertDescription>
                    <Button type="button" variant="outline" size="sm" onClick={() => void wsQ.refetch()}>Retry workspaces</Button>
                  </Alert>
                ) : null}
                {!wsQ.isLoading && !wsQ.isError && workspaces.length === 0 ? (
                  <Empty className="gap-2 border-0 p-3">
                    <EmptyDescription>No workspaces available. Create one before previewing pattern provenance.</EmptyDescription>
                    {onCreateWorkspace ? <Button type="button" variant="outline" size="sm" onClick={onCreateWorkspace}>Create workspace</Button> : null}
                  </Empty>
                ) : null}
              </Field>
              <Field>
                <FieldLabel htmlFor="pattern-preview-k">results (k)</FieldLabel>
                <Input
                  id="pattern-preview-k"
                  type="number"
                  min={1}
                  max={20}
                  value={k}
                  onChange={(event) => setK(event.target.value)}
                />
              </Field>
            </div>
            <Field>
              <FieldLabel htmlFor="pattern-preview-query">question *</FieldLabel>
              <Input
                id="pattern-preview-query"
                type="text"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="e.g. how do I fuzz a wasm parser for OOB reads"
              />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="pattern-preview-target-kind">target kind</FieldLabel>
                <Input
                  id="pattern-preview-target-kind"
                  type="text"
                  value={targetKind}
                  onChange={(event) => setTargetKind(event.target.value)}
                  placeholder="optional"
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="pattern-preview-language">primary language</FieldLabel>
                <Input
                  id="pattern-preview-language"
                  type="text"
                  value={primaryLanguage}
                  onChange={(event) => setPrimaryLanguage(event.target.value)}
                  placeholder="optional"
                />
              </Field>
            </div>
          </FieldGroup>
          <DialogFooter className="m-0 rounded-none border-0 bg-transparent p-0">
            <Button type="submit" disabled={!canRun}>
              {running ? <Spinner aria-label="Running preview" /> : null}
              {running ? "running…" : "preview"}
            </Button>
          </DialogFooter>
        </form>

        <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto px-4 py-3">
          {error ? (
            <Alert variant="destructive">
              <AlertTitle>Preview failed</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          {results === null ? (
            <Empty className="gap-0 border-0 p-4">
              <EmptyDescription>choose a workspace and question, then run a preview.</EmptyDescription>
            </Empty>
          ) : results.length === 0 ? (
            <Empty className="gap-0 border-0 p-4">
              <EmptyDescription>no applicable patterns for this query.</EmptyDescription>
            </Empty>
          ) : (
            <>
              <div className="font-mono text-xs uppercase tracking-widest text-muted-foreground">
                {results.length} ranked
              </div>
              {results.map((r, i) => {
                const p = r.pattern;
                const id = String(p["id"] ?? i);
                return (
                  <Card key={id} className="gap-2 py-2">
                    <CardHeader className="flex-row items-center justify-between gap-2 px-3">
                      <CardTitle className="min-w-0 break-words text-sm font-normal">{String(p["summary"] ?? "—")}</CardTitle>
                      <span className="shrink-0 font-mono text-[13px] tabular-nums text-primary">{r.score.toFixed(3)}</span>
                    </CardHeader>
                    <CardContent className="flex flex-wrap items-center gap-1.5 px-3">
                      <StatusBadge value={String(p["kind"] ?? "—").replace(/_/g, " ")} tone="muted" />
                      <StatusBadge value={String(p["status"] ?? "—")} tone={String(p["status"] ?? "") === "active" ? "ok" : "muted"} />
                      <StatusBadge value={String(p["scope"] ?? "—")} tone="muted" />
                      {r.matched_by.length > 0 ? (
                        <span className="font-mono text-xs text-muted-foreground">
                          matched by {r.matched_by.join(", ")}
                        </span>
                      ) : null}
                    </CardContent>
                  </Card>
                );
              })}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Bespoke wrapper for the VR patterns page: the declarative DataPage (list +
 * detail + edit + delete + promote/archive actions + kind/status/scope
 * filters) plus a "preview applicable" toolbar control that opens the
 * retrieval-simulation overlay. */
export default function VrPatternsPage(p: WindowChromeProps & PageOpenerProps): JSX.Element {
  const [previewOpen, setPreviewOpen] = useState(false);
  return (
    <>
      <DataPage
        config={PAGE_CONFIGS["vr:patterns"]}
        configKey="vr:patterns"
        {...p}
        toolbarExtra={
          <Button type="button" variant="outline" onClick={() => setPreviewOpen(true)}>
            preview applicable
          </Button>
        }
      />
      {previewOpen ? <ApplicablePreview onClose={() => setPreviewOpen(false)} onCreateWorkspace={p.onOpenPage ? () => p.onOpenPage?.("vr", "workspaces", "vr · workspaces") : undefined} /> : null}
    </>
  );
}
