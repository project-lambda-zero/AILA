// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import NotFoundPage from "./NotFoundPage";

afterEach(cleanup);

describe("NotFoundPage", () => {
  it("provides an accessible explanation and a way back to the console", () => {
    const onBack = vi.fn();
    render(
      <NotFoundPage
        windowId="not-found"
        title="Page Not Found"
        onBack={onBack}
        onMinimize={vi.fn()}
      />,
    );

    expect(screen.getByRole("main").getAttribute("aria-labelledby")).toBe(
      screen.getByRole("heading", { level: 1, name: "Page Not Found" }).id,
    );
    expect(screen.getByText("The requested page or investigation could not be found. Check the link or return to the console.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Return to console" }));
    expect(onBack).toHaveBeenCalledOnce();
  });
});
