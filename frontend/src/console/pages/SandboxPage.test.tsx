// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ModulePageProps } from "../contract";
import SandboxPage from "./SandboxPage";

const states = vi.hoisted(() => ({
  status: { current: {} as Record<string, unknown> },
  systems: { current: {} as Record<string, unknown> },
  probe: { current: {} as Record<string, unknown> },
  target: { current: {} as Record<string, unknown> },
  config: { current: {} as Record<string, unknown> },
  bootstrap: { current: {} as Record<string, unknown> },
}));

vi.mock("../../api/sandbox", () => ({
  useSandboxStatus: () => states.status.current,
  useSandboxProbe: () => states.probe.current,
  useSetSandboxTarget: () => states.target.current,
  useUpdateSandboxConfig: () => states.config.current,
  useBootstrapSandboxTooling: () => states.bootstrap.current,
}));

vi.mock("../../api/systems", () => ({
  useSystems: () => states.systems.current,
}));

vi.mock("./sandbox/InteractiveSandboxTerminal", () => ({
  InteractiveSandboxTerminal: ({ status }: { status?: { backend?: string } }) => <div>terminal: {status?.backend}</div>,
}));
vi.mock("./sandbox/SandboxHistoryTab", () => ({ SandboxHistoryTab: () => <div>history tab</div> }));
vi.mock("./sandbox/SandboxSettingsTab", () => ({ SandboxSettingsTab: () => <div>settings tab</div> }));

const status = {
  backend: "nsjail",
  provisioned: true,
  ssh_host: "10.0.0.8",
  checks: [],
};

beforeEach(() => {
  states.status.current = { data: status, isPending: false, isError: false, isFetching: false, error: null, refetch: vi.fn() };
  states.systems.current = {
    data: { items: [{ id: 8, name: "host-01", host: "10.0.0.8", port: 22, username: "root", role: "sandbox" }], total: 1 },
    isPending: false,
    isSuccess: true,
    isError: false,
    isFetching: false,
    error: null,
    refetch: vi.fn(),
  };
  states.probe.current = { data: undefined, isPending: false, isError: false, error: null, mutate: vi.fn(), mutateAsync: vi.fn() };
  states.target.current = { isPending: false, mutateAsync: vi.fn() };
  states.config.current = { isPending: false, mutateAsync: vi.fn() };
  states.bootstrap.current = { isPending: false, mutateAsync: vi.fn() };
});

afterEach(cleanup);

function page(onOpenPage?: (moduleId: string, pageId: string, label: string) => void) {
  const props: ModulePageProps = {
    windowId: "sandbox",
    title: "Sandbox",
    section: null,
    onBack: vi.fn(),
    onMinimize: vi.fn(),
    onNavigate: vi.fn(),
    onOpenPage,
  };
  return <SandboxPage {...props} />;
}

describe("SandboxPage top-level request states", () => {
  it("distinguishes loading, retryable failure, successful empty fleet, and a ready host", async () => {
    states.status.current = { data: undefined, isPending: true, isError: false, isFetching: true, error: null, refetch: vi.fn() };
    states.systems.current = { data: undefined, isPending: true, isSuccess: false, isError: false, isFetching: true, error: null, refetch: vi.fn() };
    const view = render(page());
    expect(screen.getByText("Loading sandbox configuration…")).toBeTruthy();
    expect(screen.queryByText(/terminal:/)).toBeNull();
    expect((screen.getByRole("combobox", { name: "Sandbox backend" }) as HTMLButtonElement).disabled).toBe(true);

    const statusRefetch = vi.fn();
    states.status.current = { data: undefined, isPending: false, isError: true, isFetching: false, error: new Error("status offline"), refetch: statusRefetch };
    states.systems.current = { data: { items: [] }, isPending: false, isSuccess: true, isError: false, isFetching: false, error: null, refetch: vi.fn() };
    view.rerender(page());
    expect(screen.getByRole("alert").textContent).toContain("Could not load sandbox status");
    expect(screen.getByRole("alert").textContent).toContain("status offline");
    expect(screen.queryByText(/No registered fleet systems/)).toBeNull();
    expect(screen.queryByText(/terminal:/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry status query" }));
    expect(statusRefetch).toHaveBeenCalledOnce();

    states.status.current = { data: status, isPending: false, isError: false, isFetching: false, error: null, refetch: statusRefetch };
    view.rerender(page());
    expect(screen.getByText(/No registered fleet systems/)).toBeTruthy();
    expect(screen.getByText("terminal: nsjail")).toBeTruthy();
    expect((screen.getByRole("combobox", { name: "Sandbox backend" }) as HTMLButtonElement).disabled).toBe(false);

    states.systems.current = {
      data: { items: [{ id: 8, name: "host-01", host: "10.0.0.8", port: 22, username: "root", role: "sandbox" }], total: 1 },
      isPending: false,
      isSuccess: true,
      isError: false,
      isFetching: false,
      error: null,
      refetch: vi.fn(),
    };
    view.rerender(page());
    fireEvent.click(screen.getByRole("combobox", { name: "Fleet host" }));
    expect(await screen.findByRole("option", { name: /host-01/ })).toBeTruthy();
    expect(screen.queryByText(/No registered fleet systems/)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("opens the existing system registry from the empty-fleet recovery", () => {
    const onOpenPage = vi.fn();
    states.systems.current = {
      data: { items: [] },
      isPending: false,
      isSuccess: true,
      isError: false,
      isFetching: false,
      error: null,
      refetch: vi.fn(),
    };
    render(page(onOpenPage));

    fireEvent.click(screen.getByRole("button", { name: "Register system" }));
    expect(onOpenPage).toHaveBeenCalledWith("admin", "systems", "admin · systems");
  });

  it("switches between terminal, history, and settings tabs", () => {
    render(page());
    fireEvent.click(screen.getByRole("tab", { name: "Recent Runs" }));
    expect(screen.getByText("history tab")).toBeTruthy();
    expect(screen.getByRole("tabpanel", { name: ">_ Terminal" }).hasAttribute("inert")).toBe(true);
    fireEvent.click(screen.getByRole("tab", { name: "Settings & Policy" }));
    expect(screen.getByText("settings tab")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: ">_ Terminal" }));
    expect(screen.getByRole("tabpanel", { name: ">_ Terminal" }).hasAttribute("inert")).toBe(false);
    expect(screen.getByText("terminal: nsjail")).toBeTruthy();
  });
});
