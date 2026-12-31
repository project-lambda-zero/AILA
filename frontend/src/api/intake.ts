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

import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { UseMutationResult, UseQueryResult } from "@tanstack/react-query";

import { apiFetch, apiFetchEnvelope } from "./client";
import { asRecord } from "./parse";

function invalidResponse(resource: string, detail: string): Error {
  return new Error(`Invalid ${resource} response: ${detail}.`);
}

function responseRecord(value: unknown, resource: string): Record<string, unknown> {
  const record = asRecord(value);
  if (!record) throw invalidResponse(resource, "expected an object");
  return record;
}

function requiredString(row: Record<string, unknown>, key: string, resource: string): string {
  const value = row[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw invalidResponse(resource, `${key} must be a non-empty string`);
  }
  return value;
}

function requiredText(row: Record<string, unknown>, key: string, resource: string): string {
  const value = row[key];
  if (typeof value !== "string") throw invalidResponse(resource, `${key} must be a string`);
  return value;
}

function optionalString(row: Record<string, unknown>, key: string, resource: string): string | null | undefined {
  const value = row[key];
  if (value === undefined) return undefined;
  if (value === null || typeof value === "string") return value;
  throw invalidResponse(resource, `${key} must be a string or null`);
}

function requiredNumber(row: Record<string, unknown>, key: string, resource: string): number {
  const value = row[key];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw invalidResponse(resource, `${key} must be a finite number`);
  }
  return value;
}

function optionalNumber(row: Record<string, unknown>, key: string, resource: string): number | null | undefined {
  const value = row[key];
  if (value === undefined) return undefined;
  if (value === null || (typeof value === "number" && Number.isFinite(value))) return value;
  throw invalidResponse(resource, `${key} must be a finite number or null`);
}

function stringArray(row: Record<string, unknown>, key: string, resource: string): string[] | undefined {
  const value = row[key];
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
    throw invalidResponse(resource, `${key} must be an array of strings`);
  }
  return value;
}

function responseArray(value: unknown, resource: string): unknown[] {
  if (!Array.isArray(value)) throw invalidResponse(resource, "expected an array");
  return value;
}

/* ============================================================================
 * Shared list queries used by the wizards
 * ==========================================================================*/

export interface WorkspaceRow {
  id: string;
  name: string;
  slug?: string;
  status?: string;
}

export function parseWorkspaceRows(value: unknown): WorkspaceRow[] {
  return responseArray(value, "workspace list").map((entry, index) => {
    const resource = `workspace list[${index}]`;
    const row = responseRecord(entry, resource);
    return {
      id: requiredString(row, "id", resource),
      name: requiredString(row, "name", resource),
      ...(row.slug !== undefined ? { slug: optionalString(row, "slug", resource) ?? "" } : {}),
      ...(row.status !== undefined ? { status: optionalString(row, "status", resource) ?? "" } : {}),
    };
  });
}

