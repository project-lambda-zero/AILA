/** The sandbox Settings & Policy tab: the platform isolation config rows
 * (limits, timeouts, guest binary paths) with inline editing. */

import { useEffect, useRef, useState } from "react";
import type { JSX } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useSandboxConfig, useUpdateSandboxConfig } from "../../../api/sandbox";
import type { SandboxConfigRow } from "../../../api/sandbox";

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
  const inputRefs = useRef(new Map<string, HTMLInputElement>());
  const editButtonRefs = useRef(new Map<string, HTMLButtonElement>());
  const restoreFocusKey = useRef<string | null>(null);

  useEffect(() => {
    if (editKey !== null) {
      const input = inputRefs.current.get(editKey);
      input?.focus();
      input?.select();
      return;
    }
    const key = restoreFocusKey.current;
    if (key) {
      restoreFocusKey.current = null;
      editButtonRefs.current.get(key)?.focus();
    }
  }, [editKey]);

  const finishEditing = (key: string): void => {
    restoreFocusKey.current = key;
    setEditKey(null);
  };

  const handleStartEdit = (row: SandboxConfigRow) => {
    restoreFocusKey.current = null;
    setEditKey(row.key);
    setEditVal(row.effective_value ?? row.value ?? "");
  };

  const handleSave = async (row: SandboxConfigRow) => {
    try {
      await updateConfig.mutateAsync({
        key: row.key,
        body: { value: editVal, value_type: row.value_type },
      });
      restoreFocusKey.current = row.key;
      setEditKey(null);
    } catch {
      // handled by mutation state
    }
  };

  return (
    <section className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-auto p-5">
      <p className="text-[13px] text-muted-foreground">
        Platform isolation limits, execution timeouts, and guest binary paths:
      </p>

      {configQ.isPending ? (
        <div className="flex items-center gap-2 text-muted-foreground" role="status">
          <Spinner aria-hidden="true" /> <span>Loading sandbox settings…</span>
        </div>
      ) : configQ.isError ? (
        <div className="flex flex-col items-start gap-2">
          <Alert variant="destructive">
            <AlertTitle>Could not load sandbox settings</AlertTitle>
            <AlertDescription>{configQ.error instanceof Error ? configQ.error.message : "Request failed"}</AlertDescription>
          </Alert>
          <Button variant="outline" size="sm" onClick={() => void configQ.refetch()}>Retry</Button>
        </div>
      ) : rows.length === 0 ? (
        <Empty><EmptyHeader><EmptyTitle>No sandbox settings are available.</EmptyTitle></EmptyHeader></Empty>
      ) : (
        <div role="region" aria-label="Sandbox settings" tabIndex={0} className="max-w-full min-w-0 overflow-x-auto rounded-md border border-border">
          <Table aria-label="Sandbox settings">
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Setting key</TableHead>
                <TableHead scope="col">Effective value</TableHead>
                <TableHead scope="col">Source</TableHead>
                <TableHead scope="col" className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.key}>
                  <TableCell>{row.key}</TableCell>
                  <TableCell>
                    {editKey === row.key ? (
                      <Input
                        ref={(element) => {
                          if (element) inputRefs.current.set(row.key, element);
                          else inputRefs.current.delete(row.key);
                        }}
                        aria-label={`Value for ${row.key}`}
                        value={editVal}
                        onChange={(event) => setEditVal(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Escape") {
                            event.preventDefault();
                            finishEditing(row.key);
                          }
                        }}
                      />
                    ) : (
                      <span>{row.effective_value || row.value || "—"}</span>
                    )}
                  </TableCell>
                  <TableCell>{row.effective_source}</TableCell>
                  <TableCell className="text-right">
                    {editKey === row.key ? (
                      <ButtonGroup>
                        <Button size="sm" aria-label={`Save ${row.key}`} onClick={() => void handleSave(row)} disabled={updateConfig.isPending}>
                          {updateConfig.isPending ? "Saving…" : "Save"}
                        </Button>
                        <Button variant="outline" size="sm" aria-label={`Cancel editing ${row.key}`} onClick={() => finishEditing(row.key)}>
                          Cancel
                        </Button>
                      </ButtonGroup>
                    ) : (
                      <Button
                        ref={(element) => {
                          if (element) editButtonRefs.current.set(row.key, element);
                          else editButtonRefs.current.delete(row.key);
                        }}
                        variant="outline"
                        size="sm"
                        aria-label={`Edit ${row.key}`}
                        onClick={() => handleStartEdit(row)}
                      >Edit</Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {updateConfig.isError ? (
        <Alert variant="destructive">
          <AlertTitle>Could not save the sandbox setting</AlertTitle>
          <AlertDescription>{updateConfig.error instanceof Error ? updateConfig.error.message : "Request failed"}</AlertDescription>
        </Alert>
      ) : null}
    </section>
  );
}
