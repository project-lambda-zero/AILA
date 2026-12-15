import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createWorkstream } from "./model";
import { WorkstreamTabs } from "./WorkstreamTabs";

const NOW = "2026-12-15T12:00:00.000Z";
afterEach(cleanup);

describe("WorkstreamTabs", () => {
  it("selects, explicitly creates, and closes workstreams through reference-native controls", () => {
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

  it("keeps explicit New available when no workstream is selected", () => {
    const onNew = vi.fn();
    render(<WorkstreamTabs workstreams={[]} activeWorkstreamId={null} onSelect={vi.fn()} onNew={onNew} onClose={vi.fn()} />);
    expect(screen.queryByRole("tab")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "New workstream" }));
    expect(onNew).toHaveBeenCalledTimes(1);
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
});
