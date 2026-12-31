"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import {
  AuiIf,
  ThreadListItemMorePrimitive,
  ThreadListItemPrimitive,
  ThreadListPrimitive,
  useAui,
  useAuiState,
} from "@assistant-ui/react";
import { Loader2Icon, MoreHorizontalIcon, PlusIcon, SearchIcon, Trash2Icon } from "lucide-react";
import {
  createContext,
  forwardRef,
  Fragment,
  useContext,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentPropsWithoutRef,
  type FC,
  type FormEvent,
} from "react";

type ExportThread = (threadId: string, title: string) => void;
type DeleteThreadRequest = (threadId: string, title: string, invoker: HTMLElement | null) => void;
const ThreadExportContext = createContext<ExportThread | null>(null);
const ThreadDeleteContext = createContext<DeleteThreadRequest | null>(null);

export const ThreadList: FC<{
  onExport?: ExportThread;
  onDeleteRequest: DeleteThreadRequest;
  hasMore?: boolean;
  onLoadMore?: () => void;
  loadingMore?: boolean;
  total?: number;
  loadedCount?: number;
  archivedHasMore?: boolean;
  onLoadMoreArchived?: () => void;
  loadingMoreArchived?: boolean;
  archivedTotal?: number;
}> = ({
  onExport,
  onDeleteRequest,
  hasMore = false,
  onLoadMore,
  loadingMore = false,
  total,
  loadedCount,
  archivedHasMore = false,
  onLoadMoreArchived,
  loadingMoreArchived = false,
  archivedTotal,
}) => {
  const [search, setSearch] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const hasThreads = useAuiState((s) => s.threads.threadIds.length > 0);
  const archivedCount = useAuiState((s) => s.threads.archivedThreadIds.length);

  return (
    <ThreadExportContext.Provider value={onExport ?? null}>
      <ThreadDeleteContext.Provider value={onDeleteRequest}>
        <ThreadListRoot>
          <ThreadListNew />
          {hasThreads && (
            <ThreadListSearch value={search} onValueChange={setSearch} />
          )}
          <ThreadListItems searchQuery={hasThreads ? search : ""} />
          {total !== undefined && loadedCount !== undefined && total > loadedCount ? (
            <p className="text-muted-foreground px-2.5 py-1 text-xs">Showing {loadedCount} of {total} active conversations</p>
          ) : null}
          {hasMore && onLoadMore ? (
            <Button type="button" variant="ghost" size="sm" className="justify-start" disabled={loadingMore} onClick={onLoadMore}>
              {loadingMore ? "Loading older conversations…" : "Load more active conversations"}
            </Button>
          ) : null}
          {(archivedCount > 0 || (archivedTotal ?? 0) > 0) && (
            <>
              <Button
                type="button"
                variant="ghost"
                className="mt-2 h-8 justify-start px-2.5 text-xs"
                aria-expanded={showArchived}
                onClick={() => setShowArchived((value) => !value)}
              >
                Archived ({archivedTotal ?? archivedCount})
              </Button>
              {showArchived && <ThreadListPrimitive.Items archived components={{ ThreadListItem }} />}
              {showArchived && archivedHasMore && onLoadMoreArchived ? (
                <Button type="button" variant="ghost" size="sm" className="justify-start" disabled={loadingMoreArchived} onClick={onLoadMoreArchived}>
                  {loadingMoreArchived ? "Loading older archived conversations…" : "Load more archived conversations"}
                </Button>
              ) : null}
            </>
          )}
        </ThreadListRoot>
      </ThreadDeleteContext.Provider>
    </ThreadExportContext.Provider>
  );
};

export const ThreadListSearch = forwardRef<
  HTMLInputElement,
  Omit<ComponentPropsWithoutRef<typeof Input>, "value" | "onChange"> & {
    value: string;
    onValueChange: (value: string) => void;
  }
>(({ className, value, onValueChange, ...props }, ref) => {
  return (
    <div data-slot="aui_thread-list-search" className="relative px-0.5 py-1">
      <SearchIcon
        data-slot="aui_thread-list-search-icon"
        className="text-muted-foreground pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2"
      />
      <Input
        ref={ref}
        type="search"
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        aria-label="Search conversations"
        placeholder="Search conversations"
        className={cn("h-8 ps-8 text-sm", className)}
        {...props}
      />
    </div>
  );
});

