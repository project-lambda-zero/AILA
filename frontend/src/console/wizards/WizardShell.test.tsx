// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FieldHelp, WizardShell } from "./WizardShell";
import type { WizardStepDef } from "./types";

const STEPS: WizardStepDef[] = [
  { id: "source", title: "choose source", purpose: "Select the source." },
  { id: "schedule", title: "set schedule", purpose: "Choose when to run." },
  { id: "review", title: "review", purpose: "Confirm and submit." },
];

const noop = (): void => undefined;

afterEach(() => cleanup());

describe("WizardShell", () => {
  it("exposes the active named step through the stock progressbar", () => {
    const onNext = vi.fn();
    const { rerender } = render(
      <WizardShell steps={STEPS} current={0} issues={[]} onBack={noop} onNext={onNext} onFinish={noop}>
        <span>source body</span>
      </WizardShell>,
    );

    const progress = screen.getByRole("progressbar", { name: "wizard progress" });
    expect(progress.getAttribute("aria-valuemin")).toBe("1");
    expect(progress.getAttribute("aria-valuemax")).toBe("3");
    expect(progress.getAttribute("aria-valuenow")).toBe("1");
    expect(progress.getAttribute("aria-valuetext")).toBe("Step 1 of 3: choose source");
    expect(screen.queryByRole("button", { name: "back" })).toBeNull();

    rerender(
      <WizardShell steps={STEPS} current={1} issues={[]} onBack={noop} onNext={onNext} onFinish={noop}>
        <span>schedule body</span>
      </WizardShell>,
    );
    expect(screen.getByText("step 2 of 3 · set schedule")).toBeTruthy();
    expect(screen.getByRole("progressbar", { name: "wizard progress" }).getAttribute("aria-valuenow")).toBe("2");
    fireEvent.click(screen.getByRole("button", { name: "next" }));
    expect(onNext).toHaveBeenCalledOnce();
  });

  it("keeps validation issues visible and the advance control disabled", () => {
    const onNext = vi.fn();
    render(
      <WizardShell
        steps={STEPS}
        current={0}
        issues={[{ label: "source", reason: "required" }, { label: "workspace", reason: "pick one" }]}
        onBack={noop}
        onNext={onNext}
        onFinish={noop}
      >
        <span>source body</span>
      </WizardShell>,
    );

    const next = screen.getByRole("button", { name: "next" }) as HTMLButtonElement;
    expect(next.disabled).toBe(true);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("2 fields need attention");
    expect(alert.textContent).toContain("source — required");
    expect(alert.textContent).toContain("workspace — pick one");
    fireEvent.click(next);
    expect(onNext).not.toHaveBeenCalled();
  });

  it("locks back, finish, and retry while submission is pending", () => {
    const onBack = vi.fn();
    const onFinish = vi.fn();
    const onRetry = vi.fn();
    render(
      <WizardShell
        steps={STEPS}
        current={2}
        issues={[]}
        onBack={onBack}
        onNext={noop}
        onFinish={onFinish}
        busy
        error="server unavailable"
        onRetry={onRetry}
      >
        <span>review body</span>
      </WizardShell>,
    );

    const back = screen.getByRole("button", { name: "back" }) as HTMLButtonElement;
    const finish = screen.getByRole("button", { name: "working…" }) as HTMLButtonElement;
    const retry = screen.getByRole("button", { name: "retry" }) as HTMLButtonElement;
    expect(back.disabled).toBe(true);
    expect(finish.disabled).toBe(true);
    expect(retry.disabled).toBe(true);
    fireEvent.click(back);
    fireEvent.click(finish);
    fireEvent.click(retry);
    expect(onBack).not.toHaveBeenCalled();
    expect(onFinish).not.toHaveBeenCalled();
    expect(onRetry).not.toHaveBeenCalled();
  });

  it("offers cancellation on the first step and locks it during pending work", () => {
    const onCancel = vi.fn();
    const { rerender } = render(
      <WizardShell steps={STEPS} current={0} issues={[]} onBack={noop} onNext={noop} onFinish={noop} onCancel={onCancel}>
        <span>source body</span>
      </WizardShell>,
    );
    const cancel = screen.getByRole("button", { name: "cancel" }) as HTMLButtonElement;
    expect(cancel.disabled).toBe(false);
    fireEvent.click(cancel);
    expect(onCancel).toHaveBeenCalledOnce();

    rerender(
      <WizardShell steps={STEPS} current={0} issues={[]} onBack={noop} onNext={noop} onFinish={noop} onCancel={onCancel} busy>
        <span>source body</span>
      </WizardShell>,
    );
    expect((screen.getByRole("button", { name: "cancel" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("opens field help as a named dialog and closes it with Escape", async () => {
    render(
      <WizardShell steps={STEPS} current={0} issues={[]} onBack={noop} onNext={noop} onFinish={noop}>
        <FieldHelp text="The source must be registered before launch." />
      </WizardShell>,
    );

    const trigger = screen.getByRole("button", { name: "field help" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog", { name: "field help" });
    expect(dialog.textContent).toContain("The source must be registered before launch.");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");

    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "field help" })).toBeNull());
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});
