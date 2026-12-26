import { useState, type CSSProperties, type JSX } from "react";

import {
  VR_INVESTIGATION_TARGET_ROLES,
  useAttachVrInvestigationTarget,
  useDetachVrInvestigationTarget,
  useVrInvestigationTargets,
  type VrInvestigationTargetLink,
  type VrInvestigationTargetRole,
} from "../../../../api/hooks";
import { useTargets } from "../../../../api/intake";
import { apiErrDetail } from "../../../../api/parse";
import type { Investigation } from "../../../../api/types";
import { css } from "../../../css";
import { QueryState } from "../../../ui/QueryState";

const ROLE_LABEL: Record<VrInvestigationTargetRole, string> = {
  comparison: "comparison",
  parallel_codebase: "parallel codebase",
  parent_library: "parent library",
  derived_fork: "derived fork",
};
const LABEL_CSS: CSSProperties = css("display:flex;flex-direction:column;gap:6px;color:var(--text-primary);font-size:14px;min-width:0;");
const INPUT_CSS: CSSProperties = css("min-height:36px;padding:6px 10px;border:1px solid var(--border-soft);border-radius:3px;background:var(--surface-sunk);color:var(--text-primary);font:inherit;box-sizing:border-box;width:100%;");
const MUTED_CSS: CSSProperties = css("color:var(--text-muted);font-size:14px;line-height:1.5;");
const ERROR_CSS: CSSProperties = css("margin:0;color:var(--status-err);font-size:14px;line-height:1.5;overflow-wrap:anywhere;");

function isRole(value: string): value is VrInvestigationTargetRole {
  return VR_INVESTIGATION_TARGET_ROLES.some((role) => role === value);
}

function AttachedTargetRow({ link, label }: { link: VrInvestigationTargetLink; label: string }): JSX.Element {
  const detach = useDetachVrInvestigationTarget(link.investigation_id);
  const [confirming, setConfirming] = useState(false);
  const primary = link.role === "primary";
  return (
    <article aria-label={`Attached target ${label}`} style={css("display:flex;flex-direction:column;gap:8px;padding:10px 0;border-top:1px solid var(--border-faint);")}>
      <div style={css("display:flex;align-items:baseline;flex-wrap:wrap;gap:6px 10px;")}>
        <strong style={css("overflow-wrap:anywhere;color:var(--text-primary);")}>{label}</strong>
        <span style={MUTED_CSS}>{link.role === "primary" ? "primary" : ROLE_LABEL[link.role]}</span>
      </div>
      <code style={css("font-size:12px;overflow-wrap:anywhere;color:var(--text-muted);")}>{link.target_id}</code>
      {link.rationale ? <p style={{ ...MUTED_CSS, margin: 0, color: "var(--text-primary)", whiteSpace: "pre-wrap" }}>{link.rationale}</p> : null}
      {link.attached_at ? <time style={MUTED_CSS} dateTime={link.attached_at}>Attached {new Date(link.attached_at).toLocaleString()}</time> : null}
      {primary ? <span style={MUTED_CSS}>The primary target is fixed and cannot be detached.</span> : confirming ? (
        <div role="group" aria-label={`Confirm detaching ${label}`} style={css("display:flex;align-items:center;flex-wrap:wrap;gap:8px;")}>
          <span style={{ ...MUTED_CSS, flex: "1 1 180px" }}>Detach {label} from this investigation?</span>
          <button className="ui-button" type="button" disabled={detach.isPending} onClick={() => setConfirming(false)}>Cancel</button>
          <button
            className="ui-button"
            type="button"
            disabled={detach.isPending}
            onClick={() => detach.mutate(link.target_id, { onSuccess: () => setConfirming(false) })}
          >
            {detach.isPending ? "Detaching…" : `Confirm detach ${label}`}
          </button>
        </div>
      ) : (
        <div><button className="ui-button" type="button" onClick={() => setConfirming(true)}>Detach {label}</button></div>
      )}
      {detach.isError ? <p role="alert" style={ERROR_CSS}>Could not detach {label}: {apiErrDetail(detach.error)}</p> : null}
    </article>
  );
}

