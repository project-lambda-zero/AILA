/** The knowledge "+ operator note" ingest modal: module/scope pickers, the
 * live write-namespace preview, and the create/result states. */

import { useState } from "react";
import type { FormEvent, JSX } from "react";
import { X } from "lucide-react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useIngestKnowledge } from "../../../api/knowledge";
import { useWorkspaces } from "../../../api/intake";

const MODULES = [
  { value: "vr", label: "vr" },
  { value: "malware", label: "malware" },
] as const;

const SCOPES = [
  { value: "workspace", label: "workspace" },
  { value: "team", label: "team" },
  { value: "global", label: "global" },
  { value: "agent", label: "agent" },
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

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="flex max-h-[88vh] flex-col overflow-hidden sm:max-w-xl" showCloseButton={false}>
        <DialogHeader className="border-b border-border pb-3 pr-16">
          <DialogTitle>add operator note</DialogTitle>
          <DialogDescription>
            Store knowledge in the exact scope agents will retrieve on their next turn.
          </DialogDescription>
          <DialogClose render={<Button variant="ghost" size="sm" className="absolute right-3 top-3" />}>
            <X aria-hidden="true" /> close
          </DialogClose>
        </DialogHeader>

        {result ? (
          <div className="flex min-h-0 flex-col gap-4 overflow-y-auto py-1">
            <Alert role="status">
              <AlertDescription className="text-foreground">
                note {result.operation} — entry #{result.entry_id ?? "?"}
              </AlertDescription>
            </Alert>
            <Field>
              <FieldLabel>landed namespace</FieldLabel>
              <Badge variant="outline" className="h-auto max-w-full whitespace-normal break-all font-mono">
                {result.namespace}
              </Badge>
            </Field>
            <p className="text-sm text-muted-foreground">
              agents in this scope recall it on their next turn.
            </p>
            <DialogFooter className="mx-0 -mb-1 border-0 bg-transparent p-0 sm:justify-start">
              <Button onClick={() => ingest.reset()}>add another</Button>
              <Button variant="outline" onClick={onClose}>done</Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={submit} className="min-h-0 overflow-y-auto">
            <FieldGroup className="gap-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="knowledge-ingest-module">module</FieldLabel>
                  <Select
                    items={MODULES}
                    value={module}
                    disabled={scope === "agent"}
                    onValueChange={(value) => setModule(value === "malware" ? "malware" : "vr")}
                  >
                    <SelectTrigger id="knowledge-ingest-module" className="w-full" aria-label="module">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="vr">vr</SelectItem>
                      <SelectItem value="malware">malware</SelectItem>
                    </SelectContent>
                  </Select>
                </Field>
                <Field>
                  <FieldLabel htmlFor="knowledge-ingest-scope">scope</FieldLabel>
                  <Select
                    items={SCOPES}
                    value={scope}
                    onValueChange={(value) => {
                      setScope(value as IngestScope);
                      setScopeId("");
                    }}
                  >
                    <SelectTrigger id="knowledge-ingest-scope" className="w-full" aria-label="scope">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {SCOPES.map((item) => (
                        <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              </div>

              {needsId ? (
                <Field>
                  <FieldLabel htmlFor="knowledge-ingest-scope-id">
                    {scope === "workspace" ? "workspace" : scope === "team" ? "team id" : "agent name"}
                  </FieldLabel>
                  {showWsSelect ? (
                    <Select value={scopeId} onValueChange={(value) => setScopeId(value ?? "")}>
                      <SelectTrigger id="knowledge-ingest-scope-id" className="w-full" aria-label="workspace">
                        <SelectValue placeholder={
                          ws.isLoading ? "loading…" : ws.isError ? "workspaces unavailable" : "select workspace…"
                        } />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="">
                          {ws.isLoading ? "loading…" : ws.isError ? "workspaces unavailable" : "select workspace…"}
                        </SelectItem>
                        {(ws.data ?? []).map((workspace) => (
                          <SelectItem key={workspace.id} value={workspace.id}>
                            {workspace.name} ({workspace.id.slice(0, 8)})
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <Input
                      id="knowledge-ingest-scope-id"
                      value={scopeId}
                      onChange={(event) => setScopeId(event.target.value)}
                      placeholder={scope === "team" ? "team id" : "agent name"}
                      autoComplete="off"
                    />
                  )}
                </Field>
              ) : null}

              <Field>
                <FieldLabel htmlFor="knowledge-ingest-title">title (optional)</FieldLabel>
                <Input
                  id="knowledge-ingest-title"
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  maxLength={200}
                  autoComplete="off"
                />
              </Field>

              <Field>
                <FieldLabel htmlFor="knowledge-ingest-content">content</FieldLabel>
                <Textarea
                  id="knowledge-ingest-content"
                  value={content}
                  onChange={(event) => setContent(event.target.value)}
                  placeholder="knowledge the agents should recall in this scope…"
                  rows={7}
                  className="min-h-30 resize-y font-mono"
                />
              </Field>

              <Field>
                <FieldLabel>target namespace</FieldLabel>
                <Badge variant="secondary" className="h-auto max-w-full whitespace-normal break-all font-mono">
                  {previewNamespace(module, scope, scopeId)}
                </Badge>
              </Field>

              {ingest.isError ? (
                <Alert variant="destructive">
                  <AlertDescription>
                    {ingest.error instanceof Error ? ingest.error.message : "ingest failed"}
                  </AlertDescription>
                </Alert>
              ) : null}

              <DialogFooter className="mx-0 -mb-1 border-0 bg-transparent p-0 sm:justify-start">
                <Button type="submit" disabled={!canSubmit}>
                  {ingest.isPending ? "storing…" : "store note"}
                </Button>
                <Button type="button" variant="outline" onClick={onClose}>
                  cancel
                </Button>
              </DialogFooter>
            </FieldGroup>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
