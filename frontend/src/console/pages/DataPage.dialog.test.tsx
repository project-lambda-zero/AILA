// @vitest-environment jsdom
/** Keyboard and focus containment for DataPage's typed create/edit modal. The
 * real VR workspace config and FormSpec run against a synthetic empty list. */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import DataPage from "./DataPage";
import { PAGE_CONFIGS } from "./configs";
import type { PageConfig } from "./data/types";

const DETAIL_CONFIG: PageConfig = {
  title: "records",
  endpoint: "/records",
  columns: [{ field: "name", label: "name" }],
};

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;
let topbar: HTMLElement;
let rail: HTMLElement;
let outerBranch: HTMLElement;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ data: [] }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  }));
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  topbar = document.createElement("header");
  topbar.setAttribute("aria-label", "topbar fixture");
  rail = document.createElement("nav");
  rail.setAttribute("aria-label", "rail fixture");
  rail.inert = true;
  outerBranch = document.createElement("aside");
  outerBranch.setAttribute("aria-label", "outer branch fixture");
  container = document.createElement("div");
  window.history.replaceState(null, "", "/");
  document.body.append(topbar, rail, container, outerBranch);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  queryClient.clear();
  container.remove();
  topbar.remove();
  rail.remove();
  outerBranch.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function until(check: () => boolean, what: string): Promise<void> {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (check()) return;
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
    });
  }
  throw new Error(`timed out waiting for ${what}`);
}

function isIsolated(element: HTMLElement): boolean {
  return element.closest("[inert], [data-base-ui-inert]") !== null;
}

