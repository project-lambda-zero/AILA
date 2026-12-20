import type { WindowState } from "./window";
import { resolvePage } from "./pages/registry";

export interface ConsolePageRoute {
  module: string;
  registryKey: string;
  section: string | null;
  investigationId: string | null;
}

export interface ConsoleSurfaceRoute {
  moduleId: string | null;
  workstreamId: string | null;
  sessionId: string | null;
  specialistModuleId: "vr" | "malware" | null;
  investigationId: string | null;
  branchId: string | null;
}

type LocationSnapshot = Pick<Location, "pathname" | "search" | "hash">;

const ROUTE_PARAMS = ["module", "page", "section", "entity", "workstream", "thread", "specialist", "branch"] as const;
const INVESTIGATION_PAGES: Record<string, true> = {
  xray: true,
  "vr:xray": true,
  "malware:xray": true,
  "forensics:project": true,
};
const ENTITY_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NIL_UUID = /^0{8}-0{4}-0{4}-0{4}-0{12}$/;

export function parseConsolePageRoute(location: Pick<Location, "search">): ConsolePageRoute | null {
  const params = new URLSearchParams(location.search);
  const module = params.get("module");
  const registryKey = params.get("page");
  if (!registryKey) return null;
  const notFoundRoute: ConsolePageRoute = {
    module: "platform",
    registryKey: "platform:not-found",
    section: null,
    investigationId: null,
  };
  if (!module || !resolvePage(registryKey)) return notFoundRoute;
  if (registryKey === "xray" ? module !== "vr" : !registryKey.startsWith(`${module}:`)) return notFoundRoute;
  const investigationId = params.get("entity") || null;
  if (
    INVESTIGATION_PAGES[registryKey]
    && (!investigationId || !ENTITY_UUID.test(investigationId) || NIL_UUID.test(investigationId))
  ) return notFoundRoute;
  return {
    module,
    registryKey,
    section: params.get("section") || null,
    investigationId,
  };
}

export function parseConsoleSurfaceRoute(location: Pick<Location, "search">): ConsoleSurfaceRoute {
  const params = new URLSearchParams(location.search);
  const specialist = params.get("specialist");
  return {
    moduleId: params.get("module") || null,
    workstreamId: params.get("workstream") || null,
    sessionId: params.get("thread") || null,
    specialistModuleId: specialist === "vr" || specialist === "malware" ? specialist : null,
    investigationId: params.get("entity") || null,
    branchId: params.get("branch") || null,
  };
}

export function formatConsolePageUrl(
  location: LocationSnapshot,
  route: ConsolePageRoute | null,
  surface?: ConsoleSurfaceRoute,
): string {
  const params = new URLSearchParams(location.search);
  for (const key of ROUTE_PARAMS) params.delete(key);
  if (route) {
    params.append("module", route.module);
    params.append("page", route.registryKey);
    if (route.section) params.append("section", route.section);
    if (route.investigationId) params.append("entity", route.investigationId);
  } else if (surface?.moduleId) {
    params.append("module", surface.moduleId);
  }
  if (surface?.workstreamId) params.append("workstream", surface.workstreamId);
  if (!route && surface?.sessionId) params.append("thread", surface.sessionId);
  if (!route && surface?.specialistModuleId) params.append("specialist", surface.specialistModuleId);
  if (!route && surface?.specialistModuleId && surface.investigationId) params.append("entity", surface.investigationId);
  if (!route && surface?.specialistModuleId && surface.branchId) params.append("branch", surface.branchId);
  const search = params.toString();
  return `${location.pathname}${search ? `?${search}` : ""}${location.hash}`;
}

export function consolePageRouteForWindow(
  window: Pick<WindowState, "kind" | "module" | "registryKey" | "section" | "investigationId">,
): ConsolePageRoute | null {
  if (window.kind !== "page") return null;
  return {
    module: window.module,
    registryKey: window.registryKey,
    section: window.section,
    investigationId: window.investigationId,
  };
}

export function sameConsolePageRoute(a: ConsolePageRoute | null, b: ConsolePageRoute | null): boolean {
  if (!a || !b) return a === b;
  return a.module === b.module
    && a.registryKey === b.registryKey
    && a.section === b.section
    && a.investigationId === b.investigationId;
}
