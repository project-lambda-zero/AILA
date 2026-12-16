// @vitest-environment jsdom

import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
  it("focuses and names the dialog, traps Tab, and restores the invoker on Escape", () => {
    render(<Harness />);
    const opener = screen.getByRole("button", { name: "open settings" });
    opener.focus();
    fireEvent.click(opener);

    const dialog = screen.getByRole("dialog", { name: "User settings" });
    const close = screen.getByRole("button", { name: "Close settings" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(close.style.position).toBe("fixed");
    expect(document.activeElement).toBe(close);
    expect(opener.inert).toBe(true);

    const controls = Array.from(
      dialog.querySelectorAll<HTMLElement>("button:not([disabled]), select:not([disabled])"),
    );
    const last = controls[controls.length - 1];
    fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);
    fireEvent.keyDown(last, { key: "Tab" });
    expect(document.activeElement).toBe(close);

    fireEvent.keyDown(close, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(opener.inert).toBe(false);
    expect(document.activeElement).toBe(opener);
  });
});

describe("SettingsOverlay identity and actions", () => {
  it("reports absent identity fields instead of inventing an administrator", () => {
    render(<SettingsOverlay user={null} onClose={vi.fn()} />);

    expect(screen.getAllByText("Not recorded")).toHaveLength(2);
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

    expect((await screen.findByTestId("icuhub-connectors")).textContent).toContain("user-operator");
    expect(screen.getByText("Connectors")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /open platform onboarding wizard/ })).toBeNull();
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
    expect(screen.queryByText("User ID")).toBeNull();
    expect(screen.queryByText("user-42")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /manage active sessions/ }));
    expect(onOpenPage).toHaveBeenNthCalledWith(1, "admin", "sessions", "admin · sessions");

    fireEvent.click(screen.getByRole("button", { name: /open platform onboarding wizard/ }));
    expect(onOpenPage).toHaveBeenNthCalledWith(2, "admin", "onboarding", "onboarding");
    expect(onClose).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole("button", { name: /sign out/ }));
    expect(logout).toHaveBeenCalledTimes(1);
  });

  it("exposes real setting groups as named single-layer sections", () => {
    render(<SettingsOverlay user={null} onClose={vi.fn()} />);

    expect(screen.getByRole("heading", { name: "Settings", level: 1 })).toBeTruthy();
    for (const name of ["Profile", "Sessions", "Connectors", "Appearance"]) {
      const region = screen.getByRole("region", { name });
      expect(region.querySelectorAll(":scope > .settings-section__body")).toHaveLength(1);
      expect(region.querySelector(".settings-section__body .settings-section__body")).toBeNull();
    }
    expect(screen.queryByRole("region", { name: "Administration" })).toBeNull();
  });
});

describe("SettingsOverlay AILA theme selection", () => {
  it("lists every original palette and restores the selected display name on remount", () => {
    const onClose = vi.fn();
    const first = render(<SettingsOverlay user={null} onClose={onClose} />);
    const select = screen.getByRole("combobox", { name: "Color theme" }) as HTMLSelectElement;

    expect(Array.from(select.querySelectorAll("option")).map((option) => option.textContent)).toEqual([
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
    expect(select.value).toBe("Midnight Cloud 8");

    fireEvent.change(select, { target: { value: "Frutiger Aero" } });
    expect(select.value).toBe("Frutiger Aero");
    expect(document.documentElement.classList.contains("cds--white")).toBe(true);
    expect(document.documentElement.getAttribute("data-theme")).toBe("frutiger-aero");
    expect(document.documentElement.getAttribute("data-mode")).toBe("light");
    expect(localStorage.getItem("aila-theme")).toBe("Frutiger Aero");

    first.unmount();
    render(<SettingsOverlay user={null} onClose={onClose} />);
    const restored = screen.getByRole("combobox", { name: "Color theme" }) as HTMLSelectElement;
    expect(restored.value).toBe("Frutiger Aero");
  });
});
