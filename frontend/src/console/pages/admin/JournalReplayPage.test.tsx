// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import JournalReplayPage from "./JournalReplayPage";

const { access, mutate, result } = vi.hoisted(() => ({
  access: { godTier: true },
  mutate: vi.fn(),
  result: {
    scanned: 2,
    replayed: 1,
    failed: 1,
    entries: [
      {
        deadletter_id: "dead-1",
        chain_id: "chain-alpha",
        team_id: "team-1",
        replayed: true,
        journal_id: "journal-9",
        seq: 42,
        error: null,
      },
      {
        deadletter_id: "dead-2",
        chain_id: "chain-beta",
        team_id: null,
        replayed: false,
        journal_id: null,
        seq: null,
        error: "IntegrityError: chain head changed",
      },
    ],
  },
}));

vi.mock("../../../api/admin", () => ({
  useIsGodTierAdmin: () => access.godTier,
}));

vi.mock("../../../api/platformAdmin", () => ({
  useReplayJournalDeadletters: () => ({
    data: mutate.mock.calls.length > 0 ? result : undefined,
    isPending: false,
    error: null,
    mutate,
  }),
}));

beforeEach(() => {
  access.godTier = true;
  mutate.mockClear();
});
afterEach(cleanup);

function renderPage(): void {
  render(
    <JournalReplayPage
      windowId="admin-journal-replay"
      title="Journal replay"
      section={null}
      onNavigate={vi.fn()}
      onBack={vi.fn()}
      onMinimize={vi.fn()}
    />,
  );
}

describe("JournalReplayPage", () => {
  it("requires confirmation of the exact all-team bound and renders per-entry chain outcomes", async () => {
    renderPage();

    fireEvent.change(screen.getByLabelText("team scope"), { target: { value: "all" } });
    fireEvent.change(screen.getByLabelText("maximum entries (1–1000)"), { target: { value: "25" } });
    fireEvent.click(screen.getByRole("button", { name: "Review replay" }));

    expect(mutate).not.toHaveBeenCalled();
    expect(await screen.findByText(/at most 25 dead-letter entries for ALL TEAMS/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Confirm replay" }));

    expect(mutate).toHaveBeenCalledWith({ team_id: null, limit: 25 });
    expect(await screen.findByText("chain-alpha")).toBeTruthy();
    expect(screen.getByText("chain-beta")).toBeTruthy();
    expect(screen.getByText("journal-9")).toBeTruthy();
    expect(screen.getByText("42")).toBeTruthy();
    expect(screen.getByText("IntegrityError: chain head changed")).toBeTruthy();
    expect(screen.getAllByText("replayed").length).toBeGreaterThan(0);
    expect(screen.getAllByText("failed").length).toBeGreaterThan(0);
  });

  it("confirms a single-team finite batch instead of silently widening scope", async () => {
    renderPage();

    fireEvent.change(screen.getByLabelText("team id"), { target: { value: " team-7 " } });
    fireEvent.change(screen.getByLabelText("maximum entries (1–1000)"), { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: "Review replay" }));

    expect(await screen.findByText(/at most 1 dead-letter entry for team team-7/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Confirm replay" }));
    expect(mutate).toHaveBeenCalledWith({ team_id: "team-7", limit: 1 });
  });

  it("denies the control to team-scoped administrators", () => {
    access.godTier = false;
    renderPage();

    expect(screen.getByRole("alert").textContent).toContain("Platform administrator access is required");
    expect(screen.getByText("platform administrators only")).toBeTruthy();
    expect(screen.queryByText(/god-tier/i)).toBeNull();
    expect(screen.queryByRole("button", { name: "Review replay" })).toBeNull();
    expect(mutate).not.toHaveBeenCalled();
  });
});
