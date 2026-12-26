/**
 * KnowledgePage -- bespoke admin window over the platform RAG corpus
 * (KnowledgeEntryRecord + KnowledgeEntryEdge).
 *
 * Three panels, all backed by real endpoints, honest empty/loading/error:
 *   SEARCH          POST /platform/knowledge/search   (mutation)
 *   CORPUS STATS    GET  /platform/knowledge/stats    (query)
 *   ENTRIES BROWSER GET  /platform/knowledge/entries  (paged query)
 *
 * The panels live under ./knowledge/. Structured metadata renders via
 * <StructuredValue>, never as a raw JSON blob. Follows the DataPage
 * window-chrome convention: absolute-fill body + a footer strip that carries
 * the min / fullscreen / close controls the shell wired through
 * ModulePageProps.
 */

import { useState } from "react";
import type { JSX } from "react";

import { Plus } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { WindowChromeProps } from "../contract";
import { ConsoleWindow } from "../window";
import { EntriesPanel } from "./knowledge/EntriesPanel";
import { IngestModal } from "./knowledge/IngestModal";
import { SearchPanel } from "./knowledge/SearchPanel";
import { StatsPanel } from "./knowledge/StatsPanel";

export default function KnowledgePage(props: WindowChromeProps): JSX.Element {
  const {
    onBack,
    onMinimize,
    isFullscreen,
    onToggleFullscreen,
    windowId,
    title,
    isFocused,
    onFocus,
  } = props;
  const [ingestOpen, setIngestOpen] = useState(false);

  const statusStrip = (
    <>
      <Badge className="h-full rounded-none px-3 tracking-[0.14em]">admin · knowledge</Badge>
      <span className="flex items-center px-3 text-muted-foreground">
        KnowledgeEntryRecord · KnowledgeEntryEdge · retrieve_routed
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
      {ingestOpen ? <IngestModal onClose={() => setIngestOpen(false)} /> : null}
      <header className="flex flex-none flex-wrap items-center gap-2.5 border-b border-border bg-muted/50 px-3.5 py-2 text-[13px] uppercase tracking-[0.12em] text-muted-foreground">
        <span className="size-2 rounded-sm bg-primary shadow-[0_0_7px_var(--primary)]" />
        <span className="font-medium tracking-[0.16em] text-foreground">
          admin · knowledge
        </span>
        <span className="normal-case tracking-[0.04em] text-muted-foreground">
          platform RAG corpus — entries, retrieval, edges
        </span>
        <span className="flex-1" />
        <Button size="sm" onClick={() => setIngestOpen(true)}>
          <Plus aria-hidden="true" />
          operator note
        </Button>
      </header>

      <main className="grid min-h-0 flex-1 grid-rows-[minmax(260px,42%)_minmax(260px,58%)] gap-2.5 p-3">
        <div className="grid min-h-0 min-w-0 grid-cols-2 gap-3">
          <SearchPanel />
          <StatsPanel />
        </div>
        <EntriesPanel />
      </main>

    </ConsoleWindow>
  );
}
