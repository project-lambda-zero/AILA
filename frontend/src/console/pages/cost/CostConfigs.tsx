/**
 * Cost page -- configs segment (req 47).
 *
 * Inline editors for the cost-family ConfigRegistry keys. Rows are grouped
 * into four families (budget ceilings, per-model pricing, per-task token cap,
 * estimate fallback). Env-overridden rows are read-only with a chip pointing
 * at the env key that owns the live value.
 */
import { useMemo, useState } from "react";
import type { JSX } from "react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";

import { useCostConfig, useUpdateCostConfig } from "../../../api/cost";
import type { CostConfigRow } from "../../../api/cost";
import { apiErrMessage } from "./kit";

/* ------------------------------ family spec ------------------------------ */

interface FamilySpec {
  id: string;
  title: string;
  blurb: string;
  match: (key: string) => boolean;
}

const FAMILIES: FamilySpec[] = [
  {
    id: "budget",
    title: "budget ceilings",
    blurb:
      "Per-team monthly LLM spend ceiling (USD). The budget-alert path reads the same value.",
    match: (k) => k.startsWith("llm_monthly_budget_usd_"),
  },
  {
    id: "pricing",
    title: "per-model pricing",
    blurb:
      "Cost per 1K prompt / completion tokens for each model.",
    match: (k) =>
      k.startsWith("llm_cost_per_1k_prompt_") ||
      k.startsWith("llm_cost_per_1k_completion_"),
  },
  {
    id: "tokencap",
    title: "per-task token cap",
    blurb:
      "Max total tokens allowed per task type; the _default key is the fallback cap.",
    match: (k) => k.startsWith("llm_budget_max_total_tokens_"),
  },
  {
    id: "fallback",
    title: "estimate fallback",
    blurb:
      "Token count + price per 1K used for a pre-scan estimate when a team has no history.",
    match: (k) => k.startsWith("llm_cost_estimate_fallback_"),
  },
];

/* --------------------------------- row ----------------------------------- */

function ConfigRowEditor(props: {
  row: CostConfigRow;
  draft: string;
  onDraft: (v: string) => void;
  onSave: () => void;
  saving: boolean;
  saved: boolean;
  errorMsg: string | null;
}): JSX.Element {
  const { row, draft, onDraft, onSave, saving, saved, errorMsg } = props;
  const overridden = row.overridden_by_env;
  const dirty = draft !== row.effective_value;
  const canSave = dirty && !overridden && !saving;

  let control: JSX.Element;
  if (overridden) {
    control = <Input aria-label={`Value for ${row.key}`} value={row.effective_value} readOnly disabled />;
  } else if (row.value_type === "bool") {
    control = (
      <Select value={draft} onValueChange={(value) => onDraft(value ?? "")}>
        <SelectTrigger className="w-full min-w-0" aria-label={`Value for ${row.key}`}><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="true">true</SelectItem>
          <SelectItem value="false">false</SelectItem>
        </SelectContent>
      </Select>
    );
  } else if (row.value_type === "int" || row.value_type === "float") {
    control = (
      <Input
        aria-label={`Value for ${row.key}`}
        type="number"
        value={draft}
        step={row.value_type === "float" ? "any" : 1}
        onChange={(event) => onDraft(event.target.value)}
      />
    );
  } else {
    control = (
      <Input aria-label={`Value for ${row.key}`} value={draft} onChange={(event) => onDraft(event.target.value)} />
    );
  }

  return (
    <div className="grid min-w-0 grid-cols-1 items-center gap-3 border-b border-border py-2 @5xl:grid-cols-[minmax(240px,1.4fr)_minmax(160px,1fr)_auto_auto]">
      <div className="min-w-0 font-mono text-xs [overflow-wrap:anywhere]">{row.key}</div>
      {control}
      <div className="flex min-w-0 flex-wrap items-center gap-2 @5xl:contents">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={row.effective_source === "db" ? "secondary" : "outline"}>{row.effective_source}</Badge>
          {overridden ? <Badge variant="destructive">env override</Badge> : null}
        </div>
        <Button size="sm" className="pointer-coarse:min-h-11 pointer-coarse:min-w-11" onClick={onSave} disabled={!canSave}>{saving ? "saving…" : "save"}</Button>
      </div>
      {overridden ? (
        <p className="col-span-full min-w-0 pt-1 text-[13px] text-muted-foreground [overflow-wrap:anywhere]">
          Live value comes from env var <code className="whitespace-normal break-all [overflow-wrap:anywhere]">{row.env_key}</code>. Edits here will not take effect until it is unset.
        </p>
      ) : null}
      {errorMsg ? (
        <Alert variant="destructive" className="col-span-full min-w-0"><AlertDescription className="[overflow-wrap:anywhere]">{errorMsg}</AlertDescription></Alert>
      ) : saved && !dirty ? (
        <p className="col-span-full pt-1 text-[13px] text-primary" role="status">saved</p>
      ) : null}
    </div>
  );
}

