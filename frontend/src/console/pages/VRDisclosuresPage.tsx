import { lazy, useEffect, useMemo, useState } from "react";
import type { JSX } from "react";
import { useQuery } from "@tanstack/react-query";

import { apiFetch } from "../../api/client";
import { useWorkspaces } from "../../api/intake";
import { apiErrDetail, expectRecordArray } from "../../api/parse";
import {
  parseDisclosureTracks,
  useCreateVRDisclosure,
  type VRDisclosureCreatePayload,
  type VRDisclosureTrackInfo,
  type VRArtifactTier,
} from "../../api/vrDisclosures";
import type { ModulePageProps } from "../contract";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import ConfiguredDataPage from "./ConfiguredDataPage";

const VRDisclosureDetail = lazy(() => import("./VRDisclosureDetail").then((module) => ({ default: module.VRDisclosureDetail })));

interface AnchorOption {
  id: string;
  label: string;
}

type AnchorType = "finding" | "investigation";

const POC_OPTIONS: Array<{ value: VRArtifactTier; label: string; help: string }> = [
  { value: "working_poc", label: "Working PoC", help: "Executable reproducer. Share only when the selected track accepts a working PoC." },
  { value: "sanitized_poc", label: "Sanitized PoC", help: "Redacted or non-weaponized reproduction suitable for tracks that prohibit a working exploit." },
  { value: "no_poc", label: "No PoC", help: "Describe the evidence without attaching a reproducer; allowed only on tracks that accept this tier." },
];

function severityChoices(schema: string): Array<{ value: string; label: string }> {
  if (schema === "mozilla_severity") {
    return ["sec-critical", "sec-high", "sec-moderate", "sec-low"].map((value) => ({ value, label: value }));
  }
  return ["critical", "high", "medium", "low"].map((value) => ({ value, label: value[0].toUpperCase() + value.slice(1) }));
}

/** Derive the policy date in UTC without letting an explicit zero-day override
 * fall through to the track default. Null means the track has no default and
 * the operator has not supplied an override. */
