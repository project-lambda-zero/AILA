// @vitest-environment jsdom

import { cleanup, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MW_LAYOUT_PANES } from "./malware/constants";
import { useXRayShell } from "./useXRayShell";
import { VR_LAYOUT_PANES } from "./vr/constants";

afterEach(cleanup);

describe("useXRayShell window focus", () => {
  it("routes layout and pause shortcuts only to the focused preserved VR or malware X-Ray", () => {
    const vrNavigate = vi.fn();
    const malwareNavigate = vi.fn();
    const vrControl = vi.fn();
    const malwareControl = vi.fn();
    const vr = renderHook(
      ({ focused }) => useXRayShell({
        view: "overview",
        panes: VR_LAYOUT_PANES,
        status: "running",
        controllable: true,
        control: { mutate: vrControl },
        isFocused: focused,
        onNavigate: vrNavigate,
      }),
      { initialProps: { focused: true } },
    );
    const malware = renderHook(
      ({ focused }) => useXRayShell({
        view: "overview",
        panes: MW_LAYOUT_PANES,
        status: "running",
        controllable: true,
        control: { mutate: malwareControl },
        isFocused: focused,
        onNavigate: malwareNavigate,
      }),
      { initialProps: { focused: false } },
    );

    fireEvent.keyDown(window, { key: "2" });
    fireEvent.keyDown(window, { key: "f" });
    fireEvent.keyDown(window, { key: "p" });

    expect(vrNavigate).toHaveBeenCalledExactlyOnceWith("records");
    expect(vr.result.current.zoom).toBe("transcript");
    expect(vrControl).toHaveBeenCalledExactlyOnceWith("pause");
    expect(malwareNavigate).not.toHaveBeenCalled();
    expect(malware.result.current.zoom).toBeNull();
    expect(malwareControl).not.toHaveBeenCalled();

    vr.rerender({ focused: false });
    malware.rerender({ focused: true });
    fireEvent.keyDown(window, { key: "3" });
    fireEvent.keyDown(window, { key: "f" });
    fireEvent.keyDown(window, { key: "p" });

    expect(vrNavigate).toHaveBeenCalledTimes(1);
    expect(vr.result.current.zoom).toBe("transcript");
    expect(vrControl).toHaveBeenCalledTimes(1);
    expect(malwareNavigate).toHaveBeenCalledExactlyOnceWith("graphs");
    expect(malware.result.current.zoom).toBe("transcript");
    expect(malwareControl).toHaveBeenCalledExactlyOnceWith("pause");
  });
});
