// @vitest-environment jsdom

import { readFileSync } from "node:fs";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
  it("renders named focused panels, domain tones, and enabled actions", async () => {
    const user = userEvent.setup();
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
            branches={[{ id: "branch-1", status: "active", persona_voice: "maddie" }]}
            votes={["approve", "reject"]}
            pending={false}
            onSubmit={vi.fn()}
          />
        </Panel>
        <ActButton label="fork" tone="accent" onClick={vi.fn()} />
      </>,
    );

    const panel = screen.getByRole("region", { name: "reviews" });
    expect(panel.getAttribute("data-state")).toBe("focused");

    const rejection = screen.getByText("reject", { selector: "span" });
    expect(rejection.style.color).toBe("var(--status-err)");
    expect(window.getComputedStyle(screen.getByText(review.comment)).fontSize).toBe("13px");

    await user.click(screen.getByRole("combobox", { name: "reviewer branch" }));
    await user.click(await screen.findByRole("option", { name: /maddie/i }));
    const castVote = screen.getByRole("button", { name: "cast vote" });
    const fork = screen.getByRole("button", { name: "fork" });
    expect((castVote as HTMLButtonElement).disabled).toBe(false);
    expect((fork as HTMLButtonElement).disabled).toBe(false);
    expect(fork.getAttribute("data-tone")).toBe("accent");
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

    expect(screen.getByRole("region", { name: "records" })).toBeTruthy();
    expect(screen.getByText("no activity yet.")).toBeTruthy();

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

  it("keeps steering and spawn fields focusable and operable", () => {
    const post = { mutate: vi.fn(), isPending: false };
    const onSpawn = vi.fn();
    render(
      <>
        <SteeringBar invId="inv-1" post={post} />
        <SpawnBranchForm listId="families" branchList={[]} disabled={false} pending={false} onSpawn={onSpawn} />
      </>,
    );
    const steering = screen.getByRole("textbox", { name: "operator steering context" });
    const family = screen.getByRole("combobox", { name: "strategy family" });

    steering.focus();
    expect(document.activeElement).toBe(steering);
    fireEvent.change(steering, { target: { value: "inspect the boundary" } });
    fireEvent.keyDown(steering, { key: "Enter" });
    expect(post.mutate).toHaveBeenCalledWith(
      { text: "inspect the boundary", intent: "steering" },
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    );

    family.focus();
    expect(document.activeElement).toBe(family);
    fireEvent.change(family, { target: { value: "parser-review" } });
    const spawn = screen.getByRole("button", { name: "spawn" });
    expect((spawn as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(spawn);
    expect(onSpawn).toHaveBeenCalledWith(
      { strategy_family: "parser-review", persona_voice: null, rationale: "", parent_branch_id: null },
      expect.any(Function),
    );
  });

  it("derives lifecycle presentation state from the actual status", () => {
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
      inactive?: boolean;
    }> = [
      { status: "created", tone: "info" },
      { status: "paused", tone: "warn" },
      { status: "stalled", tone: "warn" },
      { status: "abandoned", tone: "muted" },
      { status: "running", tone: "active" },
      { status: "completed", tone: "success" },
      { status: "failed", tone: "err" },
      { status: "error", tone: "err", inactive: true },
      { status: "loading", tone: "muted", inactive: true },
      { status: "unknown", tone: "muted", inactive: true },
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
      const badge = screen.getByRole("status", { name: `run status ${test.status}` });
      expect(badge.textContent).toContain(test.status);
      expect(badge.getAttribute("data-status-state")).toBe(test.tone);
      if (test.inactive) expect(badge.getAttribute("data-status-tone")).toBe("inactive");
    }
  });
});
