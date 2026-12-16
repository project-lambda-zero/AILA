import { useEffect, useId, useRef, useState } from "react";
import type { CSSProperties } from "react";

import {
  useDeleteNotification,
  useMarkAllNotificationsRead,
  useMarkNotificationRead,
  useNotifications,
  useUnreadNotifications,
  type Notification,
} from "../api/notifications";
import { useDialogFocus } from "./useDialogFocus";
import { moduleLabel } from "./nav";

// First-class alerts center for the console shell. A bell affordance in the
// menu bar carries an unread badge; clicking it opens a panel that reads,
// acks, and deletes the rows the platform already writes (cost.py missing
// pricing, budget_alert.py 80%/100%). Pure consumer of the /notifications
// router -- no backend change, no new delivery channel.

type Tab = "unread" | "all";

interface Kind {
  label: string;
  tone: string;
}

// A row's display kind so a spend alert reads differently from a config
// warning. Budget alerts arrive from budget_alert.py with category "warning";
// missing-pricing rows arrive from cost.py carrying a "pricing_missing:<slug>"
// source_entity_id. Tone drives the left rule + kind chip color.
function classify(n: Notification): Kind {
  if (n.source_entity_id && n.source_entity_id.startsWith("pricing_missing:")) {
    return { label: "config", tone: "var(--status-info-text)" };
  }
  const c = n.category.toLowerCase();
  if (c === "warning") return { label: "budget", tone: "var(--status-warn-text)" };
  if (c === "error" || c === "critical") return { label: c, tone: "var(--status-err-text)" };
  if (c === "success") return { label: c, tone: "var(--status-ok-text)" };
  return { label: c || "info", tone: "var(--status-info-text)" };
}

// Compact relative age ("3m" / "2h" / "5d"), with an absolute date past a
// month and a raw-string fallback on an unparseable timestamp (never "NaN").
function relAge(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const secs = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (secs < 60) return `${secs}s`;
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.round(hrs / 24);
  if (days < 30) return `${days}d`;
  return new Date(t).toLocaleDateString();
}

const rowActBtn: CSSProperties = {
  background: "transparent",
  border: "1px solid var(--border-soft)",
  borderRadius: 2,
  color: "var(--text-primary)",
  fontFamily: "var(--font-mono)",
  fontSize: 13,
  letterSpacing: "0.06em",
  textTransform: "uppercase",
  padding: "calc(var(--space-1) / 2) calc(var(--space-1) * 1.5)",
  minHeight: "var(--control-h)",
  cursor: "pointer",
  flex: "0 0 auto",
};

const rowDelBtn: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  fontFamily: "var(--font-mono)",
  fontSize: 13,
  cursor: "pointer",
  padding: 0,
  minHeight: "var(--control-h)",
  minWidth: "var(--control-h)",
  flex: "0 0 auto",
};

function CenterMessage({ text, tone }: { text: string; tone?: string }) {
  return (
    <div style={{ padding: "calc(var(--space-1) * 6.5) calc(var(--space-1) * 3.5)", textAlign: "center", fontSize: 13, lineHeight: 1.4, color: tone ?? "var(--text-faint)" }}>{text}</div>
  );
}

