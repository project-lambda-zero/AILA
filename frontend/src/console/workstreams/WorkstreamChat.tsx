import { useCallback, useMemo, useRef, useState, useSyncExternalStore, type JSX, type ReactNode } from "react";
import { AILabel, AILabelContent, Button, InlineLoading, InlineNotification, Select, SelectItem, Tag } from "@carbon/react";
import { ArrowLeft } from "@carbon/icons-react";
import ChatShell from "@carbon/ai-chat-components/es/react/chat-shell.js";
import InputSendControl from "@carbon/ai-chat-components/es/react/input-send-control.js";
import Markdown from "@carbon/ai-chat-components/es/react/markdown.js";
import MessageByline from "@carbon/ai-chat-components/es/react/message-byline.js";
import MessageItemShell from "@carbon/ai-chat-components/es/react/message-item-shell.js";
import MessagesShell from "@carbon/ai-chat-components/es/react/messages-shell.js";
import PromptLine from "@carbon/ai-chat-components/es/react/prompt-line.js";
import PromptLineShell from "@carbon/ai-chat-components/es/react/prompt-line-shell.js";
import SystemMessage from "@carbon/ai-chat-components/es/react/system-message.js";
import UserMessageContent from "@carbon/ai-chat-components/es/react/user-message-content.js";
import type { InputChangeEventDetail } from "@carbon/ai-chat-components/es/components/prompt-line/src/types.js";

import { useBranches, useMessages, usePostMessage } from "../../api/hooks";
import { useMalwareBranches, useMalwareMessages, usePostMalwareMessage } from "../../api/malwareHooks";
import type { SessionOperationAction } from "../../api/operations";
import {
  useCreateSession,
  usePostSessionMessage,
  useSessionMessages,
  type SessionMessage,
} from "../../api/sessions";
import type { Message } from "../../api/types";
import OperationActionCard from "../chat/OperationActionCard";
import OperationActionDialog from "../chat/OperationActionDialog";
import OperationCatalog from "../chat/OperationCatalog";
import type { OperationBinaryFileMap } from "../chat/operationBinary";
import type { OperationSecretMap } from "../chat/operationSecrets";
import StructuredValue from "../pages/StructuredValue";
import { turnProse } from "../pages/xray/parsers";
import { toast } from "../toast";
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
  return (
    <UserMessageContent
      slotPrefix={id}
      content={{ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] }}
    />
  );
}

