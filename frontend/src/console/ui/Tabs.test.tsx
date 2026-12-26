import { useState } from "react";
import type { ReactNode } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { expectNoAxeViolations } from "../../test/axe";
import { Tabs } from "./Tabs";

const labels: Record<string, string> = {
  overview: "Overview panel",
  evidence: "Evidence panel",
  activity: "Activity panel",
};

function TabsFixture({
  activation,
  onChange,
  disabledEvidence = false,
}: {
  activation?: "automatic" | "manual";
  onChange?: (id: string) => void;
  disabledEvidence?: boolean;
}) {
  const [activeId, setActiveId] = useState("overview");
  return (
    <main>
      <Tabs
        idPrefix="finding"
        items={[
          { id: "overview", label: "Overview" },
          { id: "evidence", label: "Evidence", count: 4, disabled: disabledEvidence },
          { id: "activity", label: "Activity", count: 2 },
        ]}
        activeId={activeId}
        onChange={(id) => {
          onChange?.(id);
          setActiveId(id);
        }}
        ariaLabel="Finding sections"
        activation={activation}
      >
        <p>{labels[activeId]}</p>
      </Tabs>
    </main>
  );
}

function RenderPropTabsFixture({
  renderPanel,
  keepMounted = false,
}: {
  renderPanel: (id: string) => ReactNode;
  keepMounted?: boolean;
}) {
  const [activeId, setActiveId] = useState("overview");
  return (
    <Tabs
      idPrefix="rendered-finding"
      items={[
        { id: "overview", label: "Overview" },
        { id: "evidence", label: "Evidence" },
        { id: "activity", label: "Activity" },
      ]}
      activeId={activeId}
      onChange={setActiveId}
      ariaLabel="Rendered finding sections"
      keepMounted={keepMounted}
    >
      {renderPanel}
    </Tabs>
  );
}

