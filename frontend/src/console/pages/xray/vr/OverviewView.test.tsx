import type { ReactNode } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { XRayShell } from "../useXRayShell";
import { OverviewView } from "./OverviewView";
import type { TurnsPanelProps } from "./TurnsPanel";

vi.mock("../chrome", () => ({
  OverviewDrawers: ({ renderBody }: { renderBody: (id: "engine") => ReactNode }) => <>{renderBody("engine")}</>,
}));

vi.mock("./TurnsPanel", () => ({ TurnsPanel: () => null }));
vi.mock("./InvestigationTargets", () => ({ InvestigationTargets: () => null }));

describe("VR overview engine metrics", () => {
  it("keeps loop and hypothesis counts as separate values", () => {
    render(
      <OverviewView
        turns={{} as TurnsPanelProps}
        shell={{} as XRayShell}
        openDrawer="engine"
        setOpenDrawer={vi.fn()}
        inv={undefined}
        caseId="VR-1"
        target="Parser investigation"
        hypList={[{ state: "live" }, { state: "live" }, { state: "rejected" }, { state: "draft" }] as never}
        liveHyps={2}
        branchList={[{ status: "active" }, { status: "completed" }, { status: "active" }] as never}
        turnCount={8}
        promoted={1}
        recentMsgs={[]}
        resolvePersona={vi.fn()}
        onOpenHypothesis={vi.fn()}
      />,
    );

    expect(screen.getByText("3 total")).toBeInTheDocument();
    expect(screen.getByText("2 active")).toBeInTheDocument();
    expect(screen.getByText("2 live")).toBeInTheDocument();
    expect(screen.getByText("1 rejected")).toBeInTheDocument();
    expect(screen.getByText("4 total")).toBeInTheDocument();
  });
});
