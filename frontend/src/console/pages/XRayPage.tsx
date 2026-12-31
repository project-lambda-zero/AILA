import { useCallback, useMemo, useState, type JSX } from "react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import {
  useBranches,
  useDispatch,
  useGenerateNarrative,
  useHypotheses,
  useInvestigation,
  useInvestigationControl,
  useLedger,
  useMcpCalls,
  useMessages,
  usePostMessage,
  useToggleFavorite,
} from "../../api/hooks";
import type { Branch, DispatchState, Hypothesis, LedgerRow, McpCall, Message } from "../../api/types";
import { apiErrDetail } from "../../api/parse";
import { getTeamScopeSnapshot } from "../../api/client";
import type { EntityBindingProps, SectionRouteProps, WindowChromeProps } from "../contract";
import { shortCaseId } from "../ids";
import { ConsoleWindow } from "../window";
import { StatusStrip } from "./xray/chrome";
import { nodeStateOf } from "./xray/dispatch";
import { parseView } from "./xray/layout";
import { CommandPalette, KeymapHelp, shellCommands, type PalCmd } from "./xray/Overlays";
import { groupTurns, newestFirst } from "./xray/parsers";
import { VR_PERSONA_RULES, personaOf, type Persona } from "./xray/persona";
import { useXRayShell } from "./xray/useXRayShell";
import { VR_LAYOUT_PANES } from "./xray/vr/constants";
import { deriveToolCalls, findCrashMessage, findPocMessage } from "./xray/vr/derive";
import { FindingView } from "./xray/vr/FindingView";
import { GraphsView } from "./xray/vr/GraphsView";
import type { DetailItem } from "./xray/vr/OraclePanel";
import { OracleView } from "./xray/vr/OracleView";
import { OverviewView } from "./xray/vr/OverviewView";
import { RecordsView } from "./xray/vr/RecordsView";
import { SteeringBar } from "./xray/vr/SteeringBar";
import type { VrControl } from "./xray/vr/TurnsPanel";

// Backend InvestigationStatus lifecycle (aila.platform.contracts.enums). Page-only loading,
// error, unknown, and unrecognized statuses are read-only and never expose run commands.
const KNOWN_INVESTIGATION_STATUSES: readonly string[] = ["created", "running", "paused", "completed", "failed", "abandoned", "stalled"];

/*
 * XRayPage -- faithful port of "VR Investigation - X-Ray.dc.html". A five-layout
 * multi-panel analysis workspace over one VR investigation, switched by the
 * status-bar buttons or number keys 1-5:
 *   1 OVERVIEW -> the multi-agent TURNS stream
 *   2 RECORDS  -> LEDGER + LEDGER ENTRY + HYPOTHESES + HYPOTHESIS
 *   3 GRAPHS   -> DISPATCH HUB node graph + branch lanes
 *   4 ORACLE   -> ORACLE requests + DISPATCH HUB gate + MCP CALLS + DETAIL
 *   5 FINDING  -> FINDING + REACHABILITY + PROOF OF CONCEPT + CRASH
 * Every data-backed panel reads the live /vr investigation, branches,
 * hypotheses and messages API; panels with no backing render honest empty
 * states -- no fabricated verdicts. Layout bodies live in ./xray/vr/.
 */
