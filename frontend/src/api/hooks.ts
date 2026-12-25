import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";

import { apiFetch } from "./client";
import { asRecord, expectRecord, expectRecordArray, readArray, readNum, readStr } from "./parse";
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
  VrEvidenceGraphLayout,
  VrEvidenceGraphSnapshot,
  VrFinding,
  VrInvestigationTargetAttachBody,
  VrInvestigationTargetLink,
  VrInvestigationTargetRole,
  VrObservable,
  VrOutcome,
} from "./types";
import { VR_INVESTIGATION_TARGET_ROLES } from "./types";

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

export function useInvestigations() {
  return useQuery({
    queryKey: ["vr", "investigations"],
    queryFn: async () => {
      const result = await fetchAllOffsetPages<Investigation>("/vr/investigations", {}, 200);
      warnIfTruncated("vr investigations", result);
      return result.rows;
    },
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

function requiredResponseString(row: Record<string, unknown>, key: string, label: string): string {
  const value = readStr(row, key);
  if (value === null) throw new Error(`${label} must contain a string ${key}.`);
  return value;
}

function evidenceGraphResponse(value: unknown, label: string): VrEvidenceGraphSnapshot {
  const row = expectRecord(value, label);
  const investigationId = requiredResponseString(row, "investigation_id", label);
  const layout = requiredResponseString(row, "layout", label);
  if (layout !== "concentric" && layout !== "grid" && layout !== "radial") {
    throw new Error(`${label} has an unsupported layout.`);
  }
  const rawNodes = readArray(row, "nodes");
  const rawEdges = readArray(row, "edges");
  if (!rawNodes || !rawEdges) throw new Error(`${label} must contain node and edge arrays.`);
  return {
    investigation_id: investigationId,
    layout,
    nodes: rawNodes.map((entry, index) => {
      const resource = `${label} nodes[${index}]`;
      const node = expectRecord(entry, resource);
      const x = readNum(node, "x");
      const y = readNum(node, "y");
      const attributes = asRecord(node.attributes);
      if (x === null || y === null || !attributes) throw new Error(`${resource} has invalid coordinates or attributes.`);
      return {
        id: requiredResponseString(node, "id", resource),
        kind: requiredResponseString(node, "kind", resource),
        label: requiredResponseString(node, "label", resource),
        state: requiredResponseString(node, "state", resource),
        x,
        y,
        attributes,
      };
    }),
    edges: rawEdges.map((entry, index) => {
      const resource = `${label} edges[${index}]`;
      const edge = expectRecord(entry, resource);
      const attributes = asRecord(edge.attributes);
      if (!attributes) throw new Error(`${resource} must contain an attributes object.`);
      return {
        source: requiredResponseString(edge, "source", resource),
        target: requiredResponseString(edge, "target", resource),
        kind: requiredResponseString(edge, "kind", resource),
        attributes,
      };
    }),
  };
}

function observableResponse(value: unknown, label: string): VrObservable {
  const row = expectRecord(value, label);
  if (row.branch_id !== null && typeof row.branch_id !== "string") {
    throw new Error(`${label} must contain a nullable string branch_id.`);
  }
  if (!("value" in row)) throw new Error(`${label} must contain value.`);
  return {
    key: requiredResponseString(row, "key", label),
    branch_id: row.branch_id,
    value: row.value,
  };
}

function isInvestigationTargetRole(value: string): value is VrInvestigationTargetRole {
  return (VR_INVESTIGATION_TARGET_ROLES as readonly string[]).includes(value);
}

function investigationTargetResponse(value: unknown, label: string): VrInvestigationTargetLink {
  const row = expectRecord(value, label);
  const role = requiredResponseString(row, "role", label);
  if (!isInvestigationTargetRole(role)) throw new Error(`${label} has an unsupported role.`);
  if (row.attached_at !== null && typeof row.attached_at !== "string") {
    throw new Error(`${label} must contain a nullable string attached_at.`);
  }
  return {
    id: requiredResponseString(row, "id", label),
    investigation_id: requiredResponseString(row, "investigation_id", label),
    target_id: requiredResponseString(row, "target_id", label),
    role,
    rationale: requiredResponseString(row, "rationale", label),
    attached_at: row.attached_at,
  };
}

/** Server-positioned evidence graph; coordinates are never recomputed by the client. */
export function useVrEvidenceGraph(id: string | null, layout: VrEvidenceGraphLayout) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: ["vr", "evidence-graph", id, layout],
    staleTime: 0,
    queryFn: async () => evidenceGraphResponse(
      await apiFetch<unknown>(`/vr/investigations/${encodeURIComponent(id ?? "")}/evidence-graph?layout=${layout}`),
      `VR investigation ${id} evidence graph`,
    ),
    enabled: Boolean(id),
    retry: false,
    refetchInterval: () => investigationPollInterval(queryClient, id, 8000),
  });
}

/** Fetch a full observable only after its evidence node is selected. */
export function useVrObservable(id: string | null, key: string | null, branchId?: string | null) {
  return useQuery({
    queryKey: ["vr", "observable", id, key, branchId ?? ""],
    staleTime: 0,
    queryFn: async () => observableResponse(
      await apiFetch<unknown>(
        `/vr/investigations/${encodeURIComponent(id ?? "")}/observable?key=${encodeURIComponent(key ?? "")}${branchId ? `&branch_id=${encodeURIComponent(branchId)}` : ""}`,
      ),
      `VR investigation ${id} observable`,
    ),
    enabled: Boolean(id && key),
    retry: false,
  });
}

export function useVrInvestigationTargets(id: string | null) {
  return useQuery({
    queryKey: ["vr", "investigation-targets", id],
    queryFn: async () => expectRecordArray(
      await apiFetch<unknown>(`/vr/investigations/${encodeURIComponent(id ?? "")}/targets`),
      `VR investigation ${id} targets`,
    ).map((row, index) => investigationTargetResponse(row, `VR investigation ${id} targets[${index}]`)),
    enabled: Boolean(id),
    retry: false,
  });
}

function invalidateInvestigationTargets(queryClient: QueryClient, id: string | null): void {
  void queryClient.invalidateQueries({ queryKey: ["vr", "investigation-targets", id] });
  void queryClient.invalidateQueries({ queryKey: ["vr", "evidence-graph", id] });
}

export function useAttachVrInvestigationTarget(id: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: VrInvestigationTargetAttachBody) => investigationTargetResponse(
      await apiFetch<unknown>(`/vr/investigations/${encodeURIComponent(id ?? "")}/targets`, {
        method: "POST",
        body: JSON.stringify(body),
      }),
      `VR investigation ${id} attach target`,
    ),
    onSuccess: () => invalidateInvestigationTargets(queryClient, id),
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
    onSuccess: () => invalidateInvestigationTargets(queryClient, id),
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
