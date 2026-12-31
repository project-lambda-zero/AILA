// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { IngestModal } from "./IngestModal";

const states = vi.hoisted(() => ({
  ingest: { current: {} as Record<string, unknown> },
  workspaces: { current: {} as Record<string, unknown> },
}));

vi.mock("../../../api/knowledge", () => ({
  useIngestKnowledge: () => states.ingest.current,
}));

vi.mock("../../../api/intake", () => ({
  useWorkspaces: () => states.workspaces.current,
}));

beforeEach(() => {
  states.ingest.current = {
    data: undefined,
    isPending: false,
    isError: false,
    error: null,
    mutate: vi.fn(),
    reset: vi.fn(),
  };
  states.workspaces.current = {
    data: [{ id: "workspace-1234", name: "Research" }],
    isLoading: false,
    isError: false,
  };
});

afterEach(cleanup);

function activateOption(option: HTMLElement): void {
  fireEvent.pointerDown(option, { pointerType: "mouse", button: 0 });
  fireEvent.click(option, { detail: 1 });
}

describe("IngestModal", () => {
  it("keeps scope validation and submits the unchanged retrieval payload", async () => {
    const onClose = vi.fn();
    render(<IngestModal onClose={onClose} />);

    expect(screen.getByRole("dialog", { name: "add operator note" })).toBeTruthy();
    expect(screen.getByText("Make this note available for retrieval in the selected scope.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "store note" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole("combobox", { name: "scope" }));
    activateOption(await screen.findByRole("option", { name: "team" }));
    fireEvent.change(screen.getByRole("textbox", { name: "team id" }), { target: { value: "team-7" } });
    fireEvent.change(screen.getByRole("textbox", { name: "title (optional)" }), { target: { value: "Containment note" } });
    fireEvent.change(screen.getByRole("textbox", { name: "content" }), { target: { value: "Preserve the socket evidence." } });

    fireEvent.click(screen.getByRole("button", { name: "store note" }));
    expect(states.ingest.current.mutate).toHaveBeenCalledWith({
      module: "vr",
      scope: "team",
      scope_id: "team-7",
      title: "Containment note",
      content: "Preserve the socket evidence.",
    });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes through the stock dialog Escape contract and resets the result for another note", async () => {
    const onClose = vi.fn();
    const view = render(<IngestModal onClose={onClose} />);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());

    view.unmount();
    const reset = vi.fn();
    states.ingest.current = {
      data: { operation: "created", entry_id: 42, namespace: "vr.operator_note.global" },
      isPending: false,
      isError: false,
      error: null,
      mutate: vi.fn(),
      reset,
    };
    render(<IngestModal onClose={onClose} />);
    expect(screen.getByText(/note stored in the selected scope/i)).toBeTruthy();
    expect(screen.getByText("Stored namespace")).toBeTruthy();
    expect(screen.getByText("Eligible agents can retrieve it on later turns.")).toBeTruthy();
    expect(screen.queryByText(/will retrieve|recall.*next turn/i)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "add another" }));
    expect(reset).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "done" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
