import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useAuth } from "../../api/auth";
import OnboardingWizard from "./OnboardingWizard";

afterEach(() => {
  cleanup();
  useAuth.setState({ token: null, user: null, status: "anon", reason: null, logoutStatus: null, error: null, busy: false });
});

describe("OnboardingWizard administrator language", () => {
  it("explains the platform administrator and team-scope requirement", () => {
    useAuth.setState({
      token: null,
      user: { id: "admin-1", role: "admin", team_id: "team-1" },
      status: "anon",
      reason: null,
      logoutStatus: null,
      error: null,
      busy: false,
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={client}>
        <OnboardingWizard
          windowId="onboarding"
          title="Platform onboarding"
          onBack={vi.fn()}
          onMinimize={vi.fn()}
          onOpenPage={vi.fn()}
        />
      </QueryClientProvider>,
    );

    expect(screen.getByText("Platform onboarding requires a platform administrator without team scope.")).toBeTruthy();
    expect(screen.queryByText(/god-tier/i)).toBeNull();
    client.clear();
  });
});
