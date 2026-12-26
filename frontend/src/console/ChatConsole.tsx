import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type JSX,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import {
  useCreateSession,
  usePostSessionMessage,
  useSessionMessages,
  useSessions,
  type DanteAction,
  type SessionMessage,
} from "../api/sessions";
import { apiFetch } from "../api/client";
import { useCreateVocabEntry, useDeleteVocabEntry } from "../api/systems";
import { useSubmitVulnScan } from "../api/vulnerability";
import type { ChatConsoleProps } from "./contract";
import { useChatSession } from "./chatSessionStore";
import "./ChatConsole.css";
import { shortCaseId } from "./ids";
import { MODULES } from "./nav";
import { LlmChatTranscript, parseChatMessages } from "./pages/LlmLogEntry";
import StructuredValue from "./pages/StructuredValue";
import { errorText, toast } from "./toast";
import { primaryWizardIdForModule, wizardsForModule } from "./wizards";

/*
 * ChatConsole -- center panel of the console scene. Live sessions and proposal
 * actions stay in this component; visual declarations live in ChatConsole.css
 * and use the shared Sentinel semantic tokens.
 */

/* ------------------------------ tiny helpers ------------------------------ */

type ChipTone = "info" | "ok" | "warn" | "acc" | "sig" | "mut";
type MessageKind = "you" | "dante" | "system" | "tool";
type SendPhase = "idle" | "sending" | "sent" | "failed";

function parseStructuredPayload(text: string): unknown | undefined {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return undefined;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return undefined;
  }
}

function proposalDetails(action: DanteAction): Record<string, unknown> {
  const details: Record<string, unknown> = {
    action: action.kind.replaceAll("_", " "),
  };
  if (action.module_id) details.module = action.module_id;
  if (action.target_id) details["target id"] = action.target_id;
  if (action.investigation_id) details["investigation id"] = action.investigation_id;
  if (action.query) details.query = action.query;
  if (action.system_ids?.length) details.systems = action.system_ids;
  if (action.key) details.key = action.key;
  if (action.steering_text) details["steering message"] = action.steering_text;
  return details;
}

/* -------------------------------- constants ------------------------------- */

// Prompt chips map to real dante capabilities: the interview/advise voice
// and the four proposal kinds (open_wizard / enqueue_scan / create_tag /
// delete_tag). No decorative options; anything a chip suggests dante can
// actually do.
// Distance from the bottom (px) still counted as "following the thread".
const BOTTOM_SLACK_PX = 40;

const ADV_SUGGESTIONS: readonly string[] = [
  "what can you do?",
  "open a vr investigation on this target",
  "scan this system for kev cves",
];

// New investigation is rendered separately as an accent action (it opens the
// intake wizard, not a prompt). These are the plain prompt chips.
const BASIC_SUGGESTIONS: readonly string[] = [
  "what can you do?",
  "open a vr investigation",
  "scan a system for kev cves",
  "add a tag to the vocabulary",
];

/* --------------------------- message row rendering ------------------------ */

interface RowProps {
  who: MessageKind;
  meta: string;
  timestamp?: string;
  body: string;
  chips: Array<{ label: string; tone: ChipTone }>;
  card: { id: string; conf: string; body: string } | null;
  actions?: DanteAction[];
  messageId?: string;
}

interface RowRenderCtx {
  acted: Set<string>;
  pendingActions: Set<string>;
  actionErrors: Readonly<Record<string, string>>;
  actionSuccess: Readonly<Record<string, string>>;
  onAction: (a: DanteAction, messageId: string | undefined, actionKey: string) => void;
  onDismiss: (messageId?: string) => void;
}

function messageLabel(who: MessageKind): string {
  if (who === "you") return "You";
  if (who === "dante") return "Dante, assistant";
  if (who === "tool") return "Tool";
  return "System";
}

function MessageBody({ row }: { row: RowProps }): JSX.Element {
  if (row.who === "tool") {
    const payload = parseStructuredPayload(row.body);
    if (payload !== undefined) {
      const transcript = parseChatMessages(payload) !== null;
      return (
        <details className="chat-console__payload">
          <summary>{transcript ? "View tool transcript" : "View tool arguments and result"}</summary>
          <div className="chat-console__payload-body">
            {transcript ? <LlmChatTranscript value={payload} /> : <StructuredValue value={payload} />}
          </div>
        </details>
      );
    }
  }
  return (
    <div className={`chat-console__bubble chat-console__bubble--${row.who}`}>
      {row.body || "No text content."}
    </div>
  );
}

