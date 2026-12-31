// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import AuditSealsPage from "./AuditSealsPage";

const hash = "ab".repeat(64);
vi.mock("../../../api/admin", () => ({
  useAuditSeals: (runId: string) => ({
    data: runId ? { items: [{ id: "seal-1", timestamp: "2026-12-30T00:00:00Z", task_type: "reasoning", model_id: "model-1", seal_hash: hash, evidence_validation_pass: true, content_stored: false }], pages: 1, total: 1 } : undefined,
    isLoading: false, isFetching: false, error: null,
  }),
  fetchAuditSealExport: vi.fn(),
}));

afterEach(cleanup);

describe("AuditSealsPage seal hashes", () => {
  it("keeps the complete hash available with wrapping instead of truncation", () => {
    render(<AuditSealsPage windowId="seals" title="seals" section={null} onNavigate={() => undefined} onBack={() => undefined} onMinimize={() => undefined} />);
    fireEvent.change(screen.getByRole("textbox", { name: "run id" }), { target: { value: "run-1" } });
    fireEvent.click(screen.getByRole("button", { name: "list" }));
    const value = screen.getByText(hash);
    expect(value.textContent).toHaveLength(128);
    expect(value.className).toContain("break-all");
    expect(value.className).not.toContain("truncate");
  });
});
