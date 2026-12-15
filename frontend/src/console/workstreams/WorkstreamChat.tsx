import { useCallback, useMemo, useRef, useState, useSyncExternalStore, type JSX, type ReactNode } from "react";
import { AILabel, AILabelContent, Button, IconButton, InlineLoading, InlineNotification, Tag } from "@carbon/react";
import { Close, Pin, PinFilled } from "@carbon/icons-react";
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
  type LayoutAction,
  type LayoutContext,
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
import type { Workstream, WorkstreamPane } from "./model";
import "../ChatConsole.css";
import "./WorkstreamChat.css";

export interface WorkstreamChatProps {
  workstream: Workstream;
  /** An orchestrator or specialist pane. Page panes remain in the page registry. */
  pane: WorkstreamPane;
  onSessionChange: (workstreamId: string, paneId: string, sessionId: string, title?: string) => void;
  onDraftChange: (workstreamId: string, paneId: string, draft: string, expectedDraft?: string) => void;
  onTogglePin?: (workstreamId: string, paneId: string) => void;
  onClose?: (workstreamId: string, paneId: string) => void;
  onLayoutActions: (workstreamId: string, actions: LayoutAction[]) => void;
  onOpenWizard: (wizardId: string) => void;
}

interface PaneSendLock {
  inFlight: boolean;
  listeners: Set<() => void>;
}

// A send belongs to its persisted pane, not to one React mount. Keeping only
// lock state here lets a remounted composer observe an older in-flight send;
// drafts always remain owned by the workstream store.
const paneSendLocks = new Map<string, PaneSendLock>();

function paneSendLock(key: string): PaneSendLock {
  let lock = paneSendLocks.get(key);
  if (!lock) {
    lock = { inFlight: false, listeners: new Set() };
    paneSendLocks.set(key, lock);
  }
  return lock;
}

function usePaneSending(key: string): boolean {
  const subscribe = useCallback((listener: () => void) => {
    const lock = paneSendLock(key);
    lock.listeners.add(listener);
    return () => {
      lock.listeners.delete(listener);
      if (!lock.inFlight && lock.listeners.size === 0) paneSendLocks.delete(key);
    };
  }, [key]);
  const getSnapshot = useCallback(() => paneSendLocks.get(key)?.inFlight ?? false, [key]);
  return useSyncExternalStore(subscribe, getSnapshot);
}

function acquirePaneSend(key: string): boolean {
  const lock = paneSendLock(key);
  if (lock.inFlight) return false;
  lock.inFlight = true;
  for (const listener of lock.listeners) listener();
  return true;
}

function releasePaneSend(key: string): void {
  const lock = paneSendLocks.get(key);
  if (!lock) return;
  lock.inFlight = false;
  for (const listener of lock.listeners) listener();
  if (lock.listeners.size === 0) paneSendLocks.delete(key);
}

function layoutContextFor(workstream: Workstream, sourcePaneId: string): LayoutContext {
  const visiblePanes = workstream.panes.filter((pane) => !pane.minimized);
  const activePaneId = visiblePanes.some((pane) => pane.id === workstream.activePaneId)
    ? workstream.activePaneId ?? sourcePaneId
    : sourcePaneId;
  return {
    workstream_id: workstream.id,
    module_id: workstream.moduleId,
    active_pane_id: activePaneId,
    panes: visiblePanes.map((pane) => ({
      id: pane.id,
      kind: pane.kind,
      title: pane.title,
      module_id: pane.moduleId,
      registry_key: pane.registryKey ?? null,
      section: pane.section ?? null,
      investigation_id: pane.investigationId ?? null,
      branch_id: pane.branchId ?? null,
      pinned: pane.pinned,
    })),
  };
}

function UserText({ id, text }: { id: string; text: string }): JSX.Element {
  return (
    <UserMessageContent
      slotPrefix={id}
      content={{
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      }}
    />
  );
}

