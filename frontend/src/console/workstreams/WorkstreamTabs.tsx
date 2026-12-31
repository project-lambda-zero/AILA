import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { FormEvent, JSX, KeyboardEvent as ReactKeyboardEvent } from "react";
import { MoreHorizontal, Plus, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { SessionTurnStatus } from "../../api/sessions";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { Workstream } from "./model";
import "./WorkstreamTabs.css";

export interface WorkstreamTabsProps {
  workstreams: Workstream[];
  sessionTurnStatuses?: ReadonlyMap<string, SessionTurnStatus | null>;
  activeWorkstreamId: string | null;
  onSelect: (workstreamId: string) => void;
  onNew: () => void;
  onClose: (workstreamId: string) => void;
  onRename?: (workstreamId: string, title: string) => void;
  ariaLabel?: string;
  newLabel?: string;
}

function workstreamViewTitle(workstream: Workstream): string {
  return workstream.activeSurface === "page"
    ? workstream.page?.title ?? workstream.title
    : workstream.activeSurface === "specialist"
      ? workstream.specialist?.title ?? workstream.title
      : workstream.title;
}

/** Stock tabs retain roving focus, automatic selection, and Delete to close. */
export function WorkstreamTabs({
  workstreams,
  sessionTurnStatuses,
  activeWorkstreamId,
  onSelect,
  onNew,
  onClose,
  onRename,
  ariaLabel = "Workstreams",
  newLabel = "New workstream",
}: WorkstreamTabsProps): JSX.Element {
  const tabRefs = useRef<Array<HTMLElement | null>>([]);
  const newButtonRef = useRef<HTMLButtonElement | null>(null);
  const restoreRenameFocusRef = useRef(false);
  const renameInstructionsId = useId();
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState("");
  const activeIndex = workstreams.findIndex((workstream) => workstream.id === activeWorkstreamId);
  const selectedWorkstream = activeIndex >= 0 ? workstreams[activeIndex] : null;

  useEffect(() => {
    if (activeIndex < 0) return;
    tabRefs.current[activeIndex]?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [activeIndex, activeWorkstreamId, workstreams.length]);

  useEffect(() => {
    setRenaming(false);
    setName("");
  }, [activeWorkstreamId]);

  useLayoutEffect(() => {
    if (renaming || !restoreRenameFocusRef.current) return;
    restoreRenameFocusRef.current = false;
    tabRefs.current[activeIndex]?.focus({ preventScroll: true });
    requestAnimationFrame(() => tabRefs.current[activeIndex]?.focus({ preventScroll: true }));
  }, [activeIndex, renaming]);

  const finishRename = () => {
    restoreRenameFocusRef.current = true;
    setRenaming(false);
  };

  const beginRename = (workstream: Workstream) => {
    if (!onRename || workstream.id !== activeWorkstreamId) return;
    setName(workstream.title);
    setRenaming(true);
  };

  const submitRename = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const title = name.trim();
    if (!selectedWorkstream || !onRename || !title) return;
    onRename(selectedWorkstream.id, title);
    finishRename();
  };

  const closeAt = (index: number) => {
    const workstream = workstreams[index];
    if (!workstream) return;
    const survivingIndex = index + 1 < workstreams.length ? index + 1 : index - 1;
    if (survivingIndex >= 0) {
      tabRefs.current[survivingIndex]?.focus({ preventScroll: true });
    } else {
      window.requestAnimationFrame(() => newButtonRef.current?.focus({ preventScroll: true }));
    }
    onClose(workstream.id);
  };

  const onTabKeyDown = (event: ReactKeyboardEvent<HTMLElement>, index: number) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const workstream = workstreams[index];
    if (event.key === "F2" && workstream?.id === activeWorkstreamId && onRename) {
      event.preventDefault();
      beginRename(workstream);
      return;
    }
    if (event.key === "Delete") {
      event.preventDefault();
      closeAt(index);
      return;
    }
    let nextIndex: number;
    switch (event.key) {
      case "ArrowLeft": nextIndex = (index - 1 + workstreams.length) % workstreams.length; break;
      case "ArrowRight": nextIndex = (index + 1) % workstreams.length; break;
      case "Home": nextIndex = 0; break;
      case "End": nextIndex = workstreams.length - 1; break;
      default: return;
    }
    event.preventDefault();
    const next = workstreams[nextIndex];
    if (!next) return;
    onSelect(next.id);
    tabRefs.current[nextIndex]?.focus({ preventScroll: true });
  };

  return (
    <div className="workstream-tabs">
      {selectedWorkstream && onRename && !renaming ? (
        <span id={renameInstructionsId} className="sr-only">
          Double-click the active tab or press F2 to rename it. Press Delete to close a focused tab.
        </span>
      ) : null}
      {renaming && selectedWorkstream && onRename ? (
        <form
          className="workstream-tabs__rename"
          onSubmit={submitRename}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            finishRename();
          }}
        >
          <Field orientation="horizontal" className="flex-1">
            <FieldLabel className="sr-only" htmlFor="workstream-rename-input">Workstream name</FieldLabel>
            <Input
              id="workstream-rename-input"
              className="h-[42px] bg-card"
              value={name}
              maxLength={120}
              required
              autoFocus
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Button type="submit" className="h-[42px]" disabled={!name.trim()}>Save name</Button>
          <Button type="button" variant="outline" className="h-[42px]" onClick={finishRename}>Cancel rename</Button>
        </form>
      ) : (
        <>
          {workstreams.length > 0 ? (
            <Tabs
              value={activeWorkstreamId}
              onValueChange={(value) => {
                if (typeof value === "string") onSelect(value);
              }}
              className="contents"
            >
              <TabsList className="workstream-tabs__list bg-transparent p-0" aria-label={ariaLabel}>
                {workstreams.map((workstream, index) => {
                  const active = workstream.id === activeWorkstreamId;
                  const viewTitle = workstreamViewTitle(workstream);
                  const hasActivity = Boolean(workstream.sessionId || workstream.bound);
                  const turnStatus = !active && workstream.sessionId
                    ? sessionTurnStatuses?.get(workstream.sessionId) ?? null
                    : null;
                  const turnLabel = turnStatus === "waiting_for_user"
                    ? "Waiting for your answer"
                    : turnStatus === "cancelling"
                      ? "Cancelling"
                      : turnStatus === "queued" ? "Queued" : turnStatus === "running" ? "Running" : null;
                  return (
                    <div
                      key={workstream.id}
                      className={`workstream-tab${active ? " is-active" : ""}${hasActivity ? " has-activity" : ""}`}
                    >
                      <TabsTrigger
                        ref={(element) => { tabRefs.current[index] = element; }}
                        id={`workstream-tab-${workstream.id}`}
                        value={workstream.id}
                        aria-controls={`workstream-panel-${workstream.id}`}
                        aria-describedby={active && onRename ? renameInstructionsId : undefined}
                        aria-label={turnLabel ? `${viewTitle}, ${turnLabel}` : undefined}
                        aria-keyshortcuts={active && onRename ? "F2 Delete" : "Delete"}
                        className="workstream-tab__select shadow-none"
                        title={active && onRename
                          ? `${viewTitle} — Double-click or press F2 to rename`
                          : viewTitle}
                        onDoubleClick={() => beginRename(workstream)}
                        onKeyDown={(event) => onTabKeyDown(event, index)}
                      >
                        <span className="workstream-tab__label">{viewTitle}</span>
                        {turnLabel ? (
                          <span
                            className="workstream-tab__activity"
                            data-turn-state={turnStatus}
                            style={turnStatus === "waiting_for_user" ? { background: "var(--status-warn, var(--primary))" } : undefined}
                            title={turnLabel}
                            aria-hidden="true"
                          />
                        ) : null}
                      </TabsTrigger>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        tabIndex={-1}
                        aria-hidden="true"
                        className="workstream-tab__close"
                        aria-label={`Close ${viewTitle} tab`}
                        title={`Remove ${viewTitle} tab`}
                        onClick={() => closeAt(index)}
                      >
                        <X aria-hidden="true" />
                      </Button>
                    </div>
                  );
                })}
              </TabsList>
            </Tabs>
          ) : null}
          {workstreams.length > 0 ? (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={(
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="Show all workstreams"
                    title="Show all workstreams"
                    className="workstream-tabs__overflow"
                  />
                )}
              >
                <MoreHorizontal aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-72">
                {workstreams.map((workstream) => {
                  const active = workstream.id === activeWorkstreamId;
                  const title = workstreamViewTitle(workstream);
                  return (
                    <DropdownMenuItem
                      key={workstream.id}
                      aria-current={active ? "page" : undefined}
                      className="gap-3"
                      onClick={() => onSelect(workstream.id)}
                    >
                      <span className="min-w-0 flex-1 truncate" title={title}>{title}</span>
                      {active ? <span className="text-muted-foreground text-xs">Current</span> : null}
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
          <Button
            ref={newButtonRef}
            type="button"
            variant="ghost"
            size="icon"
            aria-label={newLabel}
            title={newLabel}
            onClick={onNew}
            className="workstream-tabs__new"
          >
            <Plus aria-hidden="true" />
          </Button>
        </>
      )}
    </div>
  );
}

export default WorkstreamTabs;
