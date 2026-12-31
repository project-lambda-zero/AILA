import type { MessageStatus, ThreadMessageLike, ToolCallMessagePart } from "@assistant-ui/react";

import type { SessionOperationAction } from "../../api/operations";
import type { SessionEventEnvelope, JsonObject, JsonValue } from "../../api/sessionEvents";
import type { SessionMessage, SessionQuestion, SessionQuestionOption, SessionTurn, SessionTurnStatus } from "../../api/sessions";

export type ProjectedMessagePart = Exclude<ThreadMessageLike["content"], string>[number];

export interface ProjectedSessionMessage {
  id: string;
  turnId: string | null;
  attempt?: number;
  role: "user" | "assistant" | "system";
  content: readonly ProjectedMessagePart[];
  createdAt?: Date;
  status?: MessageStatus;
  actions?: SessionOperationAction[];
}

interface ToolState {
  part: ProjectedMessagePart & { type: "tool-call" };
  phase: "running" | "completed" | "failed";
}

interface AttemptProjection {
  attempt: number;
  status: SessionTurnStatus;
  error: string | null;
  createdAt: string;
  parts: ProjectedMessagePart[];
  tools: Map<string, ToolState>;
  questions: Map<string, SessionQuestion>;
  actions: Map<string, SessionOperationAction>;
  hasAssistantOutput: boolean;
}

interface TurnProjection {
  turnId: string;
  attempt: number;
  statusAttempt: number;
  statusSequence: number;
  latestSequence: number;
  status: SessionTurnStatus;
  error: string | null;
  createdAt: string;
  attempts: Map<number, AttemptProjection>;
}

export interface SessionConversationProjection {
  messages: ProjectedSessionMessage[];
  turn: SessionTurn | null;
}

const ACTIVE_STATUSES = new Set<SessionTurnStatus>(["queued", "running", "waiting_for_user", "cancelling"]);
const TERMINAL_STATUSES = new Set<SessionTurnStatus>(["completed", "failed", "cancelled"]);

function objectValue(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function questionOptions(value: unknown): SessionQuestionOption[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const option = objectValue(entry);
    const id = stringValue(option?.id);
    const label = stringValue(option?.label);
    if (!id || !label) return [];
    return [{ id, label, description: typeof option?.description === "string" ? option.description : "" }];
  });
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function questionResponsePayload(response: SessionQuestion["response"]): JsonObject {
  return response ? {
    selected_option_ids: [...response.selected_option_ids],
    freeform_text: response.freeform_text,
    decline: response.decline,
    cancel: response.cancel,
  } : {};
}

function dateValue(value: string | null | undefined): Date | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function jsonObject(value: unknown): JsonObject {
  return objectValue(value) as JsonObject | null ?? {};
}

function toolArguments(value: unknown): JsonObject {
  if (typeof value !== "string") return jsonObject(value);
  try {
    const parsed: unknown = JSON.parse(value);
    return jsonObject(parsed);
  } catch {
    return { input: value };
  }
}

function jsonValue(value: unknown): JsonValue {
  return value === undefined ? null : value as JsonValue;
}

function messageStatus(turn: Pick<TurnProjection, "status" | "error">): MessageStatus {
  if (turn.status === "waiting_for_user") return { type: "requires-action", reason: "interrupt" };
  if (ACTIVE_STATUSES.has(turn.status)) return { type: "running" };
  if (turn.status === "failed") return { type: "incomplete", reason: "error", error: turn.error ?? "Turn failed" };
  if (turn.status === "cancelled") return { type: "incomplete", reason: "cancelled" };
  return { type: "complete", reason: "stop" };
}

function durableToolPart(part: Record<string, unknown>): (ProjectedMessagePart & { type: "tool-call" }) | null {
  const toolCallId = stringValue(part.toolCallId ?? part.tool_call_id ?? part.provider_tool_call_id);
  const toolName = stringValue(part.toolName ?? part.tool_name ?? part.name);
  if (!toolCallId || !toolName) return null;
  const args = toolArguments(part.args ?? part.arguments);
  const converted: ProjectedMessagePart & { type: "tool-call" } = {
    type: "tool-call",
    toolCallId,
    toolName,
    args,
    argsText: typeof part.argsText === "string" ? part.argsText : JSON.stringify(args),
    ...(Object.hasOwn(part, "result") ? { result: jsonValue(part.result) } : {}),
    ...(part.isError === true || part.is_error === true ? { isError: true } : {}),
    ...(objectValue(part.approval) ? { approval: part.approval as ToolCallMessagePart["approval"] } : {}),
  };
  return converted;
}