describe("Tabs", () => {
  it("connects the selected tab to its panel and provides a logical Tab stop", async () => {
    const user = userEvent.setup();
    const { container } = render(<TabsFixture />);
    const tablist = screen.getByRole("tablist", { name: "Finding sections" });
    const overview = screen.getByRole("tab", { name: "Overview" });
    const evidence = screen.getByRole("tab", { name: /Evidence/ });
    const activity = screen.getByRole("tab", { name: /Activity/ });
    const panel = screen.getByRole("tabpanel");

    expect(tablist).toContainElement(overview);
    expect(overview).toHaveAttribute("aria-selected", "true");
    expect(overview).toHaveAttribute("tabindex", "0");
    expect(evidence).toHaveAttribute("aria-selected", "false");
    expect(evidence).toHaveAttribute("tabindex", "-1");
    expect(activity).toHaveAttribute("tabindex", "-1");
    expect(overview).toHaveAttribute("aria-controls", panel.id);
    expect(panel).toHaveAttribute("aria-labelledby", overview.id);
    expect(panel).toHaveTextContent("Overview panel");
    expect(new Set([overview, evidence, activity].map((tab) => tab.getAttribute("aria-controls"))).size).toBe(3);

    await user.tab();
    expect(overview).toHaveFocus();
    await user.tab();
    expect(panel).toHaveFocus();

    await expectNoAxeViolations(container);
  });

  it("moves focus without selecting in manual mode and activates with Enter or Space", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<TabsFixture onChange={onChange} />);
    const overview = screen.getByRole("tab", { name: "Overview" });
    const evidence = screen.getByRole("tab", { name: /Evidence/ });
    const activity = screen.getByRole("tab", { name: /Activity/ });

    await user.tab();
    await user.keyboard("{ArrowRight}");
    expect(evidence).toHaveFocus();
    expect(overview).toHaveAttribute("aria-selected", "true");
    expect(evidence).toHaveAttribute("aria-selected", "false");
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Overview panel");
    expect(onChange).not.toHaveBeenCalled();

    await user.keyboard("{Enter}");
    expect(evidence).toHaveAttribute("aria-selected", "true");
    expect(overview).toHaveAttribute("aria-selected", "false");
    expect(overview).toHaveAttribute("tabindex", "-1");
    expect(evidence).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Evidence panel");
    expect(screen.getByRole("tabpanel")).toHaveAttribute("aria-labelledby", evidence.id);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith("evidence");

    await user.keyboard("{End}");
    expect(activity).toHaveFocus();
    expect(evidence).toHaveAttribute("aria-selected", "true");
    await user.keyboard(" ");
    expect(activity).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Activity panel");
    expect(onChange).toHaveBeenLastCalledWith("activity");

    await user.keyboard("{Home}");
    expect(overview).toHaveFocus();
    expect(activity).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Activity panel");
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it("selects on navigation in automatic mode and skips disabled tabs", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<TabsFixture activation="automatic" onChange={onChange} disabledEvidence />);
    const overview = screen.getByRole("tab", { name: "Overview" });
    const evidence = screen.getByRole("tab", { name: /Evidence/ });
    const activity = screen.getByRole("tab", { name: /Activity/ });

    expect(evidence).toBeDisabled();
    await user.tab();
    await user.keyboard("{ArrowRight}");
    expect(activity).toHaveFocus();
    expect(activity).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Activity panel");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith("activity");

    await user.keyboard("{Home}");
    expect(overview).toHaveFocus();
    expect(overview).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Overview panel");
    expect(onChange).toHaveBeenLastCalledWith("overview");
  });

  it("renders only the active function panel until another tab is selected", async () => {
    const user = userEvent.setup();
    const renderPanel = vi.fn((id: string) => <p>{labels[id]}</p>);
    render(<RenderPropTabsFixture renderPanel={renderPanel} />);

    expect(screen.getByText("Overview panel")).toBeVisible();
    expect(screen.queryByText("Evidence panel")).not.toBeInTheDocument();
    expect(screen.queryByText("Activity panel")).not.toBeInTheDocument();
    expect(renderPanel).toHaveBeenCalledWith("overview");
    expect(renderPanel).not.toHaveBeenCalledWith("evidence");
    expect(renderPanel).not.toHaveBeenCalledWith("activity");

    await user.click(screen.getByRole("tab", { name: "Evidence" }));
    expect(screen.getByText("Evidence panel")).toBeVisible();
    expect(screen.queryByText("Overview panel")).not.toBeInTheDocument();
    expect(screen.queryByText("Activity panel")).not.toBeInTheDocument();
    expect(renderPanel).toHaveBeenCalledWith("evidence");
    expect(renderPanel).not.toHaveBeenCalledWith("activity");
  });

  it("keeps function panels mounted but hidden and preserves their local input state", async () => {
    const user = userEvent.setup();
    render(
      <RenderPropTabsFixture
        keepMounted
        renderPanel={(id) => <input aria-label={`${id} draft`} defaultValue="" />}
      />,
    );

    const evidenceTab = screen.getByRole("tab", { name: "Evidence" });
    const evidencePanel = document.getElementById(evidenceTab.getAttribute("aria-controls") ?? "");
    if (!evidencePanel) throw new Error("Evidence tab has no associated panel");
    expect(evidencePanel).toHaveAttribute("role", "tabpanel");
    expect(evidencePanel).toHaveAttribute("aria-labelledby", evidenceTab.id);
    expect(evidencePanel).not.toBeVisible();
    expect(screen.getByLabelText("activity draft")).not.toBeVisible();
    const overviewDraft = screen.getByRole("textbox", { name: "overview draft" });
    await user.type(overviewDraft, "preserve overview");

    await user.click(screen.getByRole("tab", { name: "Evidence" }));
    const evidenceDraft = screen.getByRole("textbox", { name: "evidence draft" });
    await user.type(evidenceDraft, "preserve evidence");
    expect(screen.getByLabelText("overview draft")).toBe(overviewDraft);
    expect(overviewDraft).not.toBeVisible();

    await user.click(screen.getByRole("tab", { name: "Overview" }));
    expect(screen.getByRole("textbox", { name: "overview draft" })).toBe(overviewDraft);
    expect(overviewDraft).toHaveValue("preserve overview");

    await user.click(screen.getByRole("tab", { name: "Evidence" }));
    expect(screen.getByRole("textbox", { name: "evidence draft" })).toBe(evidenceDraft);
    expect(evidenceDraft).toHaveValue("preserve evidence");
  });
});
