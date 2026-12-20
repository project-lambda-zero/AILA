import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type JSX,
  type ReactNode,
} from "react";
import {
  AssistantRuntimeProvider,
  useAuiState,
  useExternalMessageConverter,
  useExternalStoreRuntime,
  type AppendMessage,
  type ExternalStoreThreadData,
  type ExternalStoreThreadListAdapter,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { ArrowLeft, Menu, X } from "lucide-react";

import { Thread } from "@/components/assistant-ui/elements/thread.aui";
import { ThreadList } from "@/components/assistant-ui/elements/thread-list.aui";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useBranches, useMessages, usePostMessage } from "../../api/hooks";
import { ApiError } from "../../api/client";
import { useMalwareBranches, useMalwareMessages, usePostMalwareMessage } from "../../api/malwareHooks";
import { apiErrDetail } from "../../api/parse";
import type { SessionOperationAction } from "../../api/operations";
import {
  useCreateSession,
  useDeleteSession,
  useSession,
  useSessions,
  useStreamSessionMessage,
  useSessionMessageHistory,
  useUpdateSession,
  exportSession,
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
import type { Workstream, WorkstreamSpecialist } from "./model";
import type { BoundInvestigation } from "../contract";
import "../ChatConsole.css";
import "./WorkstreamChat.css";

export interface WorkstreamChatProps {
  workstream: Workstream;
  specialist?: WorkstreamSpecialist | null;
  onSessionChange: (workstreamId: string, sessionId: string | null, title?: string) => void;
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

// Sending survives a tab switch; no abort signal is tied to this component's lifetime.
const sendLocks = new Map<string, SendLock>();
const activeSpecialistContexts = new Map<string, string>();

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
    <Card
      size="sm"
      role="article"
      className="workstream-chat__operation"
      data-operation-id={action.operation_id}
      data-status={action.status}
      aria-label={`Operation ${action.label}`}
    >
      <CardHeader className="workstream-chat__operation-head">
        <CardTitle className="workstream-chat__operation-title">{action.label}</CardTitle>
        <Badge
          variant={["failed", "error"].includes(action.status) ? "destructive" : "secondary"}
          className="workstream-chat__operation-progress"
        >
          {operationProgress(action)}
        </Badge>
      </CardHeader>
      <CardContent className="workstream-chat__operation-stages">{operationStages(action)}</CardContent>
      <CardFooter className="border-t-0 bg-transparent p-3 pt-0">
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={`View operation ${action.label}`}
          onClick={() => onReview(action)}
        >
          Review operation
        </Button>
      </CardFooter>
    </Card>
  );
}

const ReviewOperationContext = createContext<(action: SessionOperationAction) => void>(() => undefined);

function WorkstreamMessageExtras(): JSX.Element | null {
  const actions = useAuiState((state) => state.message.metadata.custom.sessionActions) as SessionOperationAction[] | undefined;
  const payloadKind = useAuiState((state) => state.message.metadata.custom.specialistPayloadKind) as string | undefined;
  const payload = useAuiState((state) => state.message.metadata.custom.specialistPayload) as Record<string, unknown> | undefined;
  const pending = useAuiState((state) => state.message.metadata.custom.workstreamPending) === true;
  const hasText = useAuiState((state) => state.message.metadata.custom.workstreamHasText) === true;
  const workingLabel = useAuiState((state) => state.message.metadata.custom.workstreamWorkingLabel) as string | undefined;
  const onReview = useContext(ReviewOperationContext);

  if (!actions?.length && (!payloadKind || payloadKind === "text") && !(pending && hasText)) return null;
  return (
    <div className="workstream-chat__message-extras">
      {pending && hasText ? (
        <span className="workstream-chat__working" role="status" aria-label={workingLabel ?? "Assistant is working"}>
          Working…
        </span>
      ) : null}
      {actions?.length ? (
        <div className="workstream-chat__operations">
          {actions.map((action) => <WorkstreamOperationCard key={action.id} action={action} onReview={onReview} />)}
        </div>
      ) : null}
      {payloadKind && payloadKind !== "text" ? (
        <Accordion className="workstream-chat__payload">
          <AccordionItem value="payload" className="border-0">
            <AccordionTrigger className="min-h-8 py-1 text-xs text-muted-foreground hover:no-underline">
              {payloadKind}
            </AccordionTrigger>
            <AccordionContent className="max-w-full overflow-auto pb-2">
              <StructuredValue value={payload ?? {}} />
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      ) : null}
    </div>
  );
}

