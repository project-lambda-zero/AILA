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
  ExportedMessageRepository,
  type ExportedMessageRepository as ExportedMessageRepositoryType,
  useAuiState,
  useExternalMessageConverter,
  useExternalStoreRuntime,
  type AppendMessage,
  type AttachmentAdapter,
  type ExternalStoreBranchChange,
  type ExternalStoreThreadData,
  type ExternalStoreThreadListAdapter,
  type MessageStatus,
  type RespondToToolApprovalOptions,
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
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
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
import { useBranches, useInvestigation, useMessages, usePostMessage } from "../../api/hooks";
import { ApiError } from "../../api/client";
import { useMalwareBranches, useMalwareInvestigation, useMalwareMessages, usePostMalwareMessage } from "../../api/malwareHooks";
import { apiErrDetail } from "../../api/parse";
import type { SessionOperationAction } from "../../api/operations";
import {
  awaitReadySessionAttachment,
  cancelSessionTurn,
  editSessionTurn,
  regenerateSessionTurn,
  selectSessionBranch,
  removeSessionAttachment,
  respondToSessionQuestion,
  stageSessionAttachment,
  useCreateSession,
  useDeleteSession,
  useSession,
  useSessions,
  useSubmitSessionMessage,
  useSessionMessageHistory,
  useSessionTurnAlternatives,
  useSessionTurn,
  useSessionTurns,
  useUpdateSession,
  exportSession,
  getSessionTurn,
  type SessionAttachmentMetadata,
  type SessionMessage,
  type SessionQuestion,
  type SessionTurn,
  type SessionTurnAlternativesResponse,
} from "../../api/sessions";
import { useSessionEvents } from "../../api/sessionEvents";
import type { Message } from "../../api/types";
import OperationActionDialog from "../chat/OperationActionDialog";
import type { OperationBinaryFileMap } from "../chat/operationBinary";
import type { OperationSecretMap } from "../chat/operationSecrets";
import StructuredValue from "../pages/StructuredValue";
import { moduleLabel } from "../nav";
import { turnProse } from "../pages/xray/parsers";
import { toast } from "../toast";
import { useInertDialogPortal } from "../useDialogFocus";
import type { Workstream, WorkstreamSpecialist } from "./model";
import type { BoundInvestigation } from "../contract";
import { isActiveSessionTurn, projectSessionConversation, SessionConversationProjector } from "./sessionTurnProjection";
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

interface SendOperation {
  controller: AbortController;
}

interface SendLock {
  operation: SendOperation | null;
  listeners: Set<() => void>;
}

// Sending and its controller survive a component tab switch. Only an explicit
// Stop, a thread change, or active-thread deletion aborts the request.
const sendLocks = new Map<string, SendLock>();
const activeSpecialistContexts = new Map<string, string>();

function lockFor(key: string): SendLock {
  let lock = sendLocks.get(key);
  if (!lock) {
    lock = { operation: null, listeners: new Set() };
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
      if (!lock.operation && lock.listeners.size === 0) sendLocks.delete(key);
    };
  }, [key]);
  const getSnapshot = useCallback(() => Boolean(sendLocks.get(key)?.operation), [key]);
  return useSyncExternalStore(subscribe, getSnapshot);
}

function acquireSend(key: string): SendOperation | null {
  const lock = lockFor(key);
  if (lock.operation) return null;
  const operation = { controller: new AbortController() };
  lock.operation = operation;
  for (const listener of lock.listeners) listener();
  return operation;
}

function isCurrentSend(key: string, operation: SendOperation): boolean {
  return sendLocks.get(key)?.operation === operation;
}

function releaseSend(key: string, operation: SendOperation): void {
  const lock = sendLocks.get(key);
  if (!lock || lock.operation !== operation) return;
  lock.operation = null;
  for (const listener of lock.listeners) listener();
  if (lock.listeners.size === 0) sendLocks.delete(key);
}

function abortSend(key: string): SendOperation | null {
  const operation = sendLocks.get(key)?.operation;
  if (!operation) return null;
  operation.controller.abort();
  releaseSend(key, operation);
  return operation;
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
  turnId?: string | null;
  role: "user" | "assistant" | "system";
  content: ThreadMessageLike["content"];
  createdAt?: Date;
  pending?: boolean;
  optimistic?: boolean;
  status?: MessageStatus;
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
  const fileParts = typeof message.content === "string" ? [] : message.content.filter((part) => part.type === "file");
  const attachments = message.role === "user" ? fileParts.map((part) => ({
    id: part.data,
    name: part.filename ?? "Attachment",
    type: "document" as const,
    status: { type: "complete" as const },
    content: [part],
  })) : [];
  const content = message.role === "user" && typeof message.content !== "string"
    ? message.content.filter((part) => part.type !== "file")
    : message.content;
  const hasText = typeof content === "string"
    ? Boolean(content)
    : content.some((part) => part.type === "text" && Boolean(part.text));
  return {
    id: message.id,
    role: message.role,
    content,
    ...(attachments.length > 0 ? { attachments } : {}),
    createdAt: message.createdAt,
    status: message.status ?? (message.pending ? { type: "running" } : undefined),
    metadata: {
      isOptimistic: message.optimistic,
      custom: {
        sessionActions: message.actions,
        specialistPayloadKind: message.payloadKind,
        specialistPayload: message.payload,
        workstreamPending: message.pending,
        workstreamHasText: hasText,
        workstreamWorkingLabel: message.workingLabel,
      },
    },
  };
}

interface SessionComposerInput {
  content: string;
  attachmentIds: string[];
  attachmentParts: Extract<Exclude<ThreadMessageLike["content"], string>[number], { type: "file" }>[];
}

function sessionComposerInput(message: AppendMessage): SessionComposerInput {
  let text = "";
  const attachmentIds: string[] = [];
  const attachmentParts: SessionComposerInput["attachmentParts"] = [];
  for (const part of message.content) {
    if (part.type === "text") text += part.text;
    else throw new Error("Only text and staged document attachments are supported.");
  }
  for (const attachment of message.attachments ?? []) {
    for (const part of attachment.content) {
      if (part.type !== "file" || part.sourceType !== "id" || !part.data) {
        throw new Error("Only staged document attachments are supported.");
      }
      attachmentIds.push(part.data);
      attachmentParts.push(part);
    }
  }
  const content = text.trim();
  if (!content) throw new Error("A message is required.");
  if (new Set(attachmentIds).size !== attachmentIds.length) throw new Error("Each document can be attached only once.");
  return { content, attachmentIds, attachmentParts };
}

