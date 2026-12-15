import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type JSX,
  type KeyboardEvent,
} from "react";

import type { SessionOperationAction } from "../api/operations";
import {
  useCreateSession,
  usePostSessionMessage,
  useSessionMessages,
  useSessions,
  type SessionMessage,
} from "../api/sessions";
import { useChatSession } from "./chatSessionStore";
import type { ChatConsoleProps } from "./contract";
import "./ChatConsole.css";
import OperationActionCard from "./chat/OperationActionCard";
import OperationActionDialog from "./chat/OperationActionDialog";
import OperationCatalog from "./chat/OperationCatalog";
import type { OperationBinaryFileMap } from "./chat/operationBinary";
import type { OperationSecretMap } from "./chat/operationSecrets";
import { shortCaseId } from "./ids";
import { toast } from "./toast";
import { wizardsForModule } from "./wizards";

/* ChatConsole renders only durable generic operation actions. Catalog and
 * module behavior stay behind operation descriptors; adding a module never
 * adds a dispatch branch here. */

const BOTTOM_SLACK_PX = 40;

const ADV_SUGGESTIONS: readonly string[] = [
  "what operations are available?",
  "find read operations for this module",
  "show pending operation approvals",
];

const BASIC_SUGGESTIONS: readonly string[] = [
  "what can you do?",
  "show available operations",
  "find an operation to create an investigation",
];

type ChipTone = "info" | "ok" | "warn" | "acc" | "sig" | "mut";

interface RowProps {
  who: "you" | "dante";
  meta: string;
  body: string;
  chips: Array<{ label: string; tone: ChipTone }>;
  actions: SessionOperationAction[];
}