interface WorkstreamMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  createdAt?: Date;
  pending?: boolean;
  optimistic?: boolean;
  actions?: SessionOperationAction[];
  payloadKind?: string;
  payload?: Record<string, unknown>;
  workingLabel?: string;
}

function optionalDate(value: string | null | undefined): Date | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function sessionMessage(message: SessionMessage): WorkstreamMessage {
  return {
    id: message.message_id,
    role: message.role,
    content: message.content,
    createdAt: optionalDate(message.created_at),
    actions: message.role === "assistant" ? message.actions : undefined,
  };
}

function specialistMessage(message: Message, title: string): WorkstreamMessage {
  const role = message.sender_kind === "operator"
    ? "user"
    : message.sender_kind === "system" ? "system" : "assistant";
  const label = role === "assistant" ? message.persona_voice ?? title : undefined;
  return {
    id: message.id,
    role,
    content: turnProse(message),
    createdAt: optionalDate(message.created_at),
    payloadKind: message.payload_kind,
    payload: message.payload,
    workingLabel: label ? `${label} is working` : undefined,
  };
}

function convertWorkstreamMessage(message: WorkstreamMessage): ThreadMessageLike {
  return {
    id: message.id,
    role: message.role,
    content: message.content ? [{ type: "text", text: message.content }] : [],
    createdAt: message.createdAt,
    status: message.pending ? { type: "running" } : undefined,
    metadata: {
      isOptimistic: message.optimistic,
      custom: {
        sessionActions: message.actions,
        specialistPayloadKind: message.payloadKind,
        specialistPayload: message.payload,
        workstreamPending: message.pending,
        workstreamHasText: Boolean(message.content),
        workstreamWorkingLabel: message.workingLabel,
      },
    },
  };
}

function appendText(message: AppendMessage): string {
  let text = "";
  for (const part of message.content) {
    if (part.type !== "text") throw new Error("Only text messages are supported.");
    text += part.text;
  }
  const trimmed = text.trim();
  if (!trimmed) throw new Error("A message is required.");
  return trimmed;
}

function NullWelcome(): JSX.Element | null {
  return null;
}

function ChatNotice({
  children,
  error = false,
}: {
  children: ReactNode;
  error?: boolean;
}): JSX.Element {
  return (
    <Alert
      variant={error ? "destructive" : "default"}
      className={`workstream-chat__notice${error ? " workstream-chat__notice--error" : ""}`}
      role={error ? "alert" : "status"}
    >
      <AlertDescription className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2">
        {children}
      </AlertDescription>
    </Alert>
  );
}

