// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Branch, Hypothesis, LedgerRow, McpCall } from "../../../api/types";
import { HypothesisDrawerList } from "./hypotheses";
import { OraclePanel } from "./vr/OraclePanel";
import { OracleView } from "./vr/OracleView";

const HYPOTHESIS: Hypothesis = {
  id: "h-1",
  claim: "The parser trusts an unchecked length",
  state: "live",
};

const REQUEST: LedgerRow = {
  id: 7,
  kind: "request",
  intent: "activate_phase",
  author_branch_id: "branch-1",
  status: "open",
  target_capability: "source audit",
  objective_key: "parser-review",
  decision_target: null,
  decision_approved: null,
  text: "Review the parser boundary",
};

const BRANCHES: Branch[] = [
  { id: "branch-1", status: "active", persona_voice: "halvar" },
  { id: "branch-2", status: "active", persona_voice: "maddie" },
];

let queryClient: QueryClient;

beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

function renderWithClient(children: ReactNode): void {
  render(<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>);
}

function expectNativeFocusTarget(button: HTMLElement): void {
  expect(button.tagName).toBe("BUTTON");
  expect(button.getAttribute("type")).toBe("button");
  expect(button.classList.contains("xray-record-button")).toBe(true);
  expect(button.style.minHeight).toBe("");
  expect(button.style.outline).not.toBe("none");
  button.focus();
  expect(document.activeElement).toBe(button);
}

describe("X-Ray keyboard-operable record rows", () => {
  it("opens a drawer hypothesis from a native focused button with readable row text", () => {
    const onOpen = vi.fn();
    render(<HypothesisDrawerList hypList={[HYPOTHESIS]} onOpen={onOpen} />);

    const row = screen.getByRole("button", { name: /unchecked length/ });
    expectNativeFocusTarget(row);
    expect(screen.getByText(HYPOTHESIS.claim).style.fontSize).toBe("13px");
    expect(screen.getByText(HYPOTHESIS.id).style.fontSize).toBe("12px");
    expect(screen.getByText(HYPOTHESIS.state).style.fontSize).toBe("12px");

    fireEvent.click(row);
    expect(onOpen).toHaveBeenCalledWith(HYPOTHESIS);
  });

  it("opens Oracle request detail without nesting the voting controls in the row button", () => {
    const onDetail = vi.fn();
    renderWithClient(
      <OraclePanel
        pane={{ focused: false }}
        invId="inv-1"
        requestRows={[REQUEST]}
        decisionRows={[]}
        branchMap={new Map(BRANCHES.map((branch) => [branch.id, branch]))}
        onDetail={onDetail}
      />,
    );

    const row = screen.getByRole("button", { name: /req #7/ });
    expectNativeFocusTarget(row);
    expect(row.querySelector("button, input, select")).toBeNull();
    expect(screen.getByLabelText("approver branch")).toBeTruthy();
    expect(screen.getByText(REQUEST.text).style.fontSize).toBe("13px");
    expect(screen.getByText("req #7").style.fontSize).toBe("12px");

    fireEvent.click(row);
    expect(onDetail).toHaveBeenCalledWith({
      title: "req #7 · ACTIVATE PHASE",
      body: REQUEST.text,
    });
  });

  it("opens MCP call detail from a native focused button with readable values and metadata", () => {
    const setDetail = vi.fn();
    const call: McpCall = {
      id: "call-1",
      server_id: "audit_mcp",
      action: "read_function",
      status: "ready",
      latency_ms: 12,
      branch_id: "branch-1",
    };
    renderWithClient(
      <OracleView
        pv={() => ({ focused: false })}
        invId="inv-1"
        requestRows={[]}
        decisionRows={[]}
        branchMap={new Map(BRANCHES.map((branch) => [branch.id, branch]))}
        dispatchState={undefined}
        nodeState={() => "done"}
        mcpData={[call]}
        toolCalls={[]}
        detail={null}
        setDetail={setDetail}
      />,
    );

    const row = screen.getByRole("button", { name: /read_function/ });
    expectNativeFocusTarget(row);
    expect(screen.getByText("read_function").style.fontSize).toBe("13px");
    expect(screen.getByText("ok").style.fontSize).toBe("12px");
    expect(screen.getByText("12ms").style.fontSize).toBe("12px");

    fireEvent.click(row);
    expect(setDetail).toHaveBeenCalledWith(expect.objectContaining({ title: "read_function" }));
  });
});
