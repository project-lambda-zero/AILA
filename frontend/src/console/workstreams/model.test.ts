import { describe, expect, it } from "vitest";

import {
  addExplicitWorkstream,
  closePane,
  closeWorkstream,
  createEmptyWorkstreamState,
  createSpecialistPane,
  createWorkstream,
  focusPane,
  getWorkstream,
  openPane,
  reorderPanes,
  selectLatestModuleWorkstream,
  selectWorkstream,
  splitPane,
  undoLayout,
  updatePaneDraft,
  updateWorkstreamDraft,
} from "./model";
import type { Workstream, WorkstreamState } from "./model";

const TIME = {
  old: "2026-12-15T10:00:00.000Z",
  newer: "2026-12-15T10:01:00.000Z",
  newest: "2026-12-15T10:02:00.000Z",
};

function stateWith(...workstreams: Workstream[]): WorkstreamState {
  let state = createEmptyWorkstreamState();
  for (const workstream of workstreams) state = addExplicitWorkstream(state, workstream);
  return state;
}

function requireWorkstream(state: WorkstreamState, id: string): Workstream {
  const workstream = getWorkstream(state, id);
  if (!workstream) throw new Error(`Missing test workstream ${id}`);
  return workstream;
}

describe("workstream module selection", () => {
  it("resumes the latest module workstream without changing recency", () => {
    const older = createWorkstream("vr-old", "vr", "Older", TIME.old);
    const latest = { ...createWorkstream("vr-latest", "vr", "Latest", TIME.old), updatedAt: TIME.newer };
    const malware = createWorkstream("malware", "malware", "Malware", TIME.newest);
    let state = stateWith(older, latest, malware);

    state = selectLatestModuleWorkstream(state, "vr");

    expect(state.activeWorkstreamId).toBe("vr-latest");
    expect(requireWorkstream(state, "vr-latest").updatedAt).toBe(TIME.newer);
    expect(selectLatestModuleWorkstream(state, "vr").workstreams).toBe(state.workstreams);
    expect(selectLatestModuleWorkstream(state, "forensics")).toBe(state);
  });

  it("creates an additional objective only for explicit New", () => {
    const original = createWorkstream("vr-one", "vr", "First objective", TIME.old);
    let state = stateWith(original);
    state = updateWorkstreamDraft(state, original.id, "Keep this draft", TIME.newer);

    const explicit = createWorkstream("vr-two", "vr", "Second objective", TIME.newest);
    state = addExplicitWorkstream(state, explicit);

    expect(state.workstreams).toHaveLength(2);
    expect(state.activeWorkstreamId).toBe("vr-two");
    expect(requireWorkstream(state, "vr-one").draft).toBe("Keep this draft");
    expect(explicit.panes).toHaveLength(1);
    expect(explicit.panes[0]).toMatchObject({
      id: "vr-two:orchestrator",
      kind: "orchestrator",
      sessionId: null,
    });
    expect(explicit.activePaneId).toBe(explicit.panes[0].id);
  });
});

