import type { WindowState } from "./window";

export interface ConsolePageRoute {
  module: string;
  registryKey: string;
  section: string | null;
  investigationId: string | null;
}

type LocationSnapshot = Pick<Location, "pathname" | "search" | "hash">;

const ROUTE_PARAMS = ["module", "page", "section", "entity"] as const;

export function parseConsolePageRoute(location: Pick<Location, "search">): ConsolePageRoute | null {
  const params = new URLSearchParams(location.search);
  const module = params.get("module");
  const registryKey = params.get("page");
  if (!module || !registryKey) return null;
  return {
    module,
    registryKey,
    section: params.get("section") || null,
    investigationId: params.get("entity") || null,
  };
}

export function formatConsolePageUrl(location: LocationSnapshot, route: ConsolePageRoute | null): string {
  const params = new URLSearchParams(location.search);
  for (const key of ROUTE_PARAMS) params.delete(key);
  if (route) {
    params.append("module", route.module);
    params.append("page", route.registryKey);
    if (route.section) params.append("section", route.section);
    if (route.investigationId) params.append("entity", route.investigationId);
  }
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
