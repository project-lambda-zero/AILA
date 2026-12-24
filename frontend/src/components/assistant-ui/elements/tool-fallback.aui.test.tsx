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
          args={{}}
          argsText="{}"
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
    expect(screen.queryByRole("button", { name: "Deny" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    expect(respondToApproval).toHaveBeenCalledWith({
      optionId: "continue",
      approved: true,
    });
    expect(addResult).not.toHaveBeenCalled();
  });
});
