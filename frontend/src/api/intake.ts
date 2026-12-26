/**
 * React-query hooks for creating VR / malware targets and investigations, plus
 * a couple of thin list queries the intake and upload wizards need to render
 * their pickers.
 *
 * All list GETs go through the platform DataEnvelope: `apiFetch` unwraps the
 * `{data}` layer so a `list_targets` response returns `Target[]` directly.
 * Every mutation invalidates the DataPage cache key its list page reads from
 * (`["datapage", "/<module>/<resource>"]`) plus the LeftRail cache key for
 * investigations (`["vr", "investigations"]`), so the console refreshes as
 * soon as the operator finishes a create flow.
 *
 * FormData bodies here rely on the FormData guard in `client.ts`: the wrapper
 * skips its default `Content-Type: application/json` stamp when the body is a
 * `FormData` instance so the browser writes the multipart boundary itself.
 */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { UseMutationResult, UseQueryResult } from "@tanstack/react-query";

import { apiFetch } from "./client";

/* ============================================================================
 * Shared list queries used by the wizards
 * ==========================================================================*/

export interface WorkspaceRow {
  id: string;
  name: string;
  slug?: string;
  status?: string;
}

/** GET /{module}/workspaces -- backing the workspace select in every wizard. */
export function useWorkspaces(
  module: "vr" | "malware",
): UseQueryResult<WorkspaceRow[]> {
  return useQuery({
    queryKey: ["intake", module, "workspaces"],
    queryFn: () => apiFetch<WorkspaceRow[]>(`/${module}/workspaces?limit=200`),
    staleTime: 30_000,
  });
}

export interface TargetRow {
  id: string;
  display_name: string;
  kind: string;
  workspace_id?: string;
  workspace_name?: string | null;
  status?: string;
  analysis_state?: string;
  analysis_state_message?: string | null;
  created_at?: string | null;
}

/** GET /{module}/targets -- backing the target picker in IntakeWizard.
 * Pass `enabled: false` to keep the hook mounted for React's Rules of Hooks
 * while the wizard is on a module (vulnerability / forensics) that doesn't
 * consume this list. */
export function useTargets(
  module: "vr" | "malware",
  opts?: { workspaceId?: string | null; enabled?: boolean },
): UseQueryResult<TargetRow[]> {
  const wsId = opts?.workspaceId ?? null;
  const path = wsId
    ? `/${module}/targets?limit=200&workspace_id=${encodeURIComponent(wsId)}`
    : `/${module}/targets?limit=200`;
  return useQuery({
    queryKey: ["intake", module, "targets", wsId ?? ""],
    queryFn: () => apiFetch<TargetRow[]>(path),
    staleTime: 15_000,
    enabled: opts?.enabled ?? true,
  });
}

/* ============================================================================
 * VR target creation
 * ==========================================================================*/

export type VRTargetKind =
  | "native_binary"
  | "source_repo"
  | "cve"
  | "protocol_capture"
  | "crash_input"
  | "patch_diff"
  | "android_apk"
  | "ipa"
  | "jar"
  | "dotnet_assembly"
  | "kernel_image"
  | "kernel_module"
  | "hypervisor_image";

export interface VRTargetCreatePayload {
  workspace_id: string;
  display_name: string;
  kind: VRTargetKind;
  descriptor?: Record<string, unknown>;
  primary_language?: string | null;
  secondary_languages?: string[];
  tags?: string[];
}

export interface CreatedVRTarget {
  id: string;
  display_name: string;
  kind: string;
  workspace_id?: string;
  status?: string;
  analysis_state?: string;
  uploaded_filename?: string | null;
}

/** POST /vr/targets -- descriptor-only create for kinds that don't take a
 * binary upload (source_repo, cve, patch_diff, protocol_capture, crash_input).
 * The upload path uses `useUploadVrBinary` after this returns.
 */
export function useCreateVrTarget(): UseMutationResult<
  CreatedVRTarget,
  Error,
  VRTargetCreatePayload
> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body) =>
      apiFetch<CreatedVRTarget>("/vr/targets", {
        method: "POST",
        body: JSON.stringify({
          descriptor: {},
          secondary_languages: [],
          tags: [],
          ...body,
        }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["datapage", "/vr/targets"] });
      void qc.invalidateQueries({ queryKey: ["intake", "vr", "targets"] });
    },
  });
}

