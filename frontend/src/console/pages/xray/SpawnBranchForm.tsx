import { useState, type JSX } from "react";

import type { Branch } from "../../../api/types";
import { css } from "../../css";
import { ActButton, PERSONA_VOICES, actionRow, branchLabel, fieldStyle, formLabel } from "./actions";

// POST body shared by the VR /strategy-branches and malware /branches/spawn
// routes (both StrategyBranchSpawn contracts).
export interface SpawnBranchFields {
  strategy_family: string;
  persona_voice: string | null;
  rationale: string;
  parent_branch_id: string | null;
}

// Spawn a new strategy-tagged branch, fresh or inheriting an active parent.
// `onSpawn` runs the module's mutation and calls `done` on success.
export function SpawnBranchForm({
  listId,
  branchList,
  disabled,
  pending,
  onSpawn,
}: {
  listId: string;
  branchList: readonly Branch[];
  disabled: boolean;
  pending: boolean;
  onSpawn: (req: SpawnBranchFields, done: () => void) => void;
}): JSX.Element {
  const [family, setFamily] = useState("");
  const [voice, setVoice] = useState("");
  const [parent, setParent] = useState("");
  const [rationale, setRationale] = useState("");
  const families = [...new Set(branchList.map((b) => b.strategy_family).filter((f): f is string => Boolean(f)))];
  const parents = branchList.filter((b) => b.status.toLowerCase() === "active");

  const submit = (): void =>
    onSpawn(
      { strategy_family: family.trim(), persona_voice: voice || null, rationale: rationale.trim(), parent_branch_id: parent || null },
      () => {
        setFamily("");
        setRationale("");
      },
    );

  return (
    <div style={css("display:flex;flex-direction:column;gap:8px;padding:12px;background:var(--surface-sunk);border-radius:3px;")}>
      <div style={css("font-size:14px;font-weight:600;color:var(--text-primary);")}>Spawn strategy branch</div>
      <div style={actionRow}>
        <label style={{ ...formLabel, flex: "1 1 200px", display: "flex", flexDirection: "column", gap: 4 }}>
          Strategy family
          <input value={family} onChange={(e) => setFamily(e.target.value)} list={listId} maxLength={128} placeholder="For example, variant hunt" style={{ ...fieldStyle, width: "100%", boxSizing: "border-box" }} />
        </label>
        <datalist id={listId}>
          {families.map((f) => <option key={f} value={f} />)}
        </datalist>
        <label style={{ ...formLabel, display: "flex", flexDirection: "column", gap: 4 }}>
          Persona
          <select value={voice} onChange={(e) => setVoice(e.target.value)} style={fieldStyle}>
            <option value="">No persona</option>
            {PERSONA_VOICES.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        </label>
        <label style={{ ...formLabel, display: "flex", flexDirection: "column", gap: 4 }}>
          Parent branch
          <select value={parent} onChange={(e) => setParent(e.target.value)} style={fieldStyle}>
            <option value="">Fresh start</option>
            {parents.map((b) => <option key={b.id} value={b.id}>Inherit {branchLabel(b)}</option>)}
          </select>
        </label>
      </div>
      <div style={actionRow}>
        <label style={{ ...formLabel, flex: "1 1 240px", display: "flex", flexDirection: "column", gap: 4 }}>
          Rationale (optional)
          <input value={rationale} onChange={(e) => setRationale(e.target.value)} maxLength={2048} style={{ ...fieldStyle, width: "100%", boxSizing: "border-box" }} />
        </label>
        <ActButton label="Spawn branch" pendingLabel="Spawning…" tone="accent" disabled={disabled || !family.trim()} pending={pending} onClick={submit} />
      </div>
    </div>
  );
}
