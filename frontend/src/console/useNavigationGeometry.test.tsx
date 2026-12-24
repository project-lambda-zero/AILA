import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  NAVIGATION_WIDTH_DEFAULT,
  NAVIGATION_WIDTH_KEYBOARD_STEP,
  useNavigationGeometry,
} from "./useNavigationGeometry";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("navigation geometry", () => {
  it("starts minimized and persists desktop width and open state per user", () => {
    const first = renderHook(() => useNavigationGeometry({ userId: "alice", compact: false, storage: localStorage }));
    expect(first.result.current.isOpen).toBe(false);
    act(() => first.result.current.openDrawer());
    act(() => first.result.current.resizeHandleProps.onKeyDown({
      key: "ArrowRight", altKey: false, ctrlKey: false, metaKey: false,
      preventDefault: () => undefined, stopPropagation: () => undefined,
    } as never));
    expect(first.result.current.width).toBe(NAVIGATION_WIDTH_DEFAULT + NAVIGATION_WIDTH_KEYBOARD_STEP);
    first.unmount();

    const restored = renderHook(() => useNavigationGeometry({ userId: "alice", compact: false, storage: localStorage }));
    expect(restored.result.current.isOpen).toBe(true);
    expect(restored.result.current.width).toBe(NAVIGATION_WIDTH_DEFAULT + NAVIGATION_WIDTH_KEYBOARD_STEP);
    const other = renderHook(() => useNavigationGeometry({ userId: "bob", compact: false, storage: localStorage }));
    expect(other.result.current.isOpen).toBe(false);
    expect(other.result.current.width).toBe(NAVIGATION_WIDTH_DEFAULT);
  });

  it("keeps compact drawers modal and ephemeral", () => {
    const view = renderHook(() => useNavigationGeometry({ userId: "alice", compact: true, storage: localStorage }));
    act(() => view.result.current.openDrawer());
    expect(view.result.current.isModal).toBe(true);
    act(() => view.result.current.closeDrawer());
    expect(view.result.current.isOpen).toBe(false);
    view.unmount();
    const restored = renderHook(() => useNavigationGeometry({ userId: "alice", compact: true, storage: localStorage }));
    expect(restored.result.current.isOpen).toBe(false);
  });
});
