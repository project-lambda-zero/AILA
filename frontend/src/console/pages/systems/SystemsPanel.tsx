/**
 * Systems registry panel + system detail panel. Re-homed from the
 * vulnerability module into the platform-owned admin/systems page
 * (system-registry-platform.md req 11): the SSH host registry is not
 * vulnerability-scoped, so it lives once at admin:systems and reads from
 * the platform /systems router directly.
 *
 * SystemsSection renders standalone: no visible gating (its own page owns
 * layout), no auto-open create plumbing (its own "+ register system" button
 * is the sole entry). The wizard registry's tag-vocabulary entry opens the
 * page with section "systems:tags"; SystemsRegistryPage passes that down as
 * initialVocabOpen, so the vocab modal raises on mount (or when the section
 * lands on an already-open window). Adds a free-text role filter, a
 * "refresh connectivity"
 * button that forces a live SSH probe pass (probe=true) over the current
 * page, and a role column + last-checked_at hint next to the connectivity
 * chip. Every other affordance (detail, tags, heartbeat, create/edit) is
 * carried over unchanged.
 */
import { useEffect, useState } from "react";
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
import { toast } from "../../toast";
import { SeverityBadge, StatusBadge } from "../badges";

import SystemForm from "./SystemForm";
import TagVocabularyModal from "./TagVocabularyModal";
import "./Systems.css";

/** Console role ladder for gating tag controls: admins manage the vocabulary
 * and pick keys from a select; operators+ assign (free-text for non-admins)
 * and remove tags; readers get neither. Unknown roles fail closed at -1. */
const ROLE_RANK: Record<string, number> = { reader: 0, operator: 1, admin: 2 };
const roleRank = (role: string | undefined): number =>
  role != null ? ROLE_RANK[role] ?? -1 : -1;

function connectionTone(status: string | null | undefined): "ok" | "err" | "muted" {
  const normalized = (status ?? "").trim().toLowerCase();
  if (normalized === "online" || normalized === "reachable") return "ok";
  if (["offline", "unreachable", "failed", "error"].includes(normalized)) return "err";
  return "muted";
}

/* =============================== SYSTEMS ================================= */

