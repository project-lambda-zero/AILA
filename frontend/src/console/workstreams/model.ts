import type { BoundInvestigation } from "../contract";

export type WorkstreamPaneKind = "orchestrator" | "specialist" | "page";
export type WorkstreamActor = "user" | "agent";
export type WorkstreamCloseBlockReason = "pinned" | "unsaved-draft";

export interface WorkstreamPane {
  id: string;
  kind: WorkstreamPaneKind;
  title: string;
  moduleId: string;
  sessionId?: string | null;
  branchId?: string | null;
  registryKey?: string | null;
  section?: string | null;
  investigationId?: string | null;
  /** Page chrome is persisted with the pane so reloads and tab switches keep
   * the same window identity and layout. Intake uses the existing overlay
   * modal behavior without introducing a second pane kind. */
  windowKind?: "page" | "overlay";
  minimized?: boolean;
  fullscreen?: boolean;
  pinned: boolean;
  /** Specialist composer drafts are independent of the orchestrator draft. */
  draft?: string;
}

export interface Workstream {
  id: string;
  moduleId: string;
  title: string;
  sessionId: string | null;
  bound: BoundInvestigation | null;
  draft: string;
  createdAt: string;
  updatedAt: string;
  panes: WorkstreamPane[];
  activePaneId: string | null;
}

export interface WorkstreamLayoutSnapshot {
  panes: WorkstreamPane[];
  activePaneId: string | null;
  agentTransactionId?: string;
}

export interface WorkstreamState {
  schemaVersion: 1;
  workstreams: Workstream[];
  activeWorkstreamId: string | null;
  layoutHistory: Record<string, WorkstreamLayoutSnapshot[]>;
}

export type WorkstreamPaneUpdate = Partial<Pick<
  WorkstreamPane,
  | "title"
  | "registryKey"
  | "section"
  | "investigationId"
  | "windowKind"
  | "minimized"
  | "fullscreen"
  | "pinned"
>>;

export type WorkstreamAction =
  | { type: "workstream/add"; workstream: Workstream }
  | { type: "workstream/select"; workstreamId: string }
  | { type: "workstream/selectLatest"; moduleId: string }
  | { type: "workstream/close"; workstreamId: string; actor: WorkstreamActor }
  | {
      type: "workstream/session";
      workstreamId: string;
      sessionId: string | null;
      title?: string;
      now: string;
    }
  | { type: "workstream/bound"; workstreamId: string; bound: BoundInvestigation | null; now: string }
  | {
      type: "workstream/draft";
      workstreamId: string;
      draft: string;
      expectedDraft?: string;
      now: string;
    }
  | {
      type: "pane/session";
      workstreamId: string;
      paneId: string;
      sessionId: string | null;
      branchId?: string | null;
      now: string;
    }
  | {
      type: "pane/draft";
      workstreamId: string;
      paneId: string;
      draft: string;
      expectedDraft?: string;
      now: string;
    }
  | {
      type: "pane/update";
      workstreamId: string;
      paneId: string;
      changes: WorkstreamPaneUpdate;
      now: string;
    }
  | { type: "pane/open"; workstreamId: string; pane: WorkstreamPane; now: string; focus?: boolean }
  | { type: "pane/split"; workstreamId: string; sourcePaneId: string; pane: WorkstreamPane; now: string; focus?: boolean }
  | { type: "pane/focus"; workstreamId: string; paneId: string; now: string }
  | { type: "pane/reorder"; workstreamId: string; paneIds: string[]; now: string }
  | { type: "pane/close"; workstreamId: string; paneId: string; actor: WorkstreamActor; now: string }
  | { type: "layout/undo"; workstreamId: string; now: string }
  | { type: "layout/undoAgent"; workstreamId: string; transactionId: string; now: string };

const MAX_LAYOUT_HISTORY = 50;

export function createEmptyWorkstreamState(): WorkstreamState {
  return {
    schemaVersion: 1,
    workstreams: [],
    activeWorkstreamId: null,
    layoutHistory: {},
  };
}

/** Creates only the explicit objective requested by the caller. IDs and time
 * are inputs so the reducer and persistence tests remain deterministic. */
