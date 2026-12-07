// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { createElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ChipInput, Field, FormBox } from "./formControls";
import { DataTable, Panel, SubTable } from "./panels";
import { ToolsTable } from "./ForensicsProjectPage";

const sharedCss = readFileSync("src/styles/globals.css", "utf8");
const forensicsCss = readFileSync("src/console/pages/forensics/forensics.css", "utf8");
let style: HTMLStyleElement;

beforeEach(() => {
  document.documentElement.style.setProperty("--cds-focus", "#ffffff");
  style = document.createElement("style");
  style.textContent = sharedCss + forensicsCss;
  document.head.append(style);
});

afterEach(() => {
  cleanup();
  style.remove();
  document.documentElement.style.removeProperty("--cds-focus");
});

describe("forensics rendered operational styles", () => {
  it("renders readiness with shared table typography, density, status semantics, and contained overflow", () => {
    render(createElement(ToolsTable, {
      tools: [{
        tool_name: "volatility3",
        required: true,
        status: "installed",
        version: "2.7.0",
        message: "ready",
        install_method: "pip",
      }],
    }));

    const table = screen.getByRole("table");
    const region = screen.getByRole("region", { name: "Readiness tool checks" });
    const header = screen.getByRole("columnheader", { name: "Tool" });
    const cell = screen.getByText("volatility3").closest("td");
    const status = screen.getByText("installed");
    expect(window.getComputedStyle(table).fontSize).toBe("13px");
    expect(window.getComputedStyle(header).fontSize).toBe("12px");
    expect(window.getComputedStyle(header).height).toBe("40px");
    expect(window.getComputedStyle(cell as HTMLTableCellElement).fontSize).toBe("13px");
    expect(window.getComputedStyle(cell as HTMLTableCellElement).height).toBe("42px");
    expect(window.getComputedStyle(region).overflowX).toBe("auto");
    expect(window.getComputedStyle(region).maxWidth).toBe("100%");
    expect(status.classList.contains("tone-ok")).toBe(true);
    expect(status.querySelector(".status-icon")?.textContent).toBe("✓");
  });

  it("renders residual records with the same typography, density, numeric alignment, and scrolling", () => {
    render(createElement(SubTable, { rows: [{ host: "ws-01", port: 445 }] }));

    const table = screen.getByRole("table");
    const region = screen.getByRole("region", { name: "Nested record table" });
    const header = screen.getByRole("columnheader", { name: "Port" });
    const cell = screen.getByText("445").closest("td");
    expect(window.getComputedStyle(table).fontSize).toBe("13px");
    expect(window.getComputedStyle(header).fontSize).toBe("12px");
    expect(window.getComputedStyle(header).height).toBe("40px");
    expect(window.getComputedStyle(cell as HTMLTableCellElement).height).toBe("42px");
    expect(window.getComputedStyle(cell as HTMLTableCellElement).textAlign).toBe("right");
    expect(window.getComputedStyle(cell as HTMLTableCellElement).fontVariantNumeric).toBe("tabular-nums");
    expect(window.getComputedStyle(region).overflowX).toBe("auto");
  });

  it("sizes populated mobile overview panels to their records while containing table overflow", () => {
    // jsdom does not evaluate device media; enable the real mobile block so
    // these assertions exercise the parsed stylesheet and computed cascade.
    style.textContent = sharedCss.replace("@media (max-width: 900px)", "@media all") + forensicsCss;
    const recordTable = (field: string, value: string) => createElement(DataTable<Record<string, string>>, {
      rows: [{ [field]: value }],
      columns: [{ field, label: field }],
    });
    const { container } = render(createElement("div", { className: "forensics-overview" },
      createElement(Panel, {
        title: "project",
        children: createElement("div", { className: "forensics-overview-metadata" }, "wasm triage"),
      }),
      createElement("div", { className: "forensics-overview-grid" },
        createElement(Panel, { title: "top leads", children: recordTable("reason", "suspicious import") }),
        createElement(Panel, { title: "investigations", children: recordTable("question", "trace execution") })),
      createElement(Panel, { title: "recent artifacts", children: recordTable("family", "wasm sample") }),
    ));

    const overview = container.querySelector(".forensics-overview") as HTMLElement;
    expect(window.getComputedStyle(overview).overflowY).toBe("auto");
    for (const child of Array.from(overview.children)) {
      const childStyle = window.getComputedStyle(child);
      expect(childStyle.flexGrow).toBe("0");
      expect(childStyle.flexShrink).toBe("0");
      expect(childStyle.flexBasis).toBe("auto");
    }
    for (const body of Array.from(overview.querySelectorAll(".forensics-panel-body"))) {
      const bodyStyle = window.getComputedStyle(body);
      expect(bodyStyle.flexGrow).toBe("0");
      expect(bodyStyle.flexShrink).toBe("0");
      expect(bodyStyle.flexBasis).toBe("auto");
    }

    const scroller = screen.getAllByRole("region", { name: "Loaded record table" })[0];
    const scrollerStyle = window.getComputedStyle(scroller);
    expect(scrollerStyle.minWidth).toBe("0px");
    expect(scrollerStyle.overflowX).toBe("auto");
    expect(scrollerStyle.overflowY).toBe("auto");
    const header = screen.getAllByRole("button", { name: "Sort by Reason" })[0].closest("th") as HTMLElement;
    const headerStyle = window.getComputedStyle(header);
    expect(headerStyle.position).toBe("sticky");
    expect(headerStyle.top).toBe("0px");
  });

  it("renders readable form controls and desktop targets with a visible chip focus ring", () => {
    render(createElement(FormBox, {
      title: "Evidence details",
      onCancel: () => {},
      onSubmit: () => {},
      submitLabel: "Save",
      children: createElement(Field, {
        label: "Reasons",
        children: createElement(ChipInput, { values: ["known-good"], onChange: () => {}, placeholder: "reason…" }),
      }),
    }));

    const input = screen.getByRole("textbox", { name: "reason…" });
    const chipInput = input.closest(".forensics-chip-input") as HTMLElement;
    const close = screen.getByRole("button", { name: "Close Evidence details" });
    const remove = screen.getByRole("button", { name: "Remove known-good" });
    expect(window.getComputedStyle(screen.getByText("Reasons")).fontSize).toBe("12px");
    expect(window.getComputedStyle(input).fontSize).toBe("13px");
    expect(window.getComputedStyle(input).minHeight).toBe("32px");
    expect(window.getComputedStyle(close).minHeight).toBe("32px");
    expect(window.getComputedStyle(remove).minHeight).toBe("32px");

    input.focus();
    const focusStyle = window.getComputedStyle(chipInput);
    expect(focusStyle.outlineStyle).toBe("solid");
    expect(focusStyle.outlineWidth).toBe("2px");
    expect(focusStyle.outlineColor).toBe("rgb(255, 255, 255)");
  });
});
