// @vitest-environment jsdom
/** ConsoleWindow body error boundary: a throwing body is contained to its own
 * window, the footer controls stay reachable, Retry re-renders the body, and a
 * suspended body is left to the surrounding Suspense boundary. */

import { Suspense, useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useDialogFocus } from "../useDialogFocus";
import ConsoleWindow from "./ConsoleWindow";

const FALLBACK = "this view failed to render";

function Boom(): never {
  throw new Error("boom");
}

function Healthy({ label }: { label: string }) {
  return <div>{label}</div>;
}

function NestedDialog({ onClose }: { onClose: () => void }) {
  const dialogRef = useDialogFocus<HTMLDivElement>({ active: true, onEscape: onClose });
  return (
    <div ref={dialogRef} role="dialog" aria-modal="true" aria-label="nested" tabIndex={-1}>
      <button type="button" onClick={onClose}>
        Close nested
      </button>
    </div>
  );
}

function NestedModalWindow({ onOuterClose }: { onOuterClose: () => void }) {
  const [nestedOpen, setNestedOpen] = useState(false);
  return (
    <>
      <button type="button" data-testid="nested-background">
        Background
      </button>
      <ConsoleWindow {...windowProps("outer")} kind="overlay" onClose={onOuterClose}>
        <button type="button" onClick={() => setNestedOpen(true)}>
          Open nested
        </button>
        {nestedOpen ? <NestedDialog onClose={() => setNestedOpen(false)} /> : null}
      </ConsoleWindow>
    </>
  );
}

