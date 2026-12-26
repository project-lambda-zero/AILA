/** Scheduled-report kind catalog and typed option fields. Key/value fallback
 * editing uses the shared wizard controls directly. */

import type { JSX } from "react";

import type { ScheduledReportKind, ScheduledReportKindOption } from "../../../api/scheduledReports";
import { QueryState } from "../../ui";
import { css } from "../../css";
import { helpText, WizardFieldControl } from "../../wizards";
import type { WizardFieldIssue } from "../../wizards";
import type { FieldSpec } from "../FieldForm";

export function optionInitialValue(option: ScheduledReportKindOption): string | boolean {
  if (option.type === "boolean") return option.default === true;
  if (option.type === "select" && Array.isArray(option.options) && option.options.length > 0) {
    return typeof option.default === "string" ? option.default : option.options[0];
  }
  return typeof option.default === "string" ? option.default : "";
}

export function scheduledReportOptionId(key: string): string {
  return `scheduled-report-option-${key.replace(/[^A-Za-z0-9_-]/g, "-")}`;
}

export function KindCatalog({
  kinds,
  loading,
  error,
  selectedType,
  onPick,
  onRetry,
}: {
  kinds: ScheduledReportKind[];
  loading: boolean;
  error: string | null;
  selectedType: string;
  onPick: (reportType: string) => void;
  onRetry?: () => void;
}): JSX.Element {
  return (
    <div id="scheduled-report-kind-catalog" tabIndex={-1}>
      <QueryState
        loading={loading}
        error={error}
        empty={!loading && !error && kinds.length === 0}
        emptyTitle="No report kinds are registered"
        emptyText="Retry the catalog request or ask an administrator to register a report generator."
        onRetry={onRetry}
      >
      <div style={css("display:flex;flex-direction:column;gap:16px;")}>
        <p style={helpText}>Choose the server-side generator this schedule will run. You will configure its options on the next step.</p>
        <div style={css("display:grid;grid-template-columns:repeat(auto-fit,minmax(min(240px,100%),1fr));gap:12px;")}>
          {kinds.map((kind) => {
            const active = kind.report_type === selectedType;
            return (
              <button
                key={kind.report_type}
                type="button"
                aria-pressed={active}
                onClick={() => onPick(kind.report_type)}
                style={css(
                  `text-align:left;padding:12px;border:1px solid ${active ? "var(--accent)" : "var(--border-soft)"};background:${active ? "color-mix(in srgb,var(--accent) 10%,transparent)" : "var(--surface-sunk)"};border-radius:4px;cursor:pointer;min-height:44px;display:flex;flex-direction:column;gap:8px;font-family:var(--font-sans,system-ui,sans-serif);`,
                )}
              >
                <span style={css("font-size:14px;font-weight:600;color:var(--text-primary);")}>{kind.name}</span>
                <span style={css("font-size:12px;color:var(--text-muted);font-family:var(--font-mono);overflow-wrap:anywhere;")}>{kind.report_type}</span>
                <span style={css("font-size:14px;color:var(--text-muted);line-height:1.45;")}>{kind.description}</span>
              </button>
            );
          })}
        </div>
      </div>
      </QueryState>
    </div>
  );
}

export function TypedOptionsForm({
  schema,
  values,
  onChange,
  issues = [],
}: {
  schema: ScheduledReportKindOption[];
  values: Record<string, string | boolean>;
  onChange: (key: string, value: string | boolean) => void;
  issues?: WizardFieldIssue[];
}): JSX.Element {
  return (
    <div style={css("display:flex;flex-direction:column;gap:14px;")}>
      <p style={helpText}>Required options are marked. Values are stored in the report configuration without changing their types.</p>
      {schema.map((option) => {
        const id = scheduledReportOptionId(option.key);
        const field: FieldSpec = {
          name: option.key,
          label: option.label,
          type: option.type === "boolean" ? "checkbox" : option.type === "select" ? "select" : "text",
          required: option.required,
          options: option.type === "select" ? (option.options ?? []).map((value) => ({ value, label: value })) : undefined,
        };
        return (
          <WizardFieldControl
            key={option.key}
            id={id}
            field={field}
            value={values[option.key]}
            error={issues.find((issue) => issue.fieldId === id)?.reason}
            onChange={(value) => onChange(option.key, typeof value === "boolean" ? value : String(value ?? ""))}
          />
        );
      })}
    </div>
  );
}
