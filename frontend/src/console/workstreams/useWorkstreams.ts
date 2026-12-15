import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Dispatch } from "react";

import type { BoundInvestigation } from "../contract";
import type { LayoutAction } from "../../api/sessions";
import { applyLayoutActions as reduceLayoutActions } from "./applyLayoutActions";
import type { LayoutActionApplication, LayoutActionCloseGuard } from "./applyLayoutActions";
import * as model from "./model";
import type {
  Workstream,
  WorkstreamAction,
  WorkstreamActor,
  WorkstreamPane,
  WorkstreamPaneUpdate,
  WorkstreamState,
} from "./model";

const STORAGE_PREFIX = "aila.workstreams.v1";

export interface UseWorkstreamsOptions {
  storage?: Storage | null;
  now?: () => string;
  createId?: () => string;
}

export type WorkstreamPaneInput = Omit<WorkstreamPane, "id"> & { id?: string };

export interface UseWorkstreamsResult {
  state: WorkstreamState;
  workstreams: Workstream[];
  activeWorkstream: Workstream | null;
  activeWorkstreamId: string | null;
  getWorkstream: (workstreamId: string) => Workstream | null;
  dispatch: Dispatch<WorkstreamAction>;
  createNewWorkstream: (moduleId: string, title?: string) => Workstream;
  selectModule: (moduleId: string, title?: string) => Workstream;
  selectWorkstream: (workstreamId: string) => void;
  closeWorkstream: (workstreamId: string, actor?: WorkstreamActor) => void;
  updateSession: (workstreamId: string, sessionId: string | null, title?: string) => void;
  updateBound: (workstreamId: string, bound: BoundInvestigation | null) => void;
  updateDraft: (workstreamId: string, draft: string, expectedDraft?: string) => void;
  updatePaneSession: (
    workstreamId: string,
    paneId: string,
    sessionId: string | null,
    branchId?: string | null,
  ) => void;
  updatePaneDraft: (
    workstreamId: string,
    paneId: string,
    draft: string,
    expectedDraft?: string,
  ) => void;
  updatePane: (workstreamId: string, paneId: string, changes: WorkstreamPaneUpdate) => void;
  openPane: (workstreamId: string, pane: WorkstreamPaneInput, focus?: boolean) => WorkstreamPane;
  splitPane: (workstreamId: string, sourcePaneId: string, pane: WorkstreamPaneInput, focus?: boolean) => WorkstreamPane;
  focusPane: (workstreamId: string, paneId: string) => void;
  reorderPanes: (workstreamId: string, paneIds: string[]) => void;
  closePane: (workstreamId: string, paneId: string, actor?: WorkstreamActor) => void;
  undoLayout: (workstreamId: string) => void;
  undoAgentLayout: (workstreamId: string, transactionId: string) => boolean;
  applyLayoutActions: (
    workstreamId: string,
    actions: LayoutAction[],
    resolvePage: (registryKey: string) => unknown,
    closeGuard?: LayoutActionCloseGuard,
  ) => LayoutActionApplication;
}

function browserStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function isoNow(): string {
  return new Date().toISOString();
}

