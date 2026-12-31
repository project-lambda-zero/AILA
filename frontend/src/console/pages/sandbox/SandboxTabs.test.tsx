// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SandboxConfigRow, SandboxHistoryRow } from "../../../api/sandbox";
import { SandboxHistoryTab } from "./SandboxHistoryTab";
import { SandboxSettingsTab } from "./SandboxSettingsTab";

const states = vi.hoisted(() => ({
  history: { current: {} as Record<string, unknown> },
  config: { current: {} as Record<string, unknown> },
  mutation: { current: {} as Record<string, unknown> },
}));

vi.mock("../../../api/sandbox", () => ({
  useSandboxHistory: () => states.history.current,
  useSandboxConfig: () => states.config.current,
  useUpdateSandboxConfig: () => states.mutation.current,
}));

const historyRow: SandboxHistoryRow = {
  id: "exec-1",
  actor_user_id: "user-1",
  argv: ["python", "-V"],
  exit_code: 0,
  duration_s: 1.25,
  timed_out: false,
  oom: false,
  truncated: false,
  created_at: "2026-12-03T00:00:00Z",
};

const configRow: SandboxConfigRow = {
  namespace: "platform",
  key: "sandbox_timeout_s",
  value: "30",
  value_type: "int",
  effective_value: "30",
  effective_source: "default",
  overridden_by_env: false,
  env_key: "SANDBOX_TIMEOUT_S",
  env_value: null,
  default_value: "30",
};

beforeEach(() => {
  states.history.current = { data: [historyRow], isPending: false, isError: false, isFetching: false, error: null, refetch: vi.fn() };
  states.config.current = { data: [configRow], isPending: false, isError: false, error: null, refetch: vi.fn() };
  states.mutation.current = { mutateAsync: vi.fn().mockResolvedValue(configRow), isPending: false, isError: false, error: null };
});

afterEach(cleanup);

describe("SandboxHistoryTab request states and accessible table", () => {
  it("does not present pending or failed requests as empty history", () => {
    states.history.current = { data: undefined, isPending: true, isError: false, isFetching: true, error: null, refetch: vi.fn() };
    const view = render(<SandboxHistoryTab />);
    expect(screen.getByText("Loading recent executions…")).toBeTruthy();
    expect(screen.queryByText("No recent executions. Commands run in the terminal will appear here.")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();

    const refetch = vi.fn();
    states.history.current = { data: undefined, isPending: false, isError: true, isFetching: false, error: new Error("offline"), refetch };
    view.rerender(<SandboxHistoryTab />);
    expect(screen.getByText("Could not load recent executions")).toBeTruthy();
    expect(screen.queryByText("No recent executions. Commands run in the terminal will appear here.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(refetch).toHaveBeenCalledOnce();

    states.history.current = { data: [], isPending: false, isError: false, isFetching: false, error: null, refetch };
    view.rerender(<SandboxHistoryTab />);
    expect(screen.getByText("No recent executions. Commands run in the terminal will appear here.")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("renders populated history in a named table", () => {
    render(<SandboxHistoryTab />);
    const region = screen.getByRole("region", { name: "Recent sandbox executions" });
    expect(region.tabIndex).toBe(0);
    expect(screen.getByRole("table", { name: "Recent sandbox executions" })).toBeTruthy();
    expect(screen.getByText("python -V")).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Exit" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Duration" })).toBeTruthy();
    expect(screen.getByText("exit 0").closest("td")).toBeTruthy();
  });
});

describe("SandboxSettingsTab request states and accessible table", () => {
  it("only renders a table for populated success and retries request errors", () => {
    states.config.current = { data: undefined, isPending: true, isError: false, error: null, refetch: vi.fn() };
    const view = render(<SandboxSettingsTab />);
    expect(screen.getByText("Loading sandbox settings…")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();

    const refetch = vi.fn();
    states.config.current = { data: undefined, isPending: false, isError: true, error: new Error("offline"), refetch };
    view.rerender(<SandboxSettingsTab />);
    expect(screen.getByText("Could not load sandbox settings")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(refetch).toHaveBeenCalledOnce();

    states.config.current = { data: [], isPending: false, isError: false, error: null, refetch };
    view.rerender(<SandboxSettingsTab />);
    expect(screen.getByText("No sandbox settings are available.")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("preserves inline editing with row actions", async () => {
    render(<SandboxSettingsTab />);
    const region = screen.getByRole("region", { name: "Sandbox settings" });
    expect(region.tabIndex).toBe(0);
    expect(screen.getByRole("table", { name: "Sandbox settings" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Edit sandbox_timeout_s" }));
    const input = screen.getByRole("textbox", { name: "Value for sandbox_timeout_s" });
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: "45" } });
    fireEvent.click(screen.getByRole("button", { name: "Save sandbox_timeout_s" }));
    expect(states.mutation.current.mutateAsync).toHaveBeenCalledWith({
      key: "sandbox_timeout_s",
      body: { value: "45", value_type: "int" },
    });
    const editAfterSave = await screen.findByRole("button", { name: "Edit sandbox_timeout_s" });
    await waitFor(() => expect(document.activeElement).toBe(editAfterSave));

    fireEvent.click(editAfterSave);
    fireEvent.click(screen.getByRole("button", { name: "Cancel editing sandbox_timeout_s" }));
    const editAfterCancel = screen.getByRole("button", { name: "Edit sandbox_timeout_s" });
    await waitFor(() => expect(document.activeElement).toBe(editAfterCancel));
    fireEvent.click(editAfterCancel);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Value for sandbox_timeout_s" }), { key: "Escape" });
    const editAfterEscape = screen.getByRole("button", { name: "Edit sandbox_timeout_s" });
    await waitFor(() => expect(document.activeElement).toBe(editAfterEscape));
  });
});
