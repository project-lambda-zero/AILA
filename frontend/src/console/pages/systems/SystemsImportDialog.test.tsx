import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SystemBase } from "../../../api/systems";
import SystemsImportDialog from "./SystemsImportDialog";

const createdSystem: SystemBase = {
  id: 41,
  name: "alpha",
  host: "192.0.2.10",
  username: "deploy",
  port: 2222,
  distro: "ubuntu",
  description: "Primary web",
  role: "vuln-scan",
  created_at: "2026-12-25T00:00:00Z",
  updated_at: "2026-12-25T00:00:00Z",
};

beforeEach(() => {
  if (!HTMLDialogElement.prototype.showModal) {
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
      configurable: true,
      writable: true,
      value(this: HTMLDialogElement) {
        this.setAttribute("open", "");
      },
    });
  }
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("SystemsImportDialog", () => {
  it("submits exact schema fields, retains mixed row results, and invalidates created state without caching secrets", async () => {
    const privateKey = "-----BEGIN KEY-----\nprivate-material\n-----END KEY-----";
    const password = "password-not-for-storage";
    const passphrase = "passphrase-not-for-storage";
    const csv = [
      "name,host,username,port,distro,description,role,private_key,password,private_key_passphrase",
      `alpha,192.0.2.10,deploy,2222,ubuntu,Primary web,vuln-scan,"${privateKey}",${password},${passphrase}`,
      "beta,192.0.2.11,,,,,,,,",
    ].join("\n");
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({
      created: [createdSystem],
      errors: [{ row_index: 1, name: "beta", reason: "System name 'beta' already exists" }],
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const storageWrite = vi.spyOn(Storage.prototype, "setItem");
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={queryClient}>
        <SystemsImportDialog onClose={() => undefined} />
      </QueryClientProvider>,
    );

    const source = screen.getByLabelText("CSV data");
    fireEvent.change(source, { target: { value: csv } });
    await user.click(screen.getByRole("button", { name: "Import systems" }));

    expect(await screen.findByText("1 created; 1 failed. Successful creations remain registered even when other rows fail.")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Created systems" })).toHaveTextContent("alpha");
    expect(screen.getByRole("region", { name: "Rejected system rows" })).toHaveTextContent("System name 'beta' already exists");
    expect(screen.getByRole("region", { name: "Rejected system rows" })).toHaveTextContent("2");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://localhost:8000/systems/import-csv");
    expect(JSON.parse(String(init?.body))).toEqual({
      systems: [
        {
          name: "alpha",
          host: "192.0.2.10",
          username: "deploy",
          port: 2222,
          distro: "ubuntu",
          description: "Primary web",
          role: "vuln-scan",
          private_key: privateKey,
          password,
          private_key_passphrase: passphrase,
        },
        { name: "beta", host: "192.0.2.11" },
      ],
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["systems", "list"] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["topology"] });
    await waitFor(() => expect(source).toHaveValue(""));
    expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
    expect(JSON.stringify(queryClient.getQueryCache().getAll())).not.toContain(privateKey);
    expect(storageWrite).not.toHaveBeenCalled();
    expect(document.body).not.toHaveTextContent(privateKey);
    expect(document.body).not.toHaveTextContent(password);
    expect(document.body).not.toHaveTextContent(passphrase);
  });

  it("retains only rejected nonsecret rows for correction and retries without resubmitting created systems", async () => {
    const originalKey = "failed-row-original-private-key";
    const csv = [
      "name,host,private_key,password",
      `alpha,192.0.2.10,,`,
      `beta,192.0.2.11,,`,
      `gamma,192.0.2.12,${originalKey},original-password`,
    ].join("\n");
    const retryBodies: Record<string, unknown>[] = [];
    let importCount = 0;
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      retryBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      importCount += 1;
      if (importCount === 1) {
        return Response.json({
          created: [createdSystem, { ...createdSystem, id: 42, name: "beta", host: "192.0.2.11" }],
          errors: [{ row_index: 2, name: "gamma", reason: "Host is not allowed" }],
        });
      }
      return Response.json({
        created: [{ ...createdSystem, id: 43, name: "gamma-fixed", host: "192.0.2.33" }],
        errors: [],
      });
    }));
    const user = userEvent.setup();
    render(<QueryClientProvider client={new QueryClient()}><SystemsImportDialog onClose={() => undefined} /></QueryClientProvider>);
    fireEvent.change(screen.getByLabelText("CSV data"), { target: { value: csv } });
    await user.click(screen.getByRole("button", { name: "Import systems" }));

    expect(await screen.findByText("2 created; 1 failed. Successful creations remain registered even when other rows fail.")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Name for failed row 3" })).toHaveValue("gamma");
    expect(document.body).not.toHaveTextContent(originalKey);
    fireEvent.change(screen.getByRole("textbox", { name: "Name for failed row 3" }), { target: { value: "gamma-fixed" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Host for failed row 3" }), { target: { value: "192.0.2.33" } });
    fireEvent.change(screen.getByLabelText("Password for failed row 3 (optional)"), { target: { value: "replacement-password" } });
    await user.click(screen.getByRole("button", { name: "Retry 1 failed row only" }));

    expect(await screen.findByText("3 created; 0 failed. Successful creations remain registered even when other rows fail.")).toBeInTheDocument();
    expect(retryBodies).toHaveLength(2);
    expect(retryBodies[1]).toEqual({ systems: [{ name: "gamma-fixed", host: "192.0.2.33", password: "replacement-password" }] });
    expect(JSON.stringify(retryBodies[1])).not.toContain("alpha");
    expect(JSON.stringify(retryBodies[1])).not.toContain("beta");
    expect(screen.getByRole("region", { name: "Created systems" })).toHaveTextContent("41");
    expect(screen.getByRole("region", { name: "Created systems" })).toHaveTextContent("42");
    expect(screen.getByRole("region", { name: "Created systems" })).toHaveTextContent("43");
    expect(document.body).not.toHaveTextContent(originalKey);
  });

  it("rejects malformed CSV locally and keeps it available for correction", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(null, { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const csv = 'name,host,password\nbroken,192.0.2.10,"unterminated-secret';
    render(
      <QueryClientProvider client={queryClient}>
        <SystemsImportDialog onClose={() => undefined} />
      </QueryClientProvider>,
    );

    const source = screen.getByLabelText("CSV data");
    fireEvent.change(source, { target: { value: csv } });
    await user.click(screen.getByRole("button", { name: "Import systems" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Unclosed quoted field starting on line 2.");
    expect(source).toHaveValue(csv);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
  });
});
