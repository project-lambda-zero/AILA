import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import SettingsOverlay from "./SettingsOverlay";

const { logout } = vi.hoisted(() => ({ logout: vi.fn() }));

vi.mock("../api/auth", () => ({
  useAuth: (selector: (state: { logout: typeof logout }) => unknown) => selector({ logout }),
}));

beforeEach(() => {
  window.localStorage.clear();
  delete document.documentElement.dataset.theme;
});

afterEach(() => {
  window.localStorage.clear();
  delete document.documentElement.dataset.theme;
});

describe("SettingsOverlay", () => {
  it("uses concise onboarding copy and preserves its navigation request", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onOpenPage = vi.fn();
    render(
      <SettingsOverlay
        user={{ id: "user-1", username: "operator", role: "admin", team_id: null }}
        onClose={onClose}
        onOpenPage={onOpenPage}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Open onboarding" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onOpenPage).toHaveBeenCalledWith("admin", "onboarding", "onboarding");
  });

  it("keeps multiline theme details as descriptions while selecting the theme", async () => {
    const user = userEvent.setup();
    render(<SettingsOverlay user={null} onClose={() => undefined} />);

    const option = screen.getByRole("button", { name: "Frutiger Aero theme" });
    expect(option).toHaveAccessibleDescription("bliss sky + wet glass. 2006 is back. Natural mode: light");
    expect(option).toHaveAttribute("aria-pressed", "false");

    await user.click(option);
    expect(option).toHaveAccessibleName("Frutiger Aero theme, active");
    expect(option).toHaveAttribute("aria-pressed", "true");
    expect(document.documentElement.dataset.theme).toBe("frutiger-aero");
    expect(window.localStorage.getItem("aila-theme")).toBe("Frutiger Aero");
  });
});
