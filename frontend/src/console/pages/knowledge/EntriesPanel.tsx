/** The knowledge ENTRIES BROWSER panel: GET /platform/knowledge/entries
 * (paged) with namespace/source/content filters, operator-note quick chips,
 * and the in-panel entry detail. */

import {
  Button,
  InlineLoading,
  InlineNotification,
  Pagination,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from "@carbon/react";
import { useState } from "react";
import type { ChangeEvent, FormEvent, JSX, KeyboardEvent } from "react";

import { useKnowledgeEntries } from "../../../api/knowledge";
import type { KnowledgeEntry } from "../../../api/knowledge";
import { css } from "../../css";
import StructuredValue from "../StructuredValue";
import { ContentBody, ellipsize, fmtInt } from "./helpers";
import {
  btnGhost,
  btnPrimary,
  chip,
  chipAccent,
  chipFaint,
  dot,
  inputStyle,
  kvGrid,
  kvLabel,
  kvVal,
  labelStyle,
  PAGE_SIZE,
  pad,
  panelBox,
  panelTitle,
  scroll,
} from "./styles";

interface EntriesFilters {
  namespace: string;
  source_type: string;
  q: string;
}

function activateEntryRow(event: KeyboardEvent<HTMLTableRowElement>, activate: () => void): void {
  if (event.target !== event.currentTarget) return;
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    activate();
  }
}