ThreadListSearch.displayName = "ThreadListSearch";

export const ThreadListRoot: FC<
  ComponentPropsWithoutRef<typeof ThreadListPrimitive.Root>
> = ({ className, ...props }) => {
  return (
    <ThreadListPrimitive.Root
      data-slot="aui_thread-list-root"
      className={cn("flex flex-col gap-0.5", className)}
      {...props}
    />
  );
};

export const ThreadListItems: FC<
  ComponentPropsWithoutRef<"div"> & { searchQuery?: string }
> = ({ className, searchQuery = "", ...props }) => {
  return (
    <div
      data-slot="aui_thread-list-items"
      className={cn("flex flex-col gap-0.5 empty:hidden", className)}
      {...props}
    >
      <AuiIf condition={(s) => s.threads.isLoading}>
        <ThreadListSkeleton />
      </AuiIf>
      <AuiIf condition={(s) => !s.threads.isLoading}>
        <ThreadListItemGroups searchQuery={searchQuery} />
      </AuiIf>
    </div>
  );
};

const dateGroupLabel = (
  date: Date | undefined,
  startOfToday: number,
  startOfYesterday: number,
): string => {
  if (!date || date.getTime() >= startOfToday) return "Today";
  if (date.getTime() >= startOfYesterday) return "Yesterday";
  return "Earlier";
};

const startOfLocalDay = (date: Date) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

const subscribeToNextDay = (onDayChange: () => void) => {
  let timeout: number;
  const scheduleNextDay = () => {
    const now = new Date();
    const startOfTomorrow = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + 1,
    ).getTime();
    timeout = window.setTimeout(() => {
      onDayChange();
      scheduleNextDay();
    }, startOfTomorrow - now.getTime());
  };
  scheduleNextDay();
  return () => window.clearTimeout(timeout);
};

const getStartOfToday = () => startOfLocalDay(new Date());

// A server render and hydration see no day start, so a prerender never reads
// the clock; a client-only mount groups on its first render.
const getServerStartOfToday = () => undefined;

const useStartOfToday = () =>
  useSyncExternalStore<number | undefined>(
    subscribeToNextDay,
    getStartOfToday,
    getServerStartOfToday,
  );

export type ThreadListGroup = { label: string; indices: number[] };

/**
 * Filters the thread list by title and buckets the matches by last activity
 * (Today, Yesterday, Earlier). `groups` is null when no thread carries a date
 * or while the local day start is unknown during server render and hydration,
 * in which case `filteredIndices` keeps the runtime order.
 */
export const useThreadListGroups = (searchQuery = "") => {
  const threadIds = useAuiState((s) => s.threads.threadIds);
  const threadItems = useAuiState((s) => s.threads.threadItems);

  const query = searchQuery.trim().toLowerCase();
  const startOfToday = useStartOfToday();

  return useMemo(() => {
    const itemsById = new Map(threadItems.map((item) => [item.id, item]));
    const dates = threadIds.map((id) => itemsById.get(id)?.lastMessageAt);
    const filteredIndices = threadIds
      .map((id, index) => ({ id, index }))
      .filter(
        ({ id }) =>
          !query ||
          id.toLowerCase().includes(query) ||
          (itemsById.get(id)?.title || "New chat")
            .toLowerCase()
            .includes(query),
      )
      .map(({ index }) => index);
    if (
      startOfToday === undefined ||
      !filteredIndices.some((index) => dates[index])
    ) {
      return { threadIds, filteredIndices, groups: null };
    }

    const yesterday = new Date(startOfToday);
    yesterday.setDate(yesterday.getDate() - 1);
    const startOfYesterday = yesterday.getTime();
    const time = (index: number) =>
      dates[index]?.getTime() ?? Number.MAX_SAFE_INTEGER;
    const sorted = [...filteredIndices].sort((a, b) => time(b) - time(a));

    const result: ThreadListGroup[] = [];
    for (const index of sorted) {
      const label = dateGroupLabel(
        dates[index],
        startOfToday,
        startOfYesterday,
      );
      const lastGroup = result[result.length - 1];
      if (lastGroup?.label === label) {
        lastGroup.indices.push(index);
      } else {
        result.push({ label, indices: [index] });
      }
    }
    return { threadIds, filteredIndices, groups: result };
  }, [threadIds, threadItems, query, startOfToday]);
};

