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

import { apiErrDetail } from "../../../api/parse";
import {
  useCreateVocabEntry,
  useDeleteVocabEntry,
  useTagVocabulary,
} from "../../../api/systems";
import { Dialog, QueryState } from "../../ui";
import { WizardShell, type WizardFieldIssue } from "../../wizards";
import "../vulnerability/styles.css";

const TAG_KEY_RE = /^[a-z0-9_-]+$/;

/** Validate the pending tag key. Empty or off-pattern keys block the add. */
function computeIssues(tagKey: string): WizardFieldIssue[] {
  const key = tagKey.trim();
  if (!key) return [{ label: "Tag key", reason: "Enter a tag key.", fieldId: "vocabulary-tag-key" }];
  if (!TAG_KEY_RE.test(key)) {
    return [{ label: "Tag key", reason: "Use only lowercase letters, numbers, underscores, and hyphens.", fieldId: "vocabulary-tag-key" }];
  }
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
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const removeRefs = useRef(new Map<string, HTMLButtonElement>());

  const entries = vocabQ.data ?? [];
  const issues = computeIssues(tagKey);

  const doAdd = (): void => {
    if (issues.length > 0) return;
    create.mutate(
      { tag_key: tagKey.trim(), description: description.trim() },
      {
        onSuccess: () => {
          setTagKey("");
          setDescription("");
        },
      },
    );
  };

  return (
    <Dialog title="Tag vocabulary" onClose={props.onClose} wide>
      <WizardShell
        steps={[{
          id: "vocab",
          title: "Manage tag keys",
          purpose: "Manage the keys operators may assign to systems. Unknown keys are rejected at assignment time.",
        }]}
        current={0}
        issues={issues}
        onBack={props.onClose}
        onNext={doAdd}
        onFinish={doAdd}
        finishLabel="Add tag key"
        busy={create.isPending}
        error={create.isError ? apiErrDetail(create.error) : null}
        onRetry={create.isError ? doAdd : undefined}
        retryLabel="Retry add"
      >
        <section className="vuln-stack" aria-labelledby="vocabulary-list-heading">
          <h3 id="vocabulary-list-heading" className="vuln-field-label" style={{ margin: 0 }}>
            Vocabulary{entries.length ? ` (${entries.length})` : ""}
          </h3>
          {vocabQ.isError && vocabQ.data !== undefined ? (
            <QueryState error={vocabQ.error} onRetry={() => void vocabQ.refetch()} />
          ) : null}
          <QueryState
            loading={vocabQ.isLoading}
            error={vocabQ.isError && vocabQ.data === undefined ? vocabQ.error : null}
            empty={!vocabQ.isError && entries.length === 0}
            emptyTitle="No tag keys yet"
            emptyText="Add a key below to make it available for assignment to systems."
            onRetry={() => void vocabQ.refetch()}
          >
            <ul className="vuln-event-list" aria-label="Tag vocabulary entries">
              {entries.map((entry) => {
                const isPendingDelete = pendingDelete === entry.tag_key;
                const deleteHelpId = `vocabulary-delete-${entry.id}`;
                return (
                  <li key={entry.id} className="vuln-tag-row">
                    <div className="vuln-code">{entry.tag_key}</div>
                    <p className="vuln-prose" style={{ margin: 0 }}>{entry.description || "No description provided."}</p>
                    {entry.is_system_default ? (
                      <span className="vuln-chip">System default</span>
                    ) : isPendingDelete ? (
                      <div className="vuln-actions">
                        <button
                          type="button"
                          className="vuln-btn vuln-btn--danger"
                          aria-label={`Confirm removal of ${entry.tag_key} from the vocabulary`}
                          aria-describedby={deleteHelpId}
                          onClick={() => del.mutate(entry.tag_key, {
                            onSuccess: () => {
                              setPendingDelete((current) => current === entry.tag_key ? null : current);
                              requestAnimationFrame(() => document.getElementById("vocabulary-tag-key")?.focus());
                            },
                          })}
                          disabled={del.isPending}
                        >
                          {del.isPending ? "Removing…" : "Confirm removal"}
                        </button>
                        <button
                          type="button"
                          className="vuln-btn"
                          onClick={() => {
                            setPendingDelete(null);
                            requestAnimationFrame(() => removeRefs.current.get(entry.tag_key)?.focus());
                          }}
                          disabled={del.isPending}
                          autoFocus
                        >
                          Keep key
                        </button>
                      </div>
                    ) : (
                      <button
                        ref={(element) => {
                          if (element) removeRefs.current.set(entry.tag_key, element);
                          else removeRefs.current.delete(entry.tag_key);
                        }}
                        type="button"
                        className="vuln-btn vuln-btn--danger"
                        aria-label={`Remove ${entry.tag_key} from the vocabulary`}
                        onClick={() => { del.reset(); setPendingDelete(entry.tag_key); }}
                        disabled={del.isPending}
                      >
                        Remove
                      </button>
                    )}
                    {isPendingDelete ? (
                      <div style={{ gridColumn: "1 / -1" }}>
                        <p id={deleteHelpId} className="vuln-error" style={{ margin: 0 }}>
                          Remove {entry.tag_key}? New assignments using this key will be rejected until the key is added again.
                        </p>
                        {del.isError ? (
                          <p className="vuln-error" role="alert">
                            Remove failed: {apiErrDetail(del.error)} The key remains in the vocabulary; retry when ready.
                          </p>
                        ) : null}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </QueryState>
        </section>

        <section className="vuln-stack" aria-labelledby="new-vocabulary-key-heading">
          <h3 id="new-vocabulary-key-heading" className="vuln-field-label" style={{ margin: 0 }}>New tag key</h3>
          <div className="vuln-form-grid">
            <div className="vuln-field">
              <label className="vuln-field-label" htmlFor="vocabulary-tag-key">Tag key (required)</label>
              <input
                id="vocabulary-tag-key"
                className="vuln-input vuln-input--code"
                type="text"
                value={tagKey}
                onChange={(event) => setTagKey(event.target.value)}
                placeholder="For example, production-eu"
                required
                aria-invalid={issues.length > 0}
                aria-describedby={`vocabulary-tag-key-help${issues.length ? " vocabulary-tag-key-error" : ""}`}
                data-dialog-initial-focus
              />
              <span id="vocabulary-tag-key-help" className="vuln-help">
                Use lowercase letters, numbers, underscores, and hyphens. Matching pattern: ^[a-z0-9_-]+$.
              </span>
              {issues[0] ? <span id="vocabulary-tag-key-error" className="vuln-error">{issues[0].reason}</span> : null}
            </div>
            <div className="vuln-field">
              <label className="vuln-field-label" htmlFor="vocabulary-description">Description</label>
              <textarea
                id="vocabulary-description"
                className="vuln-textarea"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                rows={3}
                aria-describedby="vocabulary-description-help"
              />
              <span id="vocabulary-description-help" className="vuln-help">
                Explain the key’s purpose so operators can choose it correctly. Long descriptions remain fully visible in the vocabulary list.
              </span>
            </div>
          </div>
        </section>
      </WizardShell>
    </Dialog>
  );
}
