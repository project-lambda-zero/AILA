import { useState, type JSX } from "react";
import { useQuery } from "@tanstack/react-query";

import { apiFetch } from "../../api/client";
import {
  useAttachVrInvestigationTarget,
  useDetachVrInvestigationTarget,
  useInvestigation,
  useVrInvestigationTargets,
} from "../../api/hooks";
import { useTargets } from "../../api/intake";
import { apiErrDetail } from "../../api/parse";
import type { Investigation } from "../../api/types";
import type { VrInvestigationTargetLink } from "../../api/hooks";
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
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { parseInvestigationRows } from "./TargetInvestigations";

type VrInvestigationTargetRole = VrInvestigationTargetLink["role"];
type VrSecondaryInvestigationTargetRole = Exclude<VrInvestigationTargetRole, "primary">;

const ROLE_LABEL: Readonly<Record<VrInvestigationTargetRole, string>> = {
  primary: "primary",
  comparison: "comparison",
  parallel_codebase: "parallel codebase",
  parent_library: "parent library",
  derived_fork: "derived fork",
};
const SECONDARY_ROLES: readonly VrSecondaryInvestigationTargetRole[] = [
  "comparison",
  "parallel_codebase",
  "parent_library",
  "derived_fork",
];
const ROOT_CSS = "flex min-w-0 flex-col gap-3 font-mono text-[13px]";
const GROUP_CSS = "flex flex-col gap-2";
const HEADING_CSS = "text-xs text-muted-foreground";
const ROW_CSS = "flex flex-wrap items-center gap-2 rounded-md border border-border bg-card px-2 py-1.5";
const MUTED_CSS = "text-[13px] text-muted-foreground";

function isSecondaryRole(value: string): value is VrSecondaryInvestigationTargetRole {
  return (SECONDARY_ROLES as readonly string[]).includes(value);
}

