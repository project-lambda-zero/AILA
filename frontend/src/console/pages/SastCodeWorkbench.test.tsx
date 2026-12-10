import { readFileSync } from "node:fs";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type JSX } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import SastCodeWorkbench from "./SastCodeWorkbench";
import type { SastDiagnostic } from "./SastAuditResults";

const probe = vi.hoisted(() => ({
  markers: [] as Array<Record<string, unknown>>,
  reveals: [] as Array<Record<string, unknown>>,
  selections: [] as Array<Record<string, unknown>>,
  options: null as null | Record<string, unknown>,
  model: null as null | {
    uri: { toString: () => string };
    getLineCount: () => number;
    getLineMaxColumn: (line: number) => number;
    dispose: () => void;
  },
}));

vi.mock("./monacoRuntime", () => ({
  monaco: {
    MarkerSeverity: { Hint: 1, Info: 2, Warning: 4, Error: 8 },
    editor: {
      setModelMarkers: (_model: unknown, _owner: string, markers: Array<Record<string, unknown>>) => { probe.markers = markers; },
      getModels: () => probe.model ? [probe.model] : [],
    },
  },
}));

vi.mock("@monaco-editor/react", async () => {
  const { createElement, useEffect, useRef } = await import("react");
  const { monaco } = await import("./monacoRuntime");
  return {
    loader: { config: () => undefined },
    default: ({ path, value, onMount, options }: { path: string; value: string; onMount: (editor: unknown, api: unknown) => void; options: Record<string, unknown> }) => {
      const mountRef = useRef(onMount);
      mountRef.current = onMount;
      probe.options = options;
      useEffect(() => {
        const model = {
          uri: { toString: () => path },
          getLineCount: () => 2,
          getLineMaxColumn: () => 80,
          dispose: vi.fn(),
        };
        probe.model = model;
        const editor = {
          getModel: () => model,
          revealRangeInCenter: (range: Record<string, unknown>) => { probe.reveals.push(range); },
          setSelection: (range: Record<string, unknown>) => { probe.selections.push(range); },
          focus: vi.fn(),
        };
        mountRef.current(editor, monaco);
      }, [path, value]);
      return createElement("div", { "data-testid": "monaco-source" }, value);
    },
  };
});

const diagnostics: SastDiagnostic[] = [{
  id: "outcome-1:0",
  skillId: "sast-sqli",
  investigationId: "inv-sqli",
  outcomeId: "outcome-1",
  message: "User input reaches SQL query",
  description: "Concatenated query text is executable SQL.",
  severity: "high",
  confidence: "high",
  path: "src/app.py",
  lineStart: 2,
  lineEnd: 2,
  columnStart: 10,
  columnEnd: 20,
  relatedLocations: [{ path: "src/app.py", lineStart: 1, lineEnd: 1, columnStart: null, columnEnd: null }],
}, {
  id: "outcome-2:0",
  skillId: "sast-missingauth",
  investigationId: "inv-auth",
  outcomeId: "outcome-2",
  message: "Authorization review needs manual confirmation",
  description: "No verified coordinate was persisted.",
  severity: "medium",
  confidence: "low",
  path: null,
  lineStart: null,
  lineEnd: null,
  columnStart: null,
  columnEnd: null,
  relatedLocations: [],
}];

function json(data: unknown): Response {
  return new Response(JSON.stringify({ data, meta: {} }), { status: 200, headers: { "content-type": "application/json" } });
}

const sharedCss = readFileSync("src/styles/globals.css", "utf8");
const workbenchCss = readFileSync("src/console/pages/SastCodeWorkbench.css", "utf8");
let workbenchStyle: HTMLStyleElement;

function injectWorkbenchStyles(viewportWidth = 1200, coarsePointer = false): HTMLStyleElement {
  let componentCss = workbenchCss;
  // jsdom does not evaluate device media. Enable the real matching blocks so
  // assertions below exercise the parsed stylesheet and computed cascade.
  if (viewportWidth <= 700) componentCss = componentCss.replace("@media (max-width: 700px)", "@media all");
  if (viewportWidth <= 390) componentCss = componentCss.replace("@media (max-width: 390px)", "@media all");
  if (coarsePointer) componentCss = componentCss.replace("@media (pointer: coarse)", "@media all");
  const style = document.createElement("style");
  style.textContent = sharedCss + componentCss;
  document.head.append(style);
  return style;
}