function sourcePart(value: unknown, fallbackId: string): ProjectedMessagePart | null {
  const part = objectValue(value);
  if (!part) return null;
  const id = stringValue(part.id ?? part.source_id) ?? fallbackId;
  const url = stringValue(part.url);
  const title = stringValue(part.title);
  const snippet = stringValue(part.snippet ?? part.text ?? part.content);
  const providerMetadata = snippet ? { snippet: { text: snippet } } : undefined;
  if (url) {
    return {
      type: "source",
      sourceType: "url",
      id,
      url,
      ...(title ? { title } : {}),
      ...(providerMetadata ? { providerMetadata } : {}),
    };
  }
  const documentTitle = title ?? stringValue(part.filename);
  if (!documentTitle) return null;
  return {
    type: "source",
    sourceType: "document",
    id,
    title: documentTitle,
    mediaType: stringValue(part.mediaType ?? part.media_type) ?? "application/octet-stream",
    ...(typeof part.filename === "string" ? { filename: part.filename } : {}),
    ...(providerMetadata ? { providerMetadata } : {}),
  };
}

function durableParts(message: SessionMessage): ProjectedMessagePart[] {
  const attachments = new Map((message.attachments ?? []).map((attachment) => [attachment.attachment_id, attachment]));
  const converted: ProjectedMessagePart[] = [];
  for (const raw of message.parts ?? []) {
    const part = objectValue(raw);
    if (!part) continue;
    if (part.type === "text" && typeof part.text === "string") {
      converted.push({ type: "text", text: part.text });
      continue;
    }
    if (part.type === "source") {
      const source = sourcePart(part, `${message.message_id}:source:${converted.length}`);
      if (source) converted.push(source);
      continue;
    }
    if (part.type === "tool-call" || part.type === "tool_call") {
      const tool = durableToolPart(part);
      if (tool) converted.push(tool);
      continue;
    }
    if (part.type === "file" && typeof part.data === "string") {
      converted.push({
        type: "file",
        data: part.data,
        mimeType: stringValue(part.mimeType ?? part.mime_type) ?? "application/octet-stream",
        ...(typeof part.filename === "string" ? { filename: part.filename } : {}),
        ...(part.sourceType === "id" || part.source_type === "id" ? { sourceType: "id" } : {}),
      });
      continue;
    }
    if (part.type === "attachment") {
      const attachmentId = stringValue(part.attachment_id);
      const attachment = attachmentId ? attachments.get(attachmentId) : undefined;
      if (attachmentId) {
        converted.push({
          type: "file",
          id: attachmentId,
          data: attachmentId,
          sourceType: "id",
          filename: attachment?.filename ?? stringValue(part.filename) ?? "Attachment",
          mimeType: attachment?.media_type ?? stringValue(part.media_type) ?? "application/octet-stream",
        });
      }
    }
  }
  if (!converted.some((part) => part.type === "text") && message.content) {
    converted.unshift({ type: "text", text: message.content });
  }
  if (message.role === "user") {
    const present = new Set(converted.flatMap((part) => part.type === "file" && part.sourceType === "id" ? [part.data] : []));
    for (const attachment of message.attachments ?? []) {
      if (present.has(attachment.attachment_id)) continue;
      converted.push({
        type: "file",
        id: attachment.attachment_id,
        data: attachment.attachment_id,
        sourceType: "id",
        filename: attachment.filename,
        mimeType: attachment.media_type,
      });
    }
  }
  return converted;
}

function newAttemptProjection(attempt: number, status: SessionTurnStatus, error: string | null, createdAt: string): AttemptProjection {
  return {
    attempt,
    status,
    error,
    createdAt,
    parts: [],
    tools: new Map(),
    questions: new Map(),
    actions: new Map(),
    hasAssistantOutput: false,
  };
}