export interface VRUploadResult {
  task_id?: string;
  target_id: string;
  uploaded_filename: string;
}

/** POST /vr/targets/{id}/upload -- attach a binary to an existing target row
 * (native_binary, kernel_image, kernel_module, hypervisor_image, ipa, jar,
 * dotnet_assembly) and source archives for source_repo (zip / tar.gz / tar).
 * The APK path is a single-shot endpoint, `useUploadApkTarget`.
 */
export function useUploadVrBinary(): UseMutationResult<
  VRUploadResult,
  Error,
  { target_id: string; file: File }
> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (arg) => {
      const fd = new FormData();
      fd.append("file", arg.file, arg.file.name);
      return apiFetch<VRUploadResult>(
        `/vr/targets/${encodeURIComponent(arg.target_id)}/upload`,
        { method: "POST", body: fd },
      );
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["datapage", "/vr/targets"] });
      void qc.invalidateQueries({ queryKey: ["intake", "vr", "targets"] });
    },
  });
}

export interface VRApkUploadResult {
  target_id: string;
  uploaded_filename: string;
  uploaded_sha256: string;
  apk_path: string;
  bytes_written: number;
  enqueue_error: string | null;
}

/** POST /vr/targets/upload-apk -- single-shot create+upload for android_apk.
 * Server side runs APK_DECODE -> JADX_DECOMPILE -> INDEX_DECOMPILED ->
 * STATIC_SUMMARY automatically.
 */
export function useUploadApkTarget(): UseMutationResult<
  VRApkUploadResult,
  Error,
  { workspace_id: string; display_name: string; file: File }
> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (arg) => {
      const fd = new FormData();
      fd.append("workspace_id", arg.workspace_id);
      fd.append("display_name", arg.display_name);
      fd.append("file", arg.file, arg.file.name);
      return apiFetch<VRApkUploadResult>("/vr/targets/upload-apk", {
        method: "POST",
        body: fd,
      });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["datapage", "/vr/targets"] });
      void qc.invalidateQueries({ queryKey: ["intake", "vr", "targets"] });
    },
  });
}

/* ============================================================================
 * VR n-day project creation + CVE registry (reproduction flow)
 * ==========================================================================*/

/** Mirrors CVERecordSummary -- one row of the /vr/cves registry, used to
 * populate the CVE picker in the reproduction form. */
export interface CveRegistryRow {
  id: string;
  cve_id: string;
  source: string;
  title: string;
  description: string;
  published_at?: string | null;
  cvss_score?: number | null;
  cwe_ids?: string[];
  references?: string[];
  affected_components?: string[];
}

/** GET /vr/cves -- backs the registry picker in the n-day reproduction form. */
export function useVrCves(): UseQueryResult<CveRegistryRow[]> {
  return useQuery({
    queryKey: ["vr", "cves", "picker"],
    queryFn: () => apiFetch<CveRegistryRow[]>("/vr/cves?limit=200"),
    staleTime: 30_000,
  });
}

/** Mirrors TargetIngestionSpec -- how one target reaches the analysis
 * workstation. For the reproduction flow only the no-file-upload shapes are
 * used: an existing ingested binary (`upload` + binary_id), a git repo, or a
 * download url. */
export interface TargetIngestionSpecPayload {
  input_source: "upload" | "git_repo" | "icuhub" | "source_archive" | "http_url";
  target_class?: string;
  source_available?: boolean;
  binary_id?: string | null;
  repo_url?: string | null;
  icuhub_connection_id?: string | null;
  icuhub_repository?: string | null;
  vulnerable_ref?: string | null;
  patched_ref?: string | null;
  build_command?: string | null;
  build_artifact?: string | null;
  download_url?: string | null;
  /** Browser-only bytes; stripped from JSON and sent as multipart content. */
  archive?: File | null;
}

/** Mirrors VRProjectCreate -- the n-day project-create body. */
export interface VRProjectCreatePayload {
  name: string;
  workspace_id: string;
  cve_id?: string | null;
  target: TargetIngestionSpecPayload;
  patched_target?: TargetIngestionSpecPayload | null;
  context_notes?: string;
  analysis_system_id: number;
  poc_system_id?: number | null;
}

