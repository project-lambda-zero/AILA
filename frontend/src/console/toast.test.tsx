// @vitest-environment jsdom

import { act } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { clearToasts, dismissToast, toast, ToastViewport } from "./toast";

afterEach(() => {
  clearToasts();
  cleanup();
  vi.useRealTimers();
});

describe("ToastViewport error semantics", () => {
  it("uses safe failure copy and dismisses the persistent error", () => {
    render(<ToastViewport />);
    let id = 0;
    act(() => {
      id = toast.fail("campaign delete", new Error("permission denied"));
    });

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("campaign delete failed: The request failed. Check your connection and try again.");
    expect(alert.textContent).not.toContain("permission denied");

    act(() => dismissToast(id));
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByText("Notification history (1)"));
    expect(screen.getByText(/campaign delete failed:/)).toBeTruthy();
  });

  it("pauses transient expiry on hover and keyboard focus, then resumes", () => {
    vi.useFakeTimers();
    render(<ToastViewport />);
    act(() => {
      toast.success("Operation completed");
    });
    const region = screen.getByRole("region", { name: "Operator notifications" });

    fireEvent.pointerEnter(region);
    act(() => vi.advanceTimersByTime(10_000));
    expect(screen.getByText("Operation completed")).toBeTruthy();
    fireEvent.pointerLeave(region);
    act(() => vi.advanceTimersByTime(4_999));
    expect(screen.getByText("Operation completed")).toBeTruthy();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByRole("button", { name: "Dismiss success notification" })).toBeNull();
    expect(screen.getByText("Operation completed")).toBeTruthy();

    act(() => {
      toast.info("Second operation completed");
    });
    fireEvent.focus(screen.getByRole("button", { name: "Dismiss information notification" }));
    act(() => vi.advanceTimersByTime(10_000));
    expect(screen.getByText("Second operation completed")).toBeTruthy();
    fireEvent.blur(screen.getByRole("button", { name: "Dismiss information notification" }));
    act(() => vi.advanceTimersByTime(6_000));
    expect(screen.queryByRole("button", { name: "Dismiss information notification" })).toBeNull();
    expect(screen.getByText("Second operation completed")).toBeTruthy();
  });

  it("does not resume until both hover and focus end, and pauses newly pushed toasts", () => {
    vi.useFakeTimers();
    render(<ToastViewport />);
    act(() => {
      toast.success("Existing notification");
    });
    const region = screen.getByRole("region", { name: "Operator notifications" });
    const existingDismiss = screen.getByRole("button", { name: "Dismiss success notification" });
    fireEvent.pointerEnter(region);
    fireEvent.focus(existingDismiss);
    fireEvent.pointerLeave(region);
    act(() => vi.advanceTimersByTime(10_000));
    expect(screen.getByText("Existing notification")).toBeTruthy();

    fireEvent.pointerEnter(region);
    fireEvent.blur(existingDismiss);
    act(() => {
      toast.info("Pushed while hovered");
    });
    act(() => vi.advanceTimersByTime(10_000));
    expect(screen.getByText("Existing notification")).toBeTruthy();
    expect(screen.getByText("Pushed while hovered")).toBeTruthy();

    fireEvent.pointerLeave(region);
    act(() => vi.advanceTimersByTime(6_000));
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.click(screen.getByText("Notification history (2)"));
    expect(screen.getByText("Existing notification")).toBeTruthy();
    expect(screen.getByText("Pushed while hovered")).toBeTruthy();
  });

  it("starts a toast pushed during keyboard focus with its full lifetime paused", () => {
    vi.useFakeTimers();
    render(<ToastViewport />);
    act(() => {
      toast.info("Focus holder");
    });
    fireEvent.focus(screen.getByRole("button", { name: "Dismiss information notification" }));
    act(() => {
      toast.success("Pushed while focused");
    });
    act(() => vi.advanceTimersByTime(10_000));
    expect(screen.getByText("Pushed while focused")).toBeTruthy();

    fireEvent.blur(screen.getAllByRole("button", { name: "Dismiss information notification" })[0]);
    act(() => vi.advanceTimersByTime(4_999));
    expect(screen.getByRole("button", { name: "Dismiss success notification" })).toBeTruthy();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByRole("button", { name: "Dismiss success notification" })).toBeNull();
  });
});
