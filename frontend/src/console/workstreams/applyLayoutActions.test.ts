import { describe, expect, it } from "vitest";

import type { LayoutAction } from "../../api/sessions";
import { applyLayoutActions } from "./applyLayoutActions";
import {
  addExplicitWorkstream,
  createEmptyWorkstreamState,
  createWorkstream,
  getWorkstream,
  openPane,
  undoLayout,
  updatePane,
  updatePaneDraft,
  updateWorkstreamDraft,
} from "./model";
import type { Workstream, WorkstreamState } from "./model";

const TIME = "2026-12-15T12:00:00.000Z";

function fixture(): { state: WorkstreamState; workstream: Workstream } {
  const workstream = {
    ...createWorkstream("ws", "vr", "VR", TIME),
    bound: { id: "inv-1", title: "Investigation" },
  };
  return { state: addExplicitWorkstream(createEmptyWorkstreamState(), workstream), workstream };
}

function options() {
  let id = 0;
  return {
    now: () => TIME,
    createId: () => `generated-${++id}`,
    resolvePage: (key: string) => key === "platform:docs" || key === "xray",
  };
}

function current(state: WorkstreamState): Workstream {
  const workstream = getWorkstream(state, "ws");
  if (!workstream) throw new Error("Missing workstream");
  return workstream;
}

function pageAction(id: string, paneId = id): LayoutAction {
  return {
    id,
    action: "open",
    pane_id: paneId,
    pane: { kind: "page", title: "Docs", module_id: "platform", registry_key: "platform:docs" },
  };
}

