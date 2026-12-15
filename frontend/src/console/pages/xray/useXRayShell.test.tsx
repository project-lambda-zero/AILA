import { cleanup, fireEvent, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WorkstreamPaneActivityContext } from "../../workstreams/paneActivity";
import type { LayoutPanes } from "./layout";
import { useXRayShell, type PauseControl } from "./useXRayShell";

const PANES: LayoutPanes = {
  overview: ["transcript"],
  records: ["transcript"],
  graphs: ["transcript"],
  oracle: ["transcript"],
  finding: ["transcript"],
};

function shellOptions(control: PauseControl, onNavigate: (section: string) => void) {
  return {
    view: "overview" as const,
    panes: PANES,
    status: "running",
    controllable: true,
    control,
    onNavigate,
  };
}

function activityWrapper(active: boolean) {
  return function ActivityWrapper({ children }: { children: ReactNode }) {
    return <WorkstreamPaneActivityContext.Provider value={{ active }}>{children}</WorkstreamPaneActivityContext.Provider>;
  };
}

afterEach(cleanup);

describe("useXRayShell workstream pane activity", () => {
  it("routes control and navigation shortcuts only through the active shell", () => {
    const activeControl = { mutate: vi.fn() };
    const inactiveControl = { mutate: vi.fn() };
    const activeNavigate = vi.fn();
    const inactiveNavigate = vi.fn();
    renderHook(() => useXRayShell(shellOptions(activeControl, activeNavigate)), { wrapper: activityWrapper(true) });
    renderHook(() => useXRayShell(shellOptions(inactiveControl, inactiveNavigate)), { wrapper: activityWrapper(false) });

    fireEvent.keyDown(window, { key: "p" });
    expect(activeControl.mutate).toHaveBeenCalledExactlyOnceWith("pause");
    expect(inactiveControl.mutate).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "2" });
    expect(activeNavigate).toHaveBeenCalledExactlyOnceWith("records");
    expect(inactiveNavigate).not.toHaveBeenCalled();
  });

  it("keeps standalone shells active without a provider", () => {
    const control = { mutate: vi.fn() };
    const onNavigate = vi.fn();
    renderHook(() => useXRayShell(shellOptions(control, onNavigate)));

    fireEvent.keyDown(window, { key: "p" });
    fireEvent.keyDown(window, { key: "3" });

    expect(control.mutate).toHaveBeenCalledExactlyOnceWith("pause");
    expect(onNavigate).toHaveBeenCalledExactlyOnceWith("graphs");
  });
});
