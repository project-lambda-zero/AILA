/**
 * TagVocabularyModal -- admin-managed asset-tag vocabulary editor, folded into
 * the Systems view (req 48). The vocabulary governs which tag keys an operator
 * may assign to a system (POST /tags/systems/{id} rejects any key absent here),
 * so managing it lives next to the systems it governs rather than as a
 * standalone admin page. All three endpoints require the admin role; render
 * this modal only for admins.
 *
 * The manager body renders inside the shared WizardShell as one step so it
 * carries the same guided chrome + invalid-field summary every other
 * chat-reachable wizard uses (chat-console-wizards.md AC1). The single step's
 * primary control adds a new tag key; the issues list enforces the tag_key
 * format rule before the add can fire.
 */
import { useRef, useState, type JSX } from "react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";

import { apiErrDetail } from "../../../api/parse";
import {
  useCreateVocabEntry,
  useDeleteVocabEntry,
  useTagVocabulary,
} from "../../../api/systems";
import { toast } from "../../toast";
import { WizardShell, type WizardFieldIssue } from "../../wizards";
import { StatusBadge } from "../badges";
import "./Systems.css";

const TAG_KEY_RE = /^[a-z0-9_-]+$/;

/** Validate the pending tag key. Empty or off-pattern keys block the add. */
function computeIssues(tagKey: string): WizardFieldIssue[] {
  const key = tagKey.trim();
  if (!key) return [{ label: "tag key", reason: "required" }];
  if (!TAG_KEY_RE.test(key)) return [{ label: "tag key", reason: "must match ^[a-z0-9_-]+$" }];
  return [];
}

interface Props {
  onClose: () => void;
}

export default function TagVocabularyModal(props: Props): JSX.Element {
  const vocabQ = useTagVocabulary(true);
  const create = useCreateVocabEntry();
  const del = useDeleteVocabEntry();
  const [tagKey, setTagKey] = useState<string>("");
  const [description, setDescription] = useState<string>("");

  const entries = vocabQ.data ?? [];
  const issues = computeIssues(tagKey);

  const doAdd = (): void => {
    if (issues.length > 0) return;
    create.mutate(
      { tag_key: tagKey.trim(), description: description.trim() },
      {
        onSuccess: (_entry, body) => {
          toast.success(`tag key ${body.tag_key} created`);
          setTagKey("");
          setDescription("");
        },
      },
    );
  };

  const busy = create.isPending || del.isPending;
  const doRemove = (key: string): void => {
    del.mutate(key, { onSuccess: () => toast.success(`tag key ${key} deleted`) });
  };
  const closeRef = useRef<HTMLButtonElement>(null);
  const requestClose = (): void => {
    if (!busy) props.onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) requestClose(); }} disablePointerDismissal={busy}>
      <DialogContent className="systems-dialog systems-dialog--vocabulary flex min-h-0 flex-col overflow-hidden max-h-[90vh] max-h-[90dvh] sm:max-w-3xl" showCloseButton={false} initialFocus={closeRef} aria-modal="true">
        <DialogHeader className="sr-only">
          <DialogTitle>tag vocabulary</DialogTitle>
          <DialogDescription>Manage the tag keys operators may assign to registered systems.</DialogDescription>
        </DialogHeader>
        <DialogClose ref={closeRef} disabled={busy} render={<Button variant="ghost" size="icon-sm" aria-label="close" className="systems-dialog__close" />}>
          <span aria-hidden="true">{"\u2715"}</span>
        </DialogClose>
        <div className="systems-wizard flex min-h-0 flex-1 flex-col overflow-hidden">
          <WizardShell
            className="min-w-0 flex-1"
            heading="tag vocabulary"
            steps={[{
              id: "vocab",
              title: "manage tag keys",
              purpose: "tag keys an operator may assign to a system; an unknown key is rejected at assignment time.",
            }]}
            current={0}
            issues={issues}
            onBack={requestClose}
            onNext={() => {}}
            onFinish={doAdd}
            finishLabel="add tag key"
            busy={busy}
            error={create.isError ? "server: " + apiErrDetail(create.error) : null}
            onRetry={create.isError && issues.length === 0 ? doAdd : undefined}
          >
            <div className="systems-vocab">
              <h3 className="systems-vocab__title">vocabulary {entries.length ? "(" + entries.length + ")" : ""}</h3>
              <div className="systems-vocab__list">
                {vocabQ.isLoading ? (
                  <div className="systems-state" role="status"><Spinner /> loading {"\u2026"}</div>
                ) : vocabQ.isError ? (
                  <Alert variant="destructive">
                    <AlertTitle>Could not load vocabulary</AlertTitle>
                    <AlertDescription>{apiErrDetail(vocabQ.error)}</AlertDescription>
                    <AlertAction>
                      <Button variant="ghost" size="sm" disabled={vocabQ.isFetching} onClick={() => void vocabQ.refetch()}>
                        Retry vocabulary query
                      </Button>
                    </AlertAction>
                  </Alert>
                ) : entries.length === 0 ? (
                  <div className="systems-state systems-state--empty">no tag keys yet {"\u2014"} add one below.</div>
                ) : entries.map((v) => (
                  <div key={v.id} className="systems-vocab__row">
                    <span className="systems-vocab__key">{v.tag_key}</span>
                    <span className={v.description ? "systems-vocab__description" : "systems-vocab__description systems-missing"}>
                      {v.description || "Not recorded"}
                    </span>
                    {v.is_system_default ? (
                      <StatusBadge value="default" tone="muted" />
                    ) : (
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        onClick={() => doRemove(v.tag_key)}
                        disabled={busy}
                      >
                        remove
                      </Button>
                    )}
                  </div>
                ))}
              </div>
              {del.isError ? (
                <Alert variant="destructive">
                  <AlertTitle>Remove failed</AlertTitle>
                  <AlertDescription>{apiErrDetail(del.error)}</AlertDescription>
                  <AlertAction>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={!del.variables || busy}
                      onClick={() => { if (del.variables) doRemove(del.variables); }}
                    >
                      Retry remove
                    </Button>
                  </AlertAction>
                </Alert>
              ) : null}
            </div>

            <div className="systems-vocab__form">
              <h3 className="systems-vocab__title">new tag key</h3>
              <Field>
                <FieldLabel htmlFor="vocabulary-tag-key">tag key</FieldLabel>
                <Input
                  id="vocabulary-tag-key"
                  type="text"
                  value={tagKey}
                  onChange={(e) => setTagKey(e.target.value)}
                  placeholder="lowercase alphanumeric + underscore/hyphen"
                  aria-describedby="vocabulary-tag-key-hint"
                />
                <FieldDescription id="vocabulary-tag-key-hint">pattern ^[a-z0-9_-]+$</FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="vocabulary-description">description</FieldLabel>
                <Textarea
                  id="vocabulary-description"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  rows={2}
                />
              </Field>
            </div>
          </WizardShell>
        </div>
      </DialogContent>
    </Dialog>
  );
}
