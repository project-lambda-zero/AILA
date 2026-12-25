/** Typed client for the VR disclosure structured-section workflow. */

import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { UseMutationResult } from "@tanstack/react-query";

import { apiFetch } from "./client";
import { asRecord, expectRecordArray, expectStringArray } from "./parse";

export const VR_DISCLOSURE_SECTION_KEYS = [
  "summary",
  "technical_details",
  "reproduction",
  "patches",
  "references",
] as const;

export type VRDisclosureSectionKey = (typeof VR_DISCLOSURE_SECTION_KEYS)[number];
export type VRDisclosureSections = Record<VRDisclosureSectionKey, string>;

export type VRDisclosureKind =
  | "bounty"
  | "broker"
  | "coordination"
  | "vendor_direct"
  | "cna"
  | "public"
  | "academic";

export type VRDisclosureSubmissionStatus =
  | "drafted"
  | "submitted"
  | "acknowledged"
  | "triaging"
  | "accepted"
  | "rejected"
  | "patched"
  | "published"
  | "closed"
  | "withdrawn";

export type VRArtifactTier = "working_poc" | "sanitized_poc" | "no_poc";

export interface VRDisclosureTrackInfo {
  track_id: string;
  kind: VRDisclosureKind;
  display_name: string;
  program_url: string | null;
  required_artifacts: string[];
  accepted_poc_tiers: VRArtifactTier[];
  embargo_default_days: number | null;
  severity_schema: string;
  notes: string;
}

export interface VRDisclosureCreatePayload {
  finding_id?: string;
  investigation_id?: string;
  track_id: string;
  workspace_id: string;
  poc_tier: VRArtifactTier;
  severity_rating?: string;
  embargo_days_override?: number;
  notes: string;
}

const DISCLOSURE_KINDS: readonly VRDisclosureKind[] = ["bounty", "broker", "coordination", "vendor_direct", "cna", "public", "academic"];
const POC_TIERS: readonly VRArtifactTier[] = ["working_poc", "sanitized_poc", "no_poc"];

export function parseDisclosureTracks(value: unknown): VRDisclosureTrackInfo[] {
  return expectRecordArray(value, "Disclosure track list").map((row, index) => {
    const label = `Disclosure track list[${index}]`;
    if (typeof row.track_id !== "string" || row.track_id === "" || typeof row.display_name !== "string") {
      throw new Error(`${label}: track_id and display_name are required strings.`);
    }
    if (typeof row.kind !== "string" || !DISCLOSURE_KINDS.includes(row.kind as VRDisclosureKind)) {
      throw new Error(`${label}: unknown disclosure kind.`);
    }
    expectStringArray(row, "required_artifacts", label);
    expectStringArray(row, "accepted_poc_tiers", label);
    const accepted = row.accepted_poc_tiers;
    if (!Array.isArray(accepted) || accepted.some((tier) => !POC_TIERS.includes(tier as VRArtifactTier))) {
      throw new Error(`${label}: accepted_poc_tiers contains an unknown tier.`);
    }
    const embargo = row.embargo_default_days;
    if (embargo !== null && embargo !== undefined && (typeof embargo !== "number" || !Number.isInteger(embargo) || embargo < 0 || embargo > 730)) {
      throw new Error(`${label}: embargo_default_days must be an integer from 0 to 730 or null.`);
    }
    if (row.program_url !== undefined && row.program_url !== null && typeof row.program_url !== "string") {
      throw new Error(`${label}: program_url must be a string or null.`);
    }
    if (typeof row.severity_schema !== "string" || typeof row.notes !== "string") {
      throw new Error(`${label}: severity_schema and notes must be strings.`);
    }
    return {
      track_id: row.track_id,
      kind: row.kind as VRDisclosureKind,
      display_name: row.display_name,
      program_url: row.program_url ?? null,
      required_artifacts: (row.required_artifacts ?? []) as string[],
      accepted_poc_tiers: accepted as VRArtifactTier[],
      embargo_default_days: embargo ?? null,
      severity_schema: row.severity_schema,
      notes: row.notes,
    };
  });
}

/** Mirrors VRDisclosureSubmissionSummary; timestamps are ISO strings on the wire. */
export interface VRDisclosureSubmission {
  id: string;
  finding_id: string;
  track_id: string;
  workspace_id: string;
  kind: VRDisclosureKind;
  status: VRDisclosureSubmissionStatus;
  poc_tier: VRArtifactTier;
  severity_rating: string | null;
  embargo_until: string | null;
  embargo_days_used: number | null;
  vendor_reference: string | null;
  bounty_awarded_usd: number | null;
  rendered_submission_path: string | null;
  notes: string;
  validation_errors: string[];
  track_info: VRDisclosureTrackInfo | null;
  created_at: string | null;
  updated_at: string | null;
  sections: Partial<Record<VRDisclosureSectionKey, string>>;
  regenerated_from_finding_at: string | null;
}

/** Mirrors RenderedSubmission from the disclosure contract. */
export interface VRRenderedSubmission {
  submission_id: string;
  track_id: string;
  finding_id: string;
  rendered_at: string;
  body: string;
  body_format: string;
  metadata: Record<string, unknown>;
  validation_errors: string[];
}

export const vrDisclosureKeys = {
  detail: (id: string) => ["vr", "disclosures", id] as const,
  list: ["datapage", "/vr/disclosures"] as const,
};

function disclosurePath(id: string, suffix = ""): string {
  return `/vr/disclosures/${encodeURIComponent(id)}${suffix}`;
}

export interface VRDisclosureCreateResult {
  id: string;
}

export function useCreateVRDisclosure(): UseMutationResult<VRDisclosureCreateResult, Error, VRDisclosureCreatePayload> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body) => {
      const result = asRecord(await apiFetch<unknown>("/vr/disclosures", {
        method: "POST",
        body: JSON.stringify(body),
      }));
      if (!result || typeof result.id !== "string" || result.id === "") {
        throw new Error("Invalid disclosure creation response: id is required.");
      }
      return { id: result.id };
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: vrDisclosureKeys.list });
    },
  });
}

export function getVRDisclosure(id: string): Promise<VRDisclosureSubmission> {
  return apiFetch<VRDisclosureSubmission>(disclosurePath(id));
}

export function renderVRDisclosure(id: string): Promise<VRRenderedSubmission> {
  return apiFetch<VRRenderedSubmission>(disclosurePath(id, "/render"), { method: "POST" });
}

export function saveVRDisclosureSections(
  id: string,
  sections: VRDisclosureSections,
): Promise<VRDisclosureSubmission> {
  return apiFetch<VRDisclosureSubmission>(disclosurePath(id, "/sections"), {
    method: "PATCH",
    body: JSON.stringify({ sections }),
  });
}

export function regenerateVRDisclosure(id: string): Promise<VRDisclosureSubmission> {
  return apiFetch<VRDisclosureSubmission>(disclosurePath(id, "/regenerate"), { method: "POST" });
}
