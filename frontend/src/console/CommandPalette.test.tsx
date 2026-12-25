// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import CommandPalette from "./CommandPalette";

vi.mock("../api/admin", () => ({
  useIsGodTierAdmin: () => false,
}));

vi.mock("./nav", () => ({
  MODULES: [
    {
      id: "alpha",
      label: "Alpha",
      pages: [
        { id: "overview", label: "overview" },
        { id: "details", label: "details" },
        { id: "external", label: "external", href: "https://example.invalid" },
      ],
    },
  ],
  ADMIN_CATS: [{ cat: "general", items: ["audit log", "operator access"] }],
  GOD_TIER_ADMIN_ITEMS: ["operator access"],
}));

const originalScrollIntoView = Element.prototype.scrollIntoView;

beforeAll(() => {
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    writable: true,
    value: vi.fn(),
  });
});

afterAll(() => {
  if (originalScrollIntoView) {
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      writable: true,
      value: originalScrollIntoView,
    });
  } else {
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  }
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function commandInput(): HTMLInputElement {
  return screen.getByRole("combobox", { name: "filter commands" }) as HTMLInputElement;
}

async function openPalette(target: HTMLElement | Window = window): Promise<HTMLElement> {
  fireEvent.keyDown(target, { key: "k", ctrlKey: true });
  return screen.findByRole("dialog", { name: "command palette" });
}

async function expectActiveOption(input: HTMLInputElement, option: HTMLElement): Promise<void> {
  await vi.waitFor(() => {
    expect(option.getAttribute("aria-selected")).toBe("true");
    expect(input.getAttribute("aria-activedescendant")).toBe(option.id);
  });
}

describe("CommandPalette dialog and shortcut ownership", () => {
  it.each([
    { name: "Ctrl", ctrlKey: true },
    { name: "Cmd", metaKey: true },
  ])(
    "opens with $name, traps focus, and restores the invoker on Escape",
    async ({ ctrlKey, metaKey }) => {
      const user = userEvent.setup();
      render(
        <>
          <button type="button">palette invoker</button>
          <CommandPalette onNavigate={vi.fn()} />
        </>,
      );
      const invoker = screen.getByRole("button", { name: "palette invoker" });
      invoker.focus();

      fireEvent.keyDown(invoker, { key: "k", ctrlKey, metaKey });
      const dialog = await screen.findByRole("dialog", { name: "command palette" });
      expect(dialog.getAttribute("aria-modal")).toBe("true");
      const input = commandInput();
      await vi.waitFor(() => expect(document.activeElement).toBe(input));
      expect(invoker.closest("[inert]")).not.toBeNull();

      fireEvent.change(input, { target: { value: "details" } });
      const clear = screen.getByRole("button", { name: "Clear command filter" });
      const close = screen.getByRole("button", { name: "Close" });
      clear.focus();
      await user.tab();
      await vi.waitFor(() => expect(document.activeElement).toBe(close));
      await user.tab();
      await vi.waitFor(() => expect(document.activeElement).toBe(input));
      await user.tab({ shift: true });
      await vi.waitFor(() => expect(document.activeElement).toBe(close));
      await user.tab({ shift: true });
      await vi.waitFor(() => expect(document.activeElement).toBe(clear));

      fireEvent.keyDown(input, { key: "Escape" });
      await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(invoker.closest("[inert]")).toBeNull();
      await vi.waitFor(() => expect(document.activeElement).toBe(invoker));
    },
  );

  it("closes from the visible mobile action and restores focus to the invoker", async () => {
    render(
      <>
        <button type="button">mobile palette invoker</button>
        <CommandPalette onNavigate={vi.fn()} />
      </>,
    );
    const invoker = screen.getByRole("button", { name: "mobile palette invoker" });
    invoker.focus();
    await openPalette(invoker);

    const close = screen.getByRole("button", { name: "Close" });
    expect(close.className).toContain("command-palette__close");
    fireEvent.click(close);

    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await vi.waitFor(() => expect(document.activeElement).toBe(invoker));
  });

  it("suppresses the global shortcut for native and composite editable targets", () => {
    render(
      <>
        <input aria-label="text editor" />
        <textarea aria-label="multiline editor" />
        <select aria-label="select editor" />
        <div aria-label="rich editor" contentEditable />
        <button type="button" role="combobox" aria-label="composite editor">choose</button>
        <CommandPalette onNavigate={vi.fn()} />
      </>,
    );
    const richEditor = screen.getByLabelText("rich editor");
    Object.defineProperty(richEditor, "isContentEditable", { configurable: true, value: true });

    for (const target of [
      screen.getByLabelText("text editor"),
      screen.getByLabelText("multiline editor"),
      screen.getByLabelText("select editor"),
      richEditor,
      screen.getByRole("combobox", { name: "composite editor" }),
    ]) {
      fireEvent.keyDown(target, { key: "k", ctrlKey: true });
      expect(screen.queryByRole("dialog")).toBeNull();
    }
  });

  it("yields Ctrl+K to a capture-phase owner that already handled the event", () => {
    render(
      <>
        <button type="button">xray surface</button>
        <CommandPalette onNavigate={vi.fn()} />
      </>,
    );
    const target = screen.getByRole("button", { name: "xray surface" });
    const capture = vi.fn((event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
      }
    });
    window.addEventListener("keydown", capture, true);
    try {
      fireEvent.keyDown(target, { key: "k", ctrlKey: true });
      expect(capture).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally {
      window.removeEventListener("keydown", capture, true);
    }
  });

  it("honors external open requests and resets the previous filter", async () => {
    const view = render(<CommandPalette onNavigate={vi.fn()} openRequest={0} />);
    view.rerender(<CommandPalette onNavigate={vi.fn()} openRequest={1} />);
    await screen.findByRole("dialog", { name: "command palette" });
    fireEvent.change(commandInput(), { target: { value: "details" } });
    expect(commandInput().value).toBe("details");

    fireEvent.keyDown(commandInput(), { key: "Escape" });
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    view.rerender(<CommandPalette onNavigate={vi.fn()} openRequest={2} />);
    await screen.findByRole("dialog", { name: "command palette" });
    expect(commandInput().value).toBe("");
    await expectActiveOption(commandInput(), screen.getByRole("option", { name: /open global search/ }));
  });
});

