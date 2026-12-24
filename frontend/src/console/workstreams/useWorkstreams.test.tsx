import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { loadWorkstreamState, parseWorkstreamState, useWorkstreams, workstreamStorageKey } from "./useWorkstreams";
import type { UseWorkstreamsOptions } from "./useWorkstreams";

function options(storage: Storage): UseWorkstreamsOptions {
  let tick = 0;
  let id = 0;
  return {
    storage,
    now: () => new Date(Date.UTC(2026, 11, 15, 12, 0, tick++)).toISOString(),
    createId: () => `generated-${++id}`,
  };
}

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("focused workstream persistence", () => {
  it("restores tabs, drafts, current objects, and the focused surface per user", () => {
    const opts = options(localStorage);
    const first = renderHook(() => useWorkstreams("alice", opts));
    act(() => {
      first.result.current.createNewWorkstream("vr", "VR");
      first.result.current.renameWorkstream("generated-1", "Named objective");
      first.result.current.updateDraft("generated-1", "private draft");
      first.result.current.updateBound("generated-1", { id: "inv-1", title: "Investigation" });
      first.result.current.openSpecialist("generated-1", {
        title: "Halvar", moduleId: "vr", investigationId: "inv-1", branchId: "branch-1", draft: "",
      });
      first.result.current.updateSpecialistDraft("generated-1", "branch draft");
    });
    first.unmount();

    const restored = renderHook(() => useWorkstreams("alice", opts));
    expect(restored.result.current.activeWorkstream).toMatchObject({
      id: "generated-1",
      title: "Named objective",
      draft: "private draft",
      activeSurface: "specialist",
      bound: { id: "inv-1", title: "Investigation" },
      specialist: { branchId: "branch-1", draft: "branch draft" },
    });
  });

  it("never exposes one user's state under another user's key", () => {
    const opts = options(localStorage);
    const view = renderHook(({ userId }) => useWorkstreams(userId, opts), { initialProps: { userId: "alice" } });
    act(() => {
      view.result.current.createNewWorkstream("vr", "Alice");
      view.result.current.updateDraft("generated-1", "Alice draft");
    });
    const stored = localStorage.getItem(workstreamStorageKey("alice"));

    view.rerender({ userId: "bob" });
    expect(view.result.current.workstreams).toEqual([]);
    act(() => view.result.current.createNewWorkstream("malware", "Bob"));
    expect(localStorage.getItem(workstreamStorageKey("alice"))).toBe(stored);
    view.rerender({ userId: "alice" });
    expect(view.result.current.activeWorkstream?.draft).toBe("Alice draft");
  });

  it("fails closed for malformed or legacy multi-pane state", () => {
    localStorage.setItem(workstreamStorageKey("alice"), "{not-json");
    expect(loadWorkstreamState("alice", localStorage).workstreams).toEqual([]);
    expect(parseWorkstreamState(JSON.stringify({ schemaVersion: 1, workstreams: [], activeWorkstreamId: null }))).toBeNull();
  });
});
