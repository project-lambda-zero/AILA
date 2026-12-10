import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Message } from "../../../api/types";
import { TurnList } from "./TurnRow";

const lazyMounts = vi.hoisted(() => ({ count: 0 }));

vi.mock("./LazyCode", () => ({
  LazyCodeBlock: () => {
    lazyMounts.count += 1;
    return null;
  },
}));

function textMessage(id: string, atTurn: number): Message {
  return {
    id,
    investigation_id: "synthetic-investigation",
    sender_kind: "agent",
    payload_kind: "text",
    payload: { text: `prose ${id}` },
    at_turn: atTurn,
  };
}

function toolCallMessage(id: string, atTurn: number): Message {
  return {
    id,
    investigation_id: "synthetic-investigation",
    sender_kind: "agent",
    payload_kind: "tool_call",
    payload: { reasoning: "inspect the parser", script_content: "print('synthetic')" },
    at_turn: atTurn,
  };
}

afterEach(() => {
  cleanup();
  lazyMounts.count = 0;
});

describe("TurnList", () => {
  it("does not re-render unchanged rows when the parent re-renders", () => {
    const groups = [[textMessage("a", 1)], [textMessage("b", 2)], [textMessage("c", 3)]];
    const resolvePersona = vi.fn(() => ({ name: "AGENT", role: "agent", tone: "#000" }));
    const setOpenTurn = vi.fn();
    const props = { groups, openTurn: null, setOpenTurn, resolvePersona, showClock: false };

    const { rerender } = render(<TurnList {...props} />);
    const initialCalls = resolvePersona.mock.calls.length;
    expect(initialCalls).toBeGreaterThan(0);

    // Same group object references and same openTurn: memoized rows must skip rendering.
    rerender(<TurnList {...props} groups={[...groups]} />);
    expect(resolvePersona.mock.calls.length).toBe(initialCalls);
  });

  it("mounts the code block only for the open tool-call row", () => {
    const groups = [[toolCallMessage("tool", 1)], [textMessage("text", 2)]];
    const resolvePersona = vi.fn(() => ({ name: "AGENT", role: "agent", tone: "#000" }));
    const setOpenTurn = vi.fn();
    const base = { groups, setOpenTurn, resolvePersona, showClock: false };

    const { rerender } = render(<TurnList {...base} openTurn={null} />);
    expect(lazyMounts.count).toBe(0);

    rerender(<TurnList {...base} openTurn="tool" />);
    expect(lazyMounts.count).toBe(1);
  });

  it("supports keyboard disclosure without toggling nested header actions", async () => {
    const user = userEvent.setup();
    const setOpenTurn = vi.fn();
    const onAck = vi.fn();
    render(
      <TurnList
        groups={[[textMessage("a", 1)]]}
        openTurn={null}
        setOpenTurn={setOpenTurn}
        resolvePersona={() => ({ name: "AGENT", role: "agent", tone: "#000" })}
        showClock={false}
        headerAction={() => <button type="button" onClick={onAck}>ack</button>}
      />,
    );
    const disclosure = screen.getByRole("button", { name: /^Expand AGENT / });
    disclosure.focus();
    expect(document.activeElement).toBe(disclosure);
    expect(disclosure.classList.contains("xray-icon-button")).toBe(true);
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");

    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    expect(setOpenTurn).toHaveBeenCalledTimes(2);
    const update = setOpenTurn.mock.calls[0][0] as (current: string | null) => string | null;
    expect(update(null)).toBe("a");
    expect(update("a")).toBeNull();

    const ack = screen.getByRole("button", { name: "ack" });
    ack.focus();
    await user.keyboard("{Enter}");
    expect(onAck).toHaveBeenCalledTimes(1);
    expect(setOpenTurn).toHaveBeenCalledTimes(2);
  });
});
