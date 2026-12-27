// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ModulePageProps } from "../contract";
import { GOD_TIER_ADMIN_ITEMS } from "../nav";
import { PAGE_REGISTRY } from "./registry";

const access = vi.hoisted(() => ({ godTier: false }));

vi.mock("../../api/admin", () => ({
  useIsGodTierAdmin: () => access.godTier,
}));

vi.mock("../window", () => ({
  ConsoleWindow: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

vi.mock("./ConfiguredDataPage", () => ({
  default: ({ configKey }: { configKey: string }) => <div data-testid="authorized-page">{configKey}</div>,
}));
vi.mock("./OpsWarRoom", () => ({ default: () => <div data-testid="authorized-page">admin:ops-war-room</div> }));
vi.mock("./admin/TaskQueuePage", () => ({ default: () => <div data-testid="authorized-page">admin:task-queue</div> }));
vi.mock("./admin/ReconcilePage", () => ({ default: () => <div data-testid="authorized-page">admin:reconcile</div> }));
vi.mock("./admin/CrossTeamHeatmapPage", () => ({ default: () => <div data-testid="authorized-page">admin:cross-team-heatmap</div> }));
vi.mock("./admin/PatchAttemptsPage", () => ({ default: () => <div data-testid="authorized-page">admin:patch-attempts</div> }));
vi.mock("./admin/RetrievalEvaluationPage", () => ({ default: () => <div data-testid="authorized-page">admin:retrieval-evaluation</div> }));
vi.mock("./admin/JournalReplayPage", () => ({ default: () => <div data-testid="authorized-page">admin:journal-replay</div> }));
vi.mock("../wizards/OnboardingWizard", () => ({ default: () => <div data-testid="authorized-page">admin:onboarding</div> }));

const noop = (): void => undefined;
const props: ModulePageProps = {
  windowId: "restricted-page",
  title: "restricted page",
  section: null,
  isFullscreen: false,
  onBack: noop,
  onMinimize: noop,
  onToggleFullscreen: noop,
  onNavigate: noop,
};

afterEach(() => {
  cleanup();
  access.godTier = false;
});

describe("platform-admin page registry access", () => {
  it.each(GOD_TIER_ADMIN_ITEMS)("%s is hidden from restricted direct routes without mounting its page", async (item) => {
    const key = `admin:${item.replaceAll(" ", "-")}`;
    const entry = PAGE_REGISTRY[key];
    expect(entry).toBeDefined();
    access.godTier = false;

    render(entry.render(props));

    expect(await screen.findByText("Platform administrator access required")).toBeTruthy();
    expect(screen.queryByTestId("authorized-page")).toBeNull();
    if (key === "admin:onboarding") {
      expect(screen.queryByRole("progressbar")).toBeNull();
      expect(screen.queryByRole("button", { name: "next" })).toBeNull();
    }
  });

  it.each(GOD_TIER_ADMIN_ITEMS)("%s remains registered and renders for platform administrators", async (item) => {
    const key = `admin:${item.replaceAll(" ", "-")}`;
    const entry = PAGE_REGISTRY[key];
    expect(entry).toBeDefined();
    access.godTier = true;

    render(entry.render(props));

    expect((await screen.findByTestId("authorized-page")).textContent).toBe(key);
    expect(screen.queryByText("Platform administrator access required")).toBeNull();
  });
});
