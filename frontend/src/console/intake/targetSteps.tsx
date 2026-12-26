/** Step bodies for VR and malware target intake. */

import type { JSX } from "react";

import type { TargetRow } from "../../api/intake";
import { css } from "../css";
import {
  FieldError,
  FieldHelp,
  WizardSummaryList,
  fieldCol,
  helpText,
  inputStyle,
  inputStyleRaw,
  labelStyle,
  selectStyle,
} from "../wizards";
import type { WizardFieldIssue, WizardSummaryItem } from "../wizards";
import type { GenericCfg } from "./config";

export interface TargetStepsProps {
  cfg: GenericCfg;
  step: number;
  kind: string | null;
  kd: GenericCfg["kinds"][number] | null;
  hasInv: boolean;
  invKind: string;
  setInvKind: (kind: string) => void;
  auto: boolean;
  setAuto: (update: (value: boolean) => boolean) => void;
  budget: number;
  setBudget: (value: number) => void;
  question: string;
  setQuestion: (value: string) => void;
  targetId: string | null;
  targetName: string;
  targetLine: string;
  workspaceFilter: string;
  setWorkspaceFilter: (id: string) => void;
  workspaceRows: Array<{ id: string; name: string }>;
  targetsState: { isLoading: boolean; isError: boolean; matches: TargetRow[] };
  onRetryTargets: () => void;
  onPickKind: (kind: string) => void;
  onPickTarget: (target: TargetRow) => void;
  onRequestUpload?: () => void;
  issues: WizardFieldIssue[];
  stage: number;
}

const choiceButton = (active: boolean): string =>
  `min-height:44px;padding:10px 12px;text-align:left;font-family:var(--font-sans,system-ui,sans-serif);font-size:14px;color:var(--text-primary);background:${active ? "color-mix(in srgb,var(--accent) 12%,transparent)" : "var(--surface-card)"};border:1px solid ${active ? "var(--accent)" : "var(--border-soft)"};border-radius:4px;cursor:pointer;`;

