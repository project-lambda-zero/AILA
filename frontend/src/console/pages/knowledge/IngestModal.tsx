/** The knowledge "+ operator note" ingest modal: module/scope pickers, the
 * live write-namespace preview, and the create/result states. */

import { useState } from "react";
import type { ChangeEvent, FormEvent, JSX } from "react";

import { useIngestKnowledge } from "../../../api/knowledge";
import { useWorkspaces } from "../../../api/intake";
import { Dialog } from "../../ui";
import { errorMessage } from "./helpers";

const SCOPES = [
  { value: "workspace", label: "Workspace" },
  { value: "team", label: "Team" },
  { value: "global", label: "Global" },
  { value: "agent", label: "Agent" },
] as const;

export type IngestScope = (typeof SCOPES)[number]["value"];

/** Live preview of the write namespace the backend will resolve, so the
 *  operator sees exactly where the note lands before submitting. Mirrors
 *  `_resolve_operator_namespace` in the router. */
function previewNamespace(module: string, scope: IngestScope, scopeId: string): string {
  const id = scopeId.trim();
  if (scope === "agent") return id ? `agent:${id}` : "agent:<name>";
  if (scope === "global") return `${module}.operator_note.global`;
  return `${module}.operator_note.${scope}.${id || "<id>"}`;
}

export function IngestModal({ onClose }: { onClose: () => void }): JSX.Element {
  const [module, setModule] = useState<"vr" | "malware">("vr");
  const [scope, setScope] = useState<IngestScope>("workspace");
  const [scopeId, setScopeId] = useState("");
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");

  const ingest = useIngestKnowledge();
  const ws = useWorkspaces(module);

  const needsId = scope !== "global";
  const showWsSelect = scope === "workspace";
  const canSubmit =
    content.trim().length > 0 &&
    (!needsId || scopeId.trim().length > 0) &&
    !ingest.isPending;

  const submit = (e: FormEvent<HTMLFormElement>): void => {
    e.preventDefault();
    if (!canSubmit) return;
    ingest.mutate({
      module,
      scope,
      scope_id: needsId ? scopeId.trim() : undefined,
      title: title.trim() || undefined,
      content,
    });
  };

  const result = ingest.data;

  const formId = "knowledge-ingest-form";

  return (
    <Dialog
      title="Add operator note"
      onClose={onClose}
      wide
      footer={result ? (
        <>
          <button type="button" className="knowledge-button knowledge-button--primary" onClick={() => ingest.reset()}>Add another</button>
          <button type="button" className="knowledge-button" onClick={onClose}>Done</button>
        </>
      ) : (
        <>
          <button type="submit" form={formId} className="knowledge-button knowledge-button--primary" disabled={!canSubmit}>
            {ingest.isPending ? "Storing…" : "Store note"}
          </button>
          <button type="button" className="knowledge-button" onClick={onClose}>Cancel</button>
        </>
      )}
    >
      {result ? (
        <div className="knowledge-dialog-result" role="status">
          <strong>Note {result.operation}. Entry ID: {result.entry_id ?? "Unavailable"}.</strong>
          <div>Target namespace: <span className="knowledge-chip knowledge-chip--accent">{result.namespace}</span></div>
          <p>Agents in this scope will recall the note on their next turn.</p>
        </div>
      ) : (
        <form id={formId} onSubmit={submit} className="knowledge-dialog-form">
          <div className="knowledge-dialog-grid">
            <label className="knowledge-field">
              <span>Module</span>
              <select
                className="knowledge-select"
                value={module}
                disabled={scope === "agent"}
                onChange={(event: ChangeEvent<HTMLSelectElement>) => setModule(event.target.value === "malware" ? "malware" : "vr")}
              >
                <option value="vr">VR</option>
                <option value="malware">Malware</option>
              </select>
            </label>
            <label className="knowledge-field">
              <span>Scope</span>
              <select
                className="knowledge-select"
                value={scope}
                onChange={(event: ChangeEvent<HTMLSelectElement>) => {
                  // SAFETY: options are rendered from the IngestScope literal list.
                  setScope(event.target.value as IngestScope);
                  setScopeId("");
                }}
              >
                {SCOPES.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </label>
          </div>

          {needsId ? (
            <label className="knowledge-field">
              <span>{scope === "workspace" ? "Workspace" : scope === "team" ? "Team ID" : "Agent name"}</span>
              {showWsSelect ? (
                <select className="knowledge-select" value={scopeId} onChange={(event) => setScopeId(event.target.value)}>
                  <option value="">
                    {ws.isLoading ? "Loading workspaces…" : ws.isError ? "Workspaces unavailable" : "Select workspace…"}
                  </option>
                  {(ws.data ?? []).map((workspace) => (
                    <option key={workspace.id} value={workspace.id}>{workspace.name} ({workspace.id})</option>
                  ))}
                </select>
              ) : (
                <input
                  className="knowledge-input"
                  type="text"
                  value={scopeId}
                  onChange={(event) => setScopeId(event.target.value)}
                  placeholder={scope === "team" ? "Team ID" : "Agent name"}
                  autoComplete="off"
                />
              )}
            </label>
          ) : null}

          <label className="knowledge-field">
            <span>Title (optional)</span>
            <input className="knowledge-input" type="text" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={200} autoComplete="off" />
          </label>

          <label className="knowledge-field">
            <span>Content</span>
            <textarea
              className="knowledge-textarea"
              value={content}
              onChange={(event) => setContent(event.target.value)}
              placeholder="Knowledge the agents should recall in this scope…"
              rows={7}
            />
          </label>

          <div className="knowledge-field">
            <span>Target namespace</span>
            <output className="knowledge-chip">{previewNamespace(module, scope, scopeId)}</output>
          </div>

          {ingest.isError ? (
            <p className="knowledge-error" role="alert">
              {errorMessage(ingest.error)}
            </p>
          ) : null}
        </form>
      )}
    </Dialog>
  );
}
