import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { Investigation } from "../../api/types";
import TargetInvestigations from "./TargetInvestigations";

function response(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

describe("Target investigations", () => {
  it("keeps a concise X-Ray action name and a plain visible action", async () => {
    const investigation = {
      id: "inv-1",
      title: "Parser investigation",
      kind: "n_day",
      status: "running",
      branch_count: 3,
    } as unknown as Investigation;
    vi.stubGlobal("fetch", vi.fn(async () => response({ data: [investigation] })));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onOpenXray = vi.fn();
    const user = userEvent.setup();

    render(
      <QueryClientProvider client={client}>
        <TargetInvestigations targetId="target-1" endpoint="/vr/investigations" onOpenXray={onOpenXray} />
      </QueryClientProvider>,
    );

    const action = await screen.findByRole("button", { name: "Open X-Ray for Parser investigation" });
    expect(action).toHaveTextContent("Open X-Ray");
    expect(action).not.toHaveTextContent("→");
    await user.click(action);
    expect(onOpenXray).toHaveBeenCalledWith(investigation);
  });
});
