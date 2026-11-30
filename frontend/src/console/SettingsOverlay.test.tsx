// @vitest-environment jsdom

import { readFileSync } from "node:fs";

import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import SettingsOverlay from "./SettingsOverlay";

const globalsCss = readFileSync("src/styles/globals.css", "utf8");
let globalsStyle: HTMLStyleElement;

beforeEach(() => {
  globalsStyle = document.createElement("style");
  globalsStyle.textContent = globalsCss;
  document.head.append(globalsStyle);
});

function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>open settings</button>
      {open ? <SettingsOverlay user={null} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

afterEach(() => {
  cleanup();
  globalsStyle.remove();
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
    expect(document.activeElement).toBe(close);
    expect(opener.inert).toBe(true);
    expect(close.style.minHeight).toBe("var(--control-h)");
    expect(close.style.minWidth).toBe("var(--control-h)");

    const controls = Array.from(dialog.querySelectorAll<HTMLButtonElement>("button:not([disabled])"));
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

describe("SettingsOverlay identity and operational typography", () => {
  it("reports absent identity fields instead of inventing an administrator", () => {
    render(<SettingsOverlay user={null} onClose={vi.fn()} />);

    expect(screen.getAllByText("Not recorded")).toHaveLength(3);
    expect(screen.queryByText("admin")).toBeNull();
    expect(screen.queryByText("Admin")).toBeNull();
  });

  it("renders the admin role with the high-contrast interactive accent", () => {
    render(
      <SettingsOverlay
        user={{ id: "user-42", username: "operator", role: "admin", team_id: null }}
        onClose={vi.fn()}
      />,
    );

    const role = screen.getByText("admin");
    expect(role.style.color).toBe("var(--accent-interactive)");
    expect(window.getComputedStyle(role).color).toBe("rgb(85, 201, 238)");
  });

  it("preserves supplied identity, raises operational values, and uses shared card radii", () => {
    render(
      <SettingsOverlay
        user={{ id: "user-42", username: "operator", role: "admin", team_id: null }}
        onClose={vi.fn()}
      />,
    );

    expect((screen.getByText("operator") as HTMLElement).style.fontSize).toBe("13px");
    expect((screen.getByText("admin") as HTMLElement).style.fontSize).toBe("13px");
    expect((screen.getByText("user-42") as HTMLElement).style.fontSize).toBe("12px");
    for (const label of ["Username", "Role", "User ID"]) {
      expect(Number.parseFloat((screen.getByText(label) as HTMLElement).style.fontSize)).toBeGreaterThanOrEqual(12);
    }
    for (const name of [/manage active sessions/, /sign out/, /open platform onboarding wizard/]) {
      const button = screen.getByRole("button", { name });
      expect(Number.parseFloat(button.style.fontSize)).toBeGreaterThanOrEqual(13);
      expect(button.style.minHeight).toBe("var(--control-h)");
    }
    expect(Number.parseFloat((screen.getByRole("button", { name: "Close settings" }) as HTMLButtonElement).style.fontSize)).toBeGreaterThanOrEqual(13);

    const profileCard = (screen.getByText("Username") as HTMLElement).parentElement?.parentElement as HTMLElement;
    expect(profileCard.style.borderRadius).toBe("var(--radius-md)");
    const themeCards = document.querySelectorAll<HTMLButtonElement>("button[aria-pressed]");
    expect(themeCards.length).toBeGreaterThan(0);
    for (const card of Array.from(themeCards)) {
      expect(card.style.borderRadius).toBe("var(--radius-sm)");
    }
  });
});
