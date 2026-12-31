// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import UploadForm from "./UploadForm";

const mocks = vi.hoisted(() => ({ accountStatus: "active", refetch: vi.fn() }));

vi.mock("../../api/intake", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useWorkspaces: () => ({ data: [{ id: "ws-1", name: "Research" }], isLoading: false, isError: false }),
}));

vi.mock("../../api/sourceIntake", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useIcuHubSourceConnections: () => ({
    data: [], isLoading: false, isError: false, accountStatus: mocks.accountStatus, refetch: mocks.refetch,
  }),
}));

function renderForm() {
  const client = new QueryClient();
  render(<QueryClientProvider client={client}><UploadForm module="vr" windowId="vr-upload" title="New VR target" onBack={vi.fn()} onMinimize={vi.fn()} /></QueryClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: "source repo" }));
  fireEvent.click(screen.getByRole("radio", { name: "ICUHUB" }));
  return client;
}

afterEach(() => {
  cleanup();
  mocks.refetch.mockReset();
});

describe("UploadForm ICUHUB empty-state recovery", () => {
  it("distinguishes an active grant with no active source connections and retries discovery", () => {
    mocks.accountStatus = "active";
    const client = renderForm();
    expect(screen.getByText(/No active source-control connections are available/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Connect or reauthorize ICUHUB" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(mocks.refetch).toHaveBeenCalledOnce();
    client.clear();
  });

  it("directs an inactive account through connection or reauthorization instead of reporting no connections", () => {
    mocks.accountStatus = "revoked";
    const client = renderForm();
    expect(screen.getByText(/ICUHUB is not connected or its authorization is no longer active/)).toBeTruthy();
    expect(screen.queryByText(/No active source-control connections/)).toBeNull();
    expect(screen.getByRole("button", { name: "Connect or reauthorize ICUHUB" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    client.clear();
  });
});
