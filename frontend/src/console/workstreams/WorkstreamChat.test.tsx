import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../../api/client";
import type { SessionOperationAction } from "../../api/operations";
import type { SessionMessage } from "../../api/sessions";
import type { Message } from "../../api/types";
import { createWorkstream, type Workstream } from "./model";
import WorkstreamChat, { type WorkstreamChatProps } from "./WorkstreamChat";

const api = vi.hoisted(() => ({
  createSession: vi.fn(),
  updateSession: vi.fn(),
  deleteSession: vi.fn(),
  exportSession: vi.fn(),
  postSessionMessage: vi.fn(),
  postSpecialistMessage: vi.fn(),
  useBranches: vi.fn(),
  useMessages: vi.fn(),
  useSessionMessages: vi.fn(),
  useSession: vi.fn(),
  useSessions: vi.fn(),
}));

vi.mock("../../api/sessions", () => ({
  useCreateSession: () => ({ isPending: false, mutateAsync: api.createSession }),
  useUpdateSession: () => ({ mutateAsync: api.updateSession }),
  useDeleteSession: () => ({ mutateAsync: api.deleteSession }),
  exportSession: api.exportSession,
  useStreamSessionMessage: () => ({ mutateAsync: api.postSessionMessage }),
  useSessionMessages: api.useSessionMessages,
  useSessionMessageHistory: api.useSessionMessages,
  useSession: api.useSession,
  useSessions: api.useSessions,
}));

vi.mock("../../api/hooks", () => ({
  useBranches: api.useBranches,
  useMessages: api.useMessages,
  usePostMessage: () => ({ mutateAsync: api.postSpecialistMessage }),
}));

vi.mock("../../api/malwareHooks", () => ({
  useMalwareBranches: () => ({ data: [], isLoading: false, isError: false, refetch: vi.fn() }),
  useMalwareMessages: () => ({ data: [], isLoading: false, isError: false, refetch: vi.fn() }),
  usePostMalwareMessage: () => ({ mutateAsync: api.postSpecialistMessage }),
}));

vi.mock("../chat/OperationActionDialog", () => ({
  default: ({ initialAction }: { initialAction: SessionOperationAction }) => (
    <div role="dialog" aria-label={`Operation ${initialAction.label}`} />
  ),
}));

vi.mock("../toast", () => ({ toast: { fail: vi.fn() } }));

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