function renderRow(key: string, r: RowProps, ctx?: RowRenderCtx): JSX.Element {
  const actions = r.actions ?? [];
  const rowIsDante = r.who === "dante";
  const isActed = Boolean(r.messageId && ctx?.acted.has(r.messageId));
  const label = messageLabel(r.who);

  return (
    <article
      key={key}
      className={`chat-console__message chat-console__message--${r.who}`}
      aria-label={`${label} message${r.meta ? ` at ${r.meta}` : ""}`}
    >
      <header className="chat-console__message-meta">
        <span className="chat-console__message-tag">{label}</span>
        {r.meta ? (
          <time className="chat-console__message-stamp" dateTime={r.timestamp}>{r.meta}</time>
        ) : null}
      </header>
      <MessageBody row={r} />
      {r.card ? (
        <section className="chat-console__hypothesis" aria-label="Hypothesis">
          <div className="chat-console__hypothesis-head">
            <span className="chat-console__hypothesis-badge">Hypothesis</span>
            <span className="chat-console__hypothesis-id">{r.card.id}</span>
            <span aria-hidden="true" className="chat-console__hypothesis-spacer" />
            <span className="chat-console__hypothesis-confidence">{r.card.conf}</span>
          </div>
          <div className="chat-console__hypothesis-body">{r.card.body}</div>
        </section>
      ) : null}
      {r.chips.length > 0 ? (
        <div className="chat-console__chips">
          {r.chips.map((c, i) => (
            <span key={`${c.label}-${i}`} className={`chat-console__chip chat-console__chip--${c.tone}`}>
              {c.label}
            </span>
          ))}
        </div>
      ) : null}
      {rowIsDante && actions.length > 0 && ctx ? (
        <div className="chat-console__actions" role="group" aria-label="Proposed actions">
          {actions.map((a, i) => {
            const aKey = `${r.messageId ?? key}-a${i}`;
            const pending = ctx.pendingActions.has(aKey);
            const actionError = isActed ? undefined : ctx.actionErrors[aKey];
            const actionSuccess = ctx.actionSuccess[aKey];
            const steering = a.kind === "steer_investigation";
            if (a.kind === "open_wizard") {
              const actionLabel = a.label || `Open ${a.module_id ?? "module"} wizard`;
              return (
                <section key={aKey} className="chat-console__proposal" aria-label={actionLabel}>
                  {a.summary ? <p className="chat-console__proposal-summary">{a.summary}</p> : null}
                  <div className="chat-console__proposal-controls">
                    <button
                      type="button"
                      onClick={() => ctx.onAction(a, r.messageId, aKey)}
                      className="chat-console__action chat-console__action--wizard"
                    >
                      {actionLabel}
                    </button>
                  </div>
                  {actionError ? (
                    <div className="chat-console__proposal-error" role="alert">
                      <strong>Workflow unavailable.</strong> {actionError}
                    </div>
                  ) : null}
                  <details className="chat-console__proposal-details">
                    <summary>Proposal details</summary>
                    <StructuredValue value={proposalDetails(a)} />
                  </details>
                </section>
              );
            }
            // Mutation kinds render a summary + confirm/dismiss pair. A
            // successful or dismissed proposal is resolved at most once; a
            // failed proposal stays available for an explicit retry.
            return (
              <section key={aKey} className="chat-console__proposal" aria-label={a.label || "Proposed action"}>
                {a.summary ? <p className="chat-console__proposal-summary">{a.summary}</p> : null}
                <div className="chat-console__proposal-controls">
                  <button
                    type="button"
                    disabled={isActed || pending}
                    onClick={() => ctx.onAction(a, r.messageId, aKey)}
                    className={`chat-console__action chat-console__action--${isActed ? "inert" : "confirm"}`}
                  >
                    {pending
                      ? steering ? "Sending…" : "Working…"
                      : isActed
                        ? steering && actionSuccess ? "Sent" : "Done"
                        : actionError
                          ? `Retry ${a.label || "action"}`
                          : (a.label || "Confirm")}
                  </button>
                  <button
                    type="button"
                    disabled={isActed || pending}
                    onClick={() => ctx.onDismiss(r.messageId)}
                    className={`chat-console__action chat-console__action--${isActed ? "inert" : "dismiss"}`}
                  >
                    Dismiss
                  </button>
                </div>
                {pending || actionSuccess ? (
                  <p className="chat-console__proposal-status" role="status">
                    {pending
                      ? steering ? "Sending steering message…" : "Submitting this proposal…"
                      : actionSuccess}
                  </p>
                ) : null}
                {actionError ? (
                  <div className="chat-console__proposal-error" role="alert">
                    <strong>{steering ? "Steering message failed." : "Proposal not completed."}</strong> {actionError} Review the error, then retry or dismiss this proposal.
                  </div>
                ) : null}
                <details className="chat-console__proposal-details">
                  <summary>Proposal details</summary>
                  <StructuredValue value={proposalDetails(a)} />
                </details>
              </section>
            );
          })}
        </div>
      ) : null}
    </article>
  );
}

