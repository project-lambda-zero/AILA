import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";
import { Pin, Plus, Settings } from "lucide-react";

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useAuth } from "../api/auth";
import { useForensicsProjects } from "../api/forensicsRail";
import type { RailRow } from "../api/forensicsRail";
import { useInvestigations } from "../api/hooks";
import { useMalwareInvestigations } from "../api/malwareHooks";
import type { LeftRailProps } from "./contract";
import { shortCaseId } from "./ids";
import { ADMIN_CATS, MODULES, canAccessAdminItem, moduleLabel } from "./nav";
import { selectRailRows } from "./railRows";
import type { Workstream } from "./workstreams/model";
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
  if (s === "paused") return "tone-info";
  if (s === "stalled") return "tone-warn";
  return "tone-muted";
}

export type LeftRailComponentProps = LeftRailProps & {
  workstreams: Workstream[];
  activeWorkstreamId: string | null;
  onRestorePage: (workstreamId: string) => void;
};

export default function LeftRail(props: LeftRailComponentProps): ReactElement {
  // God-tier entries (reconcile, cross-team heatmap) are hidden from
  // team-scoped admins; the backend refuses them anyway (TEAM-06).
  const godTier = useAuth((s) => s.user?.role === "admin" && !s.user?.team_id);
  const isAdmin = useAuth((s) => s.user?.role === "admin");
  const capability = { isAdmin, isPlatformAdmin: godTier };
  const adminCats = ADMIN_CATS
    .map((group) => ({ ...group, items: group.items.filter((label) => canAccessAdminItem(label, capability)) }))
    .filter((group) => group.items.length > 0);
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
    workstreams,
    activeWorkstreamId,
    onRestorePage,
  } = props;

  const activeModule = MODULES.find((m) => m.id === moduleId) ?? MODULES[0];
  const hasActiveModulePage = activeModule.pages.some((page) => {
    const section = page.href ? page.href.split("#")[1] ?? page.id : page.id;
    return activeRegistryKey === `${activeModule.id}:${section.split(":")[0] ?? section}`;
  });
  const pagesExpanded = pagesOpen || hasActiveModulePage;
  const activeAdminCategory = adminCats.find((group) => group.items
    .some((label) => activeRegistryKey === `admin:${label.replace(/\s+/g, "-")}`))?.cat ?? null;
  const adminExpanded = adminOpen || activeAdminCategory !== null;
  const livePages = workstreams.filter((workstream) => workstream.page !== null);
  // All hooks remain in stable order, but only the selected module's source is
  // enabled. Previously visited sources retain their TanStack cache.
  const vrInvestigations = useInvestigations(moduleId !== "malware" && moduleId !== "forensics" && moduleId !== "vulnerability" && moduleId !== "pentest");
  const malwareInvestigations = useMalwareInvestigations(moduleId === "malware");
  const forensicsProjects = useForensicsProjects(moduleId === "forensics");

  const source: { data?: RailRow[]; isLoading: boolean; isError: boolean } =
    moduleId === "malware"
      ? malwareInvestigations
      : moduleId === "forensics"
        ? forensicsProjects
        : moduleId === "vulnerability" || moduleId === "pentest"
          ? { data: [], isLoading: false, isError: false }
          : vrInvestigations;

  const storageKey = pinStorageKey(userId);
  const [pinState, setPinState] = useState(() => ({ key: storageKey, value: readPinned(storageKey) }));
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
  const adminScrollRef = useRef<HTMLDivElement>(null);
  const [adminOverflow, setAdminOverflow] = useState(false);
  const [openPagesOpen, setOpenPagesOpen] = useState(true);
  const railRef = useRef<HTMLElement>(null);
  const openPagesExpanded = openPagesOpen || livePages.some((workstream) =>
    workstream.id === activeWorkstreamId && workstream.activeSurface === "page",
  );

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

  useEffect(() => {
    if (!adminExpanded) {
      setAdminOverflow(false);
      return;
    }
    const element = adminScrollRef.current;
    if (!element) return;
    const update = () => setAdminOverflow(
      element.scrollHeight > element.clientHeight + 1
      && element.scrollTop + element.clientHeight < element.scrollHeight - 1,
    );
    update();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(element);
    window.addEventListener("resize", update);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [adminExpanded, adminCatOpen, godTier]);

  useEffect(() => {
    const rail = railRef.current;
    if (!rail) return;
    const activeEntry =
      rail.querySelector<HTMLElement>('[data-rail-active-entry="open-page"]')
      ?? rail.querySelector<HTMLElement>('[data-rail-active-entry="page"]')
      ?? rail.querySelector<HTMLElement>('[data-rail-active-entry="admin-page"]')
      ?? rail.querySelector<HTMLElement>('[data-rail-active-entry="binding"]')
      ?? rail.querySelector<HTMLElement>('[data-rail-active-entry="module"]');
    if (typeof activeEntry?.scrollIntoView === "function") {
      activeEntry.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [activeRegistryKey, activeWorkstreamId, adminCatOpen, adminExpanded, moduleId, openPagesOpen, pagesExpanded, bound?.id, rows]);

  return (
    <nav
      ref={railRef}
      className="flex h-full min-h-0 w-full flex-1 flex-col overflow-y-auto bg-background text-foreground"
      aria-label="Workspace navigation"
    >
      <div className="flex min-h-12 items-center gap-2 border-b border-border px-3 py-2">
        <span className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">module</span>
      </div>

      <div className="flex flex-col py-1">
        {MODULES.map((module) => {
          const active = module.id === moduleId;
          return (
            <Button
              key={module.id}
              type="button"
              variant="ghost"
              data-rail-active-entry={active ? "module" : undefined}
              className={`h-9 w-full justify-start rounded-none border-l-[3px] px-3 font-mono text-[13px] font-normal ${active ? "border-l-primary bg-accent text-accent-foreground" : "border-l-transparent text-muted-foreground"}`}
              aria-current={active ? "page" : undefined}
              title={module.label}
              onClick={() => onSelectModule(module.id)}
            >
              {moduleLabel(module.id)}
            </Button>
          );
        })}
      </div>

      {livePages.length > 0 ? (
        <section className="shrink-0 border-t border-border" aria-label="Open pages switcher">
          <Accordion
            value={openPagesExpanded ? ["open-pages"] : []}
            onValueChange={(value) => setOpenPagesOpen(value.includes("open-pages"))}
          >
            <AccordionItem value="open-pages" className="border-0">
              <AccordionTrigger className="h-9 min-h-9 px-3 py-2 font-mono text-xs font-normal uppercase text-muted-foreground hover:no-underline">
                Open pages
              </AccordionTrigger>
              <AccordionContent className="overflow-visible px-2 pb-2">
                <ul className="grid gap-1" aria-label="Open pages">
                  {livePages.map((workstream) => {
                    const page = workstream.page;
                    if (!page) return null;
                    const active = workstream.id === activeWorkstreamId && workstream.activeSurface === "page";
                    const context = `${moduleLabel(workstream.moduleId)} / ${workstream.title} / ${page.title}`;
                    return (
                      <li key={workstream.id} className="min-w-0">
                        <Button
                          type="button"
                          variant="ghost"
                          data-rail-active-entry={active ? "open-page" : undefined}
                          className={`h-auto min-h-12 w-full min-w-0 flex-col items-start justify-center gap-0.5 whitespace-normal rounded-md px-2 py-1.5 text-left font-mono text-[13px] font-normal ${active ? "bg-accent text-accent-foreground" : "text-muted-foreground"}`}
                          aria-label={context}
                          aria-current={active ? "page" : undefined}
                          title={context}
                          onClick={() => onRestorePage(workstream.id)}
                        >
                          <span className={`break-words text-xs ${active ? "text-accent-foreground" : "text-muted-foreground"}`}>{moduleLabel(workstream.moduleId)} · {workstream.title}</span>
                          <span className="min-w-0 break-words [overflow-wrap:anywhere]">{page.title}</span>
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              </AccordionContent>
            </AccordionItem>
          </Accordion>
        </section>
      ) : null}

      {activeModule.pages.length > 0 ? (
        <section className="max-h-[230px] border-t border-border" aria-label="Module pages">
          <Accordion
            value={pagesExpanded ? ["pages"] : []}
            onValueChange={(value) => {
              if (value.includes("pages") !== pagesOpen) onTogglePages();
            }}
          >
            <AccordionItem value="pages" className="border-0">
              <AccordionTrigger className="h-9 min-h-9 px-3 py-2 font-mono text-xs font-normal uppercase text-muted-foreground hover:no-underline">
                pages
              </AccordionTrigger>
              <AccordionContent className="max-h-[190px] overflow-y-auto px-2 pb-2">
                {activeModule.pages.map((page, index) => {
                  const previousGroup = index > 0 ? activeModule.pages[index - 1]?.group : undefined;
                  const showGroup = page.group != null && page.group !== previousGroup;
                  const section = page.href ? page.href.split("#")[1] ?? page.id : page.id;
                  const registryKey = `${activeModule.id}:${section.split(":")[0] ?? section}`;
                  const active = activeRegistryKey === registryKey;
                  return (
                    <Fragment key={page.id}>
                      {showGroup ? (
                        <div className="px-2 pb-1 pt-2 text-xs uppercase tracking-[0.1em] text-muted-foreground first:pt-0">
                          {page.group}
                        </div>
                      ) : null}
                      <Button
                        type="button"
                        variant="ghost"
                        data-rail-active-entry={active ? "page" : undefined}
                        className={`h-8 w-full justify-start rounded-md px-2 font-mono text-[13px] font-normal ${active ? "bg-accent text-accent-foreground" : "text-muted-foreground"}`}
                        aria-current={active ? "page" : undefined}
                        onClick={() => onOpenPage(activeModule.id, section, page.label)}
                      >
                        {page.label}
                      </Button>
                    </Fragment>
                  );
                })}
              </AccordionContent>
            </AccordionItem>
          </Accordion>
        </section>
      ) : null}

      <div className="flex min-h-12 items-center gap-2 border-b border-border px-3 py-2">
        <span className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">{activeModule.noun}</span>
        <Button
          type="button"
          size="xs"
          className="ml-auto uppercase"
          aria-label={`Open new work intake for ${activeModule.label}`}
          onClick={() => onOpenIntake()}
        >
          <Plus aria-hidden="true" />
          new
        </Button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-2 pb-2">
        {source.isLoading ? (
          <div className="px-2 py-3 text-[13px] text-muted-foreground" role="status">loading...</div>
        ) : source.isError ? (
          <div className="px-2 py-3 text-[13px] text-muted-foreground" role="alert">This worklist is unavailable. Use the module pages to retry.</div>
        ) : rows.length === 0 ? (
          <div className="px-2 py-3 text-[13px] text-muted-foreground">{emptyLabel}</div>
        ) : (
          rows.map((inv) => {
            const isPinned = pinned.includes(inv.id) || Boolean(inv.is_favorite);
            const isActive = bound?.id === inv.id;
            const tone = toneForStatus(inv.status);
            const caseId = shortCaseId(activeModule.id, inv.id);
            return (
              <div
                key={inv.id}
                className={`grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-1 rounded-md border bg-card ${isActive ? "border-primary bg-accent/40 shadow-[inset_3px_0_0_var(--primary)]" : isPinned ? "border-primary/55" : "border-border"}`}
              >
                <Button
                  type="button"
                  variant="ghost"
                  data-rail-active-entry={isActive ? "binding" : undefined}
                  className="h-auto min-h-14 min-w-0 flex-col items-stretch justify-start gap-0 whitespace-normal rounded-md px-2 py-1.5 text-left"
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
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className={`status-icon ${tone}`} aria-hidden="true" />
                    <span className="font-mono text-xs tabular-nums text-card-foreground">{caseId}</span>
                    {isActive ? <Badge className="h-4 px-1 text-[10px] uppercase">bound</Badge> : null}
                    <span className={`ml-auto text-xs uppercase tracking-[0.04em] ${tone}`}>{(inv.status ?? "").toUpperCase()}</span>
                  </span>
                  <span className="mt-1 block min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-xs text-muted-foreground">{inv.title}</span>
                </Button>
                <div className="flex items-start pr-1 pt-1">
                  <Tooltip>
                    <TooltipTrigger
                      render={(
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          className={isPinned ? "text-primary" : "text-muted-foreground"}
                          aria-label={`Toggle pin for ${inv.title} (${caseId})`}
                          aria-pressed={isPinned}
                          onClick={() => {
                            setPinned((previous) =>
                              previous.includes(inv.id)
                                ? previous.filter((id) => id !== inv.id)
                                : [...previous, inv.id],
                            );
                          }}
                        />
                      )}
                    >
                      <Pin fill={isPinned ? "currentColor" : "none"} aria-hidden="true" />
                    </TooltipTrigger>
                    <TooltipContent side="right">{isPinned ? "Unpin" : "Pin"} {inv.title}</TooltipContent>
                  </Tooltip>
                </div>
              </div>
            );
          })
        )}
      </div>

      <div className="flex max-h-[250px] shrink-0 flex-col border-t border-border bg-background">
        {adminCats.length > 0 ? (
        <Accordion
          value={adminExpanded ? ["admin"] : []}
          onValueChange={(value) => {
            if (value.includes("admin") !== adminOpen) toggleAdmin();
          }}
        >
          <AccordionItem value="admin" className="border-0">
            <AccordionTrigger className="h-9 min-h-9 px-3 py-2 font-mono text-xs font-normal uppercase text-muted-foreground hover:no-underline">
              admin settings
            </AccordionTrigger>
            <AccordionContent className="relative px-2 pb-2">
              <div
                ref={adminScrollRef}
                role="region"
                aria-label="Admin settings pages"
                tabIndex={0}
                className="max-h-[200px] overflow-y-auto outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onScroll={(event) => {
                  const element = event.currentTarget;
                  setAdminOverflow(
                    element.scrollHeight > element.clientHeight + 1
                    && element.scrollTop + element.clientHeight < element.scrollHeight - 1,
                  );
                }}
              >
              <Accordion
                multiple
                value={adminCats.filter((group) => adminCatOpen[group.cat] || group.cat === activeAdminCategory).map((group) => group.cat)}
                onValueChange={(value: string[]) => {
                  setAdminCatOpen(Object.fromEntries(adminCats.map((group) => [group.cat, value.includes(group.cat)])));
                }}
              >
                {adminCats.map((group) => (
                  <AccordionItem key={group.cat} value={group.cat} className="border-0">
                    <AccordionTrigger className="h-8 min-h-8 px-2 py-1 font-mono text-xs font-normal normal-case text-muted-foreground hover:no-underline">
                      {group.cat}
                    </AccordionTrigger>
                    <AccordionContent className="overflow-visible px-0 pb-1">
                      {group.items
                        .filter((label) => canAccessAdminItem(label, capability))
                        .map((label) => {
                          const pageId = label.replace(/\s+/g, "-");
                          const active = activeRegistryKey === `admin:${pageId}`;
                          return (
                            <Button
                              key={`${group.cat}:${label}`}
                              type="button"
                              variant="ghost"
                              data-rail-active-entry={active ? "admin-page" : undefined}
                              className={`h-8 w-full justify-start rounded-md px-2 font-mono text-[13px] font-normal ${active ? "bg-accent text-accent-foreground" : "text-muted-foreground"}`}
                              aria-current={active ? "page" : undefined}
                              onClick={() => onOpenPage("admin", pageId, label)}
                            >
                              {label}
                            </Button>
                          );
                        })}
                    </AccordionContent>
                  </AccordionItem>
                ))}
              </Accordion>
              </div>
              {adminOverflow ? (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-2 bottom-2 bg-gradient-to-t from-background via-background to-transparent px-2 pb-1 pt-5 text-center font-mono text-[11px] text-muted-foreground"
                >
                  More admin settings ↓
                </div>
              ) : null}
            </AccordionContent>
          </AccordionItem>
        </Accordion>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          className="h-10 w-full justify-start rounded-none px-3 font-mono text-[13px] font-normal text-muted-foreground"
          onClick={onOpenSettings}
        >
          <Settings className="rail-settings-icon" aria-hidden="true" />
          user settings
        </Button>
      </div>
    </nav>
  );
}
