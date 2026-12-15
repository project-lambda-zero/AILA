import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import App from "./App";
import type { ModulePageProps } from "./console/contract";

const renders = vi.hoisted(() => ({
  chat: 0,
  page: 0,
}));

vi.mock("./api/auth", () => {
  const state = {
    status: "authed",
    user: { id: "user-1", username: "operator", role: "operator", team_id: "team-1" },
  };

  return {
    useAuth: <T,>(selector: (current: typeof state) => T): T => selector(state),
  };
});

vi.mock("./api/cost", () => ({ useCostRoi: () => ({ data: undefined }) }));
vi.mock("./api/onboarding", () => ({ usePlatformSchema: () => ({ data: { onboardingCompleted: true } }) }));
vi.mock("./api/liveEvents", () => ({
  LiveEventsProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock("./console/workstreams/WorkstreamChat", () => ({
  default: () => {
    renders.chat += 1;
    return <div>chat fixture</div>;
  },
}));

vi.mock("./console/pages/registry", () => {
  function PageFixture(props: ModulePageProps) {
    renders.page += 1;
    return (
      <div data-testid="page-fixture">
        page fixture
        <button type="button" onClick={() => props.onNavigate("docs:recent")}>docs section</button>
      </div>
    );
  }

  return {
    resolvePage: (key: string) => (key === "platform:docs" ? { render: (props: ModulePageProps) => <PageFixture {...props} /> } : null),
  };
});

vi.mock("./console/widgets/WidgetHost", () => ({ default: () => null }));
vi.mock("./console/IntakeWizard", () => ({ default: () => null }));
vi.mock("./console/LeftRail", () => ({ default: () => <div>left rail fixture</div> }));
vi.mock("./console/Login", () => ({ default: () => <div>login fixture</div> }));
vi.mock("./console/NotificationsCenter", () => ({ default: () => null }));
vi.mock("./console/SettingsOverlay", () => ({ default: () => null }));
vi.mock("./console/toast", () => ({ ToastViewport: () => null }));
vi.mock("./console/CommandPalette", () => ({ default: () => null }));
vi.mock("./console/wizards", () => ({ resolveWizard: () => null }));

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, "", "/");
  renders.chat = 0;
  renders.page = 0;
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 0, 1, 10, 20, 30));
  vi.stubGlobal("matchMedia", vi.fn((media: string) => ({
    media,
    matches: false,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  })));
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("App shell clock rendering", () => {
  it("advances the clock without rerendering the workstream chat subtree", async () => {
    render(<App />);

    expect(screen.getByText("10:20:30")).toBeTruthy();
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText("chat fixture")).toBeTruthy();
    const chatBefore = renders.chat;

    act(() => {
      vi.advanceTimersByTime(1000);
    });

    expect(screen.getByText("10:20:31")).toBeTruthy();
    expect(renders.chat).toBe(chatBefore);

    // A real Console state change must still reach the fixture; otherwise a
    // broken render counter could make the clock assertion pass vacuously.
    fireEvent.click(screen.getByRole("button", { name: "New workstream" }));
    expect(renders.chat).toBeGreaterThan(chatBefore);
  });

  it("advances the clock without rerendering an open page window", () => {
    render(<App />);

    fireEvent.click(screen.getByRole("button", { name: "docs" }));
    expect(screen.getByTestId("page-fixture")).toBeTruthy();
    const pageBefore = renders.page;

    act(() => {
      vi.advanceTimersByTime(1000);
    });

    expect(screen.getByText("10:20:31")).toBeTruthy();
    expect(renders.page).toBe(pageBefore);

    // An in-place section update changes the existing pane without replacing
    // its identity, proving the counter still observes real Console updates.
    fireEvent.click(screen.getByRole("button", { name: "docs section" }));
    expect(renders.page).toBeGreaterThan(pageBefore);
  });
});
