import { useId, useRef, useState } from "react";
import type { CSSProperties } from "react";

import {
  useDeleteNotification,
  useMarkAllNotificationsRead,
  useMarkNotificationRead,
  useNotifications,
  useUnreadNotifications,
  type Notification,
} from "../api/notifications";
import { useModalFocus } from "./window/useModalFocus";

type Filter = "unread" | "all";

interface Kind {
  label: string;
  tone: string;
}

function classify(notification: Notification): Kind {
  if (notification.source_entity_id?.startsWith("pricing_missing:")) {
    return { label: "Config", tone: "var(--status-info)" };
  }
  const category = notification.category.toLowerCase();
  if (category === "warning") return { label: "Budget", tone: "var(--status-warn)" };
  if (category === "error" || category === "critical") return { label: category, tone: "var(--accent)" };
  if (category === "success") return { label: category, tone: "var(--status-ok)" };
  return { label: category || "Info", tone: "var(--status-signal)" };
}

function relAge(iso: string): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return iso;
  const seconds = Math.max(0, Math.round((Date.now() - time) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d`;
  return new Date(time).toLocaleDateString();
}

function CenterMessage({ text, error = false }: { text: string; error?: boolean }) {
  return <p className="notifications-message" role={error ? "alert" : "status"}>{text}</p>;
}

function NotificationRow({ notification, onRead, onDelete }: {
  notification: Notification;
  onRead: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  const kind = classify(notification);
  const toneStyle = { "--notification-tone": kind.tone } as CSSProperties;

  return (
    <article
      className={`notification-row${notification.is_read ? "" : " notification-row--unread"}`}
      data-notification-row={notification.id}
      role="listitem"
      style={toneStyle}
    >
      <span className="notification-tone" aria-hidden="true" />
      <div className="notification-content">
        <div className="notification-meta">
          <span className="notification-kind">{kind.label}</span>
          <span>{notification.is_read ? "Read" : "Unread"}</span>
          <span className="notification-time" title={notification.created_at}>{relAge(notification.created_at)}</span>
        </div>
        <h3 className="notification-title">{notification.title}</h3>
        {notification.body ? <p className="notification-body">{notification.body}</p> : null}
        <div className="notification-footer">
          {notification.source_module ? <span className="notification-source">{notification.source_module}</span> : null}
          {notification.source_entity_id ? (
            <span className="notification-source technical-value" title={notification.source_entity_id}>
              {notification.source_entity_id}
            </span>
          ) : null}
          <span className="notification-footer-spacer" />
          {!notification.is_read ? (
            <button
              className="notifications-action"
              type="button"
              onClick={(event) => {
                const row = event.currentTarget.closest<HTMLElement>("[data-notification-row]");
                const sibling = row?.nextElementSibling ?? row?.previousElementSibling;
                const siblingId = sibling?.getAttribute("data-notification-row");
                onRead(notification.id);
                window.requestAnimationFrame(() => {
                  const rows = Array.from(document.querySelectorAll<HTMLElement>("[data-notification-row]"));
                  const nextRow = row?.isConnected ? row : rows.find((candidate) => candidate.getAttribute("data-notification-row") === siblingId);
                  const target = nextRow?.querySelector<HTMLElement>(".notification-delete") ?? document.querySelector<HTMLElement>(".notifications-panel .dialog-close");
                  target?.focus();
                });
              }}
            >
              Mark read
            </button>
          ) : null}
          <button
            className="notifications-action notification-delete"
            type="button"
            aria-label={`Delete notification: ${notification.title}`}
            onClick={(event) => {
              const row = event.currentTarget.closest<HTMLElement>("[data-notification-row]");
              const sibling = row?.nextElementSibling ?? row?.previousElementSibling;
              const siblingId = sibling?.getAttribute("data-notification-row");
              onDelete(notification.id);
              window.requestAnimationFrame(() => {
                const rows = Array.from(document.querySelectorAll<HTMLElement>("[data-notification-row]"));
                const nextRow = rows.find((candidate) => candidate.getAttribute("data-notification-row") === siblingId);
                const target = nextRow?.querySelector<HTMLElement>("button") ?? document.querySelector<HTMLElement>(".notifications-panel .dialog-close");
                target?.focus();
              });
            }}
          >
            Delete
          </button>
        </div>
      </div>
    </article>
  );
}

export default function NotificationsCenter() {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<Filter>("unread");
  const id = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const panelRef = useModalFocus<HTMLDivElement>(open, () => setOpen(false), { initialFocus: closeRef });

  const unread = useUnreadNotifications();
  const unreadCount = unread.data?.unread_count ?? 0;
  const list = useNotifications(filter === "unread" ? false : null, open);
  const markRead = useMarkNotificationRead();
  const markAll = useMarkAllNotificationsRead();
  const deleteNotification = useDeleteNotification();
  const rows = list.data ?? [];

  return (
    <div className="notifications-host">
      <button
        className="notifications-trigger"
        type="button"
        aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : "Notifications"}
        aria-expanded={open}
        aria-controls={open ? `${id}-panel` : undefined}
        aria-haspopup="dialog"
        onClick={() => setOpen((current) => !current)}
      >
        <svg width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M8 1.8a1 1 0 0 1 1 1v.5c1.8.45 3 2.03 3 4.02v2.4l1 1.5H3l1-1.5V7.32C4 5.33 5.2 3.75 7 3.3v-.5a1 1 0 0 1 1-1z" />
          <path d="M6.3 12.8a1.7 1.7 0 0 0 3.4 0" />
        </svg>
        {unreadCount > 0 ? <span className="notifications-badge" aria-hidden="true">{unreadCount > 99 ? "99+" : unreadCount}</span> : null}
      </button>

      {open ? (
        <>
          <div className="notifications-backdrop" aria-hidden="true" onMouseDown={() => setOpen(false)} />
          <div
            className="notifications-panel"
            id={`${id}-panel`}
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={`${id}-title`}
            tabIndex={-1}
          >
            <div className="notifications-header">
              <h2 id={`${id}-title`}>Notifications</h2>
              <div className="notifications-actions">
                <button
                  className="notifications-action"
                  type="button"
                  disabled={unreadCount === 0 || markAll.isPending}
                  onClick={() => markAll.mutate()}
                >
                  Mark all read
                </button>
                <button ref={closeRef} className="dialog-close" type="button" onClick={() => setOpen(false)}>
                  Close
                </button>
              </div>
            </div>

            <div className="notification-filters" role="group" aria-label="Notification filter">
              {(["unread", "all"] as Filter[]).map((value) => (
                <button
                  key={value}
                  className="notification-filter"
                  type="button"
                  onClick={() => setFilter(value)}
                  aria-pressed={filter === value}
                >
                  {value === "unread" && unreadCount > 0 ? `Unread (${unreadCount})` : value === "unread" ? "Unread" : "All"}
                </button>
              ))}
            </div>

            <div
              className="notifications-list"
              role={!list.isLoading && !list.isError && rows.length > 0 ? "list" : undefined}
              aria-label={filter === "unread" ? "Unread notifications" : "All notifications"}
              tabIndex={0}
            >
              {list.isLoading ? (
                <CenterMessage text="Loading notifications…" />
              ) : list.isError ? (
                <CenterMessage text="Could not load notifications. Close and reopen the panel to retry." error />
              ) : rows.length === 0 ? (
                <CenterMessage text={filter === "unread" ? "No unread notifications." : "No notifications yet."} />
              ) : (
                rows.map((notification) => (
                  <NotificationRow
                    key={notification.id}
                    notification={notification}
                    onRead={(notificationId) => markRead.mutate(notificationId)}
                    onDelete={(notificationId) => deleteNotification.mutate(notificationId)}
                  />
                ))
              )}
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