export function createWorkstream(
  id: string,
  moduleId: string,
  title: string,
  now: string,
): Workstream {
  const orchestratorId = `${id}:orchestrator`;
  return {
    id,
    moduleId,
    title: title.trim() || moduleId,
    sessionId: null,
    bound: null,
    draft: "",
    createdAt: now,
    updatedAt: now,
    panes: [
      {
        id: orchestratorId,
        kind: "orchestrator",
        title: "Orchestrator",
        moduleId,
        sessionId: null,
        branchId: null,
        registryKey: null,
        section: null,
        investigationId: null,
        pinned: false,
      },
    ],
    activePaneId: orchestratorId,
  };
}

export function createSpecialistPane(
  id: string,
  moduleId: string,
  title: string,
  sessionId: string | null = null,
  branchId: string | null = null,
): WorkstreamPane {
  return {
    id,
    kind: "specialist",
    title,
    moduleId,
    sessionId,
    branchId,
    registryKey: null,
    section: null,
    investigationId: null,
    pinned: false,
    draft: "",
  };
}

export function getWorkstream(state: WorkstreamState, workstreamId: string): Workstream | null {
  return state.workstreams.find((workstream) => workstream.id === workstreamId) ?? null;
}

export function getActiveWorkstream(state: WorkstreamState): Workstream | null {
  return state.activeWorkstreamId === null
    ? null
    : getWorkstream(state, state.activeWorkstreamId);
}

function replaceWorkstream(state: WorkstreamState, nextWorkstream: Workstream): WorkstreamState {
  return {
    ...state,
    workstreams: state.workstreams.map((workstream) =>
      workstream.id === nextWorkstream.id ? nextWorkstream : workstream,
    ),
  };
}

function touchWorkstream(workstream: Workstream, now: string): Workstream {
  return { ...workstream, updatedAt: now };
}

function normalizePane(pane: WorkstreamPane): WorkstreamPane {
  return pane.kind === "specialist" ? { ...pane, draft: pane.draft ?? "" } : { ...pane };
}

function commitLayout(
  state: WorkstreamState,
  workstream: Workstream,
  panes: WorkstreamPane[],
  activePaneId: string | null,
  now: string,
): WorkstreamState {
  const snapshot: WorkstreamLayoutSnapshot = {
    panes: [...workstream.panes],
    activePaneId: workstream.activePaneId,
  };
  const history = [...(state.layoutHistory[workstream.id] ?? []), snapshot].slice(-MAX_LAYOUT_HISTORY);
  const next = replaceWorkstream(state, {
    ...touchWorkstream(workstream, now),
    panes,
    activePaneId,
  });
  return {
    ...next,
    layoutHistory: { ...state.layoutHistory, [workstream.id]: history },
  };
}

export function addExplicitWorkstream(state: WorkstreamState, workstream: Workstream): WorkstreamState {
  if (getWorkstream(state, workstream.id)) return state;
  return {
    ...state,
    workstreams: [...state.workstreams, workstream],
    activeWorkstreamId: workstream.id,
    layoutHistory: { ...state.layoutHistory, [workstream.id]: [] },
  };
}

export function selectWorkstream(state: WorkstreamState, workstreamId: string): WorkstreamState {
  if (!getWorkstream(state, workstreamId) || state.activeWorkstreamId === workstreamId) return state;
  return { ...state, activeWorkstreamId: workstreamId };
}

function isMoreRecent(candidate: Workstream, current: Workstream): boolean {
  const updated = candidate.updatedAt.localeCompare(current.updatedAt);
  if (updated !== 0) return updated > 0;
  const created = candidate.createdAt.localeCompare(current.createdAt);
  if (created !== 0) return created > 0;
  return candidate.id.localeCompare(current.id) > 0;
}

export function latestModuleWorkstream(state: WorkstreamState, moduleId: string): Workstream | null {
  let latest: Workstream | null = null;
  for (const workstream of state.workstreams) {
    if (workstream.moduleId !== moduleId) continue;
    if (latest === null || isMoreRecent(workstream, latest)) latest = workstream;
  }
  return latest;
}

/** Selecting a module never creates history by itself and never changes the
 * selected workstream's recency timestamp. */
export function selectLatestModuleWorkstream(state: WorkstreamState, moduleId: string): WorkstreamState {
  const latest = latestModuleWorkstream(state, moduleId);
  return latest ? selectWorkstream(state, latest.id) : state;
}

