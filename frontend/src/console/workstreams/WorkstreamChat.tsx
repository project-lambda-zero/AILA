import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type JSX, type ReactNode } from "react";
import Markdown from "@carbon/ai-chat-components/es/react/markdown.js";

import { useBranches, useMessages, usePostMessage } from "../../api/hooks";
import { useMalwareBranches, useMalwareMessages, usePostMalwareMessage } from "../../api/malwareHooks";
import { apiErrDetail } from "../../api/parse";
import type { SessionOperationAction } from "../../api/operations";
import {
  useCreateSession,
  useStreamSessionMessage,
  useSessionMessages,
  type SessionMessage,
} from "../../api/sessions";
import type { Message } from "../../api/types";
import OperationActionDialog from "../chat/OperationActionDialog";
import type { OperationBinaryFileMap } from "../chat/operationBinary";
import type { OperationSecretMap } from "../chat/operationSecrets";
import StructuredValue from "../pages/StructuredValue";
import { moduleLabel } from "../nav";
import { turnProse } from "../pages/xray/parsers";
import { toast } from "../toast";
import type { BoundInvestigation } from "../contract";
import type { Workstream, WorkstreamSpecialist } from "./model";
import "../ChatConsole.css";
import "./WorkstreamChat.css";

export interface WorkstreamChatProps {
  workstream: Workstream;
  specialist?: WorkstreamSpecialist | null;
  onSessionChange: (workstreamId: string, sessionId: string, title?: string) => void;
  onDraftChange: (workstreamId: string, draft: string, expectedDraft?: string) => void;
  onSpecialistDraftChange: (workstreamId: string, draft: string, expectedDraft?: string) => void;
  onOpenSpecialist: (workstreamId: string, specialist: WorkstreamSpecialist) => void;
  onShowChat: (workstreamId: string) => void;
  onOpenWizard: (wizardId: string) => void;
  onOpenXRay: (investigation: BoundInvestigation) => void;
}

interface SendLock {
  inFlight: boolean;
  listeners: Set<() => void>;
}

// Sending survives a tab switch; the draft itself remains in durable workstream state.
const sendLocks = new Map<string, SendLock>();

function lockFor(key: string): SendLock {
  let lock = sendLocks.get(key);
  if (!lock) {
    lock = { inFlight: false, listeners: new Set() };
    sendLocks.set(key, lock);
  }
  return lock;
}

function useSending(key: string): boolean {
  const subscribe = useCallback((listener: () => void) => {
    const lock = lockFor(key);
    lock.listeners.add(listener);
    return () => {
      lock.listeners.delete(listener);
      if (!lock.inFlight && lock.listeners.size === 0) sendLocks.delete(key);
    };
  }, [key]);
  const getSnapshot = useCallback(() => sendLocks.get(key)?.inFlight ?? false, [key]);
  return useSyncExternalStore(subscribe, getSnapshot);
}

function acquireSend(key: string): boolean {
  const lock = lockFor(key);
  if (lock.inFlight) return false;
  lock.inFlight = true;
  for (const listener of lock.listeners) listener();
  return true;
}

function releaseSend(key: string): void {
  const lock = sendLocks.get(key);
  if (!lock) return;
  lock.inFlight = false;
  for (const listener of lock.listeners) listener();
  if (lock.listeners.size === 0) sendLocks.delete(key);
}

function UserText({ id, text }: { id: string; text: string }): JSX.Element {
  return <div className="workstream-chat__user-text" data-message-id={id}>{text}</div>;
}

function ResponseText({ text, explanation, plain = false }: { text: string; explanation?: string; plain?: boolean }): JSX.Element {
  return (
    <div className="workstream-chat__response">
      <span
        className="workstream-chat__ai-badge"
        aria-label={explanation ?? "AI-generated response"}
        title={explanation}
      >
        AI
      </span>
      <div className="workstream-chat__response-content">
        {plain ? text : <Markdown markdown={text} sanitizeHTML />}
      </div>
    </div>
  );
}

function recordValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function percentLabel(value: number, ratio: boolean): string {
  const normalized = ratio && value >= 0 && value <= 1 ? value * 100 : value;
  return `${Math.round(Math.max(0, Math.min(100, normalized)))}%`;
}

