import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import ChatConsole from "./ChatConsole";
import type { ChatConsoleProps } from "./contract";
import type * as ToastModule from "./toast";

vi.mock("./toast", async (importOriginal) => {
  const actual = await importOriginal<typeof ToastModule>();
  return {
    ...actual,
    toast: { info: vi.fn(), success: vi.fn(), error: vi.fn(), fail: vi.fn() },
  };
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function deferred<T>() {
  // The workspace lib predates Promise.withResolvers; keep this test-only gate explicit.
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const session = {
  session_id: "session-1",
  user_id: "user-1",
  title: "Investigation review",
  created_at: "2026-12-26T00:00:00Z",
};

const steeringMessage = {
  message_id: "message-1",
  role: "assistant",
  content: "Send the branch a narrower objective.",
  created_at: "2026-12-26T00:00:00Z",
  actions: [{
    kind: "steer_investigation",
    label: "Send steering",
    module_id: "vr",
    investigation_id: "investigation-1",
    steering_text: "Focus on the reachable parser path.",
  }],
};

const props: ChatConsoleProps = {
  mode: "advanced",
  moduleId: "vr",
  investigationId: "investigation-1",
  investigationTitle: "Parser review",
  onToggleMode: () => undefined,
  onOpenIntake: () => undefined,
  onOpenWizard: () => undefined,
};

function renderChat() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ChatConsole {...props} />
    </QueryClientProvider>,
  );
}

function stubSessionFetch(messages: unknown[], post: (init?: RequestInit) => Promise<Response>) {
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method === "GET" && url.includes("/sessions?")) {
      return Promise.resolve(jsonResponse({ total: 1, items: [session] }));
    }
    if (method === "GET" && url.endsWith("/sessions/session-1/messages")) {
      return Promise.resolve(jsonResponse({ total: messages.length, page: 1, page_size: 50, pages: 1, items: messages }));
    }
    if (method === "POST" && url.endsWith("/vr/investigations/investigation-1/messages")) {
      return post(init);
    }
    if (method === "POST" && url.endsWith("/sessions/session-1/messages")) {
      return post(init);
    }
    return Promise.reject(new Error(`Unexpected request: ${method} ${url}`));
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ChatConsole request states", () => {
  it("sends steering once and announces sent only after the POST resolves", async () => {
    const response = deferred<Response>();
    const fetchMock = stubSessionFetch([steeringMessage], () => response.promise);
    renderChat();

    const confirm = await screen.findByRole("button", { name: "Send steering" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);

    expect(await screen.findByText("Sending steering message…")).toBeInTheDocument();
    expect(confirm).toBeDisabled();
    expect(screen.queryByText("Steering message sent.")).not.toBeInTheDocument();
    const posts = fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(posts).toHaveLength(1);
    expect(JSON.parse(String(posts[0][1]?.body))).toEqual({ text: "Focus on the reachable parser path." });

    response.resolve(jsonResponse({}));
    expect(await screen.findByText("Steering message sent.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sent" })).toBeDisabled();
  });

  it("marks steering as failed and preserves an explicit retry", async () => {
    stubSessionFetch([steeringMessage], () => Promise.resolve(new Response("Upstream unavailable", { status: 503 })));
    renderChat();

    fireEvent.click(await screen.findByRole("button", { name: "Send steering" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Steering message failed.");
    expect(alert).toHaveTextContent("Upstream unavailable");
    expect(screen.getByRole("button", { name: "Retry Send steering" })).toBeEnabled();
    expect(screen.queryByText("Steering message sent.")).not.toBeInTheDocument();
  });

  it("keeps sending distinct from sent and clears the accepted draft", async () => {
    const response = deferred<Response>();
    stubSessionFetch([], () => response.promise);
    const user = userEvent.setup();
    renderChat();

    expect(screen.queryByText("Security operations assistant")).not.toBeInTheDocument();
    expect(document.querySelector(".chat-console__bar-dot")).not.toBeInTheDocument();
    const input = screen.getByLabelText("Message Dante");
    await user.type(input, "Summarize the current evidence");
    await user.click(screen.getByRole("button", { name: "Send message" }));

    expect(await screen.findByText("Sending your message…")).toBeInTheDocument();
    expect(screen.queryByText("Message sent.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sending…" })).toBeDisabled();

    response.resolve(jsonResponse({ message_id: "message-2", role: "user", content: "Summarize the current evidence" }));
    expect(await screen.findByText("Message sent.")).toBeInTheDocument();
    await waitFor(() => expect(input).toHaveValue(""));
  });

  it("reports a failed message without discarding the draft", async () => {
    stubSessionFetch([], () => Promise.resolve(new Response("Connection refused", { status: 503 })));
    const user = userEvent.setup();
    renderChat();

    const input = screen.getByLabelText("Message Dante");
    await user.type(input, "Keep this draft");
    await user.click(screen.getByRole("button", { name: "Send message" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Message failed to send.");
    expect(alert).toHaveTextContent("Connection refused");
    expect(input).toHaveValue("Keep this draft");
    expect(screen.getByRole("button", { name: "Retry sending" })).toBeEnabled();
    expect(screen.queryByText("Message sent.")).not.toBeInTheDocument();
  });
});
