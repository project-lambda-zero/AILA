// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { OperationActionStatus, OperationResult } from "../../api/operations";
import OperationResultView, { OperationStatusBadge } from "./OperationResultView";

afterEach(cleanup);

describe("OperationResultView", () => {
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

  it("keeps result handles and safe external artifact links accessible", () => {
    const result: OperationResult = {
      status: "completed",
      operation_id: "http.create_report",
      data: {
        task_id: "task-123",
        artifacts: [{
          artifact_id: "artifact-1",
          label: "report.pdf",
          url: "https://artifacts.example/report.pdf",
        }],
      },
      error: null,
      proposal: null,
    };
    render(<OperationResultView result={result} />);

    expect(screen.getByRole("region", { name: "Operation result" })).toBeTruthy();
    expect(screen.getByText("task-123")).toBeTruthy();
    const link = screen.getByRole("link", { name: "open artifact" }) as HTMLAnchorElement;
    expect(link.href).toBe("https://artifacts.example/report.pdf");
    expect(link.target).toBe("_blank");
    expect(link.rel).toContain("noreferrer");
  });
});
