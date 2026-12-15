import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createWorkstream } from "./model";
import { WorkstreamTabs } from "./WorkstreamTabs";

const NOW = "2026-12-15T12:00:00.000Z";

afterEach(cleanup);

describe("WorkstreamTabs", () => {
  it("selects, explicitly creates, and closes workstreams through Carbon controls", () => {
    const workstreams = [
      createWorkstream("vr", "vr", "VR", NOW),
      createWorkstream("malware", "malware", "Malware", NOW),
    ];
    const onSelect = vi.fn();
    const onNew = vi.fn();
    const onClose = vi.fn();
    render(
      <WorkstreamTabs
        workstreams={workstreams}
        activeWorkstreamId="vr"
        onSelect={onSelect}
        onNew={onNew}
        onClose={onClose}
      />,
    );

    fireEvent.click(screen.getByRole("tab", { name: "Malware" }));
    expect(onSelect).toHaveBeenCalledWith("malware");

    fireEvent.click(screen.getByRole("button", { name: "New workstream" }));
    expect(onNew).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTitle("Remove VR tab"));
    expect(onClose).toHaveBeenCalledWith("vr");
  });

  it("supports Carbon Delete-key dismissal and arrow-key selection", () => {
    const workstreams = [
      createWorkstream("vr", "vr", "VR", NOW),
      createWorkstream("malware", "malware", "Malware", NOW),
    ];
    const onSelect = vi.fn();
    const onClose = vi.fn();
    render(
      <WorkstreamTabs
        workstreams={workstreams}
        activeWorkstreamId="vr"
        onSelect={onSelect}
        onNew={vi.fn()}
        onClose={onClose}
      />,
    );

    const selected = screen.getByRole("tab", { name: "VR" });
    fireEvent.keyDown(selected, { key: "ArrowRight" });
    expect(onSelect).toHaveBeenCalledWith("malware");

    fireEvent.keyDown(selected, { key: "Delete" });
    expect(onClose).toHaveBeenCalledWith("vr");
  });

  it("keeps explicit New available when no workstream is selected", () => {
    const onNew = vi.fn();
    render(
      <WorkstreamTabs
        workstreams={[]}
        activeWorkstreamId={null}
        onSelect={vi.fn()}
        onNew={onNew}
        onClose={vi.fn()}
      />,
    );

    expect(screen.queryByRole("tab")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "New workstream" }));
    expect(onNew).toHaveBeenCalledTimes(1);
  });
});
