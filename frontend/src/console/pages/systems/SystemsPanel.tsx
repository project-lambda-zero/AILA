/**
 * Systems registry panel + system detail panel. Re-homed from the
 * vulnerability module into the platform-owned admin/systems page
 * (system-registry-platform.md req 11): the SSH host registry is not
 * vulnerability-scoped, so it lives once at admin:systems and reads from
 * the platform /systems router directly.
 *
 * SystemsSection renders standalone: no visible gating (its own page owns
 * layout), no auto-open create plumbing (its own "Register system" button
 * is the sole entry). The wizard registry's tag-vocabulary entry opens the
 * page with section "systems:tags"; SystemsRegistryPage passes that down as
 * initialVocabOpen, so the vocab modal raises on mount (or when the section
 * lands on an already-open window). Adds a free-text role filter, a
 * "refresh connectivity"
 * button that forces a live SSH probe pass (probe=true) over the current
 * page, a role column, and a freshness column with the last scan and
 * connectivity check. Every other affordance (detail, tags, heartbeat,
 * create/edit) is carried over unchanged.
 */
import { useEffect, useRef, useState } from "react";
import type { JSX } from "react";

import { useAuth } from "../../../api/auth";
import { ApiError } from "../../../api/client";
import { apiErrDetail } from "../../../api/parse";
import {
  useAssignSystemTag,
  useDeleteSystem,
  useDeleteSystemTag,
  useSystem,
  useSystemConnectivity,
  useSystemFindings,
  useSystemHeartbeat,
  useSystemScans,
  useSystems,
  useSystemTags,
  useTagVocabulary,
  type SystemEnriched,
} from "../../../api/systems";
import { Panel, QueryState } from "../../ui";
import StructuredValue from "../StructuredValue";
import { SeverityBadge, StatusBadge } from "../badges";
import { normSev } from "../vulnerability/helpers";
import "../vulnerability/styles.css";

import SystemForm from "./SystemForm";
import SystemsImportDialog from "./SystemsImportDialog";
import TagVocabularyModal from "./TagVocabularyModal";

/** Console role ladder for gating tag controls: admins manage the vocabulary
 * and pick keys from a select; operators+ assign (free-text for non-admins)
 * and remove tags; readers get neither. Unknown roles fail closed at -1. */
const ROLE_RANK: Record<string, number> = { reader: 0, operator: 1, admin: 2 };
const roleRank = (role: string | undefined): number =>
  role != null ? ROLE_RANK[role] ?? -1 : -1;

/* =============================== SYSTEMS ================================= */