function NotificationRow({ n, onRead, onDelete }: { n: Notification; onRead: (id: string) => void; onDelete: (n: Notification) => void }) {
  const k = classify(n);
  return (
    <div
      className="notification-row"
      style={{
        display: "flex",
        borderBottom: "1px solid var(--border-faint)",
        background: n.is_read ? "transparent" : "color-mix(in srgb, var(--accent) 4%, transparent)",
      }}
    >
      <span aria-hidden="true" style={{ flex: "0 0 3px", background: k.tone }} />
      <div style={{ flex: 1, minWidth: 0, padding: "var(--space-2) calc(var(--space-1) * 2.5)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
          <span style={{ fontSize: 12, fontWeight: 700, letterSpacing: "0.1em", textTransform: "uppercase", color: k.tone }}>{k.label}</span>
          <div style={{ flex: 1 }} />
          <span style={{ fontSize: 12, color: "var(--text-faint)" }} title={n.created_at}>{relAge(n.created_at)}</span>
        </div>
        <div style={{ fontSize: 13, lineHeight: 1.4, fontWeight: 600, marginTop: "calc(var(--space-1) * 0.75)", wordBreak: "break-word", color: n.is_read ? "var(--text-muted)" : "var(--text-primary)" }}>{n.title}</div>
        {n.body ? (
          <div style={{ fontSize: 13, lineHeight: 1.4, color: "var(--text-muted)", marginTop: "calc(var(--space-1) / 2)", wordBreak: "break-word", whiteSpace: "pre-wrap" }}>{n.body}</div>
        ) : null}
        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", marginTop: "calc(var(--space-1) * 1.25)" }}>
          {n.source_module ? <span style={{ fontSize: 12, color: "var(--text-faint)" }}>{moduleLabel(n.source_module)}</span> : null}
          {n.source_entity_id ? (
            <span style={{ fontSize: 12, color: "var(--text-faint)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 180 }} title={n.source_entity_id}>
              {n.source_entity_id}
            </span>
          ) : null}
          <div style={{ flex: 1 }} />
          {!n.is_read ? (
            <button type="button" onClick={() => onRead(n.id)} style={rowActBtn}>
              mark read
            </button>
          ) : null}
          <button
            type="button"
            className="button-danger"
            aria-label={`Delete notification: ${n.title}`}
            title={`Delete notification: ${n.title}`}
            onClick={() => onDelete(n)}
            style={rowDelBtn}
          >
            {"\u2715"}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function NotificationsCenter() {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>("unread");
  const [deleteTarget, setDeleteTarget] = useState<Notification | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const centerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const deleteCancelRef = useRef<HTMLButtonElement>(null);
  const deleteOpenRef = useRef(false);
  const deleteTitleId = useId();
  const deleteDescriptionId = useId();

  const unread = useUnreadNotifications();
  const unreadCount = unread.data?.unread_count ?? 0;

  const list = useNotifications(tab === "unread" ? false : null, open);
  const markRead = useMarkNotificationRead();
  const markAll = useMarkAllNotificationsRead();
  const del = useDeleteNotification();
  const closeDelete = () => {
    if (del.isPending) return;
    setDeleteTarget(null);
    setDeleteError(null);
  };
  const deleteDialogRef = useDialogFocus<HTMLDivElement>({
    active: deleteTarget !== null,
    onEscape: closeDelete,
    initialFocusRef: deleteCancelRef,
    escapeDisabled: del.isPending,
  });
  deleteOpenRef.current = deleteTarget !== null;

  // Treat the center as a true modal while it is open: make every background
  // branch inert, keep Tab inside the dialog, and restore both the exact prior
  // inert states and the invoker's focus when it closes.
  useEffect(() => {
    if (!open) return;
    const center = centerRef.current;
    const dialog = dialogRef.current;
    if (!center || !dialog) return;

    const invoker = triggerRef.current;
    const inertStates = new Map<HTMLElement, boolean>();
    let branch: HTMLElement = center;
    while (true) {
      const parent: HTMLElement | null = branch.parentElement;
      if (parent === null) break;
      for (const sibling of Array.from(parent.children)) {
        if (sibling === branch || !(sibling instanceof HTMLElement) || inertStates.has(sibling)) continue;
        inertStates.set(sibling, sibling.inert);
        sibling.inert = true;
      }
      if (parent === document.body) break;
      branch = parent;
    }

    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || deleteOpenRef.current) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        return;
      }
      if (event.key !== "Tab") return;

      const focusable = Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.tabIndex >= 0 && !element.closest("[inert]"));
      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      const outside = !active || !dialog.contains(active);
      if (event.shiftKey && (outside || active === first)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (outside || active === last)) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKey);
    (closeRef.current ?? dialog).focus();
    return () => {
      document.removeEventListener("keydown", onKey);
      for (const [element, wasInert] of inertStates) element.inert = wasInert;
      if (invoker?.isConnected) invoker.focus();
    };
  }, [open]);

  const rows = list.data ?? [];

  return (
    <div ref={centerRef} style={{ position: "relative", display: "flex", alignItems: "stretch" }}>
      <button
        ref={triggerRef}
        type="button"
        className="notification-trigger"
        aria-label={unreadCount > 0 ? `notifications, ${unreadCount} unread` : "notifications"}
        aria-expanded={open}
        aria-haspopup="dialog"
        title="notifications"
        onClick={() => setOpen((v) => !v)}
        style={{
          position: "relative",
          display: "flex",
          alignItems: "center",
          padding: "0 var(--space-3)",
          minHeight: "var(--control-h)",
          minWidth: "var(--control-h)",
          background: open ? "var(--accent)" : "transparent",
          color: open ? "var(--text-on-accent)" : unreadCount > 0 ? "var(--text-primary)" : "var(--text-muted)",
          border: 0,
          borderLeft: "1px solid var(--border-soft)",
          cursor: "pointer",
        }}
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M8 1.8a1 1 0 0 1 1 1v.5c1.8.45 3 2.03 3 4.02v2.4l1 1.5H3l1-1.5V7.32C4 5.33 5.2 3.75 7 3.3v-.5a1 1 0 0 1 1-1z" />
          <path d="M6.3 12.8a1.7 1.7 0 0 0 3.4 0" />
        </svg>
        {unreadCount > 0 ? (
          <span
            style={{
              position: "absolute",
              top: 3,
              right: 4,
              minWidth: 14,
              height: 14,
              padding: "0 calc(var(--space-1) * 0.75)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              background: "var(--accent)",
              color: "var(--text-on-accent)",
              fontSize: 12,
              fontWeight: 700,
              borderRadius: 8,
              lineHeight: 1,
            }}
          >
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        ) : null}
      </button>

      {open ? (
        <>
          <div aria-hidden="true" onClick={() => setOpen(false)} style={{ position: "fixed", inset: 0, zIndex: 55, background: "transparent" }} />
          <div
            ref={dialogRef}
            role="dialog"
            aria-label="notifications center"
            aria-modal="true"
            tabIndex={-1}
            style={{
              position: "fixed",
              top: "var(--menubar-h,32px)",
              right: 0,
              width: 400,
              maxWidth: "96vw",
              maxHeight: "calc(100vh - var(--menubar-h,32px) - var(--statusbar-h,24px) - 16px)",
              display: "flex",
              flexDirection: "column",
              zIndex: 60,
              background: "var(--surface-card)",
              border: "1px solid var(--border)",
              borderTop: "2px solid var(--accent)",
              boxShadow: "0 18px 50px color-mix(in srgb, var(--surface-page) 55%, transparent)",
              fontFamily: "var(--font-mono)",
              color: "var(--text-primary)",
              textTransform: "none",
              letterSpacing: "normal",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", padding: "calc(var(--space-1) * 2.25) calc(var(--space-1) * 2.75)", borderBottom: "1px solid var(--border-soft)" }}>
              <span style={{ fontSize: 13, fontWeight: 700, letterSpacing: "0.12em", textTransform: "uppercase" }}>notifications</span>
              <div style={{ flex: 1 }} />
              <button
                type="button"
                disabled={unreadCount === 0 || markAll.isPending}
                onClick={() => markAll.mutate()}
                style={{
                  background: "transparent",
                  border: "1px solid var(--border-soft)",
                  borderRadius: 2,
                  color: unreadCount === 0 ? "var(--text-faint)" : "var(--text-primary)",
                  fontFamily: "var(--font-mono)",
                  fontSize: 13,
                  letterSpacing: "0.06em",
                  textTransform: "uppercase",
                  padding: "calc(var(--space-1) * 0.75) calc(var(--space-1) * 1.75)",
                  minHeight: "var(--control-h)",
                  cursor: unreadCount === 0 ? "default" : "pointer",
                }}
              >
                mark all read
              </button>
              <button
                ref={closeRef}
                type="button"
                aria-label="close notifications"
                onClick={() => setOpen(false)}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  background: "transparent",
                  border: 0,
                  color: "var(--text-muted)",
                  fontFamily: "var(--font-mono)",
                  fontSize: 13,
                  cursor: "pointer",
                  padding: 0,
                  minHeight: "var(--control-h)",
                  minWidth: "var(--control-h)",
                }}
              >
                {"\u2715"}
              </button>
            </div>

            <div style={{ display: "flex", borderBottom: "1px solid var(--border-soft)" }}>
              {(["unread", "all"] as Tab[]).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTab(t)}
                  aria-pressed={tab === t}
                  style={{
                    flex: 1,
                    padding: "calc(var(--space-1) * 1.5) 0",
                    background: tab === t ? "color-mix(in srgb, var(--accent) 14%, transparent)" : "transparent",
                    color: tab === t ? "var(--text-primary)" : "var(--text-muted)",
                    border: 0,
                    borderBottom: tab === t ? "2px solid var(--accent)" : "2px solid transparent",
                    fontFamily: "var(--font-mono)",
                    fontSize: 13,
                    letterSpacing: "0.1em",
                    textTransform: "uppercase",
                    minHeight: "var(--control-h)",
                    cursor: "pointer",
                  }}
                >
                  {t === "unread" && unreadCount > 0 ? `unread (${unreadCount})` : t}
                </button>
              ))}
            </div>

            <div style={{ overflowY: "auto", flex: 1 }}>
              {list.isLoading ? (
                <CenterMessage text="loading notifications..." />
              ) : list.isError ? (
                <CenterMessage text="could not load notifications." tone="var(--status-err-text)" />
              ) : rows.length === 0 ? (
                <CenterMessage text={tab === "unread" ? "no unread notifications." : "no notifications yet."} />
              ) : (
                rows.map((n) => (
                  <NotificationRow
                    key={n.id}
                    n={n}
                    onRead={(id) => markRead.mutate(id)}
                    onDelete={(notification) => {
                      setDeleteError(null);
                      setDeleteTarget(notification);
                    }}
                  />
                ))
              )}
            </div>

            {deleteTarget ? (
              <div
                className="data-action-modal-scrim data-action-modal-scrim--reveal"
                onClick={closeDelete}
              >
                <div
                  ref={deleteDialogRef}
                  role="alertdialog"
                  aria-modal="true"
                  aria-labelledby={deleteTitleId}
                  aria-describedby={deleteDescriptionId}
                  aria-busy={del.isPending}
                  tabIndex={-1}
                  className="data-action-modal-card data-action-modal-card--action"
                  onClick={(event) => event.stopPropagation()}
                >
                  <div id={deleteTitleId} className="data-action-modal-title">Delete notification?</div>
                  <div
                    id={deleteDescriptionId}
                    style={{ margin: 0, color: "var(--text-muted)", fontSize: 13, lineHeight: 1.45, overflowWrap: "anywhere" }}
                  >
                    This permanently deletes <strong style={{ color: "var(--text-primary)" }}>{deleteTarget.title}</strong> (notification record <code>{deleteTarget.id}</code>) and its read state. The related source record is not deleted. This cannot be undone.
                  </div>
                  {deleteError ? <div role="alert" className="data-action-modal-error">{deleteError}</div> : null}
                  {del.isPending ? <div role="status" style={{ color: "var(--text-muted)", fontSize: 13, lineHeight: 1.4 }}>Deleting notification…</div> : null}
                  <div className="data-action-modal-actions">
                    <button
                      ref={deleteCancelRef}
                      type="button"
                      className="button-ghost data-action-modal-button"
                      disabled={del.isPending}
                      onClick={closeDelete}
                    >
                      Keep notification
                    </button>
                    <button
                      type="button"
                      className="button-danger data-action-modal-button"
                      disabled={del.isPending}
                      onClick={() => {
                        const target = deleteTarget;
                        if (!target || del.isPending) return;
                        setDeleteError(null);
                        del.mutate(target.id, {
                          onSuccess: () => {
                            setDeleteTarget(null);
                            setDeleteError(null);
                          },
                          onError: () => {
                            setDeleteError(`Could not delete "${target.title}". The notification was not removed.`);
                          },
                        });
                      }}
                    >
                      {del.isPending ? "Deleting…" : "Delete notification"}
                    </button>
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
}