function ChatHeader({
  title,
  actions,
  onBack,
  onOpenHistory,
}: {
  title: string;
  actions?: ReactNode;
  onBack?: () => void;
  onOpenHistory?: () => void;
}): JSX.Element {
  return (
    <header className="workstream-chat__header">
      {onOpenHistory ? (
        <DialogTrigger
          render={(
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="workstream-chat__icon-button"
              aria-label="Open conversation history"
              title="Conversation history"
              onClick={onOpenHistory}
            />
          )}
        >
          <Menu aria-hidden="true" />
        </DialogTrigger>
      ) : null}
      {onBack ? (
        <Button type="button" variant="outline" size="sm" className="workstream-chat__back" onClick={onBack}>
          <ArrowLeft aria-hidden="true" />
          Objective
        </Button>
      ) : null}
      <h1 className="workstream-chat__title">{title}</h1>
      {actions ? <div className="workstream-chat__header-actions">{actions}</div> : null}
    </header>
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
  const currentBranchId = workstream.specialist?.investigationId === investigationId
    ? workstream.specialist.branchId
    : "";
  const [selected, setSelected] = useState(currentBranchId);
  useEffect(() => setSelected(currentBranchId), [currentBranchId]);
  if (!investigationId || (!isVr && !isMalware) || branches.length === 0) return null;
  const selectedId = branches.some((branch) => branch.id === selected) ? selected : branches[0].id;
  return (
    <div className="workstream-chat__branch-picker">
      <label className="sr-only" htmlFor={`specialist-branch-${workstream.id}`}>Specialist</label>
      <Select
        value={selectedId}
        onValueChange={(value) => {
          if (typeof value === "string") setSelected(value);
        }}
      >
        <SelectTrigger
          id={`specialist-branch-${workstream.id}`}
          aria-label="Specialist"
          className="workstream-chat__branch-select w-[min(160px,24vw)] min-w-24 bg-card"
        >
          <SelectValue>
            {(value: string) => {
              const branch = branches.find((candidate) => candidate.id === value);
              return branch?.persona_voice ?? branch?.strategy_family ?? value;
            }}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {branches.map((branch) => (
            <SelectItem key={branch.id} value={branch.id}>
              {branch.persona_voice ?? branch.strategy_family ?? branch.id}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button
        type="button"
        variant="outline"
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

function useCompactHistory(): boolean {
  const media = useMemo(() => window.matchMedia("(max-width: 760px)"), []);
  const subscribe = useCallback((listener: () => void) => {
    media.addEventListener("change", listener);
    return () => media.removeEventListener("change", listener);
  }, [media]);
  const getSnapshot = useCallback(() => media.matches, [media]);
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}

interface ObjectiveAttempt {
  id: string;
  workstreamId: string;
  sessionId: string | null;
  selectionRevision: number;
  startedWithoutSession: boolean;
  content: string;
  idempotencyKey: string;
  createdAt: string;
  knownMessageIds: Set<string>;
  streamedText: string;
  response: SessionMessage | null;
  failed: boolean;
}

type SessionThread = ExternalStoreThreadData<"regular"> & { lastMessageAt?: Date };

const EMPTY_SESSION_MESSAGES: SessionMessage[] = [];
const EMPTY_SPECIALIST_MESSAGES: Message[] = [];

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
  const [attempts, setAttempts] = useState<ReadonlyMap<string, ObjectiveAttempt>>(() => new Map());
  const attemptsRef = useRef<ReadonlyMap<string, ObjectiveAttempt>>(attempts);
  const [selectionRevision, setSelectionRevision] = useState(0);
  const selectionRevisionRef = useRef(0);
  const sessionIdRef = useRef(sessionId);
  const workstreamIdRef = useRef(workstream.id);
  const messagesQuery = useSessionMessageHistory(sessionId);
  const sessionsQuery = useSessions();
  const archivedSessionsQuery = useSessions(true);
  const initialDeepLinkSessionId = useRef(sessionId).current;
  const listedSession = [...(sessionsQuery.data?.items ?? []), ...(archivedSessionsQuery.data?.items ?? [])]
    .find((session) => session.session_id === sessionId);
  const sessionListsSettled = !sessionsQuery.isLoading && !archivedSessionsQuery.isLoading;
  const lookupSessionId = initialDeepLinkSessionId
    && sessionId === initialDeepLinkSessionId
    && !listedSession
    && sessionListsSettled
    ? initialDeepLinkSessionId
    : null;
  const deepLinkedSessionQuery = useSession(lookupSessionId);
  const deepLinkedSession = deepLinkedSessionQuery.data?.session_id === sessionId
    ? deepLinkedSessionQuery.data
    : undefined;
  const selectedSession = listedSession ?? deepLinkedSession;
  const deepLinkMissing = sessionId !== null
    && sessionId === initialDeepLinkSessionId
    && !listedSession
    && !deepLinkedSession
    && deepLinkedSessionQuery.error instanceof ApiError
    && deepLinkedSessionQuery.error.status === 404;
  useEffect(() => {
    if (deepLinkMissing) onSessionChange(workstream.id, null);
  }, [deepLinkMissing, onSessionChange, workstream.id]);
  const syncedSessionRef = useRef<string | null>(null);
  useEffect(() => {
    if (!sessionId || !selectedSession || syncedSessionRef.current === sessionId) return;
    syncedSessionRef.current = sessionId;
    if (workstream.title !== selectedSession.title) {
      onSessionChange(workstream.id, sessionId, selectedSession.title);
    }
  }, [sessionId, selectedSession, workstream.id, workstream.title]);
  const updateSession = useUpdateSession();
  const deleteSession = useDeleteSession();
  const createSession = useCreateSession();
  const streamSessionMessage = useStreamSessionMessage(sessionId);
  const messages = messagesQuery.data?.items ?? EMPTY_SESSION_MESSAGES;
  const compact = useCompactHistory();
  const [historyOpen, setHistoryOpen] = useState(false);
  draftRef.current = draft;
  sessionIdRef.current = sessionId;
  workstreamIdRef.current = workstream.id;

  const changeDraft = (nextDraft: string): void => {
    draftRef.current = nextDraft;
    onDraftChange(workstream.id, nextDraft);
  };

  const publishAttempt = (next: ObjectiveAttempt): void => {
    const updated = new Map(attemptsRef.current);
    for (const [id, existing] of updated) {
      if (existing.id !== next.id
        && existing.workstreamId === next.workstreamId
        && existing.sessionId === next.sessionId
        && (next.sessionId !== null || existing.selectionRevision === next.selectionRevision)) {
        updated.delete(id);
      }
    }
    updated.set(next.id, next);
    attemptsRef.current = updated;
    setAttempts(updated);
  };

  const patchAttempt = (id: string, patch: Partial<ObjectiveAttempt>): void => {
    const current = attemptsRef.current.get(id);
    if (!current) return;
    const updated = new Map(attemptsRef.current);
    updated.set(id, { ...current, ...patch });
    attemptsRef.current = updated;
    setAttempts(updated);
  };

  const invalidateSelection = (): void => {
    selectionRevisionRef.current += 1;
    setSelectionRevision(selectionRevisionRef.current);
  };

  const closeMobileHistory = (): void => {
    setHistoryOpen(false);
  };

  useEffect(() => {
    if (!compact) setHistoryOpen(false);
  }, [compact]);

  const createBoundSession = async (title: string, attempt: ObjectiveAttempt): Promise<string> => {
    const session = await createSession.mutateAsync({ title });
    const currentAttempt = attemptsRef.current.get(attempt.id);
    const selectionIsCurrent = currentAttempt !== undefined
      && selectionRevisionRef.current === attempt.selectionRevision
      && workstreamIdRef.current === attempt.workstreamId
      && sessionIdRef.current === null;
    if (selectionIsCurrent) {
      const defaultTitle = `New · ${moduleLabel(workstream.moduleId)}`;
      onSessionChange(
        attempt.workstreamId,
        session.session_id,
        workstream.title === defaultTitle ? session.title : undefined,
      );
    }
    return session.session_id;
  };

  const initialHistoryLoading = (sessionsQuery.isLoading && !sessionsQuery.data)
    || Boolean(sessionId && messagesQuery.isLoading && !messagesQuery.data);

  const runSend = async (
    content: string,
    requestedSessionId: string | null,
    previousAttempt?: ObjectiveAttempt,
  ): Promise<void> => {
    if (!content || createSession.isPending || initialHistoryLoading || !acquireSend(sendKey)) return;
    const current: ObjectiveAttempt = previousAttempt ? {
      ...previousAttempt,
      sessionId: requestedSessionId,
      selectionRevision: selectionRevisionRef.current,
      knownMessageIds: new Set(messages.map((message) => message.message_id)),
      streamedText: "",
      response: null,
      failed: false,
    } : {
      id: crypto.randomUUID(),
      workstreamId: workstream.id,
      sessionId: requestedSessionId,
      selectionRevision: selectionRevisionRef.current,
      startedWithoutSession: requestedSessionId === null,
      content,
      idempotencyKey: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      knownMessageIds: new Set(messages.map((message) => message.message_id)),
      streamedText: "",
      response: null,
      failed: false,
    };
    publishAttempt(current);
    if (draftRef.current.trim() === content) changeDraft("");
    let targetSessionId = requestedSessionId;
    try {
      targetSessionId = targetSessionId ?? await createBoundSession(content.slice(0, 40), current);
      patchAttempt(current.id, { sessionId: targetSessionId });
      const returned = await streamSessionMessage.mutateAsync({
        content,
        idempotencyKey: current.idempotencyKey,
        sessionId: targetSessionId,
        onToken: (token) => {
          const latest = attemptsRef.current.get(current.id);
          if (!latest) return;
          patchAttempt(current.id, { streamedText: latest.streamedText + token });
        },
      });
      if (returned.role === "assistant" || returned.role === "system") {
        patchAttempt(current.id, { response: returned, streamedText: "" });
      }
    } catch (error) {
      patchAttempt(current.id, { failed: true, response: null });
      toast.fail("send message", error);
    } finally {
      releaseSend(sendKey);
    }
  };

  const onNew = async (message: AppendMessage): Promise<void> => {
    await runSend(appendText(message), sessionId);
  };

  const switchToThread = (nextSessionId: string): void => {
    closeMobileHistory();
    if (nextSessionId === sessionId) return;
    invalidateSelection();
    syncedSessionRef.current = nextSessionId;
    onSessionChange(
      workstream.id,
      nextSessionId,
      [...(sessionsQuery.data?.items ?? []), ...(archivedSessionsQuery.data?.items ?? [])]
        .find((session) => session.session_id === nextSessionId)?.title,
    );
  };

  const switchToNewThread = (): void => {
    closeMobileHistory();
    invalidateSelection();
    syncedSessionRef.current = null;
    onSessionChange(workstream.id, null);
  };

  const threads = useMemo<SessionThread[]>(() => (sessionsQuery.data?.items ?? []).map((session) => ({
    id: session.session_id,
    remoteId: session.session_id,
    status: "regular",
    title: session.title,
    lastMessageAt: optionalDate(session.last_message_at ?? session.created_at),
  })), [sessionsQuery.data]);
  const archivedThreads = useMemo(() => (archivedSessionsQuery.data?.items ?? []).map((session) => ({
    id: session.session_id,
    remoteId: session.session_id,
    status: "archived" as const,
    title: session.title,
    lastMessageAt: optionalDate(session.last_message_at ?? session.created_at),
  })), [archivedSessionsQuery.data]);
  const threadList: ExternalStoreThreadListAdapter = {
    threadId: sessionId ?? `new-${workstream.id}`,
    isLoading: sessionsQuery.isLoading,
    threads,
    archivedThreads,
    onSwitchToThread: switchToThread,
    onSwitchToNewThread: switchToNewThread,
    onRename: async (threadId, title) => {
      try {
        await updateSession.mutateAsync({ sessionId: threadId, input: { title } });
        if (threadId === sessionId) onSessionChange(workstream.id, threadId, title);
      } catch (error) {
        toast.fail("rename conversation", error);
        throw error;
      }
    },
    onArchive: async (threadId) => {
      try {
        await updateSession.mutateAsync({ sessionId: threadId, input: { archived: true } });
        if (threadId === sessionId) switchToNewThread();
      } catch (error) {
        toast.fail("archive conversation", error);
        throw error;
      }
    },
    onUnarchive: async (threadId) => {
      try {
        await updateSession.mutateAsync({ sessionId: threadId, input: { archived: false } });
      } catch (error) {
        toast.fail("unarchive conversation", error);
        throw error;
      }
    },
    onDelete: async (threadId) => {
      try {
        await deleteSession.mutateAsync(threadId);
        if (threadId === sessionId) switchToNewThread();
      } catch (error) {
        toast.fail("delete conversation", error);
        throw error;
      }
    },
  };

  const downloadThread = async (threadId: string, title: string): Promise<void> => {
    try {
      const transcript = await exportSession(threadId);
      const blob = new Blob([JSON.stringify(transcript, null, 2)], { type: "application/json" });
      const href = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = href;
      anchor.download = `${title.replace(/[^a-z0-9._-]+/gi, "-").replace(/^-+|-+$/g, "") || "conversation"}.json`;
      anchor.click();
      URL.revokeObjectURL(href);
    } catch (error) {
      toast.fail("export conversation", error);
    }
  };

  const visibleAttempt = Array.from(attempts.values()).reverse().find((candidate) => (
    candidate.workstreamId === workstream.id
    && (sessionId !== null
      ? candidate.sessionId === sessionId
      : candidate.startedWithoutSession
        && candidate.selectionRevision === selectionRevision)
  )) ?? null;
  const attemptRunning = Boolean(visibleAttempt && sending && !visibleAttempt.response && !visibleAttempt.failed);
  const durableMessages = useMemo(() => messages.map(sessionMessage), [messages]);
  const localMessages = useMemo<WorkstreamMessage[]>(() => {
    if (!visibleAttempt) return [];
    const local: WorkstreamMessage[] = [];
    const durableEcho = messages.some((message) => (
      !visibleAttempt.knownMessageIds.has(message.message_id)
      && message.role === "user"
      && message.content === visibleAttempt.content
    ));
    if (!durableEcho) {
      local.push({
        id: `pending-${visibleAttempt.id}`,
        role: "user",
        content: visibleAttempt.content,
        createdAt: optionalDate(visibleAttempt.createdAt),
        optimistic: true,
      });
    }
    if (visibleAttempt.response && !messages.some((message) => message.message_id === visibleAttempt.response?.message_id)) {
      local.push(sessionMessage(visibleAttempt.response));
    } else if (!visibleAttempt.response && (attemptRunning || (visibleAttempt.failed && visibleAttempt.streamedText))) {
      local.push({
        id: `streaming-${visibleAttempt.id}`,
        role: "assistant",
        content: visibleAttempt.streamedText,
        pending: attemptRunning,
        optimistic: true,
        workingLabel: "AILA is working",
      });
    }
    return local;
  }, [visibleAttempt, messages, attemptRunning]);
  const displayMessages = useMemo(() => [...durableMessages, ...localMessages], [durableMessages, localMessages]);
  const convertedMessages = useExternalMessageConverter({
    callback: convertWorkstreamMessage,
    messages: displayMessages,
    isRunning: attemptRunning,
    joinStrategy: "none",
  });
  const runtime = useExternalStoreRuntime({
    messages: convertedMessages,
    isRunning: attemptRunning,
    isLoading: Boolean(sessionId && messagesQuery.isLoading && !messagesQuery.data),
    isSendDisabled: sending || createSession.isPending || initialHistoryLoading,
    hasEarlier: messagesQuery.hasNextPage,
    onLoadEarlier: async () => {
      await messagesQuery.fetchNextPage();
    },
    onNew,
    adapters: { threadList },
  });

  const openAction = useCallback((action: SessionOperationAction, files?: OperationBinaryFileMap, secrets?: OperationSecretMap): void => {
    if (!sessionId) return;
    if (files) setActionFiles((current) => ({ ...current, [action.id]: files }));
    if (secrets) setActionSecrets((current) => ({ ...current, [action.id]: secrets }));
    setActionSessionId(sessionId);
    setSelectedAction(action);
  }, [sessionId]);

  const closeAction = (): void => {
    setSelectedAction(null);
    setActionSessionId(null);
  };

  const successfulEmpty = Boolean(sessionId && messagesQuery.data && !messagesQuery.isError && displayMessages.length === 0 && !sending);
  const empty = !sessionId && displayMessages.length === 0;
  const chatState = visibleAttempt?.failed || messagesQuery.isError
    ? "error"
    : (sessionId && messagesQuery.isLoading && !messagesQuery.data) || (sending && !messagesQuery.data)
      ? "loading"
      : empty || successfulEmpty ? "empty" : "success";
  const bound = workstream.bound;
  const components = useMemo(() => ({
    MessageExtras: WorkstreamMessageExtras,
    ...(sessionId ? { Welcome: NullWelcome } : {}),
  }), [sessionId]);
  const historyContent = (
    <>
      <div className="workstream-chat__history-header">
        {compact ? <DialogTitle>Chats</DialogTitle> : <strong>Chats</strong>}
        {compact ? (
          <DialogClose
            render={(
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="workstream-chat__icon-button"
                aria-label="Close conversation history"
              />
            )}
          >
            <X aria-hidden="true" />
          </DialogClose>
        ) : null}
      </div>
      {sessionsQuery.isError ? (
        <ChatNotice error>
          <span>History unavailable: {apiErrDetail(sessionsQuery.error)}</span>
          <Button type="button" variant="outline" size="sm" onClick={() => void sessionsQuery.refetch()}>Retry history</Button>
        </ChatNotice>
      ) : null}
      <div className="workstream-chat__history-list">
        <ThreadList onExport={(threadId, title) => void downloadThread(threadId, title)} />
      </div>
    </>
  );

  return (
    <>
      <Dialog open={compact && historyOpen} onOpenChange={setHistoryOpen}>
        <AssistantRuntimeProvider runtime={runtime}>
          <div
            className="workstream-chat"
            data-testid="workstream-chat"
            data-state={chatState}
          >
            {compact ? (
              <DialogContent
                className="workstream-chat__history workstream-chat__history-dialog translate-none"
                showCloseButton={false}
                aria-label="Conversation history"
              >
                {historyContent}
              </DialogContent>
            ) : (
              <aside className="workstream-chat__history" aria-label="Conversation history">
                {historyContent}
              </aside>
            )}
            <div className="workstream-chat__main">
              <ChatHeader
                title={workstream.title}
                onOpenHistory={compact ? () => setHistoryOpen(true) : undefined}
                actions={bound ? (
                  <>
                    <div className="workstream-chat__specialist-access">
                      <SpecialistPicker workstream={workstream} onOpenSpecialist={props.onOpenSpecialist} />
                    </div>
                    <Button type="button" variant="outline" size="sm" className="workstream-chat__xray" onClick={() => onOpenXRay(bound)}>
                      Open X-Ray
                    </Button>
                  </>
                ) : null}
              />
              <div className="workstream-chat__notices">
                {messagesQuery.isLoading && !messagesQuery.data ? <ChatNotice>Loading messages…</ChatNotice> : null}
                {messagesQuery.isError ? (
                  <ChatNotice error>
                    <span>Messages unavailable: {apiErrDetail(messagesQuery.error)}</span>
                    <Button type="button" variant="outline" size="sm" onClick={() => void messagesQuery.refetch()}>Retry loading messages</Button>
                  </ChatNotice>
                ) : null}
                {successfulEmpty ? <ChatNotice>No messages yet.</ChatNotice> : null}
                {visibleAttempt?.failed ? (
                  <ChatNotice error>
                    <span>The message could not be completed. The sent text remains above.</span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void runSend(visibleAttempt.content, visibleAttempt.sessionId, visibleAttempt)}
                    >
                      Retry message
                    </Button>
                  </ChatNotice>
                ) : null}
              </div>
              <div className="workstream-chat__thread">
                <ReviewOperationContext.Provider value={openAction}>
                  <Thread
                    components={components}
                    draft={draft}
                    onDraftChange={changeDraft}
                    composerPlaceholder={empty
                      ? workstream.moduleId === "vr" ? "Research a vulnerability…" : `Describe a ${moduleLabel(workstream.moduleId)} objective`
                      : "Steer research…"}
                    composerLabel={`${workstream.title} composer`}
                    messageLabel={`Message ${workstream.title}`}
                    sendLabel={`Send to ${workstream.title}`}
                    transcriptLabel={`${workstream.title} transcript`}
                    workingLabel="AILA is working"
                    composerTestId="workstream-composer"
                  />
                </ReviewOperationContext.Provider>
              </div>
            </div>
          </div>
        </AssistantRuntimeProvider>
      </Dialog>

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

interface SpecialistAttempt {
  id: string;
  workstreamId: string;
  investigationId: string;
  branchId: string;
  content: string;
  knownMessageIds: Set<string>;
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
  const [attempt, setAttempt] = useState<SpecialistAttempt | null>(null);
  const attemptRef = useRef<SpecialistAttempt | null>(null);
  const isVr = specialist.moduleId === "vr";
  const isMalware = specialist.moduleId === "malware";
  const investigationId = specialist.investigationId;
  const branchId = specialist.branchId;
  const contextKey = `${investigationId}:${branchId}`;

  useLayoutEffect(() => {
    activeSpecialistContexts.set(workstream.id, contextKey);
    return () => {
      if (activeSpecialistContexts.get(workstream.id) === contextKey) {
        activeSpecialistContexts.delete(workstream.id);
      }
    };
  }, [workstream.id, contextKey]);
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
    () => (messagesQuery.data ?? EMPTY_SPECIALIST_MESSAGES).filter((message) => message.branch_id === branchId),
    [messagesQuery.data, branchId],
  );
  draftRef.current = draft;

  const publishAttempt = (next: SpecialistAttempt | null): void => {
    attemptRef.current = next;
    setAttempt(next);
  };

  const send = async (text: string): Promise<void> => {
    if (!text || !branchKnown || !acquireSend(sendKey)) return;
    const current: SpecialistAttempt = {
      id: crypto.randomUUID(),
      workstreamId: workstream.id,
      investigationId,
      branchId,
      content: text,
      knownMessageIds: new Set(messages.map((message) => message.id)),
    };
    publishAttempt(current);
    draftRef.current = "";
    onDraftChange(workstream.id, "");
    try {
      const request = { text, intent: "steering", branchId };
      if (isMalware) await postMalwareMessage.mutateAsync(request);
      else await postVrMessage.mutateAsync(request);
    } catch (error) {
      const contextIsCurrent = activeSpecialistContexts.get(current.workstreamId) === contextKey;
      const attemptIsCurrent = attemptRef.current?.id === current.id;
      if (contextIsCurrent && attemptIsCurrent) {
        publishAttempt(null);
        if (!draftRef.current.trim()) {
          draftRef.current = text;
          onDraftChange(current.workstreamId, text, "");
        }
      }
      toast.fail("steer specialist", error);
    } finally {
      releaseSend(sendKey);
    }
  };

  const onNew = async (message: AppendMessage): Promise<void> => {
    await send(appendText(message));
  };

  const visibleAttempt = attempt && !messages.some((message) => (
    !attempt.knownMessageIds.has(message.id)
    && message.sender_kind === "operator"
    && turnProse(message) === attempt.content
  )) ? attempt : null;
  const durableMessages = useMemo(
    () => messages.map((message) => specialistMessage(message, specialist.title)),
    [messages, specialist.title],
  );
  const displayMessages = useMemo<WorkstreamMessage[]>(() => {
    const local: WorkstreamMessage[] = [];
    if (visibleAttempt) {
      local.push({
        id: `pending-${visibleAttempt.id}`,
        role: "user",
        content: visibleAttempt.content,
        optimistic: true,
      });
      if (sending) {
        local.push({
          id: `streaming-${visibleAttempt.id}`,
          role: "assistant",
          content: "",
          pending: true,
          optimistic: true,
          workingLabel: `${specialist.title} is working`,
        });
      }
    }
    return [...durableMessages, ...local];
  }, [durableMessages, visibleAttempt, sending, specialist.title]);
  const convertedMessages = useExternalMessageConverter({
    callback: convertWorkstreamMessage,
    messages: displayMessages,
    isRunning: sending,
    joinStrategy: "none",
  });
  const runtime = useExternalStoreRuntime({
    messages: convertedMessages,
    isRunning: sending,
    isLoading: (branchesQuery.isLoading && !branchesQuery.data) || (branchKnown && messagesQuery.isLoading && !messagesQuery.data),
    isDisabled: !branchKnown,
    isSendDisabled: sending,
    onNew,
  });
  const specialistState = branchesQuery.isError
    || (branchesQuery.data !== undefined && !branchKnown)
    || (branchKnown && messagesQuery.isError)
    ? "error"
    : (branchesQuery.isLoading && !branchesQuery.data) || (branchKnown && messagesQuery.isLoading && !messagesQuery.data)
      ? "loading"
      : branchKnown && messagesQuery.data && displayMessages.length === 0 && !sending
        ? "empty"
        : "success";
  const components = useMemo(() => ({ MessageExtras: WorkstreamMessageExtras, Welcome: NullWelcome }), []);

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <div
        className="workstream-chat workstream-chat--specialist"
        data-testid="workstream-chat"
        data-state={specialistState}
      >
        <div className="workstream-chat__main">
          <ChatHeader
            title={specialist.title}
            onBack={() => onShowChat(workstream.id)}
            actions={(
              <>
                <SpecialistPicker workstream={workstream} onOpenSpecialist={onOpenSpecialist} />
                <Badge variant="outline" className="workstream-chat__branch-id">{branchId}</Badge>
              </>
            )}
          />
          <div className="workstream-chat__notices">
            {branchesQuery.isLoading && !branchesQuery.data ? <ChatNotice>Validating branch…</ChatNotice> : null}
            {branchesQuery.isError ? (
              <ChatNotice error>
                <span>Branch inventory unavailable: {apiErrDetail(branchesQuery.error)}</span>
                <Button type="button" variant="outline" size="sm" onClick={() => void branchesQuery.refetch()}>Retry branch inventory</Button>
              </ChatNotice>
            ) : null}
            {branchesQuery.data !== undefined && !branchKnown ? (
              <ChatNotice error>
                <span>Specialist branch unavailable: {branchId} is not present in investigation {investigationId}.</span>
                <Button type="button" variant="outline" size="sm" onClick={() => void branchesQuery.refetch()}>Retry specialist branch</Button>
              </ChatNotice>
            ) : null}
            {branchKnown && messagesQuery.isLoading && !messagesQuery.data ? <ChatNotice>Loading messages…</ChatNotice> : null}
            {branchKnown && messagesQuery.isError ? (
              <ChatNotice error>
                <span>Messages unavailable: {apiErrDetail(messagesQuery.error)}</span>
                <Button type="button" variant="outline" size="sm" onClick={() => void messagesQuery.refetch()}>Retry loading messages</Button>
              </ChatNotice>
            ) : null}
            {specialistState === "empty" ? <ChatNotice>No messages in this branch yet.</ChatNotice> : null}
          </div>
          <div className="workstream-chat__thread">
            <Thread
              components={components}
              draft={draft}
              onDraftChange={(next) => {
                draftRef.current = next;
                onDraftChange(workstream.id, next);
              }}
              composerPlaceholder={`Steer ${specialist.title}`}
              composerLabel={`${specialist.title} composer`}
              messageLabel={`Message ${specialist.title}`}
              sendLabel={`Send to ${specialist.title}`}
              transcriptLabel={`${specialist.title} transcript`}
              workingLabel={`${specialist.title} is working`}
              composerTestId="workstream-composer"
            />
          </div>
        </div>
      </div>
    </AssistantRuntimeProvider>
  );
}

export default function WorkstreamChat(props: WorkstreamChatProps): JSX.Element {
  if (props.specialist) {
    return (
      <SpecialistChat
        key={`${props.specialist.investigationId}:${props.specialist.branchId}`}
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