function newTurnProjection(turn: SessionTurn, snapshotCursor = 0): TurnProjection {
  return {
    turnId: turn.turn_id,
    attempt: turn.attempt,
    statusAttempt: turn.attempt,
    statusSequence: snapshotCursor,
    latestSequence: snapshotCursor,
    status: turn.status,
    error: turn.error,
    createdAt: turn.created_at,
    attempts: new Map([[turn.attempt, newAttemptProjection(turn.attempt, turn.status, turn.error, turn.created_at)]]),
  };
}

function attemptProjection(turn: TurnProjection, attempt: number, createdAt: string): AttemptProjection {
  let projection = turn.attempts.get(attempt);
  if (!projection) {
    projection = newAttemptProjection(attempt, "queued", null, createdAt);
    turn.attempts.set(attempt, projection);
  }
  turn.attempt = Math.max(turn.attempt, attempt);
  return projection;
}

function eventTurnProjection(
  turns: Map<string, TurnProjection>,
  turnId: string,
  event: SessionEventEnvelope,
): TurnProjection {
  let turn = turns.get(turnId);
  if (!turn) {
    const attempt = typeof event.payload.attempt === "number" ? event.payload.attempt : 0;
    turn = newTurnProjection({
      turn_id: turnId,
      session_id: event.stream_id.slice("session:".length),
      idempotency_key: "",
      user_message_id: "",
      assistant_message_id: null,
      status: "queued",
      attempt,
      task_id: null,
      error: null,
      created_at: event.created_at,
      updated_at: event.created_at,
      started_at: null,
      completed_at: null,
    });
    turns.set(turnId, turn);
  }
  return turn;
}

function transition(
  turn: TurnProjection,
  attempt: AttemptProjection,
  event: SessionEventEnvelope,
  eventAttempt: number,
): void {
  const eventType = event.event_type;
  if (eventType === "turn.requeued") {
    attempt.status = "queued";
    attempt.error = null;
  } else if (eventType === "turn.completed" || eventType === "turn.failed" || eventType === "turn.cancelled") {
    attempt.status = eventType === "turn.completed" ? "completed" : eventType === "turn.failed" ? "failed" : "cancelled";
    attempt.error = typeof event.payload.error === "string" ? event.payload.error : null;
  } else if (eventType === "turn.cancelling" || eventType === "turn.cancellation_requested") {
    attempt.status = "cancelling";
  } else if (eventType === "turn.started") {
    attempt.status = "running";
  } else if (eventType === "question.asked") {
    attempt.status = "waiting_for_user";
  } else if (eventType === "question.settled" || eventType === "question.answered" || eventType === "question.dismissed") {
    attempt.status = "queued";
  } else if (eventType === "turn.queued") {
    attempt.status = "queued";
  } else {
    return;
  }

  if (eventAttempt < turn.statusAttempt) return;
  if (eventAttempt === turn.statusAttempt && event.sequence <= turn.statusSequence) return;
  turn.statusAttempt = eventAttempt;
  turn.statusSequence = event.sequence;
  turn.status = attempt.status;
  turn.error = attempt.error;
}

function upsertTool(attempt: AttemptProjection, event: SessionEventEnvelope): ToolState | null {
  const payload = event.payload;
  const toolCallId = stringValue(payload.tool_call_id ?? payload.provider_tool_call_id);
  if (!toolCallId) return null;
  const name = stringValue(payload.name ?? payload.tool_name) ?? "ask_user";
  let tool = attempt.tools.get(toolCallId);
  if (!tool) {
    const args = toolArguments(payload.arguments ?? payload.args);
    const part: ProjectedMessagePart & { type: "tool-call" } = {
      type: "tool-call",
      toolCallId,
      toolName: name,
      args,
      argsText: JSON.stringify(args),
    };
    tool = { part, phase: "running" };
    attempt.tools.set(toolCallId, tool);
    attempt.parts.push(part);
  }
  attempt.hasAssistantOutput = true;
  return tool;
}

function replaceToolPart(attempt: AttemptProjection, tool: ToolState): void {
  const index = attempt.parts.findIndex((part) => part.type === "tool-call" && part.toolCallId === tool.part.toolCallId);
  if (index >= 0) attempt.parts[index] = tool.part;
}