export function TargetSteps(props: TargetStepsProps): JSX.Element {
  const {
    cfg, step, kd, hasInv, invKind, setInvKind, auto, setAuto, budget, setBudget,
    question, setQuestion, targetId, targetName, targetLine, workspaceFilter,
    setWorkspaceFilter, workspaceRows, targetsState, onRetryTargets, onPickKind,
    onPickTarget, onRequestUpload, issues, stage,
  } = props;

  if (step === 0) {
    return (
      <div id="target-kind-picker" tabIndex={-1} style={css("display:flex;flex-direction:column;gap:16px;")}>
        {cfg.groups.map((group) => {
          const items = cfg.kinds.filter((kind) => kind.g === group[0]);
          return (
            <section key={group[0]} aria-label={group[1]}>
              <h4 style={css("margin:0 0 8px;font-size:14px;color:var(--text-primary);text-transform:none;")}>{group[1]}</h4>
              <div style={css("display:grid;grid-template-columns:repeat(auto-fit,minmax(min(150px,100%),1fr));gap:8px;")}>
                {items.map((kind) => (
                  <button key={kind.k} type="button" aria-pressed={kd?.k === kind.k} onClick={() => onPickKind(kind.k)} style={css(choiceButton(kd?.k === kind.k))}>
                    {kind.l}
                  </button>
                ))}
              </div>
            </section>
          );
        })}
      </div>
    );
  }

  if (step === 1 && kd !== null) {
    return (
      <div id="target-picker" tabIndex={-1} style={css("display:flex;flex-direction:column;gap:12px;")}>
        <div style={css("display:flex;align-items:end;gap:12px;flex-wrap:wrap;")}>
          {workspaceRows.length > 0 ? (
            <div style={{ ...fieldCol, flex: "1 1 220px" }}>
              <label htmlFor="target-workspace-filter" style={labelStyle}>Workspace filter</label>
              <select id="target-workspace-filter" value={workspaceFilter} onChange={(event) => setWorkspaceFilter(event.target.value)} style={selectStyle}>
                <option value="">All workspaces</option>
                {workspaceRows.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
              </select>
            </div>
          ) : null}
          {onRequestUpload ? (
            <button type="button" onClick={onRequestUpload} style={css(choiceButton(false))}>Upload a new target</button>
          ) : null}
        </div>
        {targetsState.isLoading ? <p role="status" style={helpText}>Loading targets…</p> : null}
        {targetsState.isError ? (
          <div role="alert" style={css("display:flex;flex-direction:column;align-items:flex-start;gap:8px;padding:12px;border:1px solid var(--status-warn);font-size:14px;")}>
            <span>Could not load the registered targets. Your earlier kind selection is preserved.</span>
            <button type="button" onClick={onRetryTargets} style={css(choiceButton(false))}>Retry loading targets</button>
          </div>
        ) : null}
        {!targetsState.isLoading && !targetsState.isError && targetsState.matches.length === 0 ? (
          <p style={css("padding:16px;font-size:14px;color:var(--text-muted);line-height:1.5;")}>
            No {kd.l} targets are registered{workspaceFilter ? " in this workspace" : ""}. {onRequestUpload ? "Choose Upload a new target to create one." : ""}
          </p>
        ) : null}
        <div style={css("display:flex;flex-direction:column;gap:8px;")}>
          {targetsState.matches.map((target) => {
            const selected = target.id === targetId;
            return (
              <button key={target.id} type="button" aria-pressed={selected} onClick={() => onPickTarget(target)} style={css(`${choiceButton(selected)}display:flex;align-items:center;gap:12px;`)}>
                <span style={css("flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;")}>
                  <span style={css("color:inherit;overflow-wrap:anywhere;")}>{target.display_name}</span>
                  <span>
                    <span style={css("font-size:12px;color:var(--text-muted);")}>{target.workspace_name ?? target.workspace_id ?? ""}</span>
                    {target.analysis_state ? <span style={css("font-size:14px;color:var(--text-muted);")}>{` · ${target.analysis_state}`}</span> : null}
                  </span>
                </span>
                <span style={css("font-size:12px;color:var(--text-muted);")}>{target.kind}</span>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  if (step === 2) {
    const questionIssue = issues.find((issue) => issue.fieldId === "target-question")?.reason;
    return (
      <div style={css("display:flex;flex-direction:column;gap:16px;")}>
        <div style={fieldCol}>
          <label htmlFor="target-question" style={labelStyle}>Initial question</label>
          <textarea
            id="target-question"
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            placeholder="What should AILA find? For example, memory-safety bugs reachable before authentication."
            rows={4}
            aria-invalid={Boolean(questionIssue)}
            aria-describedby={questionIssue ? "target-question-error" : undefined}
            style={css(`${inputStyleRaw}min-height:96px;resize:vertical;`)}
          />
          <FieldError fieldId="target-question" message={questionIssue} />
        </div>
        {hasInv ? (
          <fieldset style={css("margin:0;padding:0;border:0;")}>
            <legend style={labelStyle}>Investigation kind</legend>
            <div style={css("display:flex;flex-wrap:wrap;gap:8px;margin-top:8px;")}>
              {cfg.invKinds.map((kind) => (
                <button key={kind} type="button" aria-pressed={kind === invKind} onClick={() => setInvKind(kind)} style={css(choiceButton(kind === invKind))}>
                  {kind.replace(/_/g, " ")}
                </button>
              ))}
            </div>
          </fieldset>
        ) : null}
        <div style={css("display:flex;align-items:center;gap:12px;flex-wrap:wrap;")}>
          <button type="button" aria-pressed={auto} onClick={() => setAuto((value) => !value)} style={css(choiceButton(auto))}>
            Auto-pilot: {auto ? "on" : "off"}
          </button>
          <FieldHelp label="About auto-pilot" text="Auto-pilot lets AILA plan and run turns without asking for confirmation each step. Turn it off to approve every turn manually." />
          <div style={{ ...fieldCol, flex: "1 1 180px" }}>
            <label htmlFor="target-budget" style={labelStyle}>Budget (USD)</label>
            <input
              id="target-budget"
              type="number"
              min={0}
              step={1}
              value={String(budget)}
              onChange={(event) => {
                const value = Number(event.target.value);
                setBudget(Number.isFinite(value) ? value : 0);
              }}
              style={inputStyle}
            />
          </div>
          <FieldHelp label="About the investigation budget" text="This is a hard ceiling for LLM spend on this investigation in USD. The default is 50." />
        </div>
      </div>
    );
  }

  if (step === 3) {
    const items: WizardSummaryItem[] = [
      { label: "Target kind", value: kd?.l ?? "—" },
      { label: "Target", value: targetLine },
      { label: "Initial question", value: question },
      { label: "Investigation kind", value: hasInv ? invKind.replace(/_/g, " ") : "Default" },
      { label: "Auto-pilot", value: auto ? "On" : "Off" },
      { label: "Budget", value: `$${budget.toFixed(2)} USD` },
    ];
    return (
      <div style={css("display:flex;flex-direction:column;gap:16px;")}>
        <p style={helpText}>Launching creates the investigation with these exact values. Use Back to change any choice.</p>
        <WizardSummaryList title="Investigation review" items={items} />
      </div>
    );
  }

  return (
    <div style={css("display:flex;flex-direction:column;gap:10px;")}>
      <p role="status" style={css("margin:0 0 4px;font-size:14px;color:var(--text-muted);")}>
        Creating investigation for {targetName || kd?.l || "the selected target"}. Keep this window open while the backend prepares it.
      </p>
      {cfg.stages.map((stageDef, index) => {
        const done = stage > index;
        const running = stage === index;
        const state = done ? "Done" : running ? "Running" : "Pending";
        return (
          <div key={stageDef[0]} style={css("display:flex;align-items:center;gap:12px;padding:12px;border:1px solid var(--border-soft);background:var(--surface-sunk);border-radius:4px;")}>
            <span aria-hidden="true" style={css(`width:10px;height:10px;flex:0 0 auto;border-radius:50%;background:${done ? "var(--status-ok)" : running ? "var(--accent)" : "var(--text-faint)"};`)} />
            <span style={css("display:flex;flex-direction:column;flex:1;min-width:0;gap:4px;")}>
              <span style={css("font-size:14px;color:var(--text-primary);")}>{stageDef[0].replace(/_/g, " ")}</span>
              <span style={css("font-size:12px;color:var(--text-muted);")}>{stageDef[1]}</span>
            </span>
            <span style={css("font-size:14px;color:var(--text-muted);")}>{state}</span>
          </div>
        );
      })}
    </div>
  );
}