const ThreadListItemGroups: FC<{ searchQuery?: string }> = ({
  searchQuery = "",
}) => {
  const { threadIds, filteredIndices, groups } =
    useThreadListGroups(searchQuery);
  const query = searchQuery.trim();

  if (query && filteredIndices.length === 0) {
    return (
      <div
        data-slot="aui_thread-list-empty"
        className="text-muted-foreground px-2.5 py-4 text-sm"
      >
        No loaded conversations found. Load older conversations to widen this search.
      </div>
    );
  }

  if (!groups) {
    return filteredIndices.map((index) => (
      <ThreadListPrimitive.ItemByIndex
        key={threadIds[index]}
        index={index}
        components={{ ThreadListItem }}
      />
    ));
  }

  return groups.map((group) => (
    <Fragment key={group.label}>
      <div
        data-slot="aui_thread-list-group-label"
        className="text-muted-foreground px-2.5 pt-3 pb-1 text-xs font-medium"
      >
        {group.label}
      </div>
      {group.indices.map((index) => (
        <ThreadListPrimitive.ItemByIndex
          key={threadIds[index]}
          index={index}
          components={{ ThreadListItem }}
        />
      ))}
    </Fragment>
  ));
};

export const ThreadListNew = forwardRef<
  HTMLButtonElement,
  ComponentPropsWithoutRef<typeof Button> & { labelClassName?: string }
>(({ className, labelClassName, children, ...props }, ref) => {
  return (
    <ThreadListPrimitive.New render={<Button ref={ref} variant="ghost" data-slot="aui_thread-list-new" className={cn(
                "hover:bg-muted data-active:bg-muted h-8 justify-start gap-2 rounded-md px-2.5 text-sm font-normal",
                className,
              )} {...props} />}>{children ?? (
                <>
                  <PlusIcon
                    data-slot="aui_thread-list-new-icon"
                    className="size-4 shrink-0"
                  />
                  <span
                    data-slot="aui_thread-list-new-label"
                    className={cn("whitespace-nowrap", labelClassName)}
                  >
                    New chat
                  </span>
                </>
              )}</ThreadListPrimitive.New>
  );
});

ThreadListNew.displayName = "ThreadListNew";

const ThreadListSkeleton: FC = () => {
  return (
    <div
      role="status"
      aria-label="Loading threads"
      className="flex flex-col gap-0.5"
    >
      {Array.from({ length: 5 }, (_, i) => (
        <div
          key={i}
          aria-hidden="true"
          data-slot="aui_thread-list-skeleton-wrapper"
          className="flex h-8 items-center px-2.5"
        >
          <Skeleton
            data-slot="aui_thread-list-skeleton"
            className="h-3.5 w-full motion-reduce:animate-none"
          />
        </div>
      ))}
    </div>
  );
};