function SystemsSection({ initialVocabOpen = false }: { initialVocabOpen?: boolean }): JSX.Element {
  const [roleFilter, setRoleFilter] = useState<string>("");
  // `probe` toggles a live-heartbeat pass on the list endpoint. Setting it
  // true changes the react-query key, so the query refetches with probe=true;
  // once the fetch settles we reset it so subsequent refetches (react-query's
  // 15s stale window) don't keep asking the backend to walk every host.
  const [probe, setProbe] = useState<boolean>(false);
  const systemsQ = useSystems(1, 200, roleFilter.trim() || undefined, probe);
  const [formMode, setFormMode] = useState<"create" | { edit: SystemEnriched } | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const role = useAuth((s) => s.user?.role);
  const isAdmin = roleRank(role) >= ROLE_RANK.admin;
  const [vocabOpen, setVocabOpen] = useState<boolean>(false);

  // Wizard-registry entry (tag-vocabulary, chat picker) opens this page with
  // section "systems:tags"; raise the modal when that section lands, whether
  // on a fresh mount or an in-place section update on an open window.
  useEffect(() => {
    if (initialVocabOpen) setVocabOpen(true);
  }, [initialVocabOpen]);

  useEffect(() => {
    if (probe && !systemsQ.isFetching) setProbe(false);
  }, [probe, systemsQ.isFetching]);

  const items = systemsQ.data?.items ?? [];
  const selected = items.find((s) => s.id === selectedId) ?? null;

  const rightAction = (
    <div className="systems-actions">
      <button
        type="button"
        onClick={() => setProbe(true)}
        disabled={probe || systemsQ.isFetching}
        className="button-ghost"
      >
        {probe ? "probing \u2026" : "refresh connectivity"}
      </button>
      {isAdmin ? (
        <button type="button" onClick={() => setVocabOpen(true)} className="button-ghost">
          manage tags
        </button>
      ) : null}
      <button type="button" onClick={() => setFormMode("create")} className="button-primary">
        {"+ register system"}
      </button>
    </div>
  );

  return (
    <section className="systems-panel" aria-label="Systems registry">
      <div className="systems-title">
        <span className="systems-title__glyph" aria-hidden="true">{"\u25a4"}</span>
        <h2 className="systems-title__label">Systems Registry</h2>
        <div className="systems-title__actions">{rightAction}</div>
      </div>

      <div className="systems-filter">
        <label className="systems-filter__label">
          <span>filter by role</span>
          <input
            type="text"
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value)}
            placeholder="e.g. vuln-scan"
            className="systems-input systems-filter__input"
          />
        </label>
        {roleFilter.trim() ? (
          <button type="button" onClick={() => setRoleFilter("")} className="button-ghost">
            clear
          </button>
        ) : null}
      </div>

      <div className={`systems-workspace${selected ? " has-detail" : ""}`}>
        <div className="systems-list">
          <div className="systems-table" aria-label="Registered systems">
            <div className="systems-table__header" aria-hidden="true">
              <span>name</span>
              <span>host</span>
              <span>role</span>
              <span>distro</span>
              <span>connectivity</span>
              <span>last scan</span>
              <span>top sev</span>
              <span>actions</span>
            </div>
            <div className="systems-table__body">
              {systemsQ.isLoading ? (
                <div className="systems-state" role="status">loading {"\u2026"}</div>
              ) : systemsQ.isError ? (
                <div className="systems-state systems-state--error" role="alert">
                  <span>failed to load systems {"\u2014"} {apiErrDetail(systemsQ.error)}</span>
                  <button type="button" className="button-ghost" disabled={systemsQ.isFetching} onClick={() => void systemsQ.refetch()}>
                    Retry systems query
                  </button>
                </div>
              ) : items.length === 0 ? (
                <div className="systems-state systems-state--empty">
                  no systems registered {"\u2014"} click "register system" to add one.
                </div>
              ) : items.map((s) => {
                const isSel = selectedId === s.id;
                const lastChecked = s.last_checked_at ? s.last_checked_at.slice(0, 19).replace("T", " ") : null;
                return (
                  <div
                    key={s.id}
                    className="systems-record"
                    data-selected={isSel ? "true" : "false"}
                    data-system-id={s.id}
                  >
                    <button
                      type="button"
                      id={`system-record-${s.id}`}
                      className="systems-record__select"
                      aria-label={`select system ${s.name}`}
                      aria-pressed={isSel}
                      onClick={() => setSelectedId(s.id)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          setSelectedId(s.id);
                          return;
                        }
                        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
                        event.preventDefault();
                        const table = event.currentTarget.closest(".systems-table");
                        const rows = table
                          ? Array.from(table.querySelectorAll<HTMLButtonElement>(".systems-record__select"))
                          : [];
                        const index = rows.indexOf(event.currentTarget);
                        const adjacent = rows[index + (event.key === "ArrowDown" ? 1 : -1)];
                        adjacent?.focus();
                      }}
                    >
                      <span className="systems-record__name">{s.name}</span>
                      <span className="systems-record__mono">{s.host}</span>
                      <span className={s.role ? "systems-record__mono" : "systems-record__mono systems-missing"}>
                        {s.role || "Not recorded"}
                      </span>
                      <span className="systems-record__cell">{s.distro || "Not recorded"}</span>
                      <span className="systems-record__connectivity">
                        <StatusBadge
                          value={s.connectivity_status ?? "unknown"}
                          tone={connectionTone(s.connectivity_status)}
                        />
                        {lastChecked ? <span className="systems-record__metadata">{lastChecked}</span> : null}
                      </span>
                      <span className={s.last_scan_at ? "systems-record__cell" : "systems-record__cell systems-missing"}>
                        {s.last_scan_at?.slice(0, 10) || "Not recorded"}
                      </span>
                      <span className="systems-record__cell">
                        {s.top_severity ? <SeverityBadge value={s.top_severity} /> : <span className="systems-missing">Not recorded</span>}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setFormMode({ edit: s })}
                      className="button-ghost systems-record__edit"
                    >
                      edit
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {selected ? (
          <aside className="systems-detail" aria-label={`System details ${selected.name}`}>
            <SystemDetailPanel
              id={selected.id}
              row={selected}
              onClose={() => setSelectedId(null)}
              onEdit={() => setFormMode({ edit: selected })}
              onOpenVocabulary={() => setVocabOpen(true)}
            />
          </aside>
        ) : null}
      </div>

      {formMode !== null ? (
        <SystemForm
          mode={formMode}
          onClose={() => setFormMode(null)}
          onDone={(row) => { if (!row) setSelectedId(null); else setSelectedId(row.id); }}
        />
      ) : null}

      {vocabOpen ? <TagVocabularyModal onClose={() => setVocabOpen(false)} /> : null}
    </section>
  );
}

interface SystemDetailPanelProps {
  id: number;
  row: SystemEnriched;
  onClose: () => void;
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
  const connectivity = connQ.isError
    ? "probe failed"
    : connQ.data?.status ?? (connQ.isLoading ? "loading" : "unknown");
  const live = hbQ.isLoading
    ? "probing \u2026"
    : hbQ.isError
      ? "probe failed"
      : hbQ.data
        ? (hbQ.data.reachable ? "reachable" : "unreachable")
        : "Not recorded";
  const liveTone: "ok" | "err" | "muted" = hbQ.isLoading
    ? "muted"
    : hbQ.isError || hbQ.data?.reachable === false
      ? "err"
      : hbQ.data?.reachable
        ? "ok"
        : "muted";