function applyQuestion(turnId: string, attempt: AttemptProjection, event: SessionEventEnvelope): void {
  const payload = event.payload;
  const questionId = stringValue(payload.question_id);
  if (!questionId) return;
  const previous = attempt.questions.get(questionId);
  const providerToolCallId = stringValue(payload.provider_tool_call_id) ?? previous?.provider_tool_call_id;
  if (!providerToolCallId) return;
  const response = objectValue(payload.response);
  const status = event.event_type === "question.asked"
    ? "pending"
    : stringValue(payload.status) ?? (event.event_type === "question.dismissed" ? "declined" : "answered");
  const question: SessionQuestion = {
    question_id: questionId,
    turn_id: turnId,
    provider_tool_call_id: providerToolCallId,
    prompt: previous?.prompt ?? stringValue(payload.prompt) ?? "Answer the question",
    options: previous?.options ?? questionOptions(payload.options),
    allow_freeform: previous?.allow_freeform ?? payload.allow_freeform === true,
    multi_select: previous?.multi_select ?? payload.multi_select === true,
    dismissible: previous?.dismissible ?? payload.dismissible === true,
    status: status as SessionQuestion["status"],
    response: response as SessionQuestion["response"],
    created_at: previous?.created_at ?? event.created_at,
    updated_at: event.created_at,
    settled_at: status === "pending" ? null : event.created_at,
  };
  attempt.questions.set(questionId, question);
  const tool = upsertTool(attempt, { ...event, payload: { ...payload, tool_call_id: providerToolCallId, name: "ask_user" } });
  if (!tool) return;
  const options = question.options.map((option) => ({ ...option, kind: "_answer" }));
  const selected = question.response?.selected_option_ids ?? [];
  const freeform = question.response?.freeform_text;
  const groupedAnswer = {
    ...(selected.length > 0 ? { optionIds: selected } : {}),
    ...(freeform !== null && freeform !== undefined ? { text: freeform } : {}),
  };
  const approval: NonNullable<ToolCallMessagePart["approval"]> = {
    id: question.question_id,
    prompt: question.prompt,
    display: question.multi_select ? "questions" : question.options.length > 0 ? "select" : "text",
    allowFreeform: question.allow_freeform,
    dismissible: question.dismissible,
    options,
    ...(question.multi_select ? {
      questions: [{
        id: question.question_id,
        prompt: question.prompt,
        options,
        multiple: true,
        allowFreeform: question.allow_freeform,
      }],
    } : {}),
    ...(question.status === "answered" ? {
      approved: true,
      ...(question.multi_select
        ? { answers: { [question.question_id]: groupedAnswer } }
        : {
            ...(selected.length > 0 ? { optionId: selected[0] } : {}),
            ...(freeform !== null && freeform !== undefined ? { text: freeform } : {}),
          }),
    } : {}),
    ...(question.status === "declined" ? { approved: false } : {}),
    ...(question.status === "cancelled" ? { resolution: "cancelled" } : {}),
  };
  tool.part = { ...tool.part, approval };
  replaceToolPart(attempt, tool);
}

function completeOperationAction(action: Record<string, unknown>): boolean {
  return typeof action.label === "string" && action.label.length > 0
    && typeof action.summary === "string"
    && typeof action.risk === "string"
    && typeof action.delivery === "string"
    && typeof action.fingerprint === "string"
    && typeof action.idempotency_key === "string"
    && typeof action.status === "string"
    && objectValue(action.arguments) !== null
    && "result" in action && "error" in action
    && "confirmed_at" in action && "completed_at" in action;
}

function applyOperation(attempt: AttemptProjection, event: SessionEventEnvelope): void {
  const payload = event.payload;
  const operationId = stringValue(payload.operation_id);
  const actionId = stringValue(payload.action_id ?? payload.id);
  if (!operationId || !actionId) return;
  const previous = attempt.actions.get(actionId);
  const action = {
    ...previous,
    ...payload,
    id: actionId,
    kind: "operation",
    operation_id: operationId,
    created_at: previous?.created_at ?? event.created_at,
    updated_at: event.created_at,
  } as Record<string, unknown>;
  if (!completeOperationAction(action)) return;
  attempt.actions.set(actionId, action as unknown as SessionOperationAction);
  attempt.hasAssistantOutput = true;
}

