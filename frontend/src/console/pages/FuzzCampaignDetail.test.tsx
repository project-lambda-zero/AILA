// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { FuzzProposalRow } from "../../api/fuzz";
import FuzzCampaignDetail from "./FuzzCampaignDetail";

const proposal: FuzzProposalRow = {
  id: "proposal-1", target_id: "target-1", workspace_id: "workspace-1", investigation_id: null,
  outcome_id: null, profile: "default", rationale: "Increase coverage", confidence: "high", status: "pending",
  suggested_engine_id: "afl", suggested_strategy_id: "default", suggested_duration_hours: 2,
  harness_source: null, harness_language: null, harness_build_command: null, harness_target_path: null,
  accepted_campaign_id: null, created_at: null, updated_at: null,
};

vi.mock("../../api/auth", () => ({ useAuth: (selector: (state: unknown) => unknown) => selector({ user: { id: "user-1", username: "operator" } }) }));
vi.mock("../../api/fuzz", () => ({
  CRASH_TRIAGE_VERDICTS: ["untriaged", "security_relevant", "likely_harmless", "duplicate", "needs_manual_review"],
  useAcceptFuzzProposal: () => ({ mutate: vi.fn(), isPending: false, isError: false }),
  useRejectFuzzProposal: () => ({ mutate: vi.fn(), isPending: false, isError: false }),
  useTriageFuzzCrash: () => ({ mutate: vi.fn(), isPending: false, isError: false }),
  useFuzzProposals: () => ({ data: [proposal], isLoading: false, isError: false, isSuccess: true, isFetching: false, error: null, refetch: vi.fn() }),
  useFuzzCrashes: () => ({ data: [], isLoading: false, isError: false, isSuccess: true, isFetching: false, error: null, refetch: vi.fn() }),
}));
vi.mock("./FuzzTelemetryChart", () => ({ default: () => <div>telemetry</div> }));

afterEach(cleanup);

describe("FuzzCampaignDetail proposal decisions", () => {
  it("names the proposal actions and gives consistent duration guidance and validation", () => {
    render(<FuzzCampaignDetail campaignId="campaign-1" targetId="target-1" campaignStatus="completed" />);
    fireEvent.click(screen.getByRole("button", { name: /proposals/ }));
    fireEvent.click(screen.getByRole("button", { name: "Review proposal acceptance" }));
    expect(screen.getByRole("button", { name: "Accept proposal" })).toBeTruthy();
    expect(screen.getByText("Enter a whole number from 1 to 720 hours.")).toBeTruthy();
    fireEvent.change(screen.getByRole("spinbutton", { name: "Duration (hours)" }), { target: { value: "0.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Accept proposal" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Duration (hours) must be a whole number from 1 to 720.");
  });
});
