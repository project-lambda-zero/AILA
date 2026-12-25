/** Typed client and React Query hooks for team-scoped automation schedules. */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";

import { apiFetch } from "./client";

export type AutomationTargetKind = "managed_system" | "litellm_integration" | "pentest_target";

export interface AutomationActionInfo {
  action_id: string;
  description: string;
  module_id: string;
  target_kind: AutomationTargetKind;
  param_schema?: Record<string, unknown> | null;
  requires_icuhub_grant: boolean;
}

/** Mirrors AutomationScheduleResponse; IDs and timestamps are strings, never numbers. */
export interface AutomationSchedule {
  id: string;
  action_id: string;
  target_name: string;
  cron_expression: string;
  cron_timezone: string;
  enabled: boolean;
  action_kwargs: Record<string, unknown>;
  disable_reason: string | null;
  team_id: string | null;
  created_by: string;
  owner_user_id: string | null;
  execution_user_id: string | null;
  modified_by: string | null;
  revision: number;
  icuhub_grant_id: string | null;
  last_run_at: string | null;
  last_run_result: string | null;
  created_at: string;
  updated_at: string;
  deleted_by: string | null;
  deleted_at: string | null;
  deleted_reason: string | null;
}

export interface AutomationScheduleCreate {
  action_id: string;
  target_name: string;
  cron_expression: string;
  cron_timezone?: string;
  action_kwargs?: Record<string, unknown>;
  enabled: boolean;
  icuhub_grant_id?: string;
}

export interface AutomationScheduleUpdate {
  cron_expression?: string;
  cron_timezone?: string;
  action_kwargs?: Record<string, unknown>;
  enabled?: boolean;
  icuhub_grant_id?: string;
  owner_user_id?: string;
}

/** Durable occurrence dispatch state; this is not an assessment result DTO. */
export interface AutomationScheduleRun {
  id: string;
  schedule_id: string;
  team_id: string | null;
  schedule_revision: number;
  occurrence_at: string;
  started_at: string;
  finished_at: string | null;
  outcome: string;
  task_id: string | null;
  linked_assessment_id: string | null;
  coalesced_into_run_id: string | null;
  detail: string | null;
}

export const automationKeys = {
  actions: ["automation", "actions"] as const,
  schedules: ["automation", "schedules"] as const,
  runs: (scheduleId: string) => ["automation", "schedules", scheduleId, "runs"] as const,
};

function invalidateSchedules(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: automationKeys.schedules });
  void queryClient.invalidateQueries({ queryKey: ["datapage", "/automation/schedules"] });
}

function parseAutomationActionCatalog(value: unknown): AutomationActionInfo[] {
  if (!Array.isArray(value)) {
    throw new Error("Invalid automation action catalog: expected an array.");
  }
  // The shared JSON boundary validates transport and envelopes; the catalog
  // contract additionally requires a list before callers can search it.
  return value as AutomationActionInfo[];
}

export function useAutomationActions() {
  return useQuery({
    queryKey: automationKeys.actions,
    queryFn: async () => parseAutomationActionCatalog(await apiFetch<unknown>("/automation/actions")),
    staleTime: 60_000,
  });
}

export function useAutomationSchedules() {
  return useQuery({
    queryKey: automationKeys.schedules,
    queryFn: () => apiFetch<AutomationSchedule[]>("/automation/schedules"),
    staleTime: 15_000,
  });
}

export function useAutomationScheduleRuns(scheduleId: string, enabled = true) {
  return useQuery({
    queryKey: automationKeys.runs(scheduleId),
    queryFn: () => apiFetch<AutomationScheduleRun[]>(
      `/automation/schedules/${encodeURIComponent(scheduleId)}/runs`,
    ),
    enabled: enabled && scheduleId !== "",
  });
}

export function useCreateAutomationSchedule() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: AutomationScheduleCreate) =>
      apiFetch<AutomationSchedule>("/automation/schedules", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    onSuccess: () => invalidateSchedules(queryClient),
  });
}

export function useUpdateAutomationSchedule() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: AutomationScheduleUpdate }) =>
      apiFetch<AutomationSchedule>(`/automation/schedules/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      }),
    onSuccess: (schedule) => {
      invalidateSchedules(queryClient);
      void queryClient.invalidateQueries({ queryKey: automationKeys.runs(schedule.id) });
    },
  });
}

/** Audited team-admin governance export. The server schema excludes all secret material. */
export async function getAutomationGovernanceExport(): Promise<Record<string, unknown>> {
  return apiFetch<Record<string, unknown>>("/automation/export");
}
