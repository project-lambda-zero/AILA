import { readFileSync } from "node:fs";
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../../api/client";
import type { SessionOperationAction } from "../../api/operations";
import type { SessionMessage, SessionQuestion, SessionTurn, SessionTurnSubmission } from "../../api/sessions";
import type { SessionEventEnvelope } from "../../api/sessionEvents";
import type { Message } from "../../api/types";
import { createWorkstream, type Workstream } from "./model";
import WorkstreamChat, { type WorkstreamChatProps } from "./WorkstreamChat";

const api = vi.hoisted(() => ({
  createSession: vi.fn(),
  updateSession: vi.fn(),
  deleteSession: vi.fn(),
  exportSession: vi.fn(),
  postSessionMessage: vi.fn(),
  cancelSessionTurn: vi.fn(),
  editSessionTurn: vi.fn(),
  regenerateSessionTurn: vi.fn(),
  selectSessionBranch: vi.fn(),
  getSessionTurn: vi.fn(),
  respondToSessionQuestion: vi.fn(),
  stageSessionAttachment: vi.fn(),
  removeSessionAttachment: vi.fn(),
  awaitReadySessionAttachment: vi.fn(),
  downloadSessionAttachment: vi.fn(),
  useSessionTurns: vi.fn(),
  useSessionTurn: vi.fn(),
  useSessionTurnAlternatives: vi.fn(),
  useSessionEvents: vi.fn(),
  postSpecialistMessage: vi.fn(),
  useBranches: vi.fn(),
  useInvestigation: vi.fn(),
  useMessages: vi.fn(),
  useSessionMessages: vi.fn(),
  useSession: vi.fn(),
  useSessions: vi.fn(),
  toastFail: vi.fn(),
}));

vi.mock("../../api/sessions", () => ({
  useCreateSession: () => ({ isPending: false, mutateAsync: api.createSession }),
  useUpdateSession: () => ({ mutateAsync: api.updateSession }),
  useDeleteSession: () => ({ mutateAsync: api.deleteSession }),
  exportSession: api.exportSession,
  useSubmitSessionMessage: () => ({ mutateAsync: api.postSessionMessage }),
  useSessionMessages: api.useSessionMessages,
  useSessionMessageHistory: api.useSessionMessages,
  useSessionTurns: api.useSessionTurns,
  useSessionTurn: api.useSessionTurn,
  useSessionTurnAlternatives: api.useSessionTurnAlternatives,
  useSession: api.useSession,
  useSessions: api.useSessions,
  cancelSessionTurn: api.cancelSessionTurn,
  editSessionTurn: api.editSessionTurn,
  regenerateSessionTurn: api.regenerateSessionTurn,
  selectSessionBranch: api.selectSessionBranch,
  getSessionTurn: api.getSessionTurn,
  respondToSessionQuestion: api.respondToSessionQuestion,
  stageSessionAttachment: api.stageSessionAttachment,
  removeSessionAttachment: api.removeSessionAttachment,
  awaitReadySessionAttachment: api.awaitReadySessionAttachment,
  downloadSessionAttachment: api.downloadSessionAttachment,
}));

vi.mock("../../api/sessionEvents", () => ({ useSessionEvents: api.useSessionEvents }));

vi.mock("../../api/hooks", () => ({
  useBranches: api.useBranches,
  useInvestigation: api.useInvestigation,
  useMessages: api.useMessages,
  usePostMessage: () => ({ mutateAsync: api.postSpecialistMessage }),
}));

vi.mock("../../api/malwareHooks", () => ({
  useMalwareBranches: () => ({ data: [], isLoading: false, isError: false, refetch: vi.fn() }),
  useMalwareInvestigation: () => ({ data: undefined, isLoading: false, isError: false, refetch: vi.fn() }),
  useMalwareMessages: () => ({ data: [], isLoading: false, isError: false, refetch: vi.fn() }),
  usePostMalwareMessage: () => ({ mutateAsync: api.postSpecialistMessage }),
}));

vi.mock("../chat/OperationActionDialog", () => ({
  default: ({ initialAction }: { initialAction: SessionOperationAction }) => (
    <div role="dialog" aria-label={`Operation ${initialAction.label}`} />
  ),
}));

vi.mock("../toast", () => ({ toast: { fail: api.toastFail } }));

const NOW = "2026-12-15T12:00:00.000Z";
const defaultMatchMedia = globalThis.matchMedia;

function operation(): SessionOperationAction {
  return {
    id: "action-1",
    kind: "operation",
    operation_id: "vr.variant_hunt",
    label: "CVE-2023-4863",
    summary: "Variant research",
    arguments: {},
    risk: "write",
    delivery: "task",
    fingerprint: "fingerprint",
    idempotency_key: "idempotency-key",
    status: "running",
    result: {
      status: "running",
      operation_id: "vr.variant_hunt",
      data: {
        progress: 64,
        stages: [
          { name: "Discovery", status: "completed" },
          { name: "Analysis", status: "completed" },
          { name: "Variant hunt", status: "running" },
          { name: "Validation", status: "pending" },
        ],
      },
      error: null,
      proposal: null,
    },
    error: null,
    created_at: NOW,
    updated_at: NOW,
    confirmed_at: null,
    completed_at: null,
  };
}

function props(workstream: Workstream): WorkstreamChatProps {
  return {
    workstream,
    specialist: null,
    onSessionChange: vi.fn(),
    onDraftChange: vi.fn(),
    onSpecialistDraftChange: vi.fn(),
    onOpenSpecialist: vi.fn(),
    onShowChat: vi.fn(),
    onOpenWizard: vi.fn(),
    onOpenXRay: vi.fn(),
  };
}

function activeWorkstream(): Workstream {
  return {
    ...createWorkstream("workstream-1", "vr", "Heap overflow variants", NOW),
    sessionId: "session-1",
    bound: { id: "investigation-1", title: "Heap overflow variants" },
  };
}

function specialistChatProps(): WorkstreamChatProps {
  const workstream = activeWorkstream();
  return {
    ...props(workstream),
    specialist: {
      title: "Halvar",
      moduleId: "vr",
      investigationId: "investigation-1",
      branchId: "branch-1",
      draft: "",
    },
  };
}

function StatefulWorkstreamChat({ initial }: { initial: WorkstreamChatProps }) {
  const [workstream, setWorkstream] = useState(initial.workstream);
  const [specialist, setSpecialist] = useState(initial.specialist);
  return (
    <WorkstreamChat
      {...initial}
      workstream={workstream}
      specialist={specialist}
      onDraftChange={(workstreamId, draft, expectedDraft) => {
        setWorkstream((current) => (
          current.id === workstreamId
          && (expectedDraft === undefined || current.draft === expectedDraft)
            ? { ...current, draft }
            : current
        ));
      }}
      onSpecialistDraftChange={(workstreamId, draft, expectedDraft) => {
        setSpecialist((current) => (
          current
          && workstream.id === workstreamId
          && (expectedDraft === undefined || current.draft === expectedDraft)
            ? { ...current, draft }
            : current
        ));
      }}
    />
  );
}

