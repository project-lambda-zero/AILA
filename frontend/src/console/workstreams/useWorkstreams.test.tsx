import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  loadWorkstreamState,
  parseWorkstreamState,
  useWorkstreams,
  workstreamStorageKey,
} from "./useWorkstreams";
import type { UseWorkstreamsOptions } from "./useWorkstreams";

function testOptions(storage: Storage): UseWorkstreamsOptions {
  let tick = 0;
  let id = 0;
  return {
    storage,
    now: () => {
      const value = new Date(Date.UTC(2026, 11, 15, 12, 0, tick));
      tick += 1;
      return value.toISOString();
    },
    createId: () => {
      id += 1;
      return `generated-${id}`;
    },
  };
}

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("useWorkstreams persistence", () => {
  it("restores per-workstream drafts, bindings, sessions, panes, and active tab", () => {
    const options = testOptions(localStorage);
    const first = renderHook(() => useWorkstreams("alice", options));

    act(() => {
      first.result.current.createNewWorkstream("vr", "VR objective");
    });
    act(() => {
      first.result.current.updateSession("generated-1", "session-vr");
      first.result.current.updateBound("generated-1", { id: "inv-1", title: "Investigation" });
      first.result.current.updateDraft("generated-1", "orchestrator draft");
      first.result.current.openPane("generated-1", {
        id: "specialist",
        kind: "specialist",
        title: "Specialist",
        moduleId: "vr",
        sessionId: null,
        branchId: null,
        pinned: false,
        draft: "",
      });
    });
    act(() => {
      first.result.current.updatePaneSession("generated-1", "specialist", "session-specialist", "branch-1");
      first.result.current.updatePaneDraft("generated-1", "specialist", "specialist draft");
      first.result.current.createNewWorkstream("malware", "Malware objective");
    });
    act(() => {
      first.result.current.selectWorkstream("generated-1");
    });

    expect(first.result.current.activeWorkstreamId).toBe("generated-1");
    first.unmount();

    const restored = renderHook(() => useWorkstreams("alice", options));
    const workstream = restored.result.current.activeWorkstream;
    expect(restored.result.current.workstreams).toHaveLength(2);
    expect(workstream?.id).toBe("generated-1");
    expect(workstream?.draft).toBe("orchestrator draft");
    expect(workstream?.sessionId).toBe("session-vr");
    expect(workstream?.bound).toEqual({ id: "inv-1", title: "Investigation" });
    expect(workstream?.activePaneId).toBe("specialist");
    expect(workstream?.panes).toHaveLength(2);
    expect(workstream?.panes[0].sessionId).toBe("session-vr");
    expect(workstream?.panes[1]).toMatchObject({
      id: "specialist",
      sessionId: "session-specialist",
      branchId: "branch-1",
      draft: "specialist draft",
    });

    restored.unmount();
  });

  it("restores registered page identity, section, and window chrome", () => {
    const options = testOptions(localStorage);
    const first = renderHook(() => useWorkstreams("alice", options));
    act(() => {
      first.result.current.createNewWorkstream("vr", "VR");
      first.result.current.openPane("generated-1", {
        id: "page-xray",
        kind: "page",
        title: "VR X-Ray",
        moduleId: "vr",
        registryKey: "xray",
        investigationId: "inv-1",
        section: "overview",
        pinned: false,
      });
      first.result.current.updatePane("generated-1", "page-xray", {
        title: "VR X-Ray records",
        section: "records",
        minimized: true,
        fullscreen: true,
      });
    });
    first.unmount();

    const restored = renderHook(() => useWorkstreams("alice", options));
    expect(restored.result.current.activeWorkstream?.panes[1]).toMatchObject({
      id: "page-xray",
      kind: "page",
      title: "VR X-Ray records",
      registryKey: "xray",
      investigationId: "inv-1",
      section: "records",
      minimized: true,
      fullscreen: true,
    });
    restored.unmount();
  });

  it("isolates storage and restoration by user", () => {
    const options = testOptions(localStorage);
    const view = renderHook(
      ({ userId }) => useWorkstreams(userId, options),
      { initialProps: { userId: "alice" } },
    );

    act(() => {
      view.result.current.createNewWorkstream("vr", "Alice objective");
      view.result.current.updateDraft("generated-1", "Alice private draft");
    });
    const aliceKey = workstreamStorageKey("alice");
    const aliceStored = localStorage.getItem(aliceKey);

    view.rerender({ userId: "bob" });
    expect(view.result.current.workstreams).toEqual([]);
    expect(view.result.current.activeWorkstreamId).toBeNull();

    act(() => {
      view.result.current.createNewWorkstream("malware", "Bob objective");
      view.result.current.updateDraft("generated-2", "Bob private draft");
    });
    expect(localStorage.getItem(aliceKey)).toBe(aliceStored);
    expect(parseWorkstreamState(localStorage.getItem(workstreamStorageKey("bob")) ?? "")?.workstreams[0].draft)
      .toBe("Bob private draft");

    view.rerender({ userId: "alice" });
    expect(view.result.current.activeWorkstream?.title).toBe("Alice objective");
    expect(view.result.current.activeWorkstream?.draft).toBe("Alice private draft");
  });

  it("falls back to an empty state for malformed persisted JSON", () => {
    localStorage.setItem(workstreamStorageKey("alice"), "{not-json");
    expect(loadWorkstreamState("alice", localStorage)).toEqual({
      schemaVersion: 1,
      workstreams: [],
      activeWorkstreamId: null,
      layoutHistory: {},
    });
  });
});

