import { Suspense, useEffect, useState, type JSX } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Field } from "@/components/ui/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { useDraftPoc, useVrFinding } from "../../../../api/hooks";
import { readStr } from "../../../../api/parse";
import type { Investigation, Message } from "../../../../api/types";
import { css } from "../../../css";
import { toast } from "../../../toast";
import { ActButton, actionRow, formLabel } from "../actions";
import { LazyCodeBlock } from "../LazyCode";
import { H } from "../theme";
import { pocCodeFromMessage } from "./derive";

// The draft runs on the VR worker; stop polling once it has had this long.
const DRAFT_POLL_LIMIT_MS = 180_000;

interface PendingDraft {
  findingId: string;
  baseline: string | null;
  startedAt: number;
}

// PROOF OF CONCEPT pane body: the linked finding's stored PoC (falling back
// to the transcript's PoC turn) and an operator "draft PoC" action that
// queues an LLM draft and polls the finding until its PoC code changes.
export function PocPanelBody({ inv, pocMsg }: { inv: Investigation | undefined; pocMsg: Message | undefined }): JSX.Element {
  const findingIds = inv?.linked_finding_ids ?? [];
  const [picked, setPicked] = useState("");
  const findingId = findingIds.includes(picked) ? picked : (findingIds[0] ?? null);
  const [pending, setPending] = useState<PendingDraft | null>(null);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const polling = pending !== null && pending.findingId === findingId;
  const finding = useVrFinding(findingId, polling);
  const draft = useDraftPoc();

  const storedCode = finding.data?.poc?.code ?? null;
  const skipReason = finding.data?.poc_skip_reason?.trim() || null;
  useEffect(() => {
    if (!pending || pending.findingId !== findingId) return;

    if (storedCode !== pending.baseline) {
      toast.success("PoC draft ready");
      setPending(null);
    } else if (skipReason) {
      toast.info("PoC drafting skipped");
      setPending(null);
    } else if (Date.now() - pending.startedAt > DRAFT_POLL_LIMIT_MS) {
      toast.info("PoC draft still running; reopen this view later to see it");
      setPending(null);
    }
  }, [pending, findingId, storedCode, skipReason, finding.dataUpdatedAt]);

  const queueDraft = (): void => {
    if (!findingId) return;
    draft.mutate(findingId, {
      onSuccess: () => {
        toast.info("PoC draft queued");
        setPending({ findingId, baseline: storedCode, startedAt: Date.now() });
      },
      onError: (err) => toast.fail("draft PoC", err),
    });
  };

  const poc = finding.data?.poc ?? null;
  const transcriptCode = pocMsg ? pocCodeFromMessage(pocMsg) : "";
  const code = poc?.code ?? transcriptCode;
  const language = poc?.language ?? (pocMsg ? readStr(pocMsg.payload, "language") : null) ?? "python";
  const findingTitle = finding.data?.title?.trim() || finding.data?.root_cause.trim() || finding.data?.vulnerable_function.trim() || null;
  const findingItems = findingIds.map((value) => ({
    value,
    label: value === findingId && findingTitle ? findingTitle : value.slice(0, 8),
  }));
  const differential = poc !== null && poc.crashes_vulnerable > 0 && poc.crashes_patched === 0;
  const differentialVerdict = poc === null
    ? null
    : differential
      ? "vulnerable build crashes; patched build does not"
      : poc.crashes_vulnerable > 0
        ? "not differential: both builds recorded crashes"
        : "no vulnerable-build crash recorded";

  const requestDraft = (): void => {
    if (code) setConfirmReplace(true);
    else queueDraft();
  };
  const copyCode = (): void => {
    if (!code) return;
    if (!navigator.clipboard) {
      toast.error("copy PoC code failed: clipboard unavailable");
      return;
    }
    void navigator.clipboard.writeText(code).then(
      () => toast.success("PoC code copied"),
      (err) => toast.fail("copy PoC code", err),
    );
  };
  const downloadCode = (): void => {
    if (!code) return;
    const extension = language.toLowerCase() === "python" ? "py" : language.toLowerCase() === "c" ? "c" : "txt";
    const artifactId = findingId ?? inv?.id ?? "investigation";
    const blob = new Blob([code], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${artifactId}-poc.${extension}`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div style={css("padding:var(--space-2);display:flex;flex-direction:column;gap:var(--space-2);")}>
      <div style={actionRow}>
        {findingIds.length > 1 ? (
          <>
            <span style={formLabel}>finding</span>
            <Field className="w-auto min-w-36">
              <Select items={findingItems} value={findingId ?? ""} onValueChange={(next) => setPicked(next ?? "")}>
                <SelectTrigger aria-label="finding" size="sm" className="w-full font-mono text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {findingItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </Field>
          </>
        ) : findingId ? (
          <span style={formLabel}>finding {findingId.slice(0, 8)}</span>
        ) : (
          <span style={formLabel}>no linked finding; drafting needs a dispatched finding</span>
        )}
        <span style={css("flex:1;")} />
        <ActButton label="copy code" disabled={!code} onClick={copyCode} />
        <ActButton label="download code" disabled={!code} onClick={downloadCode} />
        <ActButton
          label={code ? "redraft PoC" : "draft PoC"}
          pendingLabel="queueing…"
          tone="accent"
          disabled={!findingId || !finding.isSuccess || polling}
          pending={draft.isPending}
          onClick={requestDraft}
        />
      </div>
      {findingId ? (
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 border-b border-border/60 pb-2 text-sm">
          <span className="text-xs uppercase tracking-[0.08em] text-muted-foreground">finding</span>
          <span className="font-medium text-foreground">{findingTitle ?? findingId}</span>
          <span className="font-mono text-xs text-muted-foreground">{findingId}</span>
        </div>
      ) : null}
      {code ? (
        <div className="text-xs uppercase tracking-[0.06em] text-muted-foreground">
          PoC source: {poc ? "stored finding" : "investigation transcript"} · language {language}
        </div>
      ) : null}
      {poc ? (
        <section aria-label="PoC differential run" className="rounded-sm border border-border/70 bg-muted/20 p-3">
          <div className="flex flex-wrap items-baseline gap-2">
            <span className="text-xs uppercase tracking-[0.08em] text-muted-foreground">differential verdict</span>
            <span className="text-sm" style={{ color: differential ? H.mint : "var(--status-warn)" }}>{differentialVerdict}</span>
          </div>
          <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-4">
            <div><dt className="text-muted-foreground">vulnerable runs</dt><dd>{poc.crashes_vulnerable}/5 crashes</dd></div>
            <div><dt className="text-muted-foreground">patched runs</dt><dd>{poc.crashes_patched}/1 crashes</dd></div>
            <div><dt className="text-muted-foreground">exit code</dt><dd>{poc.exit_code ?? "not recorded"}</dd></div>
            <div><dt className="text-muted-foreground">ASan report</dt><dd>{poc.asan_report.trim() ? "captured" : "none recorded"}</dd></div>
          </dl>
        </section>
      ) : null}
      {polling && !skipReason ? <div role="status" className="flex items-center gap-2 text-sm text-[var(--status-warn)]"><Spinner /> drafting on the VR worker; polling the finding…</div> : null}
      {code ? (
        <Suspense fallback={<div role="status" className="flex items-center gap-2 p-3 text-sm text-muted-foreground"><Spinner /> loading editor…</div>}>
          <LazyCodeBlock code={code} language={language} />
        </Suspense>
      ) : (
        <Empty className="gap-0 border-0 p-4"><EmptyDescription>{skipReason ? `PoC drafting skipped: ${skipReason}` : "no proof-of-concept drafted yet."}</EmptyDescription></Empty>
      )}
      {poc?.asan_report.trim() ? (
        <details className="rounded-sm border border-border/70 bg-muted/20 p-2">
          <summary className="cursor-pointer text-xs uppercase tracking-[0.08em] text-muted-foreground">captured ASan report</summary>
          <pre aria-label="ASan report" className="mt-2 overflow-auto whitespace-pre-wrap break-words font-mono text-xs text-foreground">{poc.asan_report}</pre>
        </details>
      ) : null}
      <AlertDialog open={confirmReplace} onOpenChange={setConfirmReplace}>
        <AlertDialogContent data-xray-confirm>
          <AlertDialogHeader>
            <AlertDialogTitle>Replace the existing PoC?</AlertDialogTitle>
            <AlertDialogDescription>
              Queue a new draft for {findingTitle ?? findingId}. The current source remains visible until the worker returns a replacement.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep existing PoC</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => {
              setConfirmReplace(false);
              queueDraft();
            }}>Queue replacement</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
