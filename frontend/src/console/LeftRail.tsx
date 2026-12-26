import { Fragment, useId, useMemo, useState } from "react";
import type { CSSProperties, ReactElement } from "react";

import { useAuth } from "../api/auth";
import { useForensicsProjects } from "../api/forensicsRail";
import type { RailRow } from "../api/forensicsRail";
import { useInvestigations } from "../api/hooks";
import { useMalwareInvestigations } from "../api/malwareHooks";
import type { LeftRailProps } from "./contract";
import { shortCaseId } from "./ids";
import { ADMIN_CATS, GOD_TIER_ADMIN_ITEMS, MODULES } from "./nav";

const GOD_TIER_ONLY: Record<string, true> = Object.fromEntries(GOD_TIER_ADMIN_ITEMS.map((label) => [label, true]));

function toneForStatus(status: string | undefined | null): string {
  const s = (status ?? "").toLowerCase();
  if (s === "running" || s === "active") return "var(--status-ok)";
  if (s === "review" || s === "triage") return "var(--status-info)";
  if (s === "completed" || s === "shipped" || s === "resolved" || s === "done") {
    return "var(--text-faint)";
  }
  if (s === "failed" || s === "paused") return "var(--status-warn)";
  return "var(--text-faint)";
}

export default function LeftRail(props: LeftRailProps): ReactElement {
  // God-tier entries (reconcile, cross-team heatmap) are hidden from
  // team-scoped admins; the backend refuses them anyway (TEAM-06).
  const godTier = useAuth((s) => s.user?.role === "admin" && !s.user?.team_id);
  const {
    moduleId,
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
  const railId = useId();
  // Every hook runs unconditionally so hook order is stable across module
  // switches; a per-module `source` selection below picks which one drives
  // the rail. The vulnerability module has no per-case list endpoint --
  // it renders an honest empty state instead of borrowing VR data.
  const vrInvestigations = useInvestigations();
  const malwareInvestigations = useMalwareInvestigations();
  const forensicsProjects = useForensicsProjects();

  const source: { data?: RailRow[]; isLoading: boolean; isError: boolean } =
    moduleId === "malware"
      ? malwareInvestigations
      : moduleId === "forensics"
        ? forensicsProjects
        : moduleId === "vulnerability"
          ? { data: [], isLoading: false, isError: false }
          : vrInvestigations;

  const [pinned, setPinned] = useState<string[]>([]);
  // Per-category collapse state for the admin block. Empty on mount so every
  // category renders header-only on first open (a compact map of what exists);
  // reset whenever the whole admin block is toggled so reopening returns to the
  // all-collapsed default.
  const [adminCatOpen, setAdminCatOpen] = useState<Record<string, boolean>>({});

  const rows: RailRow[] = useMemo(() => {
    const raw = source.data ?? [];
    // The rail is a live worklist, not a full catalogue: show only what needs
    // eyes on it -- currently-running investigations plus anything explicitly
    // pinned/favorited. Completed/paused/failed rows are reachable from the
    // investigations page, so they stay out of the rail. Pinned first, then by
    // activity (branches weigh heavily, then messages) so the data-rich cases
    // sit at the top. For forensics the hook synthesises branch/message counts
    // from evidence + investigation + lead counts.
    const score = (v: RailRow): number =>
      (v.branch_count ?? 0) * 1000 + (v.message_count ?? 0);
    const isPinned = (v: RailRow): boolean => pinned.includes(v.id) || Boolean(v.is_favorite);
    const isRunning = (v: RailRow): boolean => {
      const s = (v.status ?? "").toLowerCase();
      return s === "running" || s === "active";
    };
    return raw
      .filter((v) => isRunning(v) || isPinned(v))
      .sort((a, b) => {
        const ap = isPinned(a) ? 1 : 0;
        const bp = isPinned(b) ? 1 : 0;
        if (ap !== bp) return bp - ap;
        return score(b) - score(a);
      })
      .slice(0, 40);
  }, [source.data, pinned]);

  // Per-module honest empty-state copy. Vulnerability has no case list; the
  // scan/findings/systems windows opened from the PAGES section above are the
  // real workflow.
  const emptyLabel =
    moduleId === "vulnerability"
      ? "No advisories. Use the module pages above."
      : moduleId === "forensics"
        ? "No cases yet."
        : "No active or pinned investigations yet.";

  return (
    <aside className="left-rail" aria-label={`${activeModule.label} workspace navigation`}>
      <section aria-labelledby={`${railId}-modules`}>
        <div className="rail-module-header">
          <h2 className="rail-heading" id={`${railId}-modules`}>Module</h2>
        </div>
        <nav className="rail-modules" aria-label="Modules">
          {MODULES.map((module) => {
            const active = module.id === moduleId;
            return (
              <button
                key={module.id}
                className="rail-module-button"
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => onSelectModule(module.id)}
              >
                <span className="rail-dot" aria-hidden="true" />
                {module.label}
              </button>
            );
          })}
        </nav>
      </section>

      {activeModule.pages.length > 0 ? (
        <section className="rail-pages" aria-label="Module pages">
          <button
            className="rail-disclosure"
            type="button"
            aria-expanded={pagesOpen}
            aria-controls={`${railId}-pages`}
            onClick={onTogglePages}
          >
            <span aria-hidden="true">{pagesOpen ? "▾" : "▸"}</span>
            Pages
          </button>
          {pagesOpen ? (
            <div className="rail-page-list" id={`${railId}-pages`} role="region" aria-label={`${activeModule.label} pages`} tabIndex={0}>
              {activeModule.pages.map((page, index) => {
                const previousGroup = index > 0 ? activeModule.pages[index - 1]?.group : undefined;
                const showGroup = page.group != null && page.group !== previousGroup;
                return (
                  <Fragment key={page.id}>
                    {showGroup ? <h3 className="rail-group-label">{page.group}</h3> : null}
                    <button
                      className="rail-page-button"
                      type="button"
                      onClick={() => {
                        const section = page.href ? page.href.split("#")[1] ?? page.id : page.id;
                        onOpenPage(activeModule.id, section, page.label);
                      }}
                    >
                      <span className="rail-page-marker" aria-hidden="true" />
                      {page.label}
                    </button>
                  </Fragment>
                );
              })}
            </div>
          ) : null}
        </section>
      ) : null}

      <div className="rail-cases-header">
        <h2 className="rail-section-heading">{activeModule.noun}</h2>
        <button className="rail-new-button" type="button" onClick={() => onOpenIntake()}>
          + New
        </button>
      </div>

      <div
        className="rail-cases"
        role={!source.isLoading && !source.isError && rows.length > 0 ? "list" : undefined}
        aria-label={activeModule.noun}
        tabIndex={0}
      >
        {source.isLoading ? (
          <p className="rail-message" role="status">Loading…</p>
        ) : source.isError ? (
          <p className="rail-message" role="alert">This worklist is unavailable. Use the module pages to retry.</p>
        ) : rows.length === 0 ? (
          <p className="rail-message">{emptyLabel}</p>
        ) : (
          rows.map((investigation) => {
            const isPinned = pinned.includes(investigation.id) || Boolean(investigation.is_favorite);
            const isActive = bound?.id === investigation.id;
            const caseStyle = { "--case-tone": toneForStatus(investigation.status) } as CSSProperties;
            return (
              <article
                key={investigation.id}
                className={`rail-case${isPinned ? " rail-case--pinned" : ""}${isActive ? " rail-case--active" : ""}`}
                role="listitem"
                style={caseStyle}
              >
                <button
                  className="rail-case-main"
                  type="button"
                  aria-pressed={isActive}
                  title={isActive ? "Unbind this investigation" : "Bind and open this investigation"}
                  onClick={() => {
                    if (isActive) {
                      onBind(null);
                    } else {
                      onBind({ id: investigation.id, title: investigation.title });
                    }
                  }}
                >
                  <span className="rail-case-top">
                    <span className="rail-case-id">{shortCaseId(activeModule.id, investigation.id)}</span>
                    {isActive ? <span className="rail-bound">Bound</span> : null}
                    <span className="rail-case-status">{investigation.status || "Unknown"}</span>
                  </span>
                  <span className="rail-case-title">{investigation.title}</span>
                </button>
                <button
                  className="rail-pin"
                  type="button"
                  aria-label={`${isPinned ? "Unpin" : "Pin"} ${investigation.title}`}
                  aria-pressed={isPinned}
                  onClick={() => {
                    setPinned((current) =>
                      current.includes(investigation.id)
                        ? current.filter((id) => id !== investigation.id)
                        : [...current, investigation.id],
                    );
                  }}
                >
                  {isPinned ? "Pinned" : "Pin"}
                </button>
              </article>
            );
          })
        )}
      </div>

      <section className="rail-admin" aria-label="Administration">
        <button
          className="rail-disclosure"
          type="button"
          aria-expanded={adminOpen}
          aria-controls={`${railId}-admin`}
          onClick={() => {
            setAdminCatOpen({});
            onToggleAdmin();
          }}
        >
          <span aria-hidden="true">{adminOpen ? "▾" : "▸"}</span>
          Admin settings
        </button>
        {adminOpen ? (
          <div className="rail-admin-list" id={`${railId}-admin`} role="region" aria-label="Admin settings" tabIndex={0}>
            {ADMIN_CATS.map((group, groupIndex) => {
              const expanded = Boolean(adminCatOpen[group.cat]);
              const categoryId = `${railId}-admin-${groupIndex}`;
              return (
                <Fragment key={group.cat}>
                  <button
                    className="rail-disclosure rail-category-button"
                    type="button"
                    aria-expanded={expanded}
                    aria-controls={categoryId}
                    onClick={() => setAdminCatOpen((current) => ({ ...current, [group.cat]: !current[group.cat] }))}
                  >
                    <span aria-hidden="true">{expanded ? "▾" : "▸"}</span>
                    {group.cat}
                  </button>
                  {expanded ? (
                    <div id={categoryId}>
                      {group.items
                        .filter((label) => godTier || !GOD_TIER_ONLY[label])
                        .map((label) => (
                          <button
                            key={`${group.cat}:${label}`}
                            className="rail-page-button"
                            type="button"
                            onClick={() => onOpenPage("admin", label.replace(/\s+/g, "-"), label)}
                          >
                            <span className="rail-page-marker" aria-hidden="true" />
                            {label}
                          </button>
                        ))}
                    </div>
                  ) : null}
                </Fragment>
              );
            })}
          </div>
        ) : null}
      </section>

      <button className="rail-settings" type="button" onClick={onOpenSettings}>
        <svg
          className="rail-settings-icon"
          aria-hidden="true"
          viewBox="0 0 24 24"
          width="16"
          height="16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <circle cx="12" cy="12" r="3" />
          <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.38a2 2 0 0 0-.73-2.73l-.15-.09a2 2 0 0 1-1-1.74v-.51a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2Z" />
        </svg>
        User settings
      </button>
    </aside>
  );
}