function SystemsSection({ initialVocabOpen = false }: { initialVocabOpen?: boolean }): JSX.Element {
  const [roleFilter, setRoleFilter] = useState<string>("");
  const [nameDirection, setNameDirection] = useState<"ascending" | "descending">("ascending");
  // `probe` toggles a live-heartbeat pass on the list endpoint. Setting it
  // true changes the react-query key, so the query refetches with probe=true;
  // once the fetch settles we reset it so subsequent refetches (react-query's
  // 15s stale window) don't keep asking the backend to walk every host.
  const [probe, setProbe] = useState<boolean>(false);
  const systemsQ = useSystems(1, 200, roleFilter.trim() || undefined, probe);
  const [formMode, setFormMode] = useState<"create" | { edit: SystemEnriched } | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const role = useAuth((s) => s.user?.role);
  const isAdmin = roleRank(role) >= ROLE_RANK.admin;
  const [vocabOpen, setVocabOpen] = useState<boolean>(false);
  const registerRef = useRef<HTMLButtonElement>(null);
  const inspectRefs = useRef(new Map<number, HTMLButtonElement>());

  // Wizard-registry entry (tag-vocabulary, chat picker) opens this page with
  // section "systems:tags"; raise the modal when that section lands, whether
  // on a fresh mount or an in-place section update on an open window.
  useEffect(() => {
    if (initialVocabOpen) setVocabOpen(true);
  }, [initialVocabOpen]);

  useEffect(() => {
    if (probe && !systemsQ.isFetching) setProbe(false);
  }, [probe, systemsQ.isFetching]);

  const items = (systemsQ.data?.items ?? []).slice().sort((a, b) => {
    const byName = a.name.localeCompare(b.name);
    return (nameDirection === "ascending" ? byName : -byName) || a.id - b.id;
  });
  const selected = items.find((s) => s.id === selectedId) ?? null;
  const hasRoleFilter = roleFilter.trim().length > 0;

  const closeDetail = (): void => {
    const closingId = selectedId;
    setSelectedId(null);
    requestAnimationFrame(() => {
      const target = closingId === null ? null : inspectRefs.current.get(closingId);
      (target ?? registerRef.current)?.focus();
    });
  };

  const afterDelete = (): void => {
    setSelectedId(null);
    requestAnimationFrame(() => registerRef.current?.focus());
  };

  const actions = (
    <div className="vuln-actions">
      <button
        type="button"
        className="vuln-btn"
        onClick={() => setProbe(true)}
        disabled={probe || systemsQ.isFetching}
      >
        {probe ? "Probing…" : "Refresh connectivity"}
      </button>
      {isAdmin ? (
        <button type="button" className="vuln-btn" onClick={() => setVocabOpen(true)}>
          Manage tags
        </button>
      ) : null}
      <button
        type="button"
        className="vuln-btn"
        onClick={() => setImportOpen(true)}
      >
        Import CSV
      </button>
      <button
        ref={registerRef}
        type="button"
        className="vuln-btn vuln-btn--primary"
        onClick={() => setFormMode("create")}
      >
        Register system
      </button>
    </div>
  );

  return (
    <section className="systems-section" aria-label="Systems">
      <Panel
        title="Systems registry"
        eyebrow="Platform-owned SSH host registry"
        actions={actions}
        status={systemsQ.isFetching && !probe ? "Refreshing…" : undefined}
        padding="none"
      >
        <div className="vuln-filter-bar">
          <div className="vuln-field vuln-field--search">
            <label className="vuln-field-label" htmlFor="systems-role-filter">Filter by role</label>
            <input
              id="systems-role-filter"
              className="vuln-input"
              type="text"
              value={roleFilter}
              onChange={(event) => setRoleFilter(event.target.value)}
              placeholder="For example, vuln-scan"
            />
          </div>
          {hasRoleFilter ? (
            <button type="button" className="vuln-btn vuln-btn--ghost" onClick={() => setRoleFilter("")}>
              Clear role filter
            </button>
          ) : null}
          <p className="vuln-filter-summary" role="status">
            {systemsQ.data ? `${systemsQ.data.total} ${systemsQ.data.total === 1 ? "system" : "systems"}` : "Systems"}
          </p>
        </div>

        {systemsQ.data && systemsQ.data.total > items.length ? (
          <p className="vuln-help" role="status">Showing {items.length} of {systemsQ.data.total} systems. Narrow the role filter to find systems outside this page.</p>
        ) : null}

        <div className={`vuln-master-detail${selected ? " has-detail" : ""}`}>
          <div className="vuln-list">
            {systemsQ.isError && systemsQ.data ? (
              <QueryState error={systemsQ.error} onRetry={() => void systemsQ.refetch()} />
            ) : null}
            <QueryState
              loading={systemsQ.isLoading}
              error={systemsQ.isError && !systemsQ.data ? systemsQ.error : null}
              empty={!systemsQ.isError && items.length === 0}
              emptyTitle={hasRoleFilter ? "No systems match this role" : "No systems registered"}
              emptyText={hasRoleFilter
                ? "Clear or edit the role filter to see other registered systems."
                : "Register an SSH-reachable system to make it available for scanning and management."}
              onRetry={() => void systemsQ.refetch()}
            >
              <div
                className="vuln-table-region"
                role="region"
                aria-label="Systems registry table"
                tabIndex={0}
              >
                <table className="vuln-table vuln-table--systems">
                  <caption>
                    Registered systems with connection freshness, highest finding severity, and latest scan status.
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col" className="vuln-identity" aria-sort={nameDirection}>
                        <button type="button" className="vuln-btn vuln-btn--ghost" onClick={() => setNameDirection((direction) => direction === "ascending" ? "descending" : "ascending")} aria-label={`Sort systems by name ${nameDirection === "ascending" ? "descending" : "ascending"}`}>
                          System {nameDirection === "ascending" ? "↑" : "↓"}
                        </button>
                      </th>
                      <th scope="col">Host</th>
                      <th scope="col">Role</th>
                      <th scope="col">Connectivity</th>
                      <th scope="col">Freshness</th>
                      <th scope="col">Top severity</th>
                      <th scope="col">Scan status</th>
                      <th scope="col">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((system) => {
                      const severity = normSev(system.top_severity);
                      const isSelected = selectedId === system.id;
                      const connectivity = system.connectivity_status ?? "unknown";
                      return (
                        <tr key={system.id} className={isSelected ? "vuln-row-selected" : undefined}>
                          <th scope="row" className="vuln-identity">{system.name}</th>
                          <td className="vuln-code">{system.host}</td>
                          <td>{system.role || "—"}</td>
                          <td>
                            <StatusBadge
                              value={connectivity}
                              tone={connectivity === "reachable" ? "ok" : connectivity === "unreachable" ? "err" : "muted"}
                            />
                          </td>
                          <td>
                            <div>
                              Last scan: {system.last_scan_at ? (
                                <time dateTime={system.last_scan_at}>{system.last_scan_at.replace("T", " ")}</time>
                              ) : "—"}
                            </div>
                            <div className="vuln-metadata">
                              Connectivity checked: {system.last_checked_at ? (
                                <time dateTime={system.last_checked_at}>{system.last_checked_at.replace("T", " ")}</time>
                              ) : "—"}
                            </div>
                          </td>
                          <td>{severity ? <SeverityBadge value={severity} /> : "—"}</td>
                          <td>{system.last_scan_status ? <StatusBadge value={system.last_scan_status} /> : "—"}</td>
                          <td className="vuln-row-action">
                            <div className="vuln-actions">
                              <button
                                ref={(element) => {
                                  if (element) inspectRefs.current.set(system.id, element);
                                  else inspectRefs.current.delete(system.id);
                                }}
                                type="button"
                                className="vuln-btn vuln-btn--accent"
                                aria-label={`Inspect ${system.name}`}
                                aria-pressed={isSelected}
                                aria-controls={selected ? "system-detail" : undefined}
                                onClick={() => setSelectedId(system.id)}
                              >
                                Inspect
                              </button>
                              <button
                                type="button"
                                className="vuln-btn"
                                aria-label={`Edit ${system.name}`}
                                onClick={() => setFormMode({ edit: system })}
                              >
                                Edit
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </QueryState>
          </div>

          {selected ? (
            <div className="vuln-detail">
              <SystemDetailPanel
                id={selected.id}
                row={selected}
                onClose={closeDetail}
                onDeleted={afterDelete}
                onEdit={() => setFormMode({ edit: selected })}
                onOpenVocabulary={() => setVocabOpen(true)}
              />
            </div>
          ) : null}
        </div>
      </Panel>

      {formMode !== null ? (
        <SystemForm
          mode={formMode}
          onClose={() => setFormMode(null)}
          onDone={(row) => { if (!row) setSelectedId(null); else setSelectedId(row.id); }}
        />
      ) : null}

      {importOpen ? <SystemsImportDialog onClose={() => setImportOpen(false)} /> : null}

      {vocabOpen ? <TagVocabularyModal onClose={() => setVocabOpen(false)} /> : null}
    </section>
  );
}

interface SystemDetailPanelProps {
  id: number;
  row: SystemEnriched;
  onClose: () => void;
  onDeleted: () => void;
  onEdit: () => void;
  /** Open the admin tag-vocabulary editor -- surfaced from the 422 affordance
   *  when an admin assigns a key that is not yet in the vocabulary. */
  onOpenVocabulary: () => void;
}

function SystemDetailPanel(props: SystemDetailPanelProps): JSX.Element {
  const detailQ = useSystem(props.id);
  const connQ = useSystemConnectivity(props.id);
  const hbQ = useSystemHeartbeat(props.id);
  const findingsQ = useSystemFindings(props.id, 1, 10);
  const scansQ = useSystemScans(props.id, 1, 6);
  const del = useDeleteSystem();
  const [confirmDelete, setConfirmDelete] = useState<boolean>(false);
  const backRef = useRef<HTMLButtonElement>(null);
  const deleteTriggerRef = useRef<HTMLButtonElement>(null);

  const role = useAuth((s) => s.user?.role);
  const isAdmin = roleRank(role) >= ROLE_RANK.admin;
  const canAssign = roleRank(role) >= ROLE_RANK.operator;
  const tagsQ = useSystemTags(props.id, canAssign);
  // Admins list the vocabulary to pick keys from a select; operators assign
  // free-text and learn of an unknown key via the 422 (they cannot GET the
  // admin-only vocabulary).
  const vocabQ = useTagVocabulary(isAdmin);
  const assign = useAssignSystemTag(props.id);
  const delTag = useDeleteSystemTag(props.id);
  const [newKey, setNewKey] = useState<string>("");
  const [newValue, setNewValue] = useState<string>("");
  const [assignError, setAssignError] = useState<string | null>(null);
  const [assign422, setAssign422] = useState<boolean>(false);

  const detail = detailQ.data;
  const severity = normSev(props.row.top_severity);
  const findings = findingsQ.data?.items ?? [];
  const scans = scansQ.data?.items ?? [];
  const tags = tagsQ.data ?? [];
  const keyId = `system-${props.id}-tag-key`;
  const valueId = `system-${props.id}-tag-value`;
  const assignErrorId = `system-${props.id}-tag-error`;
  const heartbeatError = connQ.isError ? connQ.error : hbQ.isError ? hbQ.error : null;
  const hasHeartbeatData = connQ.data !== undefined || hbQ.data !== undefined;

  useEffect(() => {
    backRef.current?.focus();
  }, [props.id]);

  const doDelete = (): void => {
    del.mutate(props.id, { onSuccess: props.onDeleted });
  };

  const cancelDelete = (): void => {
    setConfirmDelete(false);
    requestAnimationFrame(() => deleteTriggerRef.current?.focus());
  };

  const doAssign = (): void => {
    const key = newKey.trim();
    if (!key) {
      setAssignError("Tag key is required. Choose or enter a key before assigning the tag.");
      setAssign422(false);
      return;
    }
    setAssignError(null);
    setAssign422(false);
    assign.mutate(
      { tag_key: key, tag_value: newValue.trim() },
      {
        onSuccess: () => { setNewKey(""); setNewValue(""); },
        onError: (error) => {
          setAssignError(apiErrDetail(error));
          setAssign422(error instanceof ApiError && error.status === 422);
        },
      },
    );
  };

  return (
    <div id="system-detail">
      <Panel
        title={props.row.name}
        eyebrow="System inspection"
        className="vuln-detail-panel"
        status={severity ? <SeverityBadge value={severity} /> : undefined}
        actions={(
          <div className="vuln-actions">
            <button
              ref={backRef}
              type="button"
              className="vuln-btn vuln-btn--ghost"
              onClick={props.onClose}
              aria-label={`Back to systems from ${props.row.name}`}
            >
              Back to systems
            </button>
            <button type="button" className="vuln-btn vuln-btn--accent" onClick={props.onEdit}>
              Edit system
            </button>
          </div>
        )}
        padding="none"
      >
        <div className="vuln-detail-body">
          <section className="vuln-stack" aria-labelledby={`system-${props.id}-details`}>
            <h3 id={`system-${props.id}-details`} className="vuln-field-label" style={{ margin: 0 }}>System details</h3>
            {detailQ.isLoading ? <p className="vuln-help" role="status">Loading current system details…</p> : null}
            {detailQ.isError ? (
              <QueryState error={detailQ.error} onRetry={() => void detailQ.refetch()} />
            ) : null}
            <StructuredValue value={{
              host: props.row.host,
              ssh: `${props.row.username}@${props.row.host}:${detail?.port ?? props.row.port}`,
              distribution: props.row.distro,
              role: props.row.role || null,
              notes: props.row.description || null,
              scan_count: detail?.scan_count ?? null,
              last_scan: props.row.last_scan_at,
              connectivity_checked: props.row.last_checked_at,
            }} />
          </section>

          <section className="vuln-stack" aria-labelledby={`system-${props.id}-delete`}>
            <h3 id={`system-${props.id}-delete`} className="vuln-field-label" style={{ margin: 0 }}>Delete system</h3>
            {confirmDelete ? (
              <>
                <p className="vuln-error" role="alert">
                  Delete {props.row.name}? This permanently removes its registry entry and stored SSH credentials.
                  You will no longer be able to manage this host through this system registration.
                </p>
                <div className="vuln-actions">
                  <button type="button" className="vuln-btn vuln-btn--danger" onClick={doDelete} disabled={del.isPending}>
                    {del.isPending ? "Deleting…" : `Delete ${props.row.name}`}
                  </button>
                  <button type="button" className="vuln-btn" onClick={cancelDelete} disabled={del.isPending} autoFocus>
                    Keep system
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="vuln-help">Remove this system and its stored SSH credentials from the registry.</p>
                <div className="vuln-actions">
                  <button ref={deleteTriggerRef} type="button" className="vuln-btn vuln-btn--danger" onClick={() => setConfirmDelete(true)}>
                    Delete system
                  </button>
                </div>
              </>
            )}
            {del.isError ? (
              <p className="vuln-error" role="alert">Delete failed: {apiErrDetail(del.error)} Your system is still registered; retry when ready.</p>
            ) : null}
          </section>

          {canAssign ? (
            <section className="vuln-stack" aria-labelledby={`system-${props.id}-tags`}>
              <h3 id={`system-${props.id}-tags`} className="vuln-field-label" style={{ margin: 0 }}>Tags</h3>
              {tagsQ.isError && tagsQ.data !== undefined ? (
                <QueryState error={tagsQ.error} onRetry={() => void tagsQ.refetch()} />
              ) : null}
              <QueryState
                loading={tagsQ.isLoading}
                error={tagsQ.isError && tagsQ.data === undefined ? tagsQ.error : null}
                empty={!tagsQ.isError && tags.length === 0}
                emptyTitle="No tags assigned"
                emptyText="Assign a key and optional value to classify this system."
                onRetry={() => void tagsQ.refetch()}
              >
                <ul className="vuln-chip-list" aria-label={`Tags assigned to ${props.row.name}`}>
                  {tags.map((tag) => {
                    const tagName = tag.tag_value ? `${tag.tag_key}=${tag.tag_value}` : tag.tag_key;
                    return (
                      <li key={tag.id} className="vuln-chip">
                        <span className="vuln-code">
                          <span className="vuln-sr-only">Tag key: </span>{tag.tag_key}
                        </span>
                        {tag.tag_value ? (
                          <span className="vuln-code">
                            <span aria-hidden="true">=</span><span className="vuln-sr-only">Tag value: </span>{tag.tag_value}
                          </span>
                        ) : null}
                        <button
                          type="button"
                          className="vuln-btn vuln-btn--ghost"
                          aria-label={`Remove tag ${tagName} from ${props.row.name}`}
                          onClick={() => delTag.mutate(tag.id)}
                          disabled={delTag.isPending}
                        >
                          Remove
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </QueryState>
              {delTag.isError ? (
                <p className="vuln-error" role="alert">
                  Could not remove the tag: {apiErrDetail(delTag.error)} The tag remains assigned; retry when ready.
                </p>
              ) : null}

              <div className="vuln-form-grid">
                <div className="vuln-field">
                  <label className="vuln-field-label" htmlFor={keyId}>Tag key</label>
                  {isAdmin && vocabQ.isError && vocabQ.data !== undefined ? (
                    <QueryState error={vocabQ.error} onRetry={() => void vocabQ.refetch()} />
                  ) : null}
                  <QueryState
                    loading={isAdmin && vocabQ.isLoading}
                    error={isAdmin && vocabQ.isError && vocabQ.data === undefined ? vocabQ.error : null}
                    onRetry={() => void vocabQ.refetch()}
                  >
                    {isAdmin ? (
                      <select
                        id={keyId}
                        className="vuln-select"
                        value={newKey}
                        onChange={(event) => { setNewKey(event.target.value); setAssignError(null); }}
                        aria-invalid={assignError !== null}
                        aria-describedby={assignError ? assignErrorId : undefined}
                      >
                        <option value="">Select a tag key</option>
                        {(vocabQ.data ?? []).map((entry) => <option key={entry.id} value={entry.tag_key}>{entry.tag_key}</option>)}
                      </select>
                    ) : (
                      <input
                        id={keyId}
                        className="vuln-input vuln-input--code"
                        type="text"
                        value={newKey}
                        onChange={(event) => { setNewKey(event.target.value); setAssignError(null); }}
                        placeholder="Tag key"
                        aria-invalid={assignError !== null}
                        aria-describedby={assignError ? assignErrorId : undefined}
                      />
                    )}
                  </QueryState>
                </div>
                <div className="vuln-field">
                  <label className="vuln-field-label" htmlFor={valueId}>Tag value (optional)</label>
                  <input
                    id={valueId}
                    className="vuln-input vuln-input--code"
                    type="text"
                    value={newValue}
                    onChange={(event) => setNewValue(event.target.value)}
                    aria-describedby={assignError ? assignErrorId : undefined}
                  />
                </div>
              </div>
              <div className="vuln-actions">
                <button
                  type="button"
                  className="vuln-btn vuln-btn--accent"
                  onClick={doAssign}
                  disabled={assign.isPending || newKey.trim() === ""}
                >
                  {assign.isPending ? "Assigning…" : "Assign tag"}
                </button>
              </div>
              {assignError ? (
                <div id={assignErrorId} className="vuln-error" role="alert">
                  <p style={{ margin: 0 }}>{assignError}</p>
                  {isAdmin && assign422 ? (
                    <button type="button" className="vuln-btn" onClick={props.onOpenVocabulary}>
                      Manage vocabulary
                    </button>
                  ) : null}
                </div>
              ) : null}
            </section>
          ) : null}

          <section className="vuln-stack" aria-labelledby={`system-${props.id}-heartbeat`}>
            <h3 id={`system-${props.id}-heartbeat`} className="vuln-field-label" style={{ margin: 0 }}>SSH heartbeat</h3>
            {heartbeatError !== null && hasHeartbeatData ? (
              <QueryState
                error={heartbeatError}
                onRetry={() => { void connQ.refetch(); void hbQ.refetch(); }}
              />
            ) : null}
            <QueryState
              loading={connQ.isLoading || hbQ.isLoading}
              error={hasHeartbeatData ? null : heartbeatError}
              onRetry={() => { void connQ.refetch(); void hbQ.refetch(); }}
            >
              <dl className="vuln-kv">
                <dt>Connectivity</dt>
                <dd>
                  <StatusBadge
                    value={connQ.data?.status ?? "unknown"}
                    tone={connQ.data?.status === "reachable" ? "ok" : connQ.data?.status === "unreachable" ? "err" : "muted"}
                  />
                </dd>
                <dt>Last probe</dt>
                <dd>{connQ.data?.last_checked ? (
                  <time dateTime={connQ.data.last_checked}>{connQ.data.last_checked.replace("T", " ")}</time>
                ) : "—"}</dd>
                <dt>Live probe</dt>
                <dd>
                  {hbQ.data ? (
                    <StatusBadge value={hbQ.data.reachable ? "reachable" : "unreachable"} tone={hbQ.data.reachable ? "ok" : "err"} />
                  ) : "—"}
                </dd>
                {hbQ.data?.latency_ms !== null && hbQ.data?.latency_ms !== undefined ? (
                  <>
                    <dt>Latency</dt>
                    <dd className="vuln-numeric">{hbQ.data.latency_ms.toFixed(0)} ms</dd>
                  </>
                ) : null}
                {hbQ.data?.checked_at ? (
                  <>
                    <dt>Checked at</dt>
                    <dd><time dateTime={hbQ.data.checked_at}>{hbQ.data.checked_at.replace("T", " ")}</time></dd>
                  </>
                ) : null}
                {hbQ.data?.error ? (
                  <>
                    <dt>Probe error</dt>
                    <dd className="vuln-error">{hbQ.data.error}</dd>
                  </>
                ) : null}
              </dl>
            </QueryState>
          </section>

          <section className="vuln-stack" aria-labelledby={`system-${props.id}-findings`}>
            <h3 id={`system-${props.id}-findings`} className="vuln-field-label" style={{ margin: 0 }}>
              Recent findings{findingsQ.data ? ` (${findingsQ.data.total})` : ""}
            </h3>
            {findingsQ.isError && findingsQ.data ? (
              <QueryState error={findingsQ.error} onRetry={() => void findingsQ.refetch()} />
            ) : null}
            <QueryState
              loading={findingsQ.isLoading}
              error={findingsQ.isError && !findingsQ.data ? findingsQ.error : null}
              empty={!findingsQ.isError && findings.length === 0}
              emptyTitle="No findings on this host"
              emptyText="Recent vulnerability findings associated with this system will appear here."
              onRetry={() => void findingsQ.refetch()}
            >
              <div className="vuln-table-region" role="region" aria-label={`Recent findings for ${props.row.name}`} tabIndex={0}>
                <table className="vuln-table">
                  <caption>Showing {findings.slice(0, 6).length} of {findingsQ.data?.total ?? findings.length} findings.</caption>
                  <thead>
                    <tr><th scope="col" className="vuln-identity">CVE</th><th scope="col">Package or asset</th><th scope="col">Severity</th></tr>
                  </thead>
                  <tbody>
                    {findings.slice(0, 6).map((finding) => {
                      const findingSeverity = normSev(finding.severity);
                      return (
                        <tr key={String(finding.id ?? finding.cve_id)}>
                          <th scope="row" className="vuln-identity vuln-code">{finding.cve_id ?? "—"}</th>
                          <td>{finding.package ?? "—"}</td>
                          <td>{findingSeverity ? <SeverityBadge value={findingSeverity} /> : "—"}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </QueryState>
          </section>

          <section className="vuln-stack" aria-labelledby={`system-${props.id}-scans`}>
            <h3 id={`system-${props.id}-scans`} className="vuln-field-label" style={{ margin: 0 }}>
              Recent scans{scansQ.data ? ` (${scansQ.data.total})` : ""}
            </h3>
            {scansQ.isError && scansQ.data ? (
              <QueryState error={scansQ.error} onRetry={() => void scansQ.refetch()} />
            ) : null}
            <QueryState
              loading={scansQ.isLoading}
              error={scansQ.isError && !scansQ.data ? scansQ.error : null}
              empty={!scansQ.isError && scans.length === 0}
              emptyTitle="No scans against this host"
              emptyText="Recent scan runs associated with this system will appear here."
              onRetry={() => void scansQ.refetch()}
            >
              <div className="vuln-table-region" role="region" aria-label={`Recent scans for ${props.row.name}`} tabIndex={0}>
                <table className="vuln-table">
                  <caption>Showing {scans.slice(0, 5).length} of {scansQ.data?.total ?? scans.length} scans.</caption>
                  <thead>
                    <tr>
                      <th scope="col" className="vuln-identity">Run ID</th>
                      <th scope="col">Started</th>
                      <th scope="col">Status</th>
                      <th scope="col" className="vuln-numeric">Findings</th>
                    </tr>
                  </thead>
                  <tbody>
                    {scans.slice(0, 5).map((scan, index) => (
                      <tr key={scan.run_id ?? index}>
                        <th scope="row" className="vuln-identity vuln-code">{scan.run_id ?? "—"}</th>
                        <td>{scan.created_at ? <time dateTime={scan.created_at}>{scan.created_at.replace("T", " ")}</time> : "—"}</td>
                        <td>{scan.status ? <StatusBadge value={scan.status} /> : "—"}</td>
                        <td className="vuln-numeric">{scan.finding_count ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </QueryState>
          </section>
        </div>
      </Panel>
    </div>
  );
}


export default SystemsSection;