/** Mirrors VRProjectSummary (the created project row). */
export interface CreatedVRProject {
  id: string;
  name: string;
  cve_id?: string | null;
  status: string;
  workspace_id?: string | null;
  target_id?: string | null;
  patched_target_id?: string | null;
  analysis_system_id?: number | null;
  poc_system_id?: number | null;
  created_at?: string | null;
}

/** POST /vr/projects -- creates an n-day project and submits the
 * VR_INVESTIGATE_HUB investigation (run_vr_investigate) seeded with the CVE.
 * The router materializes the target ingestion spec into vr_targets rows, so
 * no separate target-create call is needed. */
export function useCreateVrProject(): UseMutationResult<
  CreatedVRProject,
  Error,
  VRProjectCreatePayload
> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body) => {
      const stripArchive = (spec: TargetIngestionSpecPayload): Omit<TargetIngestionSpecPayload, "archive"> => {
        const { archive: _archive, ...jsonSpec } = spec;
        return jsonSpec;
      };
      const jsonBody: VRProjectCreatePayload = {
        ...body,
        target: stripArchive(body.target),
        patched_target: body.patched_target ? stripArchive(body.patched_target) : null,
      };
      if (body.target.archive || body.patched_target?.archive) {
        const fd = new FormData();
        fd.append("payload", JSON.stringify(jsonBody));
        if (body.target.archive) fd.append("target_archive", body.target.archive, body.target.archive.name);
        if (body.patched_target?.archive) {
          fd.append("patched_archive", body.patched_target.archive, body.patched_target.archive.name);
        }
        return apiFetch<CreatedVRProject>("/vr/projects/upload", { method: "POST", body: fd });
      }
      return apiFetch<CreatedVRProject>("/vr/projects", {
        method: "POST",
        body: JSON.stringify(jsonBody),
      });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["datapage", "/vr/projects"] });
      void qc.invalidateQueries({ queryKey: ["datapage", "/vr/investigations"] });
      void qc.invalidateQueries({ queryKey: ["intake", "vr", "targets"] });
    },
  });
}

/* ============================================================================
 * Malware target creation
 * ==========================================================================*/

export type MalwareTargetKind =
  | "source_repo"
  | "pe_sample"
  | "elf_sample"
  | "mach_o_sample"
  | "shellcode"
  | "android_apk"
  | "dotnet_assembly"
  | "script_sample"
  | "document_sample";

export type MalwareUploadTargetKind = Exclude<MalwareTargetKind, "source_repo">;

export interface CreatedMalwareTarget {
  id: string;
  display_name: string;
  kind: string;
  workspace_id?: string;
  status?: string;
  analysis_state?: string;
  uploaded_filename?: string | null;
  descriptor?: Record<string, unknown>;
}

/** POST /malware/targets/upload -- single-shot create+upload for the binary
 * and document sample kinds. Source repositories use the JSON create route.
 * `tags` is JSON-serialized because the router declares it as a `Form(str)`
 * field with a JSON default.
 */
export function useUploadMalwareTarget(): UseMutationResult<
  CreatedMalwareTarget,
  Error,
  {
    workspace_id: string;
    display_name: string;
    kind: MalwareUploadTargetKind;
    sample: File;
    tags?: string[];
  }
> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (arg) => {
      const fd = new FormData();
      fd.append("workspace_id", arg.workspace_id);
      fd.append("display_name", arg.display_name);
      fd.append("kind", arg.kind);
      fd.append("sample", arg.sample, arg.sample.name);
      fd.append("tags", JSON.stringify(arg.tags ?? []));
      return apiFetch<CreatedMalwareTarget>("/malware/targets/upload", {
        method: "POST",
        body: fd,
      });
    },
    onSuccess: () => {
      void qc.invalidateQueries({
        queryKey: ["datapage", "/malware/targets"],
      });
      void qc.invalidateQueries({ queryKey: ["intake", "malware", "targets"] });
    },
  });
}

/** Source-repository descriptor shared by VR and malware target creation.
 * `repo_url` is the direct Git path; ICUHUB descriptors instead carry an
 * active connection id and, except for generic_git, its repository path. */
