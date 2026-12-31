import type { ReactNode } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import App from "./App";
import type { LeftRailProps } from "./console/contract";
import { shortCaseId } from "./console/ids";

const queryClients: QueryClient[] = [];

function renderApp() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClients.push(client);
  return render(<QueryClientProvider client={client}><App /></QueryClientProvider>);
}

vi.mock("./api/auth", () => ({
  useAuth: Object.assign(
    (selector: (state: { status: string; user: { id: string; username: string; role: string; team_id: null } }) => unknown) => selector({
      status: "authed",
      user: { id: "user-1", username: "operator", role: "admin", team_id: null },
    }),
    { subscribe: () => () => {} },
  ),
}));
vi.mock("./api/admin", () => ({
  useTeamScope: () => ({
    query: { isPending: false, isError: false },
    teams: [],
    teamId: null,
    isPlatformAdmin: true,
    canSwitchTeam: true,
    ready: true,
    generation: 0,
  }),
}));
vi.mock("./api/cost", () => ({
  useCostRoi: () => ({ data: { run_count: 2, roi_percentage: 125.4, llm_cost_usd: 12.34 } }),
}));
vi.mock("./api/liveEvents", () => ({
  LiveEventsProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("./api/onboarding", () => ({
  usePlatformSchema: () => ({ data: { onboardingCompleted: true } }),
}));
vi.mock("./api/sessions", () => ({
  useSessions: () => ({ data: { total: 0, items: [] }, isLoading: false, isError: false, refetch: vi.fn() }),
}));
vi.mock("./console/LeftRail", () => ({
  default: ({ onBind }: LeftRailProps) => (
    <button type="button" onClick={() => onBind({ id: "12345678-1234-1234-1234-123456789abc", title: "Parser review" })}>
      Open bound investigation
    </button>
  ),
}));
vi.mock("./console/workstreams/WorkstreamChat", () => ({ default: () => <div>Chat surface</div> }));
vi.mock("./console/SettingsOverlay", () => ({ default: () => null }));
vi.mock("./console/NotificationsCenter", () => ({ default: () => null }));
vi.mock("./console/CommandPalette", () => ({ default: () => null }));
vi.mock("./console/IntakeWizard", () => ({ default: () => null }));
vi.mock("./console/toast", () => ({ ToastViewport: () => null, clearToasts: () => {} }));
vi.mock("./console/widgets/WidgetHost", () => ({ default: () => null }));
vi.mock("./console/wizards", () => ({ resolveWizard: () => undefined }));
vi.mock("./console/pages/registry", () => ({
  resolvePage: () => ({
    render: ({ title }: { title?: string }) => <section aria-label={title}>X-Ray content</section>,
  }),
}));

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, "", "/");
  vi.stubGlobal("matchMedia", vi.fn(() => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })));
});

afterEach(() => {
  for (const client of queryClients.splice(0)) client.clear();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});

describe("App shell metadata", () => {
  it("keeps ROI values structured and X-Ray titles naturally punctuated", async () => {
    const user = userEvent.setup();
    renderApp();

    const roi = screen.getByText("ROI").parentElement;
    expect(roi).toHaveTextContent("ROI+125%2 runs$12.34");
    expect(roi).not.toHaveTextContent("·");

    await user.click(screen.getByRole("button", { name: "Open bound investigation" }));
    const id = "12345678-1234-1234-1234-123456789abc";
    const xray = screen.getByRole("region", { name: `vr: ${shortCaseId("vr", id)} x-ray` });
    expect(xray).toHaveTextContent("X-Ray content");
    expect(xray).not.toHaveTextContent("·");
  });
});
