import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";

import { apiFetch } from "./client";
import { withOptionalIcuHubGrant } from "./icuhubGrant";
import { fetchAllOffsetPages, warnIfTruncated } from "./offsetPages";
import type {
  Branch,
  DispatchState,
  Hypothesis,
  Investigation,
  LedgerRow,
  McpCall,
  Message,
  OutcomeReview,
  VrFinding,
  VrOutcome,
} from "./types";

// Backend terminal investigation states (platform/contracts/enums.py TERMINAL_STATUSES).
const TERMINAL_INVESTIGATION_STATUSES: Readonly<Record<string, true>> = {
  completed: true,
  failed: true,
  abandoned: true,
  stalled: true,
};

// Poll interval for investigation-scoped data: stops once the cached investigation
// is terminal. An unknown status keeps polling until the summary is loaded.
function investigationPollInterval(queryClient: QueryClient, id: string | null, ms: number): number | false {
  const status = queryClient.getQueryData<Investigation>(["vr", "investigation", id])?.status;
  return status !== undefined && TERMINAL_INVESTIGATION_STATUSES[status] === true ? false : ms;
}

export function useInvestigations(enabled = true) {
  return useQuery({
    queryKey: ["vr", "investigations"],
    queryFn: async () => {
      const result = await fetchAllOffsetPages<Investigation>("/vr/investigations", {}, 200);
      warnIfTruncated("vr investigations", result);
      return result.rows;
    },
    enabled,
    staleTime: 15_000,
  });
}

export function useInvestigation(id: string | null) {
  return useQuery({
    queryKey: ["vr", "investigation", id],
    // Live investigation state: a remount must refetch instead of serving cache.
    staleTime: 0,
    queryFn: () => apiFetch<Investigation>(`/vr/investigations/${id}`),
    enabled: Boolean(id),
  });
}

export function useMessages(id: string | null) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: ["vr", "messages", id],
    staleTime: 0,
    // Full bounded refresh on every poll: the server stamps superseded_at in place on
    // existing rows (reset, reopen, branch GC), which a tail-only merge would miss.
    queryFn: async () => {
      const result = await fetchAllOffsetPages<Message>(`/vr/investigations/${id}/messages`, {}, 1000);
      warnIfTruncated("vr messages", result);
      return result.rows;
    },
    enabled: Boolean(id),
    refetchInterval: () => investigationPollInterval(queryClient, id, 8000),
  });
}

export function useBranches(id: string | null) {
  return useQuery({
    queryKey: ["vr", "branches", id],
    staleTime: 0,
    queryFn: () => apiFetch<Branch[]>(`/vr/investigations/${id}/branches`),
    enabled: Boolean(id),
  });
}

export function useHypotheses(id: string | null) {
  return useQuery({
    queryKey: ["vr", "hypotheses", id],
    staleTime: 0,
    queryFn: () => apiFetch<Hypothesis[]>(`/vr/investigations/${id}/hypotheses`),
    enabled: Boolean(id),
  });
}

export function useDispatch(id: string | null) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: ["vr", "dispatch", id],
    staleTime: 0,
    queryFn: () => apiFetch<DispatchState>(`/vr/investigations/${id}/dispatch`),
    enabled: Boolean(id),
    retry: false,
    refetchInterval: () => investigationPollInterval(queryClient, id, 8000),
  });
}

export function useLedger(id: string | null) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: ["vr", "ledger", id],
    staleTime: 0,
    queryFn: () => apiFetch<LedgerRow[]>(`/vr/investigations/${id}/ledger`),
    enabled: Boolean(id),
    retry: false,
    refetchInterval: () => investigationPollInterval(queryClient, id, 8000),
  });
}

export function useMcpCalls(id: string | null) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: ["vr", "mcp-calls", id],
    staleTime: 0,
    queryFn: () => apiFetch<McpCall[]>(`/vr/investigations/${id}/mcp-calls`),
    enabled: Boolean(id),
    retry: false,
    refetchInterval: () => investigationPollInterval(queryClient, id, 8000),
  });
}

export function usePostMessage(id: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (arg: string | { text: string; intent?: string; branchId?: string }) => {
      const text = typeof arg === "string" ? arg : arg.text;
      const intent = typeof arg === "string" ? undefined : arg.intent;
      const branchId = typeof arg === "string" ? undefined : arg.branchId;
      const body: Record<string, unknown> = { text };
      if (intent) body.explicit_intent = intent;
      if (branchId !== undefined) body.branch_id = branchId;
      return apiFetch<Message>(`/vr/investigations/${id}/messages`, {
        method: "POST",
        body: JSON.stringify(body),
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["vr", "messages", id] });
    },
  });
}

