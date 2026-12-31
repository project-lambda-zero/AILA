/**
 * CostReportingPage -- bespoke admin window merging the former cost / cost-roi /
 * executive views into one page (req 47).
 *
 * Three in-page segments exposed through an accessible tab strip (not by module nav):
 *   - overview: spend-over-time chart (/cost/history) + per-model / per-task /
 *     per-module breakdowns + the ROI trio (/cost/roi).
 *   - detail:   filterable, paginated LLM interaction log (/admin/llm-log) with
 *     a per-run cost drill-in (/cost/runs/{id}).
 *   - configs:  inline editors for the cost-family ConfigRegistry keys.
 *
 * The active segment deep-links via the `?segment=` query string (the SPA has
 * no router, so the param is seeded on mount and mirrored with replaceState).
 * Clicking a breakdown slice in the overview sets a shared dimension that both
 * re-series the chart AND seeds the detail segment's filters.
 */
import { useState } from "react";
import type { JSX } from "react";

import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { WindowChromeProps } from "../../contract";
import { ConsoleWindow } from "../../window";
import CostConfigs from "./CostConfigs";
import CostDetail from "./CostDetail";
import CostEstimates from "./CostEstimates";
import CostOverview from "./CostOverview";
import { EMPTY_DETAIL_FILTERS, SEGMENTS } from "./kit";
import type { DetailFilters, Dim, Segment } from "./kit";

const SEGMENT_LABEL: Record<Segment, string> = {
  overview: "overview",
  estimates: "estimates",
  detail: "detail",
  configs: "configs",
};

export default function CostReportingPage(props: WindowChromeProps): JSX.Element {
  const { windowId, title, isFocused, onFocus, onBack, onMinimize, isFullscreen, onToggleFullscreen } = props;

  const [segment, setSegment] = useState<Segment>(() => {
    const raw = new URLSearchParams(window.location.search).get("segment");
    return SEGMENTS.includes(raw as Segment) ? (raw as Segment) : "overview";
  });
  const [dim, setDim] = useState<Dim | null>(null);
  const [detailFilters, setDetailFilters] = useState<DetailFilters>(EMPTY_DETAIL_FILTERS);

  const goSegment = (next: Segment) => {
    setSegment(next);
    const url = new URL(window.location.href);
    url.searchParams.set("segment", next);
    window.history.replaceState(null, "", url);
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
      <Badge className="h-full rounded-none px-3 tracking-[0.14em]">admin · cost</Badge>
      <span className="flex items-center px-3 text-muted-foreground">
        /cost/* · /admin/llm-log · /config/platform
      </span>
      <span className="flex-1" />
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
      <header className="flex flex-none flex-wrap items-center gap-3 border-b border-border bg-muted/50 px-4 py-2 text-[13px] uppercase tracking-[0.12em] text-muted-foreground">
        <span className="size-2 rounded-sm bg-primary shadow-[0_0_7px_var(--primary)]" />
        <span className="font-medium tracking-[0.16em] text-foreground">admin · cost &amp; reporting</span>
        <span className="normal-case tracking-[0.04em] [@media(max-height:400px)]:hidden">spend, estimates, breakdowns, ROI, and cost configuration</span>
      </header>

      <Tabs value={segment} onValueChange={(value) => goSegment(value as Segment)} className="min-h-0 min-w-0 flex-1 flex-col overflow-hidden gap-0">
        <nav aria-label="cost page segments" className="flex min-w-0 flex-none overflow-x-auto overflow-y-hidden border-b border-border bg-muted/30 px-4 py-2 [@media(max-height:400px)]:py-1">
          <TabsList variant="line">
            {SEGMENTS.map((item) => (
              <TabsTrigger key={item} value={item}>{SEGMENT_LABEL[item]}</TabsTrigger>
            ))}
          </TabsList>
        </nav>

        <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden p-3">
          <TabsContent value="overview" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            <CostOverview dim={dim} onDim={applyDim} />
          </TabsContent>
          <TabsContent value="estimates" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            <CostEstimates onViewRoi={() => goSegment("overview")} />
          </TabsContent>
          <TabsContent value="detail" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            <CostDetail filters={detailFilters} onFilters={setDetailFilters} />
          </TabsContent>
          <TabsContent value="configs" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            <CostConfigs />
          </TabsContent>
        </main>
      </Tabs>
    </ConsoleWindow>
  );
}
