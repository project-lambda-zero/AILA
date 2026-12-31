// @vitest-environment jsdom

import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ActionModals } from "./ActionModals";
import type { PageAction } from "./types";

const ACTION: PageAction = {
  label: "Rotate credential",
  method: "POST",
  endpoint: "/credentials/{id}/rotate",
  fields: [{ name: "reason", label: "Reason", type: "text" }],
};

const REVEAL_ACTION: PageAction = {
  label: "Create credential",
  method: "POST",
  endpoint: "/credentials",
  reveal: { title: "One-time credential", fields: ["token"], note: "Copy now" },
};

const API_KEY_REVEAL_ACTION: PageAction = {
  label: "mint key",
  method: "POST",
  endpoint: "/auth/keys",
  reveal: {
    title: "api key created",
    fields: ["raw_key", "key_prefix", "role", "label"],
  },
};

const API_KEY_PAYLOAD = {
  raw_key: "raw-secret",
  key_prefix: "aila_prefix",
  role: "reader",
  label: "Automation",
};

function Harness({
  pending = false,
  reveal = false,
  revealAction = REVEAL_ACTION,
  revealPayload = { token: "synthetic-token" },
}: {
  pending?: boolean;
  reveal?: boolean;
  revealAction?: PageAction;
  revealPayload?: unknown;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>{reveal ? "open reveal" : "open action"}</button>
      <ActionModals
        actionForm={!reveal && open ? { action: ACTION, row: null } : null}
        actionVals={{}}
        setActionVals={() => {}}
        actionErr={null}
        visibleFields={(action) => action.fields ?? []}
        onSubmit={() => {}}
        onCancel={() => setOpen(false)}
        actionPending={pending}
        reveal={reveal && open ? { action: revealAction, payload: revealPayload } : null}
        onRevealClose={() => setOpen(false)}
      />
    </>
  );
}

afterEach(cleanup);

