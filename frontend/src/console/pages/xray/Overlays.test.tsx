// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState, type JSX } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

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
      {help ? <KeymapHelp onClose={() => setHelp(false)} /> : null}
      {palette ? <CommandPalette commands={commands} shell={shell} /> : null}
    </div>
  );
}

afterEach(cleanup);

describe("X-Ray overlay accessibility", () => {
  it("provides named semantic commands, arrow selection, Tab containment, Enter, isolation, and invoker restoration", () => {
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
    expect(document.activeElement).toBe(input);
    expect(background.inert).toBe(true);
    expect(invoker.inert).toBe(true);
    expect(first.tagName).toBe("BUTTON");
    expect(first.getAttribute("aria-selected")).toBe("true");
    expect(second.getAttribute("aria-selected")).toBe("false");

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(first.getAttribute("aria-selected")).toBe("false");
    expect(second.getAttribute("aria-selected")).toBe("true");
    expect(input.getAttribute("aria-activedescendant")).toBe(second.id);

    second.focus();
    fireEvent.keyDown(second, { key: "Tab" });
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(input, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(second);

    fireEvent.keyDown(second, { key: "Enter" });
    expect(firstRun).not.toHaveBeenCalled();
    expect(secondRun).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog", { name: "X-Ray command palette" })).toBeNull();
    expect(background.inert).toBe(false);
    expect(priorInert.inert).toBe(true);
    expect(document.activeElement).toBe(invoker);
  });

  it("gives nested Escape to the palette first, then restores the keymap and original invoker", () => {
    render(<OverlayHarness both commands={[{ group: "view", label: "keymap", run: vi.fn() }]} />);
    const invoker = screen.getByRole("button", { name: "open overlays" });
    const background = screen.getByTestId("xray-background");
    invoker.focus();
    fireEvent.click(invoker);

    const keymap = document.querySelector(".xray-keymap-dialog");
    if (!(keymap instanceof HTMLElement)) throw new Error("keymap dialog is not rendered");
    const keymapOverlay = keymap.closest(".xray-overlay--keymap");
    if (!(keymapOverlay instanceof HTMLElement)) throw new Error("keymap background is not rendered");
    const input = screen.getByRole("combobox", { name: "command palette query" });
    expect(keymap.getAttribute("role")).toBe("dialog");
    expect(keymap.getAttribute("aria-modal")).toBe("true");
    expect(keymap.getAttribute("aria-labelledby")).toBe("xray-keymap-title");
    expect(keymapOverlay.inert).toBe(true);
    expect(document.activeElement).toBe(input);

    const option = screen.getByRole("option", { name: /keymap/ });
    option.focus();
    fireEvent.keyDown(option, { key: "Tab" });
    expect(document.activeElement).toBe(input);
    expect(document.querySelector(".xray-keymap-dialog")).toBe(keymap);

    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "X-Ray command palette" })).toBeNull();
    expect(document.querySelector(".xray-keymap-dialog")).toBe(keymap);
    expect(keymapOverlay.inert).toBe(false);
    expect(background.inert).toBe(true);
    const close = screen.getByRole("button", { name: "close keymap" });
    expect(close.closest("[inert]")).toBeNull();
    expect(document.activeElement).toBe(close);

    fireEvent.keyDown(close, { key: "Tab" });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(close, { key: "Escape" });
    expect(document.querySelector(".xray-keymap-dialog")).toBeNull();
    expect(background.inert).toBe(false);
    expect(document.activeElement).toBe(invoker);
  });
});