function ResponseText({ text, explanation }: { text: string; explanation?: string }): JSX.Element {
  return (
    <div className="workstream-chat__response">
      {explanation ? (
        <AILabel
          kind="inline"
          size="mini"
          aiText="AI"
          textLabel="AI-generated"
          align="bottom-start"
          aria-label="About this AI-generated response"
        >
          <AILabelContent><span>{explanation}</span></AILabelContent>
        </AILabel>
      ) : null}
      <Markdown markdown={text} sanitizeHTML />
    </div>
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
    <MessageItemShell rowType={outbound ? "request" : "response"} hideAvatar>
      <MessageByline slot="byline" label={label} timestamp={timestamp} />
      {children}
      {footer}
    </MessageItemShell>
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
      label={isUser ? "You" : isAssistant ? "Dante" : "System"}
      timestamp={message.created_at ? new Date(message.created_at).toLocaleTimeString() : ""}
      footer={actions.length > 0 ? (
        <div slot="footer" className="chat-message__operations">
          {actions.map((action) => <OperationActionCard key={action.id} action={action} onReview={onReviewOperation} />)}
        </div>
      ) : undefined}
    >
      {isUser ? <UserText id={message.message_id} text={message.content} /> : isAssistant ? (
        <ResponseText text={message.content} explanation="Generated by Dante in this session." />
      ) : <SystemMessage role="status">{message.content}</SystemMessage>}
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
        <SystemMessage role="status">{turnProse(message)}</SystemMessage>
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

function ChatFrame({
  title,
  empty = false,
  headerAction,
  onBack,
  children,
  composer,
}: {
  title: string;
  empty?: boolean;
  headerAction?: ReactNode;
  onBack?: () => void;
  children: ReactNode;
  composer: ReactNode;
}): JSX.Element {
  return (
    <ChatShell
      className={`workstream-chat${empty ? " workstream-chat--empty" : ""}`}
      showFrame={false}
      contentMaxWidth={false}
      cornerAll="square"
      messagesAriaLabel={`${title} transcript`}
    >
      <div slot="header" className="workstream-chat__header">
        {onBack ? <Button kind="ghost" size="sm" renderIcon={ArrowLeft} onClick={onBack}>Objective</Button> : null}
        <span className="workstream-chat__title">{title}</span>
        {headerAction}
      </div>
      {children}
      {composer}
    </ChatShell>
  );
}

function Composer({
  id,
  title,
  draft,
  sending,
  disabled = false,
  placeholder,
  onDraftChange,
  onSend,
}: {
  id: string;
  title: string;
  draft: string;
  sending: boolean;
  disabled?: boolean;
  placeholder: string;
  onDraftChange: (draft: string) => void;
  onSend: () => void;
}): JSX.Element {
  const trimmed = draft.trim();
  return (
    <PromptLineShell slot="input" expanded>
      <PromptLine
        slot="editor"
        content={draft}
        placeholder={placeholder}
        ariaLabel={`Message ${title}`}
        testId={`workstream-prompt-${id}`}
        onChange={(event: CustomEvent<InputChangeEventDetail>) => onDraftChange(event.detail.rawValue)}
        onSendIntent={onSend}
      />
      <InputSendControl
        slot="send-control"
        hasValidInput={trimmed.length > 0 && !disabled}
        disableSend={!trimmed || sending || disabled}
        buttonLabel={`Send to ${title}`}
        onSend={onSend}
      />
    </PromptLineShell>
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
      <Select
        inline
        size="sm"
        id={`specialist-branch-${workstream.id}`}
        labelText="Specialist"
        value={selectedId}
        onChange={(event) => setSelected(event.target.value)}
      >
        {branches.map((branch) => (
          <SelectItem key={branch.id} value={branch.id} text={branch.persona_voice ?? branch.strategy_family ?? branch.id} />
        ))}
      </Select>
      <Button
        kind="ghost"
        size="sm"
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
      </Button>
    </div>
  );
}

function ObjectiveChat(props: WorkstreamChatProps): JSX.Element {
  const { workstream, onSessionChange, onDraftChange, onOpenWizard } = props;
  const sessionId = workstream.sessionId;
  const draft = workstream.draft;
  const draftRef = useRef(draft);
  const sendKey = `${workstream.id}:objective`;
  const sending = useSending(sendKey);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [selectedAction, setSelectedAction] = useState<SessionOperationAction | null>(null);
  const [actionSessionId, setActionSessionId] = useState<string | null>(null);
  const [actionFiles, setActionFiles] = useState<Record<string, OperationBinaryFileMap>>({});
  const [actionSecrets, setActionSecrets] = useState<Record<string, OperationSecretMap>>({});
  const messagesQuery = useSessionMessages(sessionId);
  const createSession = useCreateSession();
  const postSessionMessage = usePostSessionMessage(sessionId);
  const messages = messagesQuery.data?.items ?? [];
  draftRef.current = draft;

  const changeDraft = (nextDraft: string): void => {
    draftRef.current = nextDraft;
    onDraftChange(workstream.id, nextDraft);
  };

  const createBoundSession = async (title: string): Promise<string> => {
    const session = await createSession.mutateAsync({ title });
    onSessionChange(workstream.id, session.session_id, title);
    return session.session_id;
  };

  const send = async (): Promise<void> => {
    const content = draftRef.current.trim();
    if (!content || createSession.isPending || !acquireSend(sendKey)) return;
    try {
      const targetSessionId = sessionId ?? await createBoundSession(content.slice(0, 40));
      await postSessionMessage.mutateAsync({ content, sessionId: targetSessionId });
      onDraftChange(workstream.id, "", content);
    } catch (error) {
      toast.fail("send message", error);
    } finally {
      releaseSend(sendKey);
    }
  };

  const openCatalog = async (): Promise<void> => {
    if (sending || createSession.isPending) return;
    try {
      if (!sessionId) await createBoundSession("Operations");
      setCatalogOpen(true);
    } catch (error) {
      toast.fail("open operation catalog", error);
    }
  };

  const openAction = (action: SessionOperationAction, files?: OperationBinaryFileMap, secrets?: OperationSecretMap): void => {
    if (!sessionId) return;
    if (files) setActionFiles((current) => ({ ...current, [action.id]: files }));
    if (secrets) setActionSecrets((current) => ({ ...current, [action.id]: secrets }));
    setActionSessionId(sessionId);
    setSelectedAction(action);
    setCatalogOpen(false);
  };

  const closeAction = (): void => {
    setSelectedAction(null);
    setActionSessionId(null);
  };

  const empty = !sessionId;
  return (
    <>
      <ChatFrame
        title={workstream.title}
        empty={empty}
        headerAction={(
          <>
            <SpecialistPicker workstream={workstream} onOpenSpecialist={props.onOpenSpecialist} />
            <Button kind="ghost" size="sm" onClick={() => void openCatalog()} disabled={sending || createSession.isPending}>
              Operations
            </Button>
            <Button
              kind="ghost"
              size="sm"
              disabled={sending || createSession.isPending}
              onClick={() => {
                void createBoundSession("New Conversation").then(() => {
                  closeAction();
                  setCatalogOpen(false);
                }).catch((error: unknown) => toast.fail("new chat", error));
              }}
            >
              New chat
            </Button>
          </>
        )}
        composer={(
          <Composer
            id={workstream.id}
            title={workstream.title}
            draft={draft}
            sending={sending || createSession.isPending}
            placeholder={`Describe a ${workstream.moduleId} objective`}
            onDraftChange={changeDraft}
            onSend={() => void send()}
          />
        )}
      >
        <MessagesShell
          key={sessionId ?? `${workstream.id}:new`}
          slot="messages"
          topHandleLabel="Previous messages"
          bottomHandleLabel="Latest messages"
          scrollDownButtonLabel="Scroll to latest messages"
        >
          {messagesQuery.isLoading && !messagesQuery.data ? <InlineLoading slot="notifications" description="Loading messages" /> : null}
          {messagesQuery.isError && !messagesQuery.data ? (
            <InlineNotification slot="notifications" kind="error" title="Messages unavailable" hideCloseButton />
          ) : null}
          {messages.map((message) => <SessionMessageRow key={message.message_id} message={message} onReviewOperation={openAction} />)}
          {sending ? <InlineLoading slot="processing" description="Sending" /> : null}
        </MessagesShell>
      </ChatFrame>

      {catalogOpen && sessionId ? (
        <OperationCatalog sessionId={sessionId} onClose={() => setCatalogOpen(false)} onOpenAction={openAction} />
      ) : null}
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
  onShowChat,
}: {
  workstream: Workstream;
  specialist: WorkstreamSpecialist;
  onDraftChange: WorkstreamChatProps["onSpecialistDraftChange"];
  onShowChat: WorkstreamChatProps["onShowChat"];
}): JSX.Element {
  const draft = specialist.draft;
  const draftRef = useRef(draft);
  const sendKey = `${workstream.id}:specialist`;
  const sending = useSending(sendKey);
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
    try {
      const request = { text, intent: "steering", branchId };
      if (isMalware) await postMalwareMessage.mutateAsync(request);
      else await postVrMessage.mutateAsync(request);
      onDraftChange(workstream.id, "", text);
    } catch (error) {
      toast.fail("steer specialist", error);
    } finally {
      releaseSend(sendKey);
    }
  };

  return (
    <ChatFrame
      title={specialist.title}
      onBack={() => onShowChat(workstream.id)}
      headerAction={<Tag size="sm">{branchId}</Tag>}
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
      <MessagesShell
        key={`${specialist.moduleId}:${investigationId}:${branchId}`}
        slot="messages"
        topHandleLabel="Previous messages"
        bottomHandleLabel="Latest messages"
        scrollDownButtonLabel="Scroll to latest messages"
      >
        {branchesQuery.isLoading && !branchesQuery.data ? <InlineLoading slot="notifications" description="Validating branch" /> : null}
        {branchesQuery.isError ? <InlineNotification slot="notifications" kind="error" title="Branch inventory unavailable" hideCloseButton /> : null}
        {branchesQuery.data !== undefined && !branchKnown ? (
          <InlineNotification slot="notifications" kind="error" title="Specialist branch unavailable" hideCloseButton />
        ) : null}
        {branchKnown && messagesQuery.isLoading && !messagesQuery.data ? <InlineLoading slot="notifications" description="Loading messages" /> : null}
        {branchKnown && messagesQuery.isError && !messagesQuery.data ? (
          <InlineNotification slot="notifications" kind="error" title="Messages unavailable" hideCloseButton />
        ) : null}
        {messages.map((message) => <SpecialistMessageRow key={message.id} message={message} title={specialist.title} />)}
        {sending ? <InlineLoading slot="processing" description="Sending" /> : null}
      </MessagesShell>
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
        onShowChat={props.onShowChat}
      />
    );
  }
  return <ObjectiveChat {...props} />;
}
