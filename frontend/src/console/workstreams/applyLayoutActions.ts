import type { LayoutAction } from "../../api/sessions";
import * as model from "./model";
import type { Workstream, WorkstreamPane, WorkstreamState } from "./model";

export interface LayoutActionRejection {
  id: string;
  reason: string;
}

export interface LayoutActionApplication {
  state: WorkstreamState;
  transactionId: string;
  /** Directive ids that produced a real layout change. */
  applied: string[];
  rejected: LayoutActionRejection[];
}

export type LayoutActionCloseGuard = (
  workstream: Workstream,
  pane: WorkstreamPane,
) => string | null;

export interface ApplyLayoutActionsOptions {
  resolvePage: (registryKey: string) => unknown;
  now: () => string;
  createId: () => string;
  closeGuard?: LayoutActionCloseGuard;
}

function directivePane(
  workstream: Workstream,
  action: LayoutAction,
  id: string,
  resolvePage: (registryKey: string) => unknown,
): WorkstreamPane | string {
  const spec = action.pane;
  if (!spec) return "missing pane";
  const title = spec.title.trim();
  const moduleId = spec.module_id.trim();
  if (!title || !moduleId) return "pane title and module are required";

  if (spec.kind === "page") {
    const registryKey = spec.registry_key?.trim() ?? "";
    if (!registryKey || !resolvePage(registryKey)) return "page is not registered";
    return {
      id,
      kind: "page",
      title,
      moduleId,
      sessionId: null,
      branchId: null,
      registryKey,
      section: spec.section ?? null,
      investigationId: spec.investigation_id ?? null,
      windowKind: "page",
      minimized: false,
      fullscreen: false,
      pinned: false,
    };
  }

  const investigationId = spec.investigation_id?.trim() ?? "";
  const branchId = spec.branch_id?.trim() ?? "";
  if (!investigationId || !branchId) return "specialist requires an investigation and branch";
  if (workstream.bound?.id !== investigationId) return "specialist investigation is not bound to this workstream";
  return {
    id,
    kind: "specialist",
    title,
    moduleId,
    sessionId: null,
    branchId,
    registryKey: null,
    section: null,
    investigationId,
    minimized: false,
    fullscreen: false,
    pinned: false,
    draft: "",
  };
}

/**
 * Validates and applies one Dante response as a single undoable transaction.
 * Unsupported pages, unbound specialists, partial arrange orders, and protected
 * closes fail closed without synthesizing sessions or weakening model guards.
 */
export function applyLayoutActions(
  state: WorkstreamState,
  workstreamId: string,
  actions: LayoutAction[],
  options: ApplyLayoutActionsOptions,
): LayoutActionApplication {
  const transactionId = options.createId();
  const originating = model.getWorkstream(state, workstreamId);
  if (!originating) {
    return {
      state,
      transactionId,
      applied: [],
      rejected: actions.map((action) => ({ id: action.id, reason: "workstream is unavailable" })),
    };
  }

  const applied: string[] = [];
  const rejected: LayoutActionRejection[] = [];
  let next = state;

  for (const action of actions) {
    const before = next;
    const workstream = model.getWorkstream(next, workstreamId);
    if (!workstream) {
      rejected.push({ id: action.id, reason: "workstream is unavailable" });
      continue;
    }
    const now = options.now();

    if (action.action === "open" || action.action === "split") {
      let sourcePaneId: string | null = null;
      if (action.action === "split") {
        sourcePaneId = action.pane_id?.trim() ?? "";
        if (!sourcePaneId || !workstream.panes.some((pane) => pane.id === sourcePaneId)) {
          rejected.push({ id: action.id, reason: "split source is unavailable" });
          continue;
        }
      }
      const requestedId = action.action === "open" ? action.pane_id?.trim() : "";
      const id = requestedId || options.createId();
      if (workstream.panes.some((pane) => pane.id === id)) {
        rejected.push({ id: action.id, reason: "pane already exists" });
        continue;
      }
      const pane = directivePane(workstream, action, id, options.resolvePage);
      if (typeof pane === "string") {
        rejected.push({ id: action.id, reason: pane });
        continue;
      }
      next = model.workstreamReducer(next, action.action === "open"
        ? { type: "pane/open", workstreamId, pane, now, focus: action.focus !== false }
        : { type: "pane/split", workstreamId, sourcePaneId: sourcePaneId!, pane, now, focus: action.focus !== false });
    } else if (action.action === "focus") {
      const paneId = action.pane_id?.trim() ?? "";
      const pane = workstream.panes.find((candidate) => candidate.id === paneId);
      if (!pane) {
        rejected.push({ id: action.id, reason: "focus target is unavailable" });
        continue;
      }
      if (pane.minimized) {
        next = model.workstreamReducer(next, {
          type: "pane/update",
          workstreamId,
          paneId,
          changes: { minimized: false },
          now,
        });
      }
      next = model.workstreamReducer(next, { type: "pane/focus", workstreamId, paneId, now });
    } else if (action.action === "close") {
      const paneId = action.pane_id?.trim() ?? "";
      const pane = workstream.panes.find((candidate) => candidate.id === paneId);
      if (!pane) {
        rejected.push({ id: action.id, reason: "close target is unavailable" });
        continue;
      }
      const modelReason = model.paneCloseBlockReason(workstream, paneId);
      let reason: string | null = null;
      if (modelReason === "pinned") reason = "pane is pinned";
      else if (modelReason === "unsaved-draft") reason = "pane has an unsaved draft";
      else reason = options.closeGuard?.(workstream, pane) ?? null;
      if (reason) {
        rejected.push({ id: action.id, reason });
        continue;
      }
      next = model.workstreamReducer(next, { type: "pane/close", workstreamId, paneId, actor: "agent", now });
    } else if (action.action === "arrange") {
      const visible = workstream.panes.filter((pane) => !pane.minimized);
      const paneIds = action.pane_ids ?? [];
      const valid = paneIds.length === visible.length
        && new Set(paneIds).size === paneIds.length
        && visible.every((pane) => paneIds.includes(pane.id));
      if (!valid) {
        rejected.push({ id: action.id, reason: "arrange requires every visible pane exactly once" });
        continue;
      }
      // Minimized panes retain their slots; only the supplied complete visible
      // order changes. The model still receives the full persisted pane order.
      let visibleIndex = 0;
      const fullOrder = workstream.panes.map((pane) => (
        pane.minimized ? pane.id : paneIds[visibleIndex++]!
      ));
      next = model.workstreamReducer(next, { type: "pane/reorder", workstreamId, paneIds: fullOrder, now });
    }

    if (next === before) rejected.push({ id: action.id, reason: "directive would not change the layout" });
    else applied.push(action.id);
  }

  const current = model.getWorkstream(next, workstreamId);
  if (!current || (current.panes === originating.panes && current.activePaneId === originating.activePaneId)) {
    return { state, transactionId, applied: [], rejected };
  }

  // Collapse every intermediate reducer snapshot into the pre-response state,
  // so the notification's single Undo reverses the whole directive batch.
  const snapshot = {
    panes: originating.panes,
    activePaneId: originating.activePaneId,
    agentTransactionId: transactionId,
  };
  const history = [...(state.layoutHistory[workstreamId] ?? []), snapshot].slice(-50);
  next = {
    ...next,
    layoutHistory: { ...next.layoutHistory, [workstreamId]: history },
  };
  next = model.selectWorkstream(next, workstreamId);
  return { state: next, transactionId, applied, rejected };
}