function operationProgress(action: SessionOperationAction): string {
  const data = recordValue(action.result?.data);
  for (const key of ["progress_percent", "percent", "percentage"] as const) {
    const value = data?.[key];
    if (typeof value === "number" && Number.isFinite(value)) return percentLabel(value, false);
  }
  const progress = data?.progress;
  if (typeof progress === "number" && Number.isFinite(progress)) return percentLabel(progress, true);
  const progressRecord = recordValue(progress);
  for (const key of ["percent", "percentage", "value"] as const) {
    const value = progressRecord?.[key];
    if (typeof value === "number" && Number.isFinite(value)) return percentLabel(value, key === "value");
  }
  return action.status.replaceAll("_", " ");
}

function stageLabel(name: string, value: unknown): string {
  const status = typeof value === "string" ? value : "";
  const normalized = status.toLowerCase();
  const suffix = ["completed", "complete", "success", "succeeded", "done", "ready"].includes(normalized)
    ? "✓"
    : ["failed", "failure", "error"].includes(normalized) ? "✕" : status;
  return suffix ? `${name} ${suffix}` : name;
}

function operationStages(action: SessionOperationAction): string {
  const data = recordValue(action.result?.data);
  const stages = data?.stages ?? data?.steps;
  if (Array.isArray(stages)) {
    const labels = stages.map((stage) => {
      if (typeof stage === "string") return stage;
      const item = recordValue(stage);
      if (!item) return "";
      const rawName = item.name ?? item.label ?? item.title ?? item.id;
      if (typeof rawName !== "string" && typeof rawName !== "number") return "";
      return stageLabel(String(rawName), item.status ?? item.state);
    }).filter(Boolean);
    if (labels.length > 0) return labels.join("   ");
  }
  const stageRecord = recordValue(stages);
  if (stageRecord) {
    const labels = Object.entries(stageRecord).map(([name, status]) => stageLabel(name, status));
    if (labels.length > 0) return labels.join("   ");
  }
  return action.summary || action.status.replaceAll("_", " ");
}

function WorkstreamOperationCard({
  action,
  onReview,
}: {
  action: SessionOperationAction;
  onReview: (action: SessionOperationAction) => void;
}): JSX.Element {
  return (
    <article
      className="workstream-chat__operation"
      data-operation-id={action.operation_id}
      data-status={action.status}
      aria-label={`Operation ${action.label}`}
    >
      <strong className="workstream-chat__operation-title">{action.label}</strong>
      <span className="workstream-chat__operation-progress">{operationProgress(action)}</span>
      <span className="workstream-chat__operation-stages">{operationStages(action)}</span>
      <button
        type="button"
        className="workstream-chat__operation-view"
        aria-label={`View operation ${action.label}`}
        onClick={() => onReview(action)}
      >
        View
      </button>
    </article>
  );
}

function MessageFrame({
  outbound,
  label,
  timestamp,
  children,
  footer,
}: {
  outbound: boolean;
  label: string;
  timestamp: string;
  children: ReactNode;
  footer?: ReactNode;
}): JSX.Element {
  return (
    <article
      className={`workstream-chat__message workstream-chat__message--${outbound ? "user" : "assistant"}`}
      aria-label={timestamp ? `${label}, ${timestamp}` : label}
    >
      {children}
      {footer}
    </article>
  );
}

function PendingResponse({ label }: { label: string }): JSX.Element {
  return (
    <article
      className="workstream-chat__message workstream-chat__message--assistant workstream-chat__message--pending"
      role="status"
      aria-label={`${label} is working`}
    >
      <ResponseText text="Working…" explanation={`${label} is preparing a response.`} plain />
    </article>
  );
}

function SessionMessageRow({
  message,
  onReviewOperation,
}: {
  message: SessionMessage;
  onReviewOperation: (action: SessionOperationAction) => void;
}): JSX.Element {
  const isUser = message.role === "user";
  const isAssistant = message.role === "assistant";
  const actions = isAssistant ? message.actions ?? [] : [];
  return (
    <MessageFrame
      outbound={isUser}
      label={isUser ? "You" : isAssistant ? "AILA" : "System"}
      timestamp={message.created_at ? new Date(message.created_at).toLocaleTimeString() : ""}
      footer={actions.length > 0 ? (
        <div className="workstream-chat__operations">
          {actions.map((action) => <WorkstreamOperationCard key={action.id} action={action} onReview={onReviewOperation} />)}
        </div>
      ) : undefined}
    >
      {isUser ? <UserText id={message.message_id} text={message.content} /> : isAssistant ? (
        <ResponseText text={message.content} explanation="Generated by AILA in this session." />
      ) : <div className="workstream-chat__system-message" role="status">{message.content}</div>}
    </MessageFrame>
  );
}

