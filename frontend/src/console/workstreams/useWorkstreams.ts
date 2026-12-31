import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Dispatch } from "react";

import type { BoundInvestigation } from "../contract";
import { useAuth } from "../../api/auth";
import * as model from "./model";
import type {
  Workstream,
  WorkstreamAction,
  WorkstreamPage,
  WorkstreamPageUpdate,
  WorkstreamSpecialist,
  WorkstreamState,
  WorkstreamSurfaceKind,
} from "./model";

const STORAGE_PREFIX = "aila.workstreams.v2";

export interface UseWorkstreamsOptions {
  storage?: Storage | null;
  now?: () => string;
  createId?: () => string;
}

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
  closeWorkstream: (workstreamId: string) => void;
  renameWorkstream: (workstreamId: string, title: string) => void;
  updateSession: (workstreamId: string, sessionId: string | null, title?: string) => void;
  updateBound: (workstreamId: string, bound: BoundInvestigation | null) => void;
  updateDraft: (workstreamId: string, draft: string, expectedDraft?: string) => void;
  focusSurface: (workstreamId: string, surface: WorkstreamSurfaceKind) => void;
  openPage: (workstreamId: string, page: WorkstreamPage) => void;
  updatePage: (workstreamId: string, changes: WorkstreamPageUpdate) => void;
  openSpecialist: (workstreamId: string, specialist: WorkstreamSpecialist) => void;
  updateSpecialistDraft: (workstreamId: string, draft: string, expectedDraft?: string) => void;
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

function isBound(value: unknown): value is BoundInvestigation | null {
  return value === null || (
    typeof value === "object" && value !== null
    && "id" in value && typeof value.id === "string"
    && "title" in value && typeof value.title === "string"
  );
}

function isPage(value: unknown): value is WorkstreamPage | null {
  if (value === null) return true;
  return typeof value === "object" && value !== null
    && "id" in value && typeof value.id === "string"
    && "title" in value && typeof value.title === "string"
    && "moduleId" in value && typeof value.moduleId === "string"
    && "registryKey" in value && typeof value.registryKey === "string"
    && "section" in value && isNullableString(value.section)
    && "investigationId" in value && isNullableString(value.investigationId)
    && "windowKind" in value && (value.windowKind === "page" || value.windowKind === "overlay")
    && "fullscreen" in value && typeof value.fullscreen === "boolean";
}

function isSpecialist(value: unknown): value is WorkstreamSpecialist | null {
  if (value === null) return true;
  return typeof value === "object" && value !== null
    && "title" in value && typeof value.title === "string"
    && "moduleId" in value && (value.moduleId === "vr" || value.moduleId === "malware")
    && "investigationId" in value && typeof value.investigationId === "string"
    && "branchId" in value && typeof value.branchId === "string"
    && "draft" in value && typeof value.draft === "string";
}

function isWorkstream(value: unknown): value is Workstream {
  return typeof value === "object" && value !== null
    && "id" in value && typeof value.id === "string"
    && "moduleId" in value && typeof value.moduleId === "string"
    && "title" in value && typeof value.title === "string"
    && "sessionId" in value && isNullableString(value.sessionId)
    && "bound" in value && isBound(value.bound)
    && "draft" in value && typeof value.draft === "string"
    && "activeSurface" in value
    && (value.activeSurface === "chat" || value.activeSurface === "page" || value.activeSurface === "specialist")
    && "page" in value && isPage(value.page)
    && "specialist" in value && isSpecialist(value.specialist)
    && "createdAt" in value && typeof value.createdAt === "string"
    && "updatedAt" in value && typeof value.updatedAt === "string"
    && (value.activeSurface !== "page" || value.page !== null)
    && (value.activeSurface !== "specialist" || value.specialist !== null);
}

function isWorkstreamState(value: unknown): value is WorkstreamState {
  if (
    typeof value !== "object" || value === null
    || !("schemaVersion" in value) || value.schemaVersion !== 2
    || !("workstreams" in value) || !Array.isArray(value.workstreams)
    || !value.workstreams.every(isWorkstream)
    || !("activeWorkstreamId" in value) || !isNullableString(value.activeWorkstreamId)
  ) return false;
  const ids = new Set(value.workstreams.map((workstream) => workstream.id));
  return ids.size === value.workstreams.length
    && (value.activeWorkstreamId === null || ids.has(value.activeWorkstreamId));
}

export function sanitizeWorkstreamState(state: WorkstreamState): WorkstreamState {
  return {
    ...state,
    workstreams: state.workstreams.map((workstream) => ({
      ...workstream,
      title: workstream.moduleId,
      sessionId: null,
      bound: null,
      draft: "",
      activeSurface: workstream.activeSurface === "specialist" ? "chat" : workstream.activeSurface,
      page: workstream.page ? {
        ...workstream.page,
        title: workstream.page.moduleId,
        investigationId: null,
      } : null,
      specialist: null,
    })),
  };
}