let fallbackId = 0;
function localId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return uuid;
  fallbackId += 1;
  return `${Date.now().toString(36)}-${fallbackId.toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function workstreamStorageKey(userId: string): string {
  return `${STORAGE_PREFIX}:${encodeURIComponent(userId)}`;
}

function isNullableString(value: unknown): value is string | null {
  return typeof value === "string" || value === null;
}

function isOptionalNullableString(value: unknown): value is string | null | undefined {
  return value === undefined || isNullableString(value);
}

function isBoundInvestigation(value: unknown): value is BoundInvestigation | null {
  return value === null || (
    typeof value === "object" && value !== null
    && "id" in value && typeof value.id === "string"
    && "title" in value && typeof value.title === "string"
  );
}

function isWorkstreamPane(value: unknown): value is WorkstreamPane {
  return typeof value === "object" && value !== null
    && "id" in value && typeof value.id === "string"
    && "kind" in value && (value.kind === "orchestrator" || value.kind === "specialist" || value.kind === "page")
    && "title" in value && typeof value.title === "string"
    && "moduleId" in value && typeof value.moduleId === "string"
    && (!("sessionId" in value) || isOptionalNullableString(value.sessionId))
    && (!("branchId" in value) || isOptionalNullableString(value.branchId))
    && (!("registryKey" in value) || isOptionalNullableString(value.registryKey))
    && (!("section" in value) || isOptionalNullableString(value.section))
    && (!("investigationId" in value) || isOptionalNullableString(value.investigationId))
    && (!("windowKind" in value) || value.windowKind === undefined || value.windowKind === "page" || value.windowKind === "overlay")
    && (!("minimized" in value) || value.minimized === undefined || typeof value.minimized === "boolean")
    && (!("fullscreen" in value) || value.fullscreen === undefined || typeof value.fullscreen === "boolean")
    && "pinned" in value && typeof value.pinned === "boolean"
    && (!("draft" in value) || value.draft === undefined || typeof value.draft === "string");
}

function isWorkstream(value: unknown): value is Workstream {
  if (typeof value !== "object" || value === null) return false;
  if (
    !("id" in value) || typeof value.id !== "string"
    || !("moduleId" in value) || typeof value.moduleId !== "string"
    || !("title" in value) || typeof value.title !== "string"
    || !("sessionId" in value) || !isNullableString(value.sessionId)
    || !("bound" in value) || !isBoundInvestigation(value.bound)
    || !("draft" in value) || typeof value.draft !== "string"
    || !("createdAt" in value) || typeof value.createdAt !== "string"
    || !("updatedAt" in value) || typeof value.updatedAt !== "string"
    || !("activePaneId" in value) || !isNullableString(value.activePaneId)
    || !("panes" in value) || !Array.isArray(value.panes)
    || !value.panes.every(isWorkstreamPane)
  ) return false;
  const activePaneId = value.activePaneId;
  return activePaneId === null || value.panes.some((pane) => pane.id === activePaneId);
}

function isLayoutSnapshot(value: unknown): value is model.WorkstreamLayoutSnapshot {
  if (
    typeof value !== "object" || value === null
    || !("panes" in value) || !Array.isArray(value.panes)
    || !("activePaneId" in value) || !isNullableString(value.activePaneId)
    || ("agentTransactionId" in value && value.agentTransactionId !== undefined
      && typeof value.agentTransactionId !== "string")
    || !value.panes.every(isWorkstreamPane)
  ) return false;
  const activePaneId = value.activePaneId;
  return activePaneId === null || value.panes.some((pane) => pane.id === activePaneId);
}

function isWorkstreamState(value: unknown): value is WorkstreamState {
  if (typeof value !== "object" || value === null) return false;
  if (
    !("schemaVersion" in value) || value.schemaVersion !== 1
    || !("workstreams" in value) || !Array.isArray(value.workstreams)
    || !value.workstreams.every(isWorkstream)
    || !("activeWorkstreamId" in value) || !isNullableString(value.activeWorkstreamId)
    || !("layoutHistory" in value) || typeof value.layoutHistory !== "object"
    || value.layoutHistory === null || Array.isArray(value.layoutHistory)
  ) return false;
  const activeWorkstreamId = value.activeWorkstreamId;
  if (
    activeWorkstreamId !== null
    && !value.workstreams.some((workstream) => workstream.id === activeWorkstreamId)
  ) return false;
  for (const history of Object.values(value.layoutHistory)) {
    if (!Array.isArray(history) || !history.every(isLayoutSnapshot)) return false;
  }
  return true;
}

export function parseWorkstreamState(serialized: string): WorkstreamState | null {
  try {
    const value: unknown = JSON.parse(serialized);
    return isWorkstreamState(value) ? value : null;
  } catch {
    return null;
  }
}

export function serializeWorkstreamState(state: WorkstreamState): string {
  const serialized = JSON.stringify(state);
  if (serialized === undefined) throw new TypeError("Workstream state must be JSON serializable");
  return serialized;
}

export function loadWorkstreamState(
  userId: string,
  storage: Storage | null = browserStorage(),
): WorkstreamState {
  if (!storage) return model.createEmptyWorkstreamState();
  try {
    const serialized = storage.getItem(workstreamStorageKey(userId));
    if (!serialized) return model.createEmptyWorkstreamState();
    return parseWorkstreamState(serialized) ?? model.createEmptyWorkstreamState();
  } catch {
    return model.createEmptyWorkstreamState();
  }
}

/** Per-user durable state. The conditional render-phase reset follows React's
 * derived-state pattern, so one user can never be persisted under another's key. */
export function useWorkstreams(
  userId: string,
  options: UseWorkstreamsOptions = {},
): UseWorkstreamsResult {
  const storage = options.storage === undefined ? browserStorage() : options.storage;
  const now = options.now ?? isoNow;
  const createId = options.createId ?? localId;
  const [stateUserId, setStateUserId] = useState(userId);
  const [state, setState] = useState<WorkstreamState>(() => loadWorkstreamState(userId, storage));
  const stateRef = useRef(state);
  stateRef.current = state;

  if (stateUserId !== userId) {
    const restored = loadWorkstreamState(userId, storage);
    stateRef.current = restored;
    setStateUserId(userId);
    setState(restored);
  }

  useEffect(() => {
    if (!storage || stateUserId !== userId) return;
    try {
      storage.setItem(workstreamStorageKey(userId), serializeWorkstreamState(state));
    } catch (error) {
      console.warn("Unable to persist workstream state", error);
    }
  }, [state, stateUserId, storage, userId]);

  const dispatch = useCallback<Dispatch<WorkstreamAction>>((action) => {
    const next = model.workstreamReducer(stateRef.current, action);
    stateRef.current = next;
    setState(next);
  }, []);

  const createNewWorkstream = useCallback((moduleId: string, title = moduleId): Workstream => {
    const workstream = model.createWorkstream(createId(), moduleId, title, now());
    dispatch({ type: "workstream/add", workstream });
    return workstream;
  }, [createId, dispatch, now]);

  const selectModule = useCallback((moduleId: string, title = moduleId): Workstream => {
    const latest = model.latestModuleWorkstream(stateRef.current, moduleId);
    if (latest) {
      dispatch({ type: "workstream/selectLatest", moduleId });
      return latest;
    }
    return createNewWorkstream(moduleId, title);
  }, [createNewWorkstream, dispatch]);

  const selectWorkstream = useCallback((workstreamId: string) => {
    dispatch({ type: "workstream/select", workstreamId });
  }, [dispatch]);

  const closeWorkstream = useCallback((workstreamId: string, actor: WorkstreamActor = "user") => {
    dispatch({ type: "workstream/close", workstreamId, actor });
  }, [dispatch]);

  const updateSession = useCallback((workstreamId: string, sessionId: string | null, title?: string) => {
    dispatch({ type: "workstream/session", workstreamId, sessionId, title, now: now() });
  }, [dispatch, now]);

  const updateBound = useCallback((workstreamId: string, bound: BoundInvestigation | null) => {
    dispatch({ type: "workstream/bound", workstreamId, bound, now: now() });
  }, [dispatch, now]);

  const updateDraft = useCallback((workstreamId: string, draft: string, expectedDraft?: string) => {
    dispatch({ type: "workstream/draft", workstreamId, draft, expectedDraft, now: now() });
  }, [dispatch, now]);

  const updatePaneSession = useCallback((
    workstreamId: string,
    paneId: string,
    sessionId: string | null,
    branchId?: string | null,
  ) => {
    dispatch({ type: "pane/session", workstreamId, paneId, sessionId, branchId, now: now() });
  }, [dispatch, now]);

  const updatePaneDraft = useCallback((
    workstreamId: string,
    paneId: string,
    draft: string,
    expectedDraft?: string,
  ) => {
    dispatch({ type: "pane/draft", workstreamId, paneId, draft, expectedDraft, now: now() });
  }, [dispatch, now]);

  const updatePane = useCallback((
    workstreamId: string,
    paneId: string,
    changes: WorkstreamPaneUpdate,
  ) => {
    dispatch({ type: "pane/update", workstreamId, paneId, changes, now: now() });
  }, [dispatch, now]);

  const openPane = useCallback((
    workstreamId: string,
    input: WorkstreamPaneInput,
    focus = true,
  ): WorkstreamPane => {
    const pane: WorkstreamPane = { ...input, id: input.id ?? createId() };
    dispatch({ type: "pane/open", workstreamId, pane, now: now(), focus });
    return pane;
  }, [createId, dispatch, now]);

  const splitPane = useCallback((
    workstreamId: string,
    sourcePaneId: string,
    input: WorkstreamPaneInput,
    focus = true,
  ): WorkstreamPane => {
    const pane: WorkstreamPane = { ...input, id: input.id ?? createId() };
    dispatch({ type: "pane/split", workstreamId, sourcePaneId, pane, now: now(), focus });
    return pane;
  }, [createId, dispatch, now]);

  const focusPane = useCallback((workstreamId: string, paneId: string) => {
    dispatch({ type: "pane/focus", workstreamId, paneId, now: now() });
  }, [dispatch, now]);

  const reorderPanes = useCallback((workstreamId: string, paneIds: string[]) => {
    dispatch({ type: "pane/reorder", workstreamId, paneIds, now: now() });
  }, [dispatch, now]);

  const closePane = useCallback((
    workstreamId: string,
    paneId: string,
    actor: WorkstreamActor = "user",
  ) => {
    dispatch({ type: "pane/close", workstreamId, paneId, actor, now: now() });
  }, [dispatch, now]);

  const undoLayout = useCallback((workstreamId: string) => {
    dispatch({ type: "layout/undo", workstreamId, now: now() });
  }, [dispatch, now]);

  const undoAgentLayout = useCallback((workstreamId: string, transactionId: string): boolean => {
    const before = stateRef.current;
    const next = model.workstreamReducer(before, {
      type: "layout/undoAgent",
      workstreamId,
      transactionId,
      now: now(),
    });
    if (next === before) return false;
    stateRef.current = next;
    setState(next);
    return true;
  }, [now]);

  const applyLayoutActions = useCallback((
    workstreamId: string,
    actions: LayoutAction[],
    resolvePage: (registryKey: string) => unknown,
    closeGuard?: LayoutActionCloseGuard,
  ): LayoutActionApplication => {
    const result = reduceLayoutActions(stateRef.current, workstreamId, actions, {
      resolvePage,
      now,
      createId,
      closeGuard,
    });
    stateRef.current = result.state;
    setState(result.state);
    return result;
  }, [createId, now]);

  const getWorkstream = useCallback((workstreamId: string): Workstream | null => (
    model.getWorkstream(stateRef.current, workstreamId)
  ), []);

  return useMemo(() => ({
    state,
    workstreams: state.workstreams,
    activeWorkstream: model.getActiveWorkstream(state),
    activeWorkstreamId: state.activeWorkstreamId,
    getWorkstream,
    dispatch,
    createNewWorkstream,
    selectModule,
    selectWorkstream,
    closeWorkstream,
    updateSession,
    updateBound,
    updateDraft,
    updatePaneSession,
    updatePaneDraft,
    updatePane,
    openPane,
    splitPane,
    focusPane,
    reorderPanes,
    closePane,
    undoLayout,
    undoAgentLayout,
    applyLayoutActions,
  }), [
    state,
    getWorkstream,
    dispatch,
    createNewWorkstream,
    selectModule,
    selectWorkstream,
    closeWorkstream,
    updateSession,
    updateBound,
    updateDraft,
    updatePaneSession,
    updatePaneDraft,
    updatePane,
    openPane,
    splitPane,
    focusPane,
    reorderPanes,
    closePane,
    undoLayout,
    undoAgentLayout,
    applyLayoutActions,
  ]);
}
