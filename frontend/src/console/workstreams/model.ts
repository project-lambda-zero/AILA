import type { BoundInvestigation } from "../contract";

export type WorkstreamSurfaceKind = "chat" | "page" | "specialist";

export interface WorkstreamPage {
  id: string;
  title: string;
  moduleId: string;
  registryKey: string;
  section: string | null;
  investigationId: string | null;
  windowKind: "page" | "overlay";
  fullscreen: boolean;
}

export interface WorkstreamSpecialist {
  title: string;
  moduleId: "vr" | "malware";
  investigationId: string;
  branchId: string;
  draft: string;
}

export interface Workstream {
  id: string;
  moduleId: string;
  title: string;
  sessionId: string | null;
  bound: BoundInvestigation | null;
  draft: string;
  /** Exactly one item is focused. The other current objects remain durable. */
  activeSurface: WorkstreamSurfaceKind;
  page: WorkstreamPage | null;
  specialist: WorkstreamSpecialist | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkstreamState {
  schemaVersion: 2;
  workstreams: Workstream[];
  activeWorkstreamId: string | null;
}

export type WorkstreamPageUpdate = Partial<Pick<
  WorkstreamPage,
  "title" | "registryKey" | "section" | "investigationId" | "windowKind" | "fullscreen"
>>;

export type WorkstreamAction =
  | { type: "workstream/add"; workstream: Workstream }
  | { type: "workstream/select"; workstreamId: string }
  | { type: "workstream/selectLatest"; moduleId: string }
  | { type: "workstream/close"; workstreamId: string }
  | { type: "workstream/rename"; workstreamId: string; title: string; now: string }
  | { type: "workstream/session"; workstreamId: string; sessionId: string | null; title?: string; now: string }
  | { type: "workstream/bound"; workstreamId: string; bound: BoundInvestigation | null; now: string }
  | { type: "workstream/draft"; workstreamId: string; draft: string; expectedDraft?: string; now: string }
  | { type: "workstream/surface"; workstreamId: string; surface: WorkstreamSurfaceKind; now: string }
  | { type: "workstream/page"; workstreamId: string; page: WorkstreamPage; now: string }
  | { type: "workstream/updatePage"; workstreamId: string; changes: WorkstreamPageUpdate; now: string }
  | { type: "workstream/specialist"; workstreamId: string; specialist: WorkstreamSpecialist; now: string }
  | {
      type: "workstream/specialistDraft";
      workstreamId: string;
      draft: string;
      expectedDraft?: string;
      now: string;
    };

export function createEmptyWorkstreamState(): WorkstreamState {
  return { schemaVersion: 2, workstreams: [], activeWorkstreamId: null };
}

export function createWorkstream(id: string, moduleId: string, title: string, now: string): Workstream {
  return {
    id,
    moduleId,
    title: title.trim() || moduleId,
    sessionId: null,
    bound: null,
    draft: "",
    activeSurface: "chat",
    page: null,
    specialist: null,
    createdAt: now,
    updatedAt: now,
  };
}

export function getWorkstream(state: WorkstreamState, workstreamId: string): Workstream | null {
  return state.workstreams.find((workstream) => workstream.id === workstreamId) ?? null;
}

export function getActiveWorkstream(state: WorkstreamState): Workstream | null {
  return state.activeWorkstreamId === null ? null : getWorkstream(state, state.activeWorkstreamId);
}

function replaceWorkstream(state: WorkstreamState, next: Workstream): WorkstreamState {
  return {
    ...state,
    workstreams: state.workstreams.map((workstream) => workstream.id === next.id ? next : workstream),
  };
}

function touch(workstream: Workstream, now: string): Workstream {
  return { ...workstream, updatedAt: now };
}

export function addExplicitWorkstream(state: WorkstreamState, workstream: Workstream): WorkstreamState {
  if (getWorkstream(state, workstream.id)) return state;
  return {
    ...state,
    workstreams: [...state.workstreams, workstream],
    activeWorkstreamId: workstream.id,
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
    if (workstream.moduleId === moduleId && (latest === null || isMoreRecent(workstream, latest))) {
      latest = workstream;
    }
  }
  return latest;
}

/** Module browsing resumes the latest objective; only explicit New adds a tab. */
export function selectLatestModuleWorkstream(state: WorkstreamState, moduleId: string): WorkstreamState {
  const latest = latestModuleWorkstream(state, moduleId);
  return latest ? selectWorkstream(state, latest.id) : state;
}

export function closeWorkstream(state: WorkstreamState, workstreamId: string): WorkstreamState {
  const index = state.workstreams.findIndex((workstream) => workstream.id === workstreamId);
  if (index < 0) return state;
  const workstreams = state.workstreams.filter((workstream) => workstream.id !== workstreamId);
  const activeWorkstreamId = state.activeWorkstreamId === workstreamId
    ? workstreams[index]?.id ?? workstreams[index - 1]?.id ?? null
    : state.activeWorkstreamId;
  return { ...state, workstreams, activeWorkstreamId };
}

export function renameWorkstream(
  state: WorkstreamState,
  workstreamId: string,
  title: string,
  now: string,
): WorkstreamState {
  const workstream = getWorkstream(state, workstreamId);
  const nextTitle = title.trim();
  if (!workstream || !nextTitle || workstream.title === nextTitle) return state;
  return replaceWorkstream(state, { ...touch(workstream, now), title: nextTitle });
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
  const nextTitle = title?.trim();
  const titleChanged = Boolean(nextTitle && nextTitle !== workstream.title);
  if (workstream.sessionId === sessionId && !titleChanged) return state;
  return replaceWorkstream(state, {
    ...touch(workstream, now),
    sessionId,
    title: titleChanged && nextTitle ? nextTitle : workstream.title,
  });
}

export function updateWorkstreamBinding(
  state: WorkstreamState,
  workstreamId: string,
  bound: BoundInvestigation | null,
  now: string,
): WorkstreamState {
  const workstream = getWorkstream(state, workstreamId);
  if (!workstream) return state;
  if (workstream.bound?.id === bound?.id && workstream.bound?.title === bound?.title) return state;
  return replaceWorkstream(state, { ...touch(workstream, now), bound });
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
    || workstream.draft === draft
    || (expectedDraft !== undefined && workstream.draft !== expectedDraft)
  ) return state;
  return replaceWorkstream(state, { ...touch(workstream, now), draft });
}

