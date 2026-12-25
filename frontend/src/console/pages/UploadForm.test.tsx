// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { IcuHubConnection } from "../../api/icuhub";
import UploadForm from "./UploadForm";

const mocks = vi.hoisted(() => ({
  createVr: vi.fn(),
  uploadVr: vi.fn(),
  createMal: vi.fn(),
  uploadMal: vi.fn(),
  uploadApk: vi.fn(),
  connections: [] as IcuHubConnection[],
}));

vi.mock("../../api/intake", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useWorkspaces: () => ({ data: [{ id: "ws-1", name: "Research" }], isLoading: false, isError: false }),
  useCreateVrTarget: () => ({ mutateAsync: mocks.createVr, isPending: false }),
  useUploadVrBinary: () => ({ mutateAsync: mocks.uploadVr, isPending: false }),
  useCreateMalwareTarget: () => ({ mutateAsync: mocks.createMal, isPending: false }),
  useUploadMalwareTarget: () => ({ mutateAsync: mocks.uploadMal, isPending: false }),
  useUploadApkTarget: () => ({ mutateAsync: mocks.uploadApk, isPending: false }),
}));

vi.mock("../../api/sourceIntake", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useIcuHubSourceConnections: () => ({
    data: mocks.connections,
    isLoading: false,
    isError: false,
  }),
}));

function connection(kind: string): IcuHubConnection {
  return {
    id: `conn-${kind}`,
    kind,
    slug: kind,
    displayName: kind,
    status: "active",
    allowedOperations: ["source_archive"],
    manifestVersion: "1",
    healthStatus: "healthy",
    lastHealthAt: null,
    enrollmentStatus: "active",
    configuredSecrets: [],
    lastSyncedAt: null,
  };
}

function renderBlank(): void {
  render(<UploadForm
    module="vr"
    windowId="vr-new"
    title="New VR target"
    onBack={vi.fn()}
    onMinimize={vi.fn()}
  />);
}

function renderForm(): void {
  renderBlank();
  fireEvent.click(screen.getByRole("button", { name: "source repo" }));
  fireEvent.change(screen.getByLabelText("display name"), { target: { value: "source target" } });
}

async function chooseConnection(kind: string): Promise<void> {
  const user = userEvent.setup();
  await user.click(screen.getByRole("combobox", { name: "ICUHUB source connection" }));
  await user.click(await screen.findByRole("option", { name: `${kind} · ${kind}` }));
  await waitFor(() => {
    const trigger = screen.getByRole("combobox", { name: "ICUHUB source connection" });
    expect(trigger.textContent).toContain(kind);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });
}

beforeEach(() => {
  mocks.createVr.mockReset();
  mocks.uploadVr.mockReset();
  mocks.createMal.mockReset();
  mocks.uploadMal.mockReset();
  mocks.uploadApk.mockReset();
  mocks.createVr.mockResolvedValue({ id: "target-1", display_name: "source target", kind: "source_repo" });
  mocks.uploadVr.mockResolvedValue({ target_id: "target-1", uploaded_filename: "source.zip" });
  mocks.connections = [connection("github"), connection("generic_git")];
});

afterEach(cleanup);