const SESSION_ATTACHMENT_ACCEPT = [
  ".txt", ".md", ".markdown", ".log", ".csv", ".json", ".yaml", ".yml", ".pdf", ".docx", ".xlsx",
  ".py", ".js", ".jsx", ".ts", ".tsx", ".java", ".go", ".rs", ".c", ".h", ".cc", ".cpp", ".hpp",
  ".cs", ".sh", ".bash", ".ps1", ".sql", ".rb", ".php", ".toml", ".ini", ".cfg",
].join(",");

const SESSION_ATTACHMENT_HINT = "Accepted: text, source code, CSV, JSON, YAML, PDF, DOCX, XLSX; 8 MB max per file.";

const OBJECTIVE_COMPOSER_PROMPTS: Record<string, { empty: string; continuing: string }> = {
  vr: { empty: "Research a vulnerability…", continuing: "Steer vulnerability research…" },
  malware: { empty: "Describe a malware sample or analysis objective…", continuing: "Steer malware analysis…" },
  forensics: { empty: "Describe a forensic investigation…", continuing: "Steer the forensic investigation…" },
  pentest: { empty: "Describe a penetration testing objective…", continuing: "Steer the penetration test…" },
  vulnerability: { empty: "Describe a vulnerability assessment…", continuing: "Steer the vulnerability assessment…" },
};

function objectiveComposerPlaceholder(moduleId: string, empty: boolean): string {
  const prompts = OBJECTIVE_COMPOSER_PROMPTS[moduleId];
  if (prompts) return empty ? prompts.empty : prompts.continuing;
  const label = moduleLabel(moduleId);
  return empty ? `Describe a ${label} objective…` : `Steer ${label.toLowerCase()}…`;
}