export function updateWorkstreamSession(
  state: WorkstreamState,
  workstreamId: string,
  sessionId: string | null,
  now: string,
  title?: string,
): WorkstreamState {
  const workstream = getWorkstream(state, workstreamId);
  if (!workstream) return state;
  const orchestratorChanged = workstream.panes.some(
    (pane) => pane.kind === "orchestrator" && pane.sessionId !== sessionId,
  );
  const objectiveTitle = title?.trim();
  const titleChanged = objectiveTitle !== undefined && objectiveTitle.length > 0
    && objectiveTitle !== workstream.title;
  if (workstream.sessionId === sessionId && !orchestratorChanged && !titleChanged) return state;
  return replaceWorkstream(state, {
    ...touchWorkstream(workstream, now),
    title: titleChanged ? objectiveTitle : workstream.title,
    sessionId,
    panes: workstream.panes.map((pane) =>
      pane.kind === "orchestrator" ? { ...pane, sessionId } : pane,
    ),
  });
}

export function updatePaneSession(
  state: WorkstreamState,
  workstreamId: string,
  paneId: string,
  sessionId: string | null,
  branchId: string | null | undefined,
  now: string,
): WorkstreamState {
  const workstream = getWorkstream(state, workstreamId);
  const pane = workstream?.panes.find((candidate) => candidate.id === paneId);
  if (!workstream || !pane) return state;
  const nextBranchId = branchId === undefined ? pane.branchId : branchId;
  if (pane.sessionId === sessionId && pane.branchId === nextBranchId) return state;
  const nextPanes = workstream.panes.map((candidate) =>
    candidate.id === paneId ? { ...candidate, sessionId, branchId: nextBranchId } : candidate,
  );
  const nextWorkstream = {
    ...touchWorkstream(workstream, now),
    panes: nextPanes,
  };
  if (pane.kind === "orchestrator") nextWorkstream.sessionId = sessionId;
  return replaceWorkstream(state, nextWorkstream);
}

export function updateWorkstreamBinding(
  state: WorkstreamState,
  workstreamId: string,
  bound: BoundInvestigation | null,
  now: string,
): WorkstreamState {
  const workstream = getWorkstream(state, workstreamId);
  if (!workstream || workstream.bound === bound) return state;
  if (
    workstream.bound && bound
    && workstream.bound.id === bound.id
    && workstream.bound.title === bound.title
  ) return state;
  return replaceWorkstream(state, { ...touchWorkstream(workstream, now), bound });
}

export function updateWorkstreamDraft(
  state: WorkstreamState,
  workstreamId: string,
  draft: string,
  now: string,
  expectedDraft?: string,
): WorkstreamState {
  const workstream = getWorkstream(state, workstreamId);
  if (
    !workstream
    || (expectedDraft !== undefined && workstream.draft !== expectedDraft)
    || workstream.draft === draft
  ) return state;
  return replaceWorkstream(state, { ...touchWorkstream(workstream, now), draft });
}

export function updatePaneDraft(
  state: WorkstreamState,
  workstreamId: string,
  paneId: string,
  draft: string,
  now: string,
  expectedDraft?: string,
): WorkstreamState {
  const workstream = getWorkstream(state, workstreamId);
  const pane = workstream?.panes.find((candidate) => candidate.id === paneId);
  if (
    !workstream
    || !pane
    || pane.kind !== "specialist"
    || (expectedDraft !== undefined && (pane.draft ?? "") !== expectedDraft)
    || pane.draft === draft
  ) return state;
  return replaceWorkstream(state, {
    ...touchWorkstream(workstream, now),
    panes: workstream.panes.map((candidate) =>
      candidate.id === paneId ? { ...candidate, draft } : candidate,
    ),
  });
}

export function updatePane(
  state: WorkstreamState,
  workstreamId: string,
  paneId: string,
  changes: WorkstreamPaneUpdate,
  now: string,
): WorkstreamState {
  const workstream = getWorkstream(state, workstreamId);
  const pane = workstream?.panes.find((candidate) => candidate.id === paneId);
  if (!workstream || !pane) return state;
  const keys = Object.keys(changes) as Array<keyof WorkstreamPaneUpdate>;
  if (!keys.some((key) => changes[key] !== pane[key])) return state;
  return replaceWorkstream(state, {
    ...touchWorkstream(workstream, now),
    panes: workstream.panes.map((candidate) =>
      candidate.id === paneId ? { ...candidate, ...changes } : candidate,
    ),
  });
}