describe("DataPage typed form dialog", () => {
  it("names the dialog, contains focus, isolates the full background, and restores the invoker", async () => {
    const user = userEvent.setup();
    const onBack = vi.fn();
    const noop = (): void => undefined;
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <DataPage
            config={PAGE_CONFIGS["vr:workspaces"]}
            configKey="vr:workspaces"
            windowId="vr-workspaces"
            title="vr workspaces"
            onBack={onBack}
            onMinimize={noop}
          />
        </QueryClientProvider>,
      );
    });

    const invoker = screen.getByRole("button", { name: "+ new" });
    invoker.focus();
    await act(async () => {
      invoker.click();
    });
    const dialog = await screen.findByRole("dialog", { name: "vr · new workspace" });
    if (!(dialog instanceof HTMLElement)) throw new Error("create dialog is not rendered");
    const main = container.querySelector("main.data-page");
    const footer = container.querySelector(".window-footer");
    if (!(main instanceof HTMLElement) || !(footer instanceof HTMLElement)) {
      throw new Error("data page or window footer is not rendered");
    }
    expect(dialog.getAttribute("role")).toBe("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.getAttribute("aria-label")).toBe("vr · new workspace");
    expect(isIsolated(main)).toBe(true);
    expect(isIsolated(footer)).toBe(true);
    expect(isIsolated(topbar)).toBe(true);
    expect(isIsolated(rail)).toBe(true);
    expect(isIsolated(outerBranch)).toBe(true);

    const initial = dialog.querySelector("input[placeholder='Browser engines']");
    if (!(initial instanceof HTMLInputElement)) throw new Error("name field is not rendered");
    await until(() => document.activeElement === initial, "initial field focus");
    const close = dialog.querySelector("button[aria-label='close']");
    const submit = dialog.querySelector("button[type='submit']");
    if (!(close instanceof HTMLButtonElement) || !(submit instanceof HTMLButtonElement)) {
      throw new Error("dialog boundary controls are not rendered");
    }

    submit.focus();
    await user.tab();
    await until(() => document.activeElement === close, "forward focus containment");
    await user.tab({ shift: true });
    await until(() => document.activeElement === submit, "reverse focus containment");

    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    await act(async () => {
      initial.focus();
      initial.dispatchEvent(escape);
    });
    expect(escape.defaultPrevented).toBe(true);
    await until(() => screen.queryByRole("dialog", { name: "vr · new workspace" }) === null, "dialog close");
    expect(onBack).not.toHaveBeenCalled();
    expect(isIsolated(main)).toBe(false);
    expect(isIsolated(footer)).toBe(false);
    expect(isIsolated(topbar)).toBe(false);
    expect(isIsolated(rail)).toBe(true);
    expect(isIsolated(outerBranch)).toBe(false);
    await until(() => document.activeElement === invoker, "invoker focus restoration");
  });

  it("keeps edit initial focus on the existing name and restores its invoker", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({
      data: [{ id: "workspace-1", name: "Research", slug: "research", status: "active" }],
    }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));
    const onBack = vi.fn();
    const noop = (): void => undefined;
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <DataPage
            config={PAGE_CONFIGS["vr:workspaces"]}
            configKey="vr:workspaces"
            windowId="vr-workspaces"
            title="vr workspaces"
            onBack={onBack}
            onMinimize={noop}
          />
        </QueryClientProvider>,
      );
    });
    await until(() => container.querySelector("[data-row-id='workspace-1']") !== null, "workspace row");
    const record = container.querySelector("[data-row-id='workspace-1']");
    if (!(record instanceof HTMLTableRowElement)) throw new Error("workspace row is not rendered");
    await act(async () => {
      record.click();
    });
    await until(() => container.querySelector(".data-detail-panel") !== null, "workspace detail");
    const editInvoker = Array.from(container.querySelectorAll(".data-detail-panel button")).find((button) => button.textContent === "edit");
    if (!(editInvoker instanceof HTMLButtonElement)) throw new Error("edit invoker is not rendered");
    editInvoker.focus();
    await act(async () => {
      editInvoker.click();
    });
    const dialog = await screen.findByRole("dialog", { name: "vr · edit workspace" });
    const initial = dialog.querySelector("input");
    if (!(dialog instanceof HTMLElement) || !(initial instanceof HTMLInputElement)) {
      throw new Error("edit dialog or name field is not rendered");
    }
    expect(dialog.getAttribute("aria-label")).toBe("vr · edit workspace");
    expect(initial.value).toBe("Research");
    await until(() => document.activeElement === initial, "edit name initial focus");
    const footer = container.querySelector<HTMLElement>(".window-footer");
    expect(footer && isIsolated(footer)).toBe(true);
    expect(isIsolated(topbar)).toBe(true);
    expect(isIsolated(outerBranch)).toBe(true);

    await act(async () => {
      initial.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    await until(() => screen.queryByRole("dialog", { name: "vr · edit workspace" }) === null, "edit dialog close");
    expect(onBack).not.toHaveBeenCalled();
    await until(() => document.activeElement === editInvoker, "edit invoker focus restoration");
  });

  it("keeps a pending create mounted on backdrop, Escape, and duplicate submit", async () => {
    let resolveMutation!: (response: Response) => void;
    const pendingMutation = new Promise<Response>((resolve) => {
      resolveMutation = resolve;
    });
    let postCount = 0;
    const fetchMock = vi.fn(async (input: string, init?: RequestInit): Promise<Response> => {
      const url = new URL(input);
      if (url.pathname === "/vr/workspaces" && init?.method === "POST") {
        postCount += 1;
        return pendingMutation;
      }
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const onBack = vi.fn();
    const noop = (): void => undefined;
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <DataPage
            config={PAGE_CONFIGS["vr:workspaces"]}
            configKey="vr:workspaces"
            windowId="vr-workspaces"
            title="vr workspaces"
            onBack={onBack}
            onMinimize={noop}
          />
        </QueryClientProvider>,
      );
    });

    const invoker = screen.getByRole("button", { name: "+ new" });
    await act(async () => {
      invoker.click();
    });
    const dialog = await screen.findByRole("dialog", { name: "vr · new workspace" });
    const main = container.querySelector("main.data-page");
    const name = dialog.querySelector("input[placeholder='Browser engines']");
    const slug = dialog.querySelector("input[placeholder='browser-engines']");
    const submit = dialog.querySelector("button[type='submit']");
    if (!(dialog instanceof HTMLElement) || !(main instanceof HTMLElement) ||
        !(name instanceof HTMLInputElement) || !(slug instanceof HTMLInputElement) ||
        !(submit instanceof HTMLButtonElement)) {
      throw new Error("create dialog controls are not rendered");
    }

    await act(async () => {
      fireEvent.input(name, { target: { value: "Browser engines" } });
      fireEvent.input(slug, { target: { value: "browser-engines" } });
    });
    await act(async () => {
      submit.click();
    });
    await until(() => submit.disabled, "pending create mutation");
    expect(postCount).toBe(1);

    const backdrop = document.querySelector("[data-slot='dialog-overlay']");
    if (!(backdrop instanceof HTMLElement)) throw new Error("dialog backdrop is not rendered");
    await act(async () => {
      submit.click();
      fireEvent.pointerDown(backdrop);
      fireEvent.click(backdrop);
    });
    expect(postCount).toBe(1);
    expect(screen.getByRole("dialog", { name: "vr · new workspace" })).toBe(dialog);
    expect(isIsolated(main)).toBe(true);

    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    await act(async () => {
      dialog.dispatchEvent(escape);
    });
    expect(escape.defaultPrevented).toBe(true);
    expect(screen.getByRole("dialog", { name: "vr · new workspace" })).toBe(dialog);
    expect(onBack).not.toHaveBeenCalled();

    await act(async () => {
      resolveMutation(new Response(JSON.stringify({ data: { id: "workspace-1" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }));
      await pendingMutation;
    });
    await until(() => screen.queryByRole("dialog", { name: "vr · new workspace" }) === null, "completed create dialog");
    expect(postCount).toBe(1);
  });
});

