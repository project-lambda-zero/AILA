import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createWorkstream } from "./model";
import { WorkstreamTabs } from "./WorkstreamTabs";

const NOW = "2026-12-15T12:00:00.000Z";
afterEach(cleanup);

describe("WorkstreamTabs", () => {
  it("selects, explicitly creates, and closes workstreams through stock controls", () => {
    const workstreams = [createWorkstream("vr", "vr", "VR", NOW), createWorkstream("malware", "malware", "Malware", NOW)];
    const onSelect = vi.fn();
    const onNew = vi.fn();
    const onClose = vi.fn();
    render(<WorkstreamTabs workstreams={workstreams} activeWorkstreamId="vr" onSelect={onSelect} onNew={onNew} onClose={onClose} />);

    fireEvent.click(screen.getByRole("tab", { name: "Malware" }));
    expect(onSelect).toHaveBeenCalledWith("malware");
    fireEvent.click(screen.getByRole("button", { name: "New workstream" }));
    expect(onNew).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTitle("Remove VR tab"));
    expect(onClose).toHaveBeenCalledWith("vr");
  });

  it("keeps tablist children semantic and connects the selected tab to its tabpanel", () => {
    const workstreams = [createWorkstream("vr", "vr", "VR", NOW), createWorkstream("malware", "malware", "Malware", NOW)];
    render(
      <>
        <WorkstreamTabs workstreams={workstreams} activeWorkstreamId="vr" onSelect={vi.fn()} onNew={vi.fn()} onClose={vi.fn()} />
        <section id="workstream-panel-vr" role="tabpanel" aria-labelledby="workstream-tab-vr" />
      </>,
    );

    const tablist = screen.getByRole("tablist", { name: "Workstreams" });
    expect(within(tablist).getAllByRole("tab")).toHaveLength(2);
    expect(within(tablist).queryByRole("button")).toBeNull();
    const selected = screen.getByRole("tab", { name: "VR", selected: true });
    expect(selected.getAttribute("aria-controls")).toBe("workstream-panel-vr");
    expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(selected.id);
  });

  it("keeps explicit New available when no workstream is selected", () => {
    const onNew = vi.fn();
    render(<WorkstreamTabs workstreams={[]} activeWorkstreamId={null} onSelect={vi.fn()} onNew={onNew} onClose={vi.fn()} />);
    expect(screen.queryByRole("tab")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "New workstream" }));
    expect(onNew).toHaveBeenCalledTimes(1);
  });

  it("recovers overflowed tabs through an accessible all-workstreams menu", async () => {
    const workstreams = [
      createWorkstream("vr", "vr", "Current vulnerability investigation with a long title", NOW),
      createWorkstream("malware", "malware", "Overflowed malware analysis", NOW),
      createWorkstream("forensics", "forensics", "Overflowed forensic review", NOW),
    ];
    const onSelect = vi.fn();
    const user = userEvent.setup();
    render(<WorkstreamTabs workstreams={workstreams} activeWorkstreamId="vr" onSelect={onSelect} onNew={vi.fn()} onClose={vi.fn()} />);

    const trigger = screen.getByRole("button", { name: "Show all workstreams" });
    trigger.focus();
    await user.keyboard("{Enter}");
    expect((await screen.findByRole("menuitem", { name: /Current vulnerability investigation/ })).getAttribute("aria-current")).toBe("page");
    await user.click(await screen.findByRole("menuitem", { name: "Overflowed forensic review" }));

    expect(onSelect).toHaveBeenCalledWith("forensics");
  });

  it("retains roving arrow selection and Delete to close", () => {
    const workstreams = [createWorkstream("vr", "vr", "VR", NOW), createWorkstream("malware", "malware", "Malware", NOW)];
    const onSelect = vi.fn();
    const onClose = vi.fn();
    render(<WorkstreamTabs workstreams={workstreams} activeWorkstreamId="vr" onSelect={onSelect} onNew={vi.fn()} onClose={onClose} />);
    const vr = screen.getByRole("tab", { name: "VR" });
    vr.focus();
    fireEvent.keyDown(vr, { key: "ArrowRight" });
    expect(onSelect).toHaveBeenCalledWith("malware");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Malware" }));
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Delete" });
    expect(onClose).toHaveBeenCalledWith("malware");
    expect(document.activeElement).toBe(vr);
  });

  it("focuses New workstream after Delete removes the final tab", async () => {
    const workstream = createWorkstream("vr", "vr", "VR", NOW);
    render(<WorkstreamTabs workstreams={[workstream]} activeWorkstreamId="vr" onSelect={vi.fn()} onNew={vi.fn()} onClose={vi.fn()} onRename={vi.fn()} />);
    const tab = screen.getByRole("tab", { name: "VR" });
    tab.focus();
    fireEvent.keyDown(tab, { key: "Delete" });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "New workstream" })));
  });

  it("scrolls the selected tab into view and submits a user-chosen name", async () => {
    const workstreams = [createWorkstream("vr", "vr", "VR", NOW), createWorkstream("malware", "malware", "Malware", NOW)];
    const onRename = vi.fn();
    const view = render(
      <WorkstreamTabs
        workstreams={workstreams}
        activeWorkstreamId="vr"
        onSelect={vi.fn()}
        onNew={vi.fn()}
        onClose={vi.fn()}
        onRename={onRename}
      />,
    );
    const malwareTab = screen.getByRole("tab", { name: "Malware" });
    const scrollIntoView = vi.fn();
    Object.defineProperty(malwareTab, "scrollIntoView", {
      configurable: true,
      value: scrollIntoView,
    });

    view.rerender(
      <WorkstreamTabs
        workstreams={workstreams}
        activeWorkstreamId="malware"
        onSelect={vi.fn()}
        onNew={vi.fn()}
        onClose={vi.fn()}
        onRename={onRename}
      />,
    );
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
    expect(malwareTab.getAttribute("aria-keyshortcuts")).toBe("F2 Delete");
    expect(malwareTab.getAttribute("aria-describedby")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Rename .* tab/ })).toBeNull();

    fireEvent.doubleClick(malwareTab);
    const input = screen.getByLabelText("Workstream name");
    fireEvent.change(input, { target: { value: "  Analyze the sample  " } });
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));
    expect(onRename).toHaveBeenCalledWith("malware", "Analyze the sample");
    await waitFor(() => expect(document.activeElement?.id).toBe("workstream-tab-malware"));
  });

  it("starts renaming with F2 only on the focused active tab and preserves Cancel", async () => {
    const workstreams = [createWorkstream("vr", "vr", "VR", NOW), createWorkstream("malware", "malware", "Malware", NOW)];
    const onRename = vi.fn();
    render(
      <WorkstreamTabs
        workstreams={workstreams}
        activeWorkstreamId="vr"
        onSelect={vi.fn()}
        onNew={vi.fn()}
        onClose={vi.fn()}
        onRename={onRename}
      />,
    );

    fireEvent.keyDown(screen.getByRole("tab", { name: "Malware" }), { key: "F2" });
    expect(screen.queryByLabelText("Workstream name")).toBeNull();

    const activeTab = screen.getByRole("tab", { name: "VR" });
    activeTab.focus();
    fireEvent.keyDown(activeTab, { key: "F2" });
    expect((screen.getByLabelText("Workstream name") as HTMLInputElement).value).toBe("VR");
    expect(activeTab.getAttribute("title")).toContain("Double-click or press F2 to rename");

    fireEvent.click(screen.getByRole("button", { name: "Cancel rename" }));
    expect(screen.queryByLabelText("Workstream name")).toBeNull();
    expect(onRename).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement?.id).toBe("workstream-tab-vr"));
  });

  it("cancels rename with Escape and restores the active tab", async () => {
    const workstream = createWorkstream("vr", "vr", "VR", NOW);
    render(<WorkstreamTabs workstreams={[workstream]} activeWorkstreamId="vr" onSelect={vi.fn()} onNew={vi.fn()} onClose={vi.fn()} onRename={vi.fn()} />);
    const tab = screen.getByRole("tab", { name: "VR" });
    tab.focus();
    fireEvent.keyDown(tab, { key: "F2" });
    fireEvent.keyDown(screen.getByLabelText("Workstream name"), { key: "Escape" });
    expect(screen.queryByLabelText("Workstream name")).toBeNull();
    await waitFor(() => expect(document.activeElement?.id).toBe("workstream-tab-vr"));
  });
});