describe("agent layout directive application", () => {
  it("opens registered pages and real bound specialists as one undoable batch", () => {
    const { state } = fixture();
    const result = applyLayoutActions(state, "ws", [
      { ...pageAction("open", "docs"), focus: false },
      {
        id: "specialist",
        action: "split",
        pane_id: "ws:orchestrator",
        pane: {
          kind: "specialist",
          title: "Halvar",
          module_id: "vr",
          investigation_id: "inv-1",
          branch_id: "branch-1",
        },
      },
    ], options());

    expect(result.applied).toEqual(["open", "specialist"]);
    expect(current(result.state).panes.map((pane) => pane.id)).toEqual([
      "ws:orchestrator",
      "generated-2",
      "docs",
    ]);
    expect(current(result.state).panes[1]).toMatchObject({
      kind: "specialist",
      investigationId: "inv-1",
      branchId: "branch-1",
      sessionId: null,
    });
    expect(result.state.layoutHistory.ws).toHaveLength(1);

    const restored = undoLayout(result.state, "ws", TIME);
    expect(current(restored).panes).toEqual(state.workstreams[0].panes);
    expect(current(restored).activePaneId).toBe("ws:orchestrator");
  });

  it("rejects unsupported pages, generic specialists, and cross-investigation bindings", () => {
    const { state } = fixture();
    const actions: LayoutAction[] = [
      {
        id: "bad-page",
        action: "open",
        pane: { kind: "page", title: "Missing", module_id: "vr", registry_key: "vr:missing" },
      },
      {
        id: "generic-specialist",
        action: "open",
        pane: { kind: "specialist", title: "Generic", module_id: "vr" },
      },
      {
        id: "wrong-investigation",
        action: "open",
        pane: {
          kind: "specialist",
          title: "Other",
          module_id: "vr",
          investigation_id: "inv-other",
          branch_id: "branch-1",
        },
      },
    ];

    const result = applyLayoutActions(state, "ws", actions, options());

    expect(result.state).toBe(state);
    expect(result.applied).toEqual([]);
    expect(result.rejected.map((rejection) => rejection.id)).toEqual(actions.map((action) => action.id));
    expect(current(result.state).panes).toHaveLength(1);
  });

  it("keeps pinned and unsaved composer panes intact during agent close", () => {
    let { state } = fixture();
    state = openPane(state, "ws", {
      id: "pinned",
      kind: "page",
      title: "Pinned",
      moduleId: "platform",
      registryKey: "platform:docs",
      pinned: true,
    }, TIME);
    state = updateWorkstreamDraft(state, "ws", "orchestrator draft", TIME);
    const specialist = {
      id: "specialist",
      kind: "specialist" as const,
      title: "Specialist",
      moduleId: "vr",
      investigationId: "inv-1",
      branchId: "branch-1",
      pinned: false,
      draft: "specialist draft",
    };
    state = openPane(state, "ws", specialist, TIME);
    const before = state;

    const result = applyLayoutActions(state, "ws", [
      { id: "close-pinned", action: "close", pane_id: "pinned" },
      { id: "close-orchestrator", action: "close", pane_id: "ws:orchestrator" },
      { id: "close-specialist", action: "close", pane_id: "specialist" },
    ], options());

    expect(result.state).toBe(before);
    expect(result.rejected.map((rejection) => rejection.reason)).toEqual([
      "pane is pinned",
      "pane has an unsaved draft",
      "pane has an unsaved draft",
    ]);
  });

  it("applies caller close guards only to existing close targets", () => {
    let { state } = fixture();
    state = openPane(state, "ws", {
      id: "docs",
      kind: "page",
      title: "Docs",
      moduleId: "platform",
      registryKey: "platform:docs",
      pinned: false,
    }, TIME);
    const guarded: string[] = [];

    const result = applyLayoutActions(state, "ws", [
      { id: "close-dirty", action: "close", pane_id: "docs" },
      { id: "close-missing", action: "close", pane_id: "missing" },
    ], {
      ...options(),
      closeGuard: (workstream, pane) => {
        expect(workstream.id).toBe("ws");
        guarded.push(pane.id);
        return "page has unsaved changes";
      },
    });

    expect(result.state).toBe(state);
    expect(guarded).toEqual(["docs"]);
    expect(result.rejected).toEqual([
      { id: "close-dirty", reason: "page has unsaved changes" },
      { id: "close-missing", reason: "close target is unavailable" },
    ]);
  });

  it("requires the complete visible arrange order and preserves minimized slots", () => {
    let { state } = fixture();
    state = openPane(state, "ws", {
      id: "docs",
      kind: "page",
      title: "Docs",
      moduleId: "platform",
      registryKey: "platform:docs",
      pinned: false,
    }, TIME);
    state = openPane(state, "ws", {
      id: "xray",
      kind: "page",
      title: "X-Ray",
      moduleId: "vr",
      registryKey: "xray",
      investigationId: "inv-1",
      pinned: false,
    }, TIME);
    state = updatePane(state, "ws", "docs", { minimized: true }, TIME);

    const partial = applyLayoutActions(state, "ws", [
      { id: "partial", action: "arrange", pane_ids: ["xray"] },
    ], options());
    expect(partial.state).toBe(state);

    const arranged = applyLayoutActions(state, "ws", [
      { id: "full", action: "arrange", pane_ids: ["xray", "ws:orchestrator"] },
    ], options());
    expect(current(arranged.state).panes.map((pane) => pane.id)).toEqual(["xray", "docs", "ws:orchestrator"]);
    expect(current(arranged.state).panes[1].minimized).toBe(true);
  });

  it("restores a minimized focus target and reverses that restoration with Undo", () => {
    let { state } = fixture();
    state = openPane(state, "ws", {
      id: "docs",
      kind: "page",
      title: "Docs",
      moduleId: "platform",
      registryKey: "platform:docs",
      pinned: false,
      minimized: true,
    }, TIME, false);

    const focused = applyLayoutActions(state, "ws", [
      { id: "focus", action: "focus", pane_id: "docs" },
    ], options());
    expect(current(focused.state).panes[1].minimized).toBe(false);
    expect(current(focused.state).activePaneId).toBe("docs");

    const restored = undoLayout(focused.state, "ws", TIME);
    expect(current(restored).panes[1].minimized).toBe(true);
    expect(current(restored).activePaneId).toBe("ws:orchestrator");
  });
});
