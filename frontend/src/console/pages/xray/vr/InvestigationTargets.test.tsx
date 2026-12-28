import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Investigation } from "../../../../api/types";
import { InvestigationTargets } from "./InvestigationTargets";

const inv: Investigation = {
  id: "inv-1",
  title: "Investigation",
  target_id: "primary-1",
};

const targetOptions = [
  { id: "primary-1", display_name: "Primary", kind: "native_binary" },
  { id: "secondary-1", display_name: "Secondary", kind: "source_repo" },
];

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function renderTargets() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <InvestigationTargets inv={inv} />
    </QueryClientProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("VR investigation targets", () => {
  it("excludes the primary, attaches a secondary, and requires confirmation to detach", async () => {
    let links: Record<string, unknown>[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === "/vr/targets") return response({ data: targetOptions });
      if (url.pathname === "/vr/investigations/inv-1/targets" && (!init?.method || init.method === "GET")) {
        return response({ data: links });
      }
      if (url.pathname === "/vr/investigations/inv-1/targets" && init?.method === "POST") {
        expect(JSON.parse(String(init.body))).toEqual({
          target_id: "secondary-1",
          role: "parallel_codebase",
          rationale: "Compare the patched implementation",
        });
        links = [{
          id: "link-1",
          investigation_id: "inv-1",
          target_id: "secondary-1",
          role: "parallel_codebase",
          rationale: "Compare the patched implementation",
          attached_at: null,
        }];
        return response({ data: links[0] }, 201);
      }
      if (url.pathname === "/vr/investigations/inv-1/targets/secondary-1" && init?.method === "DELETE") {
        links = [];
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected request: ${init?.method ?? "GET"} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderTargets();

    const targetSelect = await screen.findByLabelText("Secondary target");
    await waitFor(() => expect(within(targetSelect).getByRole("option", { name: "Secondary, source_repo" })).toBeInTheDocument());
    expect(within(targetSelect).queryByRole("option", { name: /Primary/ })).not.toBeInTheDocument();
    await user.selectOptions(targetSelect, "secondary-1");
    await user.selectOptions(screen.getByLabelText("Role"), "parallel_codebase");
    await user.type(screen.getByLabelText("Rationale (optional)"), "Compare the patched implementation");
    await user.click(screen.getByRole("button", { name: "Attach target" }));

    expect(await screen.findByRole("article", { name: "Attached target Secondary" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Detach Secondary" }));
    expect(fetchMock.mock.calls.every(([, init]) => init?.method !== "DELETE")).toBe(true);
    await user.click(screen.getByRole("button", { name: "Confirm detach Secondary" }));
    await screen.findByText("No secondary targets attached.");
    expect(fetchMock.mock.calls.some(([input, init]) => String(input).endsWith("/targets/secondary-1") && init?.method === "DELETE")).toBe(true);
  });

  it("surfaces authorization failures without discarding the attach selections", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === "/vr/targets") return response({ data: targetOptions });
      if (url.pathname === "/vr/investigations/inv-1/targets" && init?.method === "POST") {
        return response({ detail: "Operator role required" }, 403);
      }
      if (url.pathname === "/vr/investigations/inv-1/targets") return response({ data: [] });
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderTargets();

    const targetSelect = await screen.findByLabelText("Secondary target");
    await within(targetSelect).findByRole("option", { name: "Secondary, source_repo" });
    await user.selectOptions(targetSelect, "secondary-1");
    await user.type(screen.getByLabelText("Rationale (optional)"), "Keep this rationale");
    await user.click(screen.getByRole("button", { name: "Attach target" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Operator role required");
    expect(screen.getByLabelText("Secondary target")).toHaveValue("secondary-1");
    expect(screen.getByLabelText("Rationale (optional)")).toHaveValue("Keep this rationale");
  });

  it("shows detach authorization errors and never renders a primary detach control", async () => {
    const link = {
      id: "link-1",
      investigation_id: "inv-1",
      target_id: "secondary-1",
      role: "comparison",
      rationale: "",
      attached_at: null,
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === "/vr/targets") return response({ data: targetOptions });
      if (url.pathname === "/vr/investigations/inv-1/targets/secondary-1" && init?.method === "DELETE") {
        return response({ detail: "Detach forbidden" }, 403);
      }
      if (url.pathname === "/vr/investigations/inv-1/targets") return response({ data: [link] });
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderTargets();

    expect(await screen.findByRole("button", { name: "Detach Secondary" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Detach Primary/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Detach Secondary" }));
    await user.click(screen.getByRole("button", { name: "Confirm detach Secondary" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Detach forbidden");
  });
});
