import { useRef, useState } from "react";
import { Bell, X } from "lucide-react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Alert, AlertAction, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  useDeleteNotification,
  useMarkAllNotificationsRead,
  useMarkNotificationRead,
  useNotifications,
  useUnreadNotifications,
  type Notification,
} from "../api/notifications";
import { apiErrDetail } from "../api/parse";
import { moduleLabel } from "./nav";
import { RelativeTime } from "./pages/badges";
import { useInertDialogPortal } from "./useDialogFocus";

// First-class alerts center for the console shell. A bell affordance in the
// menu bar carries an unread badge; clicking it opens a panel that reads,
// acks, and deletes the rows the platform already writes (cost.py missing
// pricing, budget_alert.py 80%/100%). Pure consumer of the /notifications
// router -- no backend change, no new delivery channel.

type Tab = "unread" | "all";
type BadgeVariant = "secondary" | "destructive" | "outline";

interface Kind {
  label: string;
  variant: BadgeVariant;
  className: string;
  indicatorClassName: string;
}

// A row's display kind so a spend alert reads differently from a config
// warning. Budget alerts arrive from budget_alert.py with category "warning";
// missing-pricing rows arrive from cost.py carrying a "pricing_missing:<slug>"
// source_entity_id.
function classify(n: Notification): Kind {
  const info = {
    variant: "secondary" as const,
    className: "border-[var(--status-info-text)]/30 text-[var(--status-info-text)]",
    indicatorClassName: "bg-[var(--status-info-text)]",
  };
  if (n.source_entity_id?.startsWith("pricing_missing:")) {
    return { label: "config", ...info };
  }
  const category = n.category.toLowerCase();
  if (category === "warning") {
    return {
      label: "budget",
      variant: "secondary",
      className: "border-[var(--status-warn-text)]/30 text-[var(--status-warn-text)]",
      indicatorClassName: "bg-[var(--status-warn-text)]",
    };
  }
  if (category === "error" || category === "critical") {
    return {
      label: category,
      variant: "destructive",
      className: "text-destructive",
      indicatorClassName: "bg-destructive",
    };
  }
  if (category === "success") {
    return {
      label: category,
      variant: "outline",
      className: "border-[var(--status-ok-text)]/30 text-[var(--status-ok-text)]",
      indicatorClassName: "bg-[var(--status-ok-text)]",
    };
  }
  return { label: category || "info", ...info };
}