describe("workstream pane lifecycle", () => {
  it("restores each workstream's draft, panes, and active tab through JSON", () => {
    const vr = createWorkstream("vr", "vr", "VR", TIME.old);
    const malware = createWorkstream("malware", "malware", "Malware", TIME.old);
    let state = stateWith(vr, malware);
    state = updateWorkstreamDraft(state, "vr", "orchestrator draft", TIME.newer);
    state = updateWorkstreamDraft(state, "malware", "other draft", TIME.newer);
    state = openPane(state, "vr", createSpecialistPane("specialist", "vr", "Specialist"), TIME.newer);
    state = updatePaneDraft(state, "vr", "specialist", "specialist draft", TIME.newer);
    state = splitPane(state, "vr", "specialist", {
      id: "page",
      kind: "page",
      title: "Investigation",
      moduleId: "vr",
      registryKey: "vr:xray",
      section: "overview",
      investigationId: "inv-1",
      pinned: false,
    }, TIME.newer);
    state = focusPane(state, "vr", "specialist", TIME.newest);
    state = reorderPanes(state, "vr", ["specialist", "vr:orchestrator", "page"], TIME.newest);
    state = selectWorkstream(state, "vr");

    // SAFETY: this fixture was serialized from the strongly typed state immediately above.
    const restored = JSON.parse(JSON.stringify(state)) as WorkstreamState;

    expect(restored).toEqual(state);
    expect(restored.activeWorkstreamId).toBe("vr");
    expect(requireWorkstream(restored, "vr").draft).toBe("orchestrator draft");
    expect(requireWorkstream(restored, "malware").draft).toBe("other draft");
    expect(requireWorkstream(restored, "vr").panes.map((pane) => pane.id)).toEqual([
      "specialist",
      "vr:orchestrator",
      "page",
    ]);
    expect(requireWorkstream(restored, "vr").activePaneId).toBe("specialist");
    expect(requireWorkstream(restored, "vr").panes[0].draft).toBe("specialist draft");
  });

  it("protects pinned panes and each unsaved composer from agent close", () => {
    const workstream = createWorkstream("vr", "vr", "VR", TIME.old);
    let state = stateWith(workstream);
    const specialist = { ...createSpecialistPane("specialist", "vr", "Specialist"), pinned: true };
    state = openPane(state, "vr", specialist, TIME.newer);
    const beforePinnedClose = state;
    state = closePane(state, "vr", "specialist", "agent", TIME.newest);
    expect(state).toBe(beforePinnedClose);

    state = updateWorkstreamDraft(state, "vr", "unsent orchestrator", TIME.newest);
    const beforeOrchestratorClose = state;
    state = closePane(state, "vr", "vr:orchestrator", "agent", TIME.newest);
    expect(state).toBe(beforeOrchestratorClose);

    state = openPane(state, "vr", createSpecialistPane("drafted", "vr", "Drafted"), TIME.newest);
    state = updatePaneDraft(state, "vr", "drafted", "unsent specialist", TIME.newest);
    const beforeSpecialistClose = state;
    state = closePane(state, "vr", "drafted", "agent", TIME.newest);
    expect(state).toBe(beforeSpecialistClose);

    state = updatePaneDraft(state, "vr", "specialist", "unsent specialist", TIME.newest);
    const beforeWorkstreamClose = state;
    state = closeWorkstream(state, "vr", "agent");
    expect(state).toBe(beforeWorkstreamClose);
  });

  it("allows explicit user close and restores the destroyed layout with undo", () => {
    const workstream = createWorkstream("vr", "vr", "VR", TIME.old);
    let state = stateWith(workstream);
    const specialist = { ...createSpecialistPane("specialist", "vr", "Specialist"), pinned: true };
    state = openPane(state, "vr", specialist, TIME.newer);
    state = updatePaneDraft(state, "vr", "specialist", "unsent specialist", TIME.newer);

    state = closePane(state, "vr", "specialist", "user", TIME.newest);
    expect(requireWorkstream(state, "vr").panes.some((pane) => pane.id === "specialist")).toBe(false);

    state = undoLayout(state, "vr", TIME.newest);
    expect(requireWorkstream(state, "vr").panes.some((pane) => pane.id === "specialist")).toBe(true);
    expect(requireWorkstream(state, "vr").activePaneId).toBe("specialist");
    expect(requireWorkstream(state, "vr").panes[1].draft).toBe("unsent specialist");
  });

  it("undoing focus does not roll back edits made after the focus change", () => {
    const workstream = createWorkstream("vr", "vr", "VR", TIME.old);
    let state = stateWith(workstream);
    state = openPane(state, "vr", createSpecialistPane("specialist", "vr", "Specialist"), TIME.newer);
    state = focusPane(state, "vr", "vr:orchestrator", TIME.newer);
    state = updatePaneDraft(state, "vr", "specialist", "typed after focus", TIME.newest);

    state = undoLayout(state, "vr", TIME.newest);

    expect(requireWorkstream(state, "vr").activePaneId).toBe("specialist");
    expect(requireWorkstream(state, "vr").panes[1].draft).toBe("typed after focus");
  });
});
