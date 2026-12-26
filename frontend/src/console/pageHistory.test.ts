import { describe, expect, it, vi } from "vitest";

import {
  consolePageRouteForWindow,
  formatConsolePageUrl,
  parseConsolePageRoute,
  parseConsoleSurfaceRoute,
  sameConsolePageRoute,
} from "./pageHistory";

vi.mock("./pages/registry", () => ({
  resolvePage: (key: string) => [
    "pentest:assessments",
    "platform:docs",
    "platform:not-found",
    "xray",
    "vr:xray",
    "malware:xray",
    "forensics:project",
  ].includes(key) ? { title: key, render: vi.fn() } : null,
}));

const ROUTE = {
  module: "pentest",
  registryKey: "pentest:assessments",
  section: "assessments:results:run 42:attempt/7",
  investigationId: "target:9",
};

describe("console page history codec", () => {
  it("round-trips module, registry key, section, and entity with escaping", () => {
    const current = new URL("https://aila.test/console?view=compact#status");
    const next = formatConsolePageUrl(current, ROUTE);
    const parsed = parseConsolePageRoute(new URL(next, current.origin));

    expect(parsed).toEqual(ROUTE);
    expect(next.startsWith("/console?view=compact&")).toBe(true);
    expect(next.endsWith("#status")).toBe(true);
  });

  it("replaces prior route params without discarding unrelated state", () => {
    const current = new URL("https://aila.test/?module=vr&page=xray&section=old&entity=old&icuhub=linked");
    const next = new URL(formatConsolePageUrl(current, {
      module: "platform",
      registryKey: "platform:docs",
      section: "docs",
      investigationId: null,
    }), current.origin);

    expect(next.searchParams.get("icuhub")).toBe("linked");
    expect(next.searchParams.get("module")).toBe("platform");
    expect(next.searchParams.get("page")).toBe("platform:docs");
    expect(next.searchParams.get("section")).toBe("docs");
    expect(next.searchParams.has("entity")).toBe(false);
  });

  it("clears every route param for a route-less entry", () => {
    const current = new URL("https://aila.test/?module=vr&page=xray&section=overview&entity=inv-1&icuhub=linked#workspace");
    expect(formatConsolePageUrl(current, null)).toBe("/?icuhub=linked#workspace");
  });

  it.each(["/", "?module=vr"])(
    "treats a missing page as route-less: %s",
    (search) => {
      expect(parseConsolePageRoute(new URL(search, "https://aila.test"))).toBeNull();
    },
  );

  it.each([
    "?page=xray",
    "?module=&page=xray",
    "?module=vr&page=not-registered&entity=inv-1",
    "?module=vr&page=platform%3Adocs",
    "?module=vr&page=xray",
    "?module=vr&page=xray&entity=not-a-uuid",
    "?module=vr&page=xray&entity=00000000-0000-0000-0000-000000000000",
  ])("routes an invalid deep link to Page Not Found: %s", (search) => {
    expect(parseConsolePageRoute(new URL(search, "https://aila.test"))).toEqual({
      module: "platform",
      registryKey: "platform:not-found",
      section: null,
      investigationId: null,
    });
  });

  it("accepts a registered investigation route with a non-placeholder entity", () => {
    expect(parseConsolePageRoute(new URL(
      "?module=vr&page=xray&section=overview&entity=e8a52875-1234-1234-1234-123456789abc",
      "https://aila.test",
    ))).toEqual({
      module: "vr",
      registryKey: "xray",
      section: "overview",
      investigationId: "e8a52875-1234-1234-1234-123456789abc",
    });
  });

  it("round-trips objective and specialist surfaces", () => {
    const location = new URL("https://aila.test/?settings=icuhub&module=vr&workstream=ws-1&thread=session-1");
    const surface = parseConsoleSurfaceRoute(location);
    expect(surface).toEqual({
      moduleId: "vr", workstreamId: "ws-1", sessionId: "session-1",
      specialistModuleId: null, investigationId: null, branchId: null,
    });
    expect(formatConsolePageUrl(location, null, surface)).toBe("/?settings=icuhub&module=vr&workstream=ws-1&thread=session-1");

    const specialist = { ...surface, sessionId: null, specialistModuleId: "vr" as const, investigationId: "inv-1", branchId: "branch-1" };
    const formatted = formatConsolePageUrl(location, null, specialist);
    expect(formatted).toContain("specialist=vr");
    expect(formatted).toContain("entity=inv-1");
    expect(formatted).toContain("branch=branch-1");
    expect(formatted).not.toContain("thread=");
  });

  it("derives routes only from page windows and compares every route field", () => {
    const page = {
      kind: "page" as const,
      module: ROUTE.module,
      registryKey: ROUTE.registryKey,
      section: ROUTE.section,
      investigationId: ROUTE.investigationId,
    };
    expect(consolePageRouteForWindow(page)).toEqual(ROUTE);
    expect(consolePageRouteForWindow({ ...page, kind: "overlay" })).toBeNull();
    expect(sameConsolePageRoute(ROUTE, { ...ROUTE })).toBe(true);
    expect(sameConsolePageRoute(ROUTE, { ...ROUTE, section: "assessments:checks" })).toBe(false);
    expect(sameConsolePageRoute(ROUTE, null)).toBe(false);
    expect(sameConsolePageRoute(null, null)).toBe(true);
  });
});
