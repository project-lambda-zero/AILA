// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState, type JSX } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { KeybindingsHelp } from "./chrome";
import { SHORTCUTS } from "./layout";
import { CommandPalette, KeymapHelp, type PalCmd } from "./Overlays";
import type { XRayShell } from "./useXRayShell";

function OverlayHarness({ commands, both = false }: { commands: readonly PalCmd[]; both?: boolean }): JSX.Element {
  const [palette, setPalette] = useState(false);
  const [help, setHelp] = useState(false);
  const [palQuery, setPalQuery] = useState("");
  const [palSel, setPalSel] = useState(0);
  const unused = (): void => undefined;
  const shell: XRayShell = {
    focus: "transcript",
    setFocus: unused,
    zoom: null,
    setZoom: unused,
    pinned: [],
    setPinned: unused,
    help,
    setHelp,
    palette,
    setPalette,
    palQuery,
    setPalQuery,
    palSel,
    setPalSel,
    pv: () => ({ focused: false }),
  };

  return (
    <div>
      <KeybindingsHelp shell={shell} />
      <button
        type="button"
        onClick={() => {
          setPalette(true);
          if (both) setHelp(true);
        }}
      >
        open overlays
      </button>
      <main data-testid="xray-background"><button type="button">background action</button></main>
      <aside data-testid="prior-inert" inert>already inert</aside>
      {help ? <KeymapHelp onClose={() => setHelp(false)} suspended={palette} /> : null}
      {palette ? <CommandPalette commands={commands} shell={shell} /> : null}
    </div>
  );
}

afterEach(cleanup);

describe("X-Ray overlay accessibility", () => {
  it("opens every SHORTCUTS binding from the visible mouse-accessible help control", () => {
    render(<OverlayHarness commands={[]} />);
    const control = screen.getByRole("button", { name: "keyboard shortcuts" });

    fireEvent.click(control);

    const keymap = screen.getByRole("dialog", { name: "keymap" });
    for (const [key, action] of SHORTCUTS) {
      expect(control.title).toContain(`${key}: ${action}`);
      expect(within(keymap).getByText((_, element) => element?.tagName === "KBD" && element.textContent === key)).toBeTruthy();
      expect(within(keymap).getByText(action)).toBeTruthy();
    }
    expect(control.getAttribute("aria-expanded")).toBe("true");
    expect(within(keymap).getByText("uppercase, overview only: pin / unpin focused drawer")).toBeTruthy();
    expect(within(keymap).getByText("lowercase: pause / resume the investigation run")).toBeTruthy();
  });

  it("provides named semantic commands, arrow selection, Tab containment, Enter, isolation, and invoker restoration", async () => {
    const firstRun = vi.fn();
    const secondRun = vi.fn();
    const commands: PalCmd[] = [
      { group: "layout", label: "layout overview", hint: "1", run: firstRun },
      { group: "run", label: "pause investigation", hint: "p", run: secondRun },
    ];
    render(<OverlayHarness commands={commands} />);
    const invoker = screen.getByRole("button", { name: "open overlays" });
    const background = screen.getByTestId("xray-background");
    const priorInert = screen.getByTestId("prior-inert");
    invoker.focus();
    fireEvent.click(invoker);

    const dialog = screen.getByRole("dialog", { name: "X-Ray command palette" });
    const input = screen.getByRole("combobox", { name: "command palette query" });
    const first = screen.getByRole("option", { name: /layout overview/ });
    const second = screen.getByRole("option", { name: /pause investigation/ });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(background.closest("[inert], [data-base-ui-inert]")).not.toBeNull();
    expect(invoker.closest("[inert], [data-base-ui-inert]")).not.toBeNull();
    expect(first.getAttribute("aria-selected")).toBe("true");
    expect(second.getAttribute("aria-selected")).toBe("false");

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(first.getAttribute("aria-selected")).toBe("false");
    expect(second.getAttribute("aria-selected")).toBe("true");
    await waitFor(() => expect(input.getAttribute("aria-activedescendant")).toBe(second.id));

    second.focus();
    fireEvent.keyDown(second, { key: "Tab" });
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(input, { key: "Tab", shiftKey: true });
    await waitFor(() => expect(document.activeElement).toBe(second));

    fireEvent.keyDown(second, { key: "Enter" });
    expect(firstRun).not.toHaveBeenCalled();
    expect(secondRun).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog", { name: "X-Ray command palette" })).toBeNull();
    expect(background.inert).toBe(false);
    expect(priorInert.inert).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(invoker));
  });

  it("gives nested Escape to the palette first, then restores the keymap and original invoker", async () => {
    render(<OverlayHarness both commands={[{ group: "view", label: "keymap", run: vi.fn() }]} />);
    const invoker = screen.getByRole("button", { name: "open overlays" });
    const background = screen.getByTestId("xray-background");
    invoker.focus();
    fireEvent.click(invoker);

    const keymap = screen.getByRole("dialog", { name: "keymap", hidden: true });
    const input = screen.getByRole("combobox", { name: "command palette query" });
    await waitFor(() => expect(document.activeElement).toBe(input));

    const option = screen.getByRole("option", { name: /keymap/ });
    option.focus();
    fireEvent.keyDown(option, { key: "Tab" });
    expect(document.activeElement).toBe(input);
    expect(screen.getByRole("dialog", { name: "keymap", hidden: true })).toBe(keymap);

    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "X-Ray command palette" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "keymap" })).toBe(keymap);
    expect(background.closest("[inert], [data-base-ui-inert]")).not.toBeNull();
    const close = screen.getByRole("button", { name: "close keymap" });
    expect(close.closest("[inert]")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(close));

    fireEvent.keyDown(close, { key: "Tab" });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(close, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "keymap" })).toBeNull();
    expect(background.inert).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(invoker));
  });
});