// Operator controls with real backends: pause | resume | verify | reset.
// Resume and re-enqueue carry the current grant when one is linked; system
// investigations remain bodiless and the backend enforces personal ownership.
export function useInvestigationControl(id: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (action: string) => {
      const needsGrant = action === "resume" || action === "re-enqueue";
      const body = needsGrant ? await withOptionalIcuHubGrant({}) : undefined;
      return apiFetch<Investigation>(`/vr/investigations/${id}/${action}`, {
        method: "POST",
        body: body && Object.keys(body).length > 0 ? JSON.stringify(body) : undefined,
      });
    },
    onSuccess: () => {
      for (const key of ["investigation", "messages", "branches", "dispatch", "ledger"]) {
        void queryClient.invalidateQueries({ queryKey: ["vr", key, id] });
      }
      void queryClient.invalidateQueries({ queryKey: ["vr", "investigations"] });
    },
  });
}

export function useToggleFavorite(id: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiFetch<Investigation>(`/vr/investigations/${id}/favorite`, { method: "PATCH" }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["vr", "investigation", id] });
      void queryClient.invalidateQueries({ queryKey: ["vr", "investigations"] });
    },
  });
}

// Enqueue the long-form narrative writeup (async, 202). The backend is
// idempotent without `force`; an operator-driven click passes `force: true`
// so it always (re)generates. Populates payload.investigation_narrative on
// the canonical outcome ~30-90s later.
export function useGenerateNarrative(id: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiFetch<Record<string, unknown>>(`/vr/investigations/${id}/narrative`, {
        method: "POST",
        body: JSON.stringify({ force: true }),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["vr", "investigation", id] });
    },
  });
}


// -- X-Ray operator actions. ---------------------------------------------------

/** Branch operation request. `reason` is recorded as the branch's fork or
 *  close reason; fork and merge carry their extra fields. */
export type BranchOpRequest =
  | { op: "promote" | "abandon" | "pause" | "resume"; branchId: string; reason: string }
  | { op: "fork"; branchId: string; reason: string; persona_voice: string | null; at_turn: number | null }
  | { op: "merge"; branchId: string; reason: string; other_branch_id: string };

function invalidateBranchState(queryClient: QueryClient, id: string | null): void {
  for (const key of ["investigation", "branches", "messages", "dispatch"]) {
    void queryClient.invalidateQueries({ queryKey: ["vr", key, id] });
  }
}

export function useBranchOp(id: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ op, branchId, ...body }: BranchOpRequest) =>
      apiFetch<unknown>(`/vr/investigations/${id}/branches/${branchId}/${op}`, {
        method: "POST",
        body: JSON.stringify(body),
      }),
    onSuccess: () => invalidateBranchState(queryClient, id),
  });
}

export interface StrategyBranchRequest {
  strategy_family: string;
  persona_voice: string | null;
  rationale: string;
  parent_branch_id: string | null;
}

export interface SpawnedStrategyBranch {
  new_branch_id: string;
  strategy_family: string;
}

export function useSpawnStrategyBranch(id: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: StrategyBranchRequest) =>
      apiFetch<SpawnedStrategyBranch>(`/vr/investigations/${id}/strategy-branches`, {
        method: "POST",
        body: JSON.stringify(body),
      }),
    onSuccess: () => invalidateBranchState(queryClient, id),
  });
}

export function useVrOutcomes(id: string | null) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: ["vr", "outcomes", id],
    queryFn: () => apiFetch<VrOutcome[]>(`/vr/investigations/${id}/outcomes`),
    enabled: Boolean(id),
    refetchInterval: () => investigationPollInterval(queryClient, id, 10_000),
  });
}

export function useVrOutcomeReviews(id: string | null, outcomeId: string | null) {
  return useQuery({
    queryKey: ["vr", "outcome-reviews", id, outcomeId],
    queryFn: () => apiFetch<OutcomeReview[]>(`/vr/investigations/${id}/outcomes/${outcomeId}/reviews`),
    enabled: Boolean(id && outcomeId),
  });
}

export interface OutcomeReviewRequest {
  outcomeId: string;
  reviewer_branch_id: string;
  vote: string;
  comment: string;
  icuhub_grant_id?: string;
}

export function useCreateVrOutcomeReview(id: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ outcomeId, ...body }: OutcomeReviewRequest) =>
      apiFetch<OutcomeReview>(`/vr/investigations/${id}/outcomes/${outcomeId}/reviews`, {
        method: "POST",
        body: JSON.stringify(await withOptionalIcuHubGrant(body)),
      }),
    onSuccess: (_review, { outcomeId }) => {
      void queryClient.invalidateQueries({ queryKey: ["vr", "outcomes", id] });
      void queryClient.invalidateQueries({ queryKey: ["vr", "outcome-reviews", id, outcomeId] });
      void queryClient.invalidateQueries({ queryKey: ["vr", "investigation", id] });
    },
  });
}

/** One finding; `poll` re-fetches every 5s while a drafted PoC is pending. */
export function useVrFinding(findingId: string | null, poll: boolean) {
  return useQuery({
    queryKey: ["vr", "finding", findingId],
    queryFn: () => apiFetch<VrFinding>(`/vr/findings/${findingId}`),
    enabled: Boolean(findingId),
    refetchInterval: poll ? 5000 : false,
  });
}