describe("useWorkstream session and draft updates", () => {
  it("updates objective titles without allowing empty titles to overwrite them", () => {
    const view = renderHook(() => useWorkstreams("alice", testOptions(localStorage)));
    act(() => {
      view.result.current.createNewWorkstream("vr", "Original objective");
    });

    act(() => {
      view.result.current.updateSession("generated-1", "session-vr", "  Restored objective  ");
    });
    expect(view.result.current.activeWorkstream).toMatchObject({
      title: "Restored objective",
      sessionId: "session-vr",
    });
    expect(view.result.current.activeWorkstream?.panes[0].sessionId).toBe("session-vr");

    const titled = view.result.current.state;
    act(() => {
      view.result.current.updateSession("generated-1", "session-vr", "");
      view.result.current.updateSession("generated-1", "session-vr", "   ");
    });
    expect(view.result.current.state).toBe(titled);
    expect(view.result.current.activeWorkstream?.title).toBe("Restored objective");
  });

  it("leaves newer drafts untouched when expected drafts do not match", () => {
    const view = renderHook(() => useWorkstreams("alice", testOptions(localStorage)));
    act(() => {
      view.result.current.createNewWorkstream("vr", "VR");
      view.result.current.updateDraft("generated-1", "current orchestrator");
      view.result.current.openPane("generated-1", {
        id: "specialist",
        kind: "specialist",
        title: "Specialist",
        moduleId: "vr",
        pinned: false,
        draft: "",
      });
      view.result.current.updatePaneDraft("generated-1", "specialist", "current specialist");
    });
    const current = view.result.current.state;

    act(() => {
      view.result.current.updateDraft("generated-1", "", "stale orchestrator");
      view.result.current.updatePaneDraft("generated-1", "specialist", "", "stale specialist");
    });
    expect(view.result.current.state).toBe(current);
    expect(view.result.current.activeWorkstream?.draft).toBe("current orchestrator");
    expect(view.result.current.activeWorkstream?.panes[1].draft).toBe("current specialist");

    act(() => {
      view.result.current.updateDraft("generated-1", "", "current orchestrator");
      view.result.current.updatePaneDraft("generated-1", "specialist", "", "current specialist");
    });
    expect(view.result.current.activeWorkstream?.draft).toBe("");
    expect(view.result.current.activeWorkstream?.panes[1].draft).toBe("");
  });
});

describe("useWorkstreams agent layout transactions", () => {
  it("undoes an agent transaction while it is still latest", () => {
    const view = renderHook(() => useWorkstreams("alice", testOptions(localStorage)));
    act(() => {
      view.result.current.createNewWorkstream("vr", "VR");
    });
    let transactionId = "";
    act(() => {
      const result = view.result.current.applyLayoutActions("generated-1", [{
        id: "open-docs",
        action: "open",
        pane_id: "docs",
        pane: { kind: "page", title: "Docs", module_id: "platform", registry_key: "platform:docs" },
      }], () => true);
      transactionId = result.transactionId;
    });
    expect(view.result.current.activeWorkstream?.panes).toHaveLength(2);

    let undone = false;
    act(() => {
      undone = view.result.current.undoAgentLayout("generated-1", transactionId);
    });
    expect(undone).toBe(true);
    expect(view.result.current.activeWorkstream?.panes.map((pane) => pane.id)).toEqual([
      "generated-1:orchestrator",
    ]);
    expect(view.result.current.activeWorkstream?.activePaneId).toBe("generated-1:orchestrator");
  });

  it("rejects agent undo after a later focus change without mutating state", () => {
    const view = renderHook(() => useWorkstreams("alice", testOptions(localStorage)));
    act(() => {
      view.result.current.createNewWorkstream("vr", "VR");
    });
    let transactionId = "";
    act(() => {
      const result = view.result.current.applyLayoutActions("generated-1", [{
        id: "open-docs",
        action: "open",
        pane_id: "docs",
        pane: { kind: "page", title: "Docs", module_id: "platform", registry_key: "platform:docs" },
      }], () => true);
      transactionId = result.transactionId;
    });
    act(() => {
      view.result.current.focusPane("generated-1", "generated-1:orchestrator");
    });
    const focused = view.result.current.state;

    let undone = true;
    act(() => {
      undone = view.result.current.undoAgentLayout("generated-1", transactionId);
    });
    expect(undone).toBe(false);
    expect(view.result.current.state).toBe(focused);
    expect(view.result.current.activeWorkstream?.activePaneId).toBe("generated-1:orchestrator");
    expect(view.result.current.activeWorkstream?.panes.map((pane) => pane.id)).toEqual([
      "generated-1:orchestrator",
      "docs",
    ]);
  });
});
