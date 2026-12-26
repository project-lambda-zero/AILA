import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import LeftRail from "./LeftRail";
import type { LeftRailProps } from "./contract";

vi.mock("../api/auth", () => ({
  useAuth: (selector: (state: { user: null }) => unknown) => selector({ user: null }),
}));
vi.mock("../api/hooks", () => ({
  useInvestigations: () => ({ data: [], isLoading: false, isError: false }),
}));
vi.mock("../api/malwareHooks", () => ({
  useMalwareInvestigations: () => ({ data: [], isLoading: false, isError: false }),
}));
vi.mock("../api/forensicsRail", () => ({
  useForensicsProjects: () => ({ data: [], isLoading: false, isError: false }),
}));

const props: LeftRailProps = {
  moduleId: "vr",
  onSelectModule: () => undefined,
  bound: null,
  onBind: () => undefined,
  pagesOpen: false,
  onTogglePages: () => undefined,
  adminOpen: false,
  onToggleAdmin: () => undefined,
  onOpenIntake: () => undefined,
  onOpenSettings: () => undefined,
  onOpenPage: () => undefined,
};

describe("LeftRail settings", () => {
  it("renders a currentColor SVG and opens settings", async () => {
    const user = userEvent.setup();
    const onOpenSettings = vi.fn();
    render(<LeftRail {...props} onOpenSettings={onOpenSettings} />);

    const button = screen.getByRole("button", { name: "User settings" });
    const icon = button.querySelector("svg.rail-settings-icon");
    expect(icon).toHaveAttribute("stroke", "currentColor");
    expect(icon).toHaveAttribute("aria-hidden", "true");
    expect(icon?.querySelector("circle")).toHaveAttribute("r", "3");
    expect(icon?.querySelector("path")).toBeInTheDocument();

    await user.click(button);
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });
});