beforeEach(() => {
  vi.clearAllMocks();
  api.useBranches.mockReturnValue({
    data: [{ id: "branch-1", persona_voice: "Halvar", strategy_family: null }],
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  });
  api.useMessages.mockReturnValue({ data: [], isLoading: false, isError: false, refetch: vi.fn() });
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
  api.postSessionMessage.mockResolvedValue({
    message_id: "assistant-1",
    role: "assistant",
    content: "Variant hunt running.",
    actions: [operation()],
  } satisfies SessionMessage);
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

  it("shows the sent message and Working state immediately, then renders the returned action", async () => {
    let resolvePost!: (message: SessionMessage) => void;
    const pendingPost = new Promise<SessionMessage>((resolve) => {
      resolvePost = resolve;
    });
    api.postSessionMessage.mockReturnValue(pendingPost);
    const workstream = { ...activeWorkstream(), draft: "Research variants now." };
    const chatProps = props(workstream);
    render(<WorkstreamChat {...chatProps} />);

    fireEvent.click(screen.getByRole("button", { name: "Send to Heap overflow variants" }));
    expect(screen.getByText("Research variants now.", { selector: "[data-message-id] *" }).closest("[data-role='user']")).not.toBeNull();
    expect(screen.getByRole("status", { name: "AILA is working" }).textContent).toContain("Working…");
    expect(chatProps.onDraftChange).toHaveBeenCalledWith("workstream-1", "");

    await act(async () => {
      resolvePost({
        message_id: "assistant-live",
        role: "assistant",
        content: "Variant hunt running.",
        actions: [operation()],
      });
    });
    expect(await screen.findByText("Variant hunt running.")).toBeTruthy();
    expect(screen.getByText("CVE-2023-4863")).toBeTruthy();
    expect(screen.queryByRole("status", { name: "AILA is working" })).toBeNull();
  });

  it("renders each streamed token before the final durable message arrives", async () => {
    // The ES2022 test lib predates Promise.withResolvers.
    let resolvePost!: (message: SessionMessage) => void;
    const pendingPost = new Promise<SessionMessage>((resolve) => {
      resolvePost = resolve;
    });
    api.postSessionMessage.mockImplementation(({ onToken }: { onToken: (token: string) => void }) => {
      onToken("Variant ");
      onToken("hunt running.");
      return pendingPost;
    });
    const workstream = { ...activeWorkstream(), draft: "Research variants now." };
    render(<WorkstreamChat {...props(workstream)} />);

    fireEvent.click(screen.getByRole("button", { name: "Send to Heap overflow variants" }));

    expect(await screen.findByText("Variant hunt running.")).toBeTruthy();
    expect(screen.getByRole("status", { name: "AILA is working" })).toBeTruthy();
    await act(async () => {
      resolvePost({
        message_id: "assistant-live",
        role: "assistant",
        content: "Variant hunt running.",
        actions: [operation()],
      });
    });
    expect(screen.queryByRole("status", { name: "AILA is working" })).toBeNull();
    expect(screen.getByText("CVE-2023-4863")).toBeTruthy();
  });

  it("keeps the echo on a streaming failure and retries the same real request", async () => {
    api.postSessionMessage
      .mockRejectedValueOnce(new Error("stream disconnected"))
      .mockResolvedValueOnce({
        message_id: "assistant-retry",
        role: "assistant",
        content: "Recovered reply.",
        actions: [],
      } satisfies SessionMessage);
    const workstream = { ...activeWorkstream(), draft: "Research variants now." };
    render(<WorkstreamChat {...props(workstream)} />);

    fireEvent.click(screen.getByRole("button", { name: "Send to Heap overflow variants" }));
    expect((await screen.findByRole("alert")).textContent).toContain("message could not be completed");
    expect(screen.getByText("Research variants now.", { selector: "[data-message-id] *" }).closest("[data-role='user']")).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Retry message" }));

    expect(await screen.findByText("Recovered reply.")).toBeTruthy();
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

  it("does not replace a user-chosen workstream name when its session is created", async () => {
    const workstream = {
      ...createWorkstream("workstream-1", "vr", "Named objective", NOW),
      draft: "Research variants now.",
    };
    const chatProps = props(workstream);
    render(<WorkstreamChat {...chatProps} />);

    fireEvent.click(screen.getByRole("button", { name: "Send to Named objective" }));

    await screen.findByText("Variant hunt running.");
    expect(chatProps.onSessionChange).toHaveBeenCalledWith("workstream-1", "session-1", undefined);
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
    expect(screen.getByRole("alert").textContent).toContain("Messages unavailable: message store offline");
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

    expect(screen.getByRole("alert").textContent).toContain("Branch inventory unavailable: branch service offline");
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

    expect(screen.getByRole("alert").textContent).toContain("Messages unavailable: specialist transcript offline");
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
    expect(chatProps.onSpecialistDraftChange).toHaveBeenCalledWith("workstream-1", "");
    expect(api.postSpecialistMessage).toHaveBeenCalledWith({
      text: "Focus on the heap corruption path.",
      intent: "steering",
      branchId: "branch-1",
    });

    await act(async () => resolveSteering({}));
    expect(screen.queryByRole("status", { name: "Halvar is working" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Objective" }));
    expect(chatProps.onShowChat).toHaveBeenCalledWith("workstream-1");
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
    expect(within(history).getByText("No conversations found")).toBeTruthy();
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

    vi.spyOn(window, "confirm").mockReturnValue(true);
    await user.click(screen.getByRole("button", { name: "More options for Earlier research" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
    await waitFor(() => expect(api.deleteSession).toHaveBeenCalledWith("session-2"));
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

    expect(screen.getByRole("alert").textContent).toContain("History unavailable: session inventory offline");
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
    expect(await screen.findByText("Variant hunt running.")).toBeTruthy();
    expect(api.createSession).toHaveBeenCalledWith({ title: "Research variants now." });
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
    expect(within(transcript).queryByRole("button", { name: /Helpful|Not helpful|More|Attach|Add attachment/ })).toBeNull();
    expect(document.querySelector("input[type='file']")).toBeNull();
  });

  it("sends repeated identical text as distinct requests with distinct idempotency keys", async () => {
    api.postSessionMessage
      .mockResolvedValueOnce({
        message_id: "assistant-repeat-1",
        role: "assistant",
        content: "First reply.",
        actions: [],
      } satisfies SessionMessage)
      .mockResolvedValueOnce({
        message_id: "assistant-repeat-2",
        role: "assistant",
        content: "Second reply.",
        actions: [],
      } satisfies SessionMessage);
    const workstream = { ...activeWorkstream(), draft: "Repeat this exactly." };
    const chatProps = props(workstream);
    const view = render(<WorkstreamChat {...chatProps} />);

    fireEvent.click(screen.getByRole("button", { name: "Send to Heap overflow variants" }));
    expect(await screen.findByText("First reply.")).toBeTruthy();
    view.rerender(<WorkstreamChat {...chatProps} workstream={{ ...workstream, draft: "" }} />);
    const input = screen.getByRole("textbox", { name: "Message Heap overflow variants" });
    fireEvent.input(input, { target: { value: "Repeat this exactly." } });
    view.rerender(<WorkstreamChat {...chatProps} workstream={{ ...workstream, draft: "Repeat this exactly." }} />);
    fireEvent.click(screen.getByRole("button", { name: "Send to Heap overflow variants" }));
    expect(await screen.findByText("Second reply.")).toBeTruthy();

    expect(api.postSessionMessage).toHaveBeenCalledTimes(2);
    expect(api.postSessionMessage.mock.calls[0][0].content).toBe("Repeat this exactly.");
    expect(api.postSessionMessage.mock.calls[1][0].content).toBe("Repeat this exactly.");
    expect(api.postSessionMessage.mock.calls[0][0].idempotencyKey).not.toBe(
      api.postSessionMessage.mock.calls[1][0].idempotencyKey,
    );
  });

  it("does not render late tokens or final text in a newly selected session", async () => {
    let emitToken: ((token: string) => void) | undefined;
    let resolvePost!: (message: SessionMessage) => void;
    const pendingPost = new Promise<SessionMessage>((resolve) => {
      resolvePost = resolve;
    });
    api.postSessionMessage.mockImplementation(({ onToken }: { onToken: (token: string) => void }) => {
      emitToken = onToken;
      return pendingPost;
    });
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
    expect(emitToken).toBeTypeOf("function");
    await act(async () => emitToken?.("Old session token"));
    expect(await screen.findByText("Old session token")).toBeTruthy();

    const history = screen.getByRole("complementary", { name: "Conversation history" });
    fireEvent.click(within(history).getByRole("button", { name: "Earlier research" }));
    view.rerender(<WorkstreamChat {...chatProps} workstream={{ ...workstream, sessionId: "session-2", draft: "" }} />);
    await act(async () => {
      emitToken?.("Late crossing token");
      resolvePost({
        message_id: "assistant-old-final",
        role: "assistant",
        content: "Late final reply.",
        actions: [],
      });
      await Promise.resolve();
    });

    expect(screen.getByText("Second session history.")).toBeTruthy();
    expect(screen.queryByText("Old session token")).toBeNull();
    expect(screen.queryByText("Late crossing token")).toBeNull();
    expect(screen.queryByText("Late final reply.")).toBeNull();
  });

  it("does not rebind or publish a late-created session attempt over a later history selection", async () => {
    let resolveCreate!: (session: { session_id: string; title: string }) => void;
    api.createSession.mockReturnValue(new Promise((resolve) => {
      resolveCreate = resolve;
    }));
    let emitToken: ((token: string) => void) | undefined;
    let resolvePost!: (message: SessionMessage) => void;
    api.postSessionMessage.mockImplementation(({ onToken }: { onToken: (token: string) => void }) => {
      emitToken = onToken;
      return new Promise<SessionMessage>((resolve) => {
        resolvePost = resolve;
      });
    });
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
    await waitFor(() => expect(api.postSessionMessage).toHaveBeenCalledOnce());
    expect(vi.mocked(chatProps.onSessionChange).mock.calls).toEqual([["workstream-1", "session-2", "Earlier research"]]);
    expect(api.postSessionMessage.mock.calls[0][0].sessionId).toBe("session-created-late");

    await act(async () => {
      emitToken?.("Original session token");
      resolvePost({
        message_id: "assistant-original-only",
        role: "assistant",
        content: "Original session final.",
        actions: [],
      });
      await Promise.resolve();
    });
    expect(screen.queryByText("Original session token")).toBeNull();
    expect(screen.queryByText("Original session final.")).toBeNull();
    expect(vi.mocked(chatProps.onSessionChange).mock.calls).toEqual([["workstream-1", "session-2", "Earlier research"]]);

    view.rerender(<WorkstreamChat {...chatProps} workstream={{ ...workstream, sessionId: "session-created-late", draft: "" }} />);
    expect(await screen.findByText("Original session final.")).toBeTruthy();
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
    let resolvePost!: (message: SessionMessage) => void;
    api.postSessionMessage.mockReturnValue(new Promise<SessionMessage>((resolve) => {
      resolvePost = resolve;
    }));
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
    await act(async () => {
      resolvePost({ message_id: "assistant-repeated", role: "assistant", content: "Done.", actions: [] });
      await Promise.resolve();
    });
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

    expect(screen.getByRole("alert").textContent).toContain("Messages unavailable: synthetic transient messages failure");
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

  it("does not abort an in-flight request when the chat surface unmounts", async () => {
    let resolvePost!: (message: SessionMessage) => void;
    const pendingPost = new Promise<SessionMessage>((resolve) => {
      resolvePost = resolve;
    });
    let requestSignal: AbortSignal | undefined;
    api.postSessionMessage.mockImplementation(({ signal }: { signal?: AbortSignal }) => {
      requestSignal = signal;
      return pendingPost;
    });
    const workstream = { ...activeWorkstream(), draft: "Keep this request running." };
    const view = render(<WorkstreamChat {...props(workstream)} />);
    fireEvent.click(screen.getByRole("button", { name: "Send to Heap overflow variants" }));
    expect(requestSignal).toBeUndefined();

    view.unmount();
    await act(async () => {
      resolvePost({
        message_id: "assistant-after-unmount",
        role: "assistant",
        content: "Completed after unmount.",
        actions: [],
      });
      await Promise.resolve();
    });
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
