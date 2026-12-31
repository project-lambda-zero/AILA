import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { loadWorkstreamState, parseWorkstreamState, purgeWorkstreamStorage, useWorkstreams, workstreamStorageKey } from "./useWorkstreams";
import type { UseWorkstreamsOptions } from "./useWorkstreams";
import { useAuth } from "../../api/auth";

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
  useAuth.setState({ token: null, user: null, status: "restoring", error: null, busy: false });
});

describe("focused workstream persistence", () => {
  it("restores only nonsensitive layout and never persists private investigation state", () => {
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

    const serialized = localStorage.getItem(workstreamStorageKey("alice")) ?? "";
    for (const canary of ["private draft", "branch draft", "Named objective", "Investigation", "inv-1", "branch-1"]) {
      expect(serialized).not.toContain(canary);
    }
    const restored = renderHook(() => useWorkstreams("alice", opts));
    expect(restored.result.current.activeWorkstream).toMatchObject({
      id: "generated-1",
      title: "vr",
      draft: "",
      activeSurface: "chat",
      bound: null,
      specialist: null,
      sessionId: null,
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
    expect(view.result.current.activeWorkstream?.draft).toBe("");
  });

  it("purges every legacy workstream key without touching unrelated preferences", () => {
    localStorage.setItem(workstreamStorageKey("alice"), JSON.stringify({ private: "draft canary" }));
    localStorage.setItem(workstreamStorageKey("bob"), "branch canary");
    localStorage.setItem("aila.theme", "dark");
    purgeWorkstreamStorage(localStorage);
    expect(localStorage.getItem(workstreamStorageKey("alice"))).toBeNull();
    expect(localStorage.getItem(workstreamStorageKey("bob"))).toBeNull();
    expect(localStorage.getItem("aila.theme")).toBe("dark");
  });

  it("erases stored workstreams when authentication terminates", () => {
    useAuth.setState({ token: "token", user: { id: "alice" }, status: "authed", error: null, busy: false });
    const view = renderHook(() => useWorkstreams("alice", options(localStorage)));
    act(() => {
      view.result.current.createNewWorkstream("vr", "Sensitive objective");
      view.result.current.updateDraft("generated-1", "draft canary");
    });
    expect(localStorage.getItem(workstreamStorageKey("alice"))).not.toBeNull();
    act(() => useAuth.setState({ token: null, user: null, status: "anon", error: null, busy: false }));
    expect(localStorage.getItem(workstreamStorageKey("alice"))).toBeNull();
  });

  it("fails closed for malformed or legacy multi-pane state", () => {
    localStorage.setItem(workstreamStorageKey("alice"), "{not-json");
    expect(loadWorkstreamState("alice", localStorage).workstreams).toEqual([]);
    expect(parseWorkstreamState(JSON.stringify({ schemaVersion: 1, workstreams: [], activeWorkstreamId: null }))).toBeNull();
  });
});
