import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiFetch } from "./client";
import { expectNonNegativeInteger, expectRecord, expectRecordArray, expectStringArray } from "./parse";
import type { OperationInvocationResponse } from "./sessions";

export type OperationOrigin = "module_action" | "http" | "tool" | "mcp";
export type OperationRisk = "read" | "write" | "destructive" | "external" | "sensitive";
export type OperationDelivery = "json" | "task" | "upload" | "stream" | "download" | "ui";
export type OperationResultStatus =
  | "ready"
  | "completed"
  | "accepted"
  | "awaiting_confirmation"
  | "requires_ui"
  | "pending"
  | "queued"
  | "running"
  | "pending_approval"
  | "failed"
  | "denied"
  | "cancelled"
  | "conflict"
  | "unknown";
export type OperationActionStatus =
  | "pending"
  | "running"
  | "ready"
  | "requires_ui"
  | "completed"
  | "accepted"
  | "pending_approval"
  | "failed"
  | "denied"
  | "cancelled"
  | "conflict"
  | "unknown"
  | "expired";

export interface JsonSchema {
  $defs?: Record<string, JsonSchema>;
  definitions?: Record<string, JsonSchema>;
  $ref?: string;
  type?: string | string[];
  title?: string;
  description?: string;
  default?: unknown;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean | JsonSchema;
  items?: JsonSchema;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  allOf?: JsonSchema[];
  enum?: unknown[];
  const?: unknown;
  nullable?: boolean;
  writeOnly?: boolean;
  format?: string;
  contentMediaType?: string;
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
}

export type OperationBinding =
  | { method: string; path: string }
  | { action_id: string }
  | { tool_key: string }
  | { server_id: string; tool_name: string }
  | { wizard_id: string };

export interface OperationDescriptor {
  operation_id: string;
  origin: OperationOrigin;
  module_id: string | null;
  server_id: string | null;
  summary: string;
  description: string;
  examples: string[];
  input_schema: JsonSchema;
  output_schema: JsonSchema | null;
  risk: OperationRisk;
  delivery: OperationDelivery;
  required_role: string | null;
  grant_required: boolean;
  fingerprint: string;
  presentation: string | null;
  binding: OperationBinding;
}

export interface OperationSearchResult {
  items: OperationDescriptor[];
  total: number;
  module_counts: Record<string, number>;
  origin_counts: Record<string, number>;
}

export interface OperationError {
  kind: string;
  message: string;
  retryable: boolean;
  details?: unknown;
}

export interface OperationProposal {
  descriptor: OperationDescriptor;
  arguments: Record<string, unknown>;
  fingerprint: string;
}

export interface OperationResult {
  status: OperationResultStatus;
  operation_id: string;
  data: unknown;
  error: OperationError | null;
  proposal: OperationProposal | null;
}

export interface SessionOperationAction {
  id: string;
  kind: "operation";
  operation_id: string;
  label: string;
  summary: string;
  arguments: Record<string, unknown>;
  risk: OperationRisk;
  delivery: OperationDelivery;
  fingerprint: string;
  idempotency_key: string;
  status: OperationActionStatus;
  result: OperationResult | null;
  error: OperationError | null;
  created_at: string;
  updated_at: string;
  confirmed_at: string | null;
  completed_at: string | null;
}

export interface OperationSearchParams {
  query?: string;
  moduleId?: string;
  origin?: OperationOrigin | "";
  limit?: number;
  offset?: number;
}

function actionPath(sessionId: string, actionId: string, suffix = ""): string {
  return `/sessions/${encodeURIComponent(sessionId)}/actions/${encodeURIComponent(actionId)}${suffix}`;
}

function operationQuery(params: OperationSearchParams): string {
  const search = new URLSearchParams();
  if (params.query?.trim()) search.set("query", params.query.trim());
  if (params.moduleId) search.set("module_id", params.moduleId);
  if (params.origin) search.set("origin", params.origin);
  search.set("limit", String(params.limit ?? 50));
  search.set("offset", String(params.offset ?? 0));
  return search.toString();
}

