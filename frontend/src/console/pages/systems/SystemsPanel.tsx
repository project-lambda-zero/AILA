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
import { useEffect, useRef, useState } from "react";
import type { JSX } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Empty, EmptyDescription, EmptyHeader } from "@/components/ui/empty";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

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
import SystemsImportDialog from "./SystemsImportDialog";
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

function SystemsSection({ initialVocabOpen = false, initialSelectedId = null }: { initialVocabOpen?: boolean; initialSelectedId?: string | null }): JSX.Element {
  const parsedInitialId = Number(initialSelectedId);
  const deepLinkId = initialSelectedId && Number.isSafeInteger(parsedInitialId) && parsedInitialId > 0 ? parsedInitialId : null;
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
  const [selectedId, setSelectedId] = useState<number | null>(deepLinkId);
  const deepLinkQ = useSystem(deepLinkId);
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
    if (deepLinkId !== null) setSelectedId(deepLinkId);
  }, [deepLinkId]);

  useEffect(() => {
    if (probe && !systemsQ.isFetching) setProbe(false);
  }, [probe, systemsQ.isFetching]);

  const items = (systemsQ.data?.items ?? []).slice().sort((a, b) => {
    const byName = a.name.localeCompare(b.name);
    return (nameDirection === "ascending" ? byName : -byName) || a.id - b.id;
  });
  const selected = items.find((s) => s.id === selectedId) ?? (
    deepLinkQ.data && selectedId === deepLinkId
      ? {
          ...deepLinkQ.data,
          connectivity_status: null,
          last_checked_at: null,
          tags: [],
          last_scan_at: null,
          last_scan_status: null,
          top_severity: null,
        }
      : null
  );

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

  const rightAction = (
    <ButtonGroup className="systems-actions">
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => setProbe(true)}
        disabled={probe || systemsQ.isFetching}
        aria-busy={probe || systemsQ.isFetching}
      >
        {probe ? <><Spinner /> probing {"\u2026"}</> : "refresh connectivity"}
      </Button>
      {isAdmin ? (
        <Button type="button" variant="outline" size="sm" onClick={() => setVocabOpen(true)}>
          manage tags
        </Button>
      ) : null}
      <Button type="button" variant="outline" size="sm" onClick={() => setImportOpen(true)}>
        import CSV
      </Button>
      <Button ref={registerRef} type="button" size="sm" onClick={() => setFormMode("create")}>
        {"+ register system"}
      </Button>
    </ButtonGroup>
  );

  return (
    <section className="systems-panel" aria-label="Systems registry">
      <div className="systems-title">
        <span className="systems-title__glyph" aria-hidden="true">{"\u25a4"}</span>
        <h2 className="systems-title__label">Systems Registry</h2>
        <div className="systems-title__actions">{rightAction}</div>
      </div>

      <div className="systems-filter">
        <Field className="systems-filter__label">
          <FieldLabel htmlFor="systems-role-filter">filter by role</FieldLabel>
          <Input
            id="systems-role-filter"
            type="search"
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value)}
            placeholder="e.g. vuln-scan"
            className="systems-filter__input"
          />
        </Field>
        {roleFilter.trim() ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => setRoleFilter("")}>
            clear
          </Button>
        ) : null}
      </div>

      <div className={`systems-workspace${selected ? " has-detail" : ""}`}>
        <div className="systems-list">
            <Table className="systems-table" aria-label="Registered systems">
              <TableHeader>
                <TableRow>
                  <TableHead scope="col" aria-sort={nameDirection}>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setNameDirection((direction) => direction === "ascending" ? "descending" : "ascending")}
                      aria-label={`Sort systems by name ${nameDirection === "ascending" ? "descending" : "ascending"}`}
                    >
                      Name
                    </Button>
                  </TableHead>
                  <TableHead scope="col">Host</TableHead>
                  <TableHead scope="col">Role</TableHead>
                  <TableHead scope="col">Distro</TableHead>
                  <TableHead scope="col">Connectivity</TableHead>
                  <TableHead scope="col">Last scan</TableHead>
                  <TableHead scope="col">Top severity</TableHead>
                  <TableHead scope="col">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {systemsQ.isLoading ? (
                  <TableRow><TableCell colSpan={8}><span role="status" className="inline-flex items-center gap-2"><Spinner /> loading {"\u2026"}</span></TableCell></TableRow>
                ) : systemsQ.isError ? (
                  <TableRow><TableCell colSpan={8}>
                    <Alert variant="destructive">
                      <AlertTitle>Failed to load systems</AlertTitle>
                      <AlertDescription>{apiErrDetail(systemsQ.error)}</AlertDescription>
                      <AlertAction><Button variant="ghost" size="sm" disabled={systemsQ.isFetching} onClick={() => void systemsQ.refetch()}>Retry systems query</Button></AlertAction>
                    </Alert>
                  </TableCell></TableRow>
                ) : items.length === 0 ? (
                  <TableRow><TableCell colSpan={8}>
                    <Empty role="status"><EmptyHeader><EmptyDescription>no systems registered {"\u2014"} click "register system" to add one.</EmptyDescription></EmptyHeader></Empty>
                  </TableCell></TableRow>
                ) : items.map((s) => {
                  const isSel = selectedId === s.id;
                  const lastChecked = s.last_checked_at ? s.last_checked_at.slice(0, 19).replace("T", " ") : null;
                  return (
                    <TableRow
                      key={s.id}
                      className="systems-record"
                      data-state={isSel ? "selected" : undefined}
                      data-system-id={s.id}
                      aria-selected={isSel}
                      onClick={() => setSelectedId(s.id)}
                    >
                      <TableCell>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          data-system-select
                          id={`system-record-${s.id}`}
                          ref={(button) => {
                            if (button) inspectRefs.current.set(s.id, button);
                            else inspectRefs.current.delete(s.id);
                          }}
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
                            const table = event.currentTarget.closest("table");
                            const rows = table ? Array.from(table.querySelectorAll<HTMLButtonElement>("[data-system-select]")) : [];
                            const index = rows.indexOf(event.currentTarget);
                            const adjacent = rows[index + (event.key === "ArrowDown" ? 1 : -1)];
                            adjacent?.focus();
                          }}
                        >
                          {s.name}
                        </Button>
                      </TableCell>
                      <TableCell className="systems-record__mono">{s.host}</TableCell>
                      <TableCell className={s.role ? "systems-record__mono" : "systems-record__mono systems-missing"}>{s.role || "Not recorded"}</TableCell>
                      <TableCell>{s.distro || "Not recorded"}</TableCell>
                      <TableCell>
                        <span className="systems-record__connectivity">
                          <StatusBadge value={s.connectivity_status ?? "unknown"} tone={connectionTone(s.connectivity_status)} />
                          {lastChecked ? <span className="systems-record__metadata">{lastChecked}</span> : null}
                        </span>
                      </TableCell>
                      <TableCell className={s.last_scan_at ? undefined : "systems-missing"}>{s.last_scan_at?.slice(0, 10) || "Not recorded"}</TableCell>
                      <TableCell>{s.top_severity ? <SeverityBadge value={s.top_severity} /> : <span className="systems-missing">Not recorded</span>}</TableCell>
                      <TableCell onClick={(event) => event.stopPropagation()}>
                        <Button type="button" variant="ghost" size="sm" onClick={() => setFormMode({ edit: s })}>edit</Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
        </div>

        {selected ? (
          <aside className="systems-detail" aria-label={`System details ${selected.name}`}>
            <SystemDetailPanel
              id={selected.id}
              row={selected}
              onClose={closeDetail}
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
          onDone={(row) => { if (!row) afterDelete(); else setSelectedId(row.id); }}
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
        <Button type="button" variant="ghost" size="icon-sm" onClick={props.onClose} aria-label="close system detail">
          <span aria-hidden="true">{"\u2715"}</span>
        </Button>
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
        <Alert variant="destructive"><AlertTitle>Could not load system details</AlertTitle><AlertDescription>{apiErrDetail(detailQ.error)}</AlertDescription></Alert>
      ) : null}

      <ButtonGroup className="systems-actions">
        <Button type="button" variant="outline" size="sm" onClick={props.onEdit}>edit</Button>
        <AlertDialog>
          <AlertDialogTrigger render={<Button type="button" variant="destructive" size="sm" disabled={del.isPending} />}>
            delete
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete {props.row.name}?</AlertDialogTitle>
              <AlertDialogDescription>The system will be removed from the registry. Recorded findings remain available.</AlertDialogDescription>
            </AlertDialogHeader>
            {del.isError ? <Alert variant="destructive"><AlertDescription>{apiErrDetail(del.error)}</AlertDescription></Alert> : null}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={del.isPending}>cancel</AlertDialogCancel>
              <AlertDialogAction variant="destructive" disabled={del.isPending} onClick={doDelete}>
                {del.isPending ? "deleting \u2026" : "confirm"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </ButtonGroup>
      {del.isError ? <Alert variant="destructive"><AlertTitle>Delete failed</AlertTitle><AlertDescription>{apiErrDetail(del.error)}</AlertDescription></Alert> : null}

      {canAssign ? (
        <section className="systems-detail__section" aria-label="System tags">
          <h3 className="systems-detail__section-title">tags</h3>
          <div className="systems-tags">
            {tagsQ.isLoading ? (
              <span className="systems-muted inline-flex items-center gap-2" role="status"><Spinner /> loading {"\u2026"}</span>
            ) : tagsQ.isError ? (
              <Alert variant="destructive"><AlertDescription>could not load tags {"\u2014"} {apiErrDetail(tagsQ.error)}</AlertDescription></Alert>
            ) : (tagsQ.data ?? []).length === 0 ? (
              <span className="systems-muted">no tags assigned.</span>
            ) : (tagsQ.data ?? []).map((t) => (
              <Badge key={t.id} variant="secondary" className="systems-tag">
                <span>{t.tag_key + (t.tag_value ? "=" + t.tag_value : "")}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  title="remove tag"
                  onClick={() => delTag.mutate(t.id, {
                    onSuccess: () => toast.success(`tag ${t.tag_key} deleted`),
                  })}
                  disabled={delTag.isPending}
                  className="systems-tag__remove"
                  aria-label={`remove tag ${t.tag_key}`}
                >
                  <span aria-hidden="true">{"\u2715"}</span>
                </Button>
              </Badge>
            ))}
          </div>
          <div className="systems-tag-form">
            {isAdmin ? (
              <Select
                value={newKey || null}
                onValueChange={(value: string | null) => { setNewKey(value ?? ""); setAssignError(null); }}
              >
                <SelectTrigger className="systems-tag-form__key" aria-label="tag key"><SelectValue placeholder="select tag key …" /></SelectTrigger>
                <SelectContent>
                  {(vocabQ.data ?? []).map((v) => <SelectItem key={v.id} value={v.tag_key}>{v.tag_key}</SelectItem>)}
                </SelectContent>
              </Select>
            ) : (
              <Input
                type="text"
                value={newKey}
                onChange={(e) => { setNewKey(e.target.value); setAssignError(null); }}
                placeholder="tag key"
                className="systems-tag-form__key"
                aria-label="tag key"
              />
            )}
            <Input
              type="text"
              value={newValue}
              onChange={(e) => setNewValue(e.target.value)}
              placeholder="value (optional)"
              className="systems-tag-form__value"
              aria-label="tag value"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={doAssign}
              disabled={assign.isPending || newKey.trim() === ""}
              aria-busy={assign.isPending}
            >
              {assign.isPending ? "assigning \u2026" : "assign"}
            </Button>
          </div>
          {assignError ? (
            <Alert variant="destructive">
              <AlertDescription>{assignError}</AlertDescription>
              {isAdmin && assign422 ? (
                <AlertAction><Button type="button" variant="ghost" size="sm" onClick={props.onOpenVocabulary}>manage vocabulary</Button></AlertAction>
              ) : null}
            </Alert>
          ) : null}
          {delTag.isError ? (
            <Alert variant="destructive"><AlertDescription>remove failed {"\u2014"} {apiErrDetail(delTag.error)}</AlertDescription></Alert>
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
            <span className="systems-muted inline-flex items-center gap-2" role="status"><Spinner /> loading {"\u2026"}</span>
          ) : findingsQ.isError ? (
            <Alert variant="destructive"><AlertDescription>could not load findings {"\u2014"} {apiErrDetail(findingsQ.error)}</AlertDescription></Alert>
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
            <span className="systems-muted inline-flex items-center gap-2" role="status"><Spinner /> loading {"\u2026"}</span>
          ) : scansQ.isError ? (
            <Alert variant="destructive"><AlertDescription>could not load scans {"\u2014"} {apiErrDetail(scansQ.error)}</AlertDescription></Alert>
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