function SpecialistMessageRow({ message, title }: { message: Message; title: string }): JSX.Element {
  const isOperator = message.sender_kind === "operator";
  const isSystem = message.sender_kind === "system";
  const isAgent = message.sender_kind === "engine";
  const label = isOperator ? "You" : isAgent ? message.persona_voice ?? title : isSystem
    ? "System"
    : message.sender_id ?? message.sender_kind;
  return (
    <MessageFrame
      outbound={isOperator}
      label={label}
      timestamp={message.created_at ? new Date(message.created_at).toLocaleTimeString() : ""}
    >
      {isOperator ? <UserText id={message.id} text={turnProse(message)} /> : isSystem ? (
        <div className="workstream-chat__system-message" role="status">{turnProse(message)}</div>
      ) : (
        <ResponseText text={turnProse(message)} explanation={isAgent ? `Generated by ${label} on branch ${message.branch_id ?? ""}.` : undefined} />
      )}
      {message.payload_kind !== "text" ? (
        <details className="workstream-chat__payload">
          <summary>{message.payload_kind}</summary>
          <StructuredValue value={message.payload} />
        </details>
      ) : null}
    </MessageFrame>
  );
}

function Transcript({ title, scrollKey, children }: {
  title: string;
  scrollKey: string;
  children: ReactNode;
}): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [scrollKey]);
  return (
    <div
      ref={ref}
      className="workstream-chat__messages"
      role="log"
      aria-live="polite"
      aria-label={`${title} transcript`}
      data-testid="workstream-transcript"
    >
      {children}
    </div>
  );
}

function ChatFrame({
  title,
  empty = false,
  state,
  headerAction,
  onBack,
  children,
  composer,
}: {
  title: string;
  empty?: boolean;
  state?: "loading" | "empty" | "error" | "success";
  headerAction?: ReactNode;
  onBack?: () => void;
  children: ReactNode;
  composer: ReactNode;
}): JSX.Element {
  return (
    <section
      className={`workstream-chat${empty ? " workstream-chat--empty" : ""}${onBack ? " workstream-chat--specialist" : ""}`}
      aria-label={title}
      data-testid="workstream-chat"
      data-state={state ?? (empty ? "empty" : "success")}
    >
      {!empty ? (
        <header className="workstream-chat__header">
          {onBack ? <button type="button" className="workstream-chat__back" onClick={onBack}>← Objective</button> : null}
          <h1 className="workstream-chat__title">{title}</h1>
          {headerAction ? (
            <div className={`workstream-chat__header-actions${onBack ? " workstream-chat__header-actions--specialist" : ""}`}>
              {headerAction}
            </div>
          ) : null}
        </header>
      ) : null}
      {children}
      {composer}
    </section>
  );
}

function Composer({
  id,
  title,
  draft,
  sending,
  disabled = false,
  empty = false,
  placeholder,
  onDraftChange,
  onSend,
}: {
  id: string;
  title: string;
  draft: string;
  sending: boolean;
  disabled?: boolean;
  empty?: boolean;
  placeholder: string;
  onDraftChange: (draft: string) => void;
  onSend: () => void;
}): JSX.Element {
  const trimmed = draft.trim();
  const send = (): void => {
    if (trimmed && !sending && !disabled) onSend();
  };
  return (
    <form
      className={`workstream-chat__composer${empty ? " workstream-chat__composer--empty" : ""}`}
      aria-label={`${title} composer`}
      aria-busy={sending}
      data-testid="workstream-composer"
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      {empty ? <span className="workstream-chat__ai-badge workstream-chat__composer-badge">AI</span> : null}
      <textarea
        className="workstream-chat__input"
        value={draft}
        placeholder={placeholder}
        aria-label={`Message ${title}`}
        data-testid={`workstream-prompt-${id}`}
        disabled={disabled}
        onChange={(event) => onDraftChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          send();
        }}
      />
      <button
        type="submit"
        className="workstream-chat__send"
        aria-label={`Send to ${title}`}
        title={`Send to ${title}`}
        disabled={!trimmed || sending || disabled}
      >
        <span aria-hidden="true">→</span>
      </button>
    </form>
  );
}