export default function XRayPage(props: WindowChromeProps & SectionRouteProps & EntityBindingProps): JSX.Element {
  const { section, investigationId, windowId, title, isFocused, onFocus, onBack, onMinimize, onNavigate, isFullscreen, onToggleFullscreen } = props;
  const view = parseView(section);
  const invId = investigationId ?? null;

  const inv = useInvestigation(invId);
  // Resolve the bound entity before starting any dependent reads or mutations.
  // A successful response for a different id is not proof that this deep link exists.
  const liveId = inv.isSuccess && invId !== null && inv.data?.id === invId ? invId : null;
  const branches = useBranches(liveId);
  const hyps = useHypotheses(liveId);
  const msgs = useMessages(liveId);
  const post = usePostMessage(liveId);
  const dispatch = useDispatch(liveId);
  const ledgerRows = useLedger(liveId);
  const mcpCallLog = useMcpCalls(liveId);
  const control = useInvestigationControl(liveId);
  const favorite = useToggleFavorite(liveId);
  const narrative = useGenerateNarrative(liveId);

  const [openDrawer, setOpenDrawer] = useState<string | null>(null);
  const [openTurn, setOpenTurn] = useState<string | null>(null);
  const [ledgerSel, setLedgerSel] = useState<LedgerRow | null>(null);
  const [showAudit, setShowAudit] = useState(false);
  const [hypSel, setHypSel] = useState<Hypothesis | null>(null);
  const [detail, setDetail] = useState<DetailItem | null>(null);
  const [confirmAction, setConfirmAction] = useState<"reset" | "re-enqueue" | null>(null);
  const [confirmExport, setConfirmExport] = useState(false);

  // Loading, rejected, unbound, statusless, and unrecognized details are never live runs.
  const detailStatus = inv.isError
    ? "error"
    : !invId
      ? "unknown"
      : inv.isPending
        ? "loading"
        : inv.isSuccess && liveId === null
          ? "error"
          : (inv.data?.status ?? "").toLowerCase() || "unknown";
  const detailActive = KNOWN_INVESTIGATION_STATUSES.includes(detailStatus);
  const knownLoaded = liveId !== null && inv.isSuccess && inv.data !== undefined && detailActive;
  const invRunning = knownLoaded && detailStatus === "running";
  const isPaused = knownLoaded && detailStatus === "paused";
  const guardedControl: VrControl = {
    isPending: control.isPending,
    isError: control.isError,
    isSuccess: control.isSuccess,
    error: control.error,
    variables: control.variables,
    data: control.data,
    mutate: (action: string) => {
      const allowed = action === "pause" ? invRunning : action === "resume" ? isPaused : knownLoaded;
      if (allowed) control.mutate(action);
    },
  };
  const shell = useXRayShell({ view, panes: VR_LAYOUT_PANES, status: detailStatus, controllable: invRunning || isPaused, control: guardedControl, onNavigate });

  const branchList: Branch[] = useMemo(() => branches.data ?? [], [branches.data]);
  const branchMap = useMemo(() => {
    const map = new Map<string, Branch>();
    for (const b of branchList) map.set(b.id, b);
    return map;
  }, [branchList]);
  const resolvePersona = useCallback(
    (m: Message): Persona => personaOf(m, branchMap, VR_PERSONA_RULES),
    [branchMap],
  );

  const allMsgs: Message[] = useMemo(() => msgs.data ?? [], [msgs.data]);
  const turnGroups: Message[][] = useMemo(() => groupTurns(allMsgs), [allMsgs]);
  const recentMsgs: Message[] = useMemo(() => newestFirst(allMsgs), [allMsgs]);
  const mcpCalls = useMemo(
    () => deriveToolCalls(allMsgs, (m) => personaOf(m, branchMap, VR_PERSONA_RULES)),
    [allMsgs, branchMap],
  );
  const taintMsgs = useMemo(() => allMsgs.filter((m) => m.payload_kind === "taint_flow"), [allMsgs]);
  const pocMsg = useMemo(() => findPocMessage(allMsgs), [allMsgs]);
  const crashMsg = useMemo(() => findCrashMessage(allMsgs), [allMsgs]);

  const hypList: Hypothesis[] = hyps.data ?? [];
  const topHyp = hypList.find((h) => (h.state ?? "").toLowerCase() === "live") ?? hypList[0];
  const liveHyps = hypList.filter((h) => (h.state ?? "").toLowerCase() === "live").length;
  // The engine's draft outcome (answer + confidence + reasoning) drives the
  // finding view; the investigation row carries the ratified verdict head.
  const outcomeMsg = useMemo(() => allMsgs.find((m) => m.payload_kind === "outcome_pending"), [allMsgs]);

  const dispatchState: DispatchState | undefined = dispatch.data;
  const visitedSet = useMemo(() => new Set(dispatchState?.visited ?? []), [dispatchState]);
  const currentSet = useMemo(() => new Set(dispatchState?.current ?? []), [dispatchState]);
  const nodeState = (id: string) => nodeStateOf(id, { invRunning, visited: visitedSet, current: currentSet, branchCount: branchList.length });

  // Real append-only investigation ledger; oracle requests are its kind=request
  // rows. MCP call log (with latency) falls back to the tool-call-derived view
  // until the per-investigation endpoint is live.
  const ledgerData: LedgerRow[] = ledgerRows.data ?? [];
  const requestRows = useMemo(() => ledgerData.filter((r) => r.kind === "request"), [ledgerData]);
  const decisionRows = useMemo(() => ledgerData.filter((r) => r.kind === "decision"), [ledgerData]);
  // kind=recovery rows are the platform's operator/audit trail (every stale-
  // cursor GC, re-enqueue and crash-heal the resilience layer journals). They
  // are not investigation narrative -- a single reconcile sweep can append
  // hundreds -- so they are split out of the main ledger list and hidden
  // behind a toggle, leaving the discovery / decision / objective narrative
  // legible. See ResilienceLayer.emit_recovery_event.
  const narrativeLedger = useMemo(() => ledgerData.filter((r) => r.kind !== "recovery"), [ledgerData]);
  const auditLedger = useMemo(() => ledgerData.filter((r) => r.kind === "recovery"), [ledgerData]);
  const visibleLedger = showAudit ? ledgerData : narrativeLedger;
  const mcpData: McpCall[] = mcpCallLog.data ?? [];

  const caseId = invId ? shortCaseId("vr", invId) : "--";
  const target = inv.data?.title ?? "investigation";
  const promoted = branchList.filter((b) => b.promoted).length;
  const turnCount = inv.data?.message_count ?? allMsgs.length;
  const exportEnabled = knownLoaded && [msgs, ledgerRows, dispatch].every((feed) => feed.isSuccess && !feed.isError);

  const doExport = (): void => {
    if (!invId || !exportEnabled) return;
    const blob = new Blob(
      [JSON.stringify({ investigation: inv.data, messages: allMsgs, ledger: ledgerData, dispatch: dispatchState }, null, 2)],
      { type: "application/json" },
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${caseId}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };
  const requestExport = (): void => {
    if (exportEnabled) setConfirmExport(true);
  };
  const doReset = (): void => {
    if (knownLoaded) setConfirmAction("reset");
  };
  const doReenqueue = (): void => {
    if (knownLoaded) setConfirmAction("re-enqueue");
  };

  /* -------------------------------- layouts ------------------------------ */

  const { pv } = shell;
  const feedFailures = [
    { label: "messages", query: msgs },
    { label: "branches", query: branches },
    { label: "hypotheses", query: hyps },
    { label: "dispatch", query: dispatch },
    { label: "ledger", query: ledgerRows },
    { label: "MCP calls", query: mcpCallLog },
  ].filter((feed) => feed.query.isError);
  const loading = inv.isLoading || msgs.isLoading || branches.isLoading || hyps.isLoading || dispatch.isLoading || ledgerRows.isLoading || mcpCallLog.isLoading;
  let body: JSX.Element;

  if (!invId) {
    body = (
      <Empty className="border-0">
        <EmptyHeader><EmptyTitle>No investigation bound</EmptyTitle><EmptyDescription>Open one from the console.</EmptyDescription></EmptyHeader>
      </Empty>
    );
  } else if (inv.isError) {
    body = (
      <div className="flex flex-1 items-center justify-center">
        <Alert variant="destructive" className="m-5 max-w-xl">
          <AlertTitle>Could not load investigation.</AlertTitle>
          <AlertDescription className="break-words">{apiErrDetail(inv.error)}</AlertDescription>
          <AlertAction><Button type="button" variant="destructive" size="sm" data-tone="err" onClick={() => { void inv.refetch(); }} disabled={inv.isFetching}>Retry</Button></AlertAction>
        </Alert>
      </div>
    );
  } else if (inv.isSuccess && liveId === null) {
    body = (
      <div className="flex flex-1 items-center justify-center">
        <Alert variant="destructive" className="m-5 max-w-xl">
          <AlertTitle>Investigation not found.</AlertTitle>
          <AlertDescription className="break-words">The response did not match the requested investigation "{invId}". No investigation actions are available.</AlertDescription>
          <AlertAction><Button type="button" variant="destructive" size="sm" data-tone="err" onClick={() => { void inv.refetch(); }} disabled={inv.isFetching}>Retry</Button></AlertAction>
        </Alert>
      </div>
    );
  } else if (feedFailures.length > 0) {
    body = (
      <div className="flex flex-1 items-center justify-center">
        <Alert variant="destructive" className="m-5 max-w-xl">
          <AlertTitle>Could not load investigation data.</AlertTitle>
          <AlertDescription className="break-words">{feedFailures.map((feed) => `${feed.label}: ${apiErrDetail(feed.query.error)}`).join("; ")}</AlertDescription>
          <AlertAction>
            <Button type="button" variant="destructive" size="sm" data-tone="err" onClick={() => { for (const feed of feedFailures) void feed.query.refetch(); }} disabled={feedFailures.some((feed) => feed.query.isFetching)}>Retry investigation data</Button>
          </AlertAction>
        </Alert>
      </div>
    );
  } else if (loading) {
    body = <div role="status" className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground"><Spinner /> loading investigation…</div>;
  } else if (view === "overview") {
    body = (
      <OverviewView
        turns={{
          pane: pv("transcript"),
          inv: inv.data,
          actionsEnabled: knownLoaded,
          caseId,
          target,
          control: guardedControl,
          onNarrative: () => {
            if (knownLoaded) narrative.mutate();
          },
          narrativePending: narrative.isPending,
          onFavorite: () => {
            if (knownLoaded) favorite.mutate();
          },
          invRunning,
          isPaused,
          messageCount: allMsgs.length,
          onExport: requestExport,
          onReset: doReset,
          onReenqueue: doReenqueue,
          turnGroups,
          openTurn,
          setOpenTurn,
          resolvePersona,
          branchCount: branchList.length,
          hypCount: hypList.length,
        }}
        shell={shell}
        openDrawer={openDrawer}
        setOpenDrawer={setOpenDrawer}
        inv={inv.data}
        caseId={caseId}
        target={target}
        hypList={hypList}
        liveHyps={liveHyps}
        branchList={branchList}
        turnCount={turnCount}
        promoted={promoted}
        recentMsgs={recentMsgs}
        resolvePersona={resolvePersona}
        onOpenHypothesis={(h) => { setHypSel(h); onNavigate("records"); }}
      />
    );
  } else if (view === "records") {
    body = (
      <RecordsView
        pv={pv}
        branchMap={branchMap}
        narrativeLedger={narrativeLedger}
        auditLedger={auditLedger}
        visibleLedger={visibleLedger}
        showAudit={showAudit}
        setShowAudit={setShowAudit}
        ledgerSel={ledgerSel}
        setLedgerSel={setLedgerSel}
        hypList={hypList}
        liveHyps={liveHyps}
        hypSel={hypSel}
        setHypSel={setHypSel}
      />
    );
  } else if (view === "graphs") {
    body = <GraphsView pv={pv} invId={invId} nodeState={nodeState} branchList={branchList} />;
  } else if (view === "oracle") {
    body = (
      <OracleView
        pv={pv}
        invId={invId}
        requestRows={requestRows}
        decisionRows={decisionRows}
        branchMap={branchMap}
        dispatchState={dispatchState}
        nodeState={nodeState}
        mcpData={mcpData}
        toolCalls={mcpCalls}
        detail={detail}
        setDetail={setDetail}
      />
    );
  } else {
    body = <FindingView pv={pv} invId={invId} inv={inv.data} branchList={branchList} caseId={caseId} outcomeMsg={outcomeMsg} topHyp={topHyp} taintMsgs={taintMsgs} pocMsg={pocMsg} crashMsg={crashMsg} />;
  }

  // Command palette (/ or Ctrl-K): layouts, pane focus, zoom/keymap, and the
  // same investigation controls as the turns toolbar.
  const palCommands: PalCmd[] = shellCommands(view, VR_LAYOUT_PANES, shell, onNavigate);
  const palHasOutcome = (inv.data?.outcome_count ?? 0) > 0;
  if (knownLoaded) {
    if (invRunning || isPaused) {
      palCommands.push({ group: "run", label: isPaused ? "resume investigation" : "pause investigation", hint: "p", run: () => guardedControl.mutate(isPaused ? "resume" : "pause") });
    }
    if (palHasOutcome) {
      palCommands.push({ group: "run", label: "generate narrative", run: () => narrative.mutate() });
      palCommands.push({ group: "run", label: "re-verify outcome", run: () => guardedControl.mutate("verify") });
    }
    if (exportEnabled) palCommands.push({ group: "run", label: "Export raw investigation data (JSON)", run: requestExport });
    palCommands.push({ group: "run", label: inv.data?.is_favorite ? "unfavorite" : "favorite", run: () => favorite.mutate() });
    palCommands.push({ group: "run", label: "reset investigation", run: doReset });
    palCommands.push({ group: "run", label: "re-enqueue investigation", run: doReenqueue });
  }

  /* -------------------------------- render ------------------------------- */

  const statusStrip = (
    <StatusStrip status={detailStatus} inactive={!detailActive} view={view} onNavigate={onNavigate} shell={shell}>
      <span style={{ display: "flex", alignItems: "center", padding: "0 var(--space-3)", textTransform: "none", letterSpacing: "0.04em" }}>1-5 layout &#183; hjkl focus &#183; f zoom &#183; / find &#183; p pause &#183; ? keys</span>
      <span style={{ display: "flex", alignItems: "center", padding: "0 var(--space-3)", borderLeft: "1px solid var(--border-soft)", textTransform: "none" }}>{branchList.length} {invRunning ? "live loops" : "branches"}</span>
    </StatusStrip>
  );

  return (
    <ConsoleWindow
      id={windowId}
      kind="page"
      title={title}
      isFullscreen={isFullscreen}
      isFocused={isFocused}
      onFocus={onFocus}
      onClose={onBack}
      onMinimize={onMinimize}
      onToggleFullscreen={onToggleFullscreen}
      footerExtras={statusStrip}
    >
      <main style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
        {body}
        <SteeringBar invId={knownLoaded ? invId : null} post={post} />
      </main>
      {shell.palette ? <CommandPalette commands={palCommands} shell={shell} /> : null}
      {shell.help ? <KeymapHelp onClose={() => shell.setHelp(false)} suspended={shell.palette} /> : null}
      <AlertDialog open={confirmExport} onOpenChange={setConfirmExport}>
        <AlertDialogContent data-xray-export-confirm>
          <AlertDialogHeader>
            <AlertDialogTitle>Export raw investigation data?</AlertDialogTitle>
            <AlertDialogDescription>
              Case {caseId} ({target}) in team {getTeamScopeSnapshot().teamId ?? "Platform-wide / home scope"}. This JSON includes the investigation record and metadata, all loaded conversations and reasoning messages, evidence and ledger rows, and dispatch/tool-operation state. No redaction is applied. The downloaded file leaves AILA access and retention controls; store and share it only through approved channels.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => {
              setConfirmExport(false);
              doExport();
            }}>Export raw JSON</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={confirmAction !== null} onOpenChange={(open) => { if (!open) setConfirmAction(null); }}>
        <AlertDialogContent data-xray-confirm>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmAction === "re-enqueue" ? "Re-enqueue this investigation?" : "Hard-reset this investigation?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirmAction === "re-enqueue"
                ? "Clears all prior cursors, cancels queued/running tasks, and dispatches a fresh run from CREATED. No checkpoint is resumed. No undo."
                : "This permanently deletes all messages, outcomes, and non-root branches. No undo."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => {
              if (confirmAction) guardedControl.mutate(confirmAction);
              setConfirmAction(null);
            }}>{confirmAction === "re-enqueue" ? "Re-enqueue" : "Hard-reset"}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </ConsoleWindow>
  );
}
