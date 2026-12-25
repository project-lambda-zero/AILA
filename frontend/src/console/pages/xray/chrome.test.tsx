// @vitest-environment jsdom

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type JSX } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CtlOverflow, OverviewDrawers } from "./chrome";
import type { XRayShell } from "./useXRayShell";

function DrawerHarness(): JSX.Element {
  const [focus, setFocus] = useState("transcript");
  const [openDrawer, setOpenDrawer] = useState<string | null>(null);
  const [pinned, setPinned] = useState<string[]>([]);
  const unused = (): void => undefined;
  const shell: XRayShell = {
    focus,
    setFocus,
    zoom: null,
    setZoom: unused,
    pinned,
    setPinned,
    help: false,
    setHelp: unused,
    palette: false,
    setPalette: unused,
    palQuery: "",
    setPalQuery: unused,
    palSel: 0,
    setPalSel: unused,
    pv: () => ({ focused: false }),
  };
  return <OverviewDrawers shell={shell} openDrawer={openDrawer} setOpenDrawer={setOpenDrawer} renderBody={(id) => <div>{id} drawer body</div>} />;
}

afterEach(cleanup);

describe("X-Ray drawer disclosures", () => {
  it("keeps geometry stable on hover and preserves keyboard focus across explicit disclosure", async () => {
    const user = userEvent.setup();
    render(<DrawerHarness />);
    const disclosure = screen.getByRole("button", { name: "expand brief drawer" });
    const drawer = disclosure.parentElement?.parentElement;
    if (!(drawer instanceof HTMLElement)) throw new Error("drawer not rendered");

    expect(drawer.style.flexBasis).toBe("30px");
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    await user.hover(disclosure);
    expect(drawer.style.flexBasis).toBe("30px");
    expect(screen.queryByText("brief drawer body")).toBeNull();

    disclosure.focus();
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(disclosure);
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    expect(disclosure.getAttribute("aria-label")).toBe("collapse brief drawer");
    expect(drawer.style.flexBasis).toBe("320px");
    const body = screen.getByText("brief drawer body");
    expect(body.parentElement?.id).toBe(disclosure.getAttribute("aria-controls"));

    await user.keyboard(" ");
    expect(document.activeElement).toBe(disclosure);
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    expect(drawer.style.flexBasis).toBe("30px");
    expect(screen.queryByText("brief drawer body")).toBeNull();
  });
});

describe("X-Ray Turns overflow", () => {
  it("keeps secondary actions in a keyboard-operable menu and restores trigger focus", async () => {
    const user = userEvent.setup();
    const exportRun = vi.fn();
    const resetRun = vi.fn();
    const disabledRun = vi.fn();
    render(<CtlOverflow actions={[
      { label: "export", onClick: exportRun, enabled: true },
      { label: "finalize", onClick: disabledRun, enabled: false },
      { label: "reset", onClick: resetRun, enabled: true, destructive: true },
    ]} />);
    const trigger = screen.getByRole("button", { name: "more investigation actions" });

    trigger.focus();
    await user.keyboard("{Enter}");
    const menu = await screen.findByRole("menu", { name: "investigation actions" });
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const exportItem = within(menu).getByRole("menuitem", { name: "export" });
    const disabledItem = within(menu).getByRole("menuitem", { name: "finalize" });
    const resetItem = within(menu).getByRole("menuitem", { name: "reset" });
    expect(disabledItem.getAttribute("aria-disabled")).toBe("true");
    expect(resetItem.getAttribute("data-variant")).toBe("destructive");
    await waitFor(() => expect(document.activeElement).toBe(exportItem));

    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(disabledItem);
    await user.keyboard("{Enter}");
    expect(disabledRun).not.toHaveBeenCalled();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(resetItem);
    await user.keyboard("{Enter}");
    expect(resetRun).toHaveBeenCalledTimes(1);
    expect(exportRun).not.toHaveBeenCalled();
    expect(disabledRun).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));

    await user.keyboard("{Enter}");
    const reopenedExport = await screen.findByRole("menuitem", { name: "export" });
    await user.click(reopenedExport);
    expect(exportRun).toHaveBeenCalledTimes(1);
  });
});
