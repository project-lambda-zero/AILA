/** Automation action detail with a direct schedule action. */

import type { JSX } from "react";

import { Panel } from "../../ui";
import { css } from "../../css";
import { StructuredValue } from "../StructuredValue";

export function AutomationActionDetail({
  row,
  onSchedule,
}: {
  row: Record<string, unknown>;
  onSchedule: (actionId: string) => void;
}): JSX.Element {
  const actionId = String(row["action_id"] ?? "");
  const schema = row["param_schema"];
  const declaresArgs = schema !== null && typeof schema === "object";
  return (
    <Panel
      title={actionId || "Automation action"}
      eyebrow={String(row["module_id"] ?? "platform")}
      actions={(
        <button
          type="button"
          onClick={() => onSchedule(actionId)}
          disabled={actionId === ""}
          style={css("min-height:44px;padding:8px 14px;border:1px solid var(--accent);background:var(--accent);color:var(--text-on-accent);font-size:14px;cursor:pointer;")}
        >
          Schedule this action
        </button>
      )}
    >
      <div style={css("display:flex;flex-direction:column;gap:16px;min-width:0;")}>
        <p style={css("max-width:80ch;margin:0;font-size:16px;line-height:1.5;color:var(--text-primary);")}>{String(row["description"] ?? "No description")}</p>
        <section aria-labelledby="automation-action-schema">
          <h3 id="automation-action-schema" style={css("font-size:14px;")}>Argument schema</h3>
          {declaresArgs ? <StructuredValue value={schema} /> : <p style={css("font-size:14px;color:var(--text-muted);")}>No typed schema is declared. The scheduling wizard provides a key/value editor.</p>}
        </section>
      </div>
    </Panel>
  );
}