export function openPane(
  state: WorkstreamState,
  workstreamId: string,
  pane: WorkstreamPane,
  now: string,
  shouldFocus = true,
): WorkstreamState {
  const workstream = getWorkstream(state, workstreamId);
  if (!workstream || workstream.panes.some((candidate) => candidate.id === pane.id)) return state;
  return commitLayout(
    state,
    workstream,
    [...workstream.panes, normalizePane(pane)],
    shouldFocus ? pane.id : workstream.activePaneId,
    now,
  );
}

export function splitPane(
  state: WorkstreamState,
  workstreamId: string,
  sourcePaneId: string,
  pane: WorkstreamPane,
  now: string,
  shouldFocus = true,
): WorkstreamState {
  const workstream = getWorkstream(state, workstreamId);
  if (!workstream || workstream.panes.some((candidate) => candidate.id === pane.id)) return state;
  const sourceIndex = workstream.panes.findIndex((candidate) => candidate.id === sourcePaneId);
  if (sourceIndex < 0) return state;
  const panes = [...workstream.panes];
  panes.splice(sourceIndex + 1, 0, normalizePane(pane));
  return commitLayout(state, workstream, panes, shouldFocus ? pane.id : workstream.activePaneId, now);
}

export function focusPane(
  state: WorkstreamState,
  workstreamId: string,
  paneId: string,
  now: string,
): WorkstreamState {
  const workstream = getWorkstream(state, workstreamId);
  if (!workstream || workstream.activePaneId === paneId) return state;
  if (!workstream.panes.some((pane) => pane.id === paneId)) return state;
  return commitLayout(state, workstream, [...workstream.panes], paneId, now);
}

export function reorderPanes(
  state: WorkstreamState,
  workstreamId: string,
  paneIds: string[],
  now: string,
): WorkstreamState {
  const workstream = getWorkstream(state, workstreamId);
  if (!workstream || paneIds.length !== workstream.panes.length) return state;
  if (new Set(paneIds).size !== paneIds.length) return state;
  const panes: WorkstreamPane[] = [];
  for (const paneId of paneIds) {
    const pane = workstream.panes.find((candidate) => candidate.id === paneId);
    if (!pane) return state;
    panes.push(pane);
  }
  if (paneIds.every((paneId, index) => paneId === workstream.panes[index]?.id)) return state;
  return commitLayout(state, workstream, panes, workstream.activePaneId, now);
}

export function paneCloseBlockReason(
  workstream: Workstream,
  paneId: string,
): WorkstreamCloseBlockReason | null {
  const pane = workstream.panes.find((candidate) => candidate.id === paneId);
  if (!pane) return null;
  if (pane.pinned) return "pinned";
  if (pane.kind === "orchestrator" && workstream.draft.length > 0) return "unsaved-draft";
  if (pane.kind === "specialist" && (pane.draft?.length ?? 0) > 0) return "unsaved-draft";
  return null;
}

export function workstreamCloseBlockReason(
  workstream: Workstream,
): WorkstreamCloseBlockReason | null {
  if (workstream.panes.some((pane) => pane.pinned)) return "pinned";
  if (workstream.draft.length > 0) return "unsaved-draft";
  if (workstream.panes.some((pane) => (pane.draft?.length ?? 0) > 0)) return "unsaved-draft";
  return null;
}

export function closePane(
  state: WorkstreamState,
  workstreamId: string,
  paneId: string,
  actor: WorkstreamActor,
  now: string,
): WorkstreamState {
  const workstream = getWorkstream(state, workstreamId);
  if (!workstream) return state;
  const index = workstream.panes.findIndex((pane) => pane.id === paneId);
  if (index < 0) return state;
  if (actor === "agent" && paneCloseBlockReason(workstream, paneId) !== null) return state;
  const panes = workstream.panes.filter((pane) => pane.id !== paneId);
  let activePaneId = workstream.activePaneId;
  if (activePaneId === paneId) {
    const candidates = [...panes.slice(index), ...panes.slice(0, index).reverse()];
    activePaneId = candidates.find((pane) => !pane.minimized)?.id ?? candidates[0]?.id ?? null;
  }
  return commitLayout(state, workstream, panes, activePaneId, now);
}