function actionQueryKey(sessionId: string | null, actionId: string | null) {
  return ["sessions", sessionId, "actions", actionId] as const;
}

const PLAYBOOK_SERVERS: Record<string, true> = { rea: true, reverser_belt: true };
const OPERATION_PAGE_SIZE = 100;

/** Canonical `<server>.<tool>` reference stored by MalwarePlaybookStep. The
 * trusted MCP binding supplies both pieces; operation ids stay an invocation
 * concern and no retired namespace is reconstructed from display text. */
export function malwarePlaybookToolName(descriptor: OperationDescriptor): string | null {
  if (descriptor.origin !== "mcp" || !descriptor.server_id || !PLAYBOOK_SERVERS[descriptor.server_id]) return null;
  const binding = expectRecord(descriptor.binding, `operation ${descriptor.operation_id} binding`);
  return binding.server_id === descriptor.server_id && typeof binding.tool_name === "string" && binding.tool_name !== ""
    ? `${descriptor.server_id}.${binding.tool_name}`
    : null;
}

function parseOperationDescriptor(value: unknown, label: string): OperationDescriptor {
  const descriptor = expectRecord(value, label);
  expectStringArray(descriptor, "examples", label, true);
  expectRecord(descriptor.input_schema, `${label}.input_schema`);
  if (descriptor.output_schema !== null) expectRecord(descriptor.output_schema, `${label}.output_schema`);
  expectRecord(descriptor.binding, `${label}.binding`);
  return descriptor as unknown as OperationDescriptor;
}

function parseOperationSearch(value: unknown, label = "GET /operations"): OperationSearchResult {
  const page = expectRecord(value, label);
  const items = expectRecordArray(page.items, `${label}.items`)
    .map((item, index) => parseOperationDescriptor(item, `${label}.items[${index}]`));
  const total = expectNonNegativeInteger(page.total, `${label}.total`);
  for (const key of ["module_counts", "origin_counts"] as const) {
    const counts = expectRecord(page[key], `${label}.${key}`);
    for (const [name, count] of Object.entries(counts)) {
      expectNonNegativeInteger(count, `${label}.${key}.${name}`);
    }
  }
  return { ...page, items, total } as unknown as OperationSearchResult;
}

async function loadMalwarePlaybookTools(): Promise<OperationDescriptor[]> {
  const output: OperationDescriptor[] = [];
  let offset = 0;
  let total: number | null = null;
  while (total === null || offset < total) {
    const label = `GET /operations offset ${offset}`;
    const page = parseOperationSearch(
      await apiFetch<unknown>(`/operations?origin=mcp&limit=${OPERATION_PAGE_SIZE}&offset=${offset}`),
      label,
    );
    total = page.total;
    if (page.items.length === 0 && offset < total) throw new Error("GET /operations: an incomplete page stopped catalog discovery.");
    for (const descriptor of page.items) {
      if (malwarePlaybookToolName(descriptor)) output.push(descriptor);
    }
    offset += page.items.length;
  }
  return output.sort((a, b) => (malwarePlaybookToolName(a) ?? a.operation_id).localeCompare(malwarePlaybookToolName(b) ?? b.operation_id));
}

/** The picker walks the registered catalog rather than maintaining a parallel
 * hardcoded tool list. Server availability and authorization stay server-side. */
export function useMalwarePlaybookTools(enabled = true) {
  return useQuery({
    queryKey: ["operations", "malware-playbook-tools"],
    queryFn: loadMalwarePlaybookTools,
    enabled,
    staleTime: 15_000,
  });
}

export function useOperations(params: OperationSearchParams, enabled = true) {
  const normalized: OperationSearchParams = {
    query: params.query?.trim() ?? "",
    moduleId: params.moduleId ?? "",
    origin: params.origin ?? "",
    limit: params.limit ?? 50,
    offset: params.offset ?? 0,
  };
  return useQuery<OperationSearchResult>({
    queryKey: ["operations", normalized.query, normalized.moduleId, normalized.origin, normalized.limit, normalized.offset],
    queryFn: async ({ signal }) => parseOperationSearch(
      await apiFetch<unknown>(`/operations?${operationQuery(normalized)}`, { signal }),
    ),
    enabled,
    staleTime: 15_000,
  });
}

