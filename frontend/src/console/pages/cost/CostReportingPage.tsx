/**
 * CostReportingPage -- bespoke admin window merging the former cost / cost-roi /
 * executive views into one page (req 47).
 *
 * Four peer destinations use labelled navigation links and shell-owned
 * `ModulePageProps.section` state:
 *   - overview:  spend-over-time chart (/cost/history) + per-model / per-task /
 *     per-module breakdowns + the ROI trio (/cost/roi).
 *   - estimates: team-history pre-scan estimates and completed-run human costs.
 *   - detail:    filterable, paginated LLM interaction log (/admin/llm-log) with
 *     a per-run cost drill-in (/cost/runs/{id}).
 *   - configs:   inline editors for the cost-family ConfigRegistry keys.
 *
 * The active section is bookmarkable through the shell's existing window
 * section state, so returning to the window preserves the selected panel.
 * Clicking a breakdown slice in the overview sets a shared dimension that both
 * re-series the chart AND seeds the detail segment's filters.
 */
import { useState } from "react";
import type { JSX } from "react";

import type { ModulePageProps } from "../../contract";
import { ConsoleWindow } from "../../window";
import CostConfigs from "./CostConfigs";
import CostDetail from "./CostDetail";
import CostEstimates from "./CostEstimates";
import CostOverview from "./CostOverview";
import { EMPTY_DETAIL_FILTERS, SEGMENTS } from "./kit";
import type { DetailFilters, Dim, Segment } from "./kit";

import "./cost.css";

const SEGMENT_LABEL: Record<Segment, string> = {
  overview: "Overview",
  estimates: "Estimates",
  detail: "Interaction detail",
  configs: "Configuration",
};
const SEGMENT_ITEMS = SEGMENTS.map((id) => ({ id, label: SEGMENT_LABEL[id] }));

export default function CostReportingPage(props: ModulePageProps): JSX.Element {
  const { windowId, title, isFocused, onFocus, onBack, onMinimize, isFullscreen, onToggleFullscreen } = props;

  const segment: Segment = SEGMENTS.includes(props.section as Segment)
    ? (props.section as Segment)
    : "overview";
  const [dim, setDim] = useState<Dim | null>(null);
  const [detailFilters, setDetailFilters] = useState<DetailFilters>(EMPTY_DETAIL_FILTERS);

  const goSegment = (next: string) => {
    if (SEGMENTS.includes(next as Segment)) props.onNavigate(next);
  };

  // A breakdown drill-in sets the overview highlight (re-series the chart) AND
  // seeds the detail filters so switching to `detail` lands pre-filtered.
  const applyDim = (next: Dim | null) => {
    setDim(next);
    if (!next) {
      setDetailFilters(EMPTY_DETAIL_FILTERS);
      return;
    }
    if (next.kind === "model") {
      setDetailFilters({ ...EMPTY_DETAIL_FILTERS, model: next.value });
    } else {
      setDetailFilters({
        ...EMPTY_DETAIL_FILTERS,
        taskType: next.taskTypes.length > 0 ? next.taskTypes : [next.value],
      });
    }
  };

  const statusStrip = (
    <>
      <span className="cost-status-label">admin</span>
      <span className="cost-status-item">cost</span>
      <span className="cost-status-item"><code>/cost/*</code></span>
      <span className="cost-status-item"><code>/admin/llm-log</code></span>
      <span className="cost-status-item"><code>/config/platform</code></span>
      <span style={{ flex: 1 }} />
    </>
  );

  return (
    <ConsoleWindow
      id={windowId}
      kind="page"
      title={title}
      isFullscreen={isFullscreen}
      isFocused={isFocused}
      onFocus={onFocus}
      onClose={onBack}
      onMinimize={onMinimize}
      onToggleFullscreen={onToggleFullscreen}
      footerExtras={statusStrip}
    >
      <header className="cost-page-header">
        <h1 data-page-heading>Cost and reporting</h1>
        <p>Spend, estimates, breakdowns, return on investment, and cost configuration</p>
      </header>

      <div className="cost-sections">
        <nav className="cost-section-nav" aria-label="Cost reporting sections">
          {SEGMENT_ITEMS.map(({ id, label }) => (
            <a
              key={id}
              href={`#cost-${id}`}
              className="cost-section-link"
              aria-current={segment === id ? "page" : undefined}
              onClick={(event) => {
                event.preventDefault();
                goSegment(id);
              }}
            >
              {label}
            </a>
          ))}
        </nav>
        <div className={`cost-segment${segment === "overview" || segment === "estimates" ? " cost-scroll" : ""}`}>
          {segment === "overview" ? (
            <CostOverview dim={dim} onDim={applyDim} />
          ) : segment === "estimates" ? (
            <CostEstimates onViewRoi={() => goSegment("overview")} />
          ) : segment === "detail" ? (
            <CostDetail filters={detailFilters} onFilters={setDetailFilters} />
          ) : (
            <CostConfigs />
          )}
        </div>
      </div>
    </ConsoleWindow>
  );
}
