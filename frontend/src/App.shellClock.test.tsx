import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import App from "./App";

const queryClients: QueryClient[] = [];

function renderApp() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClients.push(client);
  return render(<QueryClientProvider client={client}><App /></QueryClientProvider>);
}

const renders = vi.hoisted(() => ({ chat: 0, page: 0 }));
vi.mock("./api/auth", () => {
  const state = { status: "authed", user: { id: "user-1", username: "operator", role: "operator", team_id: "team-1" } };
  return { useAuth: Object.assign(<T,>(selector: (current: typeof state) => T): T => selector(state), { subscribe: () => () => {} }) };
});
vi.mock("./api/admin", () => ({ useTeamScope: () => ({ query: { isPending: false, isError: false }, teams: [{ id: "team-1", name: "Team One" }], teamId: "team-1", isPlatformAdmin: false, canSwitchTeam: false, ready: true, generation: 0 }) }));
vi.mock("./api/onboarding", () => ({ usePlatformSchema: () => ({ data: { onboardingCompleted: true } }) }));
vi.mock("./api/cost", () => ({
  useCostRoi: () => ({ data: { run_count: 0, roi_percentage: 0, llm_cost_usd: 0 } }),
}));
vi.mock("./api/liveEvents", () => ({ LiveEventsProvider: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock("./console/workstreams/WorkstreamChat", () => ({
  default: () => {
    renders.chat += 1;
    return <div>chat fixture</div>;
  },
}));
vi.mock("./console/pages/registry", () => ({
  resolvePage: (key: string) => key === "platform:docs" ? {
    render: () => {
      renders.page += 1;
      return <div data-testid="page-fixture">page fixture</div>;
    },
  } : null,
}));
vi.mock("./console/IntakeWizard", () => ({ default: () => null }));
vi.mock("./console/LeftRail", () => ({ default: () => <div>left rail fixture</div> }));
vi.mock("./console/Login", () => ({ default: () => <div>login fixture</div> }));
vi.mock("./console/widgets/WidgetHost", () => ({ default: () => null }));
vi.mock("./console/NotificationsCenter", () => ({ default: () => null }));
vi.mock("./console/SettingsOverlay", () => ({ default: () => null }));
vi.mock("./console/toast", () => ({ ToastViewport: () => null, clearToasts: () => {} }));
vi.mock("./console/CommandPalette", () => ({ default: () => null }));
vi.mock("./console/wizards", () => ({ resolveWizard: () => null }));

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: { total: 0, items: [] } }), {
    headers: { "content-type": "application/json" },
  })));
  window.history.replaceState(null, "", "/");
  renders.chat = 0;
  renders.page = 0;
  vi.stubGlobal("matchMedia", vi.fn((media: string) => ({
    media, matches: false, onchange: null,
    addListener: () => undefined, removeListener: () => undefined,
    addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false,
  })));
});
afterEach(() => {
  cleanup();
  for (const client of queryClients.splice(0)) client.clear();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("App native reference shell", () => {
  it("renders reference chrome and workspace metadata without a clock or monogram", async () => {
    renderApp();
    expect(await screen.findByText("chat fixture")).toBeTruthy();
    expect(screen.getByText("AILA")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Search" })).toHaveProperty("textContent", "SEARCH");
    expect(screen.getByText("WORKSPACE")).toBeTruthy();
    expect(screen.getByText("aila.sh")).toBeTruthy();
    expect(document.querySelector(".shell-clock")).toBeNull();
    expect(document.querySelector(".shell-brand img")).toBeNull();
    expect(screen.getByRole("button", { name: "docs" })).toBeTruthy();
  });

  it("keeps docs functional through the real navigation drawer", async () => {
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "docs" }));
    expect(await screen.findByTestId("page-fixture")).toBeTruthy();
    expect(renders.page).toBeGreaterThan(0);
    expect(screen.getByText("aila.sh")).toBeTruthy();
  });
});
