/**
 * Cost page -- configs segment (req 47).
 *
 * Inline editors for the cost-family ConfigRegistry keys. Rows are grouped
 * into four families (budget ceilings, per-model pricing, per-task token cap,
 * estimate fallback). Env-overridden rows are read-only with a chip pointing
 * at the env key that owns the live value.
 */
import { useMemo, useState } from "react";
import type { ChangeEvent, JSX } from "react";

import { useCostConfig, useUpdateCostConfig } from "../../../api/cost";
import type { CostConfigRow } from "../../../api/cost";
import { Panel, QueryState } from "../../ui";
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
    title: "Budget ceilings",
    blurb:
      "Per-team monthly LLM spend ceiling (USD). The budget-alert path reads the same value.",
    match: (k) => k.startsWith("llm_monthly_budget_usd_"),
  },
  {
    id: "pricing",
    title: "Per-model pricing",
    blurb:
      "Cost per 1K prompt / completion tokens for each model.",
    match: (k) =>
      k.startsWith("llm_cost_per_1k_prompt_") ||
      k.startsWith("llm_cost_per_1k_completion_"),
  },
  {
    id: "tokencap",
    title: "Per-task token cap",
    blurb:
      "Max total tokens allowed per task type; the _default key is the fallback cap.",
    match: (k) => k.startsWith("llm_budget_max_total_tokens_"),
  },
  {
    id: "fallback",
    title: "Estimate fallback",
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
  const inputId = `cost-config-${row.key}`;
  const statusId = `${inputId}-status`;
  const sourceClass = row.effective_source === "db" ? "cost-chip cost-chip--ok" : "cost-chip";

  let control: JSX.Element;
  if (overridden) {
    control = <input id={inputId} className="cost-input" type="text" value={row.effective_value} readOnly disabled />;
  } else if (row.value_type === "bool") {
    control = (
      <select id={inputId} className="cost-select" value={draft} onChange={(event: ChangeEvent<HTMLSelectElement>) => onDraft(event.target.value)}>
        <option value="true">true</option>
        <option value="false">false</option>
      </select>
    );
  } else if (row.value_type === "int" || row.value_type === "float") {
    control = (
      <input
        id={inputId}
        className="cost-input"
        type="number"
        value={draft}
        step={row.value_type === "float" ? "any" : 1}
        aria-describedby={errorMsg || saved ? statusId : undefined}
        onChange={(event: ChangeEvent<HTMLInputElement>) => onDraft(event.target.value)}
      />
    );
  } else {
    control = (
      <input
        id={inputId}
        className="cost-input"
        type="text"
        value={draft}
        aria-describedby={errorMsg || saved ? statusId : undefined}
        onChange={(event: ChangeEvent<HTMLInputElement>) => onDraft(event.target.value)}
      />
    );
  }

  return (
    <div className="cost-config-row">
      <label className="cost-config-key" htmlFor={inputId}>{row.key}</label>
      {control}
      <div className="cost-inline-actions">
        <span className={sourceClass}>Source: {row.effective_source}</span>
        {overridden ? <span className="cost-chip cost-chip--warn">Environment override</span> : null}
      </div>
      <button
        type="button"
        className="cost-button cost-button--primary"
        onClick={onSave}
        disabled={!canSave}
        aria-label={`Save ${row.key}`}
      >
        {saving ? "Saving…" : "Save"}
      </button>
      {overridden ? (
        <div className="cost-config-meta">
          Live value comes from environment variable <code>{row.env_key}</code>. Unset it before editing this value here.
        </div>
      ) : null}
      {errorMsg ? (
        <div id={statusId} className="cost-config-status cost-error" role="alert">{errorMsg}</div>
      ) : saved && !dirty ? (
        <div id={statusId} className="cost-config-status cost-success" role="status">Saved.</div>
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

  return (
    <Panel className="cost-config-panel" title="Cost configuration">
      <QueryState
        loading={query.isLoading}
        error={query.error}
        onRetry={() => void query.refetch()}
      >
        <div className="cost-config-content">
          {FAMILIES.map((family) => {
            const items = grouped[family.id];
            return (
              <section key={family.id} className="cost-config-family" aria-labelledby={`cost-family-${family.id}`}>
                <header>
                  <h3 id={`cost-family-${family.id}`}>{family.title}</h3>
                  <p>{family.blurb}</p>
                </header>
                {items.length === 0 ? (
                  <p>No keys are currently configured in this family.</p>
                ) : (
                  items.map((row) => (
                    <ConfigRowEditor
                      key={row.key}
                      row={row}
                      draft={draftFor(row)}
                      onDraft={(value) => setDrafts((previous) => ({ ...previous, [row.key]: value }))}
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
      </QueryState>
    </Panel>
  );
}
