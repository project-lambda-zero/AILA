// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import NotificationsCenter from "./NotificationsCenter";

const hooks = vi.hoisted(() => ({
  unreadCount: 1,
  list: { data: [] as unknown[], isLoading: false, isError: false },
  markRead: vi.fn(),
  markAll: vi.fn(),
  deleteNotification: vi.fn(),
  deletePending: false,
}));

vi.mock("../api/notifications", () => ({
  useUnreadNotifications: () => ({ data: { unread_count: hooks.unreadCount } }),
  useNotifications: () => hooks.list,
  useMarkNotificationRead: () => ({ mutate: hooks.markRead }),
  useMarkAllNotificationsRead: () => ({ mutate: hooks.markAll, isPending: false }),
  useDeleteNotification: () => ({ mutate: hooks.deleteNotification, isPending: hooks.deletePending }),
}));

const criticalNotification = {
  id: "notification-1",
  user_id: "user-1",
  title: "Budget exhausted",
  body: "Investigation spending has reached its configured limit.",
  category: "critical",
  source_module: "vr",
  source_entity_id: "investigation-1",
  is_read: false,
  created_at: "2026-11-29T10:00:00Z",
  read_at: null,
};

function CenterFixture() {
  return (
    <>
      <button type="button">outside action</button>
      <button type="button">previously inert</button>
      <NotificationsCenter />
    </>
  );
}

function renderCenter() {
  return render(<CenterFixture />);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  hooks.unreadCount = 1;
  hooks.deletePending = false;
  hooks.list = { data: [], isLoading: false, isError: false };
});