export function useOperation(operationId: string | null, enabled = true) {
  return useQuery<OperationDescriptor>({
    queryKey: ["operations", "detail", operationId],
    queryFn: async () => {
      if (!operationId) throw new Error("An operation id is required.");
      return parseOperationDescriptor(
        await apiFetch<unknown>(`/operations/${encodeURIComponent(operationId)}`),
        "GET /operations/{operation_id}",
      );
    },
    enabled: enabled && Boolean(operationId),
    staleTime: 15_000,
  });
}

export function useSessionOperationAction(
  sessionId: string | null,
  actionId: string | null,
  initialData?: SessionOperationAction,
) {
  return useQuery<SessionOperationAction>({
    queryKey: actionQueryKey(sessionId, actionId),
    queryFn: () => {
      if (!sessionId || !actionId) throw new Error("A session and action id are required.");
      return apiFetch<SessionOperationAction>(actionPath(sessionId, actionId));
    },
    enabled: Boolean(sessionId && actionId),
    initialData,
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      if (status === "running") return 2_000;
      if (status === "pending") return 5_000;
      return false;
    },
  });
}

function useInvalidateInvocation() {
  const qc = useQueryClient();
  return (sessionId: string | null, response: OperationInvocationResponse): void => {
    if (sessionId) {
      if (response.action) {
        const key = actionQueryKey(sessionId, response.action.id);
        void qc.cancelQueries({ queryKey: key });
        qc.setQueryData(key, response.action);
      }
      void qc.invalidateQueries({ queryKey: ["sessions", sessionId, "messages"] });
    }
    void qc.invalidateQueries({ queryKey: ["sessions"], exact: true });
  };
}

export function useInvokeOperation(sessionId: string | null, operationId: string | null) {
  const invalidate = useInvalidateInvocation();
  return useMutation<
    OperationInvocationResponse,
    Error,
    { arguments: Record<string, unknown>; sessionId?: string }
  >({
    mutationFn: ({ arguments: args, sessionId: invocationSessionId }) => {
      const targetSessionId = invocationSessionId ?? sessionId;
      if (!targetSessionId || !operationId) throw new Error("A session and operation id are required.");
      return apiFetch<OperationInvocationResponse>(`/sessions/${encodeURIComponent(targetSessionId)}/operations/${encodeURIComponent(operationId)}/invoke`, {
        method: "POST",
        body: JSON.stringify({ arguments: args }),
      });
    },
    onSuccess: (response, input) => invalidate(input.sessionId ?? sessionId, response),
  });
}

export function useConfirmOperationAction(sessionId: string | null, actionId: string | null) {
  const invalidate = useInvalidateInvocation();
  return useMutation<OperationInvocationResponse, Error, { secrets: Record<string, string> }>({
    mutationFn: ({ secrets }) => {
      if (!sessionId || !actionId) throw new Error("A session and action id are required.");
      return apiFetch<OperationInvocationResponse>(actionPath(sessionId, actionId, "/confirm"), {
        method: "POST",
        body: JSON.stringify({ secrets }),
      });
    },
    onSuccess: (response) => invalidate(sessionId, response),
  });
}

export function useRejectOperationAction(sessionId: string | null, actionId: string | null) {
  const invalidate = useInvalidateInvocation();
  return useMutation<OperationInvocationResponse, Error, void>({
    mutationFn: () => {
      if (!sessionId || !actionId) throw new Error("A session and action id are required.");
      return apiFetch<OperationInvocationResponse>(actionPath(sessionId, actionId, "/reject"), {
        method: "POST",
        body: "{}",
      });
    },
    onSuccess: (response) => invalidate(sessionId, response),
  });
}
