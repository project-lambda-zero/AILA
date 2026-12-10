// @vitest-environment jsdom

import { act } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { dismissToast, toast, ToastViewport } from "./toast";

afterEach(cleanup);

describe("ToastViewport error semantics", () => {
  it("uses the error status token for a campaign delete failure", () => {
    render(<ToastViewport />);
    let id = 0;
    act(() => {
      id = toast.fail("campaign delete", new Error("permission denied"));
    });

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("campaign delete failed: permission denied");
    expect(alert.style.borderLeft).toBe("3px solid var(--status-err)");
    expect(alert.style.borderLeft).not.toContain("var(--accent)");

    act(() => dismissToast(id));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
