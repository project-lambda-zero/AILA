/** The sandbox Settings & Policy tab: the platform isolation config rows
 * (limits, timeouts, guest binary paths) with inline editing. */

import {
  Button,
  InlineLoading,
  InlineNotification,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from "@carbon/react";
import { useState } from "react";
import type { JSX } from "react";

import { useSandboxConfig, useUpdateSandboxConfig } from "../../../api/sandbox";
import type { SandboxConfigRow } from "../../../api/sandbox";
import { css } from "../../css";

export function SandboxSettingsTab(): JSX.Element {
  const configQ = useSandboxConfig();
  const updateConfig = useUpdateSandboxConfig();
  const rawRows: SandboxConfigRow[] = configQ.data ?? [];

  // Internal connection strings managed directly by the Systems Registry
  const hiddenKeys = new Set([
    "sandbox_ssh_host",
    "sandbox_ssh_user",
    "sandbox_ssh_port",
    "sandbox_system_id",
    "sandbox_system_name",
  ]);

  const rows = rawRows.filter((r) => !hiddenKeys.has(r.key));

  const [editKey, setEditKey] = useState<string | null>(null);
  const [editVal, setEditVal] = useState<string>("");

  const handleStartEdit = (row: SandboxConfigRow) => {
    setEditKey(row.key);
    setEditVal(row.effective_value ?? row.value ?? "");
  };

  const handleSave = async (row: SandboxConfigRow) => {
    try {
      await updateConfig.mutateAsync({
        key: row.key,
        body: { value: editVal, value_type: row.value_type },
      });
      setEditKey(null);
    } catch {
      // handled by mutation state
    }
  };

  return (
    <div style={css("flex:1;min-height:0;overflow:auto;padding:var(--space-4) var(--space-5);display:flex;flex-direction:column;gap:calc(var(--space-1) * 3.5);")}>
      <div style={css("font-family:var(--font-mono);font-size:13px;color:var(--text-muted);")}>
        Platform isolation limits, execution timeouts, and guest binary paths:
      </div>

      {configQ.isPending ? (
        <InlineLoading status="active" description="Loading sandbox settings…" />
      ) : configQ.isError ? (
        <div style={css("display:flex;flex-direction:column;align-items:flex-start;gap:var(--space-2);")}>
          <InlineNotification
            kind="error"
            role="alert"
            lowContrast
            hideCloseButton
            title="Could not load sandbox settings"
            subtitle={configQ.error instanceof Error ? configQ.error.message : "Request failed"}
          />
          <Button kind="ghost" size="sm" onClick={() => void configQ.refetch()}>Retry</Button>
        </div>
      ) : rows.length === 0 ? (
        <InlineNotification
          kind="info"
          lowContrast
          hideCloseButton
          title="No sandbox settings are available."
        />
      ) : (
        <TableContainer
          title="Sandbox settings"
          role="region"
          aria-label="Sandbox settings"
          tabIndex={0}
          style={{ maxWidth: "100%", minWidth: 0, overflowX: "auto" }}
        >
          <Table size="sm">
            <TableHead>
              <TableRow>
                <TableHeader scope="col">Setting key</TableHeader>
                <TableHeader scope="col">Effective value</TableHeader>
                <TableHeader scope="col">Source</TableHeader>
                <TableHeader scope="col" style={{ textAlign: "right" }}>Actions</TableHeader>
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.key}>
                  <TableCell>{r.key}</TableCell>
                  <TableCell>
                    {editKey === r.key ? (
                      <input
                        type="text"
                        aria-label={`Value for ${r.key}`}
                        value={editVal}
                        onChange={(e) => setEditVal(e.target.value)}
                        style={css("min-height:var(--control-h);background:var(--surface-sunk);border:1px solid var(--accent);color:var(--text-primary);font-size:13px;padding:calc(var(--space-1) * 0.75) calc(var(--space-1) * 1.5);border-radius:2px;width:100%;")}
                      />
                    ) : (
                      <span>{r.effective_value || r.value || "\u2014"}</span>
                    )}
                  </TableCell>
                  <TableCell>{r.effective_source}</TableCell>
                  <TableCell style={{ textAlign: "right" }}>
                    {editKey === r.key ? (
                      <div style={css("display:inline-flex;gap:var(--space-1);")}>
                        <Button size="sm" onClick={() => void handleSave(r)} disabled={updateConfig.isPending}>
                          {updateConfig.isPending ? "Saving…" : "Save"}
                        </Button>
                        <Button kind="ghost" size="sm" onClick={() => setEditKey(null)}>Cancel</Button>
                      </div>
                    ) : (
                      <Button kind="ghost" size="sm" onClick={() => handleStartEdit(r)}>Edit</Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}

      {updateConfig.isError ? (
        <InlineNotification
          kind="error"
          role="alert"
          lowContrast
          hideCloseButton
          title="Could not save the sandbox setting"
          subtitle={updateConfig.error instanceof Error ? updateConfig.error.message : "Request failed"}
        />
      ) : null}
    </div>
  );
}
