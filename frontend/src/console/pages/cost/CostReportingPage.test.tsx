// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import CostReportingPage from "./CostReportingPage";

vi.mock("./CostOverview", () => ({ default: () => <div>overview</div> }));
vi.mock("./CostEstimates", () => ({ default: () => <div>estimates</div> }));
vi.mock("./CostDetail", () => ({ default: () => <div>detail</div> }));
vi.mock("./CostConfigs", () => ({ default: () => <section data-testid="cost-configs">configs</section> }));

beforeEach(() => window.history.replaceState({}, "", "/"));
afterEach(cleanup);

describe("CostReportingPage integrated Tabs sizing", () => {
  it("owns a bounded column flex chain from Tabs through the configs panel", async () => {
    render(<CostReportingPage windowId="cost" title="cost" onBack={vi.fn()} onMinimize={vi.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: "configs" }));

    expect(await screen.findByTestId("cost-configs")).toBeTruthy();
    const tabs = document.querySelector('[data-slot="tabs"]');
    const main = tabs?.querySelector("main");
    const panel = screen.getByTestId("cost-configs").closest('[data-slot="tabs-content"]');
    const navigation = screen.getByRole("navigation", { name: "cost page segments" });

    expect(tabs?.className).toContain("flex-col");
    expect(tabs?.className).toContain("flex-1");
    expect(tabs?.className).toContain("min-h-0");
    expect(tabs?.className).toContain("overflow-hidden");
    expect(main?.className).toContain("flex-col");
    expect(main?.className).toContain("flex-1");
    expect(main?.className).toContain("min-h-0");
    expect(main?.className).toContain("overflow-hidden");
    expect(panel?.className).toContain("flex-col");
    expect(panel?.className).toContain("flex-1");
    expect(panel?.className).toContain("min-h-0");
    expect(panel?.className).toContain("overflow-hidden");
    expect(navigation.className).toContain("flex-none");
    expect(navigation.className).toContain("overflow-x-auto");
    expect(navigation.className).toContain("[@media(max-height:400px)]:py-1");
    expect(screen.getByText("spend, estimates, breakdowns, ROI, and cost configuration").className).toContain("[@media(max-height:400px)]:hidden");
  });
});
