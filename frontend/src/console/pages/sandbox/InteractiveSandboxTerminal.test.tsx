// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SandboxStatus } from "../../../api/sandbox";
import { InteractiveSandboxTerminal } from "./InteractiveSandboxTerminal";

const execState = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));

vi.mock("../../../api/sandbox", () => ({
  useSandboxExec: () => execState.current,
}));

const provisioned: SandboxStatus = {
  backend: "nsjail",
  provisioned: true,
  ssh_host: "sandbox-host",
  ssh_reachable: true,
  host_os: "posix",
  checks: [],
};

beforeEach(() => {
  execState.current = {
    isPending: false,
    mutateAsync: vi.fn().mockResolvedValue({
      stdout: "command output",
      stderr: "",
      exit_code: 0,
      duration_s: 0.25,
      timed_out: false,
      oom: false,
    }),
  };
});

afterEach(cleanup);

function submitCommand(command: string): void {
  const input = screen.getByRole("textbox", { name: "Sandbox command" });
  fireEvent.change(input, { target: { value: command } });
  const form = input.closest("form");
  if (!form) throw new Error("terminal form not rendered");
  fireEvent.submit(form);
}

describe("InteractiveSandboxTerminal command behavior", () => {
  it("preserves shell execution, network policy, streaming output, and history navigation", async () => {
    const onRunSuccess = vi.fn();
    render(<InteractiveSandboxTerminal status={provisioned} onRunSuccess={onRunSuccess} />);

    submitCommand("echo first");
    await screen.findByText("command output");
    expect(execState.current.mutateAsync).toHaveBeenNthCalledWith(1, {
      argv: ["/bin/sh", "-c", "echo first"],
      timeout_s: 30,
      network: false,
    });

    fireEvent.click(screen.getByRole("checkbox", { name: "enable network egress" }));
    submitCommand("echo second");
    await waitFor(() => expect(execState.current.mutateAsync).toHaveBeenCalledTimes(2));
    expect(execState.current.mutateAsync).toHaveBeenNthCalledWith(2, {
      argv: ["/bin/sh", "-c", "echo second"],
      timeout_s: 30,
      network: true,
    });
    await waitFor(() => expect(onRunSuccess).toHaveBeenCalledTimes(2));

    const input = screen.getByRole("textbox", { name: "Sandbox command" }) as HTMLInputElement;
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(input.value).toBe("echo second");
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(input.value).toBe("echo first");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input.value).toBe("echo second");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input.value).toBe("");

    fireEvent.click(screen.getByRole("button", { name: "clear" }));
    expect(screen.queryAllByText("command output")).toHaveLength(0);
    expect(screen.getByRole("log", { name: "Sandbox terminal output" })).toBeTruthy();
  });

  it("disables execution and quick commands until a provisioned target exists", () => {
    render(<InteractiveSandboxTerminal status={{ ...provisioned, provisioned: false, ssh_host: "" }} />);

    expect((screen.getByRole("textbox", { name: "Sandbox command" }) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "uname -a" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "run ⏎" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByPlaceholderText("Register or select a fleet system to enable execution.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "uname -a" }));
    expect(execState.current.mutateAsync).not.toHaveBeenCalled();
  });

  it("keeps the missing-tool install recovery attached to terminal errors", async () => {
    const onInstallTooling = vi.fn();
    execState.current = {
      isPending: false,
      mutateAsync: vi.fn().mockRejectedValue(new Error("missing required binary: nsjail")),
    };
    render(<InteractiveSandboxTerminal status={provisioned} onInstallTooling={onInstallTooling} />);

    fireEvent.click(screen.getByRole("button", { name: "uname -a" }));
    expect(await screen.findByText(/EXEC ERROR.*missing required binary/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Install nsjail on sandbox-host" }));
    expect(onInstallTooling).toHaveBeenCalledOnce();
  });
});