describe("UploadForm VR source ingestion", () => {
  it("submits explicit Direct Git source_type", async () => {
    renderForm();
    fireEvent.change(screen.getByLabelText(/repo url/), { target: { value: "https://example.test/owner/repo.git" } });
    fireEvent.change(screen.getByLabelText(/ref \/ branch/), { target: { value: "main" } });
    fireEvent.click(screen.getByRole("button", { name: "create target" }));
    await waitFor(() => expect(mocks.createVr).toHaveBeenCalledOnce());
    expect(mocks.createVr.mock.calls[0][0].descriptor).toEqual({
      source_type: "git",
      repo_url: "https://example.test/owner/repo.git",
      ref: "main",
    });
  });

  it("omits generic Git repository from the canonical ICUHUB payload", async () => {
    renderForm();
    fireEvent.click(screen.getByRole("radio", { name: "ICUHUB" }));
    await chooseConnection("generic_git");
    expect(screen.queryByLabelText(/owner \/ repo/)).toBeNull();
    fireEvent.change(screen.getByLabelText(/ref \/ branch \/ commit/), { target: { value: "main" } });
    fireEvent.click(screen.getByRole("button", { name: "create target" }));
    await waitFor(() => expect(mocks.createVr).toHaveBeenCalledOnce());
    const payload = mocks.createVr.mock.calls[0][0];
    expect(payload.descriptor).toEqual({
      source_type: "icuhub",
      icuhub_connection_id: "conn-generic_git",
      ref: "main",
    });
    expect(payload.descriptor).not.toHaveProperty("repo_url");
    expect(payload.descriptor).not.toHaveProperty("icuhub_repository");
  });

  it("creates a pending target and uploads a selected source archive", async () => {
    renderForm();
    fireEvent.click(screen.getByRole("radio", { name: "archive" }));
    const archive = new File(["zip"], "source.zip", { type: "application/zip" });
    fireEvent.change(screen.getByLabelText("source archive"), { target: { files: [archive] } });
    fireEvent.click(screen.getByRole("button", { name: "upload" }));
    await waitFor(() => expect(mocks.uploadVr).toHaveBeenCalledOnce());
    expect(mocks.createVr.mock.calls[0][0].descriptor).toEqual({});
    expect(mocks.uploadVr).toHaveBeenCalledWith({ target_id: "target-1", file: archive });
  });

  it("reuses the created target after archive rejection and dispatch failure", async () => {
    mocks.uploadVr
      .mockRejectedValueOnce(new Error("archive traversal rejected"))
      .mockRejectedValueOnce(new Error("503: ingestion dispatch failed"))
      .mockResolvedValueOnce({ target_id: "target-1", uploaded_filename: "source.zip" });
    renderForm();
    fireEvent.click(screen.getByRole("radio", { name: "archive" }));
    const archive = new File(["zip"], "source.zip", { type: "application/zip" });
    fireEvent.change(screen.getByLabelText("source archive"), { target: { files: [archive] } });

    fireEvent.click(screen.getByRole("button", { name: "upload" }));
    await screen.findByText(/archive traversal rejected/);
    expect(mocks.createVr).toHaveBeenCalledOnce();
    expect(screen.getByText("target created · archive upload incomplete")).toBeTruthy();
    expect(screen.queryByText("target created · ingestion enqueued")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "retry upload" }));
    await screen.findByText(/503: ingestion dispatch failed/);
    expect(mocks.createVr).toHaveBeenCalledOnce();
    expect(screen.queryByText("target created · ingestion enqueued")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "retry upload" }));
    await screen.findByText("target created · ingestion enqueued");
    expect(mocks.createVr).toHaveBeenCalledOnce();
    expect(mocks.uploadVr).toHaveBeenCalledTimes(3);
    for (const call of mocks.uploadVr.mock.calls) {
      expect(call[0]).toEqual({ target_id: "target-1", file: archive });
    }
  });

  it("never falls back to Direct Git when ICUHUB creation fails or is retried", async () => {
    mocks.createVr.mockRejectedValue(new Error("ICUHUB unavailable"));
    renderForm();
    fireEvent.click(screen.getByRole("radio", { name: "ICUHUB" }));
    await chooseConnection("github");
    fireEvent.change(screen.getByLabelText(/owner \/ repo/), { target: { value: "owner/repo" } });
    fireEvent.click(screen.getByRole("button", { name: "create target" }));
    await screen.findByText("ICUHUB unavailable");
    expect(mocks.createVr).toHaveBeenCalledOnce();
    expect(mocks.createVr.mock.calls[0][0].descriptor).toMatchObject({
      source_type: "icuhub",
      icuhub_connection_id: "conn-github",
      icuhub_repository: "owner/repo",
    });
    fireEvent.click(screen.getByRole("button", { name: "retry" }));
    await waitFor(() => expect(mocks.createVr).toHaveBeenCalledTimes(2));
    for (const [payload] of mocks.createVr.mock.calls) {
      expect(payload.descriptor.source_type).toBe("icuhub");
      expect(payload.descriptor).not.toHaveProperty("repo_url");
    }
  });

  it("creates and uploads a native binary without pristine validation noise", async () => {
    renderBlank();
    expect(screen.queryByText(/fields? needs attention/)).toBeNull();

    fireEvent.change(screen.getByLabelText("display name"), { target: { value: "parser binary" } });
    const binary = new File(["elf"], "parser.so");
    fireEvent.change(screen.getByLabelText("binary / sample"), { target: { files: [binary] } });
    fireEvent.click(screen.getByRole("button", { name: "upload" }));

    await waitFor(() => expect(mocks.uploadVr).toHaveBeenCalledOnce());
    expect(mocks.createVr).toHaveBeenCalledWith({
      workspace_id: "ws-1",
      display_name: "parser binary",
      kind: "native_binary",
      descriptor: {},
      tags: [],
    });
    expect(mocks.uploadVr).toHaveBeenCalledWith({ target_id: "target-1", file: binary });
  });

  it("creates a CVE descriptor through the new-target route", async () => {
    renderBlank();
    fireEvent.click(screen.getByRole("button", { name: "cve" }));
    fireEvent.change(screen.getByLabelText("display name"), { target: { value: "known CVE" } });
    fireEvent.change(screen.getByLabelText(/cve id/), { target: { value: "CVE-2026-1234" } });
    fireEvent.change(screen.getByLabelText("vendor"), { target: { value: "Example" } });
    fireEvent.click(screen.getByRole("button", { name: "create target" }));

    await waitFor(() => expect(mocks.createVr).toHaveBeenCalledOnce());
    expect(mocks.createVr.mock.calls[0][0]).toMatchObject({
      workspace_id: "ws-1",
      display_name: "known CVE",
      kind: "cve",
      descriptor: { cve_id: "CVE-2026-1234", vendor: "Example" },
    });
    expect(mocks.uploadVr).not.toHaveBeenCalled();
  });
});