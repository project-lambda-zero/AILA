// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { ToolFallback } from "./tool-fallback.aui";

const messages: ThreadMessageLike[] = [];

function Chat({ children }: { children: ReactNode }) {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages,
    convertMessage: (message) => message,
    onNew: async () => {},
    onRespondToToolApproval: vi.fn(async () => {}),
  });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      {children}
    </AssistantRuntimeProvider>
  );
}

afterEach(cleanup);

describe("ToolFallback questions", () => {
  it("answers through the approval contract without fabricating a tool result", () => {
    const respondToApproval = vi.fn(async () => {});
    const addResult = vi.fn();
    render(
      <Chat>
        <ToolFallback
          type="tool-call"
          toolCallId="call-1"
          toolName="ask_user"
          args={{ questions: [{ prompt: "Internal question payload" }] }}
          argsText='{"questions":[{"prompt":"Internal question payload"}]}'
          status={{ type: "requires-action", reason: "interrupt" }}
          approval={{
            id: "question-1",
            prompt: "Choose the next step",
            display: "select",
            options: [
              { id: "continue", label: "Continue", kind: "_answer" },
            ],
          }}
          addResult={addResult}
          resume={vi.fn()}
          respondToApproval={respondToApproval}
        />
      </Chat>,
    );

    expect(screen.getByText("Choose the next step")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Question needs your answer" })).toBeTruthy();
    expect(screen.queryByText("ask_user")).toBeNull();
    expect(screen.queryByText("Internal question payload")).toBeNull();
    expect(screen.queryByText("Questions")).toBeNull();
    expect(screen.queryByText("{}")).toBeNull();
    expect(screen.queryByRole("button", { name: "Deny" })).toBeNull();
    const send = screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    expect(respondToApproval).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Continue" }).getAttribute("aria-pressed")).toBe("true");
    expect(send.disabled).toBe(false);
    fireEvent.click(send);

    expect(respondToApproval).toHaveBeenCalledWith({
      optionId: "continue",
      approved: true,
    });
    expect(addResult).not.toHaveBeenCalled();
  });

  it("renders ordinary tool data as fields without raw JSON and preserves error text", () => {
    const errorText = "Provider failed\nTry the indexed lookup again";
    const { container } = render(
      <Chat>
        <ToolFallback
          type="tool-call"
          toolCallId="call-2"
          toolName="rea.lookup"
          args={{ symbol: "parse", options: { depth: 2 } }}
          argsText='{"symbol":"parse","options":{"depth":2}}'
          result={{ address: "0x40", candidates: ["one", "two"] }}
          isError
          status={{ type: "incomplete", reason: "error", error: errorText }}
          addResult={vi.fn()}
          resume={vi.fn()}
          respondToApproval={vi.fn(async () => {})}
        />
      </Chat>,
    );

    fireEvent.click(screen.getByRole("button", { name: /Failed: REA Lookup/ }));

    expect(screen.getByText("Symbol").parentElement?.textContent).toBe("Symbolparse");
    expect(screen.getByText("Options").parentElement?.textContent).toBe("Options1 field: Depth");
    expect(screen.getByText("Address").parentElement?.textContent).toBe("Address0x40");
    expect(screen.getByText("Candidates").parentElement?.textContent).toBe("Candidates2 items: one, two");
    expect(screen.getByText("Error:").parentElement?.textContent).toContain(errorText);
    expect(screen.queryByText(/"symbol"/)).toBeNull();
    expect(screen.queryByText(/"address"/)).toBeNull();
    expect(container.querySelector("pre")).toBeNull();
  });

  it("uses a friendly connector header and keeps internal arguments in advanced fields", () => {
    render(
      <Chat>
        <ToolFallback
          type="tool-call"
          toolCallId="call-connector"
          toolName="connector_status"
          args={{ connector: "internal-id", include_secrets: false }}
          argsText='{"connector":"internal-id","include_secrets":false}'
          result={{ status: "ready" }}
          status={{ type: "complete" }}
          addResult={vi.fn()}
          resume={vi.fn()}
          respondToApproval={vi.fn(async () => {})}
        />
      </Chat>,
    );

    const trigger = screen.getByRole("button", { name: "Connector status" });
    expect(screen.queryByText("connector_status")).toBeNull();
    expect(screen.queryByText("internal-id")).toBeNull();
    fireEvent.click(trigger);
    expect(screen.getByText("Connector").parentElement?.textContent).toBe("Connectorinternal-id");
    expect(screen.getByText("Include secrets").parentElement?.textContent).toBe("Include secretsfalse");
    expect(screen.queryByText(/"include_secrets"/)).toBeNull();
  });

  it("keeps a selected answer after a failed submission and retries it explicitly", async () => {
    const respondToApproval = vi.fn()
      .mockRejectedValueOnce(new Error("Network offline"))
      .mockResolvedValueOnce(undefined);
    render(
      <Chat>
        <ToolFallback
          type="tool-call"
          toolCallId="call-3"
          toolName="ask_user"
          args={{}}
          argsText="{}"
          status={{ type: "requires-action", reason: "interrupt" }}
          approval={{
            id: "question-3",
            prompt: "Choose a connector",
            display: "select",
            options: [{ id: "production", label: "Production", kind: "_answer" }],
          }}
          addResult={vi.fn()}
          resume={vi.fn()}
          respondToApproval={respondToApproval}
        />
      </Chat>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Production" }));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Network offline");
    expect(screen.getByRole("button", { name: "Production" }).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(respondToApproval).toHaveBeenCalledTimes(2);
    expect(respondToApproval).toHaveBeenLastCalledWith({ optionId: "production", approved: true });
  });

  it("requires non-whitespace freeform text before sending", () => {
    const respondToApproval = vi.fn(async () => {});
    render(
      <Chat>
        <ToolFallback
          type="tool-call"
          toolCallId="call-4"
          toolName="ask_user"
          args={{}}
          argsText="{}"
          status={{ type: "requires-action", reason: "interrupt" }}
          approval={{ id: "question-4", prompt: "What should change?", display: "text" }}
          addResult={vi.fn()}
          resume={vi.fn()}
          respondToApproval={respondToApproval}
        />
      </Chat>,
    );

    const send = screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.input(screen.getByRole("textbox", { name: "What should change?" }), { target: { value: "   " } });
    expect(send.disabled).toBe(true);
    fireEvent.input(screen.getByRole("textbox", { name: "What should change?" }), { target: { value: "Use the staging connector" } });
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    expect(respondToApproval).toHaveBeenCalledWith({ text: "Use the staging connector" });
  });

  it("retains unknown server provenance and exposes nested exact JSON only on demand", () => {
    const args = { nested: { records: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }], redacted: "[redacted]" } };
    const view = render(
      <Chat>
        <ToolFallback
          type="tool-call"
          toolCallId="call-custom"
          toolName="custom_server.deep.lookup"
          args={args}
          argsText={JSON.stringify(args)}
          result={{ error: null, values: [1, 2, 3, 4, 5] }}
          status={{ type: "complete" }}
          addResult={vi.fn()}
          resume={vi.fn()}
          respondToApproval={vi.fn(async () => {})}
        />
      </Chat>,
    );

    fireEvent.click(screen.getByRole("button", { name: /custom_server Deep\.lookup/ }));
    expect(screen.queryByText(/"records"/)).toBeNull();
    const disclosures = screen.getAllByText("Structured detail and exact JSON");
    fireEvent.click(disclosures[0]);
    fireEvent(disclosures[0].parentElement!, new Event("toggle"));
    expect(view.container.querySelector("pre")?.textContent).toContain('"id":5');
    expect(screen.getAllByText("[redacted]").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Copy arguments JSON" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Download JSON" })).toBeTruthy();
  });

  it.each([
    { kind: "allow-once", label: undefined, expected: "Allow once" },
    { kind: "allow-always", label: undefined, expected: "Always allow" },
    { kind: "delete", label: "Purge evidence", expected: "Purge evidence" },
  ] as const)("keeps the exact operation in $expected confirmation and Back never submits", async ({ kind, label, expected }) => {
    const respondToApproval = vi.fn(async () => {});
    render(
      <Chat>
        <ToolFallback
          type="tool-call"
          toolCallId={`call-${kind}`}
          toolName="rea.delete"
          args={{}}
          argsText="{}"
          status={{ type: "requires-action", reason: "interrupt" }}
          approval={{ id: `approval-${kind}`, prompt: "Review this operation", options: [{ id: kind, kind, ...(label ? { label } : {}), confirm: true }] }}
          addResult={vi.fn()}
          resume={vi.fn()}
          respondToApproval={respondToApproval}
        />
      </Chat>,
    );

    fireEvent.click(screen.getByRole("button", { name: expected }));
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(respondToApproval).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: expected }));
    fireEvent.click(screen.getByRole("button", { name: `${expected}: REA Delete` }));
    expect(respondToApproval).toHaveBeenCalledWith(
      kind === "delete" ? { optionId: kind, approved: true } : { optionId: kind },
    );
  });
});