describe("ActionModals focus management", () => {
  it("names the action dialog, traps Tab, isolates the background, and restores the invoker", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const opener = screen.getByRole("button", { name: "open action" });
    opener.focus();
    await user.click(opener);

    const dialog = screen.getByRole("dialog", { name: "Rotate credential" });
    const reason = screen.getByLabelText("Reason");
    const submit = screen.getByRole("button", { name: "Rotate credential" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    await waitFor(() => expect(document.activeElement).toBe(reason));
    expect(opener.closest("[inert], [data-base-ui-inert]")).not.toBeNull();

    submit.focus();
    await user.tab();
    await waitFor(() => expect(document.activeElement).toBe(reason));
    await user.tab({ shift: true });
    await waitFor(() => expect(document.activeElement).toBe(submit));

    fireEvent.keyDown(submit, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(opener.closest("[inert], [data-base-ui-inert]")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it("does not dismiss or offer contradictory cancellation while an action is pending", () => {
    render(<Harness pending />);
    fireEvent.click(screen.getByRole("button", { name: "open action" }));
    fireEvent.keyDown(screen.getByLabelText("Reason"), { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "Rotate credential" })).toBeTruthy();
    const cancel = screen.getByRole("button", { name: "cancel" }) as HTMLButtonElement;
    expect(cancel.disabled).toBe(true);
    expect(cancel.title).toContain("cannot be cancelled");
    fireEvent.click(cancel);
    expect(screen.getByRole("dialog", { name: "Rotate credential" })).toBeTruthy();
  });

  it("focuses the reveal close control and contains navigation in both directions", async () => {
    const user = userEvent.setup();
    render(<Harness reveal />);
    const opener = screen.getByRole("button", { name: "open reveal" });
    opener.focus();
    await user.click(opener);

    expect(screen.getByRole("dialog", { name: "One-time credential" })).toBeTruthy();
    const copy = screen.getByRole("button", { name: "copy token" });
    const done = screen.getByRole("button", { name: "done" });
    await waitFor(() => expect(document.activeElement).toBe(done));

    await user.tab();
    await waitFor(() => expect(document.activeElement).toBe(copy));
    await user.tab({ shift: true });
    await waitFor(() => expect(document.activeElement).toBe(done));

    fireEvent.keyDown(done, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it("shows copied only after the clipboard write succeeds", async () => {
    let resolveCopy!: () => void;
    const pendingCopy = new Promise<void>((resolve) => {
      resolveCopy = resolve;
    });
    const writeText = vi.fn(() => pendingCopy);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    render(<Harness reveal />);
    fireEvent.click(screen.getByRole("button", { name: "open reveal" }));
    const copy = screen.getByRole("button", { name: "copy token" });

    fireEvent.click(copy);
    expect(writeText).toHaveBeenCalledWith("synthetic-token");
    expect(copy.textContent).toBe("copy");

    resolveCopy();
    await waitFor(() => expect(copy.textContent).toBe("copied"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("tracks successful writes independently for every API key field", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    render(<Harness reveal revealAction={API_KEY_REVEAL_ACTION} revealPayload={API_KEY_PAYLOAD} />);
    fireEvent.click(screen.getByRole("button", { name: "open reveal" }));
    const rawKey = screen.getByRole("button", { name: "copy raw_key" });
    const prefix = screen.getByRole("button", { name: "copy key_prefix" });
    const role = screen.getByRole("button", { name: "copy role" });

    fireEvent.click(prefix);
    await waitFor(() => expect(prefix.textContent).toBe("copied"));
    expect(writeText).toHaveBeenLastCalledWith("aila_prefix");
    expect(rawKey.textContent).toBe("copy");
    expect(role.textContent).toBe("copy");

    fireEvent.click(role);
    await waitFor(() => expect(role.textContent).toBe("copied"));
    expect(writeText).toHaveBeenLastCalledWith("reader");
    expect(prefix.textContent).toBe("copied");
    expect(rawKey.textContent).toBe("copy");

    fireEvent.click(rawKey);
    await waitFor(() => expect(rawKey.textContent).toBe("copied"));
    expect(writeText).toHaveBeenLastCalledWith("raw-secret");
    expect(prefix.textContent).toBe("copied");
    expect(role.textContent).toBe("copied");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps a rejected API key field uncopied without clearing other fields' success", async () => {
    const writeText = vi.fn((value: string) =>
      value === "raw-secret" ? Promise.reject(new Error("permission denied")) : Promise.resolve(),
    );
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    render(<Harness reveal revealAction={API_KEY_REVEAL_ACTION} revealPayload={API_KEY_PAYLOAD} />);
    fireEvent.click(screen.getByRole("button", { name: "open reveal" }));
    const rawKey = screen.getByRole("button", { name: "copy raw_key" });
    const prefix = screen.getByRole("button", { name: "copy key_prefix" });
    const role = screen.getByRole("button", { name: "copy role" });

    fireEvent.click(prefix);
    await waitFor(() => expect(prefix.textContent).toBe("copied"));
    fireEvent.click(rawKey);
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toBe("Copy failed. Select and copy the value manually.");
    });

    expect(rawKey.textContent).toBe("copy");
    expect(prefix.textContent).toBe("copied");
    expect(role.textContent).toBe("copy");
    expect(rawKey.closest(".data-action-modal-reveal-entry")?.querySelector("[role='alert']")).not.toBeNull();
    expect(prefix.closest(".data-action-modal-reveal-entry")?.querySelector("[role='alert']")).toBeNull();
  });

  it("collects select fields through the stock option popup", async () => {
    const action: PageAction = {
      label: "Change priority",
      method: "POST",
      endpoint: "/records/{id}/priority",
      fields: [{
        name: "priority",
        label: "Priority",
        type: "select",
        options: [{ value: "high", label: "High" }, { value: "low", label: "Low" }],
      }],
    };
    const setActionVals = vi.fn();
    const user = userEvent.setup();
    render(
      <ActionModals
        actionForm={{ action, row: null }}
        actionVals={{}}
        setActionVals={setActionVals}
        actionErr={null}
        visibleFields={(candidate) => candidate.fields ?? []}
        onSubmit={vi.fn()}
        onCancel={vi.fn()}
        actionPending={false}
        reveal={null}
        onRevealClose={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("combobox", { name: "Priority" }));
    await user.click(await screen.findByRole("option", { name: "High" }));
    expect(setActionVals).toHaveBeenCalledWith({ priority: "high" });
  });
});
