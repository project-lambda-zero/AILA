// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import UploadForm from "./UploadForm";
import { validateIcuHubRef, validateIcuHubRepository } from "../../api/sourceIntake";

const noop = () => undefined;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("UploadForm truthful completion", () => {
  it("announces queue acceptance only when no enqueue error is returned", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      if (url.pathname === "/malware/workspaces") return Response.json({ data: [{ id: "ws-1", name: "Research" }] });
      if (url.pathname === "/malware/targets/upload" && init?.method === "POST") return Response.json({ data: { id: "target-1", display_name: "Sample", kind: "pe_sample", enqueue_error: null } });
      return Response.json({ detail: "not found" }, { status: 404 });
    }));
    const client = new QueryClient();
    const { container } = render(<QueryClientProvider client={client}><UploadForm module="malware" windowId="upload" title="Upload" onBack={noop} onMinimize={noop} /></QueryClientProvider>);
    fireEvent.change(await screen.findByRole("textbox", { name: "display name" }), { target: { value: "Sample" } });
    const file = container.querySelector("input[type='file']");
    if (!(file instanceof HTMLInputElement)) throw new Error("file input missing");
    fireEvent.change(file, { target: { files: [new File(["synthetic"], "sample.exe")] } });
    await waitFor(() => expect(screen.getByRole("button", { name: "upload" }).getAttribute("aria-disabled")).not.toBe("true"));
    fireEvent.click(screen.getByRole("button", { name: "upload" }));
    expect(await screen.findByText("Target created; ingestion queued")).toBeTruthy();
    expect(screen.queryByText(/ingestion enqueued/i)).toBeNull();
    client.clear();
  });

  it("leads with the enqueue failure and a recovery path instead of announcing queued ingestion", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      if (url.pathname === "/malware/workspaces") return Response.json({ data: [{ id: "ws-1", name: "Research" }] });
      if (url.pathname === "/malware/targets/upload" && init?.method === "POST") return Response.json({ data: { id: "target-1", display_name: "Sample", kind: "pe_sample", enqueue_error: "queue unavailable" } });
      return Response.json({ detail: "not found" }, { status: 404 });
    }));
    const client = new QueryClient();
    const { container } = render(<QueryClientProvider client={client}><UploadForm module="malware" windowId="upload" title="Upload" onBack={noop} onMinimize={noop} /></QueryClientProvider>);
    fireEvent.change(await screen.findByRole("textbox", { name: "display name" }), { target: { value: "Sample" } });
    const file = container.querySelector("input[type='file']");
    if (!(file instanceof HTMLInputElement)) throw new Error("file input missing");
    fireEvent.change(file, { target: { files: [new File(["synthetic"], "sample.exe")] } });
    await waitFor(() => expect(screen.getByRole("button", { name: "upload" }).getAttribute("aria-disabled")).not.toBe("true"));
    fireEvent.click(screen.getByRole("button", { name: "upload" }));
    expect(await screen.findByText("Target created; ingestion not queued")).toBeTruthy();
    expect(screen.getByText(/Correct the queue problem, then retry ingestion from the target detail/)).toBeTruthy();
    expect(screen.queryByText(/ingestion enqueued/i)).toBeNull();
    client.clear();
  });
});

describe("source intake correction copy", () => {
  it("uses field names, examples, and removal actions without internal enum names", () => {
    expect(validateIcuHubRef("bad..ref")).toMatch(/^Git ref: .*main/);
    expect(validateIcuHubRepository("github", "one/two/three")).toBe("Repository: Enter the owner and repository as owner/repository.");
    expect(validateIcuHubRepository("generic_git", "owner/repo")).toBe("Repository: This connection already defines the repository; leave the Repository field blank.");
    expect(validateIcuHubRepository("generic_git", "owner/repo")).not.toContain("generic_git repository");
  });
});
