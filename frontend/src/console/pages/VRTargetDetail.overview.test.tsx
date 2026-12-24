// @vitest-environment jsdom
/** Focused coverage for the native target overview. Only HTTP is faked; target
 * parsing, real phase derivation, domain selection, investigation navigation,
 * and X-Ray launch props run unchanged. */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { StageInfo } from "../../api/targetDetail";
import type { Investigation } from "../../api/types";
import VRTargetDetail, { deriveTargetPhases } from "./VRTargetDetail";

const CORE_STAGES = ["ingestion", "capability_profile", "function_ranking"];
const TARGET_PATH = "/vr/targets/tgt-1";

function stage(state: string): StageInfo {
  return { state, attempts: 0, started_at: null, completed_at: null, error: null };
}

const ROW = {
  id: "tgt-1",
  display_name: "CVE-2026-0001",
  kind: "source_repo",
  workspace_name: "Research",
  primary_language: "c",
  status: "active",
  analysis_state: "ingesting",
  tags: [],
  secondary_languages: [],
  analysis_stages: {
    ingestion: stage("done"),
    capability_profile: stage("running"),
    function_ranking: stage("pending"),
  },
};

const INVESTIGATION: Investigation = {
  id: "inv-1",
  title: "CVE investigation",
  target_id: "tgt-1",
  status: "running",
  kind: "research",
  updated_at: "2026-12-15T09:42:00Z",
};

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;
let investigationReads: number;

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

async function flush(): Promise<void> {
  await act(async () => {
    // The ES2022 test lib predates Promise.withResolvers.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
}

async function renderDetail(
  onOpenXray: (inv: Investigation, section?: "overview" | "records" | "graphs" | "oracle" | "finding") => void = () => undefined,
  investigations: Investigation[] = [INVESTIGATION],
): Promise<void> {
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input);
    if (url.pathname === TARGET_PATH && (init?.method ?? "GET") === "GET") return jsonResponse(ROW);
    if (url.pathname === "/vr/investigations") {
      investigationReads += 1;
      expect(url.searchParams.get("target_id")).toBe("tgt-1");
      return jsonResponse({ data: investigations });
    }
    return jsonResponse({ data: [] });
  });

  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <VRTargetDetail row={ROW} onOpenXray={onOpenXray} />
      </QueryClientProvider>,
    );
  });
  await flush();
  // The matching target enables the investigations query only after it resolves.
  await flush();
}

function buttonNamed(label: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll("button")).find(
    (candidate) => candidate.textContent === label || candidate.getAttribute("aria-label") === label,
  );
  if (!button) throw new Error(`no button "${label}"`);
  return button;
}

async function clickButton(label: string): Promise<void> {
  await act(async () => {
    buttonNamed(label).click();
  });
  await flush();
}