/** Secondary-target settings for the investigation bound to this X-Ray. */
export function InvestigationTargets({ inv }: { inv: Investigation }): JSX.Element {
  const linksQ = useVrInvestigationTargets(inv.id);
  const targetsQ = useTargets("vr", { workspaceId: inv.workspace_id ?? null });
  const attach = useAttachVrInvestigationTarget(inv.id);
  const [targetId, setTargetId] = useState("");
  const [role, setRole] = useState<VrInvestigationTargetRole>("comparison");
  const [rationale, setRationale] = useState("");

  const targets = targetsQ.data ?? [];
  const links = linksQ.data ?? [];
  const names = new Map(targets.map((target) => [target.id, target.display_name]));
  const linked = new Set(links.map((link) => link.target_id));
  const candidates = targets.filter((target) => target.id !== inv.target_id && !linked.has(target.id));
  const primaryName = inv.target_id ? names.get(inv.target_id) ?? inv.target_id : "None";

  return (
    <section aria-label="Investigation targets" style={css("display:flex;flex-direction:column;gap:12px;border-top:1px solid var(--border-soft);padding-top:14px;")}>
      <div>
        <h3 style={css("margin:0 0 4px;font-size:16px;color:var(--text-primary);")}>Investigation targets</h3>
        <p style={{ ...MUTED_CSS, margin: 0 }}>Primary target: <strong>{primaryName}</strong>. Only secondary targets can be attached or detached.</p>
      </div>

      {linksQ.isLoading && !linksQ.data ? <QueryState loading /> : null}
      {linksQ.isError ? <QueryState error={linksQ.error} onRetry={() => { void linksQ.refetch(); }} /> : null}
      {!linksQ.isLoading && !linksQ.isError && links.length === 0 ? (
        <p role="status" style={{ ...MUTED_CSS, margin: 0 }}>No secondary targets attached.</p>
      ) : null}
      {links.map((link) => (
        <AttachedTargetRow key={link.id} link={link} label={names.get(link.target_id) ?? link.target_id} />
      ))}

      <form
        aria-label="Attach secondary target"
        onSubmit={(event) => {
          event.preventDefault();
          if (!targetId || attach.isPending) return;
          const trimmed = rationale.trim();
          attach.mutate(
            trimmed ? { target_id: targetId, role, rationale: trimmed } : { target_id: targetId, role },
            {
              onSuccess: () => {
                setTargetId("");
                setRationale("");
              },
            },
          );
        }}
        style={css("display:flex;flex-direction:column;gap:10px;border-top:1px solid var(--border-soft);padding-top:12px;")}
      >
        <label style={LABEL_CSS}>
          Secondary target
          <select style={INPUT_CSS} value={targetId} disabled={targetsQ.isLoading} onChange={(event) => setTargetId(event.target.value)} required>
            <option value="">{targetsQ.isLoading ? "Loading targets…" : candidates.length ? "Select a target" : "No available targets"}</option>
            {candidates.map((target) => <option key={target.id} value={target.id}>{target.display_name}, {target.kind}</option>)}
          </select>
        </label>
        <label style={LABEL_CSS}>
          Role
          <select style={INPUT_CSS} value={role} onChange={(event) => { if (isRole(event.target.value)) setRole(event.target.value); }}>
            {VR_INVESTIGATION_TARGET_ROLES.map((option) => <option key={option} value={option}>{ROLE_LABEL[option]}</option>)}
          </select>
        </label>
        <label style={LABEL_CSS}>
          Rationale (optional)
          <textarea style={{ ...INPUT_CSS, minHeight: 72, resize: "vertical" }} value={rationale} maxLength={2048} onChange={(event) => setRationale(event.target.value)} />
        </label>
        {targetsQ.isError ? <QueryState error={targetsQ.error} onRetry={() => { void targetsQ.refetch(); }} /> : null}
        {attach.isError ? <p role="alert" style={ERROR_CSS}>Could not attach the target: {apiErrDetail(attach.error)}. Your selections are preserved.</p> : null}
        <div><button className="ui-button" type="submit" disabled={!targetId || attach.isPending}>{attach.isPending ? "Attaching…" : "Attach target"}</button></div>
      </form>
    </section>
  );
}
