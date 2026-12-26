import type { UseMutationResult } from "@tanstack/react-query";
import { useId, useState, type JSX } from "react";

import { useSpawnStrategyBranch, type BranchOpRequest } from "../../../../api/hooks";
import type { Branch } from "../../../../api/types";
import { css } from "../../../css";
import { toast } from "../../../toast";
import { ActButton, ConfirmButton, PERSONA_VOICES, actionRow, branchLabel, fieldStyle, formLabel } from "../actions";
import { SpawnBranchForm } from "../SpawnBranchForm";

type BranchOp = BranchOpRequest["op"];

export type BranchOpMutation = UseMutationResult<unknown, Error, BranchOpRequest>;

const OP_DONE = {
  fork: "Branch forked",
  merge: "Branches merged",
  promote: "Branch promoted; active siblings abandoned",
  abandon: "Branch abandoned",
  pause: "Branch paused",
  resume: "Branch resumed",
} as const satisfies Record<BranchOp, string>;

// Per-branch operator controls. Server-side preconditions: fork, merge,
// promote and pause need an ACTIVE branch; resume needs a PAUSED one.
export function BranchActions({
  branch,
  branchList,
  op,
}: {
  branch: Branch;
  branchList: readonly Branch[];
  op: BranchOpMutation;
}): JSX.Element | null {
  const [form, setForm] = useState<"fork" | "merge" | null>(null);
  const [reason, setReason] = useState("");
  const [voice, setVoice] = useState("");
  const [atTurn, setAtTurn] = useState("");
  const [other, setOther] = useState("");
  const status = branch.status.toLowerCase();
  const active = status === "active";
  const paused = status === "paused";

  if (!active && !paused) return null;

  const busy = op.isPending && op.variables?.branchId === branch.id;
  const pendingOp = busy ? op.variables?.op : undefined;
  const mergeTargets = branchList.filter((b) => b.id !== branch.id && b.status.toLowerCase() === "active");

  const run = (req: BranchOpRequest): void => {
    op.mutate(req, {
      onSuccess: () => {
        toast.success(OP_DONE[req.op]);
        setForm(null);
        setReason("");
      },
      onError: (err) => toast.fail(`Branch ${req.op}`, err),
    });
  };

  const simple = (name: "promote" | "abandon" | "pause" | "resume"): void => run({ op: name, branchId: branch.id, reason: reason.trim() });
  const parsedTurn = atTurn.trim() === "" ? null : Number.parseInt(atTurn, 10);
  const turnValid = parsedTurn === null || (Number.isInteger(parsedTurn) && parsedTurn >= 0);

  return (
    <div style={css("display:flex;flex-direction:column;gap:6px;")}>
      <div style={actionRow}>
        {active ? (
          <>
            <ActButton label="Fork" tone={form === "fork" ? "accent" : "neutral"} disabled={op.isPending} onClick={() => setForm(form === "fork" ? null : "fork")} />
            <ActButton label="Merge" tone={form === "merge" ? "accent" : "neutral"} disabled={op.isPending || mergeTargets.length === 0} title={mergeTargets.length === 0 ? "Needs another active branch" : undefined} onClick={() => setForm(form === "merge" ? null : "merge")} />
            <ConfirmButton label="Promote" confirmLabel="Confirm promote" tone="ok" disabled={op.isPending} pending={pendingOp === "promote"} onConfirm={() => simple("promote")} />
            <ActButton label="Pause" disabled={op.isPending} pending={pendingOp === "pause"} onClick={() => simple("pause")} />
          </>
        ) : (
          <ActButton label="Resume" tone="ok" disabled={op.isPending} pending={pendingOp === "resume"} onClick={() => simple("resume")} />
        )}
        <ConfirmButton label="Abandon" confirmLabel="Confirm abandon" disabled={op.isPending} pending={pendingOp === "abandon"} onConfirm={() => simple("abandon")} />
        <label style={{ ...formLabel, flex: "1 1 12rem", display: "flex", flexDirection: "column", gap: 4 }}>
          Operation reason (optional)
          <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1024} style={{ ...fieldStyle, width: "100%", boxSizing: "border-box", minHeight: 40, fontSize: 14 }} />
        </label>
      </div>
      {form === "fork" ? (
        <div style={actionRow}>
          <label style={{ ...formLabel, display: "flex", flexDirection: "column", gap: 4 }}>
            Fork persona
            <select value={voice} onChange={(e) => setVoice(e.target.value)} style={{ ...fieldStyle, minHeight: 40, fontSize: 14 }}>
              <option value="">Inherit voice</option>
              {PERSONA_VOICES.map((v) => <option key={v} value={v}>{v}</option>)}
            </select>
          </label>
          <label style={{ ...formLabel, display: "flex", flexDirection: "column", gap: 4 }}>
            At turn
            <input value={atTurn} onChange={(e) => setAtTurn(e.target.value)} inputMode="numeric" placeholder="Latest" style={{ ...fieldStyle, width: "8rem", maxWidth: "100%", minHeight: 40, fontSize: 14 }} />
          </label>
          <ActButton
            label="Fork branch"
            tone="accent"
            disabled={!turnValid}
            pending={pendingOp === "fork"}
            onClick={() => run({ op: "fork", branchId: branch.id, reason: reason.trim(), persona_voice: voice || null, at_turn: parsedTurn })}
          />
        </div>
      ) : null}
      {form === "merge" ? (
        <div style={actionRow}>
          <label style={{ ...formLabel, display: "flex", flexDirection: "column", gap: 4 }}>
            Merge with
            <select value={other} onChange={(e) => setOther(e.target.value)} style={{ ...fieldStyle, minHeight: 40, fontSize: 14 }}>
              <option value="">Choose branch</option>
              {mergeTargets.map((b) => <option key={b.id} value={b.id}>{branchLabel(b)}</option>)}
            </select>
          </label>
          <ConfirmButton
            label="Merge branches"
            confirmLabel="Confirm merge"
            disabled={!other}
            pending={pendingOp === "merge"}
            onConfirm={() => run({ op: "merge", branchId: branch.id, reason: reason.trim(), other_branch_id: other })}
          />
        </div>
      ) : null}
    </div>
  );
}

// Spawn a new strategy-tagged branch, fresh or inheriting a parent's case state.
export function StrategySpawnForm({ invId, branchList }: { invId: string | null; branchList: readonly Branch[] }): JSX.Element {
  const spawn = useSpawnStrategyBranch(invId);
  const listId = useId();

  return (
    <SpawnBranchForm
      listId={listId}
      branchList={branchList}
      disabled={!invId}
      pending={spawn.isPending}
      onSpawn={(req, done) =>
        spawn.mutate(req, {
          onSuccess: (res) => {
            toast.success(`Spawned ${res.strategy_family} branch ${res.new_branch_id}`);
            done();
          },
          onError: (err) => toast.fail("Spawn strategy branch", err),
        })
      }
    />
  );
}
