// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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

  it("exposes incomplete Forcepoint coverage, resolved windows, continuation, and snapshot expiry", () => {
    const result: OperationResult = {
      status: "completed",
      operation_id: "mcp.forcepoint_incidents",
      data: {
        result: {
          kind: "icuhub.forcepoint.incident_investigation.v1",
          coverage: {
            complete: false, reason: "incident.limit_reached", vendor_calls: 1,
            vendor_returned: 100, records: 100, unplaceable_records: 0, invalid_records: 0,
            time_field: "incident_time", manager_timezone: "UTC", derived_by: "icuhub",
          },
          query_plan: {
            effective_start: "2026-12-01T00:00:00Z", effective_end: "2026-12-30T00:00:00Z",
            timezone: "UTC", manager_timezone: "UTC", vendor_window: { start_date: "2026-12-01", end_date: "2026-12-30" },
          },
          snapshot_id: "snapshot-1",
          expires_at: "2026-12-30T13:00:00Z",
          page: { offset: 0, limit: 100, total: 120, next_offset: 100 },
          continuation: { offset: 100 },
        },
      },
      completeness: {
        complete: false, reason: "incident.limit_reached", truncated: true,
        sha256: "a".repeat(64), artifacts: [], continuation: { offset: 100 },
      },
      error: null,
      proposal: null,
    };
    render(<OperationResultView result={result} />);

    expect(screen.getByText("incomplete")).toBeTruthy();
    expect(screen.getByText("truncated")).toBeTruthy();
    expect(screen.getByText("incomplete coverage")).toBeTruthy();
    expect(screen.getByText(/2026-12-01T00:00:00Z/)).toBeTruthy();
    expect(screen.getByText("snapshot-1")).toBeTruthy();
    expect(screen.getByText(/Page offset 0 · limit 100 · total 120 · next 100/)).toBeTruthy();
    expect(screen.getByText("Next-page continuation")).toBeTruthy();
    expect(screen.getByText("Snapshot expires 2026-12-30T13:00:00Z")).toBeTruthy();

    const queryDetails = screen.getByText("Full query plan").closest("details") as HTMLElement;
    fireEvent.click(within(queryDetails).getByText("Full query plan"));
    expect(within(queryDetails).getByText("Timezone")).toBeTruthy();
    expect(within(queryDetails).getByText("Vendor window")).toBeTruthy();
    expect(within(queryDetails).getByText("Start date")).toBeTruthy();
    expect(queryDetails.querySelector('time[datetime="2026-12-01"]')).not.toBeNull();

    const coverageDetails = screen.getByText("Full coverage metadata").closest("details") as HTMLElement;
    fireEvent.click(within(coverageDetails).getByText("Full coverage metadata"));
    expect(within(coverageDetails).getByText("Complete")).toBeTruthy();
    expect(within(coverageDetails).getByText("Vendor calls")).toBeTruthy();

    const pageDetails = screen.getByText("Full page metadata").closest("details") as HTMLElement;
    fireEvent.click(within(pageDetails).getByText("Full page metadata"));
    expect(within(pageDetails).getByText("Next offset")).toBeTruthy();
    expect(within(pageDetails).getByText("Total")).toBeTruthy();
  });
});
