// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import App from "./App";
import type { ModulePageProps } from "./console/contract";

vi.mock("./api/auth", () => {
  const state = {
    status: "authed",
    user: { id: "user-1", username: "operator", role: "operator", team_id: "team-1" },
  };
  return { useAuth: <T,>(selector: (current: typeof state) => T): T => selector(state) };
});
vi.mock("./api/cost", () => ({ useCostRoi: () => ({ data: undefined }) }));
vi.mock("./api/onboarding", () => ({ usePlatformSchema: () => ({ data: { onboardingCompleted: true } }) }));
vi.mock("./api/liveEvents", () => ({
  LiveEventsProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("./console/workstreams/WorkstreamChat", () => ({ default: () => <div>chat fixture</div> }));
vi.mock("./console/pages/registry", () => ({
  resolvePage: (key: string) => {
    if (key !== "platform:docs" && key !== "pentest:assessments") return null;
    return {
      title: key === "platform:docs" ? "docs" : "Agent Endpoint Test",
      render: (props: ModulePageProps) => (
        <div
          data-testid="page-fixture"
          data-registry-key={key}
          data-window-id={props.windowId}
          data-entity-id={props.investigationId ?? ""}
          data-focused={String(Boolean(props.isFocused))}
        >
          <span data-testid="page-section">{props.section ?? ""}</span>
          <button type="button" onClick={props.onMinimize}>minimize page</button>
          <button type="button" onClick={props.onBack}>close page</button>
          {key === "pentest:assessments" ? (
            <>
              <button
                type="button"
                onClick={() => props.onNavigate("assessments:results:run-42")}
              >
                select run
              </button>
              <button
                type="button"
                onClick={() => props.onNavigate("assessments:results:run-42:attempt-7")}
              >
                select attempt
              </button>
            </>
          ) : null}
        </div>
      ),
    };
  },
}));
vi.mock("./console/widgets/WidgetHost", () => ({ default: () => null }));
vi.mock("./console/IntakeWizard", () => ({ default: () => null }));
vi.mock("./console/LeftRail", () => ({
  default: ({ moduleId, onOpenPage }: {
    moduleId: string;
    onOpenPage: (module: string, section: string, label: string) => void;
  }) => (
    <>
      <span data-testid="rail-module">{moduleId}</span>
      <button type="button" onClick={() => onOpenPage("platform", "docs", "docs")}>open docs</button>
      <button
        type="button"
        onClick={() => onOpenPage("pentest", "assessments:target", "assessments")}
      >
        open assessments
      </button>
    </>
  ),
}));
vi.mock("./console/Login", () => ({ default: () => <div>login fixture</div> }));
vi.mock("./console/NotificationsCenter", () => ({ default: () => null }));
vi.mock("./console/SettingsOverlay", () => ({ default: () => null }));
vi.mock("./console/toast", () => ({ ToastViewport: () => null }));
vi.mock("./console/CommandPalette", () => ({ default: () => null }));
vi.mock("./console/wizards", () => ({ resolveWizard: () => null }));

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, "", "/");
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
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});

function expectSection(section: string): void {
  expect(screen.getByTestId("page-section").textContent).toBe(section);
}

function expectRouteless(): void {
  expect(window.location.search).toBe("");
  expect(screen.getByText("chat fixture")).toBeTruthy();
  expect(screen.queryByTestId("page-fixture")).toBeNull();
}

function openDrawer(): void {
  const button = screen.queryByRole("button", { name: "Open navigation" });
  if (button) fireEvent.click(button);
}

function pageFixture(registryKey: string): HTMLElement {
  const page = screen.getAllByTestId("page-fixture").find(
    (candidate) => candidate.getAttribute("data-registry-key") === registryKey,
  );
  if (!page) throw new Error(`Missing page ${registryKey}`);
  return page;
}