function renderRow(
  key: string,
  row: RowProps,
  onReviewOperation: (action: SessionOperationAction) => void,
): JSX.Element {
  const you = row.who === "you";
  return (
    <div key={key} className={`chat-message chat-message--${you ? "you" : "dante"}`}>
      <div className="chat-message__meta">
        <span className="chat-message__tag">{row.who}</span>
        <span className="chat-message__stamp">{row.meta}</span>
      </div>
      <div className="chat-message__bubble">{row.body}</div>
      {row.chips.length > 0 ? (
        <div className="chat-message__chips">
          {row.chips.map((chip, index) => (
            <span key={`${chip.label}-${index}`} className={`chat-chip chat-chip--${chip.tone}`}>
              {chip.label}
            </span>
          ))}
        </div>
      ) : null}
      {!you && row.actions.length > 0 ? (
        <div className="chat-message__operations">
          {row.actions.map((action) => (
            <OperationActionCard key={action.id} action={action} onReview={onReviewOperation} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function bindSessionMessage(message: SessionMessage): RowProps {
  return {
    who: message.role === "user" ? "you" : "dante",
    meta: message.created_at ? new Date(message.created_at).toLocaleTimeString() : "",
    body: message.content,
    chips: message.role === "assistant" ? [{ label: "dante", tone: "acc" }] : [],
    actions: message.actions ?? [],
  };
}

export default function ChatConsole(props: ChatConsoleProps): JSX.Element {
  const { mode, moduleId, investigationId, onToggleMode, onOpenIntake, onOpenWizard, onOpenXray, dockOpen } = props;
  const adv = mode === "advanced";
  const [draft, setDraft] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [selectedAction, setSelectedAction] = useState<SessionOperationAction | null>(null);
  const [actionFiles, setActionFiles] = useState<Record<string, OperationBinaryFileMap>>({});
  const [actionSecrets, setActionSecrets] = useState<Record<string, OperationSecretMap>>({});
  const [sending, setSending] = useState(false);
  const threadRef = useRef<HTMLDivElement | null>(null);
  const scrolledKey = useRef<string | null>(null);
  const pinnedToBottom = useRef(true);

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

  const scrollKey = `${activeSessionId ?? ""}|${mode}`;
  const messagesData = sessionMessagesQ.data;
  useLayoutEffect(() => {
    const element = threadRef.current;
    if (!element) return;
    if (scrolledKey.current !== scrollKey) {
      if (!messagesData) return;
      scrolledKey.current = scrollKey;
      pinnedToBottom.current = true;
      element.scrollTop = element.scrollHeight;
      return;
    }
    if (pinnedToBottom.current) element.scrollTop = element.scrollHeight;
  }, [scrollKey, messagesData]);

  const onThreadScroll = (): void => {
    const element = threadRef.current;
    if (!element) return;
    pinnedToBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight <= BOTTOM_SLACK_PX;
  };

  const bindLabel = investigationId ? shortCaseId(moduleId, investigationId) : moduleId;
  const promptGlyph = adv ? `${moduleId}:` : ">";
  const placeholder = adv
    ? `ask about ${bindLabel} \u2014 evidence or next operation\u2026`
    : "describe a task or ask the platform assistant\u2026";
  const modeLabel = adv ? "advanced \u25be" : "basic \u25be";
  const suggestions = adv ? ADV_SUGGESTIONS : BASIC_SUGGESTIONS;
  const trimmed = draft.trim();
  const canSend = trimmed.length > 0 && !sending;

  const doSend = (): void => {
    if (!canSend) return;
    const content = trimmed;
    setSending(true);
    const failSend = (error: unknown): void => {
      setSending(false);
      toast.fail("send message", error);
    };
    const post = (sessionId?: string): void => {
      postSessionMessage.mutate(
        { content, sessionId },
        {
          onSuccess: () => {
            setSending(false);
            setDraft((current) => (current.trim() === content ? "" : current));
          },
          onError: failSend,
        },
      );
    };
    if (!activeSessionId) {
      createSession.mutate(
        { title: content.slice(0, 40) },
        {
          onSuccess: (session) => {
            setActiveSessionId(session.session_id);
            post(session.session_id);
          },
          onError: failSend,
        },
      );
      return;
    }
    post(undefined);
  };

  const handleNewChat = (): void => {
    createSession.mutate(
      { title: "New Conversation" },
      {
        onSuccess: (session) => {
          setActiveSessionId(session.session_id);
          setDraft("");
          setSelectedAction(null);
          setCatalogOpen(false);
          setActionFiles({});
          setActionSecrets({});
        },
        onError: (error) => toast.fail("new chat", error),
      },
    );
  };

  const openCatalog = (): void => {
    if (activeSessionId) {
      setCatalogOpen(true);
      return;
    }
    createSession.mutate(
      { title: "Operations" },
      {
        onSuccess: (session) => {
          setActiveSessionId(session.session_id);
          setCatalogOpen(true);
        },
        onError: (error) => toast.fail("open operation catalog", error),
      },
    );
  };

  const openAction = (
    action: SessionOperationAction,
    files?: OperationBinaryFileMap,
    secrets?: OperationSecretMap,
  ): void => {
    if (files) setActionFiles((current) => ({ ...current, [action.id]: files }));
    if (secrets) setActionSecrets((current) => ({ ...current, [action.id]: secrets }));
    setSelectedAction(action);
    setCatalogOpen(false);
  };

  const publishSessionId = useChatSession((state) => state.setSessionId);
  useEffect(() => {
    publishSessionId(chatSessionId ?? null);
  }, [chatSessionId, publishSessionId]);

  const onKey = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      doSend();
    }
  };

  let threadContent: JSX.Element | JSX.Element[];
  if (sessionMessagesQ.isLoading && !sessionMessagesQ.data) {
    threadContent = <div key="_load" className="chat-console__empty">connecting to assistant session...</div>;
  } else if (sessionMessagesQ.isError && !sessionMessagesQ.data) {
    threadContent = <div key="_error" className="chat-console__empty" role="alert">assistant session is unavailable.</div>;
  } else {
    threadContent = sessionMessages.map((message) => renderRow(message.message_id, bindSessionMessage(message), openAction));
  }

  return (
    <div className="chat-console">
      <div className="chat-console__bar">
        <span className="chat-console__bar-dot" />
        <span className="chat-console__bar-label">dante</span>
        <span aria-hidden="true" className="chat-console__bar-hatch" />
        <button
          type="button"
          onClick={openCatalog}
          disabled={createSession.isPending}
          className="chat-console__new-chat"
        >operations</button>
        <button
          type="button"
          onClick={handleNewChat}
          title="Start a fresh chat session"
          className="chat-console__new-chat"
        >+ new chat</button>
        {adv && investigationId && onOpenXray ? (
          <button type="button" onClick={onOpenXray} className="chat-console__xray">x-ray {"\u25b8"}</button>
        ) : null}
      </div>

      <div ref={threadRef} className="chat-console__thread" onScroll={onThreadScroll}>
        {threadContent}
      </div>

      <div className={dockOpen ? "chat-console__composer-wrap chat-console__composer-wrap--docked" : "chat-console__composer-wrap"}>
        <div className="chat-console__suggestions">
          {!adv ? (
            <button type="button" onClick={() => onOpenIntake()} className="chat-console__suggestion chat-console__suggestion--accent">
              {"\uff0b new investigation"}
            </button>
          ) : null}
          {wizardsForModule(moduleId).length > 0 ? (
            <span className="chat-console__wizard-picker">
              <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={pickerOpen}
                onClick={() => setPickerOpen((value) => !value)}
                className="chat-console__suggestion chat-console__suggestion--accent"
              >{"\uff0b open wizard \u25be"}</button>
              {pickerOpen ? (
                <div role="menu" className="chat-console__wizard-menu">
                  {wizardsForModule(moduleId).map((wizard) => (
                    <button
                      key={wizard.id}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setPickerOpen(false);
                        onOpenWizard(wizard.id);
                      }}
                      className="chat-console__wizard-option"
                    >
                      <span className="chat-console__wizard-label">{wizard.label}</span>
                      <span className="chat-console__wizard-purpose">{wizard.purpose}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </span>
          ) : null}
          {suggestions.map((suggestion) => (
            <button
              key={suggestion}
              type="button"
              onClick={() => setDraft(suggestion)}
              className="chat-console__suggestion"
            >{suggestion}</button>
          ))}
        </div>
        <div className="chat-console__composer">
          <span className="chat-console__prompt">{promptGlyph}</span>
          <input
            value={draft}
            onChange={(event: ChangeEvent<HTMLInputElement>) => setDraft(event.target.value)}
            onKeyDown={onKey}
            placeholder={placeholder}
            className="shell-text-input chat-console__input"
          />
          <button
            type="button"
            onClick={onToggleMode}
            className={adv ? "chat-console__mode chat-console__mode--advanced" : "chat-console__mode"}
          >{modeLabel}</button>
          <button type="button" onClick={doSend} disabled={!canSend} className="chat-console__send">
            <span className="chat-console__send-label">{sending ? "sending..." : "send"}</span>
            <span className="chat-console__send-arrow">{"\u25b8"}</span>
          </button>
        </div>
      </div>

      {catalogOpen && chatSessionId ? (
        <OperationCatalog sessionId={chatSessionId} onClose={() => setCatalogOpen(false)} onOpenAction={openAction} />
      ) : null}
      {selectedAction && chatSessionId ? (
        <OperationActionDialog
          key={selectedAction.id}
          sessionId={chatSessionId}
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
          onClose={() => setSelectedAction(null)}
          onOpenWizard={(wizardId) => {
            setSelectedAction(null);
            onOpenWizard(wizardId);
          }}
        />
      ) : null}
    </div>
  );
}
