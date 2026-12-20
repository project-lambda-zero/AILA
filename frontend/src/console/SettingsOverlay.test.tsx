// @vitest-environment jsdom

import { useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import SettingsOverlay from "./SettingsOverlay";

const { logout } = vi.hoisted(() => ({ logout: vi.fn() }));

vi.mock("../api/auth", () => ({
  useAuth: (selector: (state: { logout: () => void }) => unknown) => selector({ logout }),
}));

vi.mock("./IcuHubConnectors", () => ({
  default: ({ userId }: { userId: string }) => <div data-testid="icuhub-connectors">personal connectors: {userId}</div>,
}));

function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>open settings</button>
      {open ? <SettingsOverlay user={null} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

beforeEach(() => {
  logout.mockClear();
  localStorage.clear();
  document.documentElement.className = "";
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.removeAttribute("data-mode");
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("SettingsOverlay dialog behavior", () => {
  it("focuses and names the dialog, traps Tab, and restores the invoker on Escape", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const opener = screen.getByRole("button", { name: "open settings" });
    opener.focus();
    fireEvent.click(opener);

    const dialog = await screen.findByRole("dialog", { name: "User settings" });
    const close = screen.getByRole("button", { name: "Close settings" });
    fireEvent.click(screen.getByRole("tab", { name: "Appearance" }));
    const theme = screen.getByRole("combobox", { name: "Color theme" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    await vi.waitFor(() => expect(document.activeElement).toBe(close));
    expect(opener.closest("[inert]")).not.toBeNull();

    close.focus();
    await vi.waitFor(() => expect(document.activeElement).toBe(close));
    await user.tab({ shift: true });
    await vi.waitFor(() => expect(document.activeElement).toBe(theme));
    await user.tab();
    await vi.waitFor(() => expect(document.activeElement).toBe(close));

    fireEvent.keyDown(close, { key: "Escape" });
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(opener.closest("[inert]")).toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(opener));
  });
});

describe("SettingsOverlay identity and actions", () => {
  it("reports absent identity fields instead of inventing an administrator", () => {
    render(<SettingsOverlay user={null} onClose={vi.fn()} />);

    expect(screen.getAllByText("Not recorded")).toHaveLength(3);
    expect(screen.queryByText("admin")).toBeNull();
    expect(screen.queryByText("Admin")).toBeNull();
  });

  it("makes personal connectors available to an ordinary team user without administration", async () => {
    render(
      <SettingsOverlay
        user={{ id: "user-operator", username: "operator", role: "operator", team_id: "team-1" }}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText("team-1")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Connectors" }));
    expect((await screen.findByTestId("icuhub-connectors")).textContent).toContain("user-operator");
    expect(screen.getByRole("heading", { name: "Connectors", level: 2 })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /open platform onboarding wizard/ })).toBeNull();
  });

  it("opens the requested settings section for connection search results", async () => {
    render(
      <SettingsOverlay
        user={{ id: "user-operator", username: "operator", role: "operator", team_id: "team-1" }}
        initialSection="connectors"
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByRole("tab", { name: "Connectors" }).getAttribute("aria-selected")).toBe("true");
    expect((await screen.findByTestId("icuhub-connectors")).textContent).toContain("user-operator");
  });

  it("preserves supplied identity, page navigation, and sign-out", () => {
    const onClose = vi.fn();
    const onOpenPage = vi.fn();
    render(
      <SettingsOverlay
        user={{ id: "user-42", username: "operator", role: "admin", team_id: null }}
        onClose={onClose}
        onOpenPage={onOpenPage}
      />,
    );

    expect(screen.getByText("operator")).toBeTruthy();
    expect(screen.getByText("admin")).toBeTruthy();
    expect(screen.getByText("Platform-wide (all teams)")).toBeTruthy();
    expect(screen.queryByText("User ID")).toBeNull();
    expect(screen.queryByText("user-42")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "Sessions" }));
    fireEvent.click(screen.getByRole("button", { name: /manage active sessions/ }));
    expect(onOpenPage).toHaveBeenNthCalledWith(1, "admin", "sessions", "admin · sessions");

    fireEvent.click(screen.getByRole("tab", { name: "Administration" }));
    fireEvent.click(screen.getByRole("button", { name: /open platform onboarding wizard/ }));
    expect(onOpenPage).toHaveBeenNthCalledWith(2, "admin", "onboarding", "onboarding");
    expect(onClose).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole("tab", { name: "Sessions" }));
    fireEvent.click(screen.getByRole("button", { name: /sign out/ }));
    expect(logout).toHaveBeenCalledTimes(1);
  });

  it("exposes real setting groups as named single-layer sections", () => {
    render(<SettingsOverlay user={null} onClose={vi.fn()} />);

    expect(screen.getByRole("heading", { name: "Settings", level: 1 })).toBeTruthy();
    for (const name of ["Profile", "Sessions", "Connectors", "Appearance"]) {
      fireEvent.click(screen.getByRole("tab", { name }));
      const region = screen.getByRole("region", { name });
      expect(within(region).getByRole("heading", { name, level: 2 })).toBeTruthy();
      expect(within(region).queryAllByRole("region")).toHaveLength(0);
    }
    expect(screen.queryByRole("region", { name: "Administration" })).toBeNull();
  });
});

describe("SettingsOverlay AILA theme selection", () => {
  it("lists every original palette and restores the selected display name on remount", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const first = render(<SettingsOverlay user={null} initialSection="appearance" onClose={onClose} />);
    const select = screen.getByRole("combobox", { name: "Color theme" });

    expect(select.textContent).toContain("Midnight Cloud 8");
    await user.click(select);
    const optionNames = await screen.findAllByRole("option");
    expect(optionNames.map((option) => option.textContent)).toEqual([
      "Midnight Cloud 8",
      "Frutiger Aero",
      "Synthwave",
      "Vaporwave",
      "PlayStation 1",
      "PlayStation 2",
      "Cyberpunk 2077",
      "The Matrix",
      "Truman Show",
      "Half-Life 1",
      "Y2K Fever",
      "Vendetta",
    ]);

    await user.click(screen.getByRole("option", { name: "Frutiger Aero" }));
    await vi.waitFor(() => expect(select.textContent).toContain("Frutiger Aero"));
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.getAttribute("data-theme")).toBe("frutiger-aero");
    expect(document.documentElement.getAttribute("data-mode")).toBe("light");
    expect(localStorage.getItem("aila-theme")).toBe("Frutiger Aero");

    first.unmount();
    render(<SettingsOverlay user={null} initialSection="appearance" onClose={onClose} />);
    const restored = screen.getByRole("combobox", { name: "Color theme" });
    expect(restored.textContent).toContain("Frutiger Aero");
  });
});