describe("DataPage mobile detail dialog", () => {
  it("isolates the whole background and restores the originating row after Tab and Escape", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("ResizeObserver", undefined);
    vi.stubGlobal("matchMedia", (media: string): MediaQueryList => ({
      media,
      matches: media === "(max-width: 900px)",
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }));
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({
      data: [{ id: "record-1", name: "Alpha", status: "active" }],
    }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));
    const onBack = vi.fn();
    const noop = (): void => undefined;
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <DataPage
            config={DETAIL_CONFIG}
            configKey="test:detail"
            windowId="test-detail"
            title="test detail"
            onBack={onBack}
            onMinimize={noop}
          />
        </QueryClientProvider>,
      );
    });
    await until(() => container.querySelector("[data-row-id='record-1']") !== null, "record row");
    const originatingRow = container.querySelector("[data-row-id='record-1']");
    if (!(originatingRow instanceof HTMLTableRowElement)) throw new Error("originating row is not rendered");
    originatingRow.focus();
    await act(async () => {
      fireEvent.keyDown(originatingRow, { key: "Enter" });
    });
    const detail = await screen.findByRole("dialog", { name: "Alpha" });
    const list = container.querySelector(".data-list-panel");
    const footer = container.querySelector(".window-footer");
    if (!(detail instanceof HTMLElement) || !(list instanceof HTMLElement) || !(footer instanceof HTMLElement)) {
      throw new Error("mobile detail background is not rendered");
    }
    const close = Array.from(detail.querySelectorAll("button")).find((button) => button.textContent === "Back to list");
    if (!(close instanceof HTMLButtonElement)) throw new Error("mobile detail close control is not rendered");
    expect(detail.getAttribute("aria-modal")).toBe("true");
    expect(detail.getAttribute("aria-labelledby")).not.toBe("");
    await until(() => document.activeElement === close, "mobile detail initial focus");
    expect(isIsolated(list)).toBe(true);
    expect(isIsolated(footer)).toBe(true);
    expect(isIsolated(topbar)).toBe(true);
    expect(isIsolated(rail)).toBe(true);
    expect(isIsolated(outerBranch)).toBe(true);

    await user.tab();
    await until(() => document.activeElement === close, "forward sheet focus containment");
    await user.tab({ shift: true });
    await until(() => document.activeElement === close, "reverse sheet focus containment");

    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    await act(async () => {
      close.dispatchEvent(escape);
    });
    expect(escape.defaultPrevented).toBe(true);
    await until(() => screen.queryByRole("dialog", { name: "Alpha" }) === null, "mobile detail close");
    expect(onBack).not.toHaveBeenCalled();
    expect(isIsolated(list)).toBe(false);
    expect(isIsolated(footer)).toBe(false);
    expect(isIsolated(topbar)).toBe(false);
    expect(isIsolated(rail)).toBe(true);
    expect(isIsolated(outerBranch)).toBe(false);
    await until(() => document.activeElement === originatingRow, "originating row focus restoration");
  });
});

describe("DataPage deletion confirmation", () => {
  it.each([
    {
      actionLabel: "Delete permanently",
      consequence: "This permanently deletes the record and its dependent drafts.",
      recovery: "No undo or recovery is available.",
    },
    {
      actionLabel: "Archive record",
      consequence: "This archives the record and removes it from active lists without deleting evidence.",
      recovery: "Restore it from the owning archive workflow.",
    },
  ])("names the record and the declared $actionLabel outcome", async ({ actionLabel, consequence, recovery }) => {
    const fetchMock = vi.fn(async (_input: string, _init?: RequestInit): Promise<Response> => new Response(JSON.stringify({
      data: [{ id: "record-1", name: "Alpha" }],
    }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    const noop = (): void => undefined;
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <DataPage
            config={{ ...DETAIL_CONFIG, delete: "/records/{id}", deleteConsequence: { actionLabel, consequence, recovery } }}
            configKey="test:detail"
            windowId="test-detail"
            title="test detail"
            onBack={noop}
            onMinimize={noop}
          />
        </QueryClientProvider>,
      );
    });
    await until(() => container.querySelector("[data-row-id='record-1']") !== null, "deletable row");
    const record = container.querySelector("[data-row-id='record-1']");
    if (!(record instanceof HTMLTableRowElement)) throw new Error("deletable row is not rendered");
    await act(async () => {
      record.click();
    });
    await until(() => container.querySelector(".data-detail-panel") !== null, "deletable detail");
    const detail = container.querySelector(".data-detail-panel");
    const deleteButton = Array.from(detail?.querySelectorAll("button") ?? []).find((button) => button.textContent === "delete");
    if (!(deleteButton instanceof HTMLButtonElement)) throw new Error("delete control is not rendered");
    await act(async () => {
      deleteButton.click();
    });

    const confirmation = await screen.findByRole("alertdialog", { name: `${actionLabel} Alpha (record-1)?` });
    expect(confirmation.textContent).toContain(`Record ID: record-1. ${consequence} ${recovery}`);
    expect(confirmation.textContent).not.toContain("may permanently remove or archive");
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);

    await act(async () => {
      screen.getByRole("button", { name: "cancel" }).click();
    });
    await until(() => screen.queryByRole("alertdialog") === null, "delete confirmation cancel");
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
  });
});
