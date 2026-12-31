// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import NotificationsCenter from "./NotificationsCenter";

const hooks = vi.hoisted(() => ({
  unreadCount: 1,
  list: { data: [] as unknown[], isLoading: false, isError: false },
  markRead: vi.fn(),
  markAll: vi.fn(),
  markReadError: false,
  markAllError: false,
  deleteNotification: vi.fn(),
  deletePending: false,
  filters: [] as Array<{ isRead: boolean | null; enabled: boolean }>,
}));

vi.mock("../api/notifications", () => ({
  useUnreadNotifications: () => ({ data: { unread_count: hooks.unreadCount } }),
  useNotifications: (isRead: boolean | null, enabled: boolean) => {
    hooks.filters.push({ isRead, enabled });
    return hooks.list;
  },
  useMarkNotificationRead: () => ({
    mutate: hooks.markRead,
    isPending: false,
    isError: hooks.markReadError,
    variables: "notification-1",
    error: hooks.markReadError ? new Error("synthetic read failure") : null,
  }),
  useMarkAllNotificationsRead: () => ({
    mutate: hooks.markAll,
    isPending: false,
    isError: hooks.markAllError,
    error: hooks.markAllError ? new Error("synthetic mark-all failure") : null,
  }),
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
  hooks.markReadError = false;
  hooks.markAllError = false;
  hooks.filters = [];
  hooks.list = { data: [], isLoading: false, isError: false };
});

describe("NotificationsCenter dialog keyboard safety", () => {
  it("declares modal semantics, contains Tab in both directions, and restores the trigger on Escape", async () => {
    const user = userEvent.setup();
    hooks.list = { data: [criticalNotification], isLoading: false, isError: false };
    renderCenter();
    const trigger = screen.getByRole("button", { name: "notifications, 1 unread" });
    const outside = screen.getByRole("button", { name: "outside action" });
    fireEvent.click(trigger);

    const dialog = await screen.findByRole("dialog", { name: "notifications center" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    const close = screen.getByRole("button", { name: "close notifications" });
    await vi.waitFor(() => expect(document.activeElement).toBe(close));

    const first = screen.getByRole("button", { name: "mark all read" });
    const last = screen.getByRole("button", { name: "Delete notification: Budget exhausted" });
    last.focus();
    await user.tab();
    await vi.waitFor(() => expect(document.activeElement).toBe(first));

    await user.tab({ shift: true });
    await vi.waitFor(() => expect(document.activeElement).toBe(last));

    expect(outside.closest("[inert]")).not.toBeNull();

    fireEvent.keyDown(dialog, { key: "Escape" });
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("makes background branches inert only while open and preserves prior inert states on backdrop close", async () => {
    renderCenter();
    const outside = screen.getByRole("button", { name: "outside action" }) as HTMLButtonElement;
    const previouslyInert = screen.getByRole("button", { name: "previously inert" }) as HTMLButtonElement;
    previouslyInert.inert = true;
    const trigger = screen.getByRole("button", { name: "notifications, 1 unread" });

    expect(outside.closest("[inert]")).toBeNull();
    fireEvent.click(trigger);
    await screen.findByRole("dialog", { name: "notifications center" });
    expect(outside.closest("[inert]")).not.toBeNull();
    expect(previouslyInert.inert).toBe(true);

    const backdrop = document.querySelector<HTMLElement>('[data-slot="dialog-overlay"]');
    expect(backdrop).not.toBeNull();
    fireEvent.click(backdrop as HTMLElement);
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(outside.closest("[inert]")).toBeNull();
    expect(previouslyInert.inert).toBe(true);
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});

describe("NotificationsCenter filtering and status", () => {
  it("switches between unread and all query filters with selected tab state", async () => {
    renderCenter();
    fireEvent.click(screen.getByRole("button", { name: "notifications, 1 unread" }));
    await screen.findByRole("dialog", { name: "notifications center" });

    const unreadTab = screen.getByRole("tab", { name: "unread (1)" });
    const allTab = screen.getByRole("tab", { name: "all" });
    expect(unreadTab.getAttribute("aria-selected")).toBe("true");
    expect(hooks.filters.some((filter) => filter.isRead === false && filter.enabled)).toBe(true);

    fireEvent.click(allTab);
    expect(allTab.getAttribute("aria-selected")).toBe("true");
    expect(hooks.filters[hooks.filters.length - 1]).toEqual({ isRead: null, enabled: true });

    fireEvent.click(unreadTab);
    expect(unreadTab.getAttribute("aria-selected")).toBe("true");
    expect(hooks.filters[hooks.filters.length - 1]).toEqual({ isRead: false, enabled: true });
  });

  it("renders classification, translated metadata, and working read actions", async () => {
    hooks.list = { data: [criticalNotification], isLoading: false, isError: false };
    renderCenter();
    const trigger = screen.getByRole("button", { name: "notifications, 1 unread" });
    fireEvent.click(trigger);
    await screen.findByRole("dialog", { name: "notifications center" });

    expect(screen.getByText("critical")).toBeTruthy();
    expect(screen.getByText(criticalNotification.title)).toBeTruthy();
    expect(screen.getByText(criticalNotification.body)).toBeTruthy();
    expect(screen.getByText("vulnerability research")).toBeTruthy();
    expect(screen.queryByText("vr")).toBeNull();
    expect(screen.getByText("investigation-1")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "mark read" }));
    expect(hooks.markRead).toHaveBeenCalledWith("notification-1");
    fireEvent.click(screen.getByRole("button", { name: "mark all read" }));
    expect(hooks.markAll).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Delete notification: Budget exhausted" })).toBeTruthy();
  });

  it("reports failed read mutations, retries, and preserves keyboard focus", async () => {
    hooks.list = { data: [criticalNotification], isLoading: false, isError: false };
    const view = renderCenter();
    fireEvent.click(screen.getByRole("button", { name: "notifications, 1 unread" }));
    const markRead = await screen.findByRole("button", { name: "mark read" });
    markRead.focus();
    fireEvent.click(markRead);
    act(() => {
      hooks.markReadError = true;
      view.rerender(<CenterFixture />);
    });

    expect(screen.getByRole("alert").textContent).toContain("Could not mark the notification read");
    expect(document.activeElement).toBe(markRead);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(hooks.markRead).toHaveBeenCalledTimes(2);

    act(() => {
      hooks.markReadError = false;
      view.rerender(<CenterFixture />);
    });
    fireEvent.click(screen.getByRole("button", { name: "mark all read" }));
    act(() => {
      hooks.markAllError = true;
      view.rerender(<CenterFixture />);
    });
    expect(screen.getByRole("alert").textContent).toContain("Could not mark all notifications read");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(hooks.markAll).toHaveBeenCalledTimes(2);
  });

  it("announces loading without replacing the dialog", async () => {
    hooks.list = { data: [], isLoading: true, isError: false };
    renderCenter();
    fireEvent.click(screen.getByRole("button", { name: "notifications, 1 unread" }));

    const status = await screen.findByRole("status");
    expect(status.textContent).toBe("loading notifications...");
    expect(screen.getByRole("dialog", { name: "notifications center" })).toBeTruthy();
  });

  it("uses an assertive alert for load failures", async () => {
    hooks.list = { data: [], isLoading: false, isError: true };
    renderCenter();
    fireEvent.click(screen.getByRole("button", { name: "notifications, 1 unread" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("could not load notifications.");
  });

  it("uses the default informational classification when no specific kind applies", async () => {
    const info = { ...criticalNotification, id: "notification-info", title: "Platform update", category: "info" };
    hooks.list = { data: [info], isLoading: false, isError: false };
    renderCenter();
    fireEvent.click(screen.getByRole("button", { name: "notifications, 1 unread" }));

    expect(await screen.findByText("info")).toBeTruthy();
  });

  it("keeps read-row metadata and deletion available while removing mark-read", async () => {
    const read = { ...criticalNotification, title: "Already reviewed", is_read: true, read_at: "2026-11-29T10:05:00Z" };
    hooks.list = { data: [read], isLoading: false, isError: false };
    renderCenter();
    fireEvent.click(screen.getByRole("button", { name: "notifications, 1 unread" }));

    const row = await screen.findByRole("article", { name: read.title });
    expect(within(row).getByText(read.body)).toBeTruthy();
    expect(within(row).getByText("vulnerability research")).toBeTruthy();
    expect(within(row).queryByRole("button", { name: "mark read" })).toBeNull();
    expect(within(row).getByRole("button", { name: `Delete notification: ${read.title}` })).toBeTruthy();
  });
});

describe("NotificationsCenter destructive confirmation", () => {
  it("names the record, keeps deletion on hold, and restores focus on decline", async () => {
    hooks.list = { data: [criticalNotification], isLoading: false, isError: false };
    renderCenter();
    fireEvent.click(screen.getByRole("button", { name: "notifications, 1 unread" }));
    const deleteTrigger = await screen.findByRole("button", { name: "Delete notification: Budget exhausted" });
    deleteTrigger.focus();
    fireEvent.click(deleteTrigger);

    const confirmation = await screen.findByRole("alertdialog", { name: "Delete notification?" });
    expect(confirmation.getAttribute("aria-modal")).toBe("true");
    expect(confirmation.textContent).toContain("Budget exhausted");
    expect(confirmation.textContent).toContain("notification-1");
    expect(confirmation.textContent).toContain("The related source record is not deleted.");
    expect(confirmation.textContent).toContain("This cannot be undone.");
    expect(hooks.deleteNotification).not.toHaveBeenCalled();
    const keep = within(confirmation).getByRole("button", { name: "Keep notification" });
    await vi.waitFor(() => expect(document.activeElement).toBe(keep));
    expect(within(confirmation).getByRole("button", { name: "Delete notification" })).toBeTruthy();

    fireEvent.click(keep);
    await vi.waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(screen.getByRole("dialog", { name: "notifications center" })).toBeTruthy();
    expect(hooks.deleteNotification).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(document.activeElement).toBe(deleteTrigger));
  });

  it("executes only the confirmed notification and closes after success", async () => {
    hooks.list = { data: [criticalNotification], isLoading: false, isError: false };
    renderCenter();
    fireEvent.click(screen.getByRole("button", { name: "notifications, 1 unread" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete notification: Budget exhausted" }));
    const confirmation = await screen.findByRole("alertdialog", { name: "Delete notification?" });

    fireEvent.click(within(confirmation).getByRole("button", { name: "Delete notification" }));
    expect(hooks.deleteNotification).toHaveBeenCalledWith("notification-1", {
      onSuccess: expect.any(Function),
      onError: expect.any(Function),
    });
    const options = hooks.deleteNotification.mock.calls[0]![1] as { onSuccess: () => void };
    act(() => options.onSuccess());
    await vi.waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(screen.getByRole("dialog", { name: "notifications center" })).toBeTruthy();
  });

  it("keeps the record and reports a failed deletion truthfully", async () => {
    hooks.list = { data: [criticalNotification], isLoading: false, isError: false };
    renderCenter();
    fireEvent.click(screen.getByRole("button", { name: "notifications, 1 unread" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete notification: Budget exhausted" }));
    const confirmation = await screen.findByRole("alertdialog", { name: "Delete notification?" });
    fireEvent.click(within(confirmation).getByRole("button", { name: "Delete notification" }));
    const options = hooks.deleteNotification.mock.calls[0]![1] as { onError: () => void };

    act(() => options.onError());
    expect(screen.getByRole("alertdialog", { name: "Delete notification?" })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("Could not delete \"Budget exhausted\". The notification was not removed.");
  });

  it("dismisses an unconfirmed deletion from its backdrop without deleting", async () => {
    hooks.list = { data: [criticalNotification], isLoading: false, isError: false };
    renderCenter();
    fireEvent.click(screen.getByRole("button", { name: "notifications, 1 unread" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete notification: Budget exhausted" }));
    await screen.findByRole("alertdialog", { name: "Delete notification?" });

    const backdrop = document.querySelector<HTMLElement>('[data-slot="dialog-overlay"]');
    expect(backdrop).not.toBeNull();
    fireEvent.click(backdrop as HTMLElement);
    await vi.waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(screen.getByRole("dialog", { name: "notifications center" })).toBeTruthy();
    expect(hooks.deleteNotification).not.toHaveBeenCalled();
  });

  it("announces pending deletion and blocks Escape, backdrop, and repeat actions", async () => {
    hooks.list = { data: [criticalNotification], isLoading: false, isError: false };
    const view = renderCenter();
    fireEvent.click(screen.getByRole("button", { name: "notifications, 1 unread" }));
    const center = await screen.findByRole("dialog", { name: "notifications center" });
    fireEvent.click(await screen.findByRole("button", { name: "Delete notification: Budget exhausted" }));
    let confirmation = await screen.findByRole("alertdialog", { name: "Delete notification?" });
    fireEvent.click(within(confirmation).getByRole("button", { name: "Delete notification" }));
    hooks.deletePending = true;
    view.rerender(<CenterFixture />);
    confirmation = screen.getByRole("alertdialog", { name: "Delete notification?" });

    expect(confirmation.getAttribute("aria-busy")).toBe("true");
    expect(within(confirmation).getByRole("status").textContent).toBe("Deleting notification…");
    expect((within(confirmation).getByRole("button", { name: "Keep notification" }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(confirmation).getByRole("button", { name: "Deleting…" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(confirmation, { key: "Escape" });
    const backdrop = document.querySelector<HTMLElement>('[data-slot="dialog-overlay"]');
    fireEvent.click(backdrop as HTMLElement);
    fireEvent.click(within(confirmation).getByRole("button", { name: "Deleting…" }));
    expect(screen.getByRole("alertdialog", { name: "Delete notification?" })).toBeTruthy();
    expect(center.isConnected).toBe(true);
    expect(hooks.deleteNotification).toHaveBeenCalledTimes(1);
  });
});