function SpecialistPicker({ workstream, onOpenSpecialist }: {
  workstream: Workstream;
  onOpenSpecialist: WorkstreamChatProps["onOpenSpecialist"];
}): JSX.Element | null {
  const investigationId = workstream.bound?.id ?? null;
  const isVr = workstream.moduleId === "vr";
  const isMalware = workstream.moduleId === "malware";
  const vrBranches = useBranches(isVr ? investigationId : null);
  const malwareBranches = useMalwareBranches(isMalware ? investigationId : null);
  const branches = (isMalware ? malwareBranches.data : vrBranches.data) ?? [];
  const [selected, setSelected] = useState("");
  if (!investigationId || (!isVr && !isMalware) || branches.length === 0) return null;
  const selectedId = branches.some((branch) => branch.id === selected) ? selected : branches[0].id;
  return (
    <div className="workstream-chat__branch-picker">
      <label className="workstream-chat__visually-hidden" htmlFor={`specialist-branch-${workstream.id}`}>Specialist</label>
      <select
        id={`specialist-branch-${workstream.id}`}
        aria-label="Specialist"
        value={selectedId}
        onChange={(event) => setSelected(event.target.value)}
      >
        {branches.map((branch) => (
          <option key={branch.id} value={branch.id}>{branch.persona_voice ?? branch.strategy_family ?? branch.id}</option>
        ))}
      </select>
      <button
        type="button"
        onClick={() => {
          const branch = branches.find((candidate) => candidate.id === selectedId);
          if (!branch || !investigationId || (!isVr && !isMalware)) return;
          onOpenSpecialist(workstream.id, {
            title: branch.persona_voice ?? branch.strategy_family ?? branch.id,
            moduleId: isMalware ? "malware" : "vr",
            investigationId,
            branchId: branch.id,
            draft: "",
          });
        }}
      >
        Steer
      </button>
    </div>
  );
}

