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
import { createPortal } from "react-dom";

import { apiErrDetail } from "../../../api/parse";
import {
  useCreateVocabEntry,
  useDeleteVocabEntry,
  useTagVocabulary,
} from "../../../api/systems";
import { toast } from "../../toast";
import { useDialogFocus } from "../../useDialogFocus";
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
  const dialogRef = useDialogFocus<HTMLDivElement>({
    active: true,
    onEscape: requestClose,
    initialFocusRef: closeRef,
    escapeDisabled: busy,
  });

  return createPortal(
    <div className="systems-modal-scrim systems-modal-scrim--vocabulary" onClick={requestClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="tag vocabulary"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="systems-dialog systems-dialog--vocabulary"
      >
        <button
          ref={closeRef}
          type="button"
          onClick={requestClose}
          disabled={busy}
          aria-label="close"
          className="button-ghost systems-dialog__close"
        >
          {"\u2715"}
        </button>
        <div className="systems-wizard">
          <WizardShell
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
                  <div className="systems-state" role="status">loading {"\u2026"}</div>
                ) : vocabQ.isError ? (
                  <div className="systems-state systems-state--error" role="alert">
                    <span>could not load vocabulary {"\u2014"} {apiErrDetail(vocabQ.error)}</span>
                    <button type="button" className="button-ghost" disabled={vocabQ.isFetching} onClick={() => void vocabQ.refetch()}>
                      Retry vocabulary query
                    </button>
                  </div>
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
                      <button
                        type="button"
                        onClick={() => doRemove(v.tag_key)}
                        disabled={busy}
                        className="button-danger"
                      >
                        remove
                      </button>
                    )}
                  </div>
                ))}
              </div>
              {del.isError ? (
                <div className="systems-error" role="alert">
                  <span>remove failed {"\u2014"} {apiErrDetail(del.error)}</span>
                  <button
                    type="button"
                    className="button-ghost"
                    disabled={!del.variables || busy}
                    onClick={() => { if (del.variables) doRemove(del.variables); }}
                  >
                    Retry remove
                  </button>
                </div>
              ) : null}
            </div>

            <div className="systems-vocab__form">
              <h3 className="systems-vocab__title">new tag key</h3>
              <label className="systems-field">
                <span className="systems-field__label">tag key</span>
                <input
                  type="text"
                  value={tagKey}
                  onChange={(e) => setTagKey(e.target.value)}
                  placeholder="lowercase alphanumeric + underscore/hyphen"
                  className="systems-input"
                />
                <span className="systems-field__hint">pattern ^[a-z0-9_-]+$</span>
              </label>
              <label className="systems-field">
                <span className="systems-field__label">description</span>
                <textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  rows={2}
                  className="systems-input systems-textarea"
                />
              </label>
            </div>
          </WizardShell>
        </div>
      </div>
    </div>,
    document.body,
  );
}