export interface SourceRepoDescriptor {
  repo_url?: string;
  ref?: string;
  icuhub_connection_id?: string;
  icuhub_repository?: string;
}

/** Descriptor keys the malware ingestion stage reads for a target created
 * without a file (malware/services/target_analysis.py): binary kinds hand
 * `binary_path` to the IDA MCP (`arch` is recorded for shellcode), script and
 * document kinds index `sample_path` through audit_mcp, and android_apk reads
 * `apk_path`. Every path must already be readable by that service. Source
 * repositories use either a direct Git URL or the ICUHUB fields above. */
export type MalwareDescriptorKey = "binary_path" | "arch" | "apk_path" | "sample_path" | keyof SourceRepoDescriptor;

/** Mirrors MalwareTargetCreate (malware/contracts/target.py, extra=forbid). */
export interface MalwareTargetCreatePayload {
  workspace_id: string;
  display_name: string;
  kind: MalwareTargetKind;
  descriptor: Partial<Record<MalwareDescriptorKey, string>>;
  primary_language?: string;
  secondary_languages?: string[];
  tags?: string[];
}

/** POST /malware/targets -- JSON descriptor create for a sample already on
 * the ingestion host (no file transfer). File samples go through
 * `useUploadMalwareTarget`.
 */
export function useCreateMalwareTarget(): UseMutationResult<
  CreatedMalwareTarget,
  Error,
  MalwareTargetCreatePayload
> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body) =>
      apiFetch<CreatedMalwareTarget>("/malware/targets", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({
        queryKey: ["datapage", "/malware/targets"],
      });
      void qc.invalidateQueries({ queryKey: ["intake", "malware", "targets"] });
    },
  });
}

/* ============================================================================
 * Investigation creation
 * ==========================================================================*/

export type VRInvestigationKind =
  | "discovery"
  | "variant_hunt"
  | "triage"
  | "n_day"
  | "audit"
  | "masvs_audit"
  | "apk_static_audit";

export interface VRInvestigationPayload {
  title: string;
  initial_question: string;
  target_id: string;
  kind?: VRInvestigationKind;
  secondary_target_ids?: string[];
  parent_investigation_id?: string | null;
  strategy_family?: string | null;
  auto_pilot?: boolean;
  cost_budget_usd?: number;
}

export interface CreatedInvestigation {
  id: string;
  title: string;
  kind?: string;
  target_id?: string;
  status?: string;
}

/** POST /vr/investigations -- consumes VRInvestigationCreate. `title` and
 * `initial_question` are the only truly required fields alongside `target_id`;
 * `kind` / `auto_pilot` / `cost_budget_usd` default sensibly server-side, but
 * we still pass them so the operator's choices are honoured on the row.
 */
export function useCreateVrInvestigation(): UseMutationResult<
  CreatedInvestigation,
  Error,
  VRInvestigationPayload
> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body) =>
      apiFetch<CreatedInvestigation>("/vr/investigations", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["vr", "investigations"] });
      void qc.invalidateQueries({
        queryKey: ["datapage", "/vr/investigations"],
      });
    },
  });
}

export type MalwareInvestigationKind =
  | "full_analysis"
  | "triage"
  | "unpack_only"
  | "config_extract"
  | "yara_generate"
  | "family_attribute";

export type AnalysisDepth = "low" | "medium" | "high" | "ultimate";

export interface MalwareInvestigationPayload {
  title: string;
  initial_question: string;
  target_id: string;
  kind?: MalwareInvestigationKind;
  secondary_target_ids?: string[];
  parent_investigation_id?: string | null;
  strategy_family?: string | null;
  auto_pilot?: boolean;
  analysis_depth?: AnalysisDepth;
  cost_budget_usd?: number;
}

/** POST /malware/investigations -- consumes MalwareInvestigationCreate.
 * `analysis_depth` is immutable after create (locked decision #8), which is
 * why the wizard surfaces it at review time.
 */
export function useCreateMalwareInvestigation(): UseMutationResult<
  CreatedInvestigation,
  Error,
  MalwareInvestigationPayload
> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body) =>
      apiFetch<CreatedInvestigation>("/malware/investigations", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({
        queryKey: ["datapage", "/malware/investigations"],
      });
    },
  });
}