export function parseWorkstreamState(serialized: string): WorkstreamState | null {
  try {
    const value: unknown = JSON.parse(serialized);
    return isWorkstreamState(value) ? sanitizeWorkstreamState(value) : null;
  } catch {
    return null;
  }
}

export function serializeWorkstreamState(state: WorkstreamState): string {
  return JSON.stringify(sanitizeWorkstreamState(state));
}

export function purgeWorkstreamStorage(storage: Storage | null = browserStorage()): void {
  if (!storage) return;
  try {
    const keys: string[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key?.startsWith(`${STORAGE_PREFIX}:`)) keys.push(key);
    }
    for (const key of keys) storage.removeItem(key);
  } catch {
    // Storage denial already leaves this hook memory-only.
  }
}

export function loadWorkstreamState(
  userId: string,
  storage: Storage | null = browserStorage(),
): WorkstreamState {
  if (!storage) return model.createEmptyWorkstreamState();
  try {
    const serialized = storage.getItem(workstreamStorageKey(userId));
    return serialized ? parseWorkstreamState(serialized) ?? model.createEmptyWorkstreamState() : model.createEmptyWorkstreamState();
  } catch {
    return model.createEmptyWorkstreamState();
  }
}

/** Per-user durable state with no shared key during an in-place account switch. */
export function useWorkstreams(userId: string, options: UseWorkstreamsOptions = {}): UseWorkstreamsResult {
  const storage = options.storage === undefined ? browserStorage() : options.storage;
  const now = options.now ?? isoNow;
  const createId = options.createId ?? localId;
  const [stateUserId, setStateUserId] = useState(userId);
  const [state, setState] = useState<WorkstreamState>(() => loadWorkstreamState(userId, storage));
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => useAuth.subscribe((next, previous) => {
    const signedOut = next.status === "anon" && previous.status !== "anon";
    const accountChanged = previous.user?.id !== undefined && next.user?.id !== previous.user.id;
    if (signedOut || accountChanged) purgeWorkstreamStorage(storage);
  }), [storage]);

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
  const closeWorkstream = useCallback((workstreamId: string) => {
    dispatch({ type: "workstream/close", workstreamId });
  }, [dispatch]);
  const renameWorkstream = useCallback((workstreamId: string, title: string) => {
    dispatch({ type: "workstream/rename", workstreamId, title, now: now() });
  }, [dispatch, now]);
  const updateSession = useCallback((workstreamId: string, sessionId: string | null, title?: string) => {
    dispatch({ type: "workstream/session", workstreamId, sessionId, title, now: now() });
  }, [dispatch, now]);
  const updateBound = useCallback((workstreamId: string, bound: BoundInvestigation | null) => {
    dispatch({ type: "workstream/bound", workstreamId, bound, now: now() });
  }, [dispatch, now]);
  const updateDraft = useCallback((workstreamId: string, draft: string, expectedDraft?: string) => {
    dispatch({ type: "workstream/draft", workstreamId, draft, expectedDraft, now: now() });
  }, [dispatch, now]);
  const focusSurface = useCallback((workstreamId: string, surface: WorkstreamSurfaceKind) => {
    dispatch({ type: "workstream/surface", workstreamId, surface, now: now() });
  }, [dispatch, now]);
  const openPage = useCallback((workstreamId: string, page: WorkstreamPage) => {
    dispatch({ type: "workstream/page", workstreamId, page, now: now() });
  }, [dispatch, now]);
  const updatePage = useCallback((workstreamId: string, changes: WorkstreamPageUpdate) => {
    dispatch({ type: "workstream/updatePage", workstreamId, changes, now: now() });
  }, [dispatch, now]);
  const openSpecialist = useCallback((workstreamId: string, specialist: WorkstreamSpecialist) => {
    dispatch({ type: "workstream/specialist", workstreamId, specialist, now: now() });
  }, [dispatch, now]);
  const updateSpecialistDraft = useCallback((workstreamId: string, draft: string, expectedDraft?: string) => {
    dispatch({ type: "workstream/specialistDraft", workstreamId, draft, expectedDraft, now: now() });
  }, [dispatch, now]);
  const getWorkstream = useCallback((workstreamId: string) => model.getWorkstream(stateRef.current, workstreamId), []);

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
    renameWorkstream,
    updateSession,
    updateBound,
    updateDraft,
    focusSurface,
    openPage,
    updatePage,
    openSpecialist,
    updateSpecialistDraft,
  }), [
    state,
    getWorkstream,
    dispatch,
    createNewWorkstream,
    selectModule,
    selectWorkstream,
    closeWorkstream,
    renameWorkstream,
    updateSession,
    updateBound,
    updateDraft,
    focusSurface,
    openPage,
    updatePage,
    openSpecialist,
    updateSpecialistDraft,
  ]);
}
