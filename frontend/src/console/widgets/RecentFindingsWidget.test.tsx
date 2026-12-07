// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import RecentFindingsWidget from "./RecentFindingsWidget";

const useQueryMock = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-query", () => ({ useQuery: useQueryMock }));

function mockQueries(states: Record<string, unknown>): void {
  useQueryMock
    .mockImplementationOnce(() => states.vulnerability)
    .mockImplementationOnce(() => states.vr)
    .mockImplementationOnce(() => states.malware);
}

function renderWidget(onOpenPage = vi.fn()) {
  render(<RecentFindingsWidget moduleId="vr" boundId={null} onOpenPage={onOpenPage} />);
  return onOpenPage;
}

beforeEach(() => useQueryMock.mockReset());
afterEach(() => cleanup());

describe("RecentFindingsWidget", () => {
  it("shows complete identifiers and human finding context without truncating titles", () => {
    mockQueries({
      vulnerability: {
        data: {
          items: [{
            id: 17,
            cve_id: "CVE-2026-123456",
            package: "openssl",
            version: "3.0.1",
            host: "build-node-01",
            severity: "high",
            created_at: "2026-12-03T10:15:00Z",
          }],
        },
        isError: false,
        isLoading: false,
      },
      vr: {
        data: [{
          id: "vr-internal-123456",
          cvss_score: 8.2,
          crash_type: "heap_buffer_overflow",
          reported_at: "2026-12-03T10:10:00Z",
        }],
        isError: false,
        isLoading: false,
      },
      malware: {
        data: [{
          id: "malware-internal-123456",
          kind: "credential_theft",
          confidence: "exact",
          created_at: "2026-12-03T10:05:00Z",
          updated_at: null,
        }],
        isError: false,
        isLoading: false,
      },
    });
    const onOpenPage = renderWidget();

    const cve = screen.getByText("CVE-2026-123456");
    expect(screen.getByText("openssl@3.0.1 · build-node-01")).toBeTruthy();
    expect(screen.getByText("heap buffer overflow")).toBeTruthy();
    expect(screen.getByText("credential theft")).toBeTruthy();
    expect(screen.queryByText(/vr-internal-123456/)).toBeNull();
    expect(screen.queryByText(/malware-internal-123456/)).toBeNull();
    expect(cve.style.whiteSpace).toBe("normal");
    expect(cve.style.overflowWrap).toBe("anywhere");
    expect(cve.style.textOverflow).toBe("");

    fireEvent.click(cve.closest("button")!);
    expect(onOpenPage).toHaveBeenCalledWith("vulnerability", "findings", "vulnerability · findings");
  });

  it("reports unavailable findings instead of claiming empty results when every source fails", () => {
    const failed = { data: undefined, isError: true, isLoading: false };
    mockQueries({ vulnerability: failed, vr: failed, malware: failed });
    renderWidget();

    expect(screen.getByText("findings unavailable")).toBeTruthy();
    expect(screen.getByText("load failed: vulnerability, vr, malware")).toBeTruthy();
    expect(screen.queryByText("no findings")).toBeNull();
  });
});
