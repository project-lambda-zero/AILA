import { Suspense, useEffect, useState, type JSX } from "react";

import { useDraftPoc, useVrFinding } from "../../../../api/hooks";
import { readStr } from "../../../../api/parse";
import type { Investigation, Message } from "../../../../api/types";
import { css } from "../../../css";
import { toast } from "../../../toast";
import { QueryState } from "../../../ui/QueryState";
import { ActButton, actionRow, fieldStyle } from "../actions";
import { LazyCodeBlock } from "../LazyCode";
import { H } from "../theme";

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

  const startDraft = (): void => {
    if (!findingId) return;
    draft.mutate(findingId, {
      onSuccess: () => {
        toast.info("PoC draft queued");
        setPending({ findingId, baseline: storedCode, startedAt: Date.now() });
      },
      onError: (err) => toast.fail("Draft PoC", err),
    });
  };

  const poc = finding.data?.poc ?? null;

  const transcriptCode = pocMsg
    ? (readStr(pocMsg.payload, "script_content") ?? readStr(pocMsg.payload, "code") ?? readStr(pocMsg.payload, "pseudocode") ?? "")
    : "";

  const code = poc?.code ?? transcriptCode;
  const language = poc?.language ?? (pocMsg ? readStr(pocMsg.payload, "language") : null) ?? "python";

  return (
    <div style={css("display:flex;flex-direction:column;gap:0;min-width:0;")}>
      <div style={{ ...actionRow, padding: 12, gap: 10 }}>
        {findingIds.length > 1 ? (
          <label style={css("display:flex;flex-direction:column;gap:4px;font-size:14px;color:var(--text-muted);max-width:100%;")}>
            Finding
            <select value={findingId ?? ""} onChange={(e) => setPicked(e.target.value)} style={{ ...fieldStyle, minHeight: 40, maxWidth: "100%", fontSize: 14 }}>
              {findingIds.map((id) => <option key={id} value={id}>{id}</option>)}
            </select>
          </label>
        ) : findingId ? (
          <span style={css("font-size:14px;color:var(--text-muted);overflow-wrap:anywhere;")}>Finding {findingId}</span>
        ) : (
          <span style={css("font-size:14px;line-height:1.5;color:var(--text-muted);")}>No linked finding; drafting requires a dispatched finding</span>
        )}
        <span style={css("flex:1;")} />
        {poc ? (
          <span style={css(`font-size:14px;line-height:1.5;color:${poc.crashes_patched === 0 && poc.crashes_vulnerable > 0 ? H.mint : "var(--text-muted)"};`)}>
            {`Vulnerable ${poc.crashes_vulnerable}/5, Patched ${poc.crashes_patched}/1`}
          </span>
        ) : null}
        <ActButton
          label={code ? "Redraft PoC" : "Draft PoC"}
          pendingLabel="Queueing…"
          tone="accent"
          disabled={!findingId || !finding.isSuccess || polling}
          pending={draft.isPending}
          onClick={startDraft}
        />
      </div>
      {polling && !skipReason ? <div role="status" style={css(`padding:0 12px 12px;font-size:14px;line-height:1.5;color:${H.amber};`)}>Drafting on the VR worker and polling the finding…</div> : null}
      <QueryState
        loading={!code && finding.isLoading}
        error={!code && finding.isError ? finding.error : null}
        empty={!code}
        emptyTitle={findingId ? "No proof of concept yet" : "No linked finding"}
        emptyText={findingId ? (skipReason ? `PoC drafting skipped: ${skipReason}` : "Use Draft PoC to queue a worker-generated reproduction script, or record one in the transcript.") : "A dispatched finding is required before the worker can draft a proof of concept."}
        onRetry={!code && finding.isError ? () => void finding.refetch() : undefined}
      >
        {code ? (
          <Suspense fallback={<pre style={css("margin:0;padding:12px;font-family:var(--font-mono);font-size:14px;line-height:1.5;color:var(--text-primary);white-space:pre-wrap;overflow-wrap:anywhere;")}>{code}</pre>}>
            <LazyCodeBlock code={code} language={language} />
          </Suspense>
        ) : null}
      </QueryState>
    </div>
  );
}