function ObjectiveChat(props: WorkstreamChatProps): JSX.Element {
  const { workstream, onSessionChange, onDraftChange, onOpenWizard, onOpenXRay } = props;
  const sessionId = workstream.sessionId;
  const draft = workstream.draft;
  const draftRef = useRef(draft);
  const sendKey = `${workstream.id}:objective`;
  const sending = useSending(sendKey);
  const [selectedAction, setSelectedAction] = useState<SessionOperationAction | null>(null);
  const [actionSessionId, setActionSessionId] = useState<string | null>(null);
  const [actionFiles, setActionFiles] = useState<Record<string, OperationBinaryFileMap>>({});
  const [actionSecrets, setActionSecrets] = useState<Record<string, OperationSecretMap>>({});
  const [optimisticMessage, setOptimisticMessage] = useState<SessionMessage | null>(null);
  const [localResponse, setLocalResponse] = useState<SessionMessage | null>(null);
  const [streamingText, setStreamingText] = useState("");
  const [failedAttempt, setFailedAttempt] = useState<{
    content: string;
    sessionId: string | null;
    idempotencyKey: string;
  } | null>(null);
  const optimisticMessageIds = useRef<Set<string>>(new Set());
  const messagesQuery = useSessionMessages(sessionId);
  const createSession = useCreateSession();
  const streamSessionMessage = useStreamSessionMessage(sessionId);
  const messages = messagesQuery.data?.items ?? [];
  draftRef.current = draft;

  const changeDraft = (nextDraft: string): void => {
    draftRef.current = nextDraft;
    onDraftChange(workstream.id, nextDraft);
  };

  const createBoundSession = async (title: string): Promise<string> => {
    const session = await createSession.mutateAsync({ title });
    const defaultTitle = `New · ${moduleLabel(workstream.moduleId)}`;
    onSessionChange(
      workstream.id,
      session.session_id,
      workstream.title === defaultTitle ? session.title : undefined,
    );
    return session.session_id;
  };

  const runSend = async (
    content: string,
    requestedSessionId: string | null,
    idempotencyKey: string = crypto.randomUUID(),
  ): Promise<void> => {
    if (!content || createSession.isPending || !acquireSend(sendKey)) return;
    optimisticMessageIds.current = new Set(messages.map((message) => message.message_id));
    setFailedAttempt(null);
    setLocalResponse(null);
    setStreamingText("");
    setOptimisticMessage({
      message_id: `pending-${workstream.id}`,
      role: "user",
      content,
      created_at: new Date().toISOString(),
    });
    if (draftRef.current.trim() === content) changeDraft("");
    let targetSessionId = requestedSessionId;
    try {
      targetSessionId = targetSessionId ?? await createBoundSession(content.slice(0, 40));
      const returned = await streamSessionMessage.mutateAsync({
        content,
        idempotencyKey,
        sessionId: targetSessionId,
        onToken: (token) => setStreamingText((current) => current + token),
      });
      if (returned.role === "assistant" || returned.role === "system") setLocalResponse(returned);
      setStreamingText("");
    } catch (error) {
      setFailedAttempt({ content, sessionId: targetSessionId, idempotencyKey });
      setLocalResponse(null);
      toast.fail("send message", error);
    } finally {
      releaseSend(sendKey);
    }
  };

  const send = async (): Promise<void> => {
    const content = draftRef.current.trim();
    if (content) await runSend(content, sessionId);
  };

  const openAction = (action: SessionOperationAction, files?: OperationBinaryFileMap, secrets?: OperationSecretMap): void => {
    if (!sessionId) return;
    if (files) setActionFiles((current) => ({ ...current, [action.id]: files }));
    if (secrets) setActionSecrets((current) => ({ ...current, [action.id]: secrets }));
    setActionSessionId(sessionId);
    setSelectedAction(action);
  };

  const closeAction = (): void => {
    setSelectedAction(null);
    setActionSessionId(null);
  };

  const visibleOptimistic = optimisticMessage && !messages.some((message) => (
    !optimisticMessageIds.current.has(message.message_id)
    && message.role === "user"
    && message.content === optimisticMessage.content
  )) ? optimisticMessage : null;
  const visibleLocalResponse = localResponse && !messages.some((message) => message.message_id === localResponse.message_id)
    ? localResponse
    : null;
  const empty = !sessionId && !optimisticMessage && !localResponse && !streamingText;
  const successfulEmpty = messagesQuery.data !== undefined
    && messages.length === 0
    && !visibleOptimistic
    && !visibleLocalResponse
    && !streamingText
    && !sending;
  const chatState = failedAttempt || messagesQuery.isError
    ? "error"
    : (sessionId && messagesQuery.isLoading && !messagesQuery.data) || (sending && !messagesQuery.data)
      ? "loading"
      : empty || successfulEmpty ? "empty" : "success";
  const bound = workstream.bound;
  return (
    <>
      <ChatFrame
        title={workstream.title}
        empty={empty}
        state={chatState}
        headerAction={bound ? (
          <>
            <div className="workstream-chat__specialist-access">
              <SpecialistPicker workstream={workstream} onOpenSpecialist={props.onOpenSpecialist} />
            </div>
            <button type="button" className="workstream-chat__xray" onClick={() => onOpenXRay(bound)}>
              Open X-Ray
            </button>
          </>
        ) : null}
        composer={(
          <Composer
            id={workstream.id}
            title={workstream.title}
            draft={draft}
            sending={sending || createSession.isPending}
            empty={empty}
            placeholder={empty
              ? workstream.moduleId === "vr" ? "Research a vulnerability…" : `Describe a ${moduleLabel(workstream.moduleId)} objective`
              : "Steer research…"}
            onDraftChange={changeDraft}
            onSend={() => void send()}
          />
        )}
      >
        <Transcript
          title={workstream.title}
          scrollKey={`${messages.length}:${visibleOptimistic?.message_id ?? ""}:${visibleLocalResponse?.message_id ?? ""}:${streamingText.length}:${sending}`}
        >
          {messagesQuery.isLoading && !messagesQuery.data ? <div className="workstream-chat__notice" role="status">Loading messages…</div> : null}
          {messagesQuery.isError ? (
            <div className="workstream-chat__notice workstream-chat__notice--error" role="alert">
              <span>Messages unavailable: {apiErrDetail(messagesQuery.error)}</span>
              <button type="button" onClick={() => void messagesQuery.refetch()}>Retry loading messages</button>
            </div>
          ) : null}
          {sessionId && successfulEmpty ? <div className="workstream-chat__notice">No messages yet.</div> : null}
          {messages.map((message) => <SessionMessageRow key={message.message_id} message={message} onReviewOperation={openAction} />)}
          {visibleOptimistic ? (
            <SessionMessageRow key={visibleOptimistic.message_id} message={visibleOptimistic} onReviewOperation={openAction} />
          ) : null}
          {streamingText ? (
            <MessageFrame outbound={false} label="AILA" timestamp="">
              <ResponseText text={streamingText} explanation="AILA is streaming this response." />
              {sending ? <span role="status" aria-label="AILA is working">Working…</span> : null}
            </MessageFrame>
          ) : null}
          {visibleLocalResponse ? (
            <SessionMessageRow key={visibleLocalResponse.message_id} message={visibleLocalResponse} onReviewOperation={openAction} />
          ) : null}
          {sending && !visibleLocalResponse && !streamingText ? <PendingResponse label="AILA" /> : null}
          {failedAttempt ? (
            <div className="workstream-chat__notice workstream-chat__notice--error" role="alert">
              <span>The message could not be completed. The sent text remains above.</span>
              <button
                type="button"
                onClick={() => void runSend(
                  failedAttempt.content,
                  failedAttempt.sessionId,
                  failedAttempt.idempotencyKey,
                )}
              >
                Retry message
              </button>
            </div>
          ) : null}
        </Transcript>
      </ChatFrame>

      {selectedAction && actionSessionId ? (
        <OperationActionDialog
          key={selectedAction.id}
          sessionId={actionSessionId}
          initialAction={selectedAction}
          files={actionFiles[selectedAction.id]}
          onFilesChange={(actionId, files) => setActionFiles((current) => ({ ...current, [actionId]: files }))}
          secrets={actionSecrets[selectedAction.id]}
          onSecretsChange={(actionId, secrets) => setActionSecrets((current) => ({ ...current, [actionId]: secrets }))}
          onReplaceAction={(action, files, secrets) => {
            setActionFiles((current) => {
              const next = { ...current, [action.id]: files };
              delete next[selectedAction.id];
              return next;
            });
            setActionSecrets((current) => {
              const next = { ...current, [action.id]: secrets };
              delete next[selectedAction.id];
              return next;
            });
            setSelectedAction(action);
          }}
          onClose={closeAction}
          onOpenWizard={(wizardId) => {
            closeAction();
            onOpenWizard(wizardId);
          }}
        />
      ) : null}
    </>
  );
}

