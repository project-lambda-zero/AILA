import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionOperationAction } from "../../api/operations";
import type { LayoutAction, LayoutContext, SessionMessage } from "../../api/sessions";
import type { Message } from "../../api/types";
import WorkstreamChat from "./WorkstreamChat";
import type { Workstream } from "./model";

vi.mock("@carbon/ai-chat-components/es/react/chat-shell.js", () => ({
  default: ({ children, messagesAriaLabel }: { children?: ReactNode; messagesAriaLabel?: string }) => (
    <section aria-label={messagesAriaLabel}>{children}</section>
  ),
}));

vi.mock("@carbon/ai-chat-components/es/react/messages-shell.js", () => ({
  default: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

vi.mock("@carbon/ai-chat-components/es/react/message-item-shell.js", () => ({
  default: ({ children }: { children?: ReactNode }) => <article>{children}</article>,
}));

vi.mock("@carbon/ai-chat-components/es/react/message-byline.js", () => ({
  default: ({ label, timestamp }: { label: string; timestamp: string }) => (
    <div><span>{label}</span><time>{timestamp}</time></div>
  ),
}));

vi.mock("@carbon/ai-chat-components/es/react/markdown.js", () => ({
  default: ({ markdown }: { markdown: string }) => <div>{markdown}</div>,
}));

vi.mock("@carbon/ai-chat-components/es/react/system-message.js", () => ({
  default: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

vi.mock("@carbon/ai-chat-components/es/react/user-message-content.js", () => ({
  default: ({ content }: {
    content: { content?: Array<{ content?: Array<{ text?: string }> }> };
  }) => <div>{content.content?.flatMap((paragraph) => paragraph.content ?? []).map((node) => node.text ?? "").join("\n")}</div>,
}));

vi.mock("@carbon/ai-chat-components/es/react/prompt-line-shell.js", () => ({
  default: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

vi.mock("@carbon/ai-chat-components/es/react/prompt-line.js", () => ({
  default: ({ content, ariaLabel, placeholder, onChange, onSendIntent }: {
    content: string;
    ariaLabel: string;
    placeholder: string;
    onChange: (event: { detail: { rawValue: string } }) => void;
    onSendIntent: () => void;
  }) => (
    <textarea
      aria-label={ariaLabel}
      placeholder={placeholder}
      value={content}
      onChange={(event) => onChange({ detail: { rawValue: event.currentTarget.value } })}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          onSendIntent();
        }
      }}
    />
  ),
}));

vi.mock("@carbon/ai-chat-components/es/react/input-send-control.js", () => ({
  default: ({ disableSend, buttonLabel, onSend }: {
    disableSend: boolean;
    buttonLabel: string;
    onSend: () => void;
  }) => <button type="button" aria-label={buttonLabel} disabled={disableSend} onClick={onSend}>Send</button>,
}));

vi.mock("../chat/OperationCatalog", () => ({
  default: ({ sessionId, onClose }: { sessionId: string; onClose: () => void }) => (
    <div role="dialog" aria-label="Operation catalog">
      <span>{sessionId}</span>
      <button type="button" onClick={onClose}>Close catalog</button>
    </div>
  ),
}));

vi.mock("../chat/OperationActionDialog", () => ({
  default: ({ sessionId, initialAction, onOpenWizard }: {
    sessionId: string;
    initialAction: SessionOperationAction;
    onOpenWizard: (wizardId: string) => void;
  }) => (
    <div role="dialog" aria-label={`Operation ${initialAction.id}`}>
      <span>{sessionId}</span>
      <button type="button" onClick={() => onOpenWizard("existing-wizard")}>Open preserved wizard</button>
    </div>
  ),
}));

type FetchInput = RequestInfo | URL;
type PostBody = { content: string; layout_context?: LayoutContext };
type SpecialistPostBody = { text: string; explicit_intent?: string; branch_id?: string };
type SpecialistModule = "vr" | "malware";

const clients: QueryClient[] = [];
let transcripts: Record<string, SessionMessage[]>;
let investigationMessages: Message[];
let branchIds: Record<SpecialistModule, string[]>;
let createCalls: Array<{ title?: string }>;
let postCalls: Array<{ sessionId: string; body: PostBody }>;
let specialistPostCalls: Array<{ moduleId: SpecialistModule; investigationId: string; body: SpecialistPostBody }>;
let specialistRequests: Array<{ moduleId: SpecialistModule; investigationId: string; resource: string; method: string }>;
let requestEvents: string[];
let responseLayoutActions: LayoutAction[] | undefined;
let sessionPostGate: Promise<void> | null;
let specialistPostGate: Promise<void> | null;

function deferred(): { promise: Promise<void>; release: () => void } {
  let release = (): void => undefined;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function requestUrl(input: FetchInput): URL {
  if (typeof input === "string") return new URL(input);
  if (input instanceof URL) return input;
  return new URL(input.url);
}

function message(id: string, role: SessionMessage["role"], content: string): SessionMessage {
  return { message_id: id, role, content, created_at: "2026-12-15T12:00:00Z" };
}

function investigationMessage(
  id: string,
  branchId: string,
  senderKind: string,
  text: string,
): Message {
  return {
    id,
    investigation_id: "investigation-3",
    branch_id: branchId,
    sender_kind: senderKind,
    persona_voice: senderKind === "engine" ? "Source specialist" : null,
    payload_kind: "text",
    payload: { text },
    created_at: "2026-12-15T12:00:00Z",
  };
}

function operationAction(): SessionOperationAction {
  return {
    id: "action-1",
    kind: "operation",
    operation_id: "http.create_report",
    label: "Create report",
    summary: "Create the existing report",
    arguments: {},
    risk: "write",
    delivery: "json",
    fingerprint: "fingerprint-1",
    idempotency_key: "operation-key-1",
    status: "pending",
    result: null,
    error: null,
    created_at: "2026-12-15T12:00:00Z",
    updated_at: "2026-12-15T12:00:00Z",
    confirmed_at: null,
    completed_at: null,
  };
}

function makeWorkstream(): Workstream {
  return {
    id: "workstream-1",
    moduleId: "vr",
    title: "Research objective",
    sessionId: "orchestrator-session",
    bound: null,
    draft: "Orchestrator draft",
    createdAt: "2026-12-15T11:00:00Z",
    updatedAt: "2026-12-15T11:00:00Z",
    activePaneId: "orchestrator-pane",
    panes: [
      {
        id: "orchestrator-pane",
        kind: "orchestrator",
        title: "Orchestrator",
        moduleId: "vr",
        sessionId: "orchestrator-session",
        pinned: false,
      },
      {
        id: "specialist-pane",
        kind: "specialist",
        title: "Source specialist",
        moduleId: "vr",
        sessionId: null,
        branchId: "branch-7",
        investigationId: "investigation-3",
        pinned: true,
        draft: "Specialist draft",
      },
    ],
  };
}

function renderChat(initial: Workstream, paneIds = ["orchestrator-pane"]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  const onSessionChange = vi.fn();
  const onDraftChange = vi.fn();
  const onLayoutActions = vi.fn();
  const onOpenWizard = vi.fn();
  const onTogglePin = vi.fn();
  const onClose = vi.fn();
  let updateVisiblePaneIds: ((nextPaneIds: string[]) => void) | undefined;

  function Harness() {
    const [workstream, setWorkstream] = useState(initial);
    const [visiblePaneIds, setVisiblePaneIds] = useState(paneIds);
    updateVisiblePaneIds = setVisiblePaneIds;
    const updateSession = (workstreamId: string, paneId: string, sessionId: string, title?: string): void => {
      onSessionChange(workstreamId, paneId, sessionId, title);
      setWorkstream((current) => {
        const source = current.panes.find((pane) => pane.id === paneId);
        if (source?.kind === "orchestrator") {
          return {
            ...current,
            sessionId,
            panes: current.panes.map((pane) => pane.id === paneId ? { ...pane, sessionId } : pane),
          };
        }
        return {
          ...current,
          panes: current.panes.map((pane) => pane.id === paneId ? { ...pane, sessionId } : pane),
        };
      });
    };
    const updateDraft = (workstreamId: string, paneId: string, nextDraft: string, expectedDraft?: string): void => {
      onDraftChange(workstreamId, paneId, nextDraft, expectedDraft);
      setWorkstream((current) => {
        const source = current.panes.find((pane) => pane.id === paneId);
        const currentDraft = source?.kind === "orchestrator" ? current.draft : source?.draft ?? "";
        if (expectedDraft !== undefined && currentDraft !== expectedDraft) return current;
        if (source?.kind === "orchestrator") return { ...current, draft: nextDraft };
        return {
          ...current,
          panes: current.panes.map((pane) => pane.id === paneId ? { ...pane, draft: nextDraft } : pane),
        };
      });
    };
    return (
      <QueryClientProvider client={client}>
        {workstream.panes.map((pane) => visiblePaneIds.includes(pane.id) ? (
          <WorkstreamChat
            key={pane.id}
            workstream={workstream}
            pane={pane}
            onSessionChange={updateSession}
            onDraftChange={updateDraft}
            onTogglePin={onTogglePin}
            onClose={onClose}
            onLayoutActions={onLayoutActions}
            onOpenWizard={onOpenWizard}
          />
        ) : null)}
      </QueryClientProvider>
    );
  }

  const rendered = render(<Harness />);
  const setPaneIds = (nextPaneIds: string[]): void => {
    const update = updateVisiblePaneIds;
    if (!update) throw new Error("Chat harness is not mounted");
    act(() => update(nextPaneIds));
  };
  return { ...rendered, onSessionChange, onDraftChange, onLayoutActions, onOpenWizard, onTogglePin, onClose, setPaneIds };
}

beforeEach(() => {
  transcripts = {
    "orchestrator-session": [message("orchestrator-message", "assistant", "Orchestrator answer")],
  };
  investigationMessages = [
    investigationMessage("branch-message", "branch-7", "engine", "Specialist answer"),
    investigationMessage("other-branch-message", "branch-other", "engine", "Other branch answer"),
  ];
  branchIds = { vr: ["branch-7", "branch-other"], malware: ["branch-7", "branch-other"] };
  createCalls = [];
  postCalls = [];
  specialistPostCalls = [];
  specialistRequests = [];
  requestEvents = [];
  responseLayoutActions = undefined;
  sessionPostGate = null;
  specialistPostGate = null;

  vi.stubGlobal("fetch", vi.fn(async (input: FetchInput, init?: RequestInit) => {
    const url = requestUrl(input);
    const method = init?.method ?? "GET";
    if (url.pathname === "/sessions" && method === "POST") {
      requestEvents.push("create");
      // SAFETY: this synthetic route controls the JSON body emitted by the real mutation hook.
      const body = JSON.parse(String(init?.body)) as { title?: string };
      createCalls.push(body);
      return json({
        session_id: "created-session",
        user_id: "operator",
        title: body.title ?? "Untitled",
        created_at: "2026-12-15T12:00:00Z",
      });
    }

    const specialistMatch = /^\/(vr|malware)\/investigations\/([^/]+)\/(messages|branches)$/.exec(url.pathname);
    if (specialistMatch) {
      const moduleId: SpecialistModule = specialistMatch[1] === "malware" ? "malware" : "vr";
      const investigationId = decodeURIComponent(specialistMatch[2]);
      const resource = specialistMatch[3];
      specialistRequests.push({ moduleId, investigationId, resource, method });
      if (resource === "branches" && method === "GET") {
        return json({
          data: branchIds[moduleId].map((id) => ({ id, investigation_id: investigationId, status: "active" })),
        });
      }
      if (resource === "messages" && method === "GET") {
        const offset = Number(url.searchParams.get("offset") ?? 0);
        const limit = Number(url.searchParams.get("limit") ?? 1000);
        return json({
          data: investigationMessages.slice(offset, offset + limit),
          meta: { offset, limit, total: investigationMessages.length },
        });
      }
      if (resource === "messages" && method === "POST") {
        requestEvents.push(`steer:${investigationId}`);
        // SAFETY: this synthetic route controls the JSON body emitted by the real mutation hook.
        const body = JSON.parse(String(init?.body)) as SpecialistPostBody;
        specialistPostCalls.push({ moduleId, investigationId, body });
        if (specialistPostGate) await specialistPostGate;
        const posted: Message = {
          id: `specialist-post-${specialistPostCalls.length}`,
          investigation_id: investigationId,
          branch_id: body.branch_id ?? null,
          sender_kind: "operator",
          payload_kind: "text",
          payload: { text: body.text },
          operator_intent: body.explicit_intent ?? null,
          created_at: "2026-12-15T12:01:00Z",
        };
        investigationMessages = [...investigationMessages, posted];
        return json({ data: posted }, 201);
      }
    }

    const match = /^\/sessions\/([^/]+)\/messages$/.exec(url.pathname);
    if (!match) return json({ detail: "Not found" }, 404);
    const sessionId = decodeURIComponent(match[1]);
    if (method === "GET") {
      const items = transcripts[sessionId] ?? [];
      return json({ total: items.length, page: 1, page_size: 50, pages: items.length ? 1 : 0, items });
    }
    if (method === "POST") {
      requestEvents.push(`post:${sessionId}`);
      // SAFETY: this synthetic route controls the JSON body emitted by the real mutation hook.
      const body = JSON.parse(String(init?.body)) as PostBody;
      postCalls.push({ sessionId, body });
      if (sessionPostGate) await sessionPostGate;
      const user = message(`user-${postCalls.length}`, "user", body.content);
      const assistant = message(`assistant-${postCalls.length}`, "assistant", `Reply to ${body.content}`);
      if (responseLayoutActions) assistant.layout_actions = responseLayoutActions;
      transcripts[sessionId] = [...(transcripts[sessionId] ?? []), user, assistant];
      return json(assistant);
    }
    return json({ detail: "Not found" }, 404);
  }));
});

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("WorkstreamChat", () => {
  it("keeps specialist and orchestrator drafts and transcripts independent", async () => {
    const workstream = makeWorkstream();
    renderChat(workstream, ["orchestrator-pane", "specialist-pane"]);

    expect(await screen.findByText("Orchestrator answer")).toBeTruthy();
    expect(await screen.findByText("Specialist answer")).toBeTruthy();
    expect(screen.queryByText("Other branch answer")).toBeNull();
    const orchestrator = screen.getByRole("textbox", { name: "Message Orchestrator" });
    const specialist = screen.getByRole("textbox", { name: "Message Source specialist" });
    expect(orchestrator).toHaveProperty("value", "Orchestrator draft");
    expect(specialist).toHaveProperty("value", "Specialist draft");

    fireEvent.change(specialist, { target: { value: "Inspect branch 7" } });
    expect(specialist).toHaveProperty("value", "Inspect branch 7");
    expect(orchestrator).toHaveProperty("value", "Orchestrator draft");

    fireEvent.change(orchestrator, { target: { value: "Revise the objective" } });
    expect(orchestrator).toHaveProperty("value", "Revise the objective");
    expect(specialist).toHaveProperty("value", "Inspect branch 7");
    expect(screen.getAllByText("AI-generated")).toHaveLength(2);
  });

  it("does not substitute generic chat for an unbound specialist", () => {
    const workstream = makeWorkstream();
    workstream.panes[1].branchId = null;
    workstream.panes[1].sessionId = "orchestrator-session";
    const { onSessionChange } = renderChat(workstream, ["specialist-pane"]);

    expect(screen.getByText("Specialist requires an investigation and branch")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Message Source specialist" })).toBeNull();
    expect(createCalls).toEqual([]);
    expect(postCalls).toEqual([]);
    expect(specialistPostCalls).toEqual([]);
    expect(onSessionChange).not.toHaveBeenCalled();
  });

  it("steers the real investigation branch without creating a generic session", async () => {
    const workstream = makeWorkstream();
    workstream.panes[1].draft = "Focus on the source archive";
    const { onSessionChange, onDraftChange, onLayoutActions } = renderChat(workstream, ["specialist-pane"]);

    expect(await screen.findByText("Specialist answer")).toBeTruthy();
    expect(screen.queryByText("Other branch answer")).toBeNull();
    expect(screen.queryByRole("button", { name: "Operations" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Send to Source specialist" }));

    await waitFor(() => expect(specialistPostCalls).toHaveLength(1));
    expect(specialistPostCalls[0]).toEqual({
      moduleId: "vr",
      investigationId: "investigation-3",
      body: {
        text: "Focus on the source archive",
        explicit_intent: "steering",
        branch_id: "branch-7",
      },
    });
    expect(createCalls).toEqual([]);
    expect(postCalls).toEqual([]);
    expect(onSessionChange).not.toHaveBeenCalled();
    expect(onLayoutActions).not.toHaveBeenCalled();
    await waitFor(() => expect(onDraftChange).toHaveBeenCalledWith(
      "workstream-1", "specialist-pane", "", "Focus on the source archive",
    ));
    expect(await screen.findByText("Focus on the source archive")).toBeTruthy();
  });

  it("uses the malware transcript and steering API for a malware specialist", async () => {
    const workstream = makeWorkstream();
    workstream.moduleId = "malware";
    workstream.panes[1].moduleId = "malware";
    workstream.panes[1].draft = "Inspect the malware branch";
    const { onSessionChange } = renderChat(workstream, ["specialist-pane"]);

    expect(await screen.findByText("Specialist answer")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send to Source specialist" }));

    await waitFor(() => expect(specialistPostCalls).toHaveLength(1));
    expect(specialistPostCalls[0]).toEqual({
      moduleId: "malware",
      investigationId: "investigation-3",
      body: {
        text: "Inspect the malware branch",
        explicit_intent: "steering",
        branch_id: "branch-7",
      },
    });
    expect(specialistRequests).toContainEqual({
      moduleId: "malware", investigationId: "investigation-3", resource: "branches", method: "GET",
    });
    expect(specialistRequests).toContainEqual({
      moduleId: "malware", investigationId: "investigation-3", resource: "messages", method: "GET",
    });
    expect(specialistRequests.filter((request) => request.moduleId === "vr")).toEqual([]);
    expect(onSessionChange).not.toHaveBeenCalled();
  });

  it.each(["vr", "malware"] as const)("disables an unknown %s branch without loading or posting its transcript", async (moduleId) => {
    const workstream = makeWorkstream();
    workstream.moduleId = moduleId;
    workstream.panes[1].moduleId = moduleId;
    branchIds[moduleId] = ["branch-other"];
    renderChat(workstream, ["specialist-pane"]);

    expect(await screen.findByText("Specialist branch unavailable")).toBeTruthy();
    expect(screen.queryByText("Specialist answer")).toBeNull();
    const input = screen.getByRole("textbox", { name: "Message Source specialist" });
    const sendButton = screen.getByRole("button", { name: "Send to Source specialist" });
    expect(sendButton).toHaveProperty("disabled", true);
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.click(sendButton);

    expect(specialistPostCalls).toEqual([]);
    expect(specialistRequests.filter((request) => request.resource === "messages")).toEqual([]);
  });

  it("exposes pin controls for both chats and close only for specialists", () => {
    const workstream = makeWorkstream();
    const { onTogglePin, onClose } = renderChat(workstream, ["orchestrator-pane", "specialist-pane"]);

    fireEvent.click(screen.getByRole("button", { name: "Pin Orchestrator" }));
    fireEvent.click(screen.getByRole("button", { name: "Unpin Source specialist" }));
    fireEvent.click(screen.getByRole("button", { name: "Close Source specialist" }));

    expect(onTogglePin).toHaveBeenNthCalledWith(1, "workstream-1", "orchestrator-pane");
    expect(onTogglePin).toHaveBeenNthCalledWith(2, "workstream-1", "specialist-pane");
    expect(onClose).toHaveBeenCalledWith("workstream-1", "specialist-pane");
    expect(screen.queryByRole("button", { name: "Close Orchestrator" })).toBeNull();
    expect(screen.getByRole("button", { name: "Operations" })).toBeTruthy();
  });

  it("creates a missing session before posting with the snake_case layout context", async () => {
    const workstream = makeWorkstream();
    workstream.sessionId = null;
    workstream.draft = "Assess the authorized target";
    workstream.panes[0].sessionId = null;
    const { onSessionChange, onDraftChange, onLayoutActions } = renderChat(workstream);

    fireEvent.click(screen.getByRole("button", { name: "Send to Orchestrator" }));

    await waitFor(() => expect(postCalls).toHaveLength(1));
    expect(createCalls).toEqual([{ title: "Assess the authorized target" }]);
    expect(requestEvents.slice(0, 2)).toEqual(["create", "post:created-session"]);
    expect(onSessionChange).toHaveBeenCalledWith(
      "workstream-1", "orchestrator-pane", "created-session", "Assess the authorized target",
    );
    expect(postCalls[0]).toEqual({
      sessionId: "created-session",
      body: {
        content: "Assess the authorized target",
        layout_context: {
          workstream_id: "workstream-1",
          module_id: "vr",
          active_pane_id: "orchestrator-pane",
          panes: [
            {
              id: "orchestrator-pane",
              kind: "orchestrator",
              title: "Orchestrator",
              module_id: "vr",
              registry_key: null,
              section: null,
              investigation_id: null,
              branch_id: null,
              pinned: false,
            },
            {
              id: "specialist-pane",
              kind: "specialist",
              title: "Source specialist",
              module_id: "vr",
              registry_key: null,
              section: null,
              investigation_id: "investigation-3",
              branch_id: "branch-7",
              pinned: true,
            },
          ],
        },
      },
    });
    await waitFor(() => expect(onDraftChange).toHaveBeenCalledWith(
      "workstream-1", "orchestrator-pane", "", "Assess the authorized target",
    ));
    expect(screen.getByRole("textbox", { name: "Message Orchestrator" })).toHaveProperty("value", "");
    expect(onLayoutActions).not.toHaveBeenCalled();
  });

  it("returns model-issued layout actions without creating another session", async () => {
    const workstream = makeWorkstream();
    workstream.draft = "Open source review";
    responseLayoutActions = [{
      id: "layout-1",
      action: "split",
      pane_id: "orchestrator-pane",
      pane: { kind: "specialist", title: "Source review", module_id: "vr", branch_id: "branch-8" },
      focus: true,
    }, {
      id: "layout-2",
      action: "arrange",
      pane_ids: ["specialist-pane", "orchestrator-pane"],
    }];
    const { onLayoutActions } = renderChat(workstream);

    fireEvent.click(screen.getByRole("button", { name: "Send to Orchestrator" }));

    await waitFor(() => expect(onLayoutActions).toHaveBeenCalledWith("workstream-1", responseLayoutActions));
    expect(createCalls).toEqual([]);
    expect(postCalls).toHaveLength(1);
  });

  it("keeps both pane sends locked across unmount and remount", async () => {
    const orchestratorGate = deferred();
    const specialistGate = deferred();
    sessionPostGate = orchestratorGate.promise;
    specialistPostGate = specialistGate.promise;
    const workstream = makeWorkstream();
    const { setPaneIds, onDraftChange } = renderChat(workstream, ["orchestrator-pane", "specialist-pane"]);
    expect(await screen.findByText("Specialist answer")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Send to Orchestrator" }));
    fireEvent.click(screen.getByRole("button", { name: "Send to Source specialist" }));
    await waitFor(() => {
      expect(postCalls).toHaveLength(1);
      expect(specialistPostCalls).toHaveLength(1);
    });

    setPaneIds([]);
    setPaneIds(["orchestrator-pane", "specialist-pane"]);
    const orchestratorInput = await screen.findByRole("textbox", { name: "Message Orchestrator" });
    const specialistInput = await screen.findByRole("textbox", { name: "Message Source specialist" });
    expect(screen.getByRole("button", { name: "Send to Orchestrator" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Send to Source specialist" })).toHaveProperty("disabled", true);

    fireEvent.keyDown(orchestratorInput, { key: "Enter" });
    fireEvent.keyDown(specialistInput, { key: "Enter" });
    expect(postCalls).toHaveLength(1);
    expect(specialistPostCalls).toHaveLength(1);

    await act(async () => {
      orchestratorGate.release();
      specialistGate.release();
      await Promise.all([orchestratorGate.promise, specialistGate.promise]);
    });
    await waitFor(() => {
      expect(onDraftChange).toHaveBeenCalledWith("workstream-1", "orchestrator-pane", "", "Orchestrator draft");
      expect(onDraftChange).toHaveBeenCalledWith("workstream-1", "specialist-pane", "", "Specialist draft");
    });
    expect(postCalls).toHaveLength(1);
    expect(specialistPostCalls).toHaveLength(1);
  });

  it("does not let either completed send clear a newer draft", async () => {
    const orchestratorGate = deferred();
    const specialistGate = deferred();
    sessionPostGate = orchestratorGate.promise;
    specialistPostGate = specialistGate.promise;
    const workstream = makeWorkstream();
    const { onDraftChange } = renderChat(workstream, ["orchestrator-pane", "specialist-pane"]);
    expect(await screen.findByText("Specialist answer")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Send to Orchestrator" }));
    fireEvent.click(screen.getByRole("button", { name: "Send to Source specialist" }));
    await waitFor(() => {
      expect(postCalls).toHaveLength(1);
      expect(specialistPostCalls).toHaveLength(1);
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Message Orchestrator" }), {
      target: { value: "Newer orchestrator edit" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Message Source specialist" }), {
      target: { value: "Newer specialist edit" },
    });

    await act(async () => {
      orchestratorGate.release();
      specialistGate.release();
      await Promise.all([orchestratorGate.promise, specialistGate.promise]);
    });
    await waitFor(() => {
      expect(onDraftChange).toHaveBeenCalledWith("workstream-1", "orchestrator-pane", "", "Orchestrator draft");
      expect(onDraftChange).toHaveBeenCalledWith("workstream-1", "specialist-pane", "", "Specialist draft");
    });
    expect(screen.getByRole("textbox", { name: "Message Orchestrator" })).toHaveProperty("value", "Newer orchestrator edit");
    expect(screen.getByRole("textbox", { name: "Message Source specialist" })).toHaveProperty("value", "Newer specialist edit");
  });

  it("preserves operation review, catalog, and wizard delivery", async () => {
    const workstream = makeWorkstream();
    transcripts["orchestrator-session"] = [{
      ...message("operation-message", "assistant", "Operation proposal"),
      actions: [operationAction()],
    }];
    const { onOpenWizard } = renderChat(workstream);

    fireEvent.click(await screen.findByRole("button", { name: "review approval" }));
    expect(screen.getByRole("dialog", { name: "Operation action-1" }).textContent).toContain("orchestrator-session");
    fireEvent.click(screen.getByRole("button", { name: "Open preserved wizard" }));
    expect(onOpenWizard).toHaveBeenCalledWith("existing-wizard");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Operation action-1" })).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "Operations" }));
    expect(screen.getByRole("dialog", { name: "Operation catalog" }).textContent).toContain("orchestrator-session");
    fireEvent.click(screen.getByRole("button", { name: "Close catalog" }));
    expect(screen.queryByRole("dialog", { name: "Operation catalog" })).toBeNull();
  });
});