export function derivedEmbargoDate(
  track: VRDisclosureTrackInfo | null,
  override: number | undefined,
  now = new Date(),
): string | null {
  const days = override ?? track?.embargo_default_days;
  if (days === null || days === undefined) return null;
  const date = new Date(now);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function parseAnchorOptions(value: unknown, type: AnchorType): AnchorOption[] {
  const label = type === "finding" ? "Finding list" : "Investigation list";
  return expectRecordArray(value, label).map((row, index) => {
    if (typeof row.id !== "string" || row.id === "") {
      throw new Error(`${label}[${index}]: id must be a non-empty string.`);
    }
    const text = type === "finding" ? row.vulnerable_function : row.title;
    return { id: row.id, label: `${typeof text === "string" && text ? text : row.id} · ${row.id}` };
  });
}

function QueryFailure({ resource, error, retry }: { resource: string; error: unknown; retry: () => void }): JSX.Element {
  return (
    <Alert variant="destructive">
      <AlertTitle>Could not load {resource}</AlertTitle>
      <AlertDescription>{apiErrDetail(error)}</AlertDescription>
      <Button type="button" variant="outline" size="sm" onClick={retry}>Retry {resource}</Button>
    </Alert>
  );
}

export function VRDisclosureCreateDialog({
  onClose,
  onCreateWorkspace,
}: {
  onClose: () => void;
  onCreateWorkspace?: () => void;
}): JSX.Element {
  const workspaces = useWorkspaces("vr");
  const tracks = useQuery({
    queryKey: ["vr", "disclosure-tracks"],
    queryFn: async () => parseDisclosureTracks(await apiFetch<unknown>("/vr/disclosure-tracks")),
    retry: false,
  });
  const [anchorType, setAnchorType] = useState<AnchorType>("finding");
  const anchors = useQuery({
    queryKey: ["vr", "disclosure-create", anchorType],
    queryFn: async () => parseAnchorOptions(
      await apiFetch<unknown>(anchorType === "finding" ? "/vr/findings?limit=200" : "/vr/investigations?limit=200"),
      anchorType,
    ),
    retry: false,
  });
  const create = useCreateVRDisclosure();

  const [findingId, setFindingId] = useState("");
  const [investigationId, setInvestigationId] = useState("");
  const [workspaceId, setWorkspaceId] = useState("");
  const [trackId, setTrackId] = useState("");
  const [pocTier, setPocTier] = useState<VRArtifactTier>("no_poc");
  const [severity, setSeverity] = useState("");
  const [embargoOverride, setEmbargoOverride] = useState("");
  const [notes, setNotes] = useState("");
  const [validation, setValidation] = useState<string | null>(null);

  const trackRows = tracks.data ?? [];
  const workspaceRows = workspaces.data ?? [];
  const anchorRows = anchors.data ?? [];
  const selectedTrack = trackRows.find((track) => track.track_id === trackId) ?? null;

  useEffect(() => {
    if (workspaceId === "" && workspaceRows[0]) setWorkspaceId(workspaceRows[0].id);
  }, [workspaceId, workspaceRows]);
  useEffect(() => {
    const first = trackRows[0];
    if (trackId !== "" || !first) return;
    setTrackId(first.track_id);
    setPocTier(first.accepted_poc_tiers[0] ?? "no_poc");
  }, [trackId, trackRows]);

  const overrideNumber = useMemo(() => {
    if (embargoOverride.trim() === "") return undefined;
    const value = Number(embargoOverride);
    return Number.isInteger(value) && value >= 0 && value <= 730 ? value : Number.NaN;
  }, [embargoOverride]);
  const embargoDate = derivedEmbargoDate(selectedTrack, overrideNumber !== undefined && !Number.isNaN(overrideNumber) ? overrideNumber : undefined);
  const selectedPoc = POC_OPTIONS.find((option) => option.value === pocTier) ?? POC_OPTIONS[2];

  const submit = (): void => {
    const anchorId = anchorType === "finding" ? findingId : investigationId;
    if (!anchorId) {
      setValidation(`Select a ${anchorType} anchor. Exactly one anchor is required.`);
      return;
    }
    if (!workspaceId) {
      setValidation("Select a workspace.");
      return;
    }
    if (!selectedTrack) {
      setValidation("Select a disclosure track.");
      return;
    }
    if (!selectedTrack.accepted_poc_tiers.includes(pocTier)) {
      setValidation(`${selectedTrack.display_name} does not accept ${selectedPoc.label}.`);
      return;
    }
    if (overrideNumber !== undefined && Number.isNaN(overrideNumber)) {
      setValidation("Embargo override must be a whole number from 0 to 730 days.");
      return;
    }
    setValidation(null);
    const payload: VRDisclosureCreatePayload = {
      ...(anchorType === "finding" ? { finding_id: anchorId } : { investigation_id: anchorId }),
      track_id: selectedTrack.track_id,
      workspace_id: workspaceId,
      poc_tier: pocTier,
      ...(severity ? { severity_rating: severity } : {}),
      ...(overrideNumber !== undefined ? { embargo_days_override: overrideNumber } : {}),
      notes: notes.trim(),
    };
    create.mutate(payload, { onSuccess: onClose });
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !create.isPending) onClose(); }}>
      <DialogContent showCloseButton={false} aria-modal="true" aria-label="New disclosure" className="flex max-h-[90vh] w-[min(760px,94vw)] flex-col overflow-hidden p-0 sm:max-w-3xl">
        <form className="flex min-h-0 flex-1 flex-col overflow-hidden" onSubmit={(event) => { event.preventDefault(); submit(); }}>
          <DialogHeader className="shrink-0 border-b border-border px-4 py-3">
            <DialogTitle>New disclosure</DialogTitle>
            <DialogDescription>Choose exactly one finding or investigation anchor. The selected track controls PoC eligibility, severity vocabulary, and embargo policy.</DialogDescription>
          </DialogHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto px-4 py-4">
            <Field>
              <FieldLabel>Anchor type</FieldLabel>
              <RadioGroup aria-label="Anchor type" className="flex gap-4" value={anchorType} onValueChange={(value) => {
                if (value !== "finding" && value !== "investigation") return;
                setAnchorType(value);
                setValidation(null);
              }}>
                <div className="flex items-center gap-2"><RadioGroupItem id="disclosure-anchor-finding" value="finding" /><Label htmlFor="disclosure-anchor-finding">Finding</Label></div>
                <div className="flex items-center gap-2"><RadioGroupItem id="disclosure-anchor-investigation" value="investigation" /><Label htmlFor="disclosure-anchor-investigation">Investigation</Label></div>
              </RadioGroup>
            </Field>
            <Field>
              <FieldLabel htmlFor="disclosure-anchor">{anchorType === "finding" ? "Finding anchor" : "Investigation anchor"}</FieldLabel>
              {anchors.isError ? <QueryFailure resource={`${anchorType}s`} error={anchors.error} retry={() => void anchors.refetch()} /> : (
                <Select value={(anchorType === "finding" ? findingId : investigationId) || null} onValueChange={(value) => {
                  if (anchorType === "finding") setFindingId(value ?? "");
                  else setInvestigationId(value ?? "");
                  setValidation(null);
                }} disabled={anchors.isLoading || anchorRows.length === 0}>
                  <SelectTrigger id="disclosure-anchor" aria-label={`${anchorType} anchor`} className="w-full"><SelectValue placeholder={anchors.isLoading ? "Loading…" : `Select a ${anchorType}`} /></SelectTrigger>
                  <SelectContent>{anchorRows.map((row) => <SelectItem key={row.id} value={row.id}>{row.label}</SelectItem>)}</SelectContent>
                </Select>
              )}
              <FieldDescription>{anchorType === "finding" ? "Bind directly to an existing finding." : "The backend resolves one linked finding or creates a stub from the primary outcome. Multiple linked findings require a direct finding anchor."}</FieldDescription>
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="disclosure-track">Disclosure track</FieldLabel>
                {tracks.isError ? <QueryFailure resource="disclosure tracks" error={tracks.error} retry={() => void tracks.refetch()} /> : (
                  <Select value={trackId || null} onValueChange={(value) => {
                    const next = trackRows.find((track) => track.track_id === value) ?? null;
                    setTrackId(value ?? "");
                    setPocTier(next?.accepted_poc_tiers[0] ?? "no_poc");
                    setSeverity("");
                    setValidation(null);
                  }} disabled={tracks.isLoading || trackRows.length === 0}>
                    <SelectTrigger id="disclosure-track" aria-label="disclosure track" className="w-full"><SelectValue placeholder="Select a track" /></SelectTrigger>
                    <SelectContent>{trackRows.map((track) => <SelectItem key={track.track_id} value={track.track_id}>{track.display_name}</SelectItem>)}</SelectContent>
                  </Select>
                )}
              </Field>
              <Field>
                <FieldLabel htmlFor="disclosure-workspace">Workspace</FieldLabel>
                {workspaces.isError ? <QueryFailure resource="workspaces" error={workspaces.error} retry={() => void workspaces.refetch()} /> : workspaceRows.length === 0 && !workspaces.isLoading ? (
                  <Empty className="gap-2 border-0 p-3"><EmptyDescription>No workspaces available.</EmptyDescription>{onCreateWorkspace ? <Button type="button" variant="outline" size="sm" onClick={onCreateWorkspace}>Create workspace</Button> : null}</Empty>
                ) : (
                  <Select value={workspaceId || null} onValueChange={(value) => setWorkspaceId(value ?? "")} disabled={workspaces.isLoading}>
                    <SelectTrigger id="disclosure-workspace" aria-label="workspace" className="w-full"><SelectValue placeholder="Select a workspace" /></SelectTrigger>
                    <SelectContent>{workspaceRows.map((workspace) => <SelectItem key={workspace.id} value={workspace.id}>{workspace.name}</SelectItem>)}</SelectContent>
                  </Select>
                )}
              </Field>
            </div>
            {selectedTrack ? <Alert><AlertTitle>{selectedTrack.display_name} policy</AlertTitle><AlertDescription>{selectedTrack.notes || `Accepted PoC tiers: ${selectedTrack.accepted_poc_tiers.join(", ") || "none"}.`}</AlertDescription></Alert> : null}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="disclosure-poc">PoC tier</FieldLabel>
                <Select value={pocTier} onValueChange={(value) => { if (value === "working_poc" || value === "sanitized_poc" || value === "no_poc") setPocTier(value); }}>
                  <SelectTrigger id="disclosure-poc" aria-label="PoC tier" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>{POC_OPTIONS.map((option) => <SelectItem key={option.value} value={option.value} disabled={selectedTrack !== null && !selectedTrack.accepted_poc_tiers.includes(option.value)}>{option.label}</SelectItem>)}</SelectContent>
                </Select>
                <FieldDescription>{selectedPoc.help} {selectedTrack ? `This track accepts: ${selectedTrack.accepted_poc_tiers.map((tier) => tier.replaceAll("_", " ")).join(", ") || "none"}.` : ""}</FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="disclosure-severity">Severity ({selectedTrack?.severity_schema ?? "track policy"})</FieldLabel>
                <Select value={severity || null} onValueChange={(value) => setSeverity(value ?? "")}>
                  <SelectTrigger id="disclosure-severity" aria-label="severity" className="w-full"><SelectValue placeholder="Not rated" /></SelectTrigger>
                  <SelectContent><SelectItem value={null}>Not rated</SelectItem>{severityChoices(selectedTrack?.severity_schema ?? "cvss").map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
                </Select>
                <FieldDescription>Use the selected track's existing severity vocabulary; leave unrated when the evidence does not support a rating.</FieldDescription>
              </Field>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="disclosure-embargo">Embargo override (days)</FieldLabel>
                <Input id="disclosure-embargo" aria-label="embargo override days" type="number" min={0} max={730} step={1} value={embargoOverride} onChange={(event) => setEmbargoOverride(event.target.value)} placeholder={selectedTrack?.embargo_default_days?.toString() ?? "track default"} />
                <FieldDescription>Blank uses the current track policy. Zero means no additional embargo delay.</FieldDescription>
              </Field>
              <Field>
                <FieldLabel>Derived embargo date</FieldLabel>
                <output aria-label="Derived embargo date" className="rounded-md border border-border bg-muted/30 px-3 py-2 text-sm">{embargoDate ?? "No date derived; set an override if this track has no default."}{selectedTrack?.embargo_default_days === 0 && overrideNumber === undefined ? " · no default delay" : ""}</output>
              </Field>
            </div>
            <Field>
              <FieldLabel htmlFor="disclosure-notes">Notes</FieldLabel>
              <Textarea id="disclosure-notes" value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={8192} />
            </Field>
            {validation ? <FieldError>{validation}</FieldError> : null}
            {create.isError ? <Alert variant="destructive"><AlertTitle>Could not create disclosure</AlertTitle><AlertDescription>{apiErrDetail(create.error)}</AlertDescription></Alert> : null}
          </div>
          <DialogFooter className="sticky bottom-0 z-10 m-0 shrink-0 rounded-none border-border bg-popover px-4 py-3">
            <Button type="button" variant="outline" onClick={onClose} disabled={create.isPending}>Cancel</Button>
            <Button type="submit" disabled={create.isPending}>{create.isPending ? "Creating…" : "Create disclosure"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function VRDisclosuresPage(props: ModulePageProps): JSX.Element {
  const [creating, setCreating] = useState(false);
  return (
    <>
      <ConfiguredDataPage
        configKey="vr:disclosures"
        {...props}
        onNewClick={() => setCreating(true)}
        detailBody={(row) => <VRDisclosureDetail row={row} />}
      />
      {creating ? <VRDisclosureCreateDialog onClose={() => setCreating(false)} onCreateWorkspace={props.onOpenPage ? () => props.onOpenPage?.("vr", "workspaces", "vr · workspaces") : undefined} /> : null}
    </>
  );
}