function SpecialistChat({
  workstream,
  specialist,
  onDraftChange,
  onOpenSpecialist,
  onShowChat,
}: {
  workstream: Workstream;
  specialist: WorkstreamSpecialist;
  onDraftChange: WorkstreamChatProps["onSpecialistDraftChange"];
  onOpenSpecialist: WorkstreamChatProps["onOpenSpecialist"];
  onShowChat: WorkstreamChatProps["onShowChat"];
}): JSX.Element {
  const draft = specialist.draft;
  const draftRef = useRef(draft);
  const sendKey = `${workstream.id}:specialist`;
  const sending = useSending(sendKey);
  const [optimisticText, setOptimisticText] = useState<string | null>(null);
  const optimisticMessageIds = useRef<Set<string>>(new Set());
  const isVr = specialist.moduleId === "vr";
  const isMalware = specialist.moduleId === "malware";
  const investigationId = specialist.investigationId;
  const branchId = specialist.branchId;
  const vrBranches = useBranches(isVr ? investigationId : null);
  const malwareBranches = useMalwareBranches(isMalware ? investigationId : null);
  const branchesQuery = isMalware ? malwareBranches : vrBranches;
  const branchKnown = branchesQuery.data?.some((branch) => branch.id === branchId) ?? false;
  const transcriptId = branchKnown ? investigationId : null;
  const vrMessages = useMessages(isVr ? transcriptId : null);
  const malwareMessages = useMalwareMessages(isMalware ? transcriptId : null);
  const messagesQuery = isMalware ? malwareMessages : vrMessages;
  const postVrMessage = usePostMessage(isVr ? transcriptId : null);
  const postMalwareMessage = usePostMalwareMessage(isMalware ? transcriptId : null);
  const messages = useMemo(
    () => (messagesQuery.data ?? []).filter((message) => message.branch_id === branchId),
    [messagesQuery.data, branchId],
  );
  draftRef.current = draft;

  const send = async (): Promise<void> => {
    const text = draftRef.current.trim();
    if (!text || !branchKnown || !acquireSend(sendKey)) return;
    optimisticMessageIds.current = new Set(messages.map((message) => message.id));
    setOptimisticText(text);
    draftRef.current = "";
    onDraftChange(workstream.id, "");
    try {
      const request = { text, intent: "steering", branchId };
      if (isMalware) await postMalwareMessage.mutateAsync(request);
      else await postVrMessage.mutateAsync(request);
    } catch (error) {
      setOptimisticText(null);
      if (!draftRef.current.trim()) {
        draftRef.current = text;
        onDraftChange(workstream.id, text);
      }
      toast.fail("steer specialist", error);
    } finally {
      releaseSend(sendKey);
    }
  };

  const visibleOptimistic = optimisticText && !messages.some((message) => (
    !optimisticMessageIds.current.has(message.id)
    && message.sender_kind === "operator"
    && turnProse(message) === optimisticText
  )) ? optimisticText : null;
  const specialistState = branchesQuery.isError
    || (branchesQuery.data !== undefined && !branchKnown)
    || (branchKnown && messagesQuery.isError)
    ? "error"
    : (branchesQuery.isLoading && !branchesQuery.data) || (branchKnown && messagesQuery.isLoading && !messagesQuery.data)
      ? "loading"
      : branchKnown && messagesQuery.data && messages.length === 0 && !visibleOptimistic && !sending
        ? "empty"
        : "success";
  return (
    <ChatFrame
      title={specialist.title}
      state={specialistState}
      onBack={() => onShowChat(workstream.id)}
      headerAction={(
        <>
          <SpecialistPicker workstream={workstream} onOpenSpecialist={onOpenSpecialist} />
          <span className="workstream-chat__branch-id">{branchId}</span>
        </>
      )}
      composer={(
        <Composer
          id={`${workstream.id}-${branchId}`}
          title={specialist.title}
          draft={draft}
          sending={sending}
          disabled={!branchKnown}
          placeholder={`Steer ${specialist.title}`}
          onDraftChange={(next) => {
            draftRef.current = next;
            onDraftChange(workstream.id, next);
          }}
          onSend={() => void send()}
        />
      )}
    >
      <Transcript
        title={specialist.title}
        scrollKey={`${messages.length}:${visibleOptimistic ?? ""}:${sending}`}
      >
        {branchesQuery.isLoading && !branchesQuery.data ? <div className="workstream-chat__notice" role="status">Validating branch…</div> : null}
        {branchesQuery.isError ? (
          <div className="workstream-chat__notice workstream-chat__notice--error" role="alert">
            <span>Branch inventory unavailable: {apiErrDetail(branchesQuery.error)}</span>
            <button type="button" onClick={() => void branchesQuery.refetch()}>Retry branch inventory</button>
          </div>
        ) : null}
        {branchesQuery.data !== undefined && !branchKnown ? (
          <div className="workstream-chat__notice workstream-chat__notice--error" role="alert">
            <span>
              Specialist branch unavailable: {branchId} is not present in investigation {investigationId}.
            </span>
            <button type="button" onClick={() => void branchesQuery.refetch()}>Retry specialist branch</button>
          </div>
        ) : null}
        {branchKnown && messagesQuery.isLoading && !messagesQuery.data ? <div className="workstream-chat__notice" role="status">Loading messages…</div> : null}
        {branchKnown && messagesQuery.isError ? (
          <div className="workstream-chat__notice workstream-chat__notice--error" role="alert">
            <span>Messages unavailable: {apiErrDetail(messagesQuery.error)}</span>
            <button type="button" onClick={() => void messagesQuery.refetch()}>Retry loading messages</button>
          </div>
        ) : null}
        {specialistState === "empty" ? <div className="workstream-chat__notice">No messages in this branch yet.</div> : null}
        {messages.map((message) => <SpecialistMessageRow key={message.id} message={message} title={specialist.title} />)}
        {visibleOptimistic ? (
          <MessageFrame outbound label="You" timestamp="">
            <UserText id={`pending-${workstream.id}-${branchId}`} text={visibleOptimistic} />
          </MessageFrame>
        ) : null}
        {sending ? <PendingResponse label={specialist.title} /> : null}
      </Transcript>
    </ChatFrame>
  );
}

export default function WorkstreamChat(props: WorkstreamChatProps): JSX.Element {
  if (props.specialist) {
    return (
      <SpecialistChat
        workstream={props.workstream}
        specialist={props.specialist}
        onDraftChange={props.onSpecialistDraftChange}
        onOpenSpecialist={props.onOpenSpecialist}
        onShowChat={props.onShowChat}
      />
    );
  }
  return <ObjectiveChat {...props} />;
}