/** GET /{module}/workspaces -- backing the workspace select in every wizard. */
export function useWorkspaces(
  module: "vr" | "malware",
): UseQueryResult<WorkspaceRow[]> {
  return useQuery({
    queryKey: ["intake", module, "workspaces"],
    queryFn: async () => parseWorkspaceRows(
      await apiFetch<unknown>(`/${module}/workspaces?limit=200`),
    ),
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

export function parseTargetRows(value: unknown): TargetRow[] {
  return responseArray(value, "target list").map((entry, index) => {
    const resource = `target list[${index}]`;
    const row = responseRecord(entry, resource);
    return {
      id: requiredString(row, "id", resource),
      display_name: requiredString(row, "display_name", resource),
      kind: requiredString(row, "kind", resource),
      ...(row.workspace_id !== undefined ? { workspace_id: optionalString(row, "workspace_id", resource) ?? "" } : {}),
      ...(row.workspace_name !== undefined ? { workspace_name: optionalString(row, "workspace_name", resource) } : {}),
      ...(row.status !== undefined ? { status: optionalString(row, "status", resource) ?? "" } : {}),
      ...(row.analysis_state !== undefined ? { analysis_state: optionalString(row, "analysis_state", resource) ?? "" } : {}),
      ...(row.analysis_state_message !== undefined ? { analysis_state_message: optionalString(row, "analysis_state_message", resource) } : {}),
      ...(row.created_at !== undefined ? { created_at: optionalString(row, "created_at", resource) } : {}),
    };
  });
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
    queryFn: async () => parseTargetRows(await apiFetch<unknown>(path)),
    staleTime: 15_000,
    enabled: opts?.enabled ?? true,
  });
}

export interface TargetSearchPage {
  items: TargetRow[];
  total: number;
}

/** Server-backed target search used by intake. Each request is one bounded
 * page; direct prefill resolution uses the GET-by-id endpoint below. */
export function useTargetSearch(
  module: "vr" | "malware",
  opts: { workspaceId?: string | null; kind?: string | null; query?: string },
) {
  const workspaceId = opts.workspaceId ?? null;
  const kind = opts.kind ?? null;
  const query = opts.query?.trim() ?? "";
  const pageSize = 50;
  return useInfiniteQuery({
    queryKey: ["intake", module, "target-search", workspaceId ?? "", kind ?? "", query],
    initialPageParam: 0,
    queryFn: async ({ pageParam, signal }): Promise<TargetSearchPage> => {
      const params = new URLSearchParams({ offset: String(pageParam), limit: String(pageSize) });
      if (workspaceId) params.set("workspace_id", workspaceId);
      if (kind) params.set("kind", kind);
      if (query) params.set("q", query);
      const envelope = asRecord(await apiFetchEnvelope<unknown>(`/${module}/targets?${params}`, { signal }));
      if (!envelope) throw invalidResponse("target list", "expected an envelope");
      const items = parseTargetRows(envelope.data);
      const meta = asRecord(envelope.meta);
      const total = typeof meta?.total === "number" && Number.isFinite(meta.total) ? meta.total : items.length;
      return { items, total };
    },
    getNextPageParam: (lastPage, pages) => {
      const loaded = pages.reduce((count, page) => count + page.items.length, 0);
      return loaded < lastPage.total && lastPage.items.length > 0 ? loaded : undefined;
    },
    staleTime: 15_000,
    placeholderData: keepPreviousData,
  });
}

/** Resolve a deep-linked/prefilled target even when it is outside every
 * currently loaded search page. */
export function useTarget(module: "vr" | "malware", targetId: string | null): UseQueryResult<TargetRow | null> {
  return useQuery({
    queryKey: ["intake", module, "target", targetId ?? ""],
    queryFn: async () => {
      const raw = await apiFetch<unknown>(`/${module}/targets/${encodeURIComponent(targetId ?? "")}`);
      return parseTargetRows([raw])[0] ?? null;
    },
    enabled: targetId !== null && targetId !== "",
    staleTime: 15_000,
    retry: false,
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

export function parseCveRows(value: unknown): CveRegistryRow[] {
  return responseArray(value, "CVE list").map((entry, index) => {
    const resource = `CVE list[${index}]`;
    const row = responseRecord(entry, resource);
    return {
      id: requiredString(row, "id", resource),
      cve_id: requiredString(row, "cve_id", resource),
      source: requiredString(row, "source", resource),
      title: requiredText(row, "title", resource),
      description: requiredText(row, "description", resource),
      ...(row.published_at !== undefined ? { published_at: optionalString(row, "published_at", resource) } : {}),
      ...(row.cvss_score !== undefined ? { cvss_score: optionalNumber(row, "cvss_score", resource) } : {}),
      cwe_ids: stringArray(row, "cwe_ids", resource) ?? [],
      references: stringArray(row, "references", resource) ?? [],
      affected_components: stringArray(row, "affected_components", resource) ?? [],
    };
  });
}

/** GET /vr/cves -- backs the registry picker in the n-day reproduction form. */
export function useVrCves(): UseQueryResult<CveRegistryRow[]> {
  return useQuery({
    queryKey: ["vr", "cves", "picker"],
    queryFn: async () => parseCveRows(await apiFetch<unknown>("/vr/cves?limit=200")),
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

/** Mirrors VRProjectSummary (one project in the list, detail, or create response). */
export interface VRProjectSummary extends Record<string, unknown> {
  id: string;
  name: string;
  cve_id?: string | null;
  status: string;
  workspace_id?: string | null;
  target_id?: string | null;
  patched_target_id?: string | null;
  finding_count: number;
  operator_id?: string | null;
  latest_disclosure_status?: string | null;
  disclosure_submission_count: number;
  created_at?: string | null;
  analysis_system_id?: number | null;
  poc_system_id?: number | null;
}

export type CreatedVRProject = VRProjectSummary;

function parseProject(value: unknown, resource = "VR project"): VRProjectSummary {
  const row = responseRecord(value, resource);
  return {
    id: requiredString(row, "id", resource),
    name: requiredString(row, "name", resource),
    cve_id: optionalString(row, "cve_id", resource),
    status: requiredString(row, "status", resource),
    workspace_id: optionalString(row, "workspace_id", resource),
    target_id: optionalString(row, "target_id", resource),
    patched_target_id: optionalString(row, "patched_target_id", resource),
    finding_count: requiredNumber(row, "finding_count", resource),
    operator_id: optionalString(row, "operator_id", resource),
    latest_disclosure_status: optionalString(row, "latest_disclosure_status", resource),
    disclosure_submission_count: requiredNumber(row, "disclosure_submission_count", resource),
    created_at: optionalString(row, "created_at", resource),
    analysis_system_id: optionalNumber(row, "analysis_system_id", resource),
    poc_system_id: optionalNumber(row, "poc_system_id", resource),
  };
}

export interface PaginatedMeta {
  total: number;
  offset: number;
  limit: number;
}

export interface VRProjectListEnvelope {
  data: VRProjectSummary[];
  meta: PaginatedMeta;
}

function parsePagination(value: unknown, resource: string): PaginatedMeta {
  const row = responseRecord(value, resource);
  const total = requiredNumber(row, "total", resource);
  const offset = requiredNumber(row, "offset", resource);
  const limit = requiredNumber(row, "limit", resource);
  if (![total, offset, limit].every(Number.isInteger) || total < 0 || offset < 0 || limit < 1) {
    throw invalidResponse(resource, "total/offset must be non-negative integers and limit must be positive");
  }
  return { total, offset, limit };
}

export function parseProjectListEnvelope(value: unknown): VRProjectListEnvelope {
  const row = responseRecord(value, "VR project list");
  return {
    data: responseArray(row.data, "VR project list data").map((entry, index) =>
      parseProject(entry, `VR project list data[${index}]`)),
    meta: parsePagination(row.meta, "VR project list meta"),
  };
}

/** GET /vr/projects -- one server-side page of N-day projects. */
export function useVrProjects(offset = 0, limit = 20): UseQueryResult<VRProjectListEnvelope> {
  return useQuery({
    queryKey: ["vr", "projects", "list", offset, limit],
    queryFn: async () => parseProjectListEnvelope(
      await apiFetchEnvelope<unknown>(`/vr/projects?offset=${offset}&limit=${limit}`),
    ),
    placeholderData: keepPreviousData,
    retry: false,
  });
}

/** GET /vr/projects/{id} -- the selected project, including live counts. */
export function useVrProject(projectId: string | null): UseQueryResult<VRProjectSummary> {
  return useQuery({
    queryKey: ["vr", "projects", "detail", projectId],
    queryFn: async () => parseProject(
      await apiFetch<unknown>(`/vr/projects/${encodeURIComponent(projectId ?? "")}`),
      "VR project detail",
    ),
    enabled: Boolean(projectId),
    retry: false,
  });
}

/** Target metadata needed by the project detail's vulnerable/patched cards. */
export interface VRProjectTarget extends TargetRow {
  descriptor?: Record<string, unknown>;
}

/** GET /vr/targets/{id}. */
export function useVrProjectTarget(targetId: string | null): UseQueryResult<VRProjectTarget> {
  return useQuery({
    queryKey: ["vr", "targets", "detail", targetId],
    queryFn: async () => {
      const raw = await apiFetch<unknown>(`/vr/targets/${encodeURIComponent(targetId ?? "")}`);
      const target = parseTargetRows([raw])[0];
      const row = responseRecord(raw, "VR project target");
      const descriptor = row.descriptor;
      if (descriptor !== undefined && asRecord(descriptor) === null) {
        throw invalidResponse("VR project target", "descriptor must be an object");
      }
      return {
        ...target,
        ...(descriptor !== undefined ? { descriptor: asRecord(descriptor) ?? {} } : {}),
      };
    },
    enabled: Boolean(targetId),
    retry: false,
  });
}

/** The project-scoped finding fields shown in the drill-down. */
export interface VRProjectFinding {
  id: string | null;
  project_id: string | null;
  crash_type: string | null;
  root_cause: string;
  vulnerable_function: string;
  disclosure_status: string;
  assigned_cve_id: string | null;
  cvss_score: number | null;
  cwe_id: string | null;
  evidence_count: number;
  workflow_state: string;
}

export interface VRProjectFindingsEnvelope {
  data: VRProjectFinding[];
  meta: PaginatedMeta;
}

function parseFinding(value: unknown, resource: string): VRProjectFinding {
  const row = responseRecord(value, resource);
  return {
    id: optionalString(row, "id", resource) ?? null,
    project_id: optionalString(row, "project_id", resource) ?? null,
    crash_type: optionalString(row, "crash_type", resource) ?? null,
    root_cause: requiredText(row, "root_cause", resource),
    vulnerable_function: requiredText(row, "vulnerable_function", resource),
    disclosure_status: requiredString(row, "disclosure_status", resource),
    assigned_cve_id: optionalString(row, "assigned_cve_id", resource) ?? null,
    cvss_score: optionalNumber(row, "cvss_score", resource) ?? null,
    cwe_id: optionalString(row, "cwe_id", resource) ?? null,
    evidence_count: requiredNumber(row, "evidence_count", resource),
    workflow_state: requiredString(row, "workflow_state", resource),
  };
}

export function parseProjectFindingsEnvelope(value: unknown): VRProjectFindingsEnvelope {
  const row = responseRecord(value, "VR project findings");
  return {
    data: responseArray(row.data, "VR project findings data").map((entry, index) =>
      parseFinding(entry, `VR project findings data[${index}]`)),
    meta: parsePagination(row.meta, "VR project findings meta"),
  };
}

/** GET /vr/projects/{id}/findings -- one server-side findings page. */
export function useVrProjectFindings(
  projectId: string | null,
  offset = 0,
  limit = 50,
): UseQueryResult<VRProjectFindingsEnvelope> {
  return useQuery({
    queryKey: ["vr", "projects", "detail", projectId, "findings", offset, limit],
    queryFn: async () => parseProjectFindingsEnvelope(
      await apiFetchEnvelope<unknown>(
        `/vr/projects/${encodeURIComponent(projectId ?? "")}/findings?offset=${offset}&limit=${limit}`,
      ),
    ),
    enabled: Boolean(projectId),
    placeholderData: keepPreviousData,
    retry: false,
  });
}

/** DELETE /vr/projects/{id}; findings are deleted, workspace targets remain. */
export function useDeleteVrProject(): UseMutationResult<void, Error, string> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (projectId) => apiFetch<void>(`/vr/projects/${encodeURIComponent(projectId)}`, { method: "DELETE" }),
    onSuccess: (_result, projectId) => {
      qc.removeQueries({ queryKey: ["vr", "projects", "detail", projectId] });
      void qc.invalidateQueries({ queryKey: ["vr", "projects"] });
      void qc.invalidateQueries({ queryKey: ["datapage", "/vr/findings"] });
    },
  });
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
    mutationFn: async (body) => {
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
        return parseProject(
          await apiFetch<unknown>("/vr/projects/upload", { method: "POST", body: fd }),
        );
      }
      return parseProject(await apiFetch<unknown>("/vr/projects", {
        method: "POST",
        body: JSON.stringify(jsonBody),
      }));
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["vr", "projects"] });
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
  enqueue_error?: string | null;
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