export function EntriesPanel(): JSX.Element {
  const [filters, setFilters] = useState<EntriesFilters>({ namespace: "", source_type: "", q: "" });
  const [applied, setApplied] = useState<EntriesFilters>({ namespace: "", source_type: "", q: "" });
  const [offset, setOffset] = useState(0);
  const [sel, setSel] = useState<KnowledgeEntry | null>(null);

  const q = useKnowledgeEntries({
    namespace: applied.namespace || undefined,
    source_type: applied.source_type || undefined,
    q: applied.q || undefined,
    limit: PAGE_SIZE,
    offset,
  });

  const applyFilters = (e: FormEvent<HTMLFormElement>): void => {
    e.preventDefault();
    setApplied({ ...filters });
    setOffset(0);
    setSel(null);
  };

  const clearFilters = (): void => {
    setFilters({ namespace: "", source_type: "", q: "" });
    setApplied({ namespace: "", source_type: "", q: "" });
    setOffset(0);
    setSel(null);
  };

  const items = q.data?.items ?? [];
  const total = q.data?.total ?? 0;
  const pageStart = total === 0 ? 0 : offset + 1;
  const pageEnd = offset + items.length;

  return (
    <div style={panelBox}>
      <div style={panelTitle}>
        <span style={dot} />
        <span style={css("color:var(--text-primary);")}>entries</span>
        <span style={css("flex:1;")} />
        <span style={css("color:var(--text-faint);text-transform:none;letter-spacing:0.04em;")}>
          {q.isPending && !q.data
            ? "Loading…"
            : q.isError && !q.data
              ? "Entries unavailable"
              : total === 0
                ? "0 entries"
                : `${pageStart}\u2013${pageEnd} of ${fmtInt(total)}`}
        </span>
      </div>
      <div style={{ ...pad, display: "flex", flexDirection: "column", gap: "calc(var(--space-1) * 2.5)", minHeight: 0, flex: 1 }}>
        <div style={css("display:flex;align-items:center;gap:calc(var(--space-1) * 1.5);flex-wrap:wrap;")}>
          <span style={css("font-family:var(--font-mono);font-size:12px;letter-spacing:0.12em;text-transform:uppercase;color:var(--text-faint);")}>
            operator notes
          </span>
          {[
            { label: "vr", ns: "vr.operator_note." },
            { label: "malware", ns: "malware.operator_note." },
          ].map((qf) => {
            const active = applied.namespace === `${qf.ns}*`;
            return (
              <button
                key={qf.ns}
                type="button"
                style={{ ...(active ? chipAccent : chip), minHeight: "var(--control-h)", fontSize: "13px" }}
                onClick={() => {
                  const nf = { namespace: `${qf.ns}*`, source_type: "", q: "" };
                  setFilters(nf);
                  setApplied(nf);
                  setOffset(0);
                  setSel(null);
                }}
              >
                {qf.label}
              </button>
            );
          })}
        </div>
        <form onSubmit={applyFilters} style={css("display:grid;grid-template-columns:1fr 1fr 2fr auto auto;gap:var(--space-2);align-items:end;")}>
          <label style={labelStyle}>
            namespace
            <input
              type="text"
              value={filters.namespace}
              onChange={(e: ChangeEvent<HTMLInputElement>) => setFilters((f) => ({ ...f, namespace: e.target.value }))}
              placeholder="exact or prefix"
              style={inputStyle}
              autoComplete="off"
            />
          </label>
          <label style={labelStyle}>
            source type
            <input
              type="text"
              value={filters.source_type}
              onChange={(e: ChangeEvent<HTMLInputElement>) => setFilters((f) => ({ ...f, source_type: e.target.value }))}
              style={inputStyle}
              autoComplete="off"
            />
          </label>
          <label style={labelStyle}>
            content search
            <input
              type="text"
              value={filters.q}
              onChange={(e: ChangeEvent<HTMLInputElement>) => setFilters((f) => ({ ...f, q: e.target.value }))}
              placeholder="substring / tsquery"
              style={inputStyle}
              autoComplete="off"
            />
          </label>
          <button type="submit" style={btnPrimary}>apply</button>
          <button type="button" onClick={clearFilters} style={btnGhost}>reset</button>
        </form>

        <div style={{ ...panelBox, flex: 1, minHeight: 0 }}>
          <div style={{ ...scroll }}>
            {q.isPending && !q.data ? (
              <InlineLoading status="active" description="Loading entries…" />
            ) : q.isError ? (
              <div style={css("display:flex;flex-direction:column;align-items:flex-start;gap:var(--space-2);")}>
                <InlineNotification
                  kind="error"
                  role="alert"
                  lowContrast
                  hideCloseButton
                  title="Could not load knowledge entries"
                  subtitle={`/platform/knowledge/entries — ${q.error instanceof Error ? q.error.message : "request failed"}`}
                />
                <Button kind="ghost" size="sm" onClick={() => void q.refetch()}>Retry</Button>
              </div>
            ) : items.length === 0 ? (
              <InlineNotification
                kind="info"
                lowContrast
                hideCloseButton
                title="No entries match these filters."
              />
            ) : (
              <TableContainer
                title="Knowledge entries"
                role="region"
                aria-label="Knowledge entries"
                tabIndex={0}
                style={{ maxWidth: "100%", minWidth: 0, overflowX: "auto" }}
              >
                <Table size="sm">
                  <TableHead>
                    <TableRow>
                      <TableHeader scope="col">Namespace</TableHeader>
                      <TableHeader scope="col">Source</TableHeader>
                      <TableHeader scope="col">Model</TableHeader>
                      <TableHeader scope="col">Content</TableHeader>
                      <TableHeader scope="col">Created</TableHeader>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {items.map((row) => {
                      const active = sel?.id === row.id;
                      const activate = () => setSel((cur) => (cur?.id === row.id ? null : row));
                      return (
                        <TableRow
                          key={row.id}
                          isSelected={active}
                          aria-selected={active}
                          tabIndex={0}
                          onClick={activate}
                          onKeyDown={(event) => activateEntryRow(event, activate)}
                          style={{ cursor: "pointer" }}
                        >
                          <TableCell title={row.namespace}>{row.namespace || "\u2014"}</TableCell>
                          <TableCell>{row.source_type ?? "\u2014"}</TableCell>
                          <TableCell title={row.model_id ?? undefined}>{row.model_id ?? "\u2014"}</TableCell>
                          <TableCell>{ellipsize(row.content ?? "", 140)}</TableCell>
                          <TableCell>{row.created_at ?? "\u2014"}</TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </TableContainer>
            )}
          </div>
        </div>

        {q.data ? (
          <Pagination
            page={Math.floor(offset / PAGE_SIZE) + 1}
            pageSize={PAGE_SIZE}
            pageSizes={[PAGE_SIZE]}
            totalItems={total}
            itemsPerPageText="Entries per page"
            onChange={({ page }) => setOffset((page - 1) * PAGE_SIZE)}
          />
        ) : null}

        {sel ? <EntryDetail entry={sel} onClose={() => setSel(null)} /> : null}
      </div>
    </div>
  );
}

function EntryDetail({ entry, onClose }: { entry: KnowledgeEntry; onClose: () => void }): JSX.Element {
  return (
    <div style={{ ...panelBox, flex: "0 0 auto", maxHeight: 360 }}>
      <div style={panelTitle}>
        <span style={dot} />
        <span style={css("color:var(--text-primary);")}>entry detail</span>
        <span style={css("flex:1;")} />
        <span style={css("font-family:var(--font-mono);font-size:12px;color:var(--text-faint);letter-spacing:0.04em;")}>
          {entry.id}
        </span>
        <button
          type="button"
          onClick={onClose}
          style={css("background:transparent;border:0;color:var(--text-faint);cursor:pointer;min-width:var(--control-h);min-height:var(--control-h);display:inline-flex;align-items:center;justify-content:center;font-size:13px;margin-left:calc(var(--space-1) * 1.5);")}
          title="close detail"
        >
          {"\u2715"}
        </button>
      </div>
      <div style={{ ...scroll, ...pad }}>
        <div style={kvGrid}>
          <span style={kvLabel}>namespace</span>
          <span style={kvVal}>
            <span style={chip}>{entry.namespace || "\u2014"}</span>
          </span>
          <span style={kvLabel}>source type</span>
          <span style={kvVal}>{entry.source_type ? <span style={chipAccent}>{entry.source_type}</span> : "\u2014"}</span>
          <span style={kvLabel}>model</span>
          <span style={kvVal}>{entry.model_id ? <span style={chipFaint}>{entry.model_id}</span> : "\u2014"}</span>
          <span style={kvLabel}>created</span>
          <span style={kvVal}>{entry.created_at ?? "\u2014"}</span>
          <span style={kvLabel}>content</span>
          <span style={kvVal}>
            <ContentBody text={entry.content ?? ""} />
          </span>
          <span style={kvLabel}>metadata</span>
          <span style={kvVal}>
            <StructuredValue value={entry.entry_metadata ?? null} />
          </span>
        </div>
      </div>
    </div>
  );
}
