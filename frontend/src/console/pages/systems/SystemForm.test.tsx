// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SystemBase } from "../../../api/systems";
import SystemForm from "./SystemForm";

const SYSTEM: SystemBase = {
  id: 1,
  name: "edge-1",
  host: "192.0.2.10",
  username: "scanner",
  port: 22,
  distro: "ubuntu",
  description: "edge scanner",
  role: "vuln-scan",
  created_at: "2026-11-28T09:00:00Z",
  updated_at: "2026-11-28T09:00:00Z",
};

let queryClient: QueryClient;

function json(data: unknown): Response {
  return new Response(JSON.stringify({ data }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function renderWithClient(children: ReactNode): void {
  render(<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>);
}

function fillRequiredFields(): void {
  fireEvent.change(screen.getByRole("textbox", { name: "system name" }), { target: { value: "edge-2" } });
  fireEvent.change(screen.getByRole("textbox", { name: "ssh host / ip" }), { target: { value: "192.0.2.20" } });
}

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  vi.stubGlobal("fetch", vi.fn(async () => json({ items: [], total: 0, page: 1, page_size: 200, pages: 0 })));
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
});

describe("SystemForm validation", () => {
  it("keeps pristine validation quiet, then identifies invalid fields after submission or interaction", async () => {
    const fetchMock = vi.mocked(globalThis.fetch);
    renderWithClient(<SystemForm mode="create" onClose={() => undefined} />);

    expect(screen.getByText("Register system")).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "ssh username" })).toHaveProperty("value", "");
    expect(screen.getByText("Use a dedicated least-privilege account; do not assume root.")).toBeTruthy();
    expect(screen.queryByText(/fields? need attention/)).toBeNull();
    expect(screen.getByRole("button", { name: "register system" })).toHaveProperty("disabled", false);

    fireEvent.click(screen.getByRole("button", { name: "register system" }));
    const initialAlert = await screen.findByRole("alert");
    expect(initialAlert.textContent).toContain("2 fields need attention");
    expect(initialAlert.textContent).toContain("system name");
    expect(initialAlert.textContent).toContain("ssh host / ip");
    expect(fetchMock).not.toHaveBeenCalled();

    fillRequiredFields();
    await waitFor(() => expect(screen.queryByText(/fields? need attention/)).toBeNull());
    fireEvent.change(screen.getByRole("textbox", { name: "ssh port" }), { target: { value: "70000" } });
    const portAlert = await screen.findByRole("alert");
    expect(portAlert.textContent).toContain("1 field needs attention");
    expect(portAlert.textContent).toContain("ssh port");
    expect(portAlert.textContent).toContain("must be between 1 and 65535");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("SystemForm authentication choice", () => {
  it("shows only the fields relevant to password or private-key authentication", () => {
    renderWithClient(<SystemForm mode="create" onClose={() => undefined} />);

    const passwordChoice = screen.getByRole("radio", { name: "Password" });
    const keyChoice = screen.getByRole("radio", { name: "Private key" });
    expect(screen.getByRole("radiogroup", { name: "SSH authentication" })).toBeTruthy();
    expect(passwordChoice.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByLabelText("password", { selector: 'input[type="password"]' })).toHaveProperty("type", "password");
    expect(screen.queryByLabelText("private key (PEM)")).toBeNull();
    expect(screen.queryByLabelText("key passphrase")).toBeNull();

    fireEvent.click(keyChoice);
    expect(keyChoice.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByLabelText("private key (PEM)")).toHaveProperty("tagName", "TEXTAREA");
    expect(screen.getByLabelText("key passphrase")).toHaveProperty("type", "password");
    expect(screen.queryByLabelText("password", { selector: 'input[type="password"]' })).toBeNull();

    fireEvent.click(passwordChoice);
    expect(screen.getByLabelText("password", { selector: 'input[type="password"]' })).toHaveProperty("type", "password");
    expect(screen.queryByLabelText("private key (PEM)")).toBeNull();
  });
});

describe("SystemForm request payloads", () => {
  function stubCreate(bodies: Array<Record<string, unknown>>): void {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const url = new URL(raw, "http://test");
      if (url.pathname === "/systems" && init?.method === "POST") {
        bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return json(SYSTEM);
      }
      return json({ items: [], total: 0, page: 1, page_size: 200, pages: 0 });
    }));
  }

  it("submits a blank username and only the password secret when password is selected", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    stubCreate(bodies);
    const onClose = vi.fn();
    renderWithClient(<SystemForm mode="create" onClose={onClose} />);

    fillRequiredFields();
    fireEvent.click(screen.getByRole("radio", { name: "Private key" }));
    fireEvent.change(screen.getByLabelText("private key (PEM)"), { target: { value: "hidden-key" } });
    fireEvent.change(screen.getByLabelText("key passphrase"), { target: { value: "hidden-passphrase" } });
    fireEvent.click(screen.getByRole("radio", { name: "Password" }));
    fireEvent.change(screen.getByLabelText("password", { selector: 'input[type="password"]' }), { target: { value: "password-secret" } });
    fireEvent.click(screen.getByRole("button", { name: "register system" }));

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(bodies).toEqual([{
      name: "edge-2",
      host: "192.0.2.20",
      username: "",
      port: 22,
      distro: "unknown",
      description: "",
      role: "",
      password: "password-secret",
    }]);
  });

  it("submits only private-key fields when private-key authentication is selected", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    stubCreate(bodies);
    const onClose = vi.fn();
    renderWithClient(<SystemForm mode="create" onClose={onClose} />);

    fillRequiredFields();
    fireEvent.change(screen.getByRole("textbox", { name: "ssh username" }), { target: { value: "aila-scanner" } });
    fireEvent.change(screen.getByLabelText("password", { selector: 'input[type="password"]' }), { target: { value: "hidden-password" } });
    fireEvent.click(screen.getByRole("radio", { name: "Private key" }));
    fireEvent.change(screen.getByLabelText("private key (PEM)"), { target: { value: "private-key-secret" } });
    fireEvent.change(screen.getByLabelText("key passphrase"), { target: { value: "key-passphrase-secret" } });
    fireEvent.click(screen.getByRole("button", { name: "register system" }));

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(bodies).toEqual([{
      name: "edge-2",
      host: "192.0.2.20",
      username: "aila-scanner",
      port: 22,
      distro: "unknown",
      description: "",
      role: "",
      private_key: "private-key-secret",
      private_key_passphrase: "key-passphrase-secret",
    }]);
  });

  it("keeps explicit secret clearing intact when switching an edit to password authentication", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const url = new URL(raw, "http://test");
      if (url.pathname === "/systems/1" && init?.method === "PUT") {
        bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return json(SYSTEM);
      }
      return json({ items: [], total: 0, page: 1, page_size: 200, pages: 0 });
    }));
    const onClose = vi.fn();
    renderWithClient(<SystemForm mode={{ edit: SYSTEM }} onClose={onClose} />);

    fireEvent.click(screen.getByRole("checkbox", { name: "clear stored password" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "clear stored key" }));
    fireEvent.click(screen.getByRole("button", { name: "save changes" }));

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(bodies).toEqual([{ password: null, private_key: null }]);
  });
});
