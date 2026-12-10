// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { OperationActionStatus } from "../../api/operations";
import { OperationStatusBadge } from "./OperationResultView";

afterEach(cleanup);

describe("OperationStatusBadge", () => {
  it("uses truthful labels for every durable action state", () => {
    const states: OperationActionStatus[] = [
      "pending",
      "running",
      "ready",
      "requires_ui",
      "completed",
      "accepted",
      "pending_approval",
      "failed",
      "denied",
      "cancelled",
      "conflict",
      "unknown",
      "expired",
    ];
    render(<div>{states.map((status) => <OperationStatusBadge key={status} status={status} />)}</div>);

    expect(screen.getByText("pending")).toBeTruthy();
    expect(screen.getByText("running")).toBeTruthy();
    expect(screen.getByText("browser delivery required")).toBeTruthy();
    expect(screen.getByText("success")).toBeTruthy();
    expect(screen.getByText("accepted")).toBeTruthy();
    expect(screen.getByText("pending approval")).toBeTruthy();
    expect(screen.getByText("failure")).toBeTruthy();
    expect(screen.getByText("cancelled")).toBeTruthy();
    expect(screen.getByText("conflict")).toBeTruthy();
    expect(screen.getByText("expired")).toBeTruthy();
  });
});