describe("console page browser history", () => {
  it("restores a registered initial route with stage, run, attempt, and entity", async () => {
    window.history.replaceState(
      null,
      "",
      "/?module=pentest&page=pentest%3Aassessments&section=assessments%3Aresults%3Arun-42%3Aattempt-7&entity=endpoint-9",
    );

    render(<App />);

    expectSection("assessments:results:run-42:attempt-7");
    expect(screen.getByTestId("page-fixture").getAttribute("data-entity-id")).toBe("endpoint-9");
    openDrawer();
    expect(screen.getByTestId("rail-module").textContent).toBe("pentest");
    expect(await screen.findByText("chat fixture")).toBeTruthy();
    expect(window.location.search).toContain("page=pentest%3Aassessments");
  });

  it("pushes section selections and browser back restores the attempt and selected run", async () => {
    window.history.replaceState(
      null,
      "",
      "/?module=pentest&page=pentest%3Aassessments&section=assessments%3Atarget",
    );
    render(<App />);
    const initialLength = window.history.length;
    const windowId = screen.getByTestId("page-fixture").getAttribute("data-window-id");

    fireEvent.click(screen.getByRole("button", { name: "select run" }));
    expectSection("assessments:results:run-42");
    expect(window.history.length).toBe(initialLength + 1);
    fireEvent.click(screen.getByRole("button", { name: "select attempt" }));
    expectSection("assessments:results:run-42:attempt-7");
    expect(window.history.length).toBe(initialLength + 2);
    fireEvent.click(screen.getByRole("button", { name: "select run" }));
    expectSection("assessments:results:run-42");
    expect(window.history.length).toBe(initialLength + 3);

    act(() => window.history.back());
    await waitFor(() => expectSection("assessments:results:run-42:attempt-7"));
    expect(window.location.search).toContain("attempt-7");
    expect(screen.getByTestId("page-fixture").getAttribute("data-window-id")).toBe(windowId);

    act(() => window.history.back());
    await waitFor(() => expectSection("assessments:results:run-42"));
    expect(window.location.search).not.toContain("attempt-7");
    expect(screen.getByTestId("page-fixture").getAttribute("data-window-id")).toBe(windowId);

    act(() => window.history.back());
    await waitFor(() => expectSection("assessments:target"));
    expect(window.location.search).not.toContain("run-42");
  });

  it("route-less back hides the active page and forward restores its existing window", async () => {
    render(<App />);
    openDrawer();
    fireEvent.click(screen.getByRole("button", { name: "open docs" }));
    expect(screen.getByTestId("page-fixture").getAttribute("data-registry-key")).toBe("platform:docs");
    const windowId = screen.getByTestId("page-fixture").getAttribute("data-window-id");

    act(() => window.history.back());
    await waitFor(expectRouteless);

    act(() => window.history.forward());
    await waitFor(() => expect(screen.queryByTestId("page-fixture")).not.toBeNull());
    expect(screen.getByTestId("page-fixture").getAttribute("data-window-id")).toBe(windowId);
    expect(window.location.search).toContain("page=platform%3Adocs");

    fireEvent.click(screen.getByRole("button", { name: "close page" }));
    expectRouteless();
    act(() => window.history.back());
    await waitFor(() => expect(screen.queryByTestId("page-fixture")).not.toBeNull());
    expect(screen.getByTestId("page-fixture").getAttribute("data-registry-key")).toBe("platform:docs");
    expect(screen.getByTestId("page-fixture").getAttribute("data-window-id")).not.toBe(windowId);
  });

  it("keeps minimizing, restoring, focusing, and closing routes canonical", () => {
    window.history.replaceState(null, "", "/?module=platform&page=platform%3Adocs&section=docs");
    render(<App />);
    const windowId = screen.getByTestId("page-fixture").getAttribute("data-window-id");

    fireEvent.click(screen.getByRole("button", { name: "minimize page" }));
    expectRouteless();
    fireEvent.click(screen.getByRole("button", { name: "restore platform · docs" }));
    expect(window.location.search).toContain("page=platform%3Adocs");
    expect(screen.getByTestId("page-fixture").getAttribute("data-window-id")).toBe(windowId);

    openDrawer();
    fireEvent.click(screen.getByRole("button", { name: "open assessments" }));
    expect(window.location.search).toContain("section=assessments%3Atarget");
    expect(pageFixture("pentest:assessments").getAttribute("data-focused")).toBe("true");
    fireEvent.keyDown(document.body, { key: "`", code: "Backquote", ctrlKey: true });
    expect(pageFixture("platform:docs").getAttribute("data-focused")).toBe("true");
    expect(pageFixture("pentest:assessments").getAttribute("data-focused")).toBe("false");
    expect(window.location.search).toContain("page=platform%3Adocs");

    fireEvent.click(within(pageFixture("platform:docs")).getByRole("button", { name: "close page" }));
    expect(window.location.search).toContain("page=pentest%3Aassessments");
    expect(pageFixture("pentest:assessments").getAttribute("data-focused")).toBe("true");
    fireEvent.click(within(pageFixture("pentest:assessments")).getByRole("button", { name: "close page" }));
    expectRouteless();
  });
});