function NotificationRow({
  n,
  onRead,
  onDelete,
  readPending,
}: {
  n: Notification;
  onRead: (id: string) => void;
  onDelete: (n: Notification) => void;
  readPending: boolean;
}) {
  const kind = classify(n);
  return (
    <article
      aria-label={n.title}
      data-notification-row={n.id}
      className={`flex border-b border-border/60 ${n.is_read ? "bg-transparent" : "bg-primary/5"}`}
    >
      <span aria-hidden="true" className={`w-[3px] shrink-0 ${kind.indicatorClassName}`} />
      <div className="min-w-0 flex-1 px-3 py-3">
        <div className="flex items-center gap-2">
          <Badge variant={kind.variant} className={`tracking-widest uppercase ${kind.className}`}>
            {kind.label}
          </Badge>
          <RelativeTime
            value={n.created_at}
            className="ml-auto text-xs text-muted-foreground"
          />
        </div>
        <div className={`mt-1 text-sm leading-relaxed font-semibold break-words ${n.is_read ? "text-muted-foreground" : "text-foreground"}`}>
          {n.title}
        </div>
        {n.body ? (
          <div className="mt-1 text-sm leading-relaxed break-words whitespace-pre-wrap text-muted-foreground">
            {n.body}
          </div>
        ) : null}
        <div className="mt-2 flex items-center gap-2">
          {n.source_module ? (
            <span className="text-xs text-muted-foreground">{moduleLabel(n.source_module)}</span>
          ) : null}
          {n.source_entity_id ? (
            <span
              className="max-w-44 overflow-hidden text-xs text-ellipsis whitespace-nowrap text-muted-foreground"
              title={n.source_entity_id}
            >
              {n.source_entity_id}
            </span>
          ) : null}
          <div className="ml-auto flex items-center gap-2">
            {!n.is_read ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={readPending}
                aria-busy={readPending}
                onClick={() => onRead(n.id)}
              >
                {readPending ? "marking…" : "mark read"}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="text-destructive hover:bg-destructive/10 hover:text-destructive"
              aria-label={`Delete notification: ${n.title}`}
              title={`Delete notification: ${n.title}`}
              onClick={() => onDelete(n)}
            >
              <X aria-hidden="true" />
            </Button>
          </div>
        </div>
      </div>
    </article>
  );
}

export default function NotificationsCenter() {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>("unread");
  const [deleteTarget, setDeleteTarget] = useState<Notification | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const deleteCancelRef = useRef<HTMLButtonElement>(null);
  const deleteInvokerRef = useRef<HTMLElement>(null);
  const dialogRef = useInertDialogPortal<HTMLDivElement>(triggerRef);
  const deleteDialogRef = useInertDialogPortal<HTMLDivElement>(deleteInvokerRef);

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

  const rows = list.data ?? [];
  const unreadTabName = unreadCount > 0 ? `unread (${unreadCount})` : "unread";
  const listContent = list.isLoading ? (
    <div role="status" className="flex items-center justify-center gap-2 px-4 py-8 text-sm text-muted-foreground">
      <Spinner role="presentation" aria-hidden="true" />
      loading notifications...
    </div>
  ) : list.isError ? (
    <Alert variant="destructive" className="m-4 w-auto">
      <AlertDescription>could not load notifications.</AlertDescription>
    </Alert>
  ) : rows.length === 0 ? (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>{tab === "unread" ? "no unread notifications." : "no notifications yet."}</EmptyTitle>
      </EmptyHeader>
    </Empty>
  ) : (
    rows.map((notification) => (
      <NotificationRow
        key={notification.id}
        n={notification}
        onRead={(id) => markRead.mutate(id)}
        readPending={markRead.isPending && markRead.variables === notification.id}
        onDelete={(notification) => {
          deleteInvokerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          setDeleteError(null);
          setDeleteTarget(notification);
        }}
      />
    ))
  );

  return (
    <div
      className="relative flex items-stretch"
      onClick={(event) => {
        const slot = event.target instanceof HTMLElement ? event.target.dataset.slot : undefined;
        if (deleteTarget && (slot === "alert-dialog-overlay" || slot === "dialog-overlay")) {
          closeDelete();
        }
      }}
    >
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger
          render={<Button ref={triggerRef} type="button" variant={open ? "default" : "ghost"} size="icon" />}
          className="relative min-h-8 min-w-8 rounded-none border-l border-border"
          aria-label={unreadCount > 0 ? `notifications, ${unreadCount} unread` : "notifications"}
          aria-expanded={open}
          aria-haspopup="dialog"
          title="notifications"
        >
          <Bell aria-hidden="true" />
          {unreadCount > 0 ? (
            <Badge aria-hidden="true" className="absolute top-0.5 right-0.5 h-4 min-w-3.5 px-1 text-xs">
              {unreadCount > 99 ? "99+" : unreadCount}
            </Badge>
          ) : null}
        </DialogTrigger>

        <DialogContent
          ref={dialogRef}
          showCloseButton={false}
          initialFocus={closeRef}
          finalFocus={false}
          aria-modal="true"
          className="top-[var(--menubar-h,32px)] right-0 bottom-auto left-auto flex max-h-[calc(100vh_-_var(--menubar-h,32px)_-_var(--statusbar-h,24px)_-_16px)] w-[400px] max-w-[96vw] translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none border-border border-t-2 border-t-primary bg-card p-0 font-mono text-card-foreground sm:max-w-[96vw]"
        >
          <DialogTitle className="sr-only">notifications center</DialogTitle>
          <div className="flex items-center gap-2 border-b border-border px-3 py-2">
            <span className="text-sm font-bold tracking-widest uppercase">notifications</span>
            <div className="ml-auto flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={unreadCount === 0 || markAll.isPending}
                onClick={() => markAll.mutate()}
              >
                {markAll.isPending ? <Spinner role="presentation" aria-hidden="true" /> : null}
                {markAll.isPending ? "marking all…" : "mark all read"}
              </Button>
              <DialogClose
                render={<Button ref={closeRef} type="button" variant="ghost" size="icon" />}
                aria-label="close notifications"
                title="close notifications"
              >
                <X aria-hidden="true" />
              </DialogClose>
            </div>
          </div>

          {markRead.isError ? (
            <Alert variant="destructive" className="m-3 w-auto">
              <AlertDescription>Could not mark the notification read. Its unread state was not changed: {apiErrDetail(markRead.error)}</AlertDescription>
              <AlertAction>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={markRead.isPending || !markRead.variables}
                  onClick={() => {
                    if (markRead.variables) markRead.mutate(markRead.variables);
                  }}
                >
                  Retry
                </Button>
              </AlertAction>
            </Alert>
          ) : null}
          {markAll.isError ? (
            <Alert variant="destructive" className="m-3 w-auto">
              <AlertDescription>Could not mark all notifications read: {apiErrDetail(markAll.error)}</AlertDescription>
              <AlertAction>
                <Button type="button" variant="outline" size="sm" disabled={markAll.isPending} onClick={() => markAll.mutate()}>
                  Retry
                </Button>
              </AlertAction>
            </Alert>
          ) : null}

          <Tabs
            value={tab}
            onValueChange={(nextTab) => setTab(nextTab as Tab)}
            className="min-h-0 flex-1 gap-0"
          >
            <TabsList
              variant="line"
              aria-label="Notification filters"
              className="grid h-9 w-full grid-cols-2 rounded-none border-b border-border p-0"
            >
              <TabsTrigger value="unread" aria-label={unreadTabName} className="font-mono uppercase">
                unread
                {unreadCount > 0 ? (
                  <Badge aria-hidden="true" variant="secondary">({unreadCount})</Badge>
                ) : null}
              </TabsTrigger>
              <TabsTrigger value="all" className="font-mono uppercase">all</TabsTrigger>
            </TabsList>
            <TabsContent value="unread" className="min-h-0 overflow-hidden">
              <ScrollArea className="h-full max-h-[60vh]">
                {listContent}
              </ScrollArea>
            </TabsContent>
            <TabsContent value="all" className="min-h-0 overflow-hidden">
              <ScrollArea className="h-full max-h-[60vh]">
                {listContent}
              </ScrollArea>
            </TabsContent>
          </Tabs>

          <AlertDialog
            open={deleteTarget !== null}
            onOpenChange={(nextOpen, eventDetails) => {
              if (nextOpen) return;
              if (del.isPending) {
                eventDetails.cancel();
                return;
              }
              closeDelete();
            }}
          >
            {deleteTarget ? (
              <AlertDialogContent
                ref={deleteDialogRef}
                initialFocus={deleteCancelRef}
                finalFocus={false}
                aria-modal="true"
                aria-busy={del.isPending}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && del.isPending) {
                    event.preventDefault();
                    event.stopPropagation();
                  }
                }}
                className="font-mono"
              >
                <AlertDialogHeader>
                  <AlertDialogTitle>Delete notification?</AlertDialogTitle>
                  <AlertDialogDescription className="break-words">
                    This permanently deletes <strong className="text-foreground">{deleteTarget.title}</strong> (notification record <code>{deleteTarget.id}</code>) and its read state. The related source record is not deleted. This cannot be undone.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                {deleteError ? (
                  <Alert variant="destructive">
                    <AlertDescription>{deleteError}</AlertDescription>
                  </Alert>
                ) : null}
                {del.isPending ? (
                  <div role="status" className="text-sm text-muted-foreground">Deleting notification…</div>
                ) : null}
                <AlertDialogFooter>
                  <AlertDialogCancel ref={deleteCancelRef} disabled={del.isPending}>
                    Keep notification
                  </AlertDialogCancel>
                  <AlertDialogAction
                    variant="destructive"
                    disabled={del.isPending}
                    onClick={() => {
                      const target = deleteTarget;
                      if (!target || del.isPending) return;
                      setDeleteError(null);
                      del.mutate(target.id, {
                        onSuccess: () => {
                          const row = deleteInvokerRef.current?.closest<HTMLElement>("[data-notification-row]");
                          const sibling = row?.nextElementSibling ?? row?.previousElementSibling;
                          const siblingId = sibling?.getAttribute("data-notification-row");
                          setDeleteTarget(null);
                          setDeleteError(null);
                          window.requestAnimationFrame(() => {
                            const rows = Array.from(document.querySelectorAll<HTMLElement>("[data-notification-row]"));
                            const nextRow = rows.find((candidate) => candidate.getAttribute("data-notification-row") === siblingId);
                            const target = nextRow?.querySelector<HTMLElement>("button") ?? closeRef.current;
                            target?.focus();
                          });
                        },
                        onError: () => {
                          setDeleteError(`Could not delete "${target.title}". The notification was not removed.`);
                        },
                      });
                    }}
                  >
                    {del.isPending ? "Deleting…" : "Delete notification"}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            ) : null}
          </AlertDialog>
        </DialogContent>
      </Dialog>
    </div>
  );
}