function windowProps(id: string) {
  return {
    id,
    title: id,
    kind: "page" as const,
    onClose: vi.fn(),
    onMinimize: vi.fn(),
  };
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ConsoleWindow chrome", () => {
  it("keeps maximize, restore, minimize, and close actions connected to window state callbacks", () => {
    const props = { ...windowProps("chrome"), onToggleFullscreen: vi.fn() };
    const { rerender } = render(
      <ConsoleWindow {...props}>
        <Healthy label="Chrome body" />
      </ConsoleWindow>,
    );

    const maximize = screen.getByRole("button", { name: "Enter fullscreen" });
    expect(maximize.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(maximize);
    expect(props.onToggleFullscreen).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Minimize window" }));
    expect(props.onMinimize).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Close window" }));
    expect(props.onClose).toHaveBeenCalledTimes(1);

    rerender(
      <ConsoleWindow {...props} isFullscreen>
        <Healthy label="Chrome body" />
      </ConsoleWindow>,
    );
    const restore = screen.getByRole("button", { name: "Exit fullscreen" });
    expect(restore.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(restore);
    expect(props.onToggleFullscreen).toHaveBeenCalledTimes(2);
  });
  it("reconciles changed geometry in place and preserves focused content", () => {
    const props = { ...windowProps("geometry"), kind: "floater" as const, initialRect: { x: 10, y: 20, w: 300, h: 200 } };
    const { rerender } = render(<ConsoleWindow {...props}><input aria-label="geometry editor" /></ConsoleWindow>);
    const windowElement = screen.getByRole("dialog", { name: "geometry" });
    const editor = screen.getByRole("textbox", { name: "geometry editor" });
    editor.focus();
    expect(windowElement.style.left).toBe("10px");
    expect(windowElement.style.top).toBe("20px");

    rerender(<ConsoleWindow {...props} initialRect={{ x: 40, y: 50, w: 360, h: 240 }}><input aria-label="geometry editor" /></ConsoleWindow>);

    expect(screen.getByRole("dialog", { name: "geometry" })).toBe(windowElement);
    expect(windowElement.style.left).toBe("40px");
    expect(windowElement.style.top).toBe("50px");
    expect(windowElement.style.width).toBe("360px");
    expect(windowElement.style.height).toBe("240px");
    expect(screen.getByRole("textbox", { name: "geometry editor" })).toBe(editor);
    expect(document.activeElement).toBe(editor);
  });
});

describe("ConsoleWindow body error boundary", () => {
  it("shows the fallback and keeps the footer close control reachable when the body throws", () => {
    const props = windowProps("throwing");
    render(
      <ConsoleWindow {...props}>
        <Boom />
      </ConsoleWindow>,
    );

    expect(screen.getByText(FALLBACK)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Close window" }));
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it("leaves a sibling window mounted when the other window's body throws", () => {
    render(
      <>
        <ConsoleWindow {...windowProps("broken")}>
          <Boom />
        </ConsoleWindow>
        <ConsoleWindow {...windowProps("healthy")}>
          <Healthy label="still rendering" />
        </ConsoleWindow>
      </>,
    );

    expect(screen.getByText(FALLBACK)).toBeTruthy();
    expect(screen.getByText("still rendering")).toBeTruthy();
  });

  it("re-renders the body when Retry is pressed after the throw condition clears", () => {
    let shouldThrow = true;
    function Flaky() {
      if (shouldThrow) throw new Error("boom");
      return <Healthy label="recovered" />;
    }
    render(
      <ConsoleWindow {...windowProps("flaky")}>
        <Flaky />
      </ConsoleWindow>,
    );
    expect(screen.getByText(FALLBACK)).toBeTruthy();

    shouldThrow = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(screen.queryByText(FALLBACK)).toBeNull();
    expect(screen.getByText("recovered")).toBeTruthy();
  });

  it("leaves a suspended body to the outer Suspense boundary instead of the error fallback", async () => {
    let resolveGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      resolveGate = resolve;
    });
    let resolved = false;
    function Lazy() {
      if (!resolved) throw gate;
      return <Healthy label="resolved" />;
    }
    render(
      <Suspense fallback={<div>loading body</div>}>
        <ConsoleWindow {...windowProps("suspending")}>
          <Lazy />
        </ConsoleWindow>
      </Suspense>,
    );

    expect(screen.getByText("loading body")).toBeTruthy();
    expect(screen.queryByText(FALLBACK)).toBeNull();

    resolved = true;
    await act(async () => {
      resolveGate();
    });

    expect(screen.getByText("resolved")).toBeTruthy();
    expect(screen.queryByText(FALLBACK)).toBeNull();
  });
});

describe("ConsoleWindow modal inertness", () => {
  it("makes background branches inert and restores their exact prior states and the invoker on unmount", () => {
    const props = windowProps("modal");
    const view = (open: boolean) => (
      <>
        <button type="button" data-testid="invoker">
          Invoker
        </button>
        <button type="button" data-testid="previously-inert" inert>
          Previously inert
        </button>
        {open ? (
          <ConsoleWindow {...props} kind="overlay">
            <button type="button">Inside</button>
          </ConsoleWindow>
        ) : null}
      </>
    );
    const { rerender } = render(view(false));
    const invoker = screen.getByTestId("invoker") as HTMLButtonElement;
    const previouslyInert = screen.getByTestId("previously-inert") as HTMLButtonElement;
    invoker.focus();

    rerender(view(true));
    const dialog = screen.getByRole("dialog", { name: "modal" });
    expect(invoker.inert).toBe(true);
    expect(previouslyInert.inert).toBe(true);
    expect(dialog.inert).toBe(false);
    expect(document.activeElement).toBe(dialog);

    fireEvent.keyDown(dialog, { key: "Tab" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Inside" }));

    rerender(view(false));
    expect(invoker.inert).toBe(false);
    expect(previouslyInert.inert).toBe(true);
    expect(document.activeElement).toBe(invoker);
  });

  it("restores background inertness and invoker focus while minimized, then reapplies isolation when restored", () => {
    const props = windowProps("minimized-modal");
    const view = (open: boolean, minimized = false) => (
      <>
        <button type="button" data-testid="minimize-invoker">
          Invoker
        </button>
        <button type="button" data-testid="minimize-previously-inert" inert>
          Previously inert
        </button>
        {open ? (
          <ConsoleWindow {...props} kind="floater" isMinimized={minimized}>
            <Healthy label="Floater body" />
          </ConsoleWindow>
        ) : null}
      </>
    );
    const { rerender } = render(view(false));
    const invoker = screen.getByTestId("minimize-invoker") as HTMLButtonElement;
    const previouslyInert = screen.getByTestId("minimize-previously-inert") as HTMLButtonElement;
    invoker.focus();
    rerender(view(true));
    expect(invoker.inert).toBe(true);

    rerender(view(true, true));
    expect(screen.queryByRole("dialog", { name: "minimized-modal" })).toBeNull();
    expect(invoker.inert).toBe(false);
    expect(previouslyInert.inert).toBe(true);
    expect(document.activeElement).toBe(invoker);

    rerender(view(true));
    expect(invoker.inert).toBe(true);
    expect(previouslyInert.inert).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole("dialog", { name: "minimized-modal" }));
  });

  it("moves inert isolation when focus changes between sibling floaters", () => {
    const firstProps = windowProps("first-floater");
    const secondProps = windowProps("second-floater");
    const view = (focused: "first" | "second") => (
      <>
        <button type="button" data-testid="floater-background">
          Background
        </button>
        <ConsoleWindow {...firstProps} kind="floater" isFocused={focused === "first"}>
          <Healthy label="First body" />
        </ConsoleWindow>
        <ConsoleWindow {...secondProps} kind="floater" isFocused={focused === "second"}>
          <Healthy label="Second body" />
        </ConsoleWindow>
      </>
    );
    const { rerender, unmount } = render(view("first"));
    const background = screen.getByTestId("floater-background") as HTMLButtonElement;
    const first = screen.getByLabelText("first-floater");
    const second = screen.getByLabelText("second-floater");
    expect(background.inert).toBe(true);
    expect(first.inert).toBe(false);
    expect(second.inert).toBe(true);

    rerender(view("second"));
    expect(background.inert).toBe(true);
    expect(first.inert).toBe(true);
    expect(second.inert).toBe(false);
    expect(document.activeElement).toBe(second);

    rerender(view("first"));
    expect(first.inert).toBe(false);
    expect(second.inert).toBe(true);
    expect(document.activeElement).toBe(first);

    unmount();
    expect(background.inert).toBe(false);
  });

  it("does not inert the background for page windows or unfocused modal windows", () => {
    const props = windowProps("conditional-modal");
    const view = (kind: "page" | "overlay", focused: boolean) => (
      <>
        <button type="button" data-testid="conditional-background">
          Background
        </button>
        <ConsoleWindow {...props} kind={kind} isFocused={focused}>
          <Healthy label="Conditional body" />
        </ConsoleWindow>
      </>
    );
    const { rerender } = render(view("page", true));
    const background = screen.getByTestId("conditional-background") as HTMLButtonElement;
    expect(background.inert).toBe(false);

    rerender(view("overlay", false));
    expect(background.inert).toBe(false);

    rerender(view("overlay", true));
    expect(background.inert).toBe(true);

    rerender(view("page", true));
    expect(background.inert).toBe(false);
  });

  it("lets a nested modal own Escape without closing the outer window", () => {
    const onOuterClose = vi.fn();
    render(<NestedModalWindow onOuterClose={onOuterClose} />);
    const background = screen.getByTestId("nested-background") as HTMLButtonElement;
    const open = screen.getByRole("button", { name: "Open nested" });
    open.focus();
    fireEvent.click(open);

    const nested = screen.getByRole("dialog", { name: "nested" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close nested" }));
    fireEvent.keyDown(nested, { key: "Escape" });

    expect(screen.queryByRole("dialog", { name: "nested" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "outer" })).toBeTruthy();
    expect(onOuterClose).not.toHaveBeenCalled();
    expect(background.inert).toBe(true);
    expect(open.inert).toBe(false);
    expect(document.activeElement).toBe(open);

    fireEvent.keyDown(open, { key: "Escape" });
    expect(onOuterClose).toHaveBeenCalledTimes(1);
  });
});
