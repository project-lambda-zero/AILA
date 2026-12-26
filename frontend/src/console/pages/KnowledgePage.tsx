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

import type { WindowChromeProps } from "../contract";
import { ConsoleWindow } from "../window";
import { EntriesPanel } from "./knowledge/EntriesPanel";
import { IngestModal } from "./knowledge/IngestModal";
import { SearchPanel } from "./knowledge/SearchPanel";
import { StatsPanel } from "./knowledge/StatsPanel";

import "./knowledge/knowledge.css";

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
      <span className="knowledge-status-label">admin</span>
      <span className="knowledge-status-item">knowledge</span>
      <span className="knowledge-status-item"><code>KnowledgeEntryRecord</code></span>
      <span className="knowledge-status-item"><code>KnowledgeEntryEdge</code></span>
      <span className="knowledge-status-item"><code>retrieve_routed</code></span>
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
      {ingestOpen ? <IngestModal onClose={() => setIngestOpen(false)} /> : null}
      <header className="knowledge-page-header">
        <div>
          <h1 data-page-heading>Knowledge</h1>
          <p>Platform retrieval corpus, entries, and relationships</p>
        </div>
        <button type="button" className="knowledge-button knowledge-button--primary" onClick={() => setIngestOpen(true)}>
          Add operator note
        </button>
      </header>

      <main className="knowledge-page">
        <div className="knowledge-overview">
          <SearchPanel />
          <StatsPanel />
        </div>
        <EntriesPanel />
      </main>

    </ConsoleWindow>
  );
}