// Bind one live Message to a RowProps -- no fabrication: every value
function bindSessionMessage(m: SessionMessage): RowProps {
  const role: string = m.role;
  const who: MessageKind = role === "user"
    ? "you"
    : role === "assistant"
      ? "dante"
      : role === "tool"
        ? "tool"
        : "system";
  const chips: Array<{ label: string; tone: ChipTone }> = [];

  const meta = m.created_at ? new Date(m.created_at).toLocaleTimeString() : "";
  return {
    who,
    meta,
    timestamp: m.created_at,
    body: m.content,
    chips,
    card: null,
    actions: m.actions ?? [],
    messageId: m.message_id,
  };
}

/* ---------------------------------- root ---------------------------------- */

export default function ChatConsole(props: ChatConsoleProps): JSX.Element {
  const {
    mode,
    moduleId,
    investigationId,
    investigationTitle,
    onToggleMode,
    onOpenIntake,
    onOpenWizard,
    onOpenXray,
    dockOpen,
  } = props;
  const adv = mode === "advanced";

  const [draft, setDraft] = useState<string>("");
  const [pickerOpen, setPickerOpen] = useState<boolean>(false);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  // Message ids for which the operator has already confirmed or dismissed a
  // dante proposal. Prevents double-firing a mutation from the same row.
  const [acted, setActed] = useState<Set<string>>(() => new Set<string>());
  const [pendingActions, setPendingActions] = useState<Set<string>>(() => new Set<string>());
  const [actionErrors, setActionErrors] = useState<Record<string, string>>({});
  const [actionSuccess, setActionSuccess] = useState<Record<string, string>>({});
  const [sendError, setSendError] = useState<string | null>(null);
  const [newChatError, setNewChatError] = useState<string | null>(null);
  const [following, setFollowing] = useState<boolean>(true);
  const [sendPhase, setSendPhase] = useState<SendPhase>("idle");
  const sending = sendPhase === "sending";
  const sendInFlight = useRef<boolean>(false);
  const pendingActionKeys = useRef<Set<string>>(new Set<string>());
  const threadRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const wizardPickerRef = useRef<HTMLSpanElement | null>(null);
  const wizardButtonRef = useRef<HTMLButtonElement | null>(null);
  const wizardMenuRef = useRef<HTMLDivElement | null>(null);
  const promptSummaryRef = useRef<HTMLElement | null>(null);
  const wizardInitialFocus = useRef<"first" | "last">("first");
  const inputId = useId();
  const inputHelpId = useId();
  const wizardMenuId = useId();
  const welcomeId = useId();
  // Session|mode key whose initial scroll-to-latest has been applied.
  const scrolledKey = useRef<string | null>(null);
  // True while the operator's view sits at (or within BOTTOM_SLACK_PX of) the
  // bottom of the thread.
  const pinnedToBottom = useRef<boolean>(true);

  const sessionsQ = useSessions();
  const createSession = useCreateSession();

  useEffect(() => {
    if (!activeSessionId && sessionsQ.data?.items?.[0]) {
      setActiveSessionId(sessionsQ.data.items[0].session_id);
    }
  }, [activeSessionId, sessionsQ.data?.items]);

  const chatSessionId = activeSessionId;
  const sessionMessagesQ = useSessionMessages(chatSessionId);
  const postSessionMessage = usePostSessionMessage(chatSessionId);
  const sessionMessages: SessionMessage[] = sessionMessagesQ.data?.items ?? [];

  // Mutation hooks dante's proposals invoke on operator confirm. Bound here
  // (Rules of Hooks) and dispatched by kind inside onAction.
  const submitVulnScan = useSubmitVulnScan();
  const createVocab = useCreateVocabEntry();
  const deleteVocab = useDeleteVocabEntry();

  // Scroll policy: the first loaded page of a session (or after a mode switch)
  // lands on the latest message. Later data updates follow the thread down only
  // while the operator is already at the bottom, so reading older turns is never
  // interrupted by a refetch or a new reply.
  const scrollKey = `${activeSessionId ?? ""}|${mode}`;
  const messagesData = sessionMessagesQ.data;
  useLayoutEffect(() => {
    const el = threadRef.current;
    if (!el) return;
    if (scrolledKey.current !== scrollKey) {
      if (!messagesData) return;
      scrolledKey.current = scrollKey;
      pinnedToBottom.current = true;
      setFollowing(true);
      el.scrollTop = el.scrollHeight;
      return;
    }
    if (pinnedToBottom.current) el.scrollTop = el.scrollHeight;
  }, [scrollKey, messagesData]);

  const onThreadScroll = (): void => {
    const el = threadRef.current;
    if (!el) return;
    const atLatest = el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_SLACK_PX;
    pinnedToBottom.current = atLatest;
    setFollowing(atLatest);
  };

  const jumpToLatest = (): void => {
    const el = threadRef.current;
    if (!el) return;
    pinnedToBottom.current = true;
    setFollowing(true);
    el.scrollTop = el.scrollHeight;
    // The jump button disappears after use; keep keyboard focus in the thread.
    el.focus({ preventScroll: true });
  };

  const moduleLabel = MODULES.find((item) => item.id === moduleId)?.label ?? moduleId;
  const bindLabel = investigationId ? shortCaseId(moduleId, investigationId) : moduleLabel;
  const contextLabel = investigationId
    ? `${investigationTitle || bindLabel} (${bindLabel})`
    : moduleLabel;

  const promptGlyph = adv ? `${moduleId}:` : ">";
  const placeholder = adv
    ? `Ask about ${bindLabel}: dissent, evidence, or next action`
    : "Describe a target or ask the platform assistant";
  const suggestions = adv ? ADV_SUGGESTIONS : BASIC_SUGGESTIONS;
  const availableWizards = wizardsForModule(moduleId);

  const trimmed = draft.trim();
  // Local flag spans the whole send (create-session then post), so the gap
  // between the two mutations cannot admit a second send.
  const canSend = trimmed.length > 0 && !sending;
  const startingNewChat = createSession.isPending && !sending;

  // The draft is cleared only after the message is accepted; a failed send
  // leaves the text in the composer and reports the error beside Retry.
  const doSend = (): void => {
    if (!canSend || sendInFlight.current) return;
    const content = trimmed;
    sendInFlight.current = true;
    setSendPhase("sending");
    setSendError(null);
    const failSend = (err: unknown): void => {
      sendInFlight.current = false;
      setSendPhase("failed");
      const message = errorText(err, "Dante could not receive the message. Check your connection and try again.");
      setSendError(message);
      toast.fail("send message", err);
    };
    const post = (sessionId?: string): void => {
      postSessionMessage.mutate(
        { content, sessionId },
        {
          onSuccess: () => {
            sendInFlight.current = false;
            setSendPhase("sent");
            setSendError(null);
            // Keep text the operator typed while the send was in flight.
            setDraft((current) => (current.trim() === content ? "" : current));
          },
          onError: failSend,
        },
      );
    };
    if (!activeSessionId) {
      // Create the session, then post THIS message to it. Without the nested
      // post the operator's first message is dropped.
      createSession.mutate(
        { title: content.slice(0, 40) },
        {
          onSuccess: (newSess) => {
            setActiveSessionId(newSess.session_id);
            post(newSess.session_id);
          },
          onError: failSend,
        },
      );
      return;
    }
    post(undefined);
  };

  const markActed = (messageId?: string): void => {
    if (!messageId) return;
    setActed((prev) => {
      if (prev.has(messageId)) return prev;
      const next = new Set(prev);
      next.add(messageId);
      return next;
    });
  };

  const beginAction = (actionKey: string): boolean => {
    if (pendingActionKeys.current.has(actionKey)) return false;
    pendingActionKeys.current.add(actionKey);
    setPendingActions((current) => new Set(current).add(actionKey));
    setActionErrors((current) => {
      if (!(actionKey in current)) return current;
      const next = { ...current };
      delete next[actionKey];
      return next;
    });
    return true;
  };

  const finishAction = (actionKey: string): void => {
    pendingActionKeys.current.delete(actionKey);
    setPendingActions((current) => {
      const next = new Set(current);
      next.delete(actionKey);
      return next;
    });
  };

  const completeAction = (messageId: string | undefined, actionKey: string, success: string): void => {
    markActed(messageId);
    finishAction(actionKey);
    setActionSuccess((current) => ({ ...current, [actionKey]: success }));
    toast.success(success);
  };

  const failAction = (actionKey: string, label: string, err: unknown): void => {
    finishAction(actionKey);
    setActionErrors((current) => ({
      ...current,
      [actionKey]: errorText(err, "The platform did not accept the request."),
    }));
    toast.fail(label, err);
  };

  // Dispatch a dante proposal against the existing hook that owns the
  // matching real mutation. open_wizard is a pure UI gesture (no mutation,
  // no acted flag needed). enqueue_scan / create_tag / delete_tag each map
  // to the same hook the operator would trigger by hand elsewhere in the UI.
  const onAction = (a: DanteAction, messageId: string | undefined, actionKey: string): void => {
    if (a.kind === "open_wizard") {
      // Resolve via the registry so dante can never propose a wizard that has
      // no working surface.
      const wid = primaryWizardIdForModule(a.module_id ?? moduleId);
      if (wid) {
        onOpenWizard(wid, { targetId: a.target_id ?? undefined });
      } else {
        setActionErrors((current) => ({
          ...current,
          [actionKey]: "No guided workflow is registered for this module. Choose Open wizard below to see available workflows.",
        }));
      }
      return;
    }
    if (a.kind === "enqueue_scan") {
      const query = (a.query ?? "").trim();
      if (!query) {
        setActionErrors((current) => ({ ...current, [actionKey]: "The scan proposal has no query. Ask Dante for a revised proposal." }));
        return;
      }
      if (!beginAction(actionKey)) return;
      submitVulnScan.mutate(
        { query_text: query, targets: a.system_ids ?? [] },
        {
          onSuccess: () => completeAction(messageId, actionKey, "Scan request submitted."),
          onError: (err) => failAction(actionKey, "submit scan", err),
        },
      );
      return;
    }
    if (a.kind === "create_tag") {
      const key = (a.key ?? "").trim();
      if (!key) {
        setActionErrors((current) => ({ ...current, [actionKey]: "The tag proposal has no key. Ask Dante for a revised proposal." }));
        return;
      }
      if (!beginAction(actionKey)) return;
      createVocab.mutate(
        { tag_key: key, description: a.summary ?? "" },
        {
          onSuccess: () => completeAction(messageId, actionKey, "Tag created."),
          onError: (err) => failAction(actionKey, "create tag", err),
        },
      );
      return;
    }
    if (a.kind === "delete_tag") {
      const key = (a.key ?? "").trim();
      if (!key) {
        setActionErrors((current) => ({ ...current, [actionKey]: "The deletion proposal has no tag key. Ask Dante for a revised proposal." }));
        return;
      }
      if (!beginAction(actionKey)) return;
      deleteVocab.mutate(key, {
        onSuccess: () => completeAction(messageId, actionKey, "Tag deleted."),
        onError: (err) => failAction(actionKey, "delete tag", err),
      });
      return;
    }
    if (a.kind === "steer_investigation") {
      const invId = a.investigation_id;
      const text = a.steering_text;
      if (!invId || !text) {
        setActionErrors((current) => ({ ...current, [actionKey]: "The steering proposal is missing its investigation or message. Ask Dante for a revised proposal." }));
        return;
      }
      if (!beginAction(actionKey)) return;
      const mod = a.module_id || "vr";
      apiFetch(`/${mod}/investigations/${invId}/messages`, {
        method: "POST",
        body: JSON.stringify({ text }),
      })
        .then(() => completeAction(messageId, actionKey, "Steering message sent."))
        .catch((err: unknown) => failAction(actionKey, "send steering message", err));
    }
  };

  const handleNewChat = (): void => {
    if (startingNewChat || sending) return;
    setNewChatError(null);
    createSession.mutate(
      { title: "New Conversation" },
      {
        onSuccess: (newSess) => {
          setActiveSessionId(newSess.session_id);
          setDraft("");
          setActed(new Set<string>());
          pendingActionKeys.current.clear();
          setPendingActions(new Set<string>());
          setActionErrors({});
          setActionSuccess({});
          setSendPhase("idle");
          setSendError(null);
          setNewChatError(null);
          inputRef.current?.focus();
        },
        onError: (err) => {
          setNewChatError(errorText(err, "The platform did not create a conversation. Try again."));
          toast.fail("start new chat", err);
        },
      },
    );
  };

  const rowCtx: RowRenderCtx = { acted, pendingActions, actionErrors, actionSuccess, onAction, onDismiss: markActed };

  // Publish the resolved chat session id + acted-message-id set to the shared
  // store so the dante-actions widget can render pending proposals from the
  // same session without duplicating this component's logic. Additive mirror
  // only -- ChatConsole is the sole writer.
  const publishSessionId = useChatSession((s) => s.setSessionId);
  const publishActedIds = useChatSession((s) => s.setActedMessageIds);
  useEffect(() => {
    publishSessionId(chatSessionId ?? null);
  }, [chatSessionId, publishSessionId]);
  useEffect(() => {
    publishActedIds(Array.from(acted));
  }, [acted, publishActedIds]);

  useEffect(() => {
    setPickerOpen(false);
  }, [moduleId]);

  useEffect(() => {
    if (!pickerOpen) return;
    const items = Array.from(
      wizardMenuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [],
    );
    const initial = wizardInitialFocus.current === "last" ? items[items.length - 1] : items[0];
    initial?.focus();
    const closeOnOutsidePointer = (event: PointerEvent): void => {
      if (!wizardPickerRef.current?.contains(event.target as Node)) setPickerOpen(false);
    };
    document.addEventListener("pointerdown", closeOnOutsidePointer);
    return () => document.removeEventListener("pointerdown", closeOnOutsidePointer);
  }, [pickerOpen]);

  const openWizardMenu = (initial: "first" | "last" = "first"): void => {
    wizardInitialFocus.current = initial;
    setPickerOpen(true);
  };

  const onWizardTriggerKey = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      openWizardMenu(event.key === "ArrowUp" ? "last" : "first");
    }
  };

  const onWizardMenuKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    const items = Array.from(
      wizardMenuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [],
    );
    if (items.length === 0) return;
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "Escape") {
      event.preventDefault();
      setPickerOpen(false);
      wizardButtonRef.current?.focus();
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      setPickerOpen(false);
      if (event.shiftKey) {
        wizardButtonRef.current?.focus();
      } else {
        promptSummaryRef.current?.focus();
      }
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
      event.preventDefault();
      const next = event.key === "Home"
        ? 0
        : event.key === "End"
          ? items.length - 1
          : event.key === "ArrowDown"
            ? (current + 1 + items.length) % items.length
            : (current - 1 + items.length) % items.length;
      items[next]?.focus();
      return;
    }
    if (event.key.length === 1 && !event.altKey && !event.ctrlKey && !event.metaKey) {
      const prefix = event.key.toLocaleLowerCase();
      const start = Math.max(0, current + 1);
      const ordered = [...items.slice(start), ...items.slice(0, start)];
      ordered.find((item) => item.textContent?.trim().toLocaleLowerCase().startsWith(prefix))?.focus();
    }
  };

  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      doSend();
    }
  };

  const applySuggestion = (suggestion: string): void => {
    setDraft(suggestion);
    inputRef.current?.focus();
  };

  /* ------------------------------- thread -------------------------------- */

  const initialSessionError = !activeSessionId && sessionsQ.isError && !sessionsQ.data;
  const initialMessageError = Boolean(activeSessionId && sessionMessagesQ.isError && !sessionMessagesQ.data);
  const loading = (!activeSessionId && sessionsQ.isLoading)
    || Boolean(activeSessionId && sessionMessagesQ.isLoading && !sessionMessagesQ.data);
  const showWelcome = !loading && !initialSessionError && !initialMessageError && sessionMessages.length === 0;

  let threadContent: ReactNode;
  if (loading) {
    threadContent = (
      <div className="chat-console__loading" role="status" aria-busy="true">
        <strong>Loading your conversation…</strong>
        <span>Messages and proposed actions will appear here.</span>
      </div>
    );
  } else if (initialSessionError || initialMessageError) {
    const error = initialSessionError ? sessionsQ.error : sessionMessagesQ.error;
    threadContent = (
      <div className="chat-console__inline-error" role="alert">
        <strong>Couldn’t load this conversation.</strong>
        <p>{errorText(error, "The conversation service is unavailable.")}</p>
        <p>You can retry without losing your current draft.</p>
        <button
          type="button"
          className="chat-console__action chat-console__action--dismiss"
          onClick={() => void (initialSessionError ? sessionsQ.refetch() : sessionMessagesQ.refetch())}
        >
          Retry loading
        </button>
      </div>
    );
  } else if (sessionMessages.length === 0) {
    threadContent = (
      <section className="chat-console__empty" aria-labelledby={welcomeId}>
        <h2 id={welcomeId}>What would you like to investigate?</h2>
        <p>
          Ask Dante about targets, findings, evidence, or next steps. Dante can propose scans,
          investigation workflows, and vocabulary changes; you review every consequential action before it runs.
        </p>
        <div className="chat-console__context-card">
          <span>Current context</span>
          <strong>{contextLabel}</strong>
          <small>{investigationId ? "Replies can use this bound investigation." : "No investigation is bound. You can still ask general questions."}</small>
        </div>
        <div className="chat-console__welcome-actions">
          {!adv ? (
            <button
              type="button"
              onClick={() => onOpenIntake()}
              className="chat-console__action chat-console__action--confirm"
            >
              New investigation
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => applySuggestion("what can you do?")}
            className="chat-console__action chat-console__action--dismiss"
          >
            Ask what Dante can do
          </button>
        </div>
      </section>
    );
  } else {
    threadContent = sessionMessages.map((m) => renderRow(m.message_id, bindSessionMessage(m), rowCtx));
  }

  /* -------------------------------- render ------------------------------- */

  const rootClasses = [
    "chat-console",
    dockOpen ? "chat-console--dock-open" : "",
    sessionMessages.length === 0 ? "chat-console--welcome" : "",
  ].filter(Boolean).join(" ");

  return (
    <section className={rootClasses} aria-label="Dante security operations chat">
      <header className="chat-console__bar">
        <div className="chat-console__bar-heading">
          <h1>Dante</h1>
          <span>Operations assistant</span>
        </div>
        <span className="chat-console__bar-context">
          {investigationId ? `Bound investigation: ${contextLabel}` : `Context: ${moduleLabel}`}
        </span>
        <span aria-hidden="true" className="chat-console__bar-hatch" />
        <div className="chat-console__bar-actions">
          <button
            type="button"
            onClick={handleNewChat}
            disabled={startingNewChat || sending}
            title="Start a fresh chat session"
            className="chat-console__new-chat"
          >
            {startingNewChat ? "Starting…" : "New chat"}
          </button>
          {adv && investigationId && onOpenXray ? (
            <button type="button" onClick={onOpenXray} className="chat-console__xray">
              Open X-Ray
            </button>
          ) : null}
        </div>
      </header>

      <div className="chat-console__thread-wrap">
        {sessionMessagesQ.isError && sessionMessagesQ.data ? (
          <div className="chat-console__stale" role="alert">
            <span><strong>Showing the last loaded messages.</strong> {errorText(sessionMessagesQ.error, "Refresh failed.")}</span>
            <button type="button" onClick={() => void sessionMessagesQ.refetch()}>Retry refresh</button>
          </div>
        ) : null}
        <div
          ref={threadRef}
          className="chat-console__thread"
          role="log"
          aria-label="Conversation with Dante"
          aria-live="polite"
          aria-relevant="additions"
          aria-busy={sending}
          tabIndex={0}
          onScroll={onThreadScroll}
        >
          {threadContent}
          {sending && sessionMessages.length > 0 ? (
            <div className="chat-console__working" role="status">
              <strong>Dante is working.</strong> Sending your message and waiting for the reply.
            </div>
          ) : null}
        </div>
        {!following && sessionMessages.length > 0 ? (
          <button type="button" className="chat-console__jump-latest" onClick={jumpToLatest}>
            Jump to latest messages
          </button>
        ) : null}
      </div>

      <div className="chat-console__composer">
        <div className="chat-console__suggestions" role="group" aria-label="Chat actions">
          {!adv && !showWelcome ? (
            <button
              type="button"
              onClick={() => onOpenIntake()}
              className="chat-console__suggestion chat-console__suggestion--accent"
            >
              New investigation
            </button>
          ) : null}
          {availableWizards.length > 0 ? (
            <span
              ref={wizardPickerRef}
              className="chat-console__wizard-picker"
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setPickerOpen(false);
              }}
            >
              <button
                ref={wizardButtonRef}
                type="button"
                aria-haspopup="menu"
                aria-expanded={pickerOpen}
                aria-controls={pickerOpen ? wizardMenuId : undefined}
                onKeyDown={onWizardTriggerKey}
                onClick={() => {
                  if (pickerOpen) {
                    setPickerOpen(false);
                  } else {
                    openWizardMenu();
                  }
                }}
                className="chat-console__suggestion chat-console__suggestion--accent"
              >
                Open wizard <span aria-hidden="true">▾</span>
              </button>
              {pickerOpen ? (
                <div
                  ref={wizardMenuRef}
                  id={wizardMenuId}
                  role="menu"
                  aria-label="Available guided workflows"
                  className="chat-console__wizard-menu"
                  onKeyDown={onWizardMenuKey}
                >
                  {availableWizards.map((wizard) => (
                    <button
                      key={wizard.id}
                      type="button"
                      role="menuitem"
                      tabIndex={-1}
                      onClick={() => {
                        setPickerOpen(false);
                        wizardButtonRef.current?.focus();
                        onOpenWizard(wizard.id);
                      }}
                      className="chat-console__wizard-option"
                    >
                      <span className="chat-console__wizard-option-label">{wizard.label}</span>
                      <span className="chat-console__wizard-option-purpose">{wizard.purpose}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </span>
          ) : null}
          <details className="chat-console__prompt-library">
            <summary ref={promptSummaryRef}>Suggested prompts</summary>
            <div className="chat-console__prompt-list">
              {suggestions.map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  onClick={() => applySuggestion(suggestion)}
                  className="chat-console__suggestion"
                >
                  {suggestion}
                </button>
              ))}
            </div>
          </details>
        </div>

        {newChatError ? (
          <div className="chat-console__inline-error" role="alert">
            <strong>Couldn’t start a new chat.</strong>
            <p>{newChatError}</p>
            <button type="button" className="chat-console__action chat-console__action--dismiss" onClick={handleNewChat}>
              Retry new chat
            </button>
          </div>
        ) : null}

        <form
          className="chat-console__form"
          aria-label="Send a message to Dante"
          onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault();
            doSend();
          }}
        >
          <div className="chat-console__field-heading">
            <label htmlFor={inputId}>Message Dante</label>
            <span id={inputHelpId}>Enter to send. Shift+Enter adds a new line.</span>
          </div>
          <div className="chat-console__composer-box">
            <span aria-hidden="true" className="chat-console__prompt">{promptGlyph}</span>
            <textarea
              ref={inputRef}
              id={inputId}
              value={draft}
              rows={2}
              onChange={(event: ChangeEvent<HTMLTextAreaElement>) => setDraft(event.target.value)}
              onKeyDown={onKey}
              placeholder={placeholder}
              aria-describedby={inputHelpId}
              aria-keyshortcuts="Enter"
              className="chat-console__input"
            />
            <div className="chat-console__composer-controls">
              <button
                type="button"
                onClick={onToggleMode}
                aria-pressed={adv}
                title="Toggle module-aware prompts and investigation actions"
                className={`chat-console__mode${adv ? " chat-console__mode--advanced" : ""}`}
              >
                Advanced mode
              </button>
              <button
                type="submit"
                disabled={!canSend}
                className="chat-console__send"
              >
                <span className="chat-console__send-label">{sending ? "Sending…" : "Send message"}</span>
                <span aria-hidden="true" className="chat-console__send-arrow">▸</span>
              </button>
            </div>
          </div>
        </form>

        {sendPhase === "sending" ? (
          <p className="chat-console__send-status" role="status">
            {activeSessionId ? "Sending your message…" : "Creating a conversation and sending your message…"}
            <span> You can keep your draft unchanged and retry if this fails.</span>
          </p>
        ) : null}
        {sendPhase === "sent" ? (
          <p className="chat-console__send-status" role="status">Message sent.</p>
        ) : null}
        {sendError ? (
          <div className="chat-console__inline-error chat-console__send-error" role="alert">
            <strong>Message failed to send.</strong>
            <p>{sendError}</p>
            <p>Your draft is preserved. Check the problem, then retry when ready.</p>
            <button
              type="button"
              className="chat-console__action chat-console__action--confirm"
              disabled={!canSend}
              onClick={doSend}
            >
              Retry sending
            </button>
          </div>
        ) : null}
      </div>
    </section>
  );
}
