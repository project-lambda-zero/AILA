// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  fetchPatchAttempt,
  fetchPatchAttempts,
  fetchRetrievalBenchmarks,
  fetchRetrievalRuns,
  replayJournalDeadletters,
} from "./platformAdmin";

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => vi.unstubAllGlobals());

describe("platform admin API", () => {
  it("sends patch filters and reads the dedicated attempt detail", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ data: { attempts: [], count: 0, limit: 50, offset: 100 } }))
      .mockResolvedValueOnce(jsonResponse({ data: { id: "attempt/1" } }));
    vi.stubGlobal("fetch", fetchMock);

    await fetchPatchAttempts({
      investigationId: "inv 1",
      moduleId: "vr",
      verifyStatus: "rejected",
      limit: 50,
      offset: 100,
    });
    await fetchPatchAttempt("attempt/1");

    const listUrl = new URL(String(fetchMock.mock.calls[0][0]));
    expect(listUrl.pathname).toBe("/platform/patching/attempts");
    expect(Object.fromEntries(listUrl.searchParams)).toEqual({
      investigation_id: "inv 1",
      module_id: "vr",
      verify_status: "rejected",
      limit: "50",
      offset: "100",
    });
    expect(new URL(String(fetchMock.mock.calls[1][0])).pathname).toBe("/platform/patching/attempts/attempt%2F1");
  });

  it("preserves retrieval pagination metadata and independent run filters", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ data: [{ id: "bench-1", k: 10, case_count: 1 }], meta: { total: 80, offset: 50, limit: 50 } }))
      .mockResolvedValueOnce(jsonResponse({ data: [{ id: "run-1", report: {} }], meta: { total: 1, offset: 0, limit: 50 } }));
    vi.stubGlobal("fetch", fetchMock);

    const benchmarks = await fetchRetrievalBenchmarks({ key: "docs", limit: 50, offset: 50 });
    const runs = await fetchRetrievalRuns({ key: "sweep", benchmarkId: "bench-1", verdict: "fail", limit: 50, offset: 0 });

    expect(benchmarks).toEqual({ items: [{ id: "bench-1", k: 10, case_count: 1 }], total: 80, offset: 50, limit: 50 });
    expect(runs.total).toBe(1);
    const benchmarkUrl = new URL(String(fetchMock.mock.calls[0][0]));
    const runUrl = new URL(String(fetchMock.mock.calls[1][0]));
    expect(benchmarkUrl.pathname).toBe("/platform/retrieval-eval/benchmarks");
    expect(benchmarkUrl.searchParams.get("key")).toBe("docs");
    expect(runUrl.pathname).toBe("/platform/retrieval-eval/runs");
    expect(Object.fromEntries(runUrl.searchParams)).toEqual({
      key: "sweep",
      benchmark_id: "bench-1",
      verdict: "fail",
      limit: "50",
      offset: "0",
    });
  });

  it("rejects malformed benchmark and run pagination independently", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ data: {}, meta: { total: 0, offset: 0, limit: 50 } }))
      .mockResolvedValueOnce(jsonResponse({ data: [], meta: { offset: 0, limit: 50 } }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(fetchRetrievalBenchmarks({ limit: 50, offset: 0 }))
      .rejects.toThrow("GET /platform/retrieval-eval/benchmarks.data: expected a JSON array");
    await expect(fetchRetrievalRuns({ limit: 50, offset: 0 }))
      .rejects.toThrow("GET /platform/retrieval-eval/runs.meta.total: expected a non-negative integer");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("posts only the confirmed bounded journal replay scope", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({
      data: { scanned: 1, replayed: 1, failed: 0, entries: [] },
    }));
    vi.stubGlobal("fetch", fetchMock);

    await replayJournalDeadletters({ team_id: null, limit: 25 });

    expect(new URL(String(fetchMock.mock.calls[0][0])).pathname).toBe("/admin/journal/deadletter/replay");
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "POST" });
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ team_id: null, limit: 25 });
  });
});