function LinkRow({ link, label, investigationId }: { link: VrInvestigationTargetLink; label: string; investigationId: string }): JSX.Element {
  const detach = useDetachVrInvestigationTarget(investigationId);
  const [confirming, setConfirming] = useState(false);
  return (
    <div className={ROW_CSS}>
      <span className="min-w-0 flex-1 basis-40 truncate text-foreground" title={link.target_id}>{label}</span>
      <span className={MUTED_CSS}>{ROLE_LABEL[link.role]}</span>
      {link.attached_at ? <span className={MUTED_CSS}>{new Date(link.attached_at).toLocaleString()}</span> : null}
      <AlertDialog open={confirming} onOpenChange={(open) => { if (!detach.isPending) setConfirming(open); }}>
        <AlertDialogTrigger render={<Button type="button" variant="destructive" size="sm" />}>detach</AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Detach target?</AlertDialogTitle>
            <AlertDialogDescription>Detach {label} from this investigation? The target itself is not deleted.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={detach.isPending}>cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={detach.isPending}
              onClick={() => detach.mutate(link.target_id, {
                onSuccess: () => setConfirming(false),
                onError: () => setConfirming(false),
              })}
            >
              {detach.isPending ? "detaching…" : "confirm detach"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {link.rationale ? <div className="basis-full whitespace-pre-wrap break-words text-[13px] text-muted-foreground">{link.rationale}</div> : null}
      {detach.isError ? (
        <Alert variant="destructive" className="basis-full">
          <AlertTitle>Could not detach target</AlertTitle>
          <AlertDescription className="break-words">{apiErrDetail(detach.error)}</AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}

function TargetLinks({ inv }: { inv: Investigation }): JSX.Element {
  const linksQ = useVrInvestigationTargets(inv.id);
  const targetsQ = useTargets("vr", { workspaceId: inv.workspace_id ?? null });
  const attach = useAttachVrInvestigationTarget(inv.id);
  const [targetId, setTargetId] = useState("");
  const [role, setRole] = useState<VrSecondaryInvestigationTargetRole>("comparison");
  const [rationale, setRationale] = useState("");

  const targets = targetsQ.data ?? [];
  const links = linksQ.data ?? [];
  const nameOf = new Map(targets.map((target) => [target.id, target.display_name]));
  const linked = new Set(links.map((link) => link.target_id));
  const candidates = targets.filter((target) => target.id !== inv.target_id && !linked.has(target.id));
  const selectedTargetId = candidates.some((target) => target.id === targetId) ? targetId : "";

  const submit = (): void => {
    if (!selectedTargetId) return;
    const body = rationale.trim()
      ? { target_id: selectedTargetId, role, rationale: rationale.trim() }
      : { target_id: selectedTargetId, role };
    attach.mutate(body, {
      onSuccess: () => {
        setTargetId("");
        setRationale("");
      },
    });
  };

  let list: JSX.Element;
  if (linksQ.isPending) {
    list = <div className={`${MUTED_CSS} flex items-center gap-2`} role="status"><Spinner aria-label="Loading attached targets" /><span>loading attached targets…</span></div>;
  } else if (linksQ.isError) {
    list = (
      <Alert variant="destructive">
        <AlertTitle>Could not load attached targets</AlertTitle>
        <AlertDescription className="break-words">{apiErrDetail(linksQ.error)}</AlertDescription>
        <AlertAction><Button type="button" variant="outline" size="sm" disabled={linksQ.isFetching} onClick={() => void linksQ.refetch()}>Retry attached targets</Button></AlertAction>
      </Alert>
    );
  } else if (links.length === 0) {
    list = <Empty className="gap-0 border-0 p-3"><EmptyDescription>No secondary targets attached.</EmptyDescription></Empty>;
  } else {
    list = <div className="flex flex-col gap-1">{links.map((link) => <LinkRow key={link.id} link={link} label={nameOf.get(link.target_id) ?? link.target_id} investigationId={inv.id} />)}</div>;
  }

  return (
    <div className={GROUP_CSS}>
      <div className={HEADING_CSS}>attached targets</div>
      <div className={MUTED_CSS}>primary: {inv.target_id ? (nameOf.get(inv.target_id) ?? inv.target_id) : "none"}</div>
      {list}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] items-end gap-2">
        <Field>
          <FieldLabel htmlFor={`vr-secondary-target-${inv.id}`}>target</FieldLabel>
          <Select value={selectedTargetId || "__none__"} onValueChange={(value) => setTargetId(value === null || value === "__none__" ? "" : value)} disabled={targetsQ.isPending || targetsQ.isError}>
            <SelectTrigger id={`vr-secondary-target-${inv.id}`} className="w-full" aria-label="target"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">{targetsQ.isPending ? "loading…" : candidates.length === 0 ? "no other targets in workspace" : "pick a target"}</SelectItem>
              {candidates.map((target) => <SelectItem key={target.id} value={target.id}>{target.display_name} · {target.kind}</SelectItem>)}
            </SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel htmlFor={`vr-target-role-${inv.id}`}>role</FieldLabel>
          <Select value={role} onValueChange={(value) => { if (value !== null && isSecondaryRole(value)) setRole(value); }}>
            <SelectTrigger id={`vr-target-role-${inv.id}`} className="w-full" aria-label="role"><SelectValue /></SelectTrigger>
            <SelectContent>{SECONDARY_ROLES.map((choice) => <SelectItem key={choice} value={choice}>{ROLE_LABEL[choice]}</SelectItem>)}</SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel htmlFor={`vr-target-rationale-${inv.id}`}>rationale</FieldLabel>
          <Input id={`vr-target-rationale-${inv.id}`} value={rationale} maxLength={2048} onChange={(event) => setRationale(event.target.value)} />
        </Field>
        <Button type="button" disabled={!selectedTargetId || attach.isPending} onClick={submit}>{attach.isPending ? "attaching…" : "attach"}</Button>
      </div>
      {targetsQ.isError ? (
        <Alert variant="destructive">
          <AlertTitle>Could not load target choices</AlertTitle>
          <AlertDescription className="break-words">{apiErrDetail(targetsQ.error)}</AlertDescription>
          <AlertAction><Button type="button" variant="outline" size="sm" disabled={targetsQ.isFetching} onClick={() => void targetsQ.refetch()}>Retry target choices</Button></AlertAction>
        </Alert>
      ) : null}
      {attach.isError ? (
        <Alert variant="destructive">
          <AlertTitle>Could not attach target</AlertTitle>
          <AlertDescription className="break-words">{apiErrDetail(attach.error)}</AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}

export interface VRInvestigationSettingsProps {
  investigationId: string;
}

/** Secondary-target settings for one owned VR investigation. */
export default function VRInvestigationSettings({ investigationId }: VRInvestigationSettingsProps): JSX.Element {
  const invQ = useInvestigation(investigationId);
  if (invQ.isPending) return <div className={`${MUTED_CSS} flex items-center gap-2`} role="status"><Spinner aria-label="Loading investigation" /><span>loading investigation…</span></div>;
  if (invQ.isError) {
    return <Alert variant="destructive"><AlertTitle>Could not load investigation</AlertTitle><AlertDescription className="break-words">{apiErrDetail(invQ.error)}</AlertDescription><AlertAction><Button type="button" variant="outline" size="sm" disabled={invQ.isFetching} onClick={() => void invQ.refetch()}>Retry investigation</Button></AlertAction></Alert>;
  }
  const inv = invQ.data;
  if (!inv || inv.id !== investigationId) return <Empty className="gap-0 border-0 p-3"><EmptyDescription>Investigation not found or not accessible.</EmptyDescription></Empty>;
  return (
    <div className={ROOT_CSS}>
      <div className="flex flex-col gap-1">
        <span className={HEADING_CSS}>investigation</span>
        <span className="break-words text-foreground">{inv.title}</span>
        <span className={MUTED_CSS}>{inv.status ?? "unknown"} · {inv.id}</span>
      </div>
      <TargetLinks inv={inv} />
    </div>
  );
}

export interface VRTargetInvestigationSettingsProps {
  targetId: string;
}

/** Pick an investigation belonging to this target before editing its links. */
export function VRTargetInvestigationSettings({ targetId }: VRTargetInvestigationSettingsProps): JSX.Element {
  const q = useQuery({
    queryKey: ["target-investigations", "/vr/investigations", targetId],
    queryFn: async () => parseInvestigationRows(await apiFetch<unknown>(`/vr/investigations?target_id=${encodeURIComponent(targetId)}&limit=100`)),
    enabled: Boolean(targetId),
    retry: false,
    refetchInterval: 15000,
    staleTime: 15000,
  });
  const [picked, setPicked] = useState("");

  if (q.isPending) return <div className={`${MUTED_CSS} flex items-center gap-2`} role="status"><Spinner aria-label="Loading investigations" /><span>loading investigations…</span></div>;
  if (q.isError) return <Alert variant="destructive"><AlertTitle>Could not load investigations</AlertTitle><AlertDescription className="break-words">{apiErrDetail(q.error)}</AlertDescription></Alert>;
  const investigations = q.data ?? [];
  if (investigations.length === 0) return <Empty className="gap-0 border-0 p-3"><EmptyDescription>No investigation exists for this target.</EmptyDescription></Empty>;
  const current = investigations.some((inv) => inv.id === picked) ? picked : investigations[0].id;

  return (
    <div className={ROOT_CSS}>
      <Field>
        <FieldLabel htmlFor={`vr-target-investigation-${targetId}`}>investigation</FieldLabel>
        <Select value={current} onValueChange={(value) => { if (value !== null) setPicked(value); }}>
          <SelectTrigger id={`vr-target-investigation-${targetId}`} className="w-full" aria-label="investigation"><SelectValue /></SelectTrigger>
          <SelectContent>{investigations.map((inv) => <SelectItem key={inv.id} value={inv.id}>{inv.title} · {inv.status}</SelectItem>)}</SelectContent>
        </Select>
      </Field>
      <VRInvestigationSettings key={current} investigationId={current} />
    </div>
  );
}