export function closeWorkstream(
  state: WorkstreamState,
  workstreamId: string,
  actor: WorkstreamActor,
): WorkstreamState {
  const index = state.workstreams.findIndex((workstream) => workstream.id === workstreamId);
  if (index < 0) return state;
  if (actor === "agent" && workstreamCloseBlockReason(state.workstreams[index])) return state;
  const workstreams = state.workstreams.filter((workstream) => workstream.id !== workstreamId);
  let activeWorkstreamId = state.activeWorkstreamId;
  if (activeWorkstreamId === workstreamId) {
    activeWorkstreamId = workstreams[index]?.id ?? workstreams[index - 1]?.id ?? null;
  }
  const layoutHistory = { ...state.layoutHistory };
  delete layoutHistory[workstreamId];
  return { ...state, workstreams, activeWorkstreamId, layoutHistory };
}

export function undoLayout(
  state: WorkstreamState,
  workstreamId: string,
  now: string,
): WorkstreamState {
  const workstream = getWorkstream(state, workstreamId);
  const history = state.layoutHistory[workstreamId];
  if (!workstream || !history?.length) return state;
  const snapshot = history[history.length - 1];
  const currentPanes = new Map<string, WorkstreamPane>();
  for (const pane of workstream.panes) currentPanes.set(pane.id, pane);
  const restoredPanes = snapshot.panes.map((pane) => {
    const current = currentPanes.get(pane.id);
    return current
      ? { ...current, minimized: pane.minimized, fullscreen: pane.fullscreen }
      : pane;
  });
  const next = replaceWorkstream(state, {
    ...touchWorkstream(workstream, now),
    panes: restoredPanes,
    activePaneId: snapshot.activePaneId,
  });
  return {
    ...next,
    layoutHistory: { ...state.layoutHistory, [workstreamId]: history.slice(0, -1) },
  };
}

export function undoAgentLayout(
  state: WorkstreamState,
  workstreamId: string,
  transactionId: string,
  now: string,
): WorkstreamState {
  const history = state.layoutHistory[workstreamId];
  if (history?.[history.length - 1]?.agentTransactionId !== transactionId) return state;
  return undoLayout(state, workstreamId, now);
}

export function workstreamReducer(state: WorkstreamState, action: WorkstreamAction): WorkstreamState {
  switch (action.type) {
    case "workstream/add": return addExplicitWorkstream(state, action.workstream);
    case "workstream/select": return selectWorkstream(state, action.workstreamId);
    case "workstream/selectLatest": return selectLatestModuleWorkstream(state, action.moduleId);
    case "workstream/close": return closeWorkstream(state, action.workstreamId, action.actor);
    case "workstream/session": return updateWorkstreamSession(state, action.workstreamId, action.sessionId, action.now, action.title);
    case "workstream/bound": return updateWorkstreamBinding(state, action.workstreamId, action.bound, action.now);
    case "workstream/draft": return updateWorkstreamDraft(state, action.workstreamId, action.draft, action.now, action.expectedDraft);
    case "pane/session": return updatePaneSession(state, action.workstreamId, action.paneId, action.sessionId, action.branchId, action.now);
    case "pane/draft": return updatePaneDraft(state, action.workstreamId, action.paneId, action.draft, action.now, action.expectedDraft);
    case "pane/update": return updatePane(state, action.workstreamId, action.paneId, action.changes, action.now);
    case "pane/open": return openPane(state, action.workstreamId, action.pane, action.now, action.focus);
    case "pane/split": return splitPane(state, action.workstreamId, action.sourcePaneId, action.pane, action.now, action.focus);
    case "pane/focus": return focusPane(state, action.workstreamId, action.paneId, action.now);
    case "pane/reorder": return reorderPanes(state, action.workstreamId, action.paneIds, action.now);
    case "pane/close": return closePane(state, action.workstreamId, action.paneId, action.actor, action.now);
    case "layout/undo": return undoLayout(state, action.workstreamId, action.now);
    case "layout/undoAgent": return undoAgentLayout(state, action.workstreamId, action.transactionId, action.now);
    default: return state;
  }
}
