// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Hypothesis, Investigation } from "../../../../api/types";
import { FindingView } from "./FindingView";

vi.mock("./OutcomeReviews", () => ({ OutcomeReviews: () => null }));
vi.mock("./DraftPoc", () => ({ PocPanelBody: () => null }));

afterEach(cleanup);

describe("VR finding provenance", () => {
  it("distinguishes confidence from severity and labels a hypothesis-derived draft", () => {
    const inv: Investigation = {
      id: "inv-1",
      title: "Parser investigation",
      status: "running",
      primary_outcome_confidence: "high",
    };
    const topHyp: Hypothesis = {
      id: "hyp-1",
      claim: "The parser can overrun its length-prefixed buffer.",
      state: "live",
      why_plausible: "The length reaches allocation without a boundary check.",
    };
    render(<FindingView
      pv={() => ({ focused: false })}
      invId="inv-1"
      inv={inv}
      branchList={[]}
      caseId="VR-TEST"
      outcomeMsg={undefined}
      topHyp={topHyp}
      taintMsgs={[]}
      pocMsg={undefined}
      crashMsg={undefined}
    />);

    expect(screen.getByText("confidence high")).toBeTruthy();
    expect(screen.getByText("severity not recorded")).toBeTruthy();
    expect(screen.getByText("hypothesis-derived draft")).toBeTruthy();
    expect(screen.getByText(topHyp.claim)).toBeTruthy();
    expect(screen.getByRole("note").textContent).toContain("not a ratified vulnerability outcome");
    expect(screen.getByText("hypothesis-derived · awaiting investigation evidence")).toBeTruthy();
  });
});
