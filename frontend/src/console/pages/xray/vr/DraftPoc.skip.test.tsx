// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Investigation, VrFinding } from "../../../../api/types";
import { PocPanelBody } from "./DraftPoc";

const finding: VrFinding = {
  id: "finding-1",
  root_cause: "Unchecked length",
  vulnerable_function: "parse_packet",
  poc: null,
  poc_skip_reason: "verifier_refuted_conf_0.98: not reproducible",
};
const investigation: Investigation = {
  id: "investigation-1",
  title: "Parser investigation",
  linked_finding_ids: ["finding-1"],
};

vi.mock("../../../../api/hooks", () => ({
  useVrFinding: () => ({ data: finding, isSuccess: true, isLoading: false, isError: false, dataUpdatedAt: 0 }),
  useDraftPoc: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("../LazyCode", () => ({ LazyCodeBlock: () => null }));

afterEach(cleanup);

describe("VR PoC skip reason", () => {
  it("explains why no proof of concept was drafted", () => {
    render(<PocPanelBody inv={investigation} pocMsg={undefined} />);

    expect(screen.getByText("PoC drafting skipped: verifier_refuted_conf_0.98: not reproducible")).toBeTruthy();
    expect(screen.queryByText(/Drafting on the VR worker/)).toBeNull();
  });
});
