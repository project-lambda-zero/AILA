import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Hypothesis, LedgerRow } from "../../../../api/types";
import { RecordsView } from "./RecordsView";

const LEDGER: LedgerRow = {
  id: 1,
  kind: "discovery",
  decision_target: null,
  decision_approved: null,
  text: "before refresh",
  status: "open",
};

const HYP: Hypothesis = { id: "h1", claim: "before claim", state: "live", why_plausible: "before rationale" };

function props() {
  return {
    pv: () => ({ focused: false }),
    branchMap: new Map(),
    narrativeLedger: [LEDGER],
    auditLedger: [],
    visibleLedger: [LEDGER],
    showAudit: false,
    setShowAudit: vi.fn(),
    ledgerSel: LEDGER,
    setLedgerSel: vi.fn(),
    hypList: [HYP],
    liveHyps: 1,
    hypSel: HYP,
    setHypSel: vi.fn(),
  };
}

afterEach(cleanup);

describe("RecordsView refreshed selection", () => {
  it("renders the latest ledger and hypothesis objects for retained ids", () => {
    const view = render(<RecordsView {...props()} />);
    const freshLedger = { ...LEDGER, text: "after refresh", status: "ratified" };
    const freshHyp = { ...HYP, claim: "after claim", why_plausible: "after rationale", state: "resolved" };
    view.rerender(<RecordsView {...props()} narrativeLedger={[freshLedger]} visibleLedger={[freshLedger]} hypList={[freshHyp]} liveHyps={0} />);

    expect(screen.queryByText("before refresh")).toBeNull();
    expect(screen.queryByText("before rationale")).toBeNull();
    expect(screen.getAllByText("after refresh").length).toBeGreaterThan(0);
    expect(screen.getAllByText("ratified").length).toBeGreaterThan(0);
    expect(screen.getAllByText("after claim").length).toBeGreaterThan(0);
    expect(screen.getByText("after rationale")).toBeTruthy();
  });

  it("does not show a deleted or previous-investigation selection", () => {
    const otherLedger = { ...LEDGER, id: 2, text: "other case" };
    const otherHyp = { ...HYP, id: "h2", claim: "other hypothesis" };
    render(<RecordsView {...props()} narrativeLedger={[otherLedger]} visibleLedger={[otherLedger]} hypList={[otherHyp]} />);

    expect(screen.getByText("Select an entry on the left.")).toBeTruthy();
    expect(screen.queryByText("before refresh")).toBeNull();
    expect(screen.queryByText("before rationale")).toBeNull();
  });
});
