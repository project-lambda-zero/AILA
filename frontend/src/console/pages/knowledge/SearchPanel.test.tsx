import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SearchPanel } from "./SearchPanel";

vi.mock("../CodeBlock", () => ({
  default: ({ code }: { code: string }) => <pre><code>{code}</code></pre>,
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("SearchPanel", () => {
  it("preserves the search payload and names each measured retrieval score", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      data: [
        {
          id: "entry-42",
          namespace: "vr.operator_notes",
          content: "Validate the sandbox boundary before execution.",
          score: 0.87321,
          source_type: "operator_note",
          model_id: "embed-v3",
        },
      ],
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SearchPanel />
      </QueryClientProvider>,
    );

    await user.type(screen.getByLabelText("Query"), "sandbox boundary");
    await user.type(screen.getByLabelText("Namespace prefix (optional)"), "vr.");
    const topK = screen.getByLabelText("Top K");
    await user.click(topK);
    await user.keyboard("{Control>}a{/Control}7");
    await user.click(screen.getByRole("button", { name: "Search" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith(
      "http://localhost:8000/platform/knowledge/search",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ query: "sandbox boundary", top_k: 7, namespace_prefix: "vr." }),
      }),
    );

    const result = await screen.findByRole("article", { name: "vr.operator_notes" });
    const heading = within(result).getByRole("heading", { name: "vr.operator_notes" });
    const score = within(result).getByRole("status", { name: "Retrieval score: 0.873" });
    expect(score).toHaveTextContent("Retrieval score: 0.873");
    expect(score).toHaveAttribute("for", heading.id);
    expect(heading).toHaveAccessibleDescription("Retrieval score: 0.873");
    expect(within(result).getByText("Entry entry-42")).toBeInTheDocument();
  });
});
