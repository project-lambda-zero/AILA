// @vitest-environment jsdom

import { readFileSync } from "node:fs";

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Hypothesis, Message, OutcomeReview } from "../../../api/types";
import { ActButton } from "./actions";
import { StatusStrip } from "./chrome";
import { ActivityFeed, HypothesisDetailPanel, HypothesisListPanel } from "./hypotheses";
import { Panel } from "./Panel";
import { ReviewThread } from "./reviews";
import { SpawnBranchForm } from "./SpawnBranchForm";
import { SteeringBar } from "./vr/SteeringBar";
import { TurnList } from "./TurnRow";
import { turnDetail } from "./turnDetail";
import type { XRayShell } from "./useXRayShell";

const sharedCss = readFileSync("src/styles/globals.css", "utf8");
const xrayCss = readFileSync("src/console/pages/xray/xray.css", "utf8");
let xrayStyle: HTMLStyleElement;

beforeEach(() => {
  xrayStyle = document.createElement("style");
  xrayStyle.textContent = sharedCss + xrayCss;
  document.head.append(xrayStyle);
});

afterEach(() => {
  cleanup();
  xrayStyle.remove();
});

describe("X-Ray operational visual semantics", () => {
  it("renders shared cyan and error tones with readable 32px actions", () => {
    const review: OutcomeReview = {
      id: "review-1",
      outcome_id: "outcome-1",
      reviewer_branch_id: "branch-1",
      reviewer_persona: "maddie",
      vote: "reject",
      comment: "The proof does not cover the patched path.",
      created_at: null,
    };
    render(
      <>
        <Panel title="reviews" focused>
          <ReviewThread
            reviews={[review]}
            loading={false}
            branches={[]}
            votes={["approve", "reject"]}
            pending={false}
            onSubmit={vi.fn()}
          />
        </Panel>
        <ActButton label="fork" tone="accent" onClick={vi.fn()} />
      </>,
    );

    const panel = screen.getByText("reviews").closest(".xray-panel");
    if (!(panel instanceof HTMLElement)) throw new Error("Expected the X-Ray panel");
    expect(window.getComputedStyle(panel).borderTopColor).toBe("rgb(85, 201, 238)");

    const rejection = screen.getByText("reject", { selector: "span" });
    expect(window.getComputedStyle(rejection).color).toBe("rgb(255, 114, 133)");
    expect(window.getComputedStyle(screen.getByText(review.comment)).fontSize).toBe("13px");

    const castVote = screen.getByRole("button", { name: "cast vote" });
    const fork = screen.getByRole("button", { name: "fork" });
    expect(window.getComputedStyle(castVote).minHeight).toBe("32px");
    expect(window.getComputedStyle(fork).height).toBe("32px");
    expect(window.getComputedStyle(fork).minHeight).toBe("32px");
    expect(window.getComputedStyle(fork).fontSize).toBe("12px");
  });

  it("renders shared values, code, arguments, details, prose, rows, and empty states", () => {
    const hypothesis: Hypothesis = { id: "h-1", claim: "A concrete claim", state: "live" };
    const textMessage: Message = {
      id: "text-1",
      investigation_id: "inv-1",
      sender_kind: "agent",
      payload_kind: "text",
      payload: { text: "operator rationale", chunks_text: "chunk one", match_count: 2 },
    };
    const toolMessage: Message = {
      id: "tool-1",
      investigation_id: "inv-1",
      sender_kind: "agent",
      payload_kind: "tool_call",
      payload: { command: JSON.stringify({ tool: "read_function", args: { symbol: "main" } }) },
    };
    const resolvePersona = () => ({ name: "AGENT", role: "agent", tone: "var(--text-muted)" });
    render(
      <>
        <Panel title="records">
          <ActivityFeed recentMsgs={[]} resolvePersona={resolvePersona} />
        </Panel>
        <HypothesisListPanel pane={{ focused: false }} hypList={[hypothesis]} liveHyps={1} selected={null} onSelect={vi.fn()} />
        <HypothesisDetailPanel pane={{ focused: false }} hyp={null} branchMap={new Map()} />
        <TurnList
          groups={[[textMessage]]}
          openTurn="text-1"
          setOpenTurn={vi.fn()}
          resolvePersona={resolvePersona}
          showClock={false}
        />
        {turnDetail(toolMessage)}
      </>,
    );

    const header = screen.getByText("records").closest(".xray-panel-header");
    if (!(header instanceof HTMLElement)) throw new Error("Expected the records panel header");
    expect(window.getComputedStyle(header).height).toBe("40px");
    expect(window.getComputedStyle(header).fontSize).toBe("12px");
    expect(window.getComputedStyle(screen.getByText("no activity yet.")).fontSize).toBe("13px");

    const record = screen.getByRole("button", { name: /A concrete claim/ });
    expect(window.getComputedStyle(record).minHeight).toBe("40px");
    expect(window.getComputedStyle(record).fontSize).toBe("13px");
    expect(window.getComputedStyle(record).fontVariantNumeric).toBe("tabular-nums");
    expect(window.getComputedStyle(screen.getByText("A concrete claim")).fontSize).toBe("13px");
    expect(window.getComputedStyle(screen.getByText("states")).fontSize).toBe("12px");
    expect(window.getComputedStyle(screen.getByText("live, rejected, resolved")).fontSize).toBe("13px");

    expect(window.getComputedStyle(screen.getByText("operator rationale")).fontSize).toBe("13px");
    expect(window.getComputedStyle(screen.getByText("chunk one")).fontSize).toBe("13px");
    expect(window.getComputedStyle(screen.getByText("results")).fontSize).toBe("12px");
    expect(window.getComputedStyle(screen.getByText("matches")).fontSize).toBe("12px");
    expect(window.getComputedStyle(screen.getByText("2")).fontSize).toBe("13px");

    const argument = screen.getByText("symbol").parentElement;
    if (!(argument instanceof HTMLElement)) throw new Error("Expected the tool argument row");
    expect(window.getComputedStyle(argument).fontSize).toBe("13px");
    expect(window.getComputedStyle(screen.getByText("main")).fontSize).toBe("13px");
  });

  it("puts a winning focus-visible ring on the actual steering and form inputs", () => {
    const post = { mutate: vi.fn(), isPending: false };
    render(
      <>
        <SteeringBar invId="inv-1" post={post} />
        <SpawnBranchForm listId="families" branchList={[]} disabled={false} pending={false} onSpawn={vi.fn()} />
      </>,
    );
    const steering = screen.getByRole("textbox", { name: "operator steering context" });
    const family = screen.getByRole("combobox", { name: "strategy family" });
    expect(steering.classList.contains("xray-steering-input")).toBe(true);
    expect(family.classList.contains("xray-field")).toBe(true);
    expect(window.getComputedStyle(steering).fontSize).toBe("13px");
    expect(window.getComputedStyle(family).height).toBe("32px");

    steering.focus();
    expect(document.activeElement).toBe(steering);
    const steeringStyle = window.getComputedStyle(steering);
    expect(steeringStyle.outlineStyle).toBe("solid");
    expect(steeringStyle.outlineWidth).toBe("2px");
    expect(steeringStyle.outlineColor).toBe("rgb(85, 201, 238)");

    family.focus();
    const familyStyle = window.getComputedStyle(family);
    expect(familyStyle.outlineStyle).toBe("solid");
    expect(familyStyle.outlineWidth).toBe("2px");
    expect(familyStyle.outlineColor).toBe("rgb(85, 201, 238)");
    expect(window.getComputedStyle(screen.getByRole("button", { name: "spawn" })).height).toBe("32px");
  });

  it("derives lifecycle colors and icons from the actual status", () => {
    const unused = (): void => undefined;
    const shell: XRayShell = {
      focus: "transcript",
      setFocus: unused,
      zoom: null,
      setZoom: unused,
      pinned: [],
      setPinned: unused,
      help: false,
      setHelp: unused,
      palette: false,
      setPalette: unused,
      palQuery: "",
      setPalQuery: unused,
      palSel: 0,
      setPalSel: unused,
      pv: () => ({ focused: false }),
    };
    const cases: ReadonlyArray<{
      status: string;
      tone: string;
      color: string;
      icon: string;
      background?: string;
      inactive?: boolean;
    }> = [
      { status: "created", tone: "info", color: "rgb(97, 185, 255)", icon: "i" },
      { status: "paused", tone: "warn", color: "rgb(242, 180, 92)", icon: "!" },
      { status: "stalled", tone: "warn", color: "rgb(242, 180, 92)", icon: "!" },
      { status: "abandoned", tone: "muted", color: "rgb(184, 200, 214)", icon: "–" },
      { status: "running", tone: "active", color: "rgb(7, 13, 22)", background: "rgb(88, 214, 164)", icon: "▶" },
      { status: "completed", tone: "success", color: "rgb(7, 13, 22)", background: "rgb(88, 214, 164)", icon: "✓" },
      { status: "failed", tone: "err", color: "rgb(255, 114, 133)", icon: "×" },
      { status: "error", tone: "err", color: "rgb(255, 114, 133)", icon: "×", inactive: true },
      { status: "loading", tone: "muted", color: "rgb(184, 200, 214)", icon: "–", inactive: true },
      { status: "unknown", tone: "muted", color: "rgb(184, 200, 214)", icon: "–", inactive: true },
    ];
    render(
      <>
        {cases.map((test) => (
          <StatusStrip key={test.status} status={test.status} inactive={test.inactive} view="overview" onNavigate={vi.fn()} shell={shell}>
            <span>{test.status} detail</span>
          </StatusStrip>
        ))}
      </>,
    );

    for (const test of cases) {
      const badge = screen.getByText(test.status);
      expect(badge.textContent).toContain(test.status);
      expect(badge.getAttribute("data-status-state")).toBe(test.tone);
      expect(badge.querySelector(".xray-run-status-icon")?.textContent).toBe(test.icon);
      const style = window.getComputedStyle(badge);
      expect(style.color).toBe(test.color);
      expect(style.fontSize).toBe("12px");
      expect(style.minHeight).toBe("32px");
      if (test.background) expect(style.backgroundColor).toBe(test.background);
      if (test.inactive) expect(badge.getAttribute("data-status-tone")).toBe("inactive");
    }
  });
});
