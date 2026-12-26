import { useState, type JSX, type KeyboardEvent } from "react";

import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const STEER_INTENTS = ["steering", "correction", "dismissal", "question", "outcome_selection", "branch_command"] as const;
const STEER_INTENT_ITEMS = STEER_INTENTS.map((value) => ({ value, label: value }));

// The operator message mutation (POST /vr/investigations/{id}/messages).
export interface SteerPost {
  mutate: (arg: { text: string; intent: string }, options: { onSuccess: () => void }) => void;
  isPending: boolean;
}

// Steering composer: context the engine sees verbatim on its next turn.
export function SteeringBar({ invId, post }: { invId: string | null; post: SteerPost }): JSX.Element {
  const [steer, setSteer] = useState("");
  const [steerIntent, setSteerIntent] = useState("steering");
  const doSteer = (): void => {
    const text = steer.trim();
    if (!text || !invId || post.isPending) return;
    post.mutate({ text, intent: steerIntent }, { onSuccess: () => setSteer("") });
  };
  const onSteerKey = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      doSteer();
    }
  };
  return (
    <div className="flex flex-none items-center gap-2 border-t border-border bg-muted/30 px-4 py-2">
      <span className="font-mono text-xs font-bold uppercase tracking-[0.12em] text-primary">steering</span>
      <Field className="min-w-0 flex-1">
        <Input aria-label="operator steering context" value={steer} onChange={(e) => setSteer(e.target.value)} onKeyDown={onSteerKey} placeholder="context the engine sees verbatim next turn" disabled={!invId} className="h-8 min-h-8 w-full border-transparent bg-transparent font-mono text-xs shadow-none" />
      </Field>
      <Field className="w-auto flex-none">
        <Select items={STEER_INTENT_ITEMS} value={steerIntent} onValueChange={(next) => { if (next !== null) setSteerIntent(next); }} disabled={!invId}>
          <SelectTrigger aria-label="operator intent" title="operator intent" size="sm" className="w-44 font-mono text-xs"><SelectValue /></SelectTrigger>
          <SelectContent>
            {STEER_INTENTS.map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}
          </SelectContent>
        </Select>
      </Field>
      <Button type="button" size="sm" data-tone="accent" onClick={doSteer} disabled={!invId || steer.trim().length === 0 || post.isPending} className="h-8 min-h-8 rounded-sm px-3 font-mono text-xs">send</Button>
    </div>
  );
}
