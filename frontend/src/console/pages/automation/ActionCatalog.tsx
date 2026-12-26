/** Live action registry catalog for the automation wizard. */

import { useMemo } from "react";
import type { JSX } from "react";

import type { AutomationActionInfo } from "../../../api/automation";
import { QueryState } from "../../ui";
import { css } from "../../css";
import { helpText } from "../../wizards";

export function ActionCatalog({
  actions,
  loading,
  error,
  selectedId,
  onPick,
  onRetry,
}: {
  actions: AutomationActionInfo[];
  loading: boolean;
  error: string | null;
  selectedId: string;
  onPick: (id: string) => void;
  onRetry?: () => void;
}): JSX.Element {
  const grouped = useMemo(() => {
    const buckets: Record<string, AutomationActionInfo[]> = {};
    for (const action of actions) {
      const key = action.module_id || "platform";
      if (!buckets[key]) buckets[key] = [];
      buckets[key].push(action);
    }
    return Object.entries(buckets).sort(([left], [right]) => left.localeCompare(right));
  }, [actions]);

  return (
    <div id="automation-action-catalog" tabIndex={-1}>
      <QueryState
        loading={loading}
        error={error}
        empty={!loading && !error && actions.length === 0}
        emptyTitle="No actions are registered"
        emptyText="There is nothing to schedule yet. Retry the catalog request or ask an administrator to register an action."
        onRetry={onRetry}
      >
        <div style={css("display:flex;flex-direction:column;gap:16px;")}>
          <p style={helpText}>Choose a live platform operation. Its description and argument schema come from the AutomationRegistry.</p>
          {grouped.map(([module, rows]) => (
            <section key={module} aria-label={`${module} actions`} style={css("display:flex;flex-direction:column;gap:8px;")}>
              <h4 style={css("margin:0;font-size:14px;color:var(--text-primary);")}>{module}</h4>
              <div style={css("display:grid;grid-template-columns:repeat(auto-fit,minmax(min(240px,100%),1fr));gap:12px;")}>
                {rows.map((action) => {
                  const active = action.action_id === selectedId;
                  return (
                    <button
                      key={action.action_id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onPick(action.action_id)}
                      style={css(
                        `text-align:left;padding:12px;border:1px solid ${active ? "var(--accent)" : "var(--border-soft)"};background:${active ? "color-mix(in srgb,var(--accent) 10%,transparent)" : "var(--surface-sunk)"};border-radius:4px;cursor:pointer;display:flex;flex-direction:column;gap:8px;min-height:44px;font-family:var(--font-sans,system-ui,sans-serif);`,
                      )}
                    >
                      <span style={css("font-size:14px;font-weight:600;color:var(--text-primary);overflow-wrap:anywhere;")}>{action.action_id}</span>
                      <span style={css("font-size:14px;color:var(--text-muted);line-height:1.45;")}>{action.description}</span>
                    </button>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      </QueryState>
    </div>
  );
}
