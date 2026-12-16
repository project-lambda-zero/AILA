import { describe, expect, it } from "vitest";

import {
  addExplicitWorkstream,
  closeWorkstream,
  createEmptyWorkstreamState,
  createWorkstream,
  focusWorkstreamSurface,
  getWorkstream,
  openWorkstreamPage,
  openWorkstreamSpecialist,
  renameWorkstream,
  selectLatestModuleWorkstream,
  updateSpecialistDraft,
  updateWorkstreamDraft,
} from "./model";
import type { Workstream, WorkstreamState } from "./model";

const OLD = "2026-12-15T10:00:00.000Z";
const NEW = "2026-12-15T10:01:00.000Z";

function stateWith(...workstreams: Workstream[]): WorkstreamState {
  let state = createEmptyWorkstreamState();
  for (const workstream of workstreams) state = addExplicitWorkstream(state, workstream);
  return state;
}

describe("focused workstream model", () => {
  it("resumes the latest module objective without creating a tab", () => {
    const older = createWorkstream("vr-old", "vr", "Older", OLD);
    const latest = { ...createWorkstream("vr-new", "vr", "Latest", OLD), updatedAt: NEW };
    let state = stateWith(older, latest);
    state = selectLatestModuleWorkstream(state, "vr");
    expect(state.activeWorkstreamId).toBe("vr-new");
    expect(state.workstreams).toHaveLength(2);
    expect(getWorkstream(state, "vr-new")?.updatedAt).toBe(NEW);
  });

  it("replaces the focused page while retaining independent chat and specialist drafts", () => {
    let state = stateWith(createWorkstream("vr", "vr", "VR", OLD));
    state = updateWorkstreamDraft(state, "vr", "objective draft", NEW);
    state = openWorkstreamSpecialist(state, "vr", {
      title: "Halvar", moduleId: "vr", investigationId: "inv-1", branchId: "branch-1", draft: "",
    }, NEW);
    state = updateSpecialistDraft(state, "vr", "steer branch", NEW);
    state = openWorkstreamPage(state, "vr", {
      id: "vr:page", title: "Docs", moduleId: "platform", registryKey: "platform:docs",
      section: null, investigationId: null, windowKind: "page", fullscreen: false,
    }, NEW);
    state = openWorkstreamPage(state, "vr", {
      id: "vr:page", title: "Targets", moduleId: "vr", registryKey: "vr:targets",
      section: null, investigationId: null, windowKind: "page", fullscreen: false,
    }, NEW);

    const current = getWorkstream(state, "vr");
    expect(current?.activeSurface).toBe("page");
    expect(current?.page?.registryKey).toBe("vr:targets");
    expect(current?.draft).toBe("objective draft");
    expect(current?.specialist?.draft).toBe("steer branch");
    expect(JSON.parse(JSON.stringify(state))).toEqual(state);

    state = focusWorkstreamSurface(state, "vr", "specialist", NEW);
    expect(getWorkstream(state, "vr")?.activeSurface).toBe("specialist");
    expect(getWorkstream(state, "vr")?.page?.registryKey).toBe("vr:targets");
  });

  it("renames only a user-selected workstream and rejects a blank name", () => {
    let state = stateWith(createWorkstream("vr", "vr", "New · VR", OLD));
    expect(renameWorkstream(state, "vr", "   ", NEW)).toBe(state);
    state = renameWorkstream(state, "vr", "  Heap corruption review  ", NEW);
    expect(getWorkstream(state, "vr")).toMatchObject({
      title: "Heap corruption review",
      updatedAt: NEW,
      sessionId: null,
    });
  });

  it("closes only the explicitly selected tab and preserves the others", () => {
    let state = stateWith(
      createWorkstream("one", "vr", "One", OLD),
      createWorkstream("two", "vr", "Two", OLD),
    );
    state = closeWorkstream(state, "one");
    expect(state.workstreams.map((workstream) => workstream.id)).toEqual(["two"]);
    expect(state.activeWorkstreamId).toBe("two");
  });
});
