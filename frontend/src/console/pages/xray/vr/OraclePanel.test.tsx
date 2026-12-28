import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { LedgerRow } from "../../../../api/types";
import { OraclePanel } from "./OraclePanel";

describe("VR Oracle request records", () => {
  it("uses a concise accessible name without hiding the multiline request", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const request = {
      id: 17,
      kind: "request",
      intent: "release_gate",
      status: "ratified",
      text: "Review the first line.\nThen review the second line.",
    } as unknown as LedgerRow;

    render(
      <QueryClientProvider client={client}>
        <OraclePanel
          pane={{ focused: false }}
          invId="inv-1"
          requestRows={[request]}
          decisionRows={[]}
          branchMap={new Map()}
          onDetail={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const record = screen.getByRole("button", { name: "Open request 17: release gate, Ratified" });
    expect(record).toHaveTextContent("Review the first line. Then review the second line.");
    expect(record).not.toHaveAccessibleName(/Review the first line/);
  });
});
