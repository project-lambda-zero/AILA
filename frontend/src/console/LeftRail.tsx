import { Button, IconButton, SideNav, SideNavItems, SideNavLink, SideNavMenu } from "@carbon/react";
import { Add, Pin, PinFilled, Settings } from "@carbon/icons-react";
import { Fragment, useEffect, useMemo, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, ReactElement } from "react";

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
const PIN_STORAGE_PREFIX = "aila.navigation.pins.v1";

function pinStorageKey(userId: string | null | undefined): string | null {
  return userId ? `${PIN_STORAGE_PREFIX}.${encodeURIComponent(userId)}` : null;
}

function readPinned(key: string | null): string[] {
  if (!key || typeof window === "undefined") return [];
  try {
    const serialized = window.localStorage.getItem(key);
    if (!serialized) return [];
    const value: unknown = JSON.parse(serialized);
    if (!Array.isArray(value)) return [];
    return [...new Set(value.filter((id): id is string => typeof id === "string"))];
  } catch {
    return [];
  }
}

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

function isOwnMenuTrigger(
  event: ReactMouseEvent<HTMLLIElement> | ReactKeyboardEvent<HTMLLIElement>,
): boolean {
  const trigger = event.currentTarget.firstElementChild;
  return trigger instanceof HTMLButtonElement && event.target instanceof Node && trigger.contains(event.target);
}

function synchronizeMenuEscape(
  event: ReactKeyboardEvent<HTMLLIElement>,
  expanded: boolean,
  onToggle: () => void,
): void {
  if (event.key !== "Escape") return;
  if (!isOwnMenuTrigger(event)) {
    // Carbon closes a menu on Escape from any descendant. Keep its internal
    // state aligned with the rail's state when a page action owns the key.
    event.preventDefault();
    return;
  }
  if (expanded) onToggle();
}

