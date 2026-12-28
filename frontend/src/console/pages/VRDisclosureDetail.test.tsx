import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { VRDisclosureSections, VRDisclosureSubmission } from "../../api/vrDisclosures";
import { VRDisclosureDetail } from "./VRDisclosureDetail";

const SECTIONS: VRDisclosureSections = {
  summary: "Original summary",
  technical_details: "Original technical details",
  reproduction: "Original reproduction",
  patches: "Original patches",
  references: "Original references",
};

function submission(overrides: Partial<VRDisclosureSubmission> = {}): VRDisclosureSubmission {
  return {
    id: "disclosure-1",
    finding_id: "finding-1",
    track_id: "vendor_direct",
    workspace_id: "workspace-1",
    kind: "vendor_direct",
    status: "drafted",
    poc_tier: "no_poc",
    severity_rating: "high",
    embargo_until: null,
    embargo_days_used: 90,
    vendor_reference: null,
    bounty_awarded_usd: null,
    rendered_submission_path: null,
    notes: "",
    validation_errors: [],
    track_info: null,
    created_at: "2026-12-25T09:00:00Z",
    updated_at: "2026-12-25T09:00:00Z",
    sections: { ...SECTIONS },
    regenerated_from_finding_at: null,
    ...overrides,
  };
}

function ok(data: unknown): Response {
  return Response.json({ data });
}

function sectionValue(label: string): string {
  return (screen.getByLabelText(label) as HTMLTextAreaElement).value;
}

function buttonDisabled(label: string): boolean {
  return (screen.getByRole("button", { name: label }) as HTMLButtonElement).disabled;
}

function renderDetail(): void {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <VRDisclosureDetail row={{ id: "disclosure-1" }} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("VRDisclosureDetail", () => {
  it("renders saved sections as Markdown only on an explicit render and shows validation", async () => {
    const user = userEvent.setup();
    const requests: { path: string; method: string }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url).pathname;
      const method = init?.method ?? "GET";
      requests.push({ path, method });
      if (path === "/vr/disclosures/disclosure-1/render" && method === "POST") {
        return ok({
          submission_id: "disclosure-1",
          track_id: "vendor_direct",
          finding_id: "finding-1",
          rendered_at: "2026-12-25T10:00:00Z",
          body: "# Updated advisory\n\n**Saved technical detail**",
          body_format: "markdown",
          metadata: {},
          validation_errors: ["Missing working PoC"],
        });
      }
      if (path === "/vr/disclosures/disclosure-1") return ok(submission());
      return Response.json({ detail: "not found" }, { status: 404 });
    }));

    renderDetail();
    expect(await screen.findByLabelText("Summary")).toBeTruthy();
    expect(sectionValue("Summary")).toBe("Original summary");
    expect(screen.queryByRole("heading", { name: "Updated advisory" })).toBeNull();
    expect(requests.some((request) => request.path.endsWith("/render"))).toBe(false);

    await user.click(screen.getByRole("button", { name: "Render submission" }));

    expect(await screen.findByRole("heading", { name: "Updated advisory" })).toBeTruthy();
    expect(await screen.findByText("Saved technical detail")).toBeTruthy();
    expect(screen.getByText("Missing working PoC")).toBeTruthy();
    expect(requests).toContainEqual({ path: "/vr/disclosures/disclosure-1/render", method: "POST" });
  });

  it("saves every structured section and requires another explicit render for edits", async () => {
    const user = userEvent.setup();
    let savedBody: { sections: VRDisclosureSections } | null = null;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url).pathname;
      if (path === "/vr/disclosures/disclosure-1/sections" && init?.method === "PATCH") {
        savedBody = JSON.parse(String(init.body)) as { sections: VRDisclosureSections };
        return ok(submission({ sections: savedBody.sections, updated_at: "2026-12-25T10:01:00Z" }));
      }
      if (path === "/vr/disclosures/disclosure-1") return ok(submission());
      return Response.json({ detail: "not found" }, { status: 404 });
    }));

    renderDetail();
    const summary = await screen.findByLabelText("Summary");
    await user.clear(summary);
    await user.type(summary, "Operator edited summary");
    await user.clear(screen.getByLabelText("Reproduction"));
    await user.type(screen.getByLabelText("Reproduction"), "Run the sanitized reproducer");
    expect(buttonDisabled("Render submission")).toBe(true);

    await user.click(screen.getByRole("button", { name: "Save sections" }));

    expect(await screen.findByText(/Sections saved\. Render the submission/)).toBeTruthy();
    expect(savedBody).toEqual({
      sections: {
        ...SECTIONS,
        summary: "Operator edited summary",
        reproduction: "Run the sanitized reproducer",
      },
    });
    expect(buttonDisabled("Save sections")).toBe(true);
    expect(buttonDisabled("Render submission")).toBe(false);
  });

  it("confirms that regeneration overwrites edits and applies the returned sections", async () => {
    const user = userEvent.setup();
    let regenerateCalls = 0;
    const regenerated: VRDisclosureSections = {
      summary: "Fresh finding root cause",
      technical_details: "Fresh crash details",
      reproduction: "Fresh PoC",
      patches: "Fresh patch version",
      references: "CVE-2026-1234",
    };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url).pathname;
      if (path === "/vr/disclosures/disclosure-1/regenerate" && init?.method === "POST") {
        regenerateCalls += 1;
        return ok(submission({ sections: regenerated, regenerated_from_finding_at: "2026-12-25T10:02:00Z" }));
      }
      if (path === "/vr/disclosures/disclosure-1") return ok(submission());
      return Response.json({ detail: "not found" }, { status: 404 });
    }));

    renderDetail();
    const summary = await screen.findByLabelText("Summary");
    await user.clear(summary);
    await user.type(summary, "Unsaved operator wording");
    await user.click(screen.getByRole("button", { name: "Regenerate from finding" }));

    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    expect(screen.getByText(/overwrites your edits with content from the underlying finding and PoC/)).toBeTruthy();
    expect(regenerateCalls).toBe(0);

    await user.click(screen.getByRole("button", { name: "Regenerate and overwrite" }));

    await waitFor(() => expect(sectionValue("Summary")).toBe("Fresh finding root cause"));
    expect(sectionValue("Technical details")).toBe("Fresh crash details");
    expect(sectionValue("References")).toBe("CVE-2026-1234");
    expect(regenerateCalls).toBe(1);
    expect(screen.queryByText("Unsaved changes")).toBeNull();
  });

  it("surfaces a render rejection without replacing the editor contents", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url).pathname;
      if (path === "/vr/disclosures/disclosure-1/render" && init?.method === "POST") {
        return Response.json({ detail: "Finding payload is incomplete" }, { status: 400 });
      }
      if (path === "/vr/disclosures/disclosure-1") return ok(submission());
      return Response.json({ detail: "not found" }, { status: 404 });
    }));

    renderDetail();
    expect(await screen.findByLabelText("Summary")).toBeTruthy();
    expect(sectionValue("Summary")).toBe("Original summary");
    await user.click(screen.getByRole("button", { name: "Render submission" }));

    expect(await screen.findByText("Render failed")).toBeTruthy();
    expect(screen.getByText("Finding payload is incomplete")).toBeTruthy();
    expect(sectionValue("Summary")).toBe("Original summary");
    expect(screen.queryByRole("heading", { name: "Rendered submission" })).toBeNull();
  });
});