describe("NotificationsCenter dialog keyboard safety", () => {
  it("declares modal semantics, contains Tab in both directions, and restores the trigger on Escape", () => {
    hooks.list = { data: [criticalNotification], isLoading: false, isError: false };
    renderCenter();
    const trigger = screen.getByRole("button", { name: "notifications, 1 unread" });
    const outside = screen.getByRole("button", { name: "outside action" });
    fireEvent.click(trigger);

    const dialog = screen.getByRole("dialog", { name: "notifications center" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    const close = screen.getByRole("button", { name: "close notifications" });
    expect(document.activeElement).toBe(close);

    const first = screen.getByRole("button", { name: "mark all read" });
    const last = screen.getByRole("button", { name: "Delete notification: Budget exhausted" });
    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(document.activeElement).toBe(first);

    fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);

    outside.focus();
    fireEvent.keyDown(outside, { key: "Tab" });
    expect(document.activeElement).toBe(first);

    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("makes background branches inert only while open and preserves prior inert states on backdrop close", () => {
    const { container } = renderCenter();
    const outside = screen.getByRole("button", { name: "outside action" }) as HTMLButtonElement;
    const previouslyInert = screen.getByRole("button", { name: "previously inert" }) as HTMLButtonElement;
    previouslyInert.inert = true;
    const trigger = screen.getByRole("button", { name: "notifications, 1 unread" });

    expect(outside.inert).toBe(false);
    fireEvent.click(trigger);
    expect(outside.inert).toBe(true);
    expect(previouslyInert.inert).toBe(true);

    const backdrop = container.querySelector('div[aria-hidden="true"]');
    expect(backdrop).not.toBeNull();
    fireEvent.click(backdrop as HTMLDivElement);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(outside.inert).toBe(false);
    expect(previouslyInert.inert).toBe(true);
    expect(document.activeElement).toBe(trigger);
  });
});

describe("NotificationsCenter status and sizing", () => {
  it("uses the error status tone and rubric text and target sizes", () => {
    hooks.list = { data: [criticalNotification], isLoading: false, isError: false };
    renderCenter();
    const trigger = screen.getByRole("button", { name: "notifications, 1 unread" });
    fireEvent.click(trigger);

    expect((screen.getByText("critical") as HTMLElement).style.color).toBe("var(--status-err-text)");
    expect((screen.getByText(criticalNotification.title) as HTMLElement).style.fontSize).toBe("13px");
    const body = screen.getByText(criticalNotification.body) as HTMLElement;
    expect(body.style.fontSize).toBe("13px");
    expect(body.style.lineHeight).toBe("1.4");
    expect((screen.getByText("vulnerability research") as HTMLElement).style.fontSize).toBe("12px");
    expect(screen.queryByText("vr")).toBeNull();
    expect(screen.getByText("investigation-1")).toBeTruthy();
    expect(trigger.style.minHeight).toBe("var(--control-h)");

    const dialog = screen.getByRole("dialog", { name: "notifications center" });
    for (const button of Array.from(dialog.querySelectorAll("button"))) {
      expect(button.style.minHeight).toBe("var(--control-h)");
      expect(Number.parseFloat(button.style.fontSize)).toBeGreaterThanOrEqual(13);
    }
    const deleteButton = screen.getByRole("button", { name: "Delete notification: Budget exhausted" }) as HTMLButtonElement;
    expect(deleteButton.style.minWidth).toBe("var(--control-h)");
    expect(deleteButton.classList.contains("button-danger")).toBe(true);
    expect((screen.getByRole("button", { name: "close notifications" }) as HTMLButtonElement).style.minWidth).toBe("var(--control-h)");
  });

  it("uses the error status tone for load failures", () => {
    hooks.list = { data: [], isLoading: false, isError: true };
    renderCenter();
    fireEvent.click(screen.getByRole("button", { name: "notifications, 1 unread" }));

    const message = screen.getByText("could not load notifications.") as HTMLElement;
    expect(message.style.color).toBe("var(--status-err-text)");
    expect(message.style.fontSize).toBe("13px");
  });

  it("uses informational status semantics for default notifications", () => {
    const info = { ...criticalNotification, id: "notification-info", title: "Platform update", category: "info" };
    hooks.list = { data: [info], isLoading: false, isError: false };
    renderCenter();
    fireEvent.click(screen.getByRole("button", { name: "notifications, 1 unread" }));

    expect((screen.getByText("info") as HTMLElement).style.color).toBe("var(--status-info-text)");
  });

  it("keeps read rows and their metadata fully opaque with subdued text tokens", () => {
    const read = { ...criticalNotification, title: "Already reviewed", is_read: true, read_at: "2026-11-29T10:05:00Z" };
    hooks.list = { data: [read], isLoading: false, isError: false };
    renderCenter();
    fireEvent.click(screen.getByRole("button", { name: "notifications, 1 unread" }));

    const title = screen.getByText(read.title) as HTMLElement;
    const row = title.closest(".notification-row") as HTMLElement;
    expect(row.style.opacity).toBe("");
    expect(title.style.color).toBe("var(--text-muted)");
    expect((screen.getByText(read.body) as HTMLElement).style.color).toBe("var(--text-muted)");
    expect((screen.getByText("vulnerability research") as HTMLElement).style.color).toBe("var(--text-faint)");
    expect((screen.getByRole("button", { name: `Delete notification: ${read.title}` }) as HTMLButtonElement).classList.contains("button-danger")).toBe(true);
  });
});

describe("NotificationsCenter destructive confirmation", () => {
  it("names the record, keeps deletion on hold, and restores focus on decline", () => {
    hooks.list = { data: [criticalNotification], isLoading: false, isError: false };
    renderCenter();
    fireEvent.click(screen.getByRole("button", { name: "notifications, 1 unread" }));
    const deleteTrigger = screen.getByRole("button", { name: "Delete notification: Budget exhausted" });
    deleteTrigger.focus();
    fireEvent.click(deleteTrigger);

    const confirmation = screen.getByRole("alertdialog", { name: "Delete notification?" });
    expect(confirmation.getAttribute("aria-modal")).toBe("true");
    expect(confirmation.textContent).toContain("Budget exhausted");
    expect(confirmation.textContent).toContain("notification-1");
    expect(confirmation.textContent).toContain("The related source record is not deleted.");
    expect(confirmation.textContent).toContain("This cannot be undone.");
    expect(hooks.deleteNotification).not.toHaveBeenCalled();
    const keep = within(confirmation).getByRole("button", { name: "Keep notification" });
    expect(document.activeElement).toBe(keep);
    expect(within(confirmation).getByRole("button", { name: "Delete notification" }).classList.contains("button-danger")).toBe(true);

    fireEvent.click(keep);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByRole("dialog", { name: "notifications center" })).toBeTruthy();
    expect(hooks.deleteNotification).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(deleteTrigger);
  });

  it("executes only the confirmed notification and closes after success", () => {
    hooks.list = { data: [criticalNotification], isLoading: false, isError: false };
    renderCenter();
    fireEvent.click(screen.getByRole("button", { name: "notifications, 1 unread" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete notification: Budget exhausted" }));
    const confirmation = screen.getByRole("alertdialog", { name: "Delete notification?" });

    fireEvent.click(within(confirmation).getByRole("button", { name: "Delete notification" }));
    expect(hooks.deleteNotification).toHaveBeenCalledWith("notification-1", {
      onSuccess: expect.any(Function),
      onError: expect.any(Function),
    });
    const options = hooks.deleteNotification.mock.calls[0]![1] as { onSuccess: () => void };
    act(() => options.onSuccess());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByRole("dialog", { name: "notifications center" })).toBeTruthy();
  });

  it("keeps the record and reports a failed deletion truthfully", () => {
    hooks.list = { data: [criticalNotification], isLoading: false, isError: false };
    renderCenter();
    fireEvent.click(screen.getByRole("button", { name: "notifications, 1 unread" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete notification: Budget exhausted" }));
    const confirmation = screen.getByRole("alertdialog", { name: "Delete notification?" });
    fireEvent.click(within(confirmation).getByRole("button", { name: "Delete notification" }));
    const options = hooks.deleteNotification.mock.calls[0]![1] as { onError: () => void };

    act(() => options.onError());
    expect(screen.getByRole("alertdialog", { name: "Delete notification?" })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("Could not delete \"Budget exhausted\". The notification was not removed.");
  });

  it("announces pending deletion and blocks Escape, backdrop, and repeat actions", () => {
    hooks.list = { data: [criticalNotification], isLoading: false, isError: false };
    const view = renderCenter();
    fireEvent.click(screen.getByRole("button", { name: "notifications, 1 unread" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete notification: Budget exhausted" }));
    let confirmation = screen.getByRole("alertdialog", { name: "Delete notification?" });
    fireEvent.click(within(confirmation).getByRole("button", { name: "Delete notification" }));
    hooks.deletePending = true;
    view.rerender(<CenterFixture />);
    confirmation = screen.getByRole("alertdialog", { name: "Delete notification?" });

    expect(confirmation.getAttribute("aria-busy")).toBe("true");
    expect(within(confirmation).getByRole("status").textContent).toBe("Deleting notification…");
    expect((within(confirmation).getByRole("button", { name: "Keep notification" }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(confirmation).getByRole("button", { name: "Deleting…" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(confirmation, { key: "Escape" });
    fireEvent.click(confirmation.parentElement as HTMLElement);
    expect(screen.getByRole("alertdialog", { name: "Delete notification?" })).toBeTruthy();
    expect(hooks.deleteNotification).toHaveBeenCalledTimes(1);
  });
});
