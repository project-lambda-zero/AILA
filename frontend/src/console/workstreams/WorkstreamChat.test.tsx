import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../../api/client";
import type { SessionOperationAction } from "../../api/operations";
import type { SessionMessage } from "../../api/sessions";
import { createWorkstream, type Workstream } from "./model";
import WorkstreamChat, { type WorkstreamChatProps } from "./WorkstreamChat";

const api = vi.hoisted(() => ({
  createSession: vi.fn(),
  postSessionMessage: vi.fn(),
  postSpecialistMessage: vi.fn(),
  useBranches: vi.fn(),
  useMessages: vi.fn(),
  useSessionMessages: vi.fn(),
}));

vi.mock("../../api/sessions", () => ({
  useCreateSession: () => ({ isPending: false, mutateAsync: api.createSession }),
  useStreamSessionMessage: () => ({ mutateAsync: api.postSessionMessage }),
  useSessionMessages: api.useSessionMessages,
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

vi.mock("@carbon/ai-chat-components/es/react/markdown.js", () => ({
  default: ({ markdown }: { markdown: string }) => <div>{markdown}</div>,
}));

vi.mock("../chat/OperationActionDialog", () => ({
  default: ({ initialAction }: { initialAction: SessionOperationAction }) => (
    <div role="dialog" aria-label={`Operation ${initialAction.label}`} />
  ),
}));

vi.mock("../toast", () => ({ toast: { fail: vi.fn() } }));

const NOW = "2026-12-15T12:00:00.000Z";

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
  api.createSession.mockResolvedValue({ session_id: "session-1", title: "Operations" });
  api.postSessionMessage.mockResolvedValue({
    message_id: "assistant-1",
    role: "assistant",
    content: "Variant hunt running.",
    actions: [operation()],
  } satisfies SessionMessage);
});

afterEach(cleanup);

describe("WorkstreamChat exact reference surfaces", () => {
  it("keeps the empty composer chat-only without creating an inner operations window", () => {
    const workstream = createWorkstream("workstream-1", "vr", "New · VR", NOW);
    const chatProps = props(workstream);
    render(<WorkstreamChat {...chatProps} />);

    expect(screen.getByTestId("workstream-chat").getAttribute("data-state")).toBe("empty");
    expect(screen.getByTestId("workstream-composer").classList.contains("workstream-chat__composer--empty")).toBe(true);
    const input = screen.getByPlaceholderText("Research a vulnerability…");
    fireEvent.input(input, { target: { value: "Research the actual objective" } });
    expect(chatProps.onDraftChange).toHaveBeenCalledWith("workstream-1", "Research the actual objective");
    expect(screen.queryByRole("heading")).toBeNull();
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
    expect(screen.getByText(user.content).classList.contains("workstream-chat__user-text")).toBe(true);
    expect(screen.getByText(assistant.content)).toBeTruthy();
    expect(screen.getByText("64%").classList.contains("workstream-chat__operation-progress")).toBe(true);
    expect(document.querySelector(".workstream-chat__operation-stages")?.textContent).toBe("Discovery ✓   Analysis ✓   Variant hunt running   Validation pending");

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
    expect(document.querySelector(".workstream-chat__user-text")?.textContent).toBe("Research variants now.");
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
    expect(screen.getByText("CVE-2023-4863").classList.contains("workstream-chat__operation-title")).toBe(true);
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
    expect(document.querySelector(".workstream-chat__user-text")?.textContent).toBe("Research variants now.");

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
    expect(document.querySelector(".workstream-chat__user-text")?.textContent).toBe("Focus on the heap corruption path.");
    expect(screen.getByRole("status", { name: "Halvar is working" }).textContent).toContain("Working…");
    expect(chatProps.onSpecialistDraftChange).toHaveBeenCalledWith("workstream-1", "");
    expect(api.postSpecialistMessage).toHaveBeenCalledWith({
      text: "Focus on the heap corruption path.",
      intent: "steering",
      branchId: "branch-1",
    });

    await act(async () => resolveSteering({}));
    expect(screen.queryByRole("status", { name: "Halvar is working" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "← Objective" }));
    expect(chatProps.onShowChat).toHaveBeenCalledWith("workstream-1");
  });
});