describe("CommandPalette Command keyboard behavior", () => {
  it("keeps aria-activedescendant aligned through Arrow, Home, and End navigation", async () => {
    render(<CommandPalette onNavigate={vi.fn()} />);
    await openPalette();
    const input = commandInput();
    const first = screen.getByRole("option", { name: /open global search/ });
    const overview = screen.getByRole("option", { name: /overview/ });
    const details = screen.getByRole("option", { name: /details/ });
    const last = screen.getByRole("option", { name: /audit log/ });

    await expectActiveOption(input, first);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    await expectActiveOption(input, overview);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    await expectActiveOption(input, details);
    fireEvent.keyDown(input, { key: "ArrowUp" });
    await expectActiveOption(input, overview);
    fireEvent.keyDown(input, { key: "End" });
    await expectActiveOption(input, last);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    await expectActiveOption(input, last);
    fireEvent.keyDown(input, { key: "Home" });
    await expectActiveOption(input, first);
  });

  it("runs the active command with Enter and closes the dialog", async () => {
    const onNavigate = vi.fn();
    render(<CommandPalette onNavigate={onNavigate} />);
    await openPalette();
    const input = commandInput();
    const details = screen.getByRole("option", { name: /details/ });

    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    await expectActiveOption(input, details);
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onNavigate).toHaveBeenCalledWith("alpha", "details", "details");
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("filters labels and hints, reports no matches, and clears back to the first command", async () => {
    render(<CommandPalette onNavigate={vi.fn()} />);
    await openPalette();
    const input = commandInput();

    fireEvent.change(input, { target: { value: "general" } });
    expect(screen.getByRole("option", { name: /audit log/ })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /overview/ })).toBeNull();

    fireEvent.change(input, { target: { value: "no such command" } });
    expect(screen.getByText("no matching page")).toBeTruthy();
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    await vi.waitFor(() => expect(input.getAttribute("aria-activedescendant")).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "Clear command filter" }));
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(screen.getByRole("option", { name: /overview/ })).toBeTruthy();
    await expectActiveOption(input, screen.getByRole("option", { name: /open global search/ }));
  });
});
