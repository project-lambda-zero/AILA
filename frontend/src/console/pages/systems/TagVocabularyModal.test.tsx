// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ToastViewport } from "../../toast";
import TagVocabularyModal from "./TagVocabularyModal";

const states = vi.hoisted(() => ({
  vocabulary: { current: {} as Record<string, unknown> },
  create: { current: {} as Record<string, unknown> },
  remove: { current: {} as Record<string, unknown> },
}));

vi.mock("../../../api/systems", () => ({
  useTagVocabulary: () => states.vocabulary.current,
  useCreateVocabEntry: () => states.create.current,
  useDeleteVocabEntry: () => states.remove.current,
}));

beforeEach(() => {
  states.vocabulary.current = { data: [], isLoading: false, isError: false, isFetching: false, error: null, refetch: vi.fn() };
  states.create.current = { isPending: false, isError: false, error: null, variables: undefined, mutate: vi.fn() };
  states.remove.current = { isPending: false, isError: false, error: null, variables: undefined, mutate: vi.fn() };
});

afterEach(cleanup);

function renderModal() {
  return render(<><TagVocabularyModal onClose={vi.fn()} /><ToastViewport /></>);
}

describe("TagVocabularyModal query states", () => {
  it("distinguishes loading, retryable failure, empty vocabulary, and entries", () => {
    states.vocabulary.current = { data: undefined, isLoading: true, isError: false, isFetching: true, error: null, refetch: vi.fn() };
    const view = renderModal();
    expect(screen.getByText("loading …")).toBeTruthy();
    expect(screen.queryByText(/no tag keys yet/)).toBeNull();

    const refetch = vi.fn();
    states.vocabulary.current = { data: undefined, isLoading: false, isError: true, isFetching: false, error: new Error("vocabulary offline"), refetch };
    view.rerender(<TagVocabularyModal onClose={vi.fn()} />);
    expect(screen.getByRole("alert").textContent).toContain("could not load vocabulary");
    expect(screen.getByRole("alert").textContent).toContain("vocabulary offline");
    expect(screen.queryByText(/no tag keys yet/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry vocabulary query" }));
    expect(refetch).toHaveBeenCalledOnce();

    states.vocabulary.current = { data: [], isLoading: false, isError: false, isFetching: false, error: null, refetch };
    view.rerender(<TagVocabularyModal onClose={vi.fn()} />);
    expect(screen.getByText(/no tag keys yet/)).toBeTruthy();

    states.vocabulary.current = {
      data: [{ id: 1, tag_key: "environment", description: "Deployment environment", is_system_default: false }],
      isLoading: false,
      isError: false,
      isFetching: false,
      error: null,
      refetch,
    };
    view.rerender(<TagVocabularyModal onClose={vi.fn()} />);
    expect(screen.getByText("environment")).toBeTruthy();
    expect((screen.getByRole("button", { name: "remove" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("retries a failed removal against the same tag key", () => {
    const mutate = vi.fn();
    states.vocabulary.current = {
      data: [{ id: 1, tag_key: "environment", description: "", is_system_default: false }],
      isLoading: false,
      isError: false,
      isFetching: false,
      error: null,
      refetch: vi.fn(),
    };
    states.remove.current = { isPending: false, isError: true, error: new Error("remove offline"), variables: "environment", mutate };
    renderModal();

    expect(screen.getByRole("alert").textContent).toContain("remove offline");
    fireEvent.click(screen.getByRole("button", { name: "Retry remove" }));
    expect(mutate).toHaveBeenCalledWith("environment", { onSuccess: expect.any(Function) });
  });
});

describe("TagVocabularyModal mutation feedback", () => {
  it("announces a created vocabulary key exactly once", () => {
    const mutate = vi.fn((
      body: { tag_key: string; description: string },
      options: { onSuccess: (entry: unknown, body: { tag_key: string; description: string }) => void },
    ) => options.onSuccess({}, body));
    states.create.current = { isPending: false, isError: false, error: null, variables: undefined, mutate };
    renderModal();

    fireEvent.change(screen.getByRole("textbox", { name: /^tag key/ }), { target: { value: "environment" } });
    fireEvent.click(screen.getByRole("button", { name: "add tag key" }));

    expect(screen.getAllByText("tag key environment created")).toHaveLength(1);
    expect(screen.getByText("tag key environment created").closest("[role=status]")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "dismiss" }));
  });

  it("announces a deleted vocabulary key exactly once", () => {
    const mutate = vi.fn((_key: string, options: { onSuccess: () => void }) => options.onSuccess());
    states.vocabulary.current = {
      data: [{ id: 1, tag_key: "environment", description: "", is_system_default: false }],
      isLoading: false,
      isError: false,
      isFetching: false,
      error: null,
      refetch: vi.fn(),
    };
    states.remove.current = { isPending: false, isError: false, error: null, variables: undefined, mutate };
    renderModal();

    fireEvent.click(screen.getByRole("button", { name: "remove" }));

    expect(mutate).toHaveBeenCalledOnce();
    expect(screen.getAllByText("tag key environment deleted")).toHaveLength(1);
    expect(screen.getByText("tag key environment deleted").closest("[role=status]")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "dismiss" }));
  });
});
