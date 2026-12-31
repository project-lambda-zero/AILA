import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const css = readFileSync("src/styles/globals.css", "utf8");
const workstreamCss = readFileSync("src/styles/workstream-shell.css", "utf8");
const workstreamTabsCss = readFileSync("src/console/workstreams/WorkstreamTabs.css", "utf8");
const themeInit = readFileSync("public/theme-init.js", "utf8");

function declaration(name: string): string {
  const match = css.match(new RegExp(`${name}:\\s*([^;]+);`));

  if (!match) throw new Error(`Missing ${name}`);

  return match[1].trim();
}

describe("foundation style contracts", () => {
  it("defines rem-based operational type roles and matching classes", () => {
    for (const role of ["body", "compact", "label", "helper", "code", "metric"]) {
      expect(declaration(`--type-${role}-size`), role).toMatch(/^[\d.]+rem$/);
      expect(declaration(`--type-${role}-line-height`)).toMatch(/^[\d.]+$/);
      expect(css).toContain(`.type-${role} {`);
    }

    expect(declaration("--type-label-weight")).toBe("var(--weight-semibold)");
    expect(declaration("--type-label-tracking")).toMatch(/em$/);
    expect(css).toMatch(/\.type-code\s*\{[^}]*font-family:\s*var\(--font-mono\)/s);
    expect(css).toMatch(/body\s*\{[^}]*font-size:\s*var\(--type-body-size\)/s);
  });

  it("keeps inline links identifiable without hover", () => {
    expect(css).toMatch(/(?:^|\n)a\s*\{[^}]*text-decoration:\s*underline/s);
    expect(css).toMatch(/a:hover,\s*a:focus-visible\s*\{[^}]*text-decoration:\s*underline/s);
  });

  it("uses container queries for split detail and narrow data layouts", () => {
    expect(css).toMatch(/\.data-page\s*\{[^}]*container-name:\s*data-page/s);
    expect(css).toMatch(/\.data-page\s*\{[^}]*container-type:\s*inline-size/s);
    expect(css).toContain("@container data-page (max-width: 56.25rem)");
    expect(css).toContain("@container data-page (max-width: 37.5rem)");
    expect(css).toContain("@container forensics-detail (max-width: 56.25rem)");

    const viewportRules = css.slice(css.indexOf("@media (max-width: 900px)"), css.indexOf("@media (any-pointer: coarse)"));
    expect(viewportRules).not.toContain(".data-page-body");
    expect(viewportRules).not.toContain(".data-filter-bar");
    expect(viewportRules).not.toContain(".forensics-table-detail-body");
  });

  it("enlarges shared buttons and file downloads on every coarse pointer", () => {
    expect(css).toContain("@media (any-pointer: coarse), (pointer: coarse)");
    const coarse = css.slice(css.indexOf("@media (any-pointer: coarse)"), css.indexOf("@media (prefers-reduced-motion"));
    expect(coarse).toMatch(/\[data-slot="button"\],\s*\[data-slot="dialog-close"\],\s*\[data-slot="sheet-close"\],\s*\[data-slot="file-download"\]\s*\{[^}]*min-width:\s*44px[^}]*min-height:\s*44px/s);
    expect(coarse).toMatch(/\.aui-thread-scroll-to-bottom,\s*\.aui-composer-add-attachment\s*\{[^}]*width:\s*44px[^}]*height:\s*44px/s);

    const compactHeader = workstreamTabsCss.indexOf("@media (max-width: 480px)");
    const coarseHeader = workstreamTabsCss.lastIndexOf("@media (any-pointer: coarse), (pointer: coarse)");
    expect(coarseHeader).toBeGreaterThan(compactHeader);
    const headerRules = workstreamTabsCss.slice(coarseHeader);
    expect(headerRules).toMatch(/\.shell-root \.shell-topbar \.workstream-tabs__overflow,\s*\.shell-root \.shell-topbar \.workstream-tabs__new\s*\{[^}]*flex:\s*0 0 44px[^}]*width:\s*44px[^}]*min-width:\s*44px[^}]*height:\s*44px[^}]*min-height:\s*44px/s);
    expect(headerRules).toMatch(/\.shell-root \.shell-topbar \.workstream-tabs\s*\{[^}]*padding-top:\s*5px/s);
  });

  it("keeps scope and search in separate normal-flow targets through 800px", () => {
    const tablet = workstreamCss.slice(workstreamCss.lastIndexOf("@media (max-width: 900px)"));
    expect(tablet).toMatch(/\.shell-root \.shell-global-bar\s*\{[^}]*position:\s*static[^}]*display:\s*flex[^}]*width:\s*88px[^}]*min-width:\s*88px/s);
    expect(tablet).toMatch(/\.shell-root \.shell-global-bar \.shell-scope,\s*\.shell-root \.shell-global-bar \.shell-search\s*\{[^}]*position:\s*static[^}]*flex:\s*0 0 44px[^}]*width:\s*44px[^}]*height:\s*44px/s);
    expect(tablet).toMatch(/\.shell-root \.shell-scope__label,\s*\.shell-root \.shell-scope__role,\s*\.shell-root \.shell-search__label\s*\{[^}]*display:\s*none/s);

    const tabletTabs = workstreamTabsCss.slice(workstreamTabsCss.lastIndexOf("@media (max-width: 900px)"));
    expect(tabletTabs).toMatch(/\.shell-root \.shell-topbar \.workstream-tabs\s*\{[^}]*margin-right:\s*0/s);

    const desktop = workstreamCss.slice(0, workstreamCss.indexOf("@media (max-width: 900px)"));
    expect(desktop).toMatch(/\.shell-root \.shell-search\s*\{[^}]*position:\s*absolute[^}]*right:\s*61px/s);
  });

  it("keeps programmatically restored workstream focus visible", () => {
    expect(workstreamCss).toContain(".workstream-tab__select:focus,");
    expect(workstreamCss).toContain(".shell-root .shell-topbar .workstream-tabs__new:focus,");
  });

  it("publishes the initial AG Grid mode alongside the AILA mode", () => {
    expect(themeInit).toContain('el.setAttribute("data-mode", theme[2])');
    expect(themeInit).toContain('el.setAttribute("data-ag-theme-mode", theme[2])');
  });
});
