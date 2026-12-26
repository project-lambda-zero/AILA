/** The sandbox Settings & Policy tab: the platform isolation config rows
 * (limits, timeouts, guest binary paths) with inline editing. */

import { useMemo, useRef, useState } from "react";
import type { FormEvent, JSX } from "react";

import { useSandboxConfig, useUpdateSandboxConfig } from "../../../api/sandbox";
import { Panel, QueryState } from "../../ui";
import { RowTable } from "../data/RowTable";
import type { DataRow, PageColumn, SortState } from "../data/types";
import { apiErrMessage } from "./helpers";

const HIDDEN_KEYS: Record<string, true> = {
  sandbox_ssh_host: true,
  sandbox_ssh_user: true,
  sandbox_ssh_port: true,
  sandbox_system_id: true,
  sandbox_system_name: true,
};
const EMPTY_SELECTION = new Set<string>();
const NUMERIC_FIELDS = new Set<string>();
const COLUMNS: PageColumn[] = [
  { field: "key", label: "Setting", essential: true, minWidth: 240 },
  { field: "effective_value", label: "Effective value", minWidth: 220, render: (value) => <code>{String(value || "—")}</code> },
  { field: "effective_source", label: "Source", minWidth: 110 },
  { field: "default_value", label: "Default", minWidth: 160, render: (value) => <code>{String(value || "—")}</code> },
];

function sortedRows(rows: DataRow[], sort: SortState): DataRow[] {
  const direction = sort.direction === "ascending" ? 1 : -1;
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const av = a.row[sort.field];
      const bv = b.row[sort.field];
      const nullA = av == null || av === "";
      const nullB = bv == null || bv === "";
      if (nullA !== nullB) return nullA ? 1 : -1;
      const compared = String(av ?? "").localeCompare(String(bv ?? ""), undefined, { numeric: true });
      return compared === 0 ? a.index - b.index : compared * direction;
    })
    .map(({ row }) => row);
}

export function SandboxSettingsTab(): JSX.Element {
  const configQ = useSandboxConfig();
  const updateConfig = useUpdateSandboxConfig();
  const rows = useMemo(
    () => (configQ.data ?? []).filter((row) => !HIDDEN_KEYS[row.key]),
    [configQ.data],
  );
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [editVal, setEditVal] = useState("");
  const [sort, setSort] = useState<SortState>({ field: "key", direction: "ascending" });
  const tableRegionRef = useRef<HTMLDivElement>(null);
  const tableRows = useMemo<DataRow[]>(() => sortedRows(rows.map((row) => ({ ...row })), sort), [rows, sort]);
  const selectedRow = tableRows.find((row) => String(row["key"]) === selectedKey) ?? null;
  const selected = rows.find((row) => row.key === selectedKey) ?? null;

  const inspect = (row: DataRow | null): void => {
    if (!row) {
      setSelectedKey(null);
      return;
    }
    const key = String(row["key"]);
    setSelectedKey(key);
    setEditVal(String(row["effective_value"] ?? row["value"] ?? ""));
  };

  const closeEditor = (): void => {
    setSelectedKey(null);
    tableRegionRef.current?.focus();
  };

  const handleSave = async (event?: FormEvent): Promise<void> => {
    event?.preventDefault();
    if (!selected) return;
    try {
      await updateConfig.mutateAsync({
        key: selected.key,
        body: { value: editVal, value_type: selected.value_type },
      });
      closeEditor();
    } catch {
      // The mutation error is rendered beside the preserved input.
    }
  };

  const toggleSort = (field: string): void => {
    setSort((current) => ({
      field,
      direction: current.field === field && current.direction === "ascending" ? "descending" : "ascending",
    }));
  };

  return (
    <div className="sandbox-stack">
      <Panel
        className="sandbox-panel"
        title="Settings and policy"
        status={`${rows.length} settings`}
        padding="none"
        actions={<button type="button" className="sandbox-button" onClick={() => void configQ.refetch()}>Refresh</button>}
      >
        <QueryState
          loading={configQ.isLoading}
          error={configQ.isError ? configQ.error : null}
          empty={!configQ.isLoading && !configQ.isError && rows.length === 0}
          emptyTitle="No sandbox settings"
          emptyText="No editable platform isolation settings were returned."
          onRetry={() => void configQ.refetch()}
        >
          <RowTable
            rows={tableRows}
            columns={COLUMNS}
            numericFields={NUMERIC_FIELDS}
            idField="key"
            caption="Sandbox settings and policy"
            preferenceKey="sandbox-settings"
            sort={sort}
            onSort={toggleSort}
            orderNeedsRefresh={false}
            onReapplySort={() => setSort((current) => ({ ...current }))}
            regionRef={tableRegionRef}
            sel={selectedRow}
            setSel={inspect}
            selected={EMPTY_SELECTION}
            toggleRow={inspect}
            toggleAll={() => setSelectedKey(null)}
            bulkEnabled={false}
          />
        </QueryState>
      </Panel>

      {selected ? (
        <Panel
          className="sandbox-settings-editor"
          title="Edit setting"
          eyebrow={<code>{selected.key}</code>}
          actions={<button type="button" className="sandbox-button" onClick={closeEditor}>Close</button>}
        >
          <form className="sandbox-editor-form" onSubmit={(event) => void handleSave(event)}>
            <label className="sandbox-field">
              <span>Value</span>
              <input
                className="sandbox-input"
                type="text"
                value={selected.overridden_by_env ? selected.effective_value : editVal}
                onChange={(event) => setEditVal(event.target.value)}
                disabled={selected.overridden_by_env}
              />
            </label>
            <dl className="sandbox-detail-grid">
              <dt>Source</dt><dd>{selected.effective_source}</dd>
              <dt>Default value</dt><dd><code>{selected.default_value ?? "—"}</code></dd>
              <dt>Environment variable</dt><dd><code>{selected.env_key}</code></dd>
            </dl>
            {selected.overridden_by_env ? (
              <p className="sandbox-note">This value is controlled by the environment. Unset the environment variable before editing it here.</p>
            ) : null}
            {updateConfig.isError ? (
              <p className="sandbox-error" role="alert">{apiErrMessage(updateConfig.error)}. Your input is preserved.</p>
            ) : null}
            <div className="sandbox-actions">
              <button
                type="submit"
                className="sandbox-button sandbox-button--primary"
                disabled={updateConfig.isPending || selected.overridden_by_env || editVal === selected.effective_value}
                aria-label={`Save ${selected.key}`}
              >
                {updateConfig.isPending ? "Saving…" : "Save setting"}
              </button>
              <button type="button" className="sandbox-button" onClick={closeEditor}>Cancel</button>
            </div>
          </form>
        </Panel>
      ) : null}
    </div>
  );
}
