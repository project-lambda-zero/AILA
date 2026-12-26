import { useState, type JSX } from "react";

import { Field, FieldGroup, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { Branch } from "../../../api/types";
import { ActButton, PERSONA_VOICES, actionRow, branchLabel } from "./actions";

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
  const voiceItems = [{ value: "", label: "no persona" }, ...PERSONA_VOICES.map((value) => ({ value, label: value }))];
  const parentItems = [
    { value: "", label: "fresh start" },
    ...parents.map((b) => ({ value: b.id, label: `inherit ${branchLabel(b)}` })),
  ];

  const submit = (): void =>
    onSpawn(
      { strategy_family: family.trim(), persona_voice: voice || null, rationale: rationale.trim(), parent_branch_id: parent || null },
      () => {
        setFamily("");
        setRationale("");
      },
    );

  return (
    <FieldSet className="gap-2 rounded-md border border-dashed border-border px-3 py-2">
      <FieldLegend className="px-1 font-mono text-xs uppercase tracking-[0.12em] text-muted-foreground">spawn strategy branch</FieldLegend>
      <FieldGroup className="gap-2">
        <div style={actionRow}>
          <Field className="min-w-0 flex-[1_1_200px]">
            <Input value={family} onChange={(e) => setFamily(e.target.value)} list={listId} maxLength={128} placeholder="strategy family" aria-label="strategy family" className="h-8 min-h-8 w-full font-mono text-xs" />
          </Field>
          <datalist id={listId}>
            {families.map((f) => <option key={f} value={f} />)}
          </datalist>
          <Field className="w-auto min-w-36">
            <Select items={voiceItems} value={voice} onValueChange={(next) => setVoice(next ?? "")}>
              <SelectTrigger aria-label="spawn persona" size="sm" className="w-full font-mono text-xs">
                <SelectValue placeholder="no persona" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="">no persona</SelectItem>
                {PERSONA_VOICES.map((v) => <SelectItem key={v} value={v}>{v}</SelectItem>)}
              </SelectContent>
            </Select>
          </Field>
          <Field className="w-auto min-w-44">
            <Select items={parentItems} value={parent} onValueChange={(next) => setParent(next ?? "")}>
              <SelectTrigger aria-label="parent branch" size="sm" className="w-full font-mono text-xs">
                <SelectValue placeholder="fresh start" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="">fresh start</SelectItem>
                {parents.map((b) => <SelectItem key={b.id} value={b.id}>inherit {branchLabel(b)}</SelectItem>)}
              </SelectContent>
            </Select>
          </Field>
        </div>
        <div style={actionRow}>
          <Field className="min-w-0 flex-[1_1_240px]">
            <Input value={rationale} onChange={(e) => setRationale(e.target.value)} maxLength={2048} placeholder="rationale (optional)" aria-label="spawn rationale" className="h-8 min-h-8 w-full font-mono text-xs" />
          </Field>
          <ActButton label="spawn" pendingLabel="spawning…" tone="accent" disabled={disabled || !family.trim()} pending={pending} onClick={submit} />
        </div>
      </FieldGroup>
    </FieldSet>
  );
}