export function focusWorkstreamSurface(
  state: WorkstreamState,
  workstreamId: string,
  surface: WorkstreamSurfaceKind,
  now: string,
): WorkstreamState {
  const workstream = getWorkstream(state, workstreamId);
  if (!workstream || workstream.activeSurface === surface) return state;
  if (surface === "page" && !workstream.page) return state;
  if (surface === "specialist" && !workstream.specialist) return state;
  return replaceWorkstream(state, { ...touch(workstream, now), activeSurface: surface });
}

export function openWorkstreamPage(
  state: WorkstreamState,
  workstreamId: string,
  page: WorkstreamPage,
  now: string,
): WorkstreamState {
  const workstream = getWorkstream(state, workstreamId);
  if (!workstream) return state;
  return replaceWorkstream(state, { ...touch(workstream, now), page, activeSurface: "page" });
}

export function updateWorkstreamPage(
  state: WorkstreamState,
  workstreamId: string,
  changes: WorkstreamPageUpdate,
  now: string,
): WorkstreamState {
  const workstream = getWorkstream(state, workstreamId);
  if (!workstream?.page) return state;
  const page = workstream.page;
  const keys = Object.keys(changes) as Array<keyof WorkstreamPageUpdate>;
  if (!keys.some((key) => changes[key] !== page[key])) return state;
  return replaceWorkstream(state, {
    ...touch(workstream, now),
    page: { ...page, ...changes },
  });
}

export function openWorkstreamSpecialist(
  state: WorkstreamState,
  workstreamId: string,
  specialist: WorkstreamSpecialist,
  now: string,
): WorkstreamState {
  const workstream = getWorkstream(state, workstreamId);
  if (!workstream) return state;
  const previous = workstream.specialist;
  const draft = previous
    && previous.investigationId === specialist.investigationId
    && previous.branchId === specialist.branchId
    ? previous.draft
    : specialist.draft;
  return replaceWorkstream(state, {
    ...touch(workstream, now),
    specialist: { ...specialist, draft },
    activeSurface: "specialist",
  });
}

export function updateSpecialistDraft(
  state: WorkstreamState,
  workstreamId: string,
  draft: string,
  now: string,
  expectedDraft?: string,
): WorkstreamState {
  const workstream = getWorkstream(state, workstreamId);
  const specialist = workstream?.specialist;
  if (
    !workstream
    || !specialist
    || specialist.draft === draft
    || (expectedDraft !== undefined && specialist.draft !== expectedDraft)
  ) return state;
  return replaceWorkstream(state, {
    ...touch(workstream, now),
    specialist: { ...specialist, draft },
  });
}

export function workstreamReducer(state: WorkstreamState, action: WorkstreamAction): WorkstreamState {
  switch (action.type) {
    case "workstream/add": return addExplicitWorkstream(state, action.workstream);
    case "workstream/select": return selectWorkstream(state, action.workstreamId);
    case "workstream/selectLatest": return selectLatestModuleWorkstream(state, action.moduleId);
    case "workstream/close": return closeWorkstream(state, action.workstreamId);
    case "workstream/rename": return renameWorkstream(state, action.workstreamId, action.title, action.now);
    case "workstream/session":
      return updateWorkstreamSession(state, action.workstreamId, action.sessionId, action.now, action.title);
    case "workstream/bound":
      return updateWorkstreamBinding(state, action.workstreamId, action.bound, action.now);
    case "workstream/draft":
      return updateWorkstreamDraft(state, action.workstreamId, action.draft, action.now, action.expectedDraft);
    case "workstream/surface":
      return focusWorkstreamSurface(state, action.workstreamId, action.surface, action.now);
    case "workstream/page":
      return openWorkstreamPage(state, action.workstreamId, action.page, action.now);
    case "workstream/updatePage":
      return updateWorkstreamPage(state, action.workstreamId, action.changes, action.now);
    case "workstream/specialist":
      return openWorkstreamSpecialist(state, action.workstreamId, action.specialist, action.now);
    case "workstream/specialistDraft":
      return updateSpecialistDraft(state, action.workstreamId, action.draft, action.now, action.expectedDraft);
    default:
      return state;
  }
}
