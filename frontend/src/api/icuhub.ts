/** Typed client for AILA's secret-safe standalone ICUHUB administration API. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { UseMutationResult, UseQueryResult } from "@tanstack/react-query";

import { apiFetch } from "./client";

export interface IcuHubSettings {
  enabled: boolean;
  mcp_enabled: boolean;
  mcp_allow_writes: boolean;
  base_url: string;
  request_timeout_seconds: number;
  verify_tls: boolean;
  ca_bundle: string | null;
  credential_configured: boolean;
  credential_source: string;
  configuration_sources: Record<string, string>;
}

export interface IcuHubSettingsUpdate {
  enabled?: boolean;
  mcp_enabled?: boolean;
  mcp_allow_writes?: boolean;
  base_url?: string;
  request_timeout_seconds?: number;
  verify_tls?: boolean;
  ca_bundle?: string | null;
  /** Omitted or empty preserves; null clears; non-empty replaces. */
  credential?: string | null;
}

export type IcuHubProbeState = "ready" | "disabled" | "not_configured" | "error";

export interface IcuHubProbe {
  checked_at: string;
  rest: {
    status: IcuHubProbeState;
    http_status: number | null;
    detail: string | null;
    connector_count: number | null;
    connection_count: number | null;
  };
  mcp: {
    status: IcuHubProbeState;
    tool_count: number | null;
    detail: string | null;
  };
}

export interface IcuHubConnection {
  id: string;
  kind: string;
  slug: string;
  display_name: string;
  status: string;
  allowed_operations: string[] | null;
}

export type IcuHubScmConnectionKind =
  | "generic_git"
  | "github"
  | "github_enterprise_server"
  | "gitlab"
  | "gitlab_self_managed";

interface IcuHubConnectionCreateBase {
  slug: string;
  display_name: string;
  egress_class?: string;
  allowed_operations?: string[] | null;
}

/** ICUHUB ConnectionCreate. Secret values are submitted once through AILA;
 * ICUHUB replaces them with broker references and never returns them. */
export type IcuHubConnectionCreate = IcuHubConnectionCreateBase & (
  | {
      kind: "github" | "github_enterprise_server";
      config: { base_url: string; timeout_s?: number };
      secrets: { personal_access_token: string };
    }
  | {
      kind: "gitlab" | "gitlab_self_managed";
      config: { base_url: string; timeout_s?: number };
      secrets: { access_token: string };
    }
  | {
      kind: "generic_git";
      config: {
        base_url: string;
        username?: string;
        default_ref?: string;
        archive_max_bytes?: number;
        timeout_s?: number;
      };
      secrets: { access_token?: string };
    }
);

export interface IcuHubMcpTool {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  annotations: Record<string, unknown>;
}

const KEYS = {
  settings: ["icuhub", "settings"] as const,
  connections: ["icuhub", "connections"] as const,
  tools: ["icuhub", "mcp-tools"] as const,
};

export function useIcuHubSettings(): UseQueryResult<IcuHubSettings> {
  return useQuery({
    queryKey: KEYS.settings,
    queryFn: () => apiFetch<IcuHubSettings>("/platform/icuhub/settings"),
    staleTime: 5_000,
    refetchOnWindowFocus: false,
  });
}

export function useUpdateIcuHubSettings(): UseMutationResult<IcuHubSettings, Error, IcuHubSettingsUpdate> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body) => apiFetch<IcuHubSettings>("/platform/icuhub/settings", {
      method: "PUT",
      body: JSON.stringify(body),
    }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: KEYS.settings });
      void qc.invalidateQueries({ queryKey: KEYS.connections });
      void qc.invalidateQueries({ queryKey: KEYS.tools });
    },
  });
}

export function useIcuHubProbe(): UseMutationResult<IcuHubProbe, Error, void> {
  return useMutation({
    mutationFn: () => apiFetch<IcuHubProbe>("/platform/icuhub/probe", { method: "POST" }),
  });
}

export function useIcuHubConnections(enabled: boolean): UseQueryResult<IcuHubConnection[]> {
  return useQuery({
    queryKey: KEYS.connections,
    queryFn: () => apiFetch<IcuHubConnection[]>("/platform/icuhub/connections"),
    enabled,
    staleTime: 15_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
}

export function useCreateIcuHubConnection(): UseMutationResult<IcuHubConnection, Error, IcuHubConnectionCreate> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body) => apiFetch<IcuHubConnection>("/platform/icuhub/connections", {
      method: "POST",
      body: JSON.stringify(body),
    }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: KEYS.connections });
    },
  });
}

export function useIcuHubMcpTools(enabled: boolean): UseQueryResult<IcuHubMcpTool[]> {
  return useQuery({
    queryKey: KEYS.tools,
    queryFn: () => apiFetch<IcuHubMcpTool[]>("/platform/icuhub/mcp/tools"),
    enabled,
    staleTime: 15_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
}
