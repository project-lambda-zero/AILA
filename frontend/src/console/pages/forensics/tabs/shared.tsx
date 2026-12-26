/**
 * Shared scaffolding for the forensics project tabs: tab props, the
 * loading/error/empty state line, the table + detail split layout, filter
 * labels, the timeline confidence options, and the Bearer-authenticated
 * download button.
 */
import type { JSX, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";

import { useMutation } from "@tanstack/react-query";

import { downloadForensicsFile } from "../../../../api/forensics";
import { apiErrDetail, asRecord } from "../../../../api/parse";
import { css } from "../../../css";
import { toast } from "../../../toast";
import { QueryState } from "../../../ui/QueryState";
import { Panel } from "../../../ui/Panel";
import { CtlBtn, KV } from "../panels";

export interface TabProps {
  projectId: string;
  /** Sub-route callback shared with the page-level router (opens the
   *  Investigations drill-down via `section="inv:<id>"`). */
  onOpenInvestigation: (investigationId: string) => void;
}

/** Loading / error / empty placeholder for a tab query, or `null` when the
 * table should render. A plain function (not a component) so callers can
 * write `queryState(...) ?? <DataTable ... />`. */
export function queryState(
  q: { isLoading: boolean; isError: boolean; error: unknown; refetch: () => unknown },
  emptyLabel: string,
  endpoint: string,
  empty: boolean,
): JSX.Element | null {
  if (!q.isLoading && !q.isError && !empty) return null;
  const message = q.error instanceof Error ? q.error.message : "Request failed";
  return (
    <QueryState
      loading={q.isLoading}
      error={q.isError ? new Error(`Could not load ${endpoint}: ${message}`) : null}
      empty={!q.isLoading && !q.isError && empty}
      emptyTitle={emptyLabel}
      emptyText="No records matched this view."
      onRetry={q.isError ? () => { void q.refetch(); } : undefined}
    />
  );
}

export const CONF_OPTIONS = [
  { value: "low", label: "low (any event-time)" },
  { value: "medium", label: "medium (default)" },
  { value: "high", label: "high (confirmed only)" },
];

/** Uppercase section caption used above detail sub-blocks. */
export const detailCaption = css(
  "font-size:var(--text-meta,0.75rem);font-weight:600;line-height:1.4;color:var(--text-muted);margin:8px 0 4px;",
);

/** Download control: fetches `path` with the Bearer token, shows a pending
 * label while the request runs, and toasts the backend detail on failure. */
export function DownloadBtn({
  path,
  filename,
  label,
  tone = "muted",
  disabled,
  ariaLabel,
}: {
  path: string;
  filename: string;
  label: string;
  tone?: "accent" | "muted";
  disabled?: boolean;
  ariaLabel?: string;
}): JSX.Element {
  const m = useMutation({
    mutationFn: () => downloadForensicsFile(path, filename),
    onError: (e) => toast.fail("download", apiErrDetail(e)),
  });
  return (
    <CtlBtn
      label={m.isPending ? "downloading\u2026" : label}
      title={filename}
      ariaLabel={ariaLabel}
      tone={tone}
      onClick={() => m.mutate()}
      disabled={disabled || m.isPending}
    />
  );
}

export function TableWithDetail<R>({
  title,
  tag,
  right,
  filters,
  table,
  detail,
  onClose,
  detailRenderer,
}: {
  title: string;
  tag?: string;
  right?: ReactNode;
  filters?: ReactNode;
  table: ReactNode;
  detail: R | null;
  onClose: () => void;
  detailRenderer?: (row: R) => ReactNode;
}): JSX.Element {
  const showDetail = detail !== null && detail !== undefined;
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  const hadDetail = useRef(false);
  const [singlePane, setSinglePane] = useState(false);

  useEffect(() => {
    const node = rootRef.current;
    if (!node) return;
    const update = (width: number) => setSinglePane(width < 760);
    update(node.getBoundingClientRect().width);
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver((entries) => update(entries[0]?.contentRect.width ?? node.clientWidth));
      observer.observe(node);
      return () => observer.disconnect();
    }
    const onResize = () => update(node.clientWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    if (showDetail && singlePane && !hadDetail.current) detailRef.current?.focus();
    if (!showDetail && hadDetail.current) listRef.current?.focus();
    hadDetail.current = showDetail;
  }, [showDetail, singlePane]);

  return (
    <div ref={rootRef} style={css("flex:1;min-height:0;min-width:0;display:flex;gap:12px;flex-direction:column;")}>
      {filters ? (
        <div
          style={css(
            "display:flex;flex-wrap:wrap;gap:12px;align-items:end;padding:12px;border:1px solid var(--border);border-radius:var(--radius-md,3px);background:var(--surface-card);",
          )}
        >
          {filters}
        </div>
      ) : null}
      <div
        style={css(
          `flex:1;min-height:0;min-width:0;display:grid;grid-template-columns:${showDetail && !singlePane ? "repeat(2,minmax(0,1fr))" : "minmax(0,1fr)"};gap:12px;align-items:stretch;`,
        )}
      >
        {!showDetail || !singlePane ? (
          <div ref={listRef} tabIndex={-1} style={css("min-width:0;min-height:0;display:flex;")}>
            <Panel title={title} eyebrow={tag || undefined} actions={right} className="forensics-panel">
              {table}
            </Panel>
          </div>
        ) : null}
        {showDetail ? (
          <div ref={detailRef} tabIndex={-1} style={css("min-width:0;min-height:0;display:flex;")}>
            <Panel title={`${title} details`} actions={<CtlBtn label="Back to list" onClick={onClose} />} className="forensics-panel">
              {detailRenderer && detail
                ? detailRenderer(detail)
                : detail
                  ? <KV entries={Object.entries(asRecord(detail) ?? {})} />
                  : null}
            </Panel>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function FilterField({ label, children }: { label: string; children: ReactNode }): JSX.Element {
  return (
    <label style={css("display:flex;flex:1 1 10rem;flex-direction:column;gap:4px;min-width:min(100%,8rem);max-width:100%;font-size:var(--text-body,0.875rem);")}>
      <span style={css("font-weight:600;line-height:1.4;color:var(--text-muted);")}>{label}</span>
      {children}
    </label>
  );
}