export interface DraftPocQueued {
  finding_id: string;
  task_id: string;
  status: string;
}

/** Queue an LLM PoC draft; the result lands on the finding's `poc` later. */
export function useDraftPoc() {
  return useMutation({
    mutationFn: (findingId: string) =>
      apiFetch<DraftPocQueued>(`/vr/findings/${findingId}/draft-poc`, { method: "POST" }),
  });
}

export interface LedgerDecisionRequest {
  requestId: number;
  approver_branch_id: string;
  approve: boolean;
  reason: string;
}

export interface LedgerDecisionResult {
  decision_id: number;
  request_id: number;
  approved: boolean;
  ratified: boolean;
}

export function useLedgerDecision(id: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ requestId, ...body }: LedgerDecisionRequest) =>
      apiFetch<LedgerDecisionResult>(`/vr/investigations/${id}/ledger/requests/${requestId}/decision`, {
        method: "POST",
        body: JSON.stringify(body),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["vr", "ledger", id] });
      void queryClient.invalidateQueries({ queryKey: ["vr", "dispatch", id] });
    },
  });
}

// -- VR evidence graph, attached targets, and PDF report export. --------------

export const VR_EVIDENCE_LAYOUTS = ["concentric", "grid", "radial"] as const;
export type VrEvidenceLayout = (typeof VR_EVIDENCE_LAYOUTS)[number];

export interface VrEvidenceGraphNode {
  id: string;
  kind: string;
  label: string;
  state: string;
  x: number;
  y: number;
  attributes: Record<string, unknown>;
}

export interface VrEvidenceGraphEdge {
  source: string;
  target: string;
  kind: string;
  attributes: Record<string, unknown>;
}

export interface VrEvidenceGraphSnapshot {
  investigation_id: string;
  layout: VrEvidenceLayout;
  nodes: VrEvidenceGraphNode[];
  edges: VrEvidenceGraphEdge[];
}

export function useVrEvidenceGraph(id: string | null, layout: VrEvidenceLayout) {
  return useQuery({
    queryKey: ["vr", "evidence-graph", id, layout],
    queryFn: () => apiFetch<VrEvidenceGraphSnapshot>(
      `/vr/investigations/${encodeURIComponent(id ?? "")}/evidence-graph?layout=${layout}`,
    ),
    enabled: Boolean(id),
    staleTime: 0,
  });
}

export interface VrObservable {
  key: string;
  branch_id: string | null;
  value: unknown;
}

export function useVrObservable(id: string | null, key: string | null) {
  return useQuery({
    queryKey: ["vr", "observable", id, key],
    queryFn: () => apiFetch<VrObservable>(
      `/vr/investigations/${encodeURIComponent(id ?? "")}/observable?key=${encodeURIComponent(key ?? "")}`,
    ),
    enabled: Boolean(id && key),
    staleTime: 0,
    retry: false,
  });
}

export const VR_INVESTIGATION_TARGET_ROLES = [
  "comparison",
  "parallel_codebase",
  "parent_library",
  "derived_fork",
] as const;
export type VrInvestigationTargetRole = (typeof VR_INVESTIGATION_TARGET_ROLES)[number];

export interface VrInvestigationTargetLink {
  id: string;
  investigation_id: string;
  target_id: string;
  role: VrInvestigationTargetRole | "primary";
  rationale: string;
  attached_at: string | null;
}

export interface VrInvestigationTargetAttachBody {
  target_id: string;
  role: VrInvestigationTargetRole;
  rationale?: string;
}

export function useVrInvestigationTargets(id: string | null) {
  return useQuery({
    queryKey: ["vr", "investigation-targets", id],
    queryFn: () => apiFetch<VrInvestigationTargetLink[]>(
      `/vr/investigations/${encodeURIComponent(id ?? "")}/targets`,
    ),
    enabled: Boolean(id),
  });
}

export function useAttachVrInvestigationTarget(id: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: VrInvestigationTargetAttachBody) =>
      apiFetch<VrInvestigationTargetLink>(`/vr/investigations/${encodeURIComponent(id ?? "")}/targets`, {
        method: "POST",
        body: JSON.stringify(body),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["vr", "investigation-targets", id] });
    },
  });
}

export function useDetachVrInvestigationTarget(id: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (targetId: string): Promise<void> => {
      await apiFetch<unknown>(
        `/vr/investigations/${encodeURIComponent(id ?? "")}/targets/${encodeURIComponent(targetId)}`,
        { method: "DELETE" },
      );
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["vr", "investigation-targets", id] });
    },
  });
}

export interface VrPdfReportQueued {
  task_id: string;
  status: string;
}

/** Queue PDF generation; the task's result/artifact supply the final file. */
export function useQueueVrPdfReport(id: string | null) {
  return useMutation({
    mutationFn: () => apiFetch<VrPdfReportQueued>(
      `/vr/investigations/${encodeURIComponent(id ?? "")}/report.pdf`,
      { method: "POST" },
    ),
  });
}
