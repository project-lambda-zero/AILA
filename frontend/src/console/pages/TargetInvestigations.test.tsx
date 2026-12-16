// @vitest-environment jsdom

import { readFileSync } from "node:fs";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { apiFetch } from "../../api/client";
import type { Investigation } from "../../api/types";
import TargetInvestigations from "./TargetInvestigations";

vi.mock("../../api/client", () => ({ apiFetch: vi.fn() }));

const apiFetchMock = vi.mocked(apiFetch<Investigation[]>);
const sharedCss = readFileSync("src/styles/globals.css", "utf8");
const investigationsCss = readFileSync("src/console/pages/TargetInvestigations.css", "utf8");
let investigationsStyle: HTMLStyleElement;

function injectStyles(coarsePointer = false): HTMLStyleElement {
  const style = document.createElement("style");
  // jsdom has no pointer device. Enabling the real coarse-pointer block keeps
  // this a rendered-style assertion rather than a stylesheet text assertion.
  const componentCss = coarsePointer
    ? investigationsCss.replace("@media (pointer: coarse)", "@media all")
    : investigationsCss;
  style.textContent = sharedCss + componentCss;
  document.head.append(style);
  return style;
}

function renderInvestigations(onOpenXray: (inv: Investigation) => void = vi.fn()): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <TargetInvestigations targetId="target/one" endpoint="/vr/investigations" onOpenXray={onOpenXray} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  apiFetchMock.mockReset();
  investigationsStyle = injectStyles();
});

afterEach(() => {
  cleanup();
  investigationsStyle.remove();
});

describe("TargetInvestigations", () => {
  it("keeps the target-filtered query and opens the selected investigation", async () => {
    const investigation: Investigation = {
      id: "inv-1",
      title: "An investigation with a deliberately long title for contained ellipsis",
      kind: "research",
      status: "running",
      branch_count: 3,
    };
    apiFetchMock.mockResolvedValue([investigation]);
    const onOpenXray = vi.fn();
    renderInvestigations(onOpenXray);

    const row = await screen.findByRole("button", { name: /An investigation with/ });
    expect(apiFetchMock).toHaveBeenCalledWith("/vr/investigations?target_id=target%2Fone&limit=100");
    fireEvent.click(row);
    expect(onOpenXray).toHaveBeenCalledOnce();
    expect(onOpenXray).toHaveBeenCalledWith(investigation);
  });

  it("renders readable operational rows, contained titles, and shared lifecycle badges", async () => {
    apiFetchMock.mockResolvedValue([
      {
        id: "inv-running",
        title: "An investigation with a deliberately long title for contained ellipsis",
        kind: "research",
        status: "running",
        branch_count: 3,
      },
      { id: "inv-paused", title: "Paused investigation", kind: "malware", status: "paused" },
      { id: "inv-completed", title: "Completed investigation", kind: "research", status: "completed" },
      { id: "inv-failed", title: "Failed investigation", kind: "research", status: "failed" },
    ] satisfies Investigation[]);
    renderInvestigations();

    const row = await screen.findByRole("button", { name: /An investigation with/ });
    const rowStyle = window.getComputedStyle(row);
    expect(rowStyle.fontSize).toBe("13px");
    expect(rowStyle.minHeight).toBe("32px");
    expect(rowStyle.maxWidth).toBe("100%");
    expect(rowStyle.minWidth).toBe("0px");

    const title = screen.getByText("An investigation with a deliberately long title for contained ellipsis");
    const titleStyle = window.getComputedStyle(title);
    expect(titleStyle.minWidth).toBe("0px");
    expect(titleStyle.overflow).toBe("hidden");
    expect(titleStyle.textOverflow).toBe("ellipsis");
    expect(titleStyle.whiteSpace).toBe("nowrap");
    expect(window.getComputedStyle(screen.getAllByText("research")[0]).fontSize).toBe("12px");
    expect(window.getComputedStyle(screen.getByText("3 br")).fontSize).toBe("12px");

    const expectations = [
      { row: /An investigation with/, value: "running", tone: "tone-live", icon: "▶", token: "--status-info" },
      { row: /Paused investigation/, value: "paused", tone: "tone-warn", icon: "!", token: "--status-warn" },
      { row: /Completed investigation/, value: "completed", tone: "tone-ok", icon: "✓", token: "--status-ok" },
      { row: /Failed investigation/, value: "failed", tone: "tone-err", icon: "×", token: "--status-err" },
    ];
    for (const expectation of expectations) {
      const badge = screen.getByRole("button", { name: expectation.row })
        .querySelector(".status-badge");
      if (!(badge instanceof HTMLElement)) {
        throw new Error(`Expected shared status badge for ${expectation.value}`);
      }
      expect(badge.classList.contains(expectation.tone)).toBe(true);
      expect(badge.textContent).toBe(`${expectation.icon}${expectation.value}`);
      expect(badge.querySelector(".status-icon")?.textContent).toBe(expectation.icon);
      const tokenProbe = document.createElement("span");
      tokenProbe.style.color = `var(${expectation.token})`;
      document.body.append(tokenProbe);
      expect(window.getComputedStyle(badge).color).toBe(window.getComputedStyle(tokenProbe).color);
      tokenProbe.remove();
      expect(badge.style.fontSize).toBe("13px");
    }

    row.focus();
    expect(document.activeElement).toBe(row);
    const focusedStyle = window.getComputedStyle(row);
    expect(focusedStyle.outlineStyle).toBe("solid");
    expect(focusedStyle.outlineWidth).toBe("2px");
    const focusProbe = document.createElement("span");
    focusProbe.style.outlineColor = "var(--accent-interactive)";
    document.body.append(focusProbe);
    expect(focusedStyle.outlineColor).toBe(window.getComputedStyle(focusProbe).outlineColor);
    focusProbe.remove();
    expect(focusedStyle.outlineOffset).toBe("-2px");
  });

  it("renders readable loading, error, and empty states", async () => {
    apiFetchMock.mockReturnValue(new Promise(() => {}));
    renderInvestigations();
    expect(window.getComputedStyle(screen.getByText("loading investigations…")).fontSize).toBe("13px");
    cleanup();

    apiFetchMock.mockRejectedValue(new Error("service unavailable"));
    renderInvestigations();
    const error = await screen.findByText(/could not load investigations/);
    expect(window.getComputedStyle(error).fontSize).toBe("13px");
    const warningProbe = document.createElement("span");
    warningProbe.style.color = "var(--status-warn)";
    document.body.append(warningProbe);
    expect(window.getComputedStyle(error).color).toBe(window.getComputedStyle(warningProbe).color);
    warningProbe.remove();

    apiFetchMock.mockResolvedValue([]);
    fireEvent.click(screen.getByRole("button", { name: "Retry investigations" }));
    const empty = await screen.findByText("no investigation is running for this target.");
    expect(window.getComputedStyle(empty).fontSize).toBe("13px");
  });

  it("uses a 44px investigation action target for coarse pointers", async () => {
    investigationsStyle.remove();
    investigationsStyle = injectStyles(true);
    apiFetchMock.mockResolvedValue([{ id: "inv-1", title: "Investigation", status: "running" }] satisfies Investigation[]);
    renderInvestigations();

    const row = await screen.findByRole("button", { name: /Investigation/ });
    expect(window.getComputedStyle(row).minHeight).toBe("44px");
  });
});