/* ------------------------------- segment --------------------------------- */

export default function CostConfigs(): JSX.Element {
  const query = useCostConfig();
  const mut = useUpdateCostConfig();

  const rows = useMemo<CostConfigRow[]>(() => query.data ?? [], [query.data]);

  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [inFlightKey, setInFlightKey] = useState<string | null>(null);
  const [savedKeys, setSavedKeys] = useState<Record<string, true>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});

  const grouped = useMemo(() => {
    const out: Record<string, CostConfigRow[]> = {};
    for (const fam of FAMILIES) out[fam.id] = [];
    for (const row of rows) {
      const fam = FAMILIES.find((f) => f.match(row.key));
      if (fam) out[fam.id].push(row);
    }
    for (const fam of FAMILIES) {
      out[fam.id].sort((a, b) => a.key.localeCompare(b.key));
    }
    return out;
  }, [rows]);

  const draftFor = (row: CostConfigRow): string =>
    Object.prototype.hasOwnProperty.call(drafts, row.key)
      ? drafts[row.key]
      : row.effective_value;

  const handleSave = (row: CostConfigRow): void => {
    const value = draftFor(row);
    setInFlightKey(row.key);
    setErrors((prev) => {
      const next = { ...prev };
      delete next[row.key];
      return next;
    });
    setSavedKeys((prev) => {
      const next = { ...prev };
      delete next[row.key];
      return next;
    });
    mut.mutate(
      { key: row.key, value, value_type: row.value_type },
      {
        onSuccess: () => {
          setInFlightKey((k) => (k === row.key ? null : k));
          setDrafts((prev) => {
            const next = { ...prev };
            delete next[row.key];
            return next;
          });
          setSavedKeys((prev) => ({ ...prev, [row.key]: true }));
        },
        onError: (err) => {
          setInFlightKey((k) => (k === row.key ? null : k));
          setErrors((prev) => ({ ...prev, [row.key]: apiErrMessage(err) }));
        },
      },
    );
  };

  let body: JSX.Element;
  if (query.isLoading) {
    body = (
      <div className="flex items-center justify-center gap-2 p-5 text-muted-foreground" role="status">
        <Spinner aria-hidden="true" /> <span>loading config…</span>
      </div>
    );
  } else if (query.error) {
    body = <Alert variant="destructive"><AlertDescription>{apiErrMessage(query.error)}</AlertDescription></Alert>;
  } else {
    body = (
      <div className="flex min-w-0 flex-col gap-6 p-4">
        {FAMILIES.map((family) => {
          const items = grouped[family.id];
          return (
            <section key={family.id} className="@container flex min-w-0 flex-col gap-1">
              <header className="flex min-w-0 flex-col gap-1 border-b border-border pb-2">
                <h3 className="min-w-0 text-xs uppercase tracking-[0.14em] text-foreground [overflow-wrap:anywhere]">{family.title}</h3>
                <p className="min-w-0 text-[13px] leading-normal text-muted-foreground [overflow-wrap:anywhere]">{family.blurb}</p>
              </header>
              {items.length === 0 ? (
                <Empty>
                  <EmptyHeader><EmptyTitle>No keys currently configured in this family. {family.blurb}</EmptyTitle></EmptyHeader>
                </Empty>
              ) : (
                items.map((row) => (
                  <ConfigRowEditor
                    key={row.key}
                    row={row}
                    draft={draftFor(row)}
                    onDraft={(value) => setDrafts((current) => ({ ...current, [row.key]: value }))}
                    onSave={() => handleSave(row)}
                    saving={inFlightKey === row.key}
                    saved={Boolean(savedKeys[row.key])}
                    errorMsg={errors[row.key] ?? null}
                  />
                ))
              )}
            </section>
          );
        })}
      </div>
    );
  }

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-card">
      <header className="flex h-8 flex-none items-center gap-2 border-b border-border bg-muted/50 px-3 text-xs uppercase tracking-[0.14em] text-muted-foreground">
        <span className="size-2 rounded-sm bg-primary" />
        <span>cost configuration</span>
      </header>
      <div className="min-h-0 min-w-0 flex-1 overflow-auto">{body}</div>
    </section>
  );
}