export const ThreadListItem: FC = () => {
  const aui = useAui();
  const onExport = useContext(ThreadExportContext);
  const onDeleteRequest = useContext(ThreadDeleteContext);
  const moreOptionsRef = useRef<HTMLButtonElement>(null);
  const isRunning = useAuiState((s) => s.threadListItem.isRunning);
  const id = useAuiState((s) => s.threadListItem.id);
  const archived = useAuiState((s) => s.threadListItem.status === "archived");
  const title = useAuiState((s) => s.threadListItem.title) || "New chat";
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(title);
  const [error, setError] = useState<string | null>(null);
  const renameErrorId = useId();

  const rename = async (event: FormEvent) => {
    event.preventDefault();
    const next = draft.trim();
    if (!next) {
      setError("Enter a conversation title.");
      return;
    }
    try {
      const item = aui.optional.threadListItem;
      if (!item) {
        setError("The conversation is not available. Reload the list and try again.");
        return;
      }
      await item.rename(next);
      setRenaming(false);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Rename failed");
    }
  };

  if (renaming) {
    return (
      <ThreadListItemPrimitive.Root data-slot="aui_thread-list-item" className="rounded-md bg-muted p-1">
        <form className="flex min-w-0 flex-1 flex-col gap-1" onSubmit={rename}>
          <div className="flex min-w-0 items-center gap-1">
            <Input
              aria-label={`Rename ${title}`}
              aria-invalid={error !== null}
              aria-describedby={error ? renameErrorId : undefined}
              className="h-7 min-w-0 flex-1 px-2 text-sm"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              autoFocus
            />
            <Button type="submit" size="sm" className="h-7 px-2">Save</Button>
            <Button type="button" variant="ghost" size="sm" className="h-7 px-2" onClick={() => setRenaming(false)}>Cancel</Button>
          </div>
          {error && <span id={renameErrorId} role="alert" className="text-destructive px-1 text-xs break-words">{error}</span>}
        </form>
      </ThreadListItemPrimitive.Root>
    );
  }

  return (
    <ThreadListItemPrimitive.Root
      data-slot="aui_thread-list-item"
      className="group hover:bg-muted focus-visible:bg-muted data-active:bg-muted has-focus-visible:bg-muted relative flex h-9 items-center rounded-md transition-colors focus-visible:outline-none [contain-intrinsic-size:auto_36px] [content-visibility:auto]"
    >
      <ThreadListItemPrimitive.Trigger
        data-slot="aui_thread-list-item-trigger"
        title={title}
        className="focus-visible:ring-ring/50 flex h-full min-w-0 flex-1 items-center rounded-md px-2.5 text-start text-sm outline-none focus-visible:ring-1"
      >
        {isRunning && (
          <Loader2Icon
            aria-hidden
            data-slot="aui_thread-list-item-running"
            className="text-muted-foreground me-1.5 size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
          />
        )}
        <span data-slot="aui_thread-list-item-title" className="min-w-0 flex-1 truncate">
          <ThreadListItemPrimitive.Title fallback="New chat" />
        </span>
        {isRunning && <span className="sr-only">Running</span>}
      </ThreadListItemPrimitive.Trigger>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={`Delete conversation ${title}`}
        title="Delete conversation"
        className="size-7 shrink-0 text-destructive opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 group-data-active:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onDeleteRequest?.(id, title, event.currentTarget);
        }}
      >
        <Trash2Icon aria-hidden="true" />
      </Button>
      <ThreadListItemMorePrimitive.Root sharedFocusGroup>
        <ThreadListItemMorePrimitive.Trigger
          render={(
            <Button
              ref={moreOptionsRef}
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={`More options for ${title}`}
              title="Conversation options"
              className="mr-1 size-7 shrink-0"
            />
          )}
        >
          <MoreHorizontalIcon aria-hidden="true" />
        </ThreadListItemMorePrimitive.Trigger>
        <ThreadListItemMorePrimitive.Content side="right" align="start" className="z-50 min-w-40">
          <ThreadListItemMorePrimitive.Item
            onSelect={(event) => {
              event.preventDefault();
              setDraft(title);
              setError(null);
              setRenaming(true);
            }}
          >
            Rename
          </ThreadListItemMorePrimitive.Item>
          {onExport && <ThreadListItemMorePrimitive.Item onSelect={() => onExport(id, title)}>Export JSON</ThreadListItemMorePrimitive.Item>}
          <ThreadListItemPrimitive.Archive render={<ThreadListItemMorePrimitive.Item />}>
            {archived ? "Unarchive" : "Archive"}
          </ThreadListItemPrimitive.Archive>
          <ThreadListItemMorePrimitive.Separator />
          <ThreadListItemMorePrimitive.Item
            className="text-destructive"
            onSelect={() => {
              const invoker = moreOptionsRef.current;
              window.setTimeout(() => onDeleteRequest?.(id, title, invoker), 0);
            }}
          >
            Delete
          </ThreadListItemMorePrimitive.Item>
        </ThreadListItemMorePrimitive.Content>
      </ThreadListItemMorePrimitive.Root>
    </ThreadListItemPrimitive.Root>
  );
};

