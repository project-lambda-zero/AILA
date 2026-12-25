// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import { useAuth } from "../../../api/auth";
import type { SystemBase } from "../../../api/systems";
import SystemsPanel from "./SystemsPanel";

const CREATED: SystemBase = {
  id: 41,
  name: "edge-1",
  host: "192.0.2.10",
  username: "root",
  port: 2222,
  distro: "ubuntu",
  description: 'rack, "A"',
  role: "vuln-scan",
  created_at: "2026-12-25T09:00:00Z",
  updated_at: "2026-12-25T09:00:00Z",
};

let queryClient: QueryClient;
let fetchMock: Mock<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>;
let importHandler: () => Response;

function json(data: unknown, status = 200, envelope = false): Response {
  return new Response(JSON.stringify(status === 200 && envelope ? { data } : data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function renderPanel(): void {
  render(<QueryClientProvider client={queryClient}><SystemsPanel /></QueryClientProvider>);
}

async function selectCSV(file: File): Promise<void> {
  fireEvent.click(await screen.findByRole("button", { name: "import CSV" }));
  const input = await screen.findByLabelText("CSV file");
  fireEvent.change(input, { target: { files: [file] } });
}

beforeEach(() => {
  useAuth.setState({ token: null, user: null, status: "anon", error: null });
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  importHandler = () => json({ created: [], errors: [] });
  fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw, "http://test");
    if (url.pathname === "/systems/import-csv" && init?.method === "POST") return importHandler();
    if (url.pathname === "/systems") {
      return json({ total: 0, page: 1, page_size: 200, pages: 0, items: [] }, 200, true);
    }
    return json({ items: [], total: 0, page: 1, page_size: 10, pages: 0 }, 200, true);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
});

describe("Systems CSV import", () => {
  it("reads the chosen file, sends exact validated JSON, and renders each result without secret echo", async () => {
    importHandler = () => json({
      created: [CREATED],
      errors: [{ row_index: 1, name: "duplicate-1", reason: "System name already exists" }],
    });
    const csv = "\uFEFFname,host,username,port,distro,description,role,private_key,password,private_key_passphrase\r\n" +
      '"edge-1","192.0.2.10","root","2222","ubuntu","rack, ""A""","vuln-scan","-----BEGIN KEY-----\r\nsecret-key-material\r\n-----END KEY-----","super-secret","key-pass"\r\n' +
      '"duplicate-1","192.0.2.11",,,,,,,,\r\n';
    const file = new File([csv], "fleet-december.csv", { type: "text/csv" });
    renderPanel();
    await selectCSV(file);

    expect(screen.getByText("fleet-december.csv")).toBeTruthy();
    expect(screen.getByText(`${file.size} B`)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "import systems" }));

    expect(await screen.findByText("1 created; 1 failed.")).toBeTruthy();
    expect(screen.getByRole("list", { name: "Created systems" }).textContent).toContain("edge-1");
    expect(screen.getByRole("list", { name: "Created systems" }).textContent).toContain("192.0.2.10");
    expect(screen.getByRole("list", { name: "Failed rows" }).textContent).toContain("Data row 2: duplicate-1");
    expect(screen.getByRole("list", { name: "Failed rows" }).textContent).toContain("System name already exists");

    const call = fetchMock.mock.calls.find(([input, init]) =>
      new URL(String(input), "http://test").pathname === "/systems/import-csv" && init?.method === "POST");
    expect(call).toBeDefined();
    // SAFETY: the matching request was asserted above and the API client always
    // supplies RequestInit for this POST.
    const init = call?.[1] as RequestInit;
    expect(new Headers(init.headers).get("Content-Type")).toBe("application/json");
    expect(JSON.parse(String(init.body))).toEqual({
      systems: [
        {
          name: "edge-1",
          host: "192.0.2.10",
          username: "root",
          port: 2222,
          distro: "ubuntu",
          description: 'rack, "A"',
          role: "vuln-scan",
          private_key: "-----BEGIN KEY-----\r\nsecret-key-material\r\n-----END KEY-----",
          password: "super-secret",
          private_key_passphrase: "key-pass",
        },
        { name: "duplicate-1", host: "192.0.2.11" },
      ],
    });
    expect(document.body.textContent).not.toContain("super-secret");
    expect(document.body.textContent).not.toContain("secret-key-material");
    expect(document.body.textContent).not.toContain("key-pass");
    fireEvent.click(screen.getByRole("button", { name: "done" }));
    expect(await screen.findByRole("button", { name: "+ register system" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "refresh connectivity" })).toBeTruthy();
  });

  it("surfaces malformed success responses instead of rendering false import totals", async () => {
    importHandler = () => json({ created: "not-an-array", errors: [] });
    renderPanel();
    await selectCSV(new File(["name,host\nedge-1,192.0.2.10\n"], "fleet.csv", { type: "text/csv" }));
    fireEvent.click(screen.getByRole("button", { name: "import systems" }));

    const alert = await screen.findByText("CSV import failed");
    expect(alert.closest("[role='alert']")?.textContent).toContain("Invalid system CSV import response: expected created and errors arrays.");
    expect(screen.queryByRole("region", { name: "CSV import results" })).toBeNull();
    expect(screen.queryByText(/created; .* failed/)).toBeNull();
  });

  it("shows backend rejection details and leaves the selected file available for retry", async () => {
    importHandler = () => json({ detail: "Batch rejected by policy" }, 422);
    renderPanel();
    await selectCSV(new File(["name,host\nedge-1,192.0.2.10\n"], "fleet.csv", { type: "text/csv" }));
    fireEvent.click(screen.getByRole("button", { name: "import systems" }));

    const alert = await screen.findByText("CSV import failed");
    expect(alert.closest("[role='alert']")?.textContent).toContain("Batch rejected by policy");
    expect(screen.getByText("fleet.csv")).toBeTruthy();
    expect(screen.getByRole("button", { name: "import systems" })).toHaveProperty("disabled", false);
  });

  it("reports bounded client validation errors without sending the request", async () => {
    renderPanel();
    await selectCSV(new File(['name,host\n"unterminated,192.0.2.10\n'], "broken.csv", { type: "text/csv" }));
    fireEvent.click(screen.getByRole("button", { name: "import systems" }));

    expect(await screen.findByText("CSV needs correction")).toBeTruthy();
    expect(screen.getByText(/Unterminated quoted field/)).toBeTruthy();
    expect(screen.getByText("Nothing was submitted. Correct the file or choose another one.")).toBeTruthy();
    expect(fetchMock.mock.calls.some(([input]) => new URL(String(input), "http://test").pathname === "/systems/import-csv")).toBe(false);
  });
});
