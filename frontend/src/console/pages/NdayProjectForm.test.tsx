// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { IcuHubConnection } from "../../api/icuhub";
import NdayProjectForm from "./NdayProjectForm";

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn(), cvesError: null as Error | null }));

vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  apiFetch: mocks.apiFetch,
}));

vi.mock("../../api/intake", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useWorkspaces: () => ({ data: [{ id: "ws-1", name: "Research" }], isLoading: false }),
  useVrCves: () => ({
    data: mocks.cvesError ? undefined : [],
    isLoading: false,
    isError: mocks.cvesError !== null,
    error: mocks.cvesError,
    refetch: vi.fn(),
  }),
}));

vi.mock("../../api/systems", () => ({
  useSystems: () => ({
    data: { items: [{ id: 1, name: "Analysis", host: "127.0.0.1" }] },
    isLoading: false,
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

const connections = [
  "github",
  "github_enterprise_server",
  "gitlab",
  "gitlab_self_managed",
  "bitbucket_cloud",
  "generic_git",
].map(connection);

vi.mock("../../api/sourceIntake", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useIcuHubSourceConnections: () => ({ data: connections, isLoading: false, isError: false }),
}));

function renderForm(): void {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  render(<QueryClientProvider client={client}><NdayProjectForm
    windowId="new-project"
    title="New project"
    onBack={vi.fn()}
    onMinimize={vi.fn()}
  /></QueryClientProvider>);
  fireEvent.change(screen.getByLabelText("name"), { target: { value: "Source reproduction" } });
}

function change(id: string, value: string): void {
  const input = document.getElementById(id);
  if (!input) throw new Error(`missing input ${id}`);
  fireEvent.change(input, { target: { value } });
}

function setFile(id: string, file: File): void {
  const input = document.getElementById(id);
  if (!input) throw new Error(`missing file input ${id}`);
  fireEvent.change(input, { target: { files: [file] } });
}

async function chooseConnection(role: "vulnerable" | "patched", kind: string): Promise<void> {
  const user = userEvent.setup();
  await user.click(screen.getByRole("combobox", { name: `${role} ICUHUB connection` }));
  await user.click(await screen.findByRole("option", { name: `${kind} · ${kind}` }));
  await waitFor(() => expect(screen.getByRole("combobox", { name: `${role} ICUHUB connection` }).textContent).toContain(kind));
}

function selectIcuHub(role: "vulnerable" | "patched"): void {
  const buttons = screen.getAllByRole("button", { name: "ICUHUB" });
  const button = role === "vulnerable" ? buttons[0] : buttons[1];
  fireEvent.click(button);
}

function submit(): void {
  fireEvent.click(screen.getByRole("button", { name: /start reproduction/ }));
}

function jsonTarget(call = 0): Record<string, unknown> {
  const [, init] = mocks.apiFetch.mock.calls[call];
  return JSON.parse(String(init.body)).target;
}

beforeEach(() => {
  mocks.apiFetch.mockReset();
  mocks.cvesError = null;
  mocks.apiFetch.mockResolvedValue({
    id: "project-1",
    name: "Source reproduction",
    status: "created",
    target_id: "target-1",
    finding_count: 0,
    disclosure_submission_count: 0,
  });
});

afterEach(cleanup);

describe("NdayProjectForm source ingestion", () => {
  it.each([
    ["github", "owner/repo"],
    ["github_enterprise_server", "owner/repo"],
    ["gitlab", "nested/group/project"],
    ["gitlab_self_managed", "nested/group/project"],
    ["bitbucket_cloud", "workspace/repo"],
  ])("submits %s with its canonical repository shape and no required ref", async (kind, repository) => {
    renderForm();
    selectIcuHub("vulnerable");
    await chooseConnection("vulnerable", kind);
    change("vulnerable-icuhub-repository", repository);
    change("vulnerable-build-artifact", "build/target");

    submit();
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledOnce());
    expect(mocks.apiFetch.mock.calls[0][0]).toBe("/vr/projects");
    expect(jsonTarget()).toMatchObject({
      input_source: "icuhub",
      icuhub_connection_id: `conn-${kind}`,
      icuhub_repository: repository,
      vulnerable_ref: null,
      patched_ref: null,
      build_artifact: "build/target",
    });
    expect(jsonTarget()).not.toHaveProperty("repo_url");
  });

  it("omits generic Git repository and supports a distinct patched default-ref connection", async () => {
    renderForm();
    selectIcuHub("vulnerable");
    await chooseConnection("vulnerable", "generic_git");
    expect(document.getElementById("vulnerable-icuhub-repository")).toBeNull();
    change("vulnerable-build-artifact", "build/vulnerable");

    fireEvent.click(screen.getByRole("checkbox", { name: "bind patched build (differential poc)" }));
    selectIcuHub("patched");
    await chooseConnection("patched", "github");
    change("patched-icuhub-repository", "owner/patched");
    change("patched-build-artifact", "build/patched");

    submit();
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledOnce());
    const [, init] = mocks.apiFetch.mock.calls[0];
    const body = JSON.parse(String(init.body));
    expect(body.target).toMatchObject({
      input_source: "icuhub",
      icuhub_connection_id: "conn-generic_git",
      vulnerable_ref: null,
      build_artifact: "build/vulnerable",
    });
    expect(body.target).not.toHaveProperty("icuhub_repository");
    expect(body.patched_target).toMatchObject({
      input_source: "icuhub",
      icuhub_connection_id: "conn-github",
      icuhub_repository: "owner/patched",
      patched_ref: null,
      build_artifact: "build/patched",
    });
  });

  it("submits vulnerable and patched archives as multipart bytes", async () => {
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "archive" }));
    const vulnerable = new File(["old"], "vulnerable.zip", { type: "application/zip" });
    const patched = new File(["new"], "patched.zip", { type: "application/zip" });
    setFile("vulnerable-source-archive", vulnerable);
    change("vulnerable-build-artifact", "build/vulnerable");
    fireEvent.click(screen.getByRole("checkbox", { name: "bind patched build (differential poc)" }));
    fireEvent.click(screen.getAllByRole("button", { name: "archive" })[1]);
    setFile("patched-source-archive", patched);
    change("patched-build-artifact", "build/patched");

    submit();
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledOnce());
    const [path, init] = mocks.apiFetch.mock.calls[0];
    expect(path).toBe("/vr/projects/upload");
    expect(init.body).toBeInstanceOf(FormData);
    const form = init.body as FormData;
    const payload = JSON.parse(String(form.get("payload")));
    expect(payload.target).toMatchObject({ input_source: "source_archive", build_artifact: "build/vulnerable" });
    expect(payload.patched_target).toMatchObject({ input_source: "source_archive", build_artifact: "build/patched" });
    expect(payload.target).not.toHaveProperty("archive");
    expect(payload.patched_target).not.toHaveProperty("archive");
    const sentVulnerable = form.get("target_archive");
    const sentPatched = form.get("patched_archive");
    expect(sentVulnerable).toBeInstanceOf(File);
    expect(sentPatched).toBeInstanceOf(File);
    expect((sentVulnerable as File).name).toBe("vulnerable.zip");
    expect((sentPatched as File).name).toBe("patched.zip");
    expect(await (sentVulnerable as File).text()).toBe("old");
    expect(await (sentPatched as File).text()).toBe("new");
  });

  it("never falls back to Direct Git after ICUHUB failure and reports 503 before success", async () => {
    mocks.apiFetch
      .mockRejectedValueOnce(new Error("503: ICUHUB dispatch failed"))
      .mockResolvedValueOnce({ id: "project-1", name: "Source reproduction", status: "created", finding_count: 0, disclosure_submission_count: 0 });
    renderForm();
    selectIcuHub("vulnerable");
    await chooseConnection("vulnerable", "github");
    change("vulnerable-icuhub-repository", "owner/repo");
    change("vulnerable-build-artifact", "build/target");

    submit();
    await screen.findByText("503: ICUHUB dispatch failed");
    expect(screen.queryByText(/VR_INVESTIGATE_HUB started/)).toBeNull();
    submit();
    await screen.findByText(/VR_INVESTIGATE_HUB started/);
    expect(mocks.apiFetch).toHaveBeenCalledTimes(2);
    for (let index = 0; index < 2; index += 1) {
      expect(mocks.apiFetch.mock.calls[index][0]).toBe("/vr/projects");
      expect(jsonTarget(index)).toMatchObject({
        input_source: "icuhub",
        icuhub_connection_id: "conn-github",
        icuhub_repository: "owner/repo",
      });
      expect(jsonTarget(index)).not.toHaveProperty("repo_url");
    }
  });

  it("keeps entered project data when the CVE registry response is malformed", async () => {
    mocks.cvesError = new Error("Invalid CVE list response: expected an array.");
    renderForm();

    expect(await screen.findByText("Could not load CVEs")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry CVEs" })).toBeTruthy();
    expect(screen.getByLabelText("name")).toHaveProperty("value", "Source reproduction");
    expect(mocks.apiFetch).not.toHaveBeenCalled();
  });
});
