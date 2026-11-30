import { Fragment, useMemo, useState } from "react";
import type { ReactElement } from "react";

import { useAuth } from "../api/auth";
import { useForensicsProjects } from "../api/forensicsRail";
import type { RailRow } from "../api/forensicsRail";
import { useInvestigations } from "../api/hooks";
import { useMalwareInvestigations } from "../api/malwareHooks";
import type { LeftRailProps } from "./contract";
import { shortCaseId } from "./ids";
import { ADMIN_CATS, GOD_TIER_ADMIN_ITEMS, MODULES } from "./nav";
import { selectRailRows } from "./railRows";

const GOD_TIER_ONLY: Record<string, true> = Object.fromEntries(GOD_TIER_ADMIN_ITEMS.map((label) => [label, true]));

function toneForStatus(status: string | undefined | null): string {
  const s = (status ?? "").toLowerCase();
  if (s === "running" || s === "active") return "tone-live";
  if (s === "review" || s === "triage") return "tone-info";
  if (s === "completed" || s === "shipped" || s === "resolved" || s === "done") {
    return "tone-ok";
  }
  if (s === "failed") return "tone-err";
  if (s === "paused") return "tone-warn";
  return "tone-muted";
}

export default function LeftRail(props: LeftRailProps): ReactElement {
  // God-tier entries (reconcile, cross-team heatmap) are hidden from
  // team-scoped admins; the backend refuses them anyway (TEAM-06).
  const godTier = useAuth((s) => s.user?.role === "admin" && !s.user?.team_id);
  const {
    moduleId,
    activeRegistryKey,
    onSelectModule,
    bound,
    onBind,
    pagesOpen,
    onTogglePages,
    adminOpen,
    onToggleAdmin,
    onOpenIntake,
    onOpenSettings,
    onOpenPage,
  } = props;

  const activeModule = MODULES.find((m) => m.id === moduleId) ?? MODULES[0];
  // Every hook runs unconditionally so hook order is stable across module
  // switches; a per-module `source` selection below picks which one drives
  // the rail. The vulnerability and pentest modules have no per-case list endpoint --
  // it renders an honest empty state instead of borrowing VR data.
  const vrInvestigations = useInvestigations();
  const malwareInvestigations = useMalwareInvestigations();
  const forensicsProjects = useForensicsProjects();

  const source: { data?: RailRow[]; isLoading: boolean; isError: boolean } =
    moduleId === "malware"
      ? malwareInvestigations
      : moduleId === "forensics"
        ? forensicsProjects
        : moduleId === "vulnerability" || moduleId === "pentest"
          ? { data: [], isLoading: false, isError: false }
          : vrInvestigations;

  const [pinned, setPinned] = useState<string[]>([]);
  // Per-category collapse state for the admin block. Empty on mount so every
  // category renders header-only on first open (a compact map of what exists);
  // reset whenever the whole admin block is toggled so reopening returns to the
  // all-collapsed default.
  const [adminCatOpen, setAdminCatOpen] = useState<Record<string, boolean>>({});

  const rows: RailRow[] = useMemo(() => {
    // The rail is a live worklist, not a full catalogue: live work plus
    // anything pinned/favorited (see selectRailRows). Forensics `analyzing`
    // projects count as live; `ready` stays hidden unless pinned.
    return selectRailRows(source.data ?? [], pinned, moduleId);
  }, [source.data, pinned, moduleId]);

  // Per-module honest empty-state copy. Vulnerability and pentest have no case
  // list; the windows opened from the PAGES section above are the
  // real workflow.
  const emptyLabel =
    moduleId === "vulnerability"
      ? "no advisories -- use the pages above"
      : moduleId === "pentest"
        ? "no entries -- use the pages above"
        : moduleId === "forensics"
          ? "no cases yet"
          : "no investigations yet";

  return (
    <div className="rail-content">
      <div className="rail-header">
        <span className="rail-label">module</span>
      </div>

      <nav className="rail-modules" aria-label="Modules">
        {MODULES.map((m) => {
          const on = m.id === moduleId;
          return (
            <button
              key={m.id}
              type="button"
              className={`rail-module${on ? " is-active" : ""}`}
              aria-current={on ? "page" : undefined}
              title={m.label}
              onClick={() => onSelectModule(m.id)}
            >
              <span className="rail-module-marker" aria-hidden="true" />
              {m.id}
            </button>
          );
        })}
      </nav>

      {activeModule.pages.length > 0 ? (
        <section className="rail-pages" aria-label="Module pages">
          <button
            type="button"
            className="rail-section-button"
            aria-expanded={pagesOpen}
            aria-controls="rail-module-pages"
            onClick={onTogglePages}
          >
            <span className="rail-disclosure" aria-hidden="true">{pagesOpen ? "\u25bc" : "\u25b6"}</span>
            pages
          </button>
          <div id="rail-module-pages" className="rail-page-list" hidden={!pagesOpen}>
            {activeModule.pages.map((p, i) => {
              const prevGroup = i > 0 ? activeModule.pages[i - 1]?.group : undefined;
              const showGroup = p.group != null && p.group !== prevGroup;
              const section = p.href ? p.href.split("#")[1] ?? p.id : p.id;
              const registryKey = `${activeModule.id}:${section.split(":")[0] ?? section}`;
              const on = activeRegistryKey === registryKey;
              return (
                <Fragment key={p.id}>
                  {showGroup ? <div className="rail-page-group">{p.group}</div> : null}
                  <button
                    type="button"
                    className={`rail-page${on ? " is-active" : ""}`}
                    aria-current={on ? "page" : undefined}
                    onClick={() => onOpenPage(activeModule.id, section, p.label)}
                  >
                    <span className="rail-page-marker" aria-hidden="true" />
                    {p.label}
                  </button>
                </Fragment>
              );
            })}
          </div>
        </section>
      ) : null}

      <div className="rail-header">
        <span className="rail-label">{activeModule.noun}</span>
        <button
          type="button"
          className="button-primary rail-new-work"
          aria-label={`Open new work intake for ${activeModule.label}`}
          onClick={() => onOpenIntake()}
        >
          <span aria-hidden="true">+</span>
          new
        </button>
      </div>

      <div className="rail-list">
        {source.isLoading ? (
          <div className="rail-empty" role="status">loading...</div>
        ) : source.isError ? (
          <div className="rail-empty" role="status">unavailable</div>
        ) : rows.length === 0 ? (
          <div className="rail-empty">{emptyLabel}</div>
        ) : (
          rows.map((inv) => {
            const isPinned = pinned.includes(inv.id) || Boolean(inv.is_favorite);
            const isActive = bound?.id === inv.id;
            const tone = toneForStatus(inv.status);
            const caseId = shortCaseId(activeModule.id, inv.id);
            return (
              <div
                key={inv.id}
                className={`rail-row${isActive ? " is-active" : ""}${isPinned ? " is-pinned" : ""}`}
              >
                <button
                  type="button"
                  className="rail-row-main"
                  aria-pressed={isActive}
                  aria-label={`${isActive ? "Unbind" : "Bind and open"} ${inv.title} (${caseId})`}
                  title={isActive ? "Activate to unbind investigation" : "Activate to bind and open investigation"}
                  onClick={() => {
                    if (isActive) {
                      onBind(null);
                    } else {
                      onBind({ id: inv.id, title: inv.title });
                    }
                  }}
                >
                  <span className="rail-row-line">
                    <span className={`status-icon ${tone}`} aria-hidden="true" />
                    <span className="rail-row-id">{caseId}</span>
                    {isActive ? <span className="rail-row-bound">bound</span> : null}
                    <span className={`rail-row-state ${tone}`}>{(inv.status ?? "").toUpperCase()}</span>
                  </span>
                  <span className="rail-row-title">{inv.title}</span>
                </button>
                <div className="rail-row-actions">
                  <button
                    type="button"
                    className="rail-row-pin"
                    aria-label={`Toggle pin for ${inv.title} (${caseId})`}
                    aria-pressed={isPinned}
                    onClick={() => {
                      setPinned((prev) =>
                        prev.includes(inv.id)
                          ? prev.filter((x) => x !== inv.id)
                          : [...prev, inv.id],
                      );
                    }}
                  >
                    {isPinned ? "\u25c6 pin" : "\u25c7"}
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      <div className="rail-footer">
        <button
          type="button"
          className="rail-section-button"
          aria-expanded={adminOpen}
          aria-controls="rail-admin-pages"
          onClick={() => {
            setAdminCatOpen({});
            onToggleAdmin();
          }}
        >
          <span className="rail-disclosure" aria-hidden="true">{adminOpen ? "\u25bc" : "\u25b6"}</span>
          admin settings
        </button>
        <div id="rail-admin-pages" className="rail-page-list" hidden={!adminOpen}>
          {ADMIN_CATS.map((g) => {
            const catExpanded = Boolean(adminCatOpen[g.cat]);
            return (
              <Fragment key={g.cat}>
                <button
                  type="button"
                  className="rail-section-button rail-admin-category"
                  aria-expanded={catExpanded}
                  onClick={() =>
                    setAdminCatOpen((prev) => ({ ...prev, [g.cat]: !prev[g.cat] }))
                  }
                >
                  <span className="rail-disclosure" aria-hidden="true">{catExpanded ? "\u25bc" : "\u25b6"}</span>
                  {g.cat}
                </button>
                <div className="rail-page-list" hidden={!catExpanded}>
                  {g.items
                    .filter((label) => godTier || !GOD_TIER_ONLY[label])
                    .map((label) => {
                      const pageId = label.replace(/\s+/g, "-");
                      const on = activeRegistryKey === `admin:${pageId}`;
                      return (
                        <button
                          key={`${g.cat}:${label}`}
                          type="button"
                          className={`rail-page${on ? " is-active" : ""}`}
                          aria-current={on ? "page" : undefined}
                          onClick={() => onOpenPage("admin", pageId, label)}
                        >
                          <span className="rail-page-marker" aria-hidden="true" />
                          {label}
                        </button>
                      );
                    })}
                </div>
              </Fragment>
            );
          })}
        </div>

        <button type="button" className="rail-section-button" onClick={onOpenSettings}>
          <span className="rail-disclosure" aria-hidden="true">{"\u2699"}</span>
          user settings
        </button>
      </div>
    </div>
  );
}