function stagedSessionAttachmentAdapter(): AttachmentAdapter {
  const staged = new Map<string, SessionAttachmentMetadata>();
  const uploads = new Map<string, AbortController>();
  return {
    accept: SESSION_ATTACHMENT_ACCEPT,
    async *add({ file }) {
      const id = crypto.randomUUID();
      const controller = new AbortController();
      uploads.set(id, controller);
      const local = { id, type: "document" as const, name: file.name, contentType: file.type, file };
      try {
        yield { ...local, status: { type: "running" as const, reason: "uploading" as const, progress: 0 } };
        const uploaded = await stageSessionAttachment(file, controller.signal);
        staged.set(id, uploaded);
        const ready = await awaitReadySessionAttachment(uploaded, (attachment) => {
          staged.set(id, attachment);
        }, controller.signal);
        yield { ...local, contentType: ready.media_type, status: { type: "requires-action" as const, reason: "composer-send" as const } };
      } finally {
        uploads.delete(id);
      }
    },
    async remove(attachment) {
      uploads.get(attachment.id)?.abort();
      const uploaded = staged.get(attachment.id);
      if (uploaded) await removeSessionAttachment(uploaded.attachment_id);
      staged.delete(attachment.id);
    },
    async send(attachment) {
      const uploaded = staged.get(attachment.id);
      if (!uploaded || uploaded.status !== "ready") {
        throw new Error("The document is not ready. Wait for parsing or remove the failed attachment.");
      }
      return {
        ...attachment,
        name: uploaded.filename,
        contentType: uploaded.media_type,
        status: { type: "complete" },
        content: [{
          type: "file",
          id: uploaded.attachment_id,
          data: uploaded.attachment_id,
          sourceType: "id",
          filename: uploaded.filename,
          mimeType: uploaded.media_type,
        }],
      };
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

function transportErrorDetail(error: unknown): string {
  return apiErrDetail(error).replace(/\b(sig|signature|token|access_token)=[^&\s]+/gi, (_, key: string) => `${key}=[redacted]`);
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
  attachmentIds: string[];
  attachmentParts: SessionComposerInput["attachmentParts"];
  idempotencyKey: string;
  createIdempotencyKey: string;
  createdAt: string;
  knownMessageIds: Set<string>;
  userMessageId: string | null;
  turnId: string | null;
  turnAttempt: number | null;
  failed: boolean;
  cancelRequested: boolean;
}

interface DeleteTarget {
  threadId: string;
  title: string;
}

type SessionThread = ExternalStoreThreadData<"regular"> & { lastMessageAt?: Date };

function buildAlternativeRepository(
  displayMessages: readonly WorkstreamMessage[],
  currentTurn: SessionTurn | null,
  alternatives: SessionTurnAlternativesResponse | undefined,
): ExportedMessageRepositoryType | undefined {
  if (!currentTurn || !alternatives || alternatives.items.length < 2) return undefined;
  const base = displayMessages.filter((message) => message.turnId !== currentTurn.turn_id && !message.optimistic && !message.pending);
  const branchable: Array<{ message: ThreadMessageLike; parentId: string | null }> = [];
  let parentId: string | null = null;
  for (const message of base) {
    branchable.push({ message: convertWorkstreamMessage(message), parentId });
    parentId = message.id;
  }
  const alternativeParentId = parentId;
  let headId = parentId;
  for (const alternative of [...alternatives.items].sort((a, b) => a.alternative_index - b.alternative_index)) {
    const projected = projectSessionConversation({
      messages: alternative.assistant_message
        ? [alternative.user_message, alternative.assistant_message]
        : [alternative.user_message],
      latest: alternative.turn,
      events: [],
    }).messages;
    const user = projected.find((message) => message.role === "user");
    if (!user) continue;
    branchable.push({ message: convertWorkstreamMessage(user), parentId: alternativeParentId });
    const assistant = projected.find((message) => message.role === "assistant");
    if (assistant) branchable.push({ message: convertWorkstreamMessage(assistant), parentId: user.id });
    if (alternative.selected) headId = assistant?.id ?? user.id;
  }
  return ExportedMessageRepository.fromBranchableArray(branchable, { headId });
}

const EMPTY_SESSION_MESSAGES: SessionMessage[] = [];
const EMPTY_SPECIALIST_MESSAGES: Message[] = [];
const TERMINAL_TURN_STATUSES = new Set<SessionTurn["status"]>(["completed", "failed", "cancelled"]);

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
  const submissionControllersRef = useRef(new Map<string, AbortController>());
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
  const submitMessage = useSubmitSessionMessage(sessionId);
  const turnsQuery = useSessionTurns(sessionId);
  const messages = messagesQuery.data?.items ?? EMPTY_SESSION_MESSAGES;
  const [turnOverride, setTurnOverride] = useState<SessionTurn | null>(null);
  const [turnOverrideCursor, setTurnOverrideCursor] = useState(0);
  const [branchMessagesOverride, setBranchMessagesOverride] = useState<WorkstreamMessage[] | null>(null);
  const [alternativePending, setAlternativePending] = useState(false);
  const [alternativeError, setAlternativeError] = useState<string | null>(null);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [answeredQuestions, setAnsweredQuestions] = useState<ReadonlyMap<string, SessionQuestion>>(() => new Map());
  const attachmentAdapter = useMemo(stagedSessionAttachmentAdapter, [workstream.id]);
  const [transportIssue, setTransportIssue] = useState<string | null>(null);
  const projectorKey = sessionId ?? `new:${workstream.id}`;
  const projectorRef = useRef<{ key: string; value: SessionConversationProjector } | null>(null);
  if (projectorRef.current?.key !== projectorKey) {
    projectorRef.current = { key: projectorKey, value: new SessionConversationProjector() };
  }
  const events = useSessionEvents({
    sessionId,
    onEvent: (event) => {
      projectorRef.current!.value.accept(event);
      if (event.event_type === "turn.queued" || event.event_type === "turn.requeued" || event.event_type === "turn.completed") {
        void messagesQuery.refetch();
      }
      if (event.event_type.startsWith("turn.") || event.event_type.startsWith("question.")) {
        void turnsQuery.refetch();
        void sessionsQuery.refetch();
      }
      if (event.event_type === "operation.updated") {
        void messagesQuery.refetch();
      }
    },
    onInvalidEvent: (error) => setTransportIssue(error.message),
    onReconnect: () => setTransportIssue("Live updates reconnected. Refreshing durable state…"),
    onResync: (reason) => {
      projectorRef.current!.value.reset();
      setTransportIssue((current) => current ?? `Live event recovery${reason ? ` (${reason.replaceAll("_", " ")})` : ""}. Restoring a complete replay…`);
      void messagesQuery.refetch();
      void turnsQuery.refetch();
      void sessionsQuery.refetch();
      void archivedSessionsQuery.refetch();
    },
  });
  useEffect(() => {
    if (!sessionId || events.state !== "open" || !transportIssue) return;
    let current = true;
    void Promise.all([
      messagesQuery.refetch(),
      turnsQuery.refetch(),
      sessionsQuery.refetch(),
      archivedSessionsQuery.refetch(),
    ]).then(() => {
      if (current) setTransportIssue(null);
    });
    return () => {
      current = false;
    };
  }, [sessionId, events.state, transportIssue, messagesQuery.refetch, turnsQuery.refetch, sessionsQuery.refetch, archivedSessionsQuery.refetch]);
  const waitingTurnId = turnOverride?.session_id === sessionId && turnOverride.status === "waiting_for_user"
    ? turnOverride.turn_id
    : turnsQuery.data?.active?.status === "waiting_for_user" ? turnsQuery.data.active.turn_id : null;
  const turnDetailQuery = useSessionTurn(sessionId, waitingTurnId);
  const compact = useCompactHistory();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deletePending, setDeletePending] = useState(false);
  const deletePendingRef = useRef(false);
  const deleteCancelRef = useRef<HTMLButtonElement>(null);
  const deleteInvokerRef = useRef<HTMLElement | null>(null);
  const deleteDialogRef = useInertDialogPortal<HTMLDivElement>(deleteInvokerRef);
  useEffect(() => {
    if (!deleteTarget) return;
    const frame = window.requestAnimationFrame(() => deleteCancelRef.current?.focus({ preventScroll: true }));
    return () => window.cancelAnimationFrame(frame);
  }, [deleteTarget]);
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

  const createBoundSession = async (title: string, attempt: ObjectiveAttempt, operation: SendOperation, signal: AbortSignal): Promise<string> => {
    const session = await createSession.mutateAsync({
      title,
      idempotencyKey: attempt.createIdempotencyKey,
      signal,
    });
    const currentAttempt = attemptsRef.current.get(attempt.id);
    const selectionIsCurrent = isCurrentSend(sendKey, operation)
      && currentAttempt !== undefined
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

  const reconcileCancelledSubmission = async (
    current: ObjectiveAttempt,
    targetSessionId: string,
    operation: SendOperation,
  ): Promise<void> => {
    let knownTurnId = current.turnId;
    let targetAttempt = current.turnAttempt;
    let replayRequired = true;
    let backoff = 100;
    while (isCurrentSend(sendKey, operation) && attemptsRef.current.get(current.id)?.cancelRequested) {
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 15_000);
      try {
        let snapshot: SessionTurn;
        if (!replayRequired && knownTurnId && targetAttempt !== null) {
          const detail = await getSessionTurn(targetSessionId, knownTurnId, controller.signal);
          snapshot = detail.turn;
          setTurnOverrideCursor(detail.cursor);
        } else {
          const submission = await submitMessage.mutateAsync({
            content: current.content,
            attachmentIds: current.attachmentIds,
            idempotencyKey: current.idempotencyKey,
            sessionId: targetSessionId,
            signal: controller.signal,
          });
          snapshot = submission.turn;
          replayRequired = false;
          setTurnOverrideCursor(submission.cursor);
          knownTurnId = snapshot.turn_id;
          targetAttempt = snapshot.attempt;
          patchAttempt(current.id, {
            sessionId: targetSessionId,
            turnId: snapshot.turn_id,
            turnAttempt: snapshot.attempt,
            userMessageId: snapshot.user_message_id,
          });
        }

        if (snapshot.attempt !== targetAttempt) {
          setTurnOverride(snapshot);
          patchAttempt(current.id, {
            turnId: snapshot.turn_id,
            turnAttempt: snapshot.attempt,
            failed: false,
            cancelRequested: false,
          });
          setCancelError(null);
          return;
        }
        if (TERMINAL_TURN_STATUSES.has(snapshot.status)) {
          setTurnOverride(snapshot);
          patchAttempt(current.id, { failed: false, cancelRequested: false });
          setCancelError(null);
          return;
        }
        if (snapshot.status !== "cancelling") {
          const detail = await cancelSessionTurn(targetSessionId, snapshot.turn_id, targetAttempt);
          snapshot = detail.turn;
          setTurnOverrideCursor(detail.cursor);
          setTurnOverride(snapshot);
          if (snapshot.attempt !== targetAttempt) {
            patchAttempt(current.id, {
              turnAttempt: snapshot.attempt,
              failed: false,
              cancelRequested: false,
            });
            setCancelError(null);
            return;
          }
          if (TERMINAL_TURN_STATUSES.has(snapshot.status)) {
            patchAttempt(current.id, { failed: false, cancelRequested: false });
            setCancelError(null);
            return;
          }
        }
        setCancelError(null);
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) {
          setTurnOverrideCursor(0);
          setTurnOverride(null);
          patchAttempt(current.id, {
            turnId: knownTurnId,
            turnAttempt: targetAttempt,
            failed: false,
            cancelRequested: true,
          });
          setCancelError(null);
          return;
        }
        patchAttempt(current.id, { failed: false, cancelRequested: true });
        setCancelError(`Cancellation recovery will retry automatically. ${apiErrDetail(error)}`);
      } finally {
        window.clearTimeout(timeout);
        void turnsQuery.refetch();
        void messagesQuery.refetch();
        void sessionsQuery.refetch();
      }
      await new Promise((resolve) => window.setTimeout(resolve, backoff));
      backoff = Math.min(backoff * 2, 2_000);
    }
  };

  const initialHistoryLoading = (sessionsQuery.isLoading && !sessionsQuery.data)
    || Boolean(sessionId && messagesQuery.isLoading && !messagesQuery.data);

  const runSend = async (
    input: SessionComposerInput,
    requestedSessionId: string | null,
    previousAttempt?: ObjectiveAttempt,
  ): Promise<void> => {
    if (!input.content || (previousAttempt && !previousAttempt.idempotencyKey) || createSession.isPending || initialHistoryLoading) return;
    const operation = acquireSend(sendKey);
    if (!operation) return;
    const current: ObjectiveAttempt = previousAttempt ? {
      ...previousAttempt,
      sessionId: requestedSessionId,
      selectionRevision: selectionRevisionRef.current,
      knownMessageIds: new Set(messages.map((message) => message.message_id)),
      failed: false,
      cancelRequested: false,
    } : {
      id: crypto.randomUUID(),
      workstreamId: workstream.id,
      sessionId: requestedSessionId,
      selectionRevision: selectionRevisionRef.current,
      startedWithoutSession: requestedSessionId === null,
      content: input.content,
      attachmentIds: input.attachmentIds,
      attachmentParts: input.attachmentParts,
      idempotencyKey: crypto.randomUUID(),
      createIdempotencyKey: "",
      createdAt: new Date().toISOString(),
      knownMessageIds: new Set(messages.map((message) => message.message_id)),
      userMessageId: null,
      turnId: null,
      turnAttempt: null,
      failed: false,
      cancelRequested: false,
    };
    if (!previousAttempt) current.createIdempotencyKey = `session-create:${current.id}`;
    const submittedDraft = draftRef.current;
    const ownsSubmittedDraft = submittedDraft.trim() === input.content;
    if (ownsSubmittedDraft) {
      draftRef.current = "";
      onDraftChange(workstream.id, "", submittedDraft);
    }
    publishAttempt(current);
    const controller = new AbortController();
    submissionControllersRef.current.set(current.id, controller);
    let targetSessionId = requestedSessionId;
    try {
      targetSessionId = targetSessionId ?? await createBoundSession(input.content.slice(0, 40), current, operation, controller.signal);
      if (!isCurrentSend(sendKey, operation)
        || (current.startedWithoutSession && selectionRevisionRef.current !== current.selectionRevision)) return;
      patchAttempt(current.id, { sessionId: targetSessionId });
      const submission = await submitMessage.mutateAsync({
        content: input.content,
        attachmentIds: current.attachmentIds,
        idempotencyKey: current.idempotencyKey,
        sessionId: targetSessionId,
        signal: controller.signal,
      });
      if (controller.signal.aborted) {
        patchAttempt(current.id, { cancelRequested: true, failed: false });
        await reconcileCancelledSubmission(current, targetSessionId, operation);
        return;
      }
      if (!isCurrentSend(sendKey, operation)) return;
      setTurnOverrideCursor(submission.cursor);
      setTurnOverride(submission.turn);
      setCancelError(null);
      patchAttempt(current.id, {
        sessionId: targetSessionId,
        turnId: submission.turn.turn_id,
        turnAttempt: submission.turn.attempt,
        userMessageId: submission.turn.user_message_id,
        failed: false,
      });
    } catch (error) {
      if (controller.signal.aborted) {
        patchAttempt(current.id, { failed: false, cancelRequested: true });
        if (targetSessionId) await reconcileCancelledSubmission(current, targetSessionId, operation);
        return;
      }
      if (!isCurrentSend(sendKey, operation)) return;
      if (ownsSubmittedDraft && draftRef.current === "") {
        draftRef.current = submittedDraft;
        onDraftChange(current.workstreamId, submittedDraft, "");
      }
      patchAttempt(current.id, { failed: true });
      toast.fail("send message", error);
    } finally {
      submissionControllersRef.current.delete(current.id);
      releaseSend(sendKey, operation);
    }
  };

  const onNew = async (message: AppendMessage): Promise<void> => {
    await runSend(sessionComposerInput(message), sessionId);
  };

  const switchToThread = (nextSessionId: string): void => {
    closeMobileHistory();
    if (nextSessionId === sessionId) return;
    invalidateSelection();
    setTurnOverrideCursor(0);
    setTurnOverride(null);
    setAnsweredQuestions(new Map());
    setCancelError(null);
    setTransportIssue(null);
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
    setTurnOverrideCursor(0);
    setTurnOverride(null);
    setAnsweredQuestions(new Map());
    setCancelError(null);
    setTransportIssue(null);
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
  const deleteThread = async (threadId: string): Promise<void> => {
    try {
      await deleteSession.mutateAsync(threadId);
      if (threadId === sessionId) switchToNewThread();
    } catch (error) {
      toast.fail("delete conversation", error);
      throw error;
    }
  };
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
    onDelete: deleteThread,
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

  const localAttempt = Array.from(attempts.values()).reverse().find((candidate) => (
    candidate.workstreamId === workstream.id
    && (sessionId !== null
      ? candidate.sessionId === sessionId
      : candidate.startedWithoutSession
        && candidate.selectionRevision === selectionRevision)
  )) ?? null;
  const queriedOverride = turnOverride
    ? [turnsQuery.data?.active, turnsQuery.data?.latest].find((candidate) => candidate?.turn_id === turnOverride.turn_id)
    : undefined;
  // An accepted answer is newer than the waiting snapshot even when both
  // records carry the same timestamp; all other same-timestamp server states
  // remain authoritative so completion and cancellation clear promptly.
  const preferQueriedOverride = turnOverride !== null && queriedOverride != null && (
    queriedOverride.updated_at > turnOverride.updated_at
    || (queriedOverride.updated_at === turnOverride.updated_at && queriedOverride.status !== "waiting_for_user")
  );
  const overrideIsCurrent = turnOverride?.session_id === sessionId && !preferQueriedOverride;
  const latestTurn = overrideIsCurrent ? turnOverride : turnsQuery.data?.latest ?? null;
  const activeTurn = overrideIsCurrent
    ? (isActiveSessionTurn(turnOverride.status) ? turnOverride : null)
    : turnsQuery.data?.active ?? null;
  const snapshotCursor = overrideIsCurrent
    ? turnOverrideCursor
    : turnDetailQuery.data?.cursor ?? turnsQuery.data?.cursor ?? 0;
  const projection = useMemo(() => projectorRef.current!.value.project({
    messages,
    events: events.events,
    active: activeTurn,
    latest: latestTurn,
    snapshotCursor,
    pendingQuestion: turnDetailQuery.data?.pending_question,
    answeredQuestions,
  }), [messages, events.events, activeTurn, latestTurn, snapshotCursor, turnDetailQuery.data, answeredQuestions, projectorKey]);
  const currentTurn = projection.turn;
  const alternativesQuery = useSessionTurnAlternatives(
    sessionId,
    currentTurn?.turn_id ?? null,
    currentTurn !== null && TERMINAL_TURN_STATUSES.has(currentTurn.status),
  );
  useEffect(() => {
    setBranchMessagesOverride(null);
    setAlternativeError(null);
    setAlternativePending(false);
  }, [sessionId]);
  const durableTerminalAttempt = useMemo<ObjectiveAttempt | null>(() => {
    if (!sessionId || !currentTurn || (currentTurn.status !== "failed" && currentTurn.status !== "cancelled")) return null;
    const user = messages.find((message) => message.role === "user" && (
      message.message_id === currentTurn.user_message_id
      || (currentTurn.user_message_id === "" && message.turn_id === currentTurn.turn_id)
    ));
    if (!user) return null;
    return {
      id: `durable-${currentTurn.turn_id}`,
      workstreamId: workstream.id,
      sessionId,
      selectionRevision,
      startedWithoutSession: false,
      content: user.content,
      attachmentIds: (user.attachments ?? []).map((attachment) => attachment.attachment_id),
      attachmentParts: (user.attachments ?? []).map((attachment) => ({
        type: "file",
        sourceType: "id",
        data: attachment.attachment_id,
        filename: attachment.filename,
        mimeType: attachment.media_type,
      })),
      idempotencyKey: currentTurn.idempotency_key,
      createIdempotencyKey: `session-create:durable-${currentTurn.turn_id}`,
      createdAt: user.created_at ?? currentTurn.created_at,
      knownMessageIds: new Set([user.message_id]),
      userMessageId: user.message_id,
      turnId: currentTurn.turn_id,
      turnAttempt: currentTurn.attempt,
      failed: false,
      cancelRequested: false,
    };
  }, [sessionId, currentTurn, messages, workstream.id, selectionRevision]);
  const visibleAttempt = localAttempt ?? durableTerminalAttempt;
  const serverRunning = isActiveSessionTurn(currentTurn?.status);
  const submitting = Boolean(visibleAttempt && sending && !visibleAttempt.failed);
  const localMessages = useMemo<WorkstreamMessage[]>(() => {
    if (!visibleAttempt) return [];
    const durableEcho = messages.some((message) => (
      message.role === "user" && (
        (visibleAttempt.userMessageId !== null && message.message_id === visibleAttempt.userMessageId)
        || (visibleAttempt.userMessageId === null
          && !visibleAttempt.knownMessageIds.has(message.message_id)
          && message.content === visibleAttempt.content)
      )
    ));
    return durableEcho ? [] : [{
      id: `pending-${visibleAttempt.id}`,
      role: "user",
      content: [{ type: "text", text: visibleAttempt.content }, ...visibleAttempt.attachmentParts],
      createdAt: optionalDate(visibleAttempt.createdAt),
      optimistic: true,
    }];
  }, [visibleAttempt, messages]);
  const durableMessages = useMemo<WorkstreamMessage[]>(() => projection.messages.map((message) => ({
    id: message.id,
    turnId: message.turnId,
    role: message.role,
    content: message.content,
    createdAt: message.createdAt,
    status: message.status,
    pending: message.status?.type === "running" || message.status?.type === "requires-action",
    actions: message.role === "assistant" ? message.actions : undefined,
    workingLabel: "AILA is working",
  })), [projection.messages]);
  const displayMessages = useMemo(() => [...durableMessages, ...localMessages], [durableMessages, localMessages]);
  const runtimeMessages = branchMessagesOverride ?? displayMessages;
  const alternativeRepository = useMemo(
    () => buildAlternativeRepository(displayMessages, currentTurn, alternativesQuery.data),
    [displayMessages, currentTurn, alternativesQuery.data],
  );
  const refreshBranchState = async (includeAlternatives = false): Promise<void> => {
    const requests: Promise<unknown>[] = [
      messagesQuery.refetch(),
      turnsQuery.refetch(),
      sessionsQuery.refetch(),
    ];
    if (includeAlternatives) requests.push(alternativesQuery.refetch());
    await Promise.allSettled(requests);
    setBranchMessagesOverride(null);
  };
  const onEdit = async (message: AppendMessage): Promise<void> => {
    const source = runtimeMessages.find((candidate) => candidate.id === message.sourceId);
    if (!sessionId || !source?.turnId || source.role !== "user") throw new Error("This prompt is no longer available in the selected conversation.");
    if (serverRunning || alternativePending) throw new Error("Wait for the current turn to finish before editing a prompt.");
    setAlternativePending(true);
    setAlternativeError(null);
    try {
      const input = sessionComposerInput(message);
      const inheritedAttachmentIds = messages.find((candidate) => candidate.message_id === source.id)?.attachments?.map((attachment) => attachment.attachment_id) ?? [];
      const submission = await editSessionTurn(sessionId, source.turnId, {
        content: input.content,
        attachmentIds: [...new Set([...inheritedAttachmentIds, ...input.attachmentIds])],
        idempotencyKey: crypto.randomUUID(),
      });
      setTurnOverrideCursor(submission.cursor);
      setTurnOverride(submission.turn);
      await refreshBranchState();
    } catch (error) {
      setBranchMessagesOverride(null);
      setAlternativeError(apiErrDetail(error));
      throw new Error(apiErrDetail(error));
    } finally {
      setAlternativePending(false);
    }
  };
  const onReload = async (parentId: string | null): Promise<void> => {
    if (!sessionId || !currentTurn || parentId !== currentTurn.user_message_id) {
      throw new Error("Only the selected assistant response can be regenerated.");
    }
    if (serverRunning || alternativePending) throw new Error("Wait for the current turn to finish before regenerating.");
    setAlternativePending(true);
    setAlternativeError(null);
    try {
      const submission = await regenerateSessionTurn(sessionId, currentTurn.turn_id, crypto.randomUUID());
      setTurnOverrideCursor(submission.cursor);
      setTurnOverride(submission.turn);
      await refreshBranchState();
    } catch (error) {
      setBranchMessagesOverride(null);
      setAlternativeError(apiErrDetail(error));
      throw new Error(apiErrDetail(error));
    } finally {
      setAlternativePending(false);
    }
  };
  const onBranchChange = (event: ExternalStoreBranchChange): void => {
    const alternative = alternativesQuery.data?.items.find((item) => (
      item.user_message.message_id === event.headId || item.assistant_message?.message_id === event.headId
    ));
    if (!sessionId || !alternative || alternativePending) return;
    setAlternativePending(true);
    setAlternativeError(null);
    void (async () => {
      try {
        await selectSessionBranch(sessionId, alternative.turn.turn_id);
        await refreshBranchState(true);
      } catch (error) {
        setBranchMessagesOverride(null);
        setAlternativeError(apiErrDetail(error));
      } finally {
        setAlternativePending(false);
      }
    })();
  };
  const convertedMessages = useExternalMessageConverter({
    callback: convertWorkstreamMessage,
    messages: runtimeMessages,
    isRunning: serverRunning || submitting,
    joinStrategy: "none",
  });
  const runtime = useExternalStoreRuntime({
    messages: convertedMessages,
    isRunning: serverRunning || submitting,
    activeRunId: currentTurn?.turn_id,
    messageRepository: alternativeRepository,
    isLoading: Boolean(sessionId && messagesQuery.isLoading && !messagesQuery.data),
    isSendDisabled: serverRunning || sending || alternativePending || createSession.isPending || initialHistoryLoading,
    hasEarlier: messagesQuery.hasNextPage,
    onLoadEarlier: async () => {
      await messagesQuery.fetchNextPage();
    },
    onNew,
    onEdit,
    onReload,
    setMessages: (next) => setBranchMessagesOverride([...next]),
    unstable_onBranchChange: onBranchChange,
    onCancel: async () => {
      const targetSessionId = sessionId ?? visibleAttempt?.sessionId ?? null;
      const turnId = currentTurn?.turn_id ?? visibleAttempt?.turnId ?? null;
      if (!submitting && !serverRunning) return;
      setCancelError(null);
      if (submitting && visibleAttempt) {
        patchAttempt(visibleAttempt.id, { cancelRequested: true, failed: false });
        submissionControllersRef.current.get(visibleAttempt.id)?.abort();
        return;
      }
      if (!targetSessionId || !turnId) return;
      try {
        const detail = await cancelSessionTurn(
          targetSessionId,
          turnId,
          currentTurn?.attempt ?? visibleAttempt?.turnAttempt ?? undefined,
        );
        setTurnOverrideCursor(detail.cursor);
        setTurnOverride(detail.turn);
        if (visibleAttempt) patchAttempt(visibleAttempt.id, {
          turnId,
          turnAttempt: detail.turn.attempt,
          cancelRequested: false,
        });
        void turnsQuery.refetch();
      } catch (error) {
        setCancelError(apiErrDetail(error));
      }
    },
    onRespondToToolApproval: async (response: RespondToToolApprovalOptions) => {
      const owner = projection.messages.find((message) => message.content.some((part) => (
        part.type === "tool-call" && part.approval?.id === response.approvalId
      )));
      if (!sessionId || !owner?.turnId) throw new Error("This question is no longer available in the selected conversation.");
      const groupedAnswers = response.answers ? Object.values(response.answers) : [];
      const selectedOptionIds = [
        ...(response.optionId !== undefined ? [response.optionId] : []),
        ...groupedAnswers.flatMap((answer) => answer.optionIds ?? []),
      ];
      const freeformText = response.text ?? groupedAnswers.find((answer) => answer.text !== undefined)?.text ?? null;
      const hasAnswer = selectedOptionIds.length > 0 || freeformText !== null || groupedAnswers.length > 0;
      const declined = response.approved === false && !hasAnswer;
      if (!declined && selectedOptionIds.length === 0 && freeformText === null) {
        throw new Error("Choose an option or enter an answer.");
      }
      if (declined && hasAnswer) throw new Error("A dismissed question cannot include an answer.");
      try {
        const settled = await respondToSessionQuestion(
          sessionId,
          owner.turnId,
          response.approvalId,
          declined ? null : { selected_option_ids: selectedOptionIds, freeform_text: freeformText },
        );
        setAnsweredQuestions((existing) => new Map(existing).set(response.approvalId, settled.question));
        setTurnOverride(settled.turn);
        void turnsQuery.refetch();
      } catch (error) {
        throw new Error(apiErrDetail(error));
      }
    },
    adapters: { threadList, attachments: attachmentAdapter },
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

  const attemptFailed = Boolean(visibleAttempt && (
    visibleAttempt.failed
    || (visibleAttempt.turnId === currentTurn?.turn_id && currentTurn.status === "failed")
  ));
  const attemptCancelled = Boolean(visibleAttempt && (
    (visibleAttempt.turnId === currentTurn?.turn_id && currentTurn.status === "cancelled")
    || (visibleAttempt.cancelRequested && !sending && !visibleAttempt.failed)
  ));
  const retryKeyUnavailable = Boolean(visibleAttempt && !visibleAttempt.idempotencyKey);
  const successfulEmpty = Boolean(sessionId && messagesQuery.data && !messagesQuery.isError && displayMessages.length === 0 && !submitting && !serverRunning);
  const empty = !sessionId && displayMessages.length === 0 && !submitting;
  const chatState = attemptFailed || messagesQuery.isError || cancelError
    ? "error"
    : (sessionId && messagesQuery.isLoading && !messagesQuery.data) || (submitting && !messagesQuery.data)
      ? "loading"
      : empty || successfulEmpty ? "empty" : "success";
  const bound = workstream.bound;
  const components = useMemo(() => ({
    MessageExtras: WorkstreamMessageExtras,
    ...(sessionId ? { Welcome: NullWelcome } : {}),
  }), [sessionId]);

  const requestDelete = (threadId: string, title: string, invoker: HTMLElement | null): void => {
    deleteInvokerRef.current = invoker;
    setDeleteError(null);
    setDeleteTarget({ threadId, title });
  };

  const closeDelete = (): void => {
    if (deletePendingRef.current) return;
    const invoker = deleteInvokerRef.current;
    setDeleteTarget(null);
    setDeleteError(null);
    window.requestAnimationFrame(() => {
      if (invoker?.isConnected) invoker.focus({ preventScroll: true });
    });
  };

  const confirmDelete = async (): Promise<void> => {
    const target = deleteTarget;
    if (!target || deletePendingRef.current) return;
    const focusRoot = deleteInvokerRef.current?.closest("[data-testid='workstream-chat']") ?? null;
    deletePendingRef.current = true;
    setDeletePending(true);
    setDeleteError(null);
    try {
      await deleteThread(target.threadId);
      setDeleteTarget(null);
      window.setTimeout(() => {
        const fallback = focusRoot?.querySelector<HTMLElement>("[data-slot='aui_thread-list-item-trigger']")
          ?? focusRoot?.querySelector<HTMLElement>("[data-slot='aui_thread-list-new']")
          ?? focusRoot?.querySelector<HTMLElement>("[data-testid='workstream-composer'] textarea");
        fallback?.focus({ preventScroll: true });
      }, 0);
    } catch (error) {
      setDeleteError(`Could not delete "${target.title}". The conversation was not removed and your selection is unchanged. ${apiErrDetail(error)}`);
    } finally {
      deletePendingRef.current = false;
      setDeletePending(false);
    }
  };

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
        <ThreadList
          onExport={(threadId, title) => void downloadThread(threadId, title)}
          onDeleteRequest={requestDelete}
          hasMore={sessionsQuery.hasNextPage}
          onLoadMore={() => void sessionsQuery.fetchNextPage()}
          loadingMore={sessionsQuery.isFetchingNextPage}
          total={sessionsQuery.data?.total}
          loadedCount={threads.length}
          archivedHasMore={archivedSessionsQuery.hasNextPage}
          onLoadMoreArchived={() => void archivedSessionsQuery.fetchNextPage()}
          loadingMoreArchived={archivedSessionsQuery.isFetchingNextPage}
          archivedTotal={archivedSessionsQuery.data?.total}
        />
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
            data-turn-state={visibleAttempt?.cancelRequested && !sending ? "cancelled" : currentTurn?.status ?? (
              visibleAttempt?.cancelRequested ? "cancelling" : submitting ? "submitting" : "idle"
            )}
            data-live-state={events.state}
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
                {sessionId && events.state === "connecting" && !transportIssue ? (
                  <ChatNotice><span>Connecting to live updates…</span></ChatNotice>
                ) : null}
                {sessionId && events.state === "reconnecting" && !transportIssue ? (
                  <ChatNotice><span>Live updates interrupted. Reconnecting; received content may be stale.</span></ChatNotice>
                ) : null}
                {sessionId && events.state === "closed" ? (
                  <ChatNotice error>
                    <span>Live updates are closed{events.error ? `: ${transportErrorDetail(events.error)}` : "."} Partial content may be incomplete.</span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={async () => {
                        setTransportIssue("Reconnecting to live updates. Refreshing durable state after the connection opens…");
                        await Promise.allSettled([
                          messagesQuery.refetch(),
                          turnsQuery.refetch(),
                          sessionsQuery.refetch(),
                          archivedSessionsQuery.refetch(),
                        ]);
                        events.reconnect();
                      }}
                    >
                      Retry live updates
                    </Button>
                  </ChatNotice>
                ) : null}
                {transportIssue && events.state !== "closed" ? (
                  <ChatNotice error><span>{transportIssue} Received content remains available and may be stale until recovery finishes.</span></ChatNotice>
                ) : null}
                {alternativeError ? <ChatNotice error><span>Conversation alternative failed: {alternativeError}</span></ChatNotice> : null}
                {alternativesQuery.isError ? (
                  <ChatNotice error>
                    <span>Alternatives unavailable: {apiErrDetail(alternativesQuery.error)}</span>
                    <Button type="button" variant="outline" size="sm" onClick={() => void alternativesQuery.refetch()}>Retry alternatives</Button>
                  </ChatNotice>
                ) : null}
                {messagesQuery.isLoading && !messagesQuery.data ? <ChatNotice>Loading messages…</ChatNotice> : null}
                {messagesQuery.isError ? (
                  <ChatNotice error>
                    <span>Messages unavailable: {apiErrDetail(messagesQuery.error)}</span>
                    <Button type="button" variant="outline" size="sm" onClick={() => void messagesQuery.refetch()}>Retry loading messages</Button>
                  </ChatNotice>
                ) : null}
                {successfulEmpty ? <ChatNotice>No messages yet.</ChatNotice> : null}
                {currentTurn?.status === "cancelling" || (visibleAttempt?.cancelRequested && sending) ? (
                  <ChatNotice><span>Cancellation requested. Waiting for the worker to acknowledge it.</span></ChatNotice>
                ) : null}
                {cancelError ? <ChatNotice error><span>Could not stop generation: {cancelError}</span></ChatNotice> : null}
                {attemptCancelled && visibleAttempt ? (
                  <ChatNotice>
                    <span>Generation stopped. The sent text and any partial reply remain above.</span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={retryKeyUnavailable}
                      onClick={() => void runSend({
                        content: visibleAttempt.content,
                        attachmentIds: visibleAttempt.attachmentIds,
                        attachmentParts: visibleAttempt.attachmentParts,
                      }, visibleAttempt.sessionId, visibleAttempt)}
                    >
                      Retry message
                    </Button>
                  </ChatNotice>
                ) : null}
                {attemptFailed && visibleAttempt ? (
                  <ChatNotice error>
                    <span>The message could not be completed. {currentTurn?.turn_id === visibleAttempt.turnId ? currentTurn.error : null} The sent text remains above.</span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={retryKeyUnavailable}
                      onClick={() => void runSend({
                        content: visibleAttempt.content,
                        attachmentIds: visibleAttempt.attachmentIds,
                        attachmentParts: visibleAttempt.attachmentParts,
                      }, visibleAttempt.sessionId, visibleAttempt)}
                    >
                      Retry message
                    </Button>
                  </ChatNotice>
                ) : null}
                {retryKeyUnavailable && (attemptCancelled || attemptFailed) ? (
                  <ChatNotice error><span>Retry unavailable: the server did not provide the original request idempotency key.</span></ChatNotice>
                ) : null}
              </div>
              <div className="workstream-chat__thread">
                <ReviewOperationContext.Provider value={openAction}>
                  <Thread
                    components={components}
                    draft={draft}
                    onDraftChange={changeDraft}
                    composerPlaceholder={objectiveComposerPlaceholder(workstream.moduleId, empty)}
                    attachmentHint={SESSION_ATTACHMENT_HINT}
                    composerLabel={`${workstream.title} composer`}
                    messageLabel={`Message ${workstream.title}`}
                    sendLabel={`Send to ${workstream.title}`}
                    transcriptLabel={`${workstream.title} transcript`}
                    workingLabel="AILA is working"
                    composerTestId="workstream-composer"
                    allowAlternatives={sessionId !== null && !alternativePending}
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

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(nextOpen, eventDetails) => {
          if (nextOpen) return;
          if (deletePendingRef.current) {
            eventDetails.cancel();
            return;
          }
          closeDelete();
        }}
      >
        {deleteTarget ? (
          <AlertDialogContent
            ref={deleteDialogRef}
            initialFocus={deleteCancelRef}
            finalFocus={false}
            aria-modal="true"
            aria-busy={deletePending}
            onKeyDown={(event) => {
              if (event.key === "Escape" && deletePendingRef.current) {
                event.preventDefault();
                event.stopPropagation();
              }
            }}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>Delete conversation?</AlertDialogTitle>
              <AlertDialogDescription className="break-words">
                This permanently deletes <strong className="text-foreground">{deleteTarget.title}</strong> and all of its messages. This cannot be undone.
              </AlertDialogDescription>
            </AlertDialogHeader>
            {deleteError ? (
              <Alert variant="destructive" role="alert">
                <AlertDescription>{deleteError}</AlertDescription>
              </Alert>
            ) : null}
            {deletePending ? <div role="status" className="text-sm text-muted-foreground">Deleting conversation…</div> : null}
            <AlertDialogFooter>
              <AlertDialogCancel ref={deleteCancelRef} disabled={deletePending}>
                Keep conversation
              </AlertDialogCancel>
              <AlertDialogAction
                type="button"
                variant="destructive"
                disabled={deletePending}
                onClick={() => void confirmDelete()}
              >
                {deletePending ? "Deleting…" : "Delete conversation"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        ) : null}
      </AlertDialog>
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
  onOpenXRay,
}: {
  workstream: Workstream;
  specialist: WorkstreamSpecialist;
  onDraftChange: WorkstreamChatProps["onSpecialistDraftChange"];
  onOpenSpecialist: WorkstreamChatProps["onOpenSpecialist"];
  onShowChat: WorkstreamChatProps["onShowChat"];
  onOpenXRay: WorkstreamChatProps["onOpenXRay"];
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
  const vrInvestigation = useInvestigation(isVr ? investigationId : null);
  const malwareInvestigation = useMalwareInvestigation(isMalware ? investigationId : null);
  const investigationQuery = isMalware ? malwareInvestigation : vrInvestigation;
  const investigation = investigationQuery.data;
  const branch = branchesQuery.data?.find((candidate) => candidate.id === branchId);
  const branchKnown = branch !== undefined;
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
    if (!text || !branchKnown) return;
    const operation = acquireSend(sendKey);
    if (!operation) return;
    const current: SpecialistAttempt = {
      id: crypto.randomUUID(),
      workstreamId: workstream.id,
      investigationId,
      branchId,
      content: text,
      knownMessageIds: new Set(messages.map((message) => message.id)),
    };
    const submittedDraft = draftRef.current;
    const ownsSubmittedDraft = submittedDraft.trim() === text;
    if (ownsSubmittedDraft) {
      draftRef.current = "";
      onDraftChange(workstream.id, "", submittedDraft);
    }
    publishAttempt(current);
    try {
      const request = { text, intent: "steering", branchId };
      if (isMalware) await postMalwareMessage.mutateAsync(request);
      else await postVrMessage.mutateAsync(request);
    } catch (error) {
      const contextIsCurrent = activeSpecialistContexts.get(current.workstreamId) === contextKey;
      const attemptIsCurrent = attemptRef.current?.id === current.id;
      if (contextIsCurrent && attemptIsCurrent) {
        publishAttempt(null);
        if (ownsSubmittedDraft && draftRef.current === "") {
          draftRef.current = submittedDraft;
          onDraftChange(current.workstreamId, submittedDraft, "");
        }
      }
      toast.fail("steer specialist", error);
    } finally {
      releaseSend(sendKey, operation);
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
  const investigationStatus = investigation?.status ?? "unknown";
  const terminalInvestigation = ["completed", "failed", "abandoned", "stalled"].includes(investigationStatus);
  const lifecycleNotice = sending
    ? "Submitting steering to the durable specialist transcript…"
    : visibleAttempt
      ? "Steering accepted. Waiting for the durable transcript to refresh; no cancellation is available in specialist chat."
      : terminalInvestigation
        ? `Investigation ${investigationStatus}. New steering is recorded, but no worker is running.`
        : investigationStatus === "paused"
          ? "Investigation paused. Steering remains queued until an operator resumes it in X-Ray."
          : branch && branch.status !== "active"
            ? `Specialist branch ${branch.status}. Steering is asynchronous; review execution controls in X-Ray.`
            : `Investigation ${investigationStatus}. Steering is asynchronous; execution and cancellation are managed in X-Ray.`;
  const lifecycleState = sending ? "submitting" : visibleAttempt ? "accepted" : investigationStatus;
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
    }
    return [...durableMessages, ...local];
  }, [durableMessages, visibleAttempt]);
  const convertedMessages = useExternalMessageConverter({
    callback: convertWorkstreamMessage,
    messages: displayMessages,
    // VR/malware expose investigation-level controls in X-Ray, not a
    // branch-turn cancellation endpoint. Do not simulate a Stop action here.
    isRunning: false,
    joinStrategy: "none",
  });
  const runtime = useExternalStoreRuntime({
    messages: convertedMessages,
    isLoading: (branchesQuery.isLoading && !branchesQuery.data) || (branchKnown && messagesQuery.isLoading && !messagesQuery.data),
    isDisabled: !branchKnown,
    isSendDisabled: sending,
    onNew,
  });
  const specialistState = branchesQuery.isError
    || investigationQuery.isError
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
        data-turn-state={lifecycleState}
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
            {sending ? (
              <ChatNotice><span role="status" aria-label={`${specialist.title} is working`}>Working…</span></ChatNotice>
            ) : null}
            {!sending && branchKnown ? (
              <ChatNotice>
                <span>{lifecycleNotice}</span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => onOpenXRay({ id: investigationId, title: workstream.bound?.title ?? specialist.title })}
                >
                  Open X-Ray lifecycle controls
                </Button>
              </ChatNotice>
            ) : null}
            {investigationQuery.isError ? (
              <ChatNotice error>
                <span>Investigation lifecycle unavailable: {apiErrDetail(investigationQuery.error)}</span>
                <Button type="button" variant="outline" size="sm" onClick={() => void investigationQuery.refetch()}>Retry lifecycle</Button>
              </ChatNotice>
            ) : null}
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
        onOpenXRay={props.onOpenXRay}
      />
    );
  }
  return <ObjectiveChat {...props} />;
}
