import { IconButton, Tab, TabList, Tabs } from "@carbon/react";
import { Add } from "@carbon/icons-react";
import type { JSX } from "react";

import type { Workstream } from "./model";

export interface WorkstreamTabsProps {
  workstreams: Workstream[];
  activeWorkstreamId: string | null;
  onSelect: (workstreamId: string) => void;
  onNew: () => void;
  /** Explicit user close. Agent lifecycle policy is enforced by the model. */
  onClose: (workstreamId: string) => void;
  ariaLabel?: string;
  newLabel?: string;
}

/** Carbon's dismissable Tab supplies its Close icon, Delete-key behavior, and
 * roving keyboard focus without nesting another button inside the tab. */
export function WorkstreamTabs({
  workstreams,
  activeWorkstreamId,
  onSelect,
  onNew,
  onClose,
  ariaLabel = "Workstreams",
  newLabel = "New workstream",
}: WorkstreamTabsProps): JSX.Element {
  const selectedIndex = Math.max(
    0,
    workstreams.findIndex((workstream) => workstream.id === activeWorkstreamId),
  );

  return (
    <div className="workstream-tabs">
      {workstreams.length > 0 ? (
        <Tabs
          selectedIndex={selectedIndex}
          dismissable
          onChange={({ selectedIndex: nextIndex }) => {
            const workstream = workstreams[nextIndex];
            if (workstream) onSelect(workstream.id);
          }}
          onTabCloseRequest={(index) => {
            const workstream = workstreams[index];
            if (workstream) onClose(workstream.id);
          }}
        >
          <TabList aria-label={ariaLabel} activation="automatic" contained>
            {workstreams.map((workstream) => (
              <Tab key={workstream.id}>{workstream.title}</Tab>
            ))}
          </TabList>
        </Tabs>
      ) : null}
      <IconButton
        type="button"
        kind="ghost"
        size="sm"
        label={newLabel}
        aria-label={newLabel}
        title={newLabel}
        onClick={onNew}
        className="workstream-tabs__new"
      >
        <Add size={16} aria-hidden="true" />
      </IconButton>
    </div>
  );
}

export default WorkstreamTabs;