  const doDelete = (): void => {
    del.mutate(props.id, { onSuccess: () => props.onClose() });
  };

  const doAssign = (): void => {
    const key = newKey.trim();
    if (!key) {
      setAssignError("tag key is required");
      setAssign422(false);
      return;
    }
    setAssignError(null);
    setAssign422(false);
    assign.mutate(
      { tag_key: key, tag_value: newValue.trim() },
      {
        onSuccess: (_tag, body) => {
          toast.success(`tag ${body.tag_key} assigned`);
          setNewKey("");
          setNewValue("");
        },
        onError: (e) => {
          setAssignError(apiErrDetail(e));
          setAssign422(e instanceof ApiError && e.status === 422);
        },
      },
    );
  };

  return (
    <>
      <div className="systems-detail__header">
        <span className="systems-detail__title">{"system \u00b7 " + props.row.name}</span>
        <button type="button" onClick={props.onClose} className="button-ghost" aria-label="close system detail">
          {"\u2715"}
        </button>
      </div>

      <div className="systems-detail__grid">
        <span className="systems-detail__label">host</span>
        <span className="systems-detail__value systems-detail__value--mono">{props.row.host}</span>
        <span className="systems-detail__label">ssh</span>
        <span className="systems-detail__value systems-detail__value--mono">
          {props.row.username + "@" + props.row.host + ":" + (detail?.port ?? props.row.port)}
        </span>
        <span className="systems-detail__label">distro</span>
        <span className="systems-detail__value">{props.row.distro || "Not recorded"}</span>
        {props.row.description ? (
          <>
            <span className="systems-detail__label">notes</span>
            <span className="systems-detail__value systems-detail__value--prose">{props.row.description}</span>
          </>
        ) : null}
        <span className="systems-detail__label">scan count</span>
        <span className="systems-detail__value">{detail?.scan_count ?? "Not recorded"}</span>
      </div>
      {detailQ.isError ? (
        <div className="systems-error" role="alert">could not load system details {"\u2014"} {apiErrDetail(detailQ.error)}</div>
      ) : null}

      <div className="systems-actions">
        <button type="button" onClick={props.onEdit} className="button-ghost">edit</button>
        {confirmDelete ? (
          <>
            <button type="button" onClick={doDelete} disabled={del.isPending} className="button-danger">
              {del.isPending ? "deleting \u2026" : "confirm"}
            </button>
            <button type="button" onClick={() => setConfirmDelete(false)} className="button-ghost">cancel</button>
          </>
        ) : (
          <button type="button" onClick={() => setConfirmDelete(true)} className="button-danger">delete</button>
        )}
      </div>
      {del.isError ? <div className="systems-error" role="alert">delete failed {"\u2014"} {apiErrDetail(del.error)}</div> : null}

      {canAssign ? (
        <section className="systems-detail__section" aria-label="System tags">
          <h3 className="systems-detail__section-title">tags</h3>
          <div className="systems-tags">
            {tagsQ.isLoading ? (
              <span className="systems-muted">loading {"\u2026"}</span>
            ) : tagsQ.isError ? (
              <div className="systems-error" role="alert">could not load tags {"\u2014"} {apiErrDetail(tagsQ.error)}</div>
            ) : (tagsQ.data ?? []).length === 0 ? (
              <span className="systems-muted">no tags assigned.</span>
            ) : (tagsQ.data ?? []).map((t) => (
              <span key={t.id} className="systems-tag">
                <span>{t.tag_key + (t.tag_value ? "=" + t.tag_value : "")}</span>
                <button
                  type="button"
                  title="remove tag"
                  onClick={() => delTag.mutate(t.id, {
                    onSuccess: () => toast.success(`tag ${t.tag_key} deleted`),
                  })}
                  disabled={delTag.isPending}
                  className="button-ghost systems-tag__remove"
                  aria-label={`remove tag ${t.tag_key}`}
                >
                  {"\u2715"}
                </button>
              </span>
            ))}
          </div>
          <div className="systems-tag-form">
            {isAdmin ? (
              <select
                value={newKey}
                onChange={(e) => { setNewKey(e.target.value); setAssignError(null); }}
                className="systems-input systems-tag-form__key"
                aria-label="tag key"
              >
                <option value="">select tag key {"\u2026"}</option>
                {(vocabQ.data ?? []).map((v) => <option key={v.id} value={v.tag_key}>{v.tag_key}</option>)}
              </select>
            ) : (
              <input
                type="text"
                value={newKey}
                onChange={(e) => { setNewKey(e.target.value); setAssignError(null); }}
                placeholder="tag key"
                className="systems-input systems-tag-form__key"
                aria-label="tag key"
              />
            )}
            <input
              type="text"
              value={newValue}
              onChange={(e) => setNewValue(e.target.value)}
              placeholder="value (optional)"
              className="systems-input systems-tag-form__value"
              aria-label="tag value"
            />
            <button
              type="button"
              onClick={doAssign}
              disabled={assign.isPending || newKey.trim() === ""}
              className="button-ghost"
            >
              {assign.isPending ? "assigning \u2026" : "assign"}
            </button>
          </div>
          {assignError ? (
            <div className="systems-error" role="alert">
              <span>{assignError}</span>
              {isAdmin && assign422 ? (
                <button type="button" onClick={props.onOpenVocabulary} className="button-ghost">manage vocabulary</button>
              ) : null}
            </div>
          ) : null}
          {delTag.isError ? (
            <div className="systems-error" role="alert">remove failed {"\u2014"} {apiErrDetail(delTag.error)}</div>
          ) : null}
        </section>
      ) : null}

      <section className="systems-detail__section" aria-label="SSH heartbeat">
        <h3 className="systems-detail__section-title">ssh heartbeat</h3>
        <div className="systems-detail__grid">
          <span className="systems-detail__label">connectivity</span>
          <span className="systems-detail__value">
            <StatusBadge value={connectivity} tone={connQ.isError ? "err" : connectionTone(connectivity)} />
          </span>
          <span className="systems-detail__label">last probe</span>
          <span className="systems-detail__value">{connQ.data?.last_checked ?? "Not recorded"}</span>
          <span className="systems-detail__label">live</span>
          <span className="systems-detail__value"><StatusBadge value={live} tone={liveTone} /></span>
          {hbQ.data?.latency_ms !== null && hbQ.data?.latency_ms !== undefined ? (
            <>
              <span className="systems-detail__label">latency</span>
              <span className="systems-detail__value systems-detail__value--numeric">{hbQ.data.latency_ms.toFixed(0) + " ms"}</span>
            </>
          ) : null}
          {hbQ.data?.error ? (
            <>
              <span className="systems-detail__label">error</span>
              <span className="systems-detail__value systems-detail__value--error">{hbQ.data.error}</span>
            </>
          ) : null}
        </div>
      </section>

      <section className="systems-detail__section" aria-label="Recent findings">
        <h3 className="systems-detail__section-title">
          recent findings {findingsQ.data ? "(" + findingsQ.data.total + ")" : ""}
        </h3>
        <div className="systems-sublist">
          {findingsQ.isLoading ? (
            <span className="systems-muted">loading {"\u2026"}</span>
          ) : findingsQ.isError ? (
            <div className="systems-error" role="alert">could not load findings {"\u2014"} {apiErrDetail(findingsQ.error)}</div>
          ) : (findingsQ.data?.items ?? []).length === 0 ? (
            <span className="systems-muted">no findings on this host.</span>
          ) : (findingsQ.data?.items ?? []).slice(0, 6).map((f) => (
            <div key={String(f.id ?? f.cve_id)} className="systems-sublist__row systems-sublist__row--findings">
              <span className="systems-sublist__key">{f.cve_id ?? "Not recorded"}</span>
              <span className="systems-sublist__value">{f.package ?? "Not recorded"}</span>
              <span>{f.severity ? <SeverityBadge value={f.severity} /> : <span className="systems-missing">Not recorded</span>}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="systems-detail__section" aria-label="Recent scans">
        <h3 className="systems-detail__section-title">
          recent scans {scansQ.data ? "(" + scansQ.data.total + ")" : ""}
        </h3>
        <div className="systems-sublist">
          {scansQ.isLoading ? (
            <span className="systems-muted">loading {"\u2026"}</span>
          ) : scansQ.isError ? (
            <div className="systems-error" role="alert">could not load scans {"\u2014"} {apiErrDetail(scansQ.error)}</div>
          ) : (scansQ.data?.items ?? []).length === 0 ? (
            <span className="systems-muted">no scans against this host.</span>
          ) : (scansQ.data?.items ?? []).slice(0, 5).map((sc, i) => (
            <div key={sc.run_id ?? i} className="systems-sublist__row systems-sublist__row--scans">
              <span className="systems-sublist__value systems-sublist__key">{sc.run_id ?? "Not recorded"}</span>
              <StatusBadge value={sc.status ?? "Not recorded"} />
            </div>
          ))}
        </div>
      </section>
    </>
  );
}

export default SystemsSection;
