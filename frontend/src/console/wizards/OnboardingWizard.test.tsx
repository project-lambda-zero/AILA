// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { OnboardingEntry, PlatformSchema } from "../../api/onboarding";
import OnboardingWizard from "./OnboardingWizard";

const mocks = vi.hoisted(() => ({
  user: null as { role: string; team_id: string | null } | null,
  enabled: null as boolean | null,
  mutate: vi.fn(),
  schema: {
    data: { onboardingCompleted: false, entries: [] } as PlatformSchema,
    isPending: false,
    isError: false,
    isSuccess: true,
    error: null,
    refetch: vi.fn(),
  },
}));

vi.mock("../../api/auth", () => ({
  useAuth: (selector: (state: { user: typeof mocks.user }) => unknown) => selector({ user: mocks.user }),
}));

vi.mock("../../api/onboarding", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  usePlatformSchema: (enabled: boolean) => {
    mocks.enabled = enabled;
    return mocks.schema;
  },
  useSetPlatformConfig: () => ({ mutate: mocks.mutate, isPending: false }),
}));

vi.mock("../../api/sandbox", () => ({
  useSandboxProbe: () => ({ mutate: vi.fn(), isPending: false, data: null }),
}));

function entry(key: string, overrides: Partial<OnboardingEntry> = {}): OnboardingEntry {
  return {
    key,
    category: "capability",
    valueType: "bool",
    defaultValue: "false",
    effectiveValue: "false",
    effectiveSource: "default",
    overriddenByEnv: false,
    envKey: `AILA_PLATFORM_${key.toUpperCase()}`,
    description: `${key} description`,
    prerequisite: null,
    readOnly: false,
    secret: false,
    isSet: true,
    choices: null,
    ...overrides,
  };
}

function renderWizard() {
  return render(
    <OnboardingWizard
      windowId="admin-onboarding"
      title="Onboarding"
      onBack={vi.fn()}
      onMinimize={vi.fn()}
      onOpenPage={vi.fn()}
    />,
  );
}

beforeEach(() => {
  mocks.user = { role: "admin", team_id: null };
  mocks.enabled = null;
  mocks.mutate.mockReset();
  mocks.schema.data = {
    onboardingCompleted: false,
    entries: [
      entry("vr_explorer_enabled", { effectiveValue: "true" }),
      entry("dynamic_execution_enabled", {
        category: "infra",
        prerequisite: { name: "Sandbox host", ok: false, detail: "No sandbox host is configured." },
      }),
      entry("otel_enabled", {
        prerequisite: { name: "OpenTelemetry endpoint", ok: true, detail: "The endpoint is configured." },
      }),
    ],
  };
});

afterEach(() => cleanup());

describe("OnboardingWizard access and review", () => {
  it("shows only an administrator access state to team-scoped administrators", () => {
    mocks.user = { role: "admin", team_id: "team-1" };
    renderWizard();

    expect(screen.getByText("Administrator access required")).toBeTruthy();
    expect(screen.getByText(/available only to platform administrators/)).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.queryByRole("button", { name: "next" })).toBeNull();
    expect(document.body.textContent).not.toContain("God-tier");
    expect(mocks.enabled).toBe(false);
  });

  it("uses human setting labels and reviews enabled features and prerequisite truthfully", () => {
    renderWizard();
    expect(screen.getByText("VR explorer")).toBeTruthy();

    for (let index = 0; index < 3; index += 1) {
      fireEvent.click(screen.getByRole("button", { name: "next" }));
    }

    const enabled = within(screen.getByRole("region", { name: "Enabled features" }));
    expect(enabled.getByText("VR explorer")).toBeTruthy();
    expect(enabled.queryByText("Dynamic execution")).toBeNull();
    expect(enabled.queryByText("OpenTelemetry tracing")).toBeNull();

    const prerequisites = within(screen.getByRole("region", { name: "Prerequisites" }));
    expect(prerequisites.getByText(/Dynamic execution: Sandbox host/)).toBeTruthy();
    expect(prerequisites.getByText("No sandbox host is configured.")).toBeTruthy();
    expect(prerequisites.getByText("needs attention")).toBeTruthy();
    expect(prerequisites.getByText(/OpenTelemetry tracing: OpenTelemetry endpoint/)).toBeTruthy();
    expect(prerequisites.getByText("ready")).toBeTruthy();
    expect(screen.getByText(/It does not change any feature settings/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "finish onboarding" }));
    expect(mocks.mutate).toHaveBeenCalledWith(
      { key: "onboarding_completed", value: "true", valueType: "bool" },
      expect.objectContaining({ onSuccess: expect.any(Function), onError: expect.any(Function) }),
    );
  });
});