function ResponseText({ text, aiExplanation }: { text: string; aiExplanation?: string }): JSX.Element {
  return (
    <div className="workstream-chat__response">
      {aiExplanation ? (
        <AILabel
          kind="inline"
          size="mini"
          aiText="AI"
          textLabel="AI-generated"
          align="bottom-start"
          aria-label="About this AI-generated response"
        >
          <AILabelContent><span>{aiExplanation}</span></AILabelContent>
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
  const actions = isAssistant ? (message.actions ?? []) : [];
  return (
    <MessageFrame
      outbound={isUser}
      label={isUser ? "You" : isAssistant ? "Dante" : "System"}
      timestamp={message.created_at ? new Date(message.created_at).toLocaleTimeString() : ""}
      footer={actions.length > 0 ? (
        <div slot="footer" className="chat-message__operations">
          {actions.map((action) => (
            <OperationActionCard key={action.id} action={action} onReview={onReviewOperation} />
          ))}
        </div>
      ) : undefined}
    >
      {isUser ? <UserText id={message.message_id} text={message.content} /> : isAssistant ? (
        <ResponseText text={message.content} aiExplanation="Generated by Dante in this session." />
      ) : <SystemMessage role="status">{message.content}</SystemMessage>}
    </MessageFrame>
  );
}

function SpecialistMessageRow({ message, pane }: { message: Message; pane: WorkstreamPane }): JSX.Element {
  const isOperator = message.sender_kind === "operator";
  const isSystem = message.sender_kind === "system";
  const isAgent = message.sender_kind === "engine";
  const label = isOperator
    ? "You"
    : isAgent
      ? (message.persona_voice ?? pane.title)
      : isSystem
        ? "System"
        : (message.sender_id ?? message.sender_kind);
  return (
    <MessageFrame
      outbound={isOperator}
      label={label}
      timestamp={message.created_at ? new Date(message.created_at).toLocaleTimeString() : ""}
    >
      {isOperator ? <UserText id={message.id} text={turnProse(message)} /> : isSystem ? (
        <SystemMessage role="status">{turnProse(message)}</SystemMessage>
      ) : (
        <ResponseText
          text={turnProse(message)}
          aiExplanation={isAgent ? `Generated by ${label} on branch ${message.branch_id ?? pane.branchId ?? ""}.` : undefined}
        />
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
  workstreamId,
  pane,
  headerAction,
  onTogglePin,
  onClose,
  children,
  composer,
}: {
  workstreamId: string;
  pane: WorkstreamPane;
  headerAction?: ReactNode;
  onTogglePin?: WorkstreamChatProps["onTogglePin"];
  onClose?: WorkstreamChatProps["onClose"];
  children: ReactNode;
  composer: ReactNode;
}): JSX.Element {
  const pinLabel = `${pane.pinned ? "Unpin" : "Pin"} ${pane.title}`;
  return (
    <ChatShell
      className={`workstream-chat workstream-chat--${pane.kind}`}
      showFrame={false}
      contentMaxWidth={false}
      cornerAll="square"
      messagesAriaLabel={`${pane.title} transcript`}
    >
      <div slot="header" className="workstream-chat__header">
        <span className="workstream-chat__title">{pane.title}</span>
        {pane.kind === "specialist" && pane.branchId ? <Tag size="sm">{pane.branchId}</Tag> : null}
        {headerAction}
        {onTogglePin ? (
          <IconButton
            type="button"
            kind="ghost"
            size="sm"
            label={pinLabel}
            aria-label={pinLabel}
            aria-pressed={pane.pinned}
            onClick={() => onTogglePin(workstreamId, pane.id)}
          >
            {pane.pinned ? <PinFilled size={16} /> : <Pin size={16} />}
          </IconButton>
        ) : null}
        {pane.kind === "specialist" && onClose ? (
          <IconButton
            type="button"
            kind="ghost"
            size="sm"
            label={`Close ${pane.title}`}
            aria-label={`Close ${pane.title}`}
            onClick={() => onClose(workstreamId, pane.id)}
          >
            <Close size={16} />
          </IconButton>
        ) : null}
      </div>
      {children}
      {composer}
    </ChatShell>
  );
}

function Composer({
  pane,
  draft,
  sending,
  disabled = false,
  onDraftChange,
  onSend,
}: {
  pane: WorkstreamPane;
  draft: string;
  sending: boolean;
  disabled?: boolean;
  onDraftChange: (draft: string) => void;
  onSend: () => void;
}): JSX.Element {
  const trimmed = draft.trim();
  return (
    <PromptLineShell slot="input" expanded>
      <PromptLine
        slot="editor"
        content={draft}
        placeholder={pane.kind === "specialist" ? `Steer ${pane.title}` : "Describe an objective"}
        ariaLabel={`Message ${pane.title}`}
        testId={`workstream-prompt-${pane.id}`}
        onChange={(event: CustomEvent<InputChangeEventDetail>) => onDraftChange(event.detail.rawValue)}
        onSendIntent={onSend}
      />
      <InputSendControl
        slot="send-control"
        hasValidInput={trimmed.length > 0 && !disabled}
        disableSend={!trimmed || sending || disabled}
        buttonLabel={`Send to ${pane.title}`}
        onSend={onSend}
      />
    </PromptLineShell>
  );
}

function OrchestratorChat(props: WorkstreamChatProps): JSX.Element {
  const { workstream, pane, onSessionChange, onDraftChange, onLayoutActions, onOpenWizard } = props;
  const sessionId = workstream.sessionId;
  const draft = workstream.draft;
  const draftRef = useRef(draft);
  const sendLockKey = `${workstream.id}:${pane.id}`;
  const sending = usePaneSending(sendLockKey);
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
    onDraftChange(workstream.id, pane.id, nextDraft);
  };

  const createBoundSession = async (title: string): Promise<string> => {
    const session = await createSession.mutateAsync({ title });
    onSessionChange(workstream.id, pane.id, session.session_id, title);
    return session.session_id;
  };

  const send = async (): Promise<void> => {
    const content = draftRef.current.trim();
    if (!content || createSession.isPending || !acquirePaneSend(sendLockKey)) return;
    try {
      const targetSessionId = sessionId ?? (await createBoundSession(content.slice(0, 40)));
      const response = await postSessionMessage.mutateAsync({
        content,
        sessionId: targetSessionId,
        layout_context: layoutContextFor(workstream, pane.id),
      });
      onDraftChange(workstream.id, pane.id, "", content);
      if (response.layout_actions?.length) onLayoutActions(workstream.id, response.layout_actions);
    } catch (error) {
      toast.fail("send message", error);
    } finally {
      releasePaneSend(sendLockKey);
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

  const openAction = (
    action: SessionOperationAction,
    files?: OperationBinaryFileMap,
    secrets?: OperationSecretMap,
  ): void => {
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

  return (
    <>
      <ChatFrame
        workstreamId={workstream.id}
        pane={pane}
        onTogglePin={props.onTogglePin}
        onClose={props.onClose}
        headerAction={(
          <Button
            kind="ghost"
            size="sm"
            className="workstream-chat__operations-button"
            onClick={() => void openCatalog()}
            disabled={sending || createSession.isPending}
          >
            Operations
          </Button>
        )}
        composer={<Composer pane={pane} draft={draft} sending={sending || createSession.isPending} onDraftChange={changeDraft} onSend={() => void send()} />}
      >
        <MessagesShell
          key={sessionId ?? `${workstream.id}:${pane.id}:new`}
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
  workstreamId,
  pane,
  investigationId,
  branchId,
  onDraftChange,
  onTogglePin,
  onClose,
}: {
  workstreamId: string;
  pane: WorkstreamPane;
  investigationId: string;
  branchId: string;
  onDraftChange: WorkstreamChatProps["onDraftChange"];
  onTogglePin?: WorkstreamChatProps["onTogglePin"];
  onClose?: WorkstreamChatProps["onClose"];
}): JSX.Element {
  const draft = pane.draft ?? "";
  const draftRef = useRef(draft);
  const sendLockKey = `${workstreamId}:${pane.id}`;
  const sending = usePaneSending(sendLockKey);
  const isVr = pane.moduleId === "vr";
  const isMalware = pane.moduleId === "malware";
  const supportedModule = isVr || isMalware;
  const vrBranches = useBranches(isVr ? investigationId : null);
  const malwareBranches = useMalwareBranches(isMalware ? investigationId : null);
  const branchesQuery = isMalware ? malwareBranches : vrBranches;
  const branchKnown = supportedModule && (branchesQuery.data?.some((branch) => branch.id === branchId) ?? false);
  const transcriptInvestigationId = branchKnown ? investigationId : null;
  const vrMessages = useMessages(isVr ? transcriptInvestigationId : null);
  const malwareMessages = useMalwareMessages(isMalware ? transcriptInvestigationId : null);
  const messagesQuery = isMalware ? malwareMessages : vrMessages;
  const postVrMessage = usePostMessage(isVr ? transcriptInvestigationId : null);
  const postMalwareMessage = usePostMalwareMessage(isMalware ? transcriptInvestigationId : null);
  const messages = useMemo(
    () => (messagesQuery.data ?? []).filter((message) => message.branch_id === branchId),
    [messagesQuery.data, branchId],
  );
  draftRef.current = draft;

  const changeDraft = (nextDraft: string): void => {
    draftRef.current = nextDraft;
    onDraftChange(workstreamId, pane.id, nextDraft);
  };

  const send = async (): Promise<void> => {
    const text = draftRef.current.trim();
    if (!text || !branchKnown || !acquirePaneSend(sendLockKey)) return;
    try {
      const request = { text, intent: "steering", branchId };
      if (isMalware) await postMalwareMessage.mutateAsync(request);
      else if (isVr) await postVrMessage.mutateAsync(request);
      else return;
      onDraftChange(workstreamId, pane.id, "", text);
    } catch (error) {
      toast.fail("steer specialist", error);
    } finally {
      releasePaneSend(sendLockKey);
    }
  };

  const branchLoading = supportedModule && branchesQuery.isLoading && !branchesQuery.data;
  const branchUnavailable = supportedModule && branchesQuery.data !== undefined && !branchKnown;

  return (
    <ChatFrame
      workstreamId={workstreamId}
      pane={pane}
      onTogglePin={onTogglePin}
      onClose={onClose}
      composer={(
        <Composer
          pane={pane}
          draft={draft}
          sending={sending}
          disabled={!branchKnown}
          onDraftChange={changeDraft}
          onSend={() => void send()}
        />
      )}
    >
      <MessagesShell
        key={`${pane.moduleId}:${investigationId}:${branchId}`}
        slot="messages"
        topHandleLabel="Previous messages"
        bottomHandleLabel="Latest messages"
        scrollDownButtonLabel="Scroll to latest messages"
      >
        {!supportedModule ? (
          <InlineNotification slot="notifications" kind="error" title="Specialist module unavailable" hideCloseButton />
        ) : null}
        {branchLoading ? <InlineLoading slot="notifications" description="Validating branch" /> : null}
        {supportedModule && branchesQuery.isError ? (
          <InlineNotification slot="notifications" kind="error" title="Branch inventory unavailable" hideCloseButton />
        ) : null}
        {branchUnavailable ? (
          <InlineNotification slot="notifications" kind="error" title="Specialist branch unavailable" hideCloseButton />
        ) : null}
        {branchKnown && messagesQuery.isLoading && !messagesQuery.data ? (
          <InlineLoading slot="notifications" description="Loading messages" />
        ) : null}
        {branchKnown && messagesQuery.isError && !messagesQuery.data ? (
          <InlineNotification slot="notifications" kind="error" title="Messages unavailable" hideCloseButton />
        ) : null}
        {messages.map((message) => <SpecialistMessageRow key={message.id} message={message} pane={pane} />)}
        {sending ? <InlineLoading slot="processing" description="Sending" /> : null}
      </MessagesShell>
    </ChatFrame>
  );
}

export default function WorkstreamChat(props: WorkstreamChatProps): JSX.Element {
  const { pane } = props;
  if (pane.kind === "specialist") {
    if (!pane.investigationId || !pane.branchId) {
      return (
        <div className="workstream-chat workstream-chat--unbound">
          <InlineNotification kind="error" title="Specialist requires an investigation and branch" hideCloseButton />
        </div>
      );
    }
    return (
      <SpecialistChat
        workstreamId={props.workstream.id}
        pane={pane}
        investigationId={pane.investigationId}
        branchId={pane.branchId}
        onDraftChange={props.onDraftChange}
        onTogglePin={props.onTogglePin}
        onClose={props.onClose}
      />
    );
  }
  if (pane.kind !== "orchestrator") throw new Error("WorkstreamChat cannot render a page pane.");
  return <OrchestratorChat {...props} />;
}