function applyEvent(turns: Map<string, TurnProjection>, event: SessionEventEnvelope): void {
  const turnId = stringValue(event.payload.turn_id);
  if (!turnId) return;
  const turn = eventTurnProjection(turns, turnId, event);
  turn.latestSequence = Math.max(turn.latestSequence, event.sequence);
  const rawAttempt = event.payload.attempt;
  const eventAttempt = typeof rawAttempt === "number" && Number.isSafeInteger(rawAttempt) ? rawAttempt : turn.attempt;
  const attempt = attemptProjection(turn, eventAttempt, event.created_at);
  transition(turn, attempt, event, eventAttempt);
  if (event.event_type === "assistant.delta" && typeof event.payload.delta === "string") {
    const last = attempt.parts.at(-1);
    if (last?.type === "text") attempt.parts[attempt.parts.length - 1] = { ...last, text: last.text + event.payload.delta };
    else attempt.parts.push({ type: "text", text: event.payload.delta });
    attempt.hasAssistantOutput = true;
  } else if (["assistant.source", "assistant.citation", "source.created", "citation.created"].includes(event.event_type)) {
    const source = sourcePart(event.payload.source ?? event.payload, `${event.event_id}:source`);
    if (source) {
      attempt.parts.push(source);
      attempt.hasAssistantOutput = true;
    }
  } else if (["tool.started", "tool.proposed"].includes(event.event_type)) {
    upsertTool(attempt, event);
  } else if (event.event_type === "tool.completed" || event.event_type === "tool.failed") {
    const tool = upsertTool(attempt, event);
    if (tool) {
      const failed = event.event_type === "tool.failed";
      tool.phase = failed ? "failed" : "completed";
      tool.part = {
        ...tool.part,
        result: jsonValue(event.payload.result ?? (failed ? { error: event.payload.error ?? "Tool failed" } : null)),
        ...(failed ? { isError: true } : { isError: false }),
      };
      replaceToolPart(attempt, tool);
    }
  } else if (["question.asked", "question.settled", "question.answered", "question.dismissed"].includes(event.event_type)) {
    applyQuestion(turnId, attempt, event);
  } else if (event.event_type === "operation.updated") {
    applyOperation(attempt, event);
  }
}

function projectedAssistant(turn: TurnProjection, attempt: AttemptProjection): ProjectedSessionMessage {
  const current = attempt.attempt === turn.statusAttempt;
  return {
    id: `turn-${turn.turnId}-attempt-${attempt.attempt}-assistant`,
    turnId: turn.turnId,
    attempt: attempt.attempt,
    role: "assistant",
    content: attempt.parts,
    createdAt: dateValue(attempt.createdAt),
    status: messageStatus(current ? turn : attempt),
    actions: Array.from(attempt.actions.values()),
  };
}

export interface SessionConversationInput {
  messages: readonly SessionMessage[];
  events: readonly SessionEventEnvelope[];
  active?: SessionTurn | null;
  latest?: SessionTurn | null;
  snapshotCursor?: number;
  pendingQuestion?: SessionQuestion | null;
  answeredQuestions?: ReadonlyMap<string, SessionQuestion>;
}

function mergeSnapshot(turns: Map<string, TurnProjection>, snapshot: SessionTurn, snapshotCursor: number): void {
  const existing = turns.get(snapshot.turn_id);
  if (!existing) {
    turns.set(snapshot.turn_id, newTurnProjection(snapshot, snapshotCursor));
    return;
  }
  const terminalSnapshotWithoutCursor = snapshotCursor === 0
    && TERMINAL_STATUSES.has(snapshot.status)
    && !TERMINAL_STATUSES.has(existing.status)
    && snapshot.attempt >= existing.attempt;
  if (snapshotCursor < existing.latestSequence && !terminalSnapshotWithoutCursor) return;
  existing.attempt = Math.max(existing.attempt, snapshot.attempt);
  existing.statusAttempt = snapshot.attempt;
  existing.statusSequence = snapshotCursor;
  existing.latestSequence = Math.max(existing.latestSequence, snapshotCursor);
  existing.status = snapshot.status;
  existing.error = snapshot.error;
  const attempt = attemptProjection(existing, snapshot.attempt, snapshot.created_at);
  attempt.status = snapshot.status;
  attempt.error = snapshot.error;
}

/** Stateful live projection. Accepted deltas visit only their turn/attempt;
 * the transport journal may compact without discarding the projected content. */
