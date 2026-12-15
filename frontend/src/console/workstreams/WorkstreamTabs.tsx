import { useRef } from "react";
import type { JSX, KeyboardEvent as ReactKeyboardEvent } from "react";

import type { Workstream } from "./model";

export interface WorkstreamTabsProps {
  workstreams: Workstream[];
  activeWorkstreamId: string | null;
  onSelect: (workstreamId: string) => void;
  onNew: () => void;
  onClose: (workstreamId: string) => void;
  ariaLabel?: string;
  newLabel?: string;
}

/** Reference-native tabs retain roving focus, automatic selection, and Delete to close. */
export function WorkstreamTabs({
  workstreams,
  activeWorkstreamId,
  onSelect,
  onNew,
  onClose,
  ariaLabel = "Workstreams",
  newLabel = "New workstream",
}: WorkstreamTabsProps): JSX.Element {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const closeAt = (index: number) => {
    const workstream = workstreams[index];
    if (!workstream) return;
    const survivingIndex = index + 1 < workstreams.length ? index + 1 : index - 1;
    if (survivingIndex >= 0) tabRefs.current[survivingIndex]?.focus({ preventScroll: true });
    onClose(workstream.id);
  };

  const onTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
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
      {workstreams.length > 0 ? (
        <div className="workstream-tabs__list" role="tablist" aria-label={ariaLabel}>
          {workstreams.map((workstream, index) => {
            const active = workstream.id === activeWorkstreamId;
            const hasActivity = Boolean(workstream.sessionId || workstream.bound);
            return (
              <div
                key={workstream.id}
                className={`workstream-tab${active ? " is-active" : ""}${hasActivity ? " has-activity" : ""}`}
              >
                <button
                  ref={(element) => { tabRefs.current[index] = element; }}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  tabIndex={active ? 0 : -1}
                  className="workstream-tab__select"
                  title={workstream.title}
                  onClick={() => onSelect(workstream.id)}
                  onKeyDown={(event) => onTabKeyDown(event, index)}
                >
                  <span className="workstream-tab__label">{workstream.title}</span>
                  {hasActivity ? <span className="workstream-tab__activity" aria-hidden="true" /> : null}
                </button>
                <button
                  type="button"
                  className="workstream-tab__close"
                  aria-label={`Close ${workstream.title} tab`}
                  title={`Remove ${workstream.title} tab`}
                  onClick={() => closeAt(index)}
                >
                  <span aria-hidden="true">×</span>
                </button>
              </div>
            );
          })}
        </div>
      ) : null}
      <button
        type="button"
        aria-label={newLabel}
        title={newLabel}
        onClick={onNew}
        className="workstream-tabs__new"
      >
        <span aria-hidden="true">+</span>
      </button>
    </div>
  );
}

export default WorkstreamTabs;