function focusedDomain(): HTMLElement {
  const region = container.querySelector<HTMLElement>('section[aria-labelledby="vrtd-selected-domain"]');
  if (!region) throw new Error("no focused result domain");
  return region;
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  investigationReads = 0;
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  queryClient.clear();
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("VRTargetDetail real phase derivation", () => {
  it("derives completed, current, and pending steps from persisted stages", () => {
    const model = deriveTargetPhases(CORE_STAGES, ROW.analysis_stages);

    expect(model.currentIndex).toBe(1);
    expect(model.steps.map(({ label, secondaryLabel, complete, invalid }) => ({ label, secondaryLabel, complete, invalid }))).toEqual([
      { label: "ingestion", secondaryLabel: "completed", complete: true, invalid: false },
      { label: "capability profile", secondaryLabel: "current", complete: false, invalid: false },
      { label: "function ranking", secondaryLabel: "pending", complete: false, invalid: false },
    ]);
  });

  it("keeps a failed stage current and invalid without completing pending work", () => {
    const model = deriveTargetPhases(CORE_STAGES, {
      ingestion: stage("done"),
      capability_profile: stage("failed"),
      function_ranking: stage("pending"),
      apk_decode: stage("done"),
    });

    expect(model.currentIndex).toBe(1);
    expect(model.steps).toHaveLength(3);
    expect(model.steps[1]).toMatchObject({ secondaryLabel: "failed", complete: false, invalid: true });
    expect(model.steps[2]).toMatchObject({ secondaryLabel: "pending", complete: false, invalid: false });
  });

  it("never invents completion for an earlier unfinished record", () => {
    const model = deriveTargetPhases(CORE_STAGES, {
      ingestion: stage("pending"),
      capability_profile: stage("running"),
      function_ranking: stage("done"),
    });

    expect(model.currentIndex).toBe(0);
    expect(model.steps.map((step) => step.secondaryLabel)).toEqual(["current", "running", "completed"]);
    expect(model.steps[0].complete).toBe(false);
  });
});

describe("VRTargetDetail result domains", () => {
  it("renders the native composition from real data and discloses operations on demand", async () => {
    await renderDetail();

    expect(container.querySelector('section[aria-labelledby="vrtd-selected-domain"]')).toBeNull();
    expect(investigationReads).toBe(1);
    const identity = container.querySelector('section[aria-label="Target identity"]');
    expect(identity?.textContent).toContain("CVE-2026-0001");
    expect(identity?.textContent).not.toContain("source_repo");
    expect(identity?.textContent).not.toContain("Research");
    expect(identity?.textContent).not.toContain("tgt-1");
    expect(container.querySelectorAll(".vr-target-domain")).toHaveLength(6);
    for (const domain of ["hypotheses", "evidence", "variants", "validation", "artifacts"]) {
      expect(container.querySelector(`[data-domain="${domain}"] .vr-target-domain__count`)?.textContent).toBe("Open");
    }

    const phases = container.querySelector('[aria-label="Target analysis phases"]');
    expect(phases?.textContent).toContain("Discovery ✓");
    expect(phases?.textContent).toContain("Analysis current");
    expect(phases?.textContent).toContain("Variant hunt pending");
    expect(phases?.textContent).toContain("Validation pending");
    expect(container.querySelector('[data-domain="conversation"] .vr-target-domain__count')?.textContent).toMatch(/^Latest \d{2}:\d{2}$/);

    const operations = container.querySelector<HTMLElement>("#vrtd-operations");
    expect(operations?.hidden).toBe(true);
    await clickButton("CVE-2026-0001");
    expect(operations?.hidden).toBe(false);
    expect(operations?.textContent).toContain("source_repo");
    expect(operations?.textContent).toContain("Research");
    expect(operations?.textContent).toContain("tgt-1");
    await clickButton("Close target operations");
    expect(operations?.hidden).toBe(true);
  });

  it("opens a real target investigation directly in X-Ray", async () => {
    const onOpenXray = vi.fn();
    await renderDetail(onOpenXray);

    await clickButton("Open X-Ray");

    expect(onOpenXray).toHaveBeenCalledTimes(1);
    expect(onOpenXray).toHaveBeenCalledWith(INVESTIGATION, "overview");
  });

  it("uses real validation completion rather than an illustrative count", async () => {
    await renderDetail(() => undefined, [
      INVESTIGATION,
      { ...INVESTIGATION, id: "inv-2", kind: "validation", status: "completed", verifier_verdict: "supported" },
      { ...INVESTIGATION, id: "inv-3", kind: "validation", status: "running", verifier_verdict: null },
    ]);

    expect(container.querySelector('[data-domain="validation"] .vr-target-domain__count')?.textContent).toBe("1 of 2 complete");
    expect(container.querySelector('[aria-label="Target analysis phases"]')?.textContent).toContain("Validation 1 of 2 complete");
  });

  it("opens one focused domain through the existing target investigation navigation", async () => {
    await renderDetail();

    await clickButton("Hypotheses");

    expect(focusedDomain().querySelector("#vrtd-selected-domain")?.textContent).toBe("Hypotheses");
    expect(focusedDomain().textContent).toContain("CVE investigation");
    expect(focusedDomain().textContent).not.toContain("hypotheses are available in X-Ray Records");
    expect(container.querySelector('[data-domain="hypotheses"] .vr-target-domain__count')?.textContent).toBe("Selected");
    expect(investigationReads).toBe(1);

    await clickButton("Conversation");

    expect(focusedDomain().querySelector("#vrtd-selected-domain")?.textContent).toBe("Conversation");
    expect(focusedDomain().textContent).not.toContain("view and steer its conversation in X-Ray");
    expect(container.querySelector('section[aria-label="Target identity"]')?.textContent).toContain("CVE-2026-0001");
  });

  it.each([
    ["Hypotheses", "records"],
    ["Evidence", "records"],
    ["Variants", "graphs"],
    ["Validation", "finding"],
    ["Artifacts", "finding"],
    ["Conversation", "overview"],
  ] as const)("%s launches the corresponding X-Ray section", async (domain, section) => {
    const onOpenXray = vi.fn();
    await renderDetail(onOpenXray);
    await clickButton(domain);

    expect(focusedDomain().textContent).not.toMatch(/Open an investigation|Open a variant investigation|remain in X-Ray/);
    const launch = container.querySelector<HTMLButtonElement>('button[title="open x-ray for CVE investigation"]');
    expect(launch).not.toBeNull();
    await act(async () => {
      launch?.click();
    });

    expect(onOpenXray).toHaveBeenCalledTimes(1);
    expect(onOpenXray).toHaveBeenCalledWith(INVESTIGATION, section);
  });
});