export class SessionConversationProjector {
  private readonly turns = new Map<string, TurnProjection>();
  private readonly lastEvents = new Map<string, SessionEventEnvelope>();
  private cursor = 0;

  accept(event: SessionEventEnvelope): void {
    if (event.sequence <= this.cursor) return;
    applyEvent(this.turns, event);
    const turnId = stringValue(event.payload.turn_id);
    if (turnId) this.lastEvents.set(turnId, event);
    this.cursor = Math.max(this.cursor, event.sequence);
  }

  reset(): void {
    this.turns.clear();
    this.lastEvents.clear();
    this.cursor = 0;
  }

  project(input: SessionConversationInput): SessionConversationProjection {
    const turns = this.turns;
    const snapshotTurn = input.active ?? input.latest ?? null;
    if (snapshotTurn) mergeSnapshot(turns, snapshotTurn, input.snapshotCursor ?? 0);
    for (const event of input.events) this.accept(event);

    const pendingQuestion = input.pendingQuestion;
    if (pendingQuestion) {
      const turn = turns.get(pendingQuestion.turn_id) ?? eventTurnProjection(turns, pendingQuestion.turn_id, {
        event_id: `snapshot-${pendingQuestion.question_id}`,
        stream_id: "session:session",
        sequence: 0,
        event_type: "question.asked",
        payload: {},
        created_at: pendingQuestion.created_at,
      });
      const attempt = attemptProjection(turn, turn.statusAttempt, pendingQuestion.created_at);
      const existing = attempt.questions.get(pendingQuestion.question_id);
      if (!existing || existing.status === "pending") {
        if (!TERMINAL_STATUSES.has(turn.status) && turn.status !== "cancelling") {
          turn.status = "waiting_for_user";
          attempt.status = "waiting_for_user";
        }
        applyQuestion(turn.turnId, attempt, {
          event_id: `snapshot-${pendingQuestion.question_id}`,
          stream_id: "session:session",
          sequence: 0,
          event_type: "question.asked",
          payload: {
            ...pendingQuestion,
            options: pendingQuestion.options.map(({ id, label, description }) => ({ id, label, description })),
            response: questionResponsePayload(pendingQuestion.response),
          },
          created_at: pendingQuestion.created_at,
        });
      }
    }
    for (const [questionId, question] of input.answeredQuestions ?? []) {
      const turn = turns.get(question.turn_id);
      if (turn) {
        const attempt = attemptProjection(turn, turn.statusAttempt, question.updated_at);
        if (turn.status === "waiting_for_user") {
          turn.status = "queued";
          attempt.status = "queued";
        }
        applyQuestion(turn.turnId, attempt, {
          event_id: `local-${questionId}`,
          stream_id: `session:${question.turn_id}`,
          sequence: 0,
          event_type: "question.settled",
          payload: {
            ...question,
            options: question.options.map(({ id, label, description }) => ({ id, label, description })),
            question_id: questionId,
            response: questionResponsePayload(question.response),
            status: question.status,
          },
          created_at: question.updated_at,
        });
      }
    }

    const synthetic = new Map<string, ProjectedSessionMessage>();
    for (const turn of turns.values()) {
      for (const attempt of [...turn.attempts.values()].sort((left, right) => left.attempt - right.attempt)) {
        if (!attempt.hasAssistantOutput) continue;
        synthetic.set(`${turn.turnId}:${attempt.attempt}`, projectedAssistant(turn, attempt));
      }
    }
    const durableSyntheticKeys = new Set(input.messages.flatMap((message) => {
      if (message.role !== "assistant" || !message.turn_id) return [];
      const turn = turns.get(message.turn_id);
      return [`${message.turn_id}:${turn?.statusAttempt ?? turn?.attempt ?? 0}`];
    }));

    const output: ProjectedSessionMessage[] = [];
    const inserted = new Set<string>();
    for (const message of input.messages) {
      const turn = message.turn_id ? turns.get(message.turn_id) : undefined;
      const currentAttempt = turn?.attempts.get(turn.statusAttempt);
      const liveActions = currentAttempt ? Array.from(currentAttempt.actions.values()) : [];
      const durableActions = message.actions ?? [];
      const actionIds = new Set(durableActions.map((action) => action.id));
      const durableContent = durableParts(message);
      const pendingKey = message.role === "assistant" && message.turn_id
        ? `${message.turn_id}:${turn?.statusAttempt ?? turn?.attempt ?? 0}`
        : null;
      const pending = pendingKey ? synthetic.get(pendingKey) : undefined;
      let content = durableContent;
      if (pending) {
        const durableToolIds = new Set(durableContent.flatMap((part) => part.type === "tool-call" ? [part.toolCallId] : []));
        const durableSourceIds = new Set(durableContent.flatMap((part) => part.type === "source" ? [part.id] : []));
        content = [
          ...pending.content.filter((part) => part.type !== "text"
            && (part.type !== "tool-call" || !durableToolIds.has(part.toolCallId))
            && (part.type !== "source" || !durableSourceIds.has(part.id))),
          ...durableContent,
        ];
        inserted.add(pending.id);
      }
      output.push({
        id: message.message_id,
        turnId: message.turn_id ?? null,
        ...(message.role === "assistant" && turn ? { attempt: turn.statusAttempt } : {}),
        role: message.role,
        content,
        createdAt: dateValue(message.created_at),
        ...(message.role === "assistant" ? {
          status: turn ? messageStatus(turn) : { type: "complete", reason: "stop" } as MessageStatus,
        } : {}),
        actions: [...durableActions, ...liveActions.filter((action) => !actionIds.has(action.id))],
      });
      if (message.role === "user" && message.turn_id) {
        for (const [key, pendingForTurn] of synthetic) {
          if (pendingForTurn.turnId !== message.turn_id || durableSyntheticKeys.has(key) || inserted.has(pendingForTurn.id)) continue;
          output.push(pendingForTurn);
          inserted.add(pendingForTurn.id);
        }
      }
    }
    for (const [key, message] of synthetic) {
      if (!inserted.has(message.id) && !durableSyntheticKeys.has(key)) output.push(message);
    }

    let selected: TurnProjection | null = snapshotTurn ? turns.get(snapshotTurn.turn_id) ?? null : null;
    for (const candidate of turns.values()) {
      if (candidate === selected) continue;
      if (!selected) {
        selected = candidate;
        continue;
      }
      const createdOrder = candidate.createdAt.localeCompare(selected.createdAt);
      if (snapshotTurn) {
        const isAfterSnapshot = candidate.latestSequence > (input.snapshotCursor ?? 0);
        if (isAfterSnapshot && (createdOrder > 0 || (createdOrder === 0 && candidate.latestSequence > selected.latestSequence))) {
          selected = candidate;
        }
      } else if (createdOrder > 0 || (createdOrder === 0 && candidate.latestSequence > selected.latestSequence)) {
        selected = candidate;
      }
    }
    if (!selected) return { messages: output, turn: null };
    const selectedSnapshot = snapshotTurn?.turn_id === selected.turnId ? snapshotTurn : null;
    const lastEvent = this.lastEvents.get(selected.turnId);
    const turn: SessionTurn = {
      turn_id: selected.turnId,
      session_id: selectedSnapshot?.session_id ?? lastEvent?.stream_id.slice(8) ?? "",
      idempotency_key: selectedSnapshot?.idempotency_key ?? "",
      user_message_id: selectedSnapshot?.user_message_id ?? "",
      assistant_message_id: selectedSnapshot?.assistant_message_id ?? null,
      status: selected.status,
      attempt: selected.attempt,
      task_id: selectedSnapshot?.task_id ?? null,
      error: selected.error,
      created_at: selected.createdAt,
      updated_at: lastEvent?.created_at ?? selectedSnapshot?.updated_at ?? selected.createdAt,
      started_at: selectedSnapshot?.started_at ?? null,
      completed_at: selectedSnapshot?.completed_at ?? (TERMINAL_STATUSES.has(selected.status) ? lastEvent?.created_at ?? null : null),
    };
    return { messages: output, turn };
  }
}

/** Merge durable rich messages with replayable live output without duplicating a final assistant row. */
export function projectSessionConversation(input: SessionConversationInput): SessionConversationProjection {
  return new SessionConversationProjector().project(input);
}

export function isActiveSessionTurn(status: SessionTurnStatus | null | undefined): boolean {
  return status !== null && status !== undefined && ACTIVE_STATUSES.has(status);
}