export default function LeftRail(props: LeftRailProps): ReactElement {
  // God-tier entries (reconcile, cross-team heatmap) are hidden from
  // team-scoped admins; the backend refuses them anyway (TEAM-06).
  const godTier = useAuth((s) => s.user?.role === "admin" && !s.user?.team_id);
  const userId = useAuth((s) => s.user?.id);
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

  const storageKey = pinStorageKey(userId);
  const [pinState, setPinState] = useState(() => ({
    key: storageKey,
    value: readPinned(storageKey),
  }));

  // Reset before exposing or writing another user's pins during an in-place
  // account switch. A missing identity never falls back to a shared key.
  if (pinState.key !== storageKey) {
    setPinState({ key: storageKey, value: readPinned(storageKey) });
  }
  const pinned = pinState.key === storageKey ? pinState.value : readPinned(storageKey);

  useEffect(() => {
    if (!storageKey || pinState.key !== storageKey || typeof window === "undefined") return;
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(pinState.value));
    } catch {
      // Pins remain usable for this mount when storage is unavailable.
    }
  }, [pinState, storageKey]);

  const setPinned = (update: (previous: string[]) => string[]): void => {
    setPinState((current) => {
      const previous = current.key === storageKey ? current.value : readPinned(storageKey);
      return { key: storageKey, value: update(previous) };
    });
  };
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

  const toggleAdmin = (): void => {
    setAdminCatOpen({});
    onToggleAdmin();
  };
  const toggleAdminCategory = (category: string): void => {
    setAdminCatOpen((current) => ({ ...current, [category]: !current[category] }));
  };

  return (
    <SideNav
      className="rail-content rail-side-nav"
      aria-label="Workspace navigation"
      expanded
      isFixedNav
      isChildOfHeader={false}
      addFocusListeners={false}
      addMouseListeners={false}
    >
      <div className="rail-header">
        <span className="rail-label">module</span>
      </div>

      <SideNavItems className="rail-modules">
        {MODULES.map((module) => {
          const active = module.id === moduleId;
          return (
            <SideNavLink
              key={module.id}
              as="button"
              type="button"
              className={`rail-module${active ? " is-active" : ""}`}
              isActive={active}
              title={module.label}
              onClick={() => onSelectModule(module.id)}
            >
              {module.id}
            </SideNavLink>
          );
        })}
      </SideNavItems>

      {activeModule.pages.length > 0 ? (
        <section className="rail-pages" aria-label="Module pages">
          <SideNavItems>
            <SideNavMenu
              title="pages"
              defaultExpanded={pagesOpen}
              onClick={(event) => {
                if (isOwnMenuTrigger(event)) onTogglePages();
              }}
              onKeyDown={(event) => synchronizeMenuEscape(event, pagesOpen, onTogglePages)}
            >
              {pagesOpen ? activeModule.pages.map((page, index) => {
                const previousGroup = index > 0 ? activeModule.pages[index - 1]?.group : undefined;
                const showGroup = page.group != null && page.group !== previousGroup;
                const section = page.href ? page.href.split("#")[1] ?? page.id : page.id;
                const registryKey = `${activeModule.id}:${section.split(":")[0] ?? section}`;
                const active = activeRegistryKey === registryKey;
                return (
                  <Fragment key={page.id}>
                    {showGroup ? <li className="rail-page-group">{page.group}</li> : null}
                    <SideNavLink
                      as="button"
                      type="button"
                      className={`rail-page${active ? " is-active" : ""}`}
                      isActive={active}
                      onClick={() => onOpenPage(activeModule.id, section, page.label)}
                    >
                      {page.label}
                    </SideNavLink>
                  </Fragment>
                );
              }) : null}
            </SideNavMenu>
          </SideNavItems>
        </section>
      ) : null}

      <div className="rail-header">
        <span className="rail-label">{activeModule.noun}</span>
        <Button
          type="button"
          kind="primary"
          size="sm"
          renderIcon={Add}
          className="rail-new-work"
          aria-label={`Open new work intake for ${activeModule.label}`}
          onClick={() => onOpenIntake()}
        >
          new
        </Button>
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
                  <IconButton
                    type="button"
                    kind="ghost"
                    size="sm"
                    className="rail-row-pin"
                    label={`Toggle pin for ${inv.title} (${caseId})`}
                    aria-label={`Toggle pin for ${inv.title} (${caseId})`}
                    aria-pressed={isPinned}
                    onClick={() => {
                      setPinned((previous) =>
                        previous.includes(inv.id)
                          ? previous.filter((id) => id !== inv.id)
                          : [...previous, inv.id],
                      );
                    }}
                  >
                    {isPinned ? <PinFilled size={16} /> : <Pin size={16} />}
                  </IconButton>
                </div>
              </div>
            );
          })
        )}
      </div>

      <div className="rail-footer">
        <SideNavItems>
          <SideNavMenu
            id="rail-admin-pages"
            title="admin settings"
            defaultExpanded={adminOpen}
            onClick={(event) => {
              if (isOwnMenuTrigger(event)) toggleAdmin();
            }}
            onKeyDown={(event) => synchronizeMenuEscape(event, adminOpen, toggleAdmin)}
          >
            {adminOpen ? ADMIN_CATS.map((group) => {
              const expanded = Boolean(adminCatOpen[group.cat]);
              return (
                <SideNavMenu
                  key={group.cat}
                  title={group.cat}
                  className="rail-admin-category"
                  defaultExpanded={expanded}
                  onClick={(event) => {
                    if (isOwnMenuTrigger(event)) toggleAdminCategory(group.cat);
                  }}
                  onKeyDown={(event) => synchronizeMenuEscape(event, expanded, () => toggleAdminCategory(group.cat))}
                >
                  {expanded ? group.items
                    .filter((label) => godTier || !GOD_TIER_ONLY[label])
                    .map((label) => {
                      const pageId = label.replace(/\s+/g, "-");
                      const active = activeRegistryKey === `admin:${pageId}`;
                      return (
                        <SideNavLink
                          key={`${group.cat}:${label}`}
                          as="button"
                          type="button"
                          className={`rail-page${active ? " is-active" : ""}`}
                          isActive={active}
                          onClick={() => onOpenPage("admin", pageId, label)}
                        >
                          {label}
                        </SideNavLink>
                      );
                    }) : null}
                </SideNavMenu>
              );
            }) : null}
          </SideNavMenu>
          <SideNavLink
            as="button"
            type="button"
            className="rail-user-settings"
            renderIcon={Settings}
            onClick={onOpenSettings}
          >
            user settings
          </SideNavLink>
        </SideNavItems>
      </div>
    </SideNav>
  );
}