function renderWorkbench(onClose = vi.fn()): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><SastCodeWorkbench targetId="target-1" auditId="audit-1" diagnostics={diagnostics} onClose={onClose} /></QueryClientProvider>);
}

beforeEach(() => {
  probe.markers = [];
  probe.reveals = [];
  probe.selections = [];
  probe.options = null;
  probe.model = null;
  workbenchStyle = injectWorkbenchStyles();
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/sast-audit-files")) return json({
      complete: true,
      files: [{ path: "src/app.py", language: "python", diagnostic_count: 1 }],
    });
    if (url.pathname.endsWith("/sast-audit-source")) {
      expect(url.searchParams.get("path")).toBe("src/app.py");
      return json({ path: "src/app.py", content: "def handle(request):\n    return query(request)\n", language: "python", total_lines: 2, truncated: false });
    }
    throw new Error(`Unexpected ${url.pathname}`);
  }));
});

afterEach(() => {
  cleanup();
  workbenchStyle.remove();
  vi.unstubAllGlobals();
});

describe("SastCodeWorkbench", () => {
  it("loads clicked files and navigates exact markers without inventing unlocated ones", async () => {
    const onClose = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><SastCodeWorkbench targetId="target-1" auditId="audit-1" diagnostics={diagnostics} onClose={onClose} /></QueryClientProvider>);

    expect(await screen.findByText(/def handle/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /User input reaches SQL query/ }));
    await waitFor(() => expect(probe.reveals.at(-1)).toMatchObject({ startLineNumber: 2, startColumn: 10, endColumn: 20 }));
    expect(probe.selections.at(-1)).toMatchObject({ startLineNumber: 2, endLineNumber: 2 });
    await waitFor(() => expect(probe.markers).toHaveLength(1));
    expect(probe.markers[0]).toMatchObject({ startLineNumber: 2, startColumn: 10, source: "AILA SAST" });

    fireEvent.click(screen.getByRole("button", { name: "src/app.py:1" }));
    await waitFor(() => expect(probe.reveals.at(-1)).toMatchObject({ startLineNumber: 1 }));

    const revealCount = probe.reveals.length;
    fireEvent.click(screen.getByRole("button", { name: /Authorization review needs manual confirmation/ }));
    expect(await screen.findByText(/no verified source coordinate/i)).toBeTruthy();
    expect(probe.reveals).toHaveLength(revealCount);
    expect(probe.markers).toHaveLength(1);

    fireEvent.change(screen.getByLabelText("Filter repository files"), { target: { value: "no-match" } });
    expect(screen.getByText("No source files match.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("owns Escape without closing a React ancestor detail and restores the workbench invoker", async () => {
    const parentEscape = vi.fn();
    const onClose = vi.fn();
    function Harness(): JSX.Element {
      const [open, setOpen] = useState(false);
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      return <div onKeyDown={parentEscape}>
        <button type="button" onClick={() => setOpen(true)}>Open workbench fixture</button>
        {open ? <QueryClientProvider client={client}><SastCodeWorkbench targetId="target-1" auditId="audit-1" diagnostics={diagnostics} onClose={() => { onClose(); setOpen(false); }} /></QueryClientProvider> : null}
      </div>;
    }

    render(<Harness />);
    screen.getByRole("button", { name: "Open workbench fixture" }).focus();
    fireEvent.click(screen.getByRole("button", { name: "Open workbench fixture" }));
    expect(await screen.findByText(/def handle/)).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("dialog", { name: "SAST code workbench" }), { key: "Escape" });

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "SAST code workbench" })).toBeNull());
    expect(onClose).toHaveBeenCalledOnce();
    expect(parentEscape).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Open workbench fixture" }));
  });

  it("keeps the portal, read-only Monaco configuration, typography, and control targets", async () => {
    renderWorkbench();
    expect(await screen.findByText(/def handle/)).toBeTruthy();
    const dialog = screen.getByRole("dialog", { name: "SAST code workbench" });
    expect(dialog.parentElement).toBe(document.body);
    expect(probe.options).toMatchObject({ readOnly: true, domReadOnly: true, fontSize: 13 });
    expect(window.getComputedStyle(dialog).fontSize).toBe("13px");
    const metadata = await screen.findByText("2 problems · 1 files");
    expect(window.getComputedStyle(metadata).fontSize).toBe("12px");

    const close = screen.getByRole("button", { name: "Close" });
    const filter = screen.getByRole("textbox", { name: "Filter repository files" });
    expect(window.getComputedStyle(close).minHeight).toBe("32px");
    expect(window.getComputedStyle(close).minWidth).toBe("32px");
    expect(window.getComputedStyle(filter).minHeight).toBe("32px");

    workbenchStyle.remove();
    workbenchStyle = injectWorkbenchStyles(1200, true);
    expect(window.getComputedStyle(close).minHeight).toBe("44px");
    expect(window.getComputedStyle(close).minWidth).toBe("44px");
    expect(window.getComputedStyle(filter).minHeight).toBe("44px");
  });

  it("computes contained vertical workbench layouts at 700px and 390px", async () => {
    renderWorkbench();
    expect(await screen.findByText(/def handle/)).toBeTruthy();
    const dialog = screen.getByRole("dialog", { name: "SAST code workbench" });
    const part = (selector: string): HTMLElement => {
      const element = dialog.querySelector<HTMLElement>(selector);
      if (!element) throw new Error(`Expected workbench part ${selector}`);
      return element;
    };
    const layout = part(".sast-workbench__layout");
    const explorer = part(".sast-workbench__explorer");
    const main = part(".sast-workbench__main");
    const editor = part(".sast-workbench__editor-pane");
    const results = part(".sast-workbench__results");
    const problems = part(".sast-workbench__problems");
    const details = part(".sast-workbench__details");

    expect(window.getComputedStyle(layout).display).toBe("grid");
    expect(window.getComputedStyle(layout).gridTemplateColumns).toContain("240px");
    expect(window.getComputedStyle(results).display).toBe("grid");
    expect(window.getComputedStyle(results).gridTemplateColumns).toContain("260px");

    for (const width of [700, 390]) {
      workbenchStyle.remove();
      workbenchStyle = injectWorkbenchStyles(width);
      const layoutStyle = window.getComputedStyle(layout);
      const resultsStyle = window.getComputedStyle(results);
      expect(layoutStyle.display).toBe("flex");
      expect(layoutStyle.flexDirection).toBe("column");
      expect(layoutStyle.gridTemplateColumns).not.toContain("240px");
      expect(layoutStyle.overflowX).toBe("hidden");
      expect(layoutStyle.overflowY).toBe("auto");
      expect(window.getComputedStyle(explorer).width).toBe("100%");
      expect(window.getComputedStyle(main).display).toBe("flex");
      expect(window.getComputedStyle(main).flexDirection).toBe("column");
      expect(resultsStyle.display).toBe("flex");
      expect(resultsStyle.flexDirection).toBe("column");
      expect(resultsStyle.gridTemplateColumns).not.toContain("260px");
      expect(Number.parseFloat(window.getComputedStyle(editor).minHeight)).toBe(width === 390 ? 280 : 320);
      expect(Number.parseFloat(window.getComputedStyle(problems).minHeight)).toBe(width === 390 ? 144 : 160);
      expect(Number.parseFloat(window.getComputedStyle(details).minHeight)).toBe(width === 390 ? 160 : 180);
      expect(window.getComputedStyle(dialog).overflow).toBe("hidden");
      // jsdom resolves 100vw against its fixed initial 1024px viewport.
      if (width === 390) expect(window.getComputedStyle(dialog).maxWidth).toMatch(/^(100vw|1024px)$/);
    }
  });
});