function deferred<T>() {
  // The ES2022 test lib predates Promise.withResolvers.
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function turn(status: SessionTurn["status"] = "queued"): SessionTurn {
  return {
    turn_id: "turn-1",
    session_id: "session-1",
    idempotency_key: "turn-request-key",
    user_message_id: "user-1",
    assistant_message_id: null,
    status,
    attempt: 1,
    task_id: "task-1",
    error: status === "failed" ? "Provider unavailable" : null,
    created_at: NOW,
    updated_at: NOW,
    started_at: status === "queued" ? null : NOW,
    completed_at: ["completed", "failed", "cancelled"].includes(status) ? NOW : null,
  };
}

function submission(status: SessionTurn["status"] = "queued"): SessionTurnSubmission {
  return {
    turn: turn(status),
    message: { message_id: "user-1", turn_id: "turn-1", role: "user", content: "Research variants now.", created_at: NOW },
    cursor: 1,
    created: true,
  };
}

function durableConversation(): SessionMessage[] {
  return [
    { ...submission().message, turn_id: "turn-1" } as SessionMessage,
    {
      message_id: "assistant-1",
      turn_id: "turn-1",
      role: "assistant",
      content: "First response",
      created_at: NOW,
    },
  ];
}

function question(status: SessionQuestion["status"] = "pending"): SessionQuestion {
  return {
    question_id: "question-1",
    turn_id: "turn-1",
    provider_tool_call_id: "provider-question-1",
    prompt: "Which variant should I inspect?",
    options: [
      { id: "A", label: "A", description: "First variant" },
      { id: "B", label: "B", description: "Second variant" },
    ],
    allow_freeform: false,
    multi_select: false,
    dismissible: true,
    status,
    response: status === "answered" ? {
      selected_option_ids: ["B"],
      freeform_text: null,
      decline: false,
      cancel: false,
    } : status === "declined" ? {
      selected_option_ids: [],
      freeform_text: null,
      decline: true,
      cancel: false,
    } : null,
    created_at: NOW,
    updated_at: NOW,
    settled_at: status === "pending" ? null : NOW,
  };
}

function sessionEvent(sequence: number, eventType: string, payload: Record<string, unknown>): SessionEventEnvelope {
  return {
    event_id: `event-${sequence}`,
    stream_id: "session:session-1",
    sequence,
    event_type: eventType,
    payload: { turn_id: "turn-1", attempt: 1, ...payload } as SessionEventEnvelope["payload"],
    created_at: NOW,
  };
}

async function dropDocument(file: File): Promise<void> {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Add Attachment" }));
  const fileInput = document.querySelector("input[type='file']") as HTMLInputElement | null;
  if (!fileInput) throw new Error("Attachment file input is required");
  expect(fileInput.accept).not.toContain("image");
  fireEvent.change(fileInput, { target: { files: [file] } });
}

beforeEach(() => {
  vi.clearAllMocks();
  api.useBranches.mockReturnValue({
    data: [{ id: "branch-1", persona_voice: "Halvar", strategy_family: null }],
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  });
  api.useMessages.mockReturnValue({ data: [], isLoading: false, isError: false, refetch: vi.fn() });
  api.useInvestigation.mockReturnValue({
    data: { id: "investigation-1", status: "running" },
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  });
  api.postSpecialistMessage.mockResolvedValue({});
  api.useSessionMessages.mockReturnValue({
    data: { total: 0, page: 1, page_size: 50, pages: 0, items: [] },
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  });
  api.useSession.mockReturnValue({
    data: undefined,
    error: null,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  });
  api.useSessions.mockImplementation((archived: boolean = false) => ({
    data: archived ? { total: 0, items: [] } : {
      total: 2,
      items: [
        {
          session_id: "session-1",
          user_id: "user-1",
          title: "Heap overflow variants",
          created_at: NOW,
          last_message_at: NOW,
          message_count: 2,
        },
        {
          session_id: "session-2",
          user_id: "user-1",
          title: "Earlier research",
          created_at: "2026-12-14T12:00:00.000Z",
          last_message_at: "2026-12-14T12:00:00.000Z",
          message_count: 1,
        },
      ],
    },
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }));
  api.createSession.mockResolvedValue({ session_id: "session-1", title: "Operations" });
  api.updateSession.mockResolvedValue({});
  api.deleteSession.mockResolvedValue({ deleted: "session-2" });
  api.exportSession.mockResolvedValue({ session: {}, messages: [] });
  api.useSessionTurns.mockReturnValue({
    data: { active: null, latest: null },
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  });
  api.useSessionTurn.mockReturnValue({ data: undefined, isLoading: false, isError: false, refetch: vi.fn() });
  api.useSessionTurnAlternatives.mockReturnValue({
    data: { session_id: "session-1", source_turn_id: "turn-1", parent_turn_id: null, active_turn_id: "turn-1", selected_turn_id: "turn-1", items: [] },
    isLoading: false, isError: false, error: null, refetch: vi.fn(async () => ({})),
  });
  api.editSessionTurn.mockImplementation(async () => submission("completed"));
  api.regenerateSessionTurn.mockImplementation(async () => submission("running"));
  api.selectSessionBranch.mockResolvedValue({ session_id: "session-1", active_turn_id: "turn-2", cursor: 4, changed: true });
  api.useSessionEvents.mockReturnValue({ events: [], cursor: 0, state: "open", error: null, isReconnecting: false, reconnect: vi.fn() });
  api.postSessionMessage.mockResolvedValue(submission());
  api.cancelSessionTurn.mockResolvedValue({ turn: turn("cancelling"), pending_question: null, cursor: 3 });
  api.getSessionTurn.mockResolvedValue({ turn: turn("cancelled"), pending_question: null, cursor: 4 });
  api.respondToSessionQuestion.mockResolvedValue({ question: question("answered"), turn: turn("queued") });
  api.stageSessionAttachment.mockResolvedValue({
    attachment_id: "attachment-1",
    filename: "notes.txt",
    media_type: "text/plain",
    size_bytes: 5,
    sha256: "a".repeat(64),
    status: "ready",
    chunk_count: 1,
    error: null,
  });
  api.awaitReadySessionAttachment.mockImplementation(async (attachment) => attachment);
  api.removeSessionAttachment.mockResolvedValue({ attachment_id: "attachment-1", removed: true });
});

afterEach(() => {
  cleanup();
  globalThis.matchMedia = defaultMatchMedia;
});

describe("WorkstreamChat exact reference surfaces", () => {
  it("keeps the empty composer chat-only without creating an inner operations window", () => {
    const workstream = createWorkstream("workstream-1", "vr", "New · VR", NOW);
    const chatProps = props(workstream);
    render(<WorkstreamChat {...chatProps} />);

    expect(screen.getByTestId("workstream-chat").getAttribute("data-state")).toBe("empty");
    expect(screen.getByTestId("workstream-composer").classList.contains("aui-composer-root")).toBe(true);
    expect((screen.getByRole("button", { name: "Send to New · VR" }) as HTMLButtonElement).disabled).toBe(true);
    const attachmentGuidance = screen.getByText("Accepted: text, source code, CSV, JSON, YAML, PDF, DOCX, XLSX; 8 MB max per file.");
    expect(attachmentGuidance.classList.contains("text-muted-foreground")).toBe(true);
    expect(attachmentGuidance.className).not.toContain("text-muted-foreground/");
    const keyboardGuidance = screen.getByText("Enter for a new line").parentElement;
    expect(keyboardGuidance?.classList.contains("text-muted-foreground")).toBe(true);
    expect(keyboardGuidance?.className).not.toContain("text-muted-foreground/");
    expect(screen.getByText(/AI-generated output can be wrong/)).toBeTruthy();
    const input = screen.getByPlaceholderText("Research a vulnerability…");
    fireEvent.input(input, { target: { value: "Research the actual objective" } });
    expect(chatProps.onDraftChange).toHaveBeenCalledWith("workstream-1", "Research the actual objective");
    expect(screen.getByRole("heading", { name: "New · VR" })).toBeTruthy();
    expect(screen.getByRole("complementary", { name: "Conversation history" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "New chat" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open operation catalog" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.createSession).not.toHaveBeenCalled();
  });

  it.each([
    ["malware", "Describe a malware sample or analysis objective…"],
    ["forensics", "Describe a forensic investigation…"],
    ["pentest", "Describe a penetration testing objective…"],
  ] as const)("uses the %s module's objective prompt", (moduleId, placeholder) => {
    render(<WorkstreamChat {...props(createWorkstream("workstream-1", moduleId, "New objective", NOW))} />);
    expect(screen.getByPlaceholderText(placeholder)).toBeTruthy();
  });

  it("renders real transcript and operation data and opens the bound X-Ray", () => {
    const workstream = activeWorkstream();
    const user: SessionMessage = {
      message_id: "user-1",
      role: "user",
      content: "Research variants of CVE-2023-4863.",
      created_at: NOW,
    };
    const assistant: SessionMessage = {
      message_id: "assistant-1",
      role: "assistant",
      content: "Variant hunt running.",
      created_at: NOW,
      actions: [operation()],
    };
    api.useSessionMessages.mockReturnValue({
      data: { total: 2, page: 1, page_size: 50, pages: 1, items: [user, assistant] },
      isLoading: false,
      isError: false,
    });
    const chatProps = props(workstream);
    render(<WorkstreamChat {...chatProps} />);

    expect(screen.getByRole("heading", { name: "Heap overflow variants" })).toBeTruthy();
    expect(screen.getByText(user.content).closest("[data-message-id='user-1']")).not.toBeNull();
    expect(screen.getByText(assistant.content)).toBeTruthy();
    const operationCard = screen.getByRole("article", { name: "Operation CVE-2023-4863" });
    expect(operationCard.textContent).toContain("64%");
    expect(operationCard.textContent).toContain("Discovery ✓   Analysis ✓   Variant hunt running   Validation pending");

    fireEvent.click(screen.getByRole("button", { name: "Open X-Ray" }));
    expect(chatProps.onOpenXRay).toHaveBeenCalledWith(workstream.bound);
    fireEvent.click(screen.getByRole("button", { name: "View operation CVE-2023-4863" }));
    expect(screen.getByRole("dialog", { name: "Operation CVE-2023-4863" })).toBeTruthy();
  });

  it("keeps one user echo while submission is pending and derives working state from the accepted turn", async () => {
    let resolvePost!: (value: SessionTurnSubmission) => void;
    const pendingPost = new Promise<SessionTurnSubmission>((resolve) => {
      resolvePost = resolve;
    });
    api.postSessionMessage.mockReturnValue(pendingPost);
    const workstream = { ...activeWorkstream(), draft: "Research variants now." };
    const chatProps = props(workstream);
    const view = render(<WorkstreamChat {...chatProps} />);

    fireEvent.click(screen.getByRole("button", { name: "Send to Heap overflow variants" }));
    expect(screen.getByText("Research variants now.", { selector: "[data-message-id] *" }).closest("[data-role='user']")).not.toBeNull();
    expect(screen.getByTestId("workstream-chat").getAttribute("data-turn-state")).toBe("submitting");
    expect(chatProps.onDraftChange).toHaveBeenCalledWith("workstream-1", "", "Research variants now.");

    await act(async () => resolvePost(submission()));
    expect(screen.getByTestId("workstream-chat").getAttribute("data-turn-state")).toBe("queued");
    expect(screen.getByRole("button", { name: "Stop generating" })).toBeTruthy();
    expect(screen.getAllByText("Research variants now.", { selector: "[data-message-id] *" })).toHaveLength(1);

    const durableAssistant: SessionMessage = {
      message_id: "assistant-live",
      turn_id: "turn-1",
      role: "assistant",
      content: "Variant hunt running.",
      actions: [operation()],
    };
    api.useSessionMessages.mockReturnValue({
      data: { total: 2, page: 1, page_size: 50, pages: 1, items: [submission().message as SessionMessage, durableAssistant] },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    api.useSessionTurns.mockReturnValue({ data: { active: null, latest: turn("completed") }, isLoading: false, refetch: vi.fn() });
    view.rerender(<WorkstreamChat {...chatProps} workstream={{ ...workstream, draft: "" }} />);
    expect(await screen.findByText("Variant hunt running.")).toBeTruthy();
    expect(screen.getByText("CVE-2023-4863")).toBeTruthy();
    expect(screen.getAllByText("Research variants now.", { selector: "[data-message-id] *" })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Stop generating" })).toBeNull();
  });

  it.each(["objective", "specialist"] as const)(
    "keeps the controlled %s draft clear through pending and completion without erasing newer text on error",
    async (surface) => {
      const first = deferred<unknown>();
      const second = deferred<unknown>();
      const original = "Research the original draft.";
      const workstream = { ...activeWorkstream(), draft: surface === "objective" ? original : "" };
      const initial = surface === "objective"
        ? { ...props(workstream), workstream }
        : {
            ...specialistChatProps(),
            workstream,
            specialist: {
              title: "Halvar",
              moduleId: "vr" as const,
              investigationId: "investigation-1",
              branchId: "branch-1",
              draft: original,
            },
          };
      const request = surface === "objective" ? api.postSessionMessage : api.postSpecialistMessage;
      request.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
      render(<StatefulWorkstreamChat initial={initial} />);
      const input = screen.getByRole("textbox", {
        name: surface === "objective" ? "Message Heap overflow variants" : "Message Halvar",
      }) as HTMLTextAreaElement;
      const send = () => fireEvent.click(screen.getByRole("button", {
        name: surface === "objective" ? "Send to Heap overflow variants" : "Send to Halvar",
      }));

      send();
      expect(input.value).toBe("");
      fireEvent.input(input, { target: { value: "Newer text must survive." } });
      await act(async () => {
        first.reject(new Error("request failed"));
        await Promise.resolve();
      });
      await waitFor(() => expect(api.toastFail).toHaveBeenCalled());
      expect(input.value).toBe("Newer text must survive.");

      fireEvent.input(input, { target: { value: "" } });
      expect(input.value).toBe("");
      fireEvent.input(input, { target: { value: "Follow-up research." } });
      send();
      expect(input.value).toBe("");
      await act(async () => {
        second.resolve(surface === "objective" ? submission() : {});
        await second.promise;
      });
      expect(input.value).toBe("");
    },
  );

  it.each(["objective", "specialist"] as const)(
    "restores the owned %s draft after a failed send",
    async (surface) => {
      const request = surface === "objective" ? api.postSessionMessage : api.postSpecialistMessage;
      const pending = deferred<unknown>();
      request.mockReturnValueOnce(pending.promise);
      const original = "Restore this unsent draft.";
      const workstream = { ...activeWorkstream(), draft: surface === "objective" ? original : "" };
      const initial = surface === "objective"
        ? { ...props(workstream), workstream }
        : {
            ...specialistChatProps(),
            workstream,
            specialist: {
              title: "Halvar",
              moduleId: "vr" as const,
              investigationId: "investigation-1",
              branchId: "branch-1",
              draft: original,
            },
          };
      render(<StatefulWorkstreamChat initial={initial} />);
      const input = screen.getByRole("textbox", {
        name: surface === "objective" ? "Message Heap overflow variants" : "Message Halvar",
      }) as HTMLTextAreaElement;
      fireEvent.click(screen.getByRole("button", {
        name: surface === "objective" ? "Send to Heap overflow variants" : "Send to Halvar",
      }));
      expect(input.value).toBe("");

      await act(async () => {
        pending.reject(new Error("request failed"));
        await Promise.resolve();
      });
      await waitFor(() => expect(input.value).toBe(original));
    },
  );

  it("shows reconnecting and terminal transport states with a real retry and redacted diagnostics", async () => {
    const reconnect = vi.fn();
    const messagesRefetch = vi.fn(async () => ({}));
    const turnsRefetch = vi.fn(async () => ({}));
    api.useSessionMessages.mockReturnValue({
      data: { total: 0, page: 1, page_size: 50, pages: 0, items: [] },
      isLoading: false,
      isError: false,
      refetch: messagesRefetch,
    });
    api.useSessionTurns.mockReturnValue({ data: { active: null, latest: null }, isLoading: false, isError: false, refetch: turnsRefetch });
    api.useSessionEvents.mockReturnValue({
      events: [], cursor: 4, state: "reconnecting", error: null, isReconnecting: true, reconnect,
    });
    const chatProps = props(activeWorkstream());
    const view = render(<WorkstreamChat {...chatProps} />);
    expect(screen.getByText(/Live updates interrupted\. Reconnecting/)).toBeTruthy();

    api.useSessionEvents.mockReturnValue({
      events: [], cursor: 4, state: "closed",
      error: new Error("Replay https://example.test/events?after=4&sig=secret failed"),
      isReconnecting: false, reconnect,
    });
    view.rerender(<WorkstreamChat {...chatProps} />);
    expect(screen.getByText(/Live updates are closed/)).toBeTruthy();
    expect(document.body.textContent).toContain("sig=[redacted]");
    expect(document.body.textContent).not.toContain("sig=secret");
    fireEvent.click(screen.getByRole("button", { name: "Retry live updates" }));
    await waitFor(() => expect(reconnect).toHaveBeenCalledOnce());
    expect(messagesRefetch).toHaveBeenCalled();
    expect(turnsRefetch).toHaveBeenCalled();
  });

  it("renders live assistant deltas before the durable final message arrives", async () => {
    const workstream = activeWorkstream();
    const chatProps = props(workstream);
    api.useSessionMessages.mockReturnValue({
      data: { total: 1, page: 1, page_size: 50, pages: 1, items: [submission().message] },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    api.useSessionTurns.mockReturnValue({ data: { active: turn("running"), latest: turn("running") }, isLoading: false, refetch: vi.fn() });
    api.useSessionEvents.mockReturnValue({
      events: [sessionEvent(2, "assistant.delta", { delta: "Variant " }), sessionEvent(3, "assistant.delta", { delta: "hunt running." })],
      cursor: 3,
      state: "open",
      error: null,
    });
    const view = render(<WorkstreamChat {...chatProps} />);

    expect(await screen.findByText("Variant hunt running.")).toBeTruthy();
    expect(screen.getByTestId("workstream-chat").getAttribute("data-turn-state")).toBe("running");
    expect(screen.getByRole("button", { name: "Stop generating" })).toBeTruthy();

    api.useSessionMessages.mockReturnValue({
      data: {
        total: 2,
        page: 1,
        page_size: 50,
        pages: 1,
        items: [submission().message, {
          message_id: "assistant-live",
          turn_id: "turn-1",
          role: "assistant",
          content: "Variant hunt running.",
          actions: [operation()],
        }],
      },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    api.useSessionTurns.mockReturnValue({ data: { active: null, latest: turn("completed") }, isLoading: false, refetch: vi.fn() });
    view.rerender(<WorkstreamChat {...chatProps} />);
    expect(screen.getAllByText("Variant hunt running.")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Stop generating" })).toBeNull();
    expect(screen.getByText("CVE-2023-4863")).toBeTruthy();
  });

  it("renders live evidence citations with snippets and rejects unsafe URL schemes", async () => {
    api.useSessionMessages.mockReturnValue({
      data: { total: 1, page: 1, page_size: 50, pages: 1, items: [submission().message] },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    api.useSessionTurns.mockReturnValue({ data: { active: turn("running"), latest: turn("running") }, isLoading: false, refetch: vi.fn() });
    api.useSessionEvents.mockReturnValue({
      events: [
        sessionEvent(2, "assistant.source", { source: { id: "safe", url: "https://example.test/advisory", title: "Advisory", snippet: "Affected versions" } }),
        sessionEvent(3, "assistant.citation", { id: "unsafe", url: "javascript:alert(1)", title: "Unsafe citation" }),
      ],
      cursor: 3,
      state: "open",
      error: null,
    });
    render(<WorkstreamChat {...props(activeWorkstream())} />);

    expect((await screen.findByRole("link", { name: "Advisory" })).getAttribute("href")).toBe("https://example.test/advisory");
    expect(screen.getByText("Affected versions")).toBeTruthy();
    expect(screen.getByText("Unsafe citation")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Unsafe citation" })).toBeNull();
    expect(screen.getByText("Link omitted because its URL scheme is not allowed.")).toBeTruthy();
  });

  it("keeps the echo on a submission failure and retries the same durable request", async () => {
    api.postSessionMessage
      .mockRejectedValueOnce(new Error("submission disconnected"))
      .mockResolvedValueOnce(submission());
    const workstream = { ...activeWorkstream(), draft: "Research variants now." };
    render(<WorkstreamChat {...props(workstream)} />);

    fireEvent.click(screen.getByRole("button", { name: "Send to Heap overflow variants" }));
    expect((await screen.findByRole("alert")).textContent).toContain("message could not be completed");
    expect(screen.getByText("Research variants now.", { selector: "[data-message-id] *" }).closest("[data-role='user']")).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Retry message" }));

    await waitFor(() => expect(screen.getByTestId("workstream-chat").getAttribute("data-turn-state")).toBe("queued"));
    expect(api.postSessionMessage).toHaveBeenCalledTimes(2);
    const firstRequestKey = api.postSessionMessage.mock.calls[0][0].idempotencyKey;
    expect(typeof firstRequestKey).toBe("string");
    expect(firstRequestKey).not.toBe("");
    expect(api.postSessionMessage.mock.calls[1][0].idempotencyKey).toBe(firstRequestKey);
    expect(api.postSessionMessage.mock.calls[1][0]).toMatchObject({
      content: "Research variants now.",
      sessionId: "session-1",
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows assistant failure details and copy without confusing it with cancellation", async () => {
    api.useSessionMessages.mockReturnValue({
      data: {
        total: 2,
        page: 1,
        page_size: 50,
        pages: 1,
        items: [submission().message, {
          message_id: "assistant-failed",
          turn_id: "turn-1",
          role: "assistant",
          content: "Partial provider response",
          created_at: NOW,
        } as SessionMessage],
      },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    api.useSessionTurns.mockReturnValue({ data: { active: null, latest: turn("failed") }, isLoading: false, refetch: vi.fn() });
    render(<WorkstreamChat {...props(activeWorkstream())} />);

    const alerts = await screen.findAllByRole("alert");
    expect(alerts.some((alert) => alert.textContent?.includes("Provider unavailable"))).toBe(true);
    fireEvent.click(screen.getByText("View full error"));
    expect(screen.getByRole("button", { name: "Copy details" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Stop generating" })).toBeNull();
    expect(screen.getByText("Partial provider response")).toBeTruthy();
  });

  it("edits a durable prompt with inherited attachments and a fresh alternative key", async () => {
    const [user, assistant] = durableConversation();
    const originalUser = {
      ...user,
      attachments: [{
        attachment_id: "attachment-1", filename: "evidence.txt", media_type: "text/plain",
        size_bytes: 8, sha256: "a".repeat(64), status: "ready" as const,
        chunk_count: 1, error: null,
      }],
      parts: [{ type: "attachment", attachment_id: "attachment-1" }],
    };
    api.useSessionMessages.mockReturnValue({
      data: { total: 2, page: 1, page_size: 50, pages: 1, items: [originalUser, assistant] },
      isLoading: false, isError: false, refetch: vi.fn(async () => ({})),
    });
    api.useSessionTurns.mockReturnValue({ data: { active: null, latest: turn("completed") }, isLoading: false, refetch: vi.fn(async () => ({})) });
    render(<WorkstreamChat {...props(activeWorkstream())} />);

    const userActions = userEvent.setup();
    await userActions.hover(screen.getByText("Research variants now."));
    fireEvent.click(await screen.findByRole("button", { name: "Edit prompt" }));
    const editor = await screen.findByDisplayValue("Research variants now.");
    fireEvent.change(editor, { target: { value: "Research the corrected variant." } });
    fireEvent.click(screen.getByRole("button", { name: "Update" }));

    await waitFor(() => expect(api.editSessionTurn).toHaveBeenCalledOnce());
    const [sessionId, turnId, request] = api.editSessionTurn.mock.calls[0];
    expect(sessionId).toBe("session-1");
    expect(turnId).toBe("turn-1");
    expect(request.content).toBe("Research the corrected variant.");
    expect(request.attachmentIds).toEqual(["attachment-1"]);
    expect(request.idempotencyKey).toMatch(/[0-9a-f-]{36}/);
    expect(request.idempotencyKey).not.toBe(turn().idempotency_key);
    expect(api.postSessionMessage).not.toHaveBeenCalled();
  });

  it("regenerates through the durable alternative endpoint instead of transport retry", async () => {
    api.useSessionMessages.mockReturnValue({
      data: { total: 2, page: 1, page_size: 50, pages: 1, items: durableConversation() },
      isLoading: false, isError: false, refetch: vi.fn(async () => ({})),
    });
    api.useSessionTurns.mockReturnValue({ data: { active: null, latest: turn("completed") }, isLoading: false, refetch: vi.fn(async () => ({})) });
    render(<WorkstreamChat {...props(activeWorkstream())} />);

    fireEvent.click(await screen.findByRole("button", { name: "Regenerate response" }));
    await waitFor(() => expect(api.regenerateSessionTurn).toHaveBeenCalledOnce());
    const [sessionId, turnId, key] = api.regenerateSessionTurn.mock.calls[0];
    expect(sessionId).toBe("session-1");
    expect(turnId).toBe("turn-1");
    expect(key).toMatch(/[0-9a-f-]{36}/);
    expect(key).not.toBe(turn().idempotency_key);
    expect(api.postSessionMessage).not.toHaveBeenCalled();
  });

  it("switches BranchPicker alternatives durably and keeps the selected ancestry after refetch", async () => {
    const originalTurn = { ...turn("completed"), parent_turn_id: null, branch_kind: "submit" as const };
    const regeneratedTurn = {
      ...turn("completed"), turn_id: "turn-2", user_message_id: "user-2",
      idempotency_key: "regenerate-key", parent_turn_id: null, branch_kind: "regenerate" as const,
    };
    const originalUser = { ...durableConversation()[0], content: "Original prompt" };
    const originalAssistant = { ...durableConversation()[1], content: "Original response" };
    const regeneratedConversation = durableConversation().map((message) => ({ ...message, turn_id: "turn-2" }));
    regeneratedConversation[0] = { ...regeneratedConversation[0], message_id: "user-2" };
    regeneratedConversation[1] = { ...regeneratedConversation[1], message_id: "assistant-2" };
    const alternatives = {
      session_id: "session-1", source_turn_id: "turn-2", parent_turn_id: null,
      active_turn_id: "turn-2", selected_turn_id: "turn-2",
      items: [
        { turn: originalTurn, user_message: originalUser, assistant_message: originalAssistant, alternative_index: 1, alternative_count: 2, selected: false },
        { turn: regeneratedTurn, user_message: regeneratedConversation[0], assistant_message: regeneratedConversation[1], alternative_index: 2, alternative_count: 2, selected: true },
      ],
    };
    const messagesRefetch = vi.fn(async () => ({}));
    api.useSessionMessages.mockReturnValue({
      data: { total: 2, page: 1, page_size: 50, pages: 1, items: regeneratedConversation },
      isLoading: false, isError: false, refetch: messagesRefetch,
    });
    api.useSessionTurns.mockReturnValue({ data: { active: null, latest: regeneratedTurn }, isLoading: false, refetch: vi.fn(async () => ({})) });
    api.useSessionTurnAlternatives.mockReturnValue({ data: alternatives, isLoading: false, isError: false, refetch: vi.fn(async () => ({})) });
    const pendingSelection = deferred<{ session_id: string; active_turn_id: string; cursor: number; changed: boolean }>();
    api.selectSessionBranch.mockReturnValue(pendingSelection.promise);
    const chatProps = props(activeWorkstream());
    const view = render(<WorkstreamChat {...chatProps} />);

    expect(await screen.findByText("First response")).toBeTruthy();
    const userActions = userEvent.setup();
    await userActions.hover(screen.getByText("Research variants now."));
    const previous = await screen.findAllByRole("button", { name: "Previous" });
    fireEvent.click(previous[0]);
    await waitFor(() => expect(api.selectSessionBranch).toHaveBeenCalledWith("session-1", "turn-1"));

    api.useSessionMessages.mockReturnValue({
      data: { total: 2, page: 1, page_size: 50, pages: 1, items: [originalUser, originalAssistant] },
      isLoading: false, isError: false, refetch: messagesRefetch,
    });
    api.useSessionTurns.mockReturnValue({ data: { active: null, latest: originalTurn }, isLoading: false, refetch: vi.fn(async () => ({})) });
    api.useSessionTurnAlternatives.mockReturnValue({
      data: { ...alternatives, source_turn_id: "turn-1", active_turn_id: "turn-1", selected_turn_id: "turn-1", items: alternatives.items.map((item, index) => ({ ...item, selected: index === 0 })) },
      isLoading: false, isError: false, refetch: vi.fn(async () => ({})),
    });
    await act(async () => pendingSelection.resolve({ session_id: "session-1", active_turn_id: "turn-1", cursor: 4, changed: true }));
    view.rerender(<WorkstreamChat {...chatProps} />);
    expect(await screen.findByText("Original response")).toBeTruthy();
    expect(messagesRefetch).toHaveBeenCalled();
  });

  it("does not replace a user-chosen workstream name when its session is created", async () => {
    const workstream = {
      ...createWorkstream("workstream-1", "vr", "Named objective", NOW),
      draft: "Research variants now.",
    };
    const chatProps = props(workstream);
    render(<WorkstreamChat {...chatProps} />);

    fireEvent.click(screen.getByRole("button", { name: "Send to Named objective" }));

    await waitFor(() => expect(api.postSessionMessage).toHaveBeenCalledOnce());
    expect(chatProps.onSessionChange).toHaveBeenCalledWith("workstream-1", "session-1", undefined);
  });

  it("renders live provider tool start and result in the existing tool card", async () => {
    const workstream = activeWorkstream();
    const chatProps = props(workstream);
    api.useSessionMessages.mockReturnValue({
      data: { total: 1, page: 1, page_size: 50, pages: 1, items: [submission().message] },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    api.useSessionTurns.mockReturnValue({ data: { active: turn("running"), latest: turn("running") }, isLoading: false, refetch: vi.fn() });
    const started = sessionEvent(2, "tool.started", {
      tool_call_id: "provider-call-1",
      name: "rea.lookup",
      arguments: { symbol: "parse" },
    });
    api.useSessionEvents.mockReturnValue({ events: [started], cursor: 2, state: "open", error: null });
    const view = render(<WorkstreamChat {...chatProps} />);
    fireEvent.click(await screen.findByRole("button", { name: /1 tool call.*running/ }));
    const trigger = await screen.findByRole("button", { name: /Running REA Lookup/ });
    fireEvent.click(trigger);
    expect(screen.getByText("Symbol").parentElement?.textContent).toBe("Symbolparse");
    expect(screen.queryByText(/"symbol":"parse"/)).toBeNull();

    api.useSessionEvents.mockReturnValue({
      events: [started, sessionEvent(3, "tool.completed", {
        tool_call_id: "provider-call-1",
        name: "rea.lookup",
        result: { address: "0x40" },
      })],
      cursor: 3,
      state: "open",
      error: null,
    });
    view.rerender(<WorkstreamChat {...chatProps} />);
    expect(await screen.findByRole("button", { name: /REA Lookup/ })).toBeTruthy();
    expect(screen.getByText("Address").parentElement?.textContent).toBe("Address0x40");
    expect(screen.queryByText(/"address": "0x40"/)).toBeNull();
  });

  it("answers a pending question through the real endpoint and reloads the settled receipt", async () => {
    const workstream = activeWorkstream();
    const chatProps = props(workstream);
    const asked = sessionEvent(2, "question.asked", {
      question_id: "question-1",
      provider_tool_call_id: "provider-question-1",
      prompt: question().prompt,
      options: question().options,
      allow_freeform: false,
      multi_select: false,
      dismissible: true,
    });
    api.useSessionMessages.mockReturnValue({
      data: { total: 1, page: 1, page_size: 50, pages: 1, items: [submission().message] },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    api.useSessionTurns.mockReturnValue({ data: { active: turn("waiting_for_user"), latest: turn("waiting_for_user") }, isLoading: false, refetch: vi.fn() });
    api.useSessionEvents.mockReturnValue({ events: [asked], cursor: 2, state: "open", error: null });
    api.useSessionTurn.mockReturnValue({ data: { turn: turn("waiting_for_user"), pending_question: question(), cursor: 2 }, isLoading: false, refetch: vi.fn() });
    const view = render(<WorkstreamChat {...chatProps} />);

    fireEvent.click(await screen.findByRole("button", { name: "B" }));
    expect(api.respondToSessionQuestion).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(api.respondToSessionQuestion).toHaveBeenCalledWith("session-1", "turn-1", "question-1", {
      selected_option_ids: ["B"],
      freeform_text: null,
    }));
    await waitFor(() => expect(screen.getByTestId("workstream-chat").getAttribute("data-turn-state")).toBe("queued"));
    expect(screen.getByRole("button", { name: /^1 tool call(?!.*waiting)/ })).toBeTruthy();

    view.unmount();
    api.useSessionTurns.mockReturnValue({ data: { active: turn("running"), latest: turn("running") }, isLoading: false, refetch: vi.fn() });
    api.useSessionTurn.mockReturnValue({ data: undefined, isLoading: false, refetch: vi.fn() });
    api.useSessionEvents.mockReturnValue({
      events: [asked, sessionEvent(3, "question.settled", {
        question_id: "question-1",
        provider_tool_call_id: "provider-question-1",
        status: "answered",
        response: { selected_option_ids: ["B"], freeform_text: null, decline: false, cancel: false },
      })],
      cursor: 3,
      state: "open",
      error: null,
    });
    render(<WorkstreamChat {...chatProps} />);
    expect(screen.getByRole("button", { name: /^1 tool call(?!.*waiting)/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "B" })).toBeNull();
  });

  it("reopens a pending question with a double-answer conflict and recovers on retry", async () => {
    const workstream = activeWorkstream();
    const asked = sessionEvent(2, "question.asked", {
      question_id: "question-1",
      provider_tool_call_id: "provider-question-1",
      prompt: question().prompt,
      options: question().options,
      allow_freeform: false,
      multi_select: false,
      dismissible: true,
    });
    api.useSessionMessages.mockReturnValue({
      data: { total: 1, page: 1, page_size: 50, pages: 1, items: [submission().message] },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    api.useSessionTurns.mockReturnValue({ data: { active: turn("waiting_for_user"), latest: turn("waiting_for_user") }, isLoading: false, refetch: vi.fn() });
    api.useSessionEvents.mockReturnValue({ events: [asked], cursor: 2, state: "open", error: null });
    api.respondToSessionQuestion
      .mockRejectedValueOnce(new ApiError(409, JSON.stringify({ detail: "Question already answered" })))
      .mockResolvedValueOnce({ question: question("answered"), turn: turn("queued") });
    render(<WorkstreamChat {...props(workstream)} />);

    fireEvent.click(await screen.findByRole("button", { name: "B" }));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Question already answered");
    expect(screen.getByRole("button", { name: "B" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(api.respondToSessionQuestion).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId("workstream-chat").getAttribute("data-turn-state")).toBe("queued"));
    expect(screen.getByRole("button", { name: /^1 tool call(?!.*waiting)/ })).toBeTruthy();
  });

  it("submits multi-select option IDs and freeform text through the stock question control", async () => {
    const pending: SessionQuestion = {
      ...question(),
      options: question().options.map((option) => ({ ...option, description: "" })),
      allow_freeform: true,
      multi_select: true,
    };
    api.useSessionMessages.mockReturnValue({
      data: { total: 1, page: 1, page_size: 50, pages: 1, items: [submission().message] },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    api.useSessionTurns.mockReturnValue({ data: { active: turn("waiting_for_user"), latest: turn("waiting_for_user") }, isLoading: false, refetch: vi.fn() });
    api.useSessionEvents.mockReturnValue({
      events: [sessionEvent(2, "question.asked", {
        question_id: pending.question_id,
        provider_tool_call_id: pending.provider_tool_call_id,
        prompt: pending.prompt,
        options: pending.options,
        allow_freeform: true,
        multi_select: true,
        dismissible: true,
      })],
      cursor: 2,
      state: "open",
      error: null,
    });
    api.respondToSessionQuestion.mockResolvedValue({
      question: {
        ...pending,
        status: "answered",
        response: {
          selected_option_ids: ["A", "B"],
          freeform_text: "Compare both parser paths",
          decline: false,
          cancel: false,
        },
        settled_at: NOW,
      },
      turn: turn("queued"),
    });
    render(<WorkstreamChat {...props(activeWorkstream())} />);

    fireEvent.click(await screen.findByRole("button", { name: "A" }));
    fireEvent.click(screen.getByRole("button", { name: "B" }));
    fireEvent.input(screen.getByRole("textbox", { name: pending.prompt }), { target: { value: "Compare both parser paths" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(api.respondToSessionQuestion).toHaveBeenCalledWith("session-1", "turn-1", "question-1", {
      selected_option_ids: ["A", "B"],
      freeform_text: "Compare both parser paths",
    }));
    await waitFor(() => expect(screen.getByTestId("workstream-chat").getAttribute("data-turn-state")).toBe("queued"));
  });

  it("uploads a ready document, sends only its server id, and renders durable history", async () => {
    const workstream = { ...activeWorkstream(), draft: "Review the attached notes." };
    const chatProps = props(workstream);
    const view = render(<WorkstreamChat {...chatProps} />);
    await dropDocument(new File(["notes"], "notes.txt", { type: "text/plain" }));

    expect(await screen.findByText("Ready to send")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send to Heap overflow variants" }));
    await waitFor(() => expect(api.postSessionMessage).toHaveBeenCalledOnce());
    expect(api.postSessionMessage.mock.calls[0][0]).toMatchObject({
      content: "Review the attached notes.",
      attachmentIds: ["attachment-1"],
    });

    const durableUser: SessionMessage = {
      message_id: "user-1",
      turn_id: "turn-1",
      role: "user",
      content: "Review the attached notes.",
      parts: [{ type: "text", text: "Review the attached notes." }, { type: "attachment", attachment_id: "attachment-1" }],
      attachments: [{
        attachment_id: "attachment-1",
        filename: "notes.txt",
        media_type: "text/plain",
        size_bytes: 5,
        sha256: "a".repeat(64),
        status: "ready",
        chunk_count: 1,
        error: null,
      }],
      created_at: NOW,
    };
    api.useSessionMessages.mockReturnValue({
      data: { total: 1, page: 1, page_size: 50, pages: 1, items: [durableUser] },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    api.useSessionTurns.mockReturnValue({ data: { active: null, latest: turn("completed") }, isLoading: false, refetch: vi.fn() });
    view.rerender(<WorkstreamChat {...chatProps} workstream={{ ...workstream, draft: "" }} />);
    expect(screen.getByText("Review the attached notes.", { selector: "[data-message-id] *" })).toBeTruthy();
    expect(screen.getByText("notes.txt", { selector: "[data-message-id] *" })).toBeTruthy();
    api.downloadSessionAttachment.mockRejectedValueOnce(new ApiError(403, "Attachment access denied"));
    fireEvent.click(screen.getByRole("button", { name: "Download notes.txt" }));
    await waitFor(() => expect(api.downloadSessionAttachment).toHaveBeenCalledWith("attachment-1", "notes.txt"));
    expect(await screen.findByText(/Attachment access denied|The request was rejected/)).toBeTruthy();
  });

  it("surfaces upload failure, retries staging, and removes the uploaded remote document", async () => {
    api.stageSessionAttachment.mockRejectedValueOnce(new Error("Network offline"));
    render(<WorkstreamChat {...props(activeWorkstream())} />);
    const file = new File(["notes"], "notes.txt", { type: "text/plain" });
    await dropDocument(file);

    expect(await screen.findByText("Upload failed")).toBeTruthy();
    expect(screen.getByText("Network offline")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry upload notes.txt" }));
    expect(await screen.findByText("Ready to send")).toBeTruthy();
    expect(api.stageSessionAttachment).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole("button", { name: "Remove notes.txt" }));
    await waitFor(() => expect(api.removeSessionAttachment).toHaveBeenCalledWith("attachment-1"));
    expect(screen.queryByText("Ready to send")).toBeNull();
  });

  it("refreshes durable messages, turn state, and summaries after a server resync", async () => {
    let options: { onResync?: () => void; onEvent?: (event: SessionEventEnvelope) => void } | undefined;
    api.useSessionEvents.mockImplementation((value) => {
      options = value;
      return { events: [], cursor: 0, state: "reconnecting", error: null };
    });
    const messagesRefetch = vi.fn();
    const turnsRefetch = vi.fn();
    const sessionsRefetch = vi.fn();
    api.useSessionMessages.mockReturnValue({ data: { total: 0, page: 1, page_size: 50, pages: 0, items: [] }, isLoading: false, isError: false, refetch: messagesRefetch });
    api.useSessionTurns.mockReturnValue({ data: { active: null, latest: null }, isLoading: false, refetch: turnsRefetch });
    api.useSessions.mockImplementation((archived = false) => ({ data: { total: 0, items: [] }, isLoading: false, isError: false, refetch: archived ? vi.fn() : sessionsRefetch }));
    render(<WorkstreamChat {...props(activeWorkstream())} />);

    await act(async () => options?.onResync?.());
    expect(messagesRefetch).toHaveBeenCalledOnce();
    expect(turnsRefetch).toHaveBeenCalledOnce();
    expect(sessionsRefetch).toHaveBeenCalledOnce();
    await act(async () => options?.onEvent?.(sessionEvent(4, "turn.started", {})));
    expect(turnsRefetch).toHaveBeenCalledTimes(2);
    expect(sessionsRefetch).toHaveBeenCalledTimes(2);
    await act(async () => options?.onEvent?.(sessionEvent(5, "operation.updated", { action_id: "action-1", operation_id: "operation-1" })));
    expect(messagesRefetch).toHaveBeenCalledTimes(2);
  });

  it("distinguishes loading, query failure, and a successful empty transcript", async () => {
    const refetch = vi.fn();
    const workstream = activeWorkstream();
    const chatProps = props(workstream);
    api.useSessionMessages.mockReturnValue({
      data: undefined,
      isLoading: true,
      isError: false,
      refetch,
    });
    const view = render(<WorkstreamChat {...chatProps} />);
    expect(screen.getByTestId("workstream-chat").getAttribute("data-state")).toBe("loading");
    expect(screen.getByText("Loading messages…")).toBeTruthy();

    api.useSessionMessages.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: new ApiError(503, JSON.stringify({ detail: "message store offline" })),
      refetch,
    });
    view.rerender(<WorkstreamChat {...chatProps} />);
    expect(screen.getByTestId("workstream-chat").getAttribute("data-state")).toBe("error");
    expect(screen.getByRole("alert").textContent).toContain("Messages unavailable: The service could not complete the request (HTTP 503).");
    expect(screen.queryByText("No messages yet.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry loading messages" }));
    expect(refetch).toHaveBeenCalledOnce();

    api.useSessionMessages.mockReturnValue({
      data: { total: 0, page: 1, page_size: 50, pages: 0, items: [] },
      isLoading: false,
      isError: false,
      refetch,
    });
    view.rerender(<WorkstreamChat {...chatProps} />);
    expect(screen.getByTestId("workstream-chat").getAttribute("data-state")).toBe("empty");
    expect(screen.getByText("No messages yet.")).toBeTruthy();
  });

  it("shows branch inventory failure detail, retries, and recovers the specialist composer", () => {
    const refetch = vi.fn();
    const chatProps = specialistChatProps();
    const specialist = chatProps.specialist;
    if (!specialist) throw new Error("specialist fixture is required");
    api.useBranches.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error("branch service offline"),
      refetch,
    });
    const view = render(<WorkstreamChat {...chatProps} />);

    expect(screen.getByRole("alert").textContent).toMatch(/Branch inventory unavailable: (branch service offline|The request failed)/);
    expect((screen.getByRole("button", { name: "Send to Halvar" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Retry branch inventory" }));
    expect(refetch).toHaveBeenCalledOnce();

    api.useBranches.mockReturnValue({
      data: [{ id: "branch-1", persona_voice: "Halvar", strategy_family: null }],
      isLoading: false,
      isError: false,
      error: null,
      refetch,
    });
    view.rerender(<WorkstreamChat {...chatProps} />);
    expect(screen.queryByRole("alert")).toBeNull();
    view.rerender(<WorkstreamChat {...chatProps} specialist={{ ...specialist, draft: "Recheck the evidence" }} />);
    expect((screen.getByRole("button", { name: "Send to Halvar" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("explains a missing specialist branch and retries its real inventory", () => {
    const refetch = vi.fn();
    const chatProps = specialistChatProps();
    api.useBranches.mockReturnValue({
      data: [{ id: "other-branch", persona_voice: "Maddie", strategy_family: null }],
      isLoading: false,
      isError: false,
      error: null,
      refetch,
    });
    const view = render(<WorkstreamChat {...chatProps} />);

    expect(screen.getByRole("alert").textContent).toContain(
      "Specialist branch unavailable: branch-1 is not present in investigation investigation-1.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry specialist branch" }));
    expect(refetch).toHaveBeenCalledOnce();

    api.useBranches.mockReturnValue({
      data: [{ id: "branch-1", persona_voice: "Halvar", strategy_family: null }],
      isLoading: false,
      isError: false,
      error: null,
      refetch,
    });
    view.rerender(<WorkstreamChat {...chatProps} />);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows specialist message failure detail and retries the transcript", () => {
    const refetch = vi.fn();
    const chatProps = specialistChatProps();
    api.useMessages.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: new ApiError(500, JSON.stringify({ data: { detail: "specialist transcript offline" } })),
      refetch,
    });
    render(<WorkstreamChat {...chatProps} />);

    expect(screen.getByRole("alert").textContent).toContain("Messages unavailable: The service could not complete the request (HTTP 500).");
    fireEvent.click(screen.getByRole("button", { name: "Retry loading messages" }));
    expect(refetch).toHaveBeenCalledOnce();
  });

  it("steers a real specialist with immediate draft, transcript, and pending state", async () => {
    let resolveSteering!: (value: unknown) => void;
    const pendingSteering = new Promise<unknown>((resolve) => {
      resolveSteering = resolve;
    });
    api.postSpecialistMessage.mockReturnValue(pendingSteering);
    const workstream = activeWorkstream();
    const chatProps = props(workstream);
    render(
      <WorkstreamChat
        {...chatProps}
        specialist={{
          title: "Halvar",
          moduleId: "vr",
          investigationId: "investigation-1",
          branchId: "branch-1",
          draft: "Focus on the heap corruption path.",
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Send to Halvar" }));
    expect(screen.getByText("Focus on the heap corruption path.", { selector: "[data-message-id] *" }).closest("[data-role='user']")).not.toBeNull();
    expect(screen.getByRole("status", { name: "Halvar is working" }).textContent).toContain("Working…");
    expect(screen.queryByRole("button", { name: "Stop generating" })).toBeNull();
    expect(chatProps.onSpecialistDraftChange).toHaveBeenCalledWith("workstream-1", "", "Focus on the heap corruption path.");
    expect(api.postSpecialistMessage).toHaveBeenCalledWith({
      text: "Focus on the heap corruption path.",
      intent: "steering",
      branchId: "branch-1",
    });

    await act(async () => resolveSteering({}));
    expect(screen.queryByRole("status", { name: "Halvar is working" })).toBeNull();
    expect(screen.getByText(/Steering accepted\. Waiting for the durable transcript/)).toBeTruthy();
    expect(screen.getByTestId("workstream-chat").getAttribute("data-turn-state")).toBe("accepted");
    fireEvent.click(screen.getByRole("button", { name: "Objective" }));
    expect(chatProps.onShowChat).toHaveBeenCalledWith("workstream-1");
  });
  it("shows terminal investigation state and links to real X-Ray controls without a fake Stop action", () => {
    api.useInvestigation.mockReturnValue({
      data: { id: "investigation-1", status: "completed" },
      isLoading: false, isError: false, error: null, refetch: vi.fn(),
    });
    const chatProps = specialistChatProps();
    render(<WorkstreamChat {...chatProps} />);
    expect(screen.getByText(/Investigation completed\. New steering is recorded/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Stop generating" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open X-Ray lifecycle controls" }));
    expect(chatProps.onOpenXRay).toHaveBeenCalledWith({ id: "investigation-1", title: "Heap overflow variants" });
  });
  it("keeps a nondefault specialist selected and steering at that exact branch", async () => {
    api.useBranches.mockReturnValue({
      data: [
        { id: "branch-1", persona_voice: "Halvar", strategy_family: null },
        { id: "branch-maddie", persona_voice: "Maddie", strategy_family: null },
      ],
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    const chatProps = specialistChatProps();
    const halvar = chatProps.specialist!;
    const workstream = { ...chatProps.workstream, specialist: halvar };
    const view = render(<WorkstreamChat {...chatProps} workstream={workstream} />);
    const picker = screen.getByRole("combobox", { name: "Specialist" });
    fireEvent.click(picker);
    const maddieOption = await screen.findByRole("option", { name: "Maddie" });
    fireEvent.pointerDown(maddieOption, { pointerType: "mouse", button: 0 });
    fireEvent.click(maddieOption, { detail: 1 });
    await waitFor(() => expect(picker.textContent).toContain("Maddie"));
    fireEvent.click(screen.getByRole("button", { name: "Steer" }));
    expect(chatProps.onOpenSpecialist).toHaveBeenLastCalledWith("workstream-1", expect.objectContaining({
      title: "Maddie",
      branchId: "branch-maddie",
    }));

    const maddie = {
      ...halvar,
      title: "Maddie",
      branchId: "branch-maddie",
    };
    view.rerender(<WorkstreamChat {...chatProps} workstream={{ ...workstream, specialist: maddie }} specialist={maddie} />);
    expect(screen.getByRole("combobox", { name: "Specialist" }).textContent).toContain("Maddie");
    expect(screen.getByRole("heading", { name: "Maddie" })).toBeTruthy();
    vi.mocked(chatProps.onOpenSpecialist).mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Steer" }));
    expect(chatProps.onOpenSpecialist).toHaveBeenCalledWith("workstream-1", expect.objectContaining({ branchId: "branch-maddie" }));
  });

  it("does not restore an old branch failure over the newly selected branch draft", async () => {
    let rejectSteering!: (error: Error) => void;
    api.postSpecialistMessage.mockReturnValue(new Promise((_, reject) => {
      rejectSteering = reject;
    }));
    api.useBranches.mockReturnValue({
      data: [
        { id: "branch-1", persona_voice: "Halvar", strategy_family: null },
        { id: "branch-maddie", persona_voice: "Maddie", strategy_family: null },
      ],
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    const chatProps = specialistChatProps();
    const halvar = { ...chatProps.specialist!, draft: "Old branch private draft" };
    const workstream = { ...chatProps.workstream, specialist: halvar };
    const view = render(<WorkstreamChat {...chatProps} workstream={workstream} specialist={halvar} />);
    fireEvent.click(screen.getByRole("button", { name: "Send to Halvar" }));

    const maddie = {
      ...halvar,
      title: "Maddie",
      branchId: "branch-maddie",
      draft: "New branch private draft",
    };
    view.rerender(<WorkstreamChat {...chatProps} workstream={{ ...workstream, specialist: maddie }} specialist={maddie} />);
    vi.mocked(chatProps.onSpecialistDraftChange).mockClear();
    await act(async () => {
      rejectSteering(new Error("old branch failed"));
      await Promise.resolve();
    });

    expect(vi.mocked(chatProps.onSpecialistDraftChange).mock.calls.some(([, value]) => value === "Old branch private draft")).toBe(false);
    expect((screen.getByRole("textbox", { name: "Message Maddie" }) as HTMLTextAreaElement).value).toBe("New branch private draft");
  });
});

describe("WorkstreamChat stock shell behaviors", () => {
  it("searches durable history, switches sessions, and clears the binding for a new chat", () => {
    const chatProps = props(activeWorkstream());
    render(<WorkstreamChat {...chatProps} />);
    const history = screen.getByRole("complementary", { name: "Conversation history" });
    const search = within(history).getByRole("searchbox", { name: "Search conversations" });

    fireEvent.input(search, { target: { value: "not present" } });
    expect(within(history).getByText("No loaded conversations found. Load older conversations to widen this search.")).toBeTruthy();
    fireEvent.input(search, { target: { value: "Earlier" } });
    expect(within(history).queryByRole("button", { name: "Heap overflow variants" })).toBeNull();
    fireEvent.click(within(history).getByRole("button", { name: "Earlier research" }));
    expect(chatProps.onSessionChange).toHaveBeenCalledWith("workstream-1", "session-2", "Earlier research");

    fireEvent.click(within(history).getByRole("button", { name: "New chat" }));
    expect(chatProps.onSessionChange).toHaveBeenCalledWith("workstream-1", null);
    expect(within(history).getByRole("button", { name: "More options for Earlier research" })).toBeTruthy();
    expect(within(history).getByRole("button", { name: "Earlier research" }).getAttribute("title")).toBe("Earlier research");
  });

  it("opens conversations with Enter and Space", async () => {
    const user = userEvent.setup();
    const chatProps = props(activeWorkstream());
    render(<WorkstreamChat {...chatProps} />);
    const thread = screen.getByRole("button", { name: "Earlier research" });

    thread.focus();
    await user.keyboard("{Enter}");
    expect(chatProps.onSessionChange).toHaveBeenCalledWith("workstream-1", "session-2", "Earlier research");
    vi.mocked(chatProps.onSessionChange).mockClear();
    thread.focus();
    await user.keyboard(" ");
    expect(chatProps.onSessionChange).toHaveBeenCalledWith("workstream-1", "session-2", "Earlier research");
  });

  it("renames, archives, and confirms deletion through the thread menu", async () => {
    const user = userEvent.setup();
    const chatProps = props(activeWorkstream());
    render(<WorkstreamChat {...chatProps} />);

    await user.click(screen.getByRole("button", { name: "More options for Earlier research" }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const input = await screen.findByRole("textbox", { name: "Rename Earlier research" });
    await user.clear(input);
    await user.type(input, "Renamed research");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.updateSession).toHaveBeenCalledWith({ sessionId: "session-2", input: { title: "Renamed research" } }));

    await user.click(screen.getByRole("button", { name: "More options for Earlier research" }));
    await user.click(await screen.findByRole("menuitem", { name: "Archive" }));
    await waitFor(() => expect(api.updateSession).toHaveBeenCalledWith({ sessionId: "session-2", input: { archived: true } }));

    await user.click(screen.getByRole("button", { name: "More options for Earlier research" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Delete conversation?" });
    expect(dialog.textContent).toContain("Earlier research");
    expect(dialog.textContent).toContain("permanently deletes");
    expect(dialog.textContent).toContain("cannot be undone");
    const keep = within(dialog).getByRole("button", { name: "Keep conversation" });
    await waitFor(() => expect(document.activeElement).toBe(keep));
    await user.click(within(dialog).getByRole("button", { name: "Delete conversation" }));
    await waitFor(() => expect(api.deleteSession).toHaveBeenCalledWith("session-2"));
    expect(chatProps.onSessionChange).not.toHaveBeenCalledWith("workstream-1", null);
  });

  it("cancels row-level deletion with Keep or Escape and restores focus", async () => {
    const user = userEvent.setup();
    const chatProps = props(activeWorkstream());
    render(<WorkstreamChat {...chatProps} />);
    const rowDelete = screen.getByRole("button", { name: "Delete conversation Earlier research" });

    await user.click(rowDelete);
    const dialog = await screen.findByRole("alertdialog", { name: "Delete conversation?" });
    await user.click(within(dialog).getByRole("button", { name: "Keep conversation" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(api.deleteSession).not.toHaveBeenCalled();
    expect(chatProps.onSessionChange).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(rowDelete));

    await user.click(rowDelete);
    await screen.findByRole("alertdialog", { name: "Delete conversation?" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(api.deleteSession).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(rowDelete));
  });

  it("keeps an active conversation selected and listed when deletion fails", async () => {
    const user = userEvent.setup();
    api.deleteSession.mockRejectedValue(new ApiError(503, "delete store offline"));
    const chatProps = props(activeWorkstream());
    render(<WorkstreamChat {...chatProps} />);
    const rowDelete = screen.getByRole("button", { name: "Delete conversation Heap overflow variants" });

    await user.click(rowDelete);
    const dialog = await screen.findByRole("alertdialog", { name: "Delete conversation?" });
    await user.click(within(dialog).getByRole("button", { name: "Delete conversation" }));

    const error = await within(dialog).findByRole("alert");
    expect(error.textContent).toContain("Could not delete \"Heap overflow variants\"");
    expect(error.textContent).toContain("The service could not complete the request (HTTP 503).");
    expect(api.deleteSession).toHaveBeenCalledOnce();
    expect(chatProps.onSessionChange).not.toHaveBeenCalledWith("workstream-1", null);
    expect(screen.getByRole("button", { name: "Heap overflow variants", hidden: true })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Heap overflow variants", hidden: true })).toBeTruthy();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(rowDelete));
  });

  it("focuses a surviving conversation after deleting an inactive row", async () => {
    const user = userEvent.setup();
    api.deleteSession.mockImplementation(async () => {
      api.useSessions.mockImplementation((archived: boolean = false) => ({
        data: archived ? { total: 0, items: [] } : {
          total: 1,
          items: [{
            session_id: "session-1",
            user_id: "user-1",
            title: "Heap overflow variants",
            created_at: NOW,
            last_message_at: NOW,
            message_count: 2,
          }],
        },
        isLoading: false,
        isError: false,
        refetch: vi.fn(),
      }));
      return { deleted: "session-2" };
    });
    const chatProps = props(activeWorkstream());
    render(<WorkstreamChat {...chatProps} />);
    await user.click(screen.getByRole("button", { name: "Delete conversation Earlier research" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete conversation" }));

    const history = screen.getByRole("complementary", { name: "Conversation history" });
    const surviving = within(history).getByRole("button", { name: "Heap overflow variants" });
    await waitFor(() => expect(document.activeElement).toBe(surviving));
    expect(chatProps.onSessionChange).not.toHaveBeenCalledWith("workstream-1", null);
  });

  it("prevents duplicate confirms and never treats thread deletion as worker cancellation", async () => {
    const user = userEvent.setup();
    let resolveDelete!: (value: { deleted: string }) => void;
    api.deleteSession.mockReturnValue(new Promise((resolve) => {
      resolveDelete = resolve;
    }));
    api.postSessionMessage.mockResolvedValue(submission("running"));
    const workstream = { ...activeWorkstream(), draft: "Generate before deletion." };
    const chatProps = props(workstream);
    render(<WorkstreamChat {...chatProps} />);
    fireEvent.click(screen.getByRole("button", { name: "Send to Heap overflow variants" }));
    await waitFor(() => expect(api.postSessionMessage).toHaveBeenCalledOnce());

    await user.click(screen.getByRole("button", { name: "Delete conversation Heap overflow variants" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Delete conversation?" });
    const confirm = within(dialog).getByRole("button", { name: "Delete conversation" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(api.deleteSession).toHaveBeenCalledOnce();
    expect(within(dialog).getByRole("status").textContent).toBe("Deleting conversation…");
    expect(chatProps.onSessionChange).not.toHaveBeenCalledWith("workstream-1", null);

    await act(async () => {
      resolveDelete({ deleted: "session-1" });
      await Promise.resolve();
    });
    await waitFor(() => expect(chatProps.onSessionChange).toHaveBeenCalledWith("workstream-1", null));
    expect(api.cancelSessionTurn).not.toHaveBeenCalled();
    expect(api.deleteSession).toHaveBeenCalledOnce();
    expect(api.toastFail).not.toHaveBeenCalled();
  });

  it("keeps history query failure explicit and retries the real session list", () => {
    const refetch = vi.fn();
    api.useSessions.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error("session inventory offline"),
      refetch,
    });
    render(<WorkstreamChat {...props(activeWorkstream())} />);

    expect(screen.getByRole("alert").textContent).toMatch(/History unavailable: (session inventory offline|The request failed)/);
    fireEvent.click(screen.getByRole("button", { name: "Retry history" }));
    expect(refetch).toHaveBeenCalledOnce();
  });

  it("uses first-message session titles only for a default workstream name", async () => {
    const workstream = {
      ...createWorkstream("workstream-1", "vr", "New · vulnerability research", NOW),
      draft: "Research variants now.",
    };
    const chatProps = props(workstream);
    render(<WorkstreamChat {...chatProps} />);

    fireEvent.click(screen.getByRole("button", { name: "Send to New · vulnerability research" }));
    await waitFor(() => expect(api.postSessionMessage).toHaveBeenCalledOnce());
    expect(api.createSession).toHaveBeenCalledWith(expect.objectContaining({
      title: "Research variants now.",
      idempotencyKey: expect.stringMatching(/^session-create:/),
      signal: expect.any(AbortSignal),
    }));
    expect(chatProps.onSessionChange).toHaveBeenCalledWith("workstream-1", "session-1", "Operations");
  });

  it("restores durable objective and specialist drafts through the stock composer", () => {
    const objective = { ...activeWorkstream(), draft: "Persisted objective draft" };
    const objectiveProps = props(objective);
    const view = render(<WorkstreamChat {...objectiveProps} />);
    const objectiveInput = screen.getByRole("textbox", { name: "Message Heap overflow variants" });
    expect((objectiveInput as HTMLTextAreaElement).value).toBe("Persisted objective draft");
    fireEvent.input(objectiveInput, { target: { value: "Updated objective draft" } });
    expect(objectiveProps.onDraftChange).toHaveBeenCalledWith("workstream-1", "Updated objective draft");
    view.rerender(<WorkstreamChat {...objectiveProps} workstream={{ ...objective, draft: "Updated objective draft" }} />);
    expect((screen.getByRole("textbox", { name: "Message Heap overflow variants" }) as HTMLTextAreaElement).value).toBe("Updated objective draft");
    view.unmount();

    const specialistProps = specialistChatProps();
    render(<WorkstreamChat {...specialistProps} specialist={{ ...specialistProps.specialist!, draft: "Persisted steering draft" }} />);
    const specialistInput = screen.getByRole("textbox", { name: "Message Halvar" });
    expect((specialistInput as HTMLTextAreaElement).value).toBe("Persisted steering draft");
    fireEvent.input(specialistInput, { target: { value: "Updated steering draft" } });
    expect(specialistProps.onSpecialistDraftChange).toHaveBeenCalledWith("workstream-1", "Updated steering draft");
  });

  it("sends on Enter without sending newline or IME composition keystrokes", async () => {
    const workstream = { ...activeWorkstream(), draft: "Keyboard research" };
    render(<WorkstreamChat {...props(workstream)} />);
    const input = screen.getByRole("textbox", { name: "Message Heap overflow variants" });

    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true, keyCode: 229 });
    expect(api.postSessionMessage).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(api.postSessionMessage).toHaveBeenCalledOnce());
  });

  it("copies assistant text and keeps adjacent assistant messages and unsupported actions truthful", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const user: SessionMessage = {
      message_id: "user-1",
      role: "user",
      content: "Research variants.",
      created_at: NOW,
    };
    const first: SessionMessage = {
      message_id: "assistant-1",
      role: "assistant",
      content: "First independent reply.",
      created_at: NOW,
    };
    const second: SessionMessage = {
      message_id: "assistant-2",
      role: "assistant",
      content: "Second independent reply.",
      created_at: NOW,
    };
    api.useSessionMessages.mockReturnValue({
      data: { total: 3, page: 1, page_size: 50, pages: 1, items: [user, first, second] },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    render(<WorkstreamChat {...props(activeWorkstream())} />);

    expect(document.querySelectorAll("[data-message-id='assistant-1']")).toHaveLength(1);
    expect(document.querySelectorAll("[data-message-id='assistant-2']")).toHaveLength(1);
    const secondRoot = document.querySelector("[data-message-id='assistant-2']") as HTMLElement;
    fireEvent.click(within(secondRoot).getByRole("button", { name: "Copy" }));
    await act(async () => await Promise.resolve());
    expect(writeText).toHaveBeenCalledWith("Second independent reply.");

    expect(screen.queryByRole("button", { name: /Edit|Refresh|Reload|Stop generating|Cancel sending/ })).toBeNull();
    const transcript = screen.getByRole("log", { name: "Heap overflow variants transcript" });
    expect(within(transcript).queryByRole("button", { name: /Helpful|Not helpful|More/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Add Attachment" })).toBeTruthy();
  });

  it("sends repeated identical text as distinct requests with distinct idempotency keys", async () => {
    api.postSessionMessage.mockResolvedValue(submission());
    const workstream = { ...activeWorkstream(), draft: "Repeat this exactly." };
    const chatProps = props(workstream);
    const view = render(<WorkstreamChat {...chatProps} />);

    fireEvent.click(screen.getByRole("button", { name: "Send to Heap overflow variants" }));
    await waitFor(() => expect(api.postSessionMessage).toHaveBeenCalledOnce());
    api.useSessionTurns.mockReturnValue({ data: { active: null, latest: turn("completed") }, isLoading: false, refetch: vi.fn() });
    view.rerender(<WorkstreamChat {...chatProps} workstream={{ ...workstream, draft: "" }} />);
    const input = screen.getByRole("textbox", { name: "Message Heap overflow variants" });
    fireEvent.input(input, { target: { value: "Repeat this exactly." } });
    view.rerender(<WorkstreamChat {...chatProps} workstream={{ ...workstream, draft: "Repeat this exactly." }} />);
    fireEvent.click(screen.getByRole("button", { name: "Send to Heap overflow variants" }));
    await waitFor(() => expect(api.postSessionMessage).toHaveBeenCalledTimes(2));

    expect(api.postSessionMessage.mock.calls[0][0].content).toBe("Repeat this exactly.");
    expect(api.postSessionMessage.mock.calls[1][0].content).toBe("Repeat this exactly.");
    expect(api.postSessionMessage.mock.calls[0][0].idempotencyKey).not.toBe(
      api.postSessionMessage.mock.calls[1][0].idempotencyKey,
    );
  });

  it("requests real cancellation, waits for acknowledgement, and retries with the same idempotency key", async () => {
    const user = userEvent.setup();
    api.postSessionMessage.mockResolvedValue(submission("running"));
    const workstream = { ...activeWorkstream(), draft: "Research with a cancellable turn." };
    const chatProps = props(workstream);
    const view = render(<WorkstreamChat {...chatProps} />);
    fireEvent.click(screen.getByRole("button", { name: "Send to Heap overflow variants" }));
    await waitFor(() => expect(api.postSessionMessage).toHaveBeenCalledOnce());
    api.useSessionEvents.mockReturnValue({
      events: [sessionEvent(2, "assistant.delta", { delta: "Partial reply." })],
      cursor: 2,
      state: "open",
      error: null,
    });
    view.rerender(<WorkstreamChat {...chatProps} />);
    expect(await screen.findByText("Partial reply.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Stop generating" }));

    await waitFor(() => expect(api.cancelSessionTurn).toHaveBeenCalledWith("session-1", "turn-1", 1));
    expect(screen.getByTestId("workstream-chat").getAttribute("data-turn-state")).toBe("cancelling");
    expect(screen.getByText("Cancellation requested. Waiting for the worker to acknowledge it.")).toBeTruthy();
    expect(api.toastFail).not.toHaveBeenCalled();

    api.useSessionTurns.mockReturnValue({ data: { active: null, latest: turn("cancelled") }, isLoading: false, refetch: vi.fn() });
    view.rerender(<WorkstreamChat {...chatProps} workstream={{ ...workstream, draft: "" }} />);
    expect(screen.getByText("Generation stopped. The sent text and any partial reply remain above.")).toBeTruthy();
    expect(screen.getByText("Partial reply.")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Retry message" }));
    await waitFor(() => expect(api.postSessionMessage).toHaveBeenCalledTimes(2));
    expect(api.postSessionMessage.mock.calls[1][0].idempotencyKey).toBe(
      api.postSessionMessage.mock.calls[0][0].idempotencyKey,
    );
    expect(api.toastFail).not.toHaveBeenCalled();
  });

  it.each(["failed", "cancelled"] as const)("derives %s retry state and its original key after reload", async (status) => {
    api.useSessionMessages.mockReturnValue({
      data: { total: 1, page: 1, page_size: 50, pages: 1, items: [submission().message] },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    api.useSessionTurns.mockReturnValue({ data: { active: null, latest: turn(status) }, isLoading: false, refetch: vi.fn() });
    render(<WorkstreamChat {...props(activeWorkstream())} />);

    const retry = await screen.findByRole("button", { name: "Retry message" });
    if (status === "failed") expect(screen.getByRole("alert").textContent).toContain("Provider unavailable");
    else expect(screen.getByText("Generation stopped. The sent text and any partial reply remain above.")).toBeTruthy();
    fireEvent.click(retry);
    await waitFor(() => expect(api.postSessionMessage).toHaveBeenCalledOnce());
    expect(api.postSessionMessage.mock.calls[0][0].idempotencyKey).toBe("turn-request-key");
  });

  it("disables durable Retry without fabricating a key when a new tab lacks the original key", async () => {
    api.useSessionMessages.mockReturnValue({
      data: { total: 1, page: 1, page_size: 50, pages: 1, items: [submission().message] },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    api.useSessionTurns.mockReturnValue({
      data: { active: null, latest: { ...turn("failed"), idempotency_key: "" } },
      isLoading: false,
      refetch: vi.fn(),
    });
    render(<WorkstreamChat {...props(activeWorkstream())} />);

    const retry = await screen.findByRole("button", { name: "Retry message" }) as HTMLButtonElement;
    expect(retry.disabled).toBe(true);
    expect(screen.getByText(/Retry unavailable: the server did not provide the original request idempotency key/)).toBeTruthy();
    fireEvent.click(retry);
    expect(api.postSessionMessage).not.toHaveBeenCalled();
  });

  it("replays an aborted retry before cancelling the incremented accepted attempt", async () => {
    const user = userEvent.setup();
    api.useSessionMessages.mockReturnValue({
      data: { total: 1, page: 1, page_size: 50, pages: 1, items: [submission().message] },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    api.useSessionTurns.mockReturnValue({
      data: { active: null, latest: { ...turn("failed"), attempt: 1 } },
      isLoading: false,
      refetch: vi.fn(),
    });
    api.postSessionMessage
      .mockImplementationOnce(({ signal }: { signal: AbortSignal }) => new Promise<SessionTurnSubmission>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      }))
      .mockResolvedValueOnce({
        ...submission("running"),
        turn: { ...turn("running"), attempt: 2 },
      });
    api.cancelSessionTurn.mockResolvedValue({
      turn: { ...turn("cancelling"), attempt: 2 },
      pending_question: null,
      cursor: 4,
    });
    api.getSessionTurn.mockResolvedValue({
      turn: { ...turn("cancelled"), attempt: 2 },
      pending_question: null,
      cursor: 5,
    });
    render(<WorkstreamChat {...props(activeWorkstream())} />);
    fireEvent.click(await screen.findByRole("button", { name: "Retry message" }));
    await user.click(await screen.findByRole("button", { name: "Stop generating" }));

    await waitFor(() => expect(api.postSessionMessage).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(api.cancelSessionTurn).toHaveBeenCalledWith("session-1", "turn-1", 2));
    await waitFor(() => expect(api.getSessionTurn).toHaveBeenCalledOnce());
    expect(api.cancelSessionTurn).toHaveBeenCalledOnce();
    expect(api.postSessionMessage.mock.calls[1][0].idempotencyKey).toBe("turn-request-key");
    expect(api.getSessionTurn.mock.invocationCallOrder[0]).toBeGreaterThan(api.postSessionMessage.mock.invocationCallOrder[1]);
    expect(await screen.findByRole("button", { name: "Retry message" })).toBeTruthy();
  });

  it("uses replayed active turns to disable conflicting sends and expose Stop while snapshots are empty", async () => {
    api.useSessionTurns.mockReturnValue({ data: { active: null, latest: null }, isLoading: false, refetch: vi.fn() });
    api.useSessionEvents.mockReturnValue({
      events: [sessionEvent(2, "turn.started", {}), sessionEvent(3, "assistant.delta", { delta: "Replayed live output" })],
      cursor: 3,
      state: "open",
      error: null,
    });
    render(<WorkstreamChat {...props(activeWorkstream())} />);

    expect(await screen.findByText("Replayed live output")).toBeTruthy();
    expect(screen.getByTestId("workstream-chat").getAttribute("data-turn-state")).toBe("running");
    expect(screen.queryByRole("button", { name: "Send to Heap overflow variants" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Stop generating" }));
    await waitFor(() => expect(api.cancelSessionTurn).toHaveBeenCalledWith("session-1", "turn-1", 1));
  });

  it("aborts a pending 202, reuses its idempotency key, and cancels the reconciled server turn", async () => {
    const user = userEvent.setup();
    let firstSignal: AbortSignal | undefined;
    api.postSessionMessage
      .mockImplementationOnce(({ signal }: { signal: AbortSignal }) => {
        firstSignal = signal;
        return new Promise<SessionTurnSubmission>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
        });
      })
      .mockResolvedValueOnce(submission("running"));
    render(<WorkstreamChat {...props({ ...activeWorkstream(), draft: "Cancel while submitting" })} />);
    fireEvent.click(screen.getByRole("button", { name: "Send to Heap overflow variants" }));

    const stop = await screen.findByRole("button", { name: "Stop generating" });
    expect(screen.getByTestId("workstream-chat").getAttribute("data-turn-state")).toBe("submitting");
    await user.click(stop);
    expect(firstSignal?.aborted).toBe(true);
    await waitFor(() => expect(api.postSessionMessage).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(api.cancelSessionTurn).toHaveBeenCalledWith("session-1", "turn-1", 1));
    expect(api.postSessionMessage.mock.calls[1][0].idempotencyKey).toBe(api.postSessionMessage.mock.calls[0][0].idempotencyKey);
    expect(api.postSessionMessage.mock.calls[1][0].signal).toBeInstanceOf(AbortSignal);
    expect(await screen.findByRole("button", { name: "Retry message" })).toBeTruthy();
    expect(api.toastFail).not.toHaveBeenCalled();
  });

  it("keeps cancelling through recovery failure and offers Retry only after terminal acknowledgement", async () => {
    const user = userEvent.setup();
    const conflictRecovery = deferred<SessionTurnSubmission>();
    const successfulRecovery = deferred<SessionTurnSubmission>();
    api.postSessionMessage
      .mockImplementationOnce(({ signal }: { signal: AbortSignal }) => new Promise<SessionTurnSubmission>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      }))
      .mockRejectedValueOnce(new Error("Recovery network offline"))
      .mockImplementationOnce(() => conflictRecovery.promise)
      .mockImplementationOnce(() => successfulRecovery.promise);
    render(<WorkstreamChat {...props({ ...activeWorkstream(), draft: "Recover cancellation" })} />);
    fireEvent.click(screen.getByRole("button", { name: "Send to Heap overflow variants" }));
    await user.click(await screen.findByRole("button", { name: "Stop generating" }));

    await waitFor(() => expect(api.postSessionMessage).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId("workstream-chat").getAttribute("data-turn-state")).toBe("cancelling");
    expect(screen.queryByRole("button", { name: "Retry message" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Send to Heap overflow variants" })).toBeNull();
    await waitFor(() => expect(api.postSessionMessage).toHaveBeenCalledTimes(3));
    expect(await screen.findByText(/Cancellation recovery will retry automatically.*(Recovery network offline|The request failed)/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry message" })).toBeNull();

    act(() => conflictRecovery.reject(new ApiError(409, "Turn transition in flight")));
    await waitFor(() => expect(api.postSessionMessage).toHaveBeenCalledTimes(4));
    expect(await screen.findByText(/Cancellation recovery will retry automatically.*(Turn transition in flight|The request was rejected \(HTTP 409\))/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry message" })).toBeNull();

    await act(async () => successfulRecovery.resolve(submission("running")));
    await waitFor(() => expect(api.getSessionTurn).toHaveBeenCalled());
    expect(await screen.findByRole("button", { name: "Retry message" })).toBeTruthy();
    expect(api.postSessionMessage.mock.calls.map((call) => call[0].idempotencyKey)).toEqual([
      api.postSessionMessage.mock.calls[0][0].idempotencyKey,
      api.postSessionMessage.mock.calls[0][0].idempotencyKey,
      api.postSessionMessage.mock.calls[0][0].idempotencyKey,
      api.postSessionMessage.mock.calls[0][0].idempotencyKey,
    ]);
    expect(api.toastFail).not.toHaveBeenCalled();
  });

  it("offers Retry after reconciliation proves the submitted turn is not found", async () => {
    const user = userEvent.setup();
    api.postSessionMessage
      .mockImplementationOnce(({ signal }: { signal: AbortSignal }) => new Promise<SessionTurnSubmission>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      }))
      .mockRejectedValueOnce(new ApiError(404, "Turn not found"));
    render(<WorkstreamChat {...props({ ...activeWorkstream(), draft: "Reconcile missing turn" })} />);
    fireEvent.click(screen.getByRole("button", { name: "Send to Heap overflow variants" }));
    await user.click(await screen.findByRole("button", { name: "Stop generating" }));

    expect(await screen.findByRole("button", { name: "Retry message" })).toBeTruthy();
    expect(screen.getByTestId("workstream-chat").getAttribute("data-turn-state")).toBe("cancelled");
    expect(api.cancelSessionTurn).not.toHaveBeenCalled();
    expect(api.toastFail).not.toHaveBeenCalled();
  });

  it("does not let older reconciliation cancel a newly resumed attempt", async () => {
    const user = userEvent.setup();
    api.postSessionMessage
      .mockImplementationOnce(({ signal }: { signal: AbortSignal }) => new Promise<SessionTurnSubmission>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      }))
      .mockResolvedValueOnce(submission("running"));
    api.cancelSessionTurn.mockRejectedValueOnce(new Error("Cancel response lost"));
    api.getSessionTurn.mockResolvedValue({ turn: { ...turn("running"), attempt: 2 }, pending_question: null, cursor: 5 });
    render(<WorkstreamChat {...props({ ...activeWorkstream(), draft: "Fence cancellation" })} />);
    fireEvent.click(screen.getByRole("button", { name: "Send to Heap overflow variants" }));
    await user.click(await screen.findByRole("button", { name: "Stop generating" }));

    await waitFor(() => expect(api.getSessionTurn).toHaveBeenCalled());
    expect(api.cancelSessionTurn).toHaveBeenCalledOnce();
    expect(api.cancelSessionTurn).toHaveBeenCalledWith("session-1", "turn-1", 1);
    expect(screen.getByTestId("workstream-chat").getAttribute("data-turn-state")).toBe("running");
    expect(screen.queryByRole("button", { name: "Retry message" })).toBeNull();
  });

  it("reuses the stable creation idempotency key after a lost create response", async () => {
    api.createSession
      .mockRejectedValueOnce(new Error("Lost create response"))
      .mockResolvedValueOnce({ session_id: "session-1", title: "Operations" });
    const workstream = {
      ...createWorkstream("workstream-1", "vr", "New · vulnerability research", NOW),
      draft: "Create exactly one session.",
    };
    render(<WorkstreamChat {...props(workstream)} />);
    fireEvent.click(screen.getByRole("button", { name: "Send to New · vulnerability research" }));

    fireEvent.click(await screen.findByRole("button", { name: "Retry message" }));
    await waitFor(() => expect(api.postSessionMessage).toHaveBeenCalledOnce());
    expect(api.createSession).toHaveBeenCalledTimes(2);
    expect(api.createSession.mock.calls[0][0].idempotencyKey).toBe(api.createSession.mock.calls[1][0].idempotencyKey);
    expect(api.createSession.mock.calls[0][0].idempotencyKey).toMatch(/^session-create:/);
  });

  it("detaches the old session consumer without cancelling its submitted worker", async () => {
    let resolvePost!: (value: SessionTurnSubmission) => void;
    const pendingPost = new Promise<SessionTurnSubmission>((resolve) => {
      resolvePost = resolve;
    });
    api.postSessionMessage.mockReturnValue(pendingPost);
    let replayOldSession = false;
    api.useSessionEvents.mockImplementation(({ sessionId }: { sessionId: string }) => ({
      events: sessionId === "session-1" && replayOldSession ? [sessionEvent(2, "assistant.delta", { delta: "Old session output" })] : [],
      cursor: sessionId === "session-1" ? 2 : 0,
      state: "open",
      error: null,
    }));
    api.useSessionMessages.mockImplementation((id: string | null) => ({
      data: id === "session-2" ? {
        total: 1,
        page: 1,
        page_size: 50,
        pages: 1,
        items: [{
          message_id: "assistant-session-2",
          role: "assistant",
          content: "Second session history.",
          created_at: NOW,
        } satisfies SessionMessage],
      } : { total: 0, page: 1, page_size: 50, pages: 0, items: [] },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    }));
    const workstream = { ...activeWorkstream(), draft: "Send in the old session." };
    const chatProps = props(workstream);
    const view = render(<WorkstreamChat {...chatProps} />);
    fireEvent.click(screen.getByRole("button", { name: "Send to Heap overflow variants" }));
    await waitFor(() => expect(api.postSessionMessage).toHaveBeenCalledOnce());
    replayOldSession = true;
    view.rerender(<WorkstreamChat {...chatProps} />);
    expect(await screen.findByText("Old session output")).toBeTruthy();

    const history = screen.getByRole("complementary", { name: "Conversation history" });
    fireEvent.click(within(history).getByRole("button", { name: "Earlier research" }));
    view.rerender(<WorkstreamChat {...chatProps} workstream={{ ...workstream, sessionId: "session-2", draft: "" }} />);
    await act(async () => resolvePost(submission("running")));

    expect(screen.getByText("Second session history.")).toBeTruthy();
    expect(screen.queryByText("Old session output")).toBeNull();
    expect(api.cancelSessionTurn).not.toHaveBeenCalled();
    expect(api.toastFail).not.toHaveBeenCalled();
  });

  it("does not rebind or start streaming for a late-created session after a history selection", async () => {
    let resolveCreate!: (session: { session_id: string; title: string }) => void;
    api.createSession.mockReturnValue(new Promise((resolve) => {
      resolveCreate = resolve;
    }));
    const workstream = {
      ...createWorkstream("workstream-1", "vr", "New · vulnerability research", NOW),
      draft: "Create the original session.",
    };
    const chatProps = props(workstream);
    const view = render(<WorkstreamChat {...chatProps} />);
    fireEvent.click(screen.getByRole("button", { name: "Send to New · vulnerability research" }));
    expect(api.createSession).toHaveBeenCalledOnce();

    const history = screen.getByRole("complementary", { name: "Conversation history" });
    fireEvent.click(within(history).getByRole("button", { name: "Earlier research" }));
    view.rerender(<WorkstreamChat {...chatProps} workstream={{ ...workstream, sessionId: "session-2", draft: "" }} />);
    await act(async () => {
      resolveCreate({ session_id: "session-created-late", title: "Created late" });
      await Promise.resolve();
    });

    expect(api.postSessionMessage).not.toHaveBeenCalled();
    expect(vi.mocked(chatProps.onSessionChange).mock.calls).toEqual([["workstream-1", "session-2", "Earlier research"]]);
    expect(api.toastFail).not.toHaveBeenCalled();
  });

  it("discloses real structured specialist payloads without assistant-ui branch controls", () => {
    const message: Message = {
      id: "message-structured",
      investigation_id: "investigation-1",
      branch_id: "branch-1",
      sender_kind: "engine",
      persona_voice: "Halvar",
      payload_kind: "hypothesis_update",
      payload: { text: "Structured finding", claim: "Heap corruption evidence" },
      created_at: NOW,
    };
    api.useMessages.mockReturnValue({
      data: [message],
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    render(<WorkstreamChat {...specialistChatProps()} />);

    expect(screen.getAllByText("Structured finding").length).toBeGreaterThan(0);
    const disclosure = screen.getByRole("button", { name: "hypothesis_update" });
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Heap corruption evidence")).toBeNull();
    fireEvent.click(disclosure);
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Heap corruption evidence")).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Specialist" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Previous|Next/ })).toBeNull();
  });

  it("loads real earlier pages through the stock Thread control with stable unique messages", async () => {
    const allMessages: SessionMessage[] = Array.from({ length: 72 }, (_, index) => ({
      message_id: `history-message-${index + 1}`,
      role: "assistant",
      content: `Response ${index + 1}`,
      created_at: new Date(2026, 0, 1, 0, index).toISOString(),
      actions: [],
    }));
    const fetchNextPage = vi.fn(async () => undefined);
    const baseQuery = {
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
      fetchNextPage,
    };
    api.useSessionMessages.mockReturnValue({
      ...baseQuery,
      data: { total: 72, page: 2, page_size: 50, pages: 2, items: allMessages.slice(50) },
      hasNextPage: true,
    });
    const chatProps = props(activeWorkstream());
    const view = render(<WorkstreamChat {...chatProps} />);
    expect(screen.queryByText("Response 1")).toBeNull();
    expect(screen.getByText("Response 51")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Load earlier messages" }));
    await waitFor(() => expect(fetchNextPage).toHaveBeenCalledOnce());
    api.useSessionMessages.mockReturnValue({
      ...baseQuery,
      data: { total: 72, page: 2, page_size: 50, pages: 2, items: allMessages },
      hasNextPage: false,
    });
    view.rerender(<WorkstreamChat {...chatProps} />);

    expect(await screen.findByText("Response 1")).toBeTruthy();
    expect(screen.getByText("Response 72")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Load earlier messages" })).toBeNull();
    const ids = Array.from(document.querySelectorAll("[data-message-id^='history-message-']")).map((element) => element.getAttribute("data-message-id"));
    expect(ids).toHaveLength(72);
    expect(new Set(ids).size).toBe(72);
  });

  it("blocks a first message while the initial session inventory is unresolved", () => {
    api.useSessions.mockReturnValue({ data: undefined, isLoading: true, isError: false, refetch: vi.fn() });
    const workstream = {
      ...createWorkstream("workstream-1", "vr", "New · vulnerability research", NOW),
      draft: "Wait for authoritative history.",
    };
    render(<WorkstreamChat {...props(workstream)} />);
    const send = screen.getByRole("button", { name: "Send to New · vulnerability research" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.click(send);
    expect(api.createSession).not.toHaveBeenCalled();
    expect(api.postSessionMessage).not.toHaveBeenCalled();
  });

  it("blocks sending during initial transcript history and never dedupes against an older identical message", async () => {
    const repeated = "Same text as an older durable message.";
    const workstream = { ...activeWorkstream(), draft: repeated };
    const chatProps = props(workstream);
    api.useSessionMessages.mockReturnValue({
      data: undefined,
      isLoading: true,
      isError: false,
      refetch: vi.fn(),
    });
    const view = render(<WorkstreamChat {...chatProps} />);
    const send = screen.getByRole("button", { name: "Send to Heap overflow variants" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.click(send);
    expect(api.postSessionMessage).not.toHaveBeenCalled();

    api.useSessionMessages.mockReturnValue({
      data: {
        total: 1,
        page: 1,
        page_size: 50,
        pages: 1,
        items: [{ message_id: "older-identical", role: "user", content: repeated, created_at: NOW }],
      },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    view.rerender(<WorkstreamChat {...chatProps} />);
    const enabledSend = screen.getByRole("button", { name: "Send to Heap overflow variants" }) as HTMLButtonElement;
    expect(enabledSend.disabled).toBe(false);
    fireEvent.click(enabledSend);
    expect(await screen.findAllByText(repeated, { selector: "[data-message-id] *" })).toHaveLength(2);
    expect(api.postSessionMessage).toHaveBeenCalledOnce();
  });

  it("suppresses the empty success notice when a cached-empty transcript refetch fails", () => {
    const refetch = vi.fn();
    api.useSessionMessages.mockReturnValue({
      data: { total: 0, page: 1, page_size: 50, pages: 0, items: [] },
      isLoading: false,
      isError: true,
      error: new ApiError(503, JSON.stringify({ detail: "synthetic transient messages failure" })),
      refetch,
    });
    render(<WorkstreamChat {...props(activeWorkstream())} />);

    expect(screen.getByRole("alert").textContent).toContain("Messages unavailable: The service could not complete the request (HTTP 503).");
    expect(screen.queryByText("No messages yet.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry loading messages" }));
    expect(refetch).toHaveBeenCalledOnce();
  });

  it("provides the stock reading-position control when scrolled away from the latest message", async () => {
    api.useSessionMessages.mockReturnValue({
      data: {
        total: 1,
        page: 1,
        page_size: 50,
        pages: 1,
        items: [{ message_id: "assistant-1", role: "assistant", content: "Latest reply.", created_at: NOW } satisfies SessionMessage],
      },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    render(<WorkstreamChat {...props(activeWorkstream())} />);
    const viewport = screen.getByTestId("workstream-transcript");
    Object.defineProperties(viewport, {
      scrollHeight: { configurable: true, value: 1200 },
      clientHeight: { configurable: true, value: 300 },
    });
    viewport.scrollTop = 0;
    const scrollTo = vi.fn();
    viewport.scrollTo = scrollTo;
    fireEvent.wheel(viewport, { deltaY: -120 });
    fireEvent.scroll(viewport);
    const button = screen.getByRole("button", { name: "Scroll to bottom" }) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    fireEvent.click(button);
    expect(scrollTo).toHaveBeenCalled();
  });

  it("restores a valid initially deep-linked archived session beyond both list pages", () => {
    api.useSessions.mockReturnValue({
      data: { total: 0, items: [] },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    api.useSession.mockReturnValue({
      data: {
        session_id: "session-51",
        user_id: "user-1",
        title: "Older research",
        created_at: "2026-12-01T12:00:00.000Z",
        archived_at: NOW,
      },
      error: null,
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    const workstream = { ...activeWorkstream(), sessionId: "session-51", title: "Older research" };
    const chatProps = props(workstream);

    render(<WorkstreamChat {...chatProps} />);

    expect(api.useSession).toHaveBeenCalledWith("session-51");
    expect(chatProps.onSessionChange).not.toHaveBeenCalledWith("workstream-1", null);
  });

  it("clears an initially deep-linked session only after its owner-scoped lookup returns 404", async () => {
    api.useSessions.mockReturnValue({
      data: { total: 0, items: [] },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    api.useSession.mockReturnValue({
      data: undefined,
      error: new ApiError(404, "Session not found"),
      isLoading: false,
      isError: true,
      refetch: vi.fn(),
    });
    const chatProps = props({ ...activeWorkstream(), sessionId: "missing-session" });

    render(<WorkstreamChat {...chatProps} />);

    await waitFor(() => expect(chatProps.onSessionChange).toHaveBeenCalledWith("workstream-1", null));
  });

  it("does not clear a deep link while either session lists or detail lookup are loading", () => {
    api.useSessions.mockReturnValue({ data: undefined, isLoading: true, isError: false, refetch: vi.fn() });
    api.useSession.mockReturnValue({
      data: undefined,
      error: null,
      isLoading: true,
      isError: false,
      refetch: vi.fn(),
    });
    const chatProps = props({ ...activeWorkstream(), sessionId: "session-51" });

    render(<WorkstreamChat {...chatProps} />);

    expect(api.useSession).toHaveBeenCalledWith(null);
    expect(chatProps.onSessionChange).not.toHaveBeenCalledWith("workstream-1", null);
  });

  it("searches and selects a durable session beyond the first fifty", () => {
    const items = Array.from({ length: 51 }, (_, index) => ({
      session_id: `session-${index + 1}`,
      user_id: "user-1",
      title: `Research ${index + 1}`,
      created_at: new Date(2026, 0, 1, 0, 0, -index).toISOString(),
      message_count: 1,
    }));
    api.useSessions.mockReturnValue({ data: { total: 51, items }, isLoading: false, isError: false, refetch: vi.fn() });
    const chatProps = props(activeWorkstream());
    render(<WorkstreamChat {...chatProps} />);
    const history = screen.getByRole("complementary", { name: "Conversation history" });
    fireEvent.input(within(history).getByRole("searchbox", { name: "Search conversations" }), { target: { value: "Research 51" } });
    fireEvent.click(within(history).getByRole("button", { name: "Research 51" }));
    expect(chatProps.onSessionChange).toHaveBeenCalledWith("workstream-1", "session-51", "Research 51");
  });

  it("lets stock Markdown utilities own typography and keeps welcome contrast and landmarks truthful", () => {
    const chatCss = readFileSync("src/console/workstreams/WorkstreamChat.css", "utf8");
    expect(chatCss).toMatch(/\.workstream-chat__history-dialog\s*\{[^}]*translate:\s*none/s);
    expect(chatCss).toMatch(/\.workstream-chat \.aui-thread-welcome-message-inner\s*\{[^}]*color:\s*var\(--muted-foreground\)/s);

    api.useSessionMessages.mockReturnValue({
      data: {
        total: 1,
        page: 1,
        page_size: 50,
        pages: 1,
        items: [{
          message_id: "markdown-1",
          role: "assistant",
          content: "## Stock heading\n\n- Visible bullet\n\n```js\nconst answer = 42;\n```",
          created_at: NOW,
        }],
      },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    render(<WorkstreamChat {...props(activeWorkstream())} />);
    expect(document.querySelector("[data-slot='aui_message-group']")?.classList.contains("mb-40")).toBe(true);
    expect(document.querySelector(".aui-md-h2")?.classList.contains("text-lg")).toBe(true);
    expect(document.querySelector(".aui-md-h2")?.classList.contains("font-semibold")).toBe(true);
    expect(document.querySelector(".aui-md-ul")?.classList.contains("list-disc")).toBe(true);
    expect(document.querySelector(".aui-code-header-root")?.classList.contains("text-xs")).toBe(true);
    expect(document.querySelector(".aui-md-pre")?.classList.contains("p-3.5")).toBe(true);
    expect(screen.queryByRole("region", { name: "Heap overflow variants" })).toBeNull();
  });

  it("does not cancel an in-flight submission on unmount and reconstructs its durable result on remount", async () => {
    let resolvePost!: (value: SessionTurnSubmission) => void;
    const pendingPost = new Promise<SessionTurnSubmission>((resolve) => {
      resolvePost = resolve;
    });
    api.postSessionMessage.mockReturnValue(pendingPost);
    const workstream = { ...activeWorkstream(), draft: "Keep this request running." };
    const view = render(<WorkstreamChat {...props(workstream)} />);
    fireEvent.click(screen.getByRole("button", { name: "Send to Heap overflow variants" }));
    await waitFor(() => expect(api.postSessionMessage).toHaveBeenCalledOnce());

    view.unmount();
    await act(async () => resolvePost(submission("running")));
    expect(api.cancelSessionTurn).not.toHaveBeenCalled();

    const final: SessionMessage = {
      message_id: "assistant-after-unmount",
      turn_id: "turn-1",
      role: "assistant",
      content: "Completed after unmount.",
      actions: [],
    };
    api.useSessionMessages.mockReturnValue({
      data: { total: 2, page: 1, page_size: 50, pages: 1, items: [submission().message, final] },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    api.useSessionTurns.mockReturnValue({ data: { active: null, latest: turn("completed") }, isLoading: false, refetch: vi.fn() });
    render(<WorkstreamChat {...props({ ...workstream, draft: "" })} />);
    expect(await screen.findByText("Completed after unmount.")).toBeTruthy();
    expect(api.postSessionMessage).toHaveBeenCalledOnce();
  });

  it("traps compact history focus, closes on Escape, and restores trigger focus", async () => {
    const user = userEvent.setup();
    globalThis.matchMedia = ((media: string): MediaQueryList => ({
      media,
      matches: media === "(max-width: 760px)",
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    })) as typeof globalThis.matchMedia;
    const chatProps = props(activeWorkstream());
    render(<WorkstreamChat {...chatProps} />);
    const trigger = screen.getByRole("button", { name: "Open conversation history" });
    expect(screen.queryByRole("dialog", { name: "Chats" })).toBeNull();

    await user.click(trigger);
    const dialog = await screen.findByRole("dialog", { name: "Chats" });
    const lastHistoryItem = within(dialog).getByRole("button", { name: "Earlier research" });
    lastHistoryItem.focus();
    for (let index = 0; index < 8; index += 1) {
      await user.tab();
      await waitFor(() => {
        const active = document.activeElement as HTMLElement | null;
        const contained = active !== null && (dialog.contains(active) || active.hasAttribute("data-base-ui-focus-guard"));
        expect(contained, active?.outerHTML).toBe(true);
      });
    }
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Chats" })).toBeNull());
    expect(document.activeElement).toBe(trigger);

    await user.click(trigger);
    const reopened = await screen.findByRole("dialog", { name: "Chats" });
    await user.click(within(reopened).getByRole("button", { name: "New chat" }));
    expect(chatProps.onSessionChange).toHaveBeenCalledWith("workstream-1", null);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Chats" })).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });
});
