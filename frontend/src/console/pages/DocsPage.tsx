/**
 * DocsPage -- read-only console window over the platform docs corpus.
 *
 *   GET /docs/topics             -- left rail (topics that exist on disk)
 *   GET /docs/topics/{slug}      -- right pane raw markdown body
 *
 * The dependency-free document renderer presents headings, prose, lists,
 * tables, links, quotes, and code with narrative typography. Exact code stays
 * in the canonical CodeBlock; raw markdown is never the default view.
 *
 * Follows the SandboxPage window-chrome convention: self-wraps in
 * <ConsoleWindow>, spreads ModulePageProps for the shell-provided
 * focus / minimize / close controls, header row with dot + display
 * title, two-pane body (topic rail | selected topic body).
 */

import { useEffect, useState } from "react";
import type { JSX, ReactNode } from "react";

import { ApiError } from "../../api/client";
import { useDocTopic, useDocTopics } from "../../api/docs";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "cn";
import type { WindowChromeProps } from "../contract";
import { ConsoleWindow } from "../window";
import CodeBlock from "./CodeBlock";

/* ------------------------------- styles ---------------------------------- */

const panelBox = "min-h-0 gap-0 overflow-hidden rounded-md bg-card/85 py-0";
const panelTitle = "flex flex-row items-center gap-2.5 border-b border-border bg-muted/30 px-3 py-2 font-mono text-xs uppercase tracking-[0.14em] text-muted-foreground";
const dot = "size-2 shrink-0 rounded-sm bg-primary shadow-[0_0_6px_var(--primary)]";
const scroll = "min-h-0 flex-1 overflow-auto";
const emptyNote = "min-h-32 flex-1 border-0 p-5 font-mono text-sm tracking-[0.04em]";
const docBody = "py-3";

/* ------------------------------- helpers --------------------------------- */

function errMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message || `HTTP ${err.status}`;
  if (err instanceof Error) return err.message;
  return String(err);
}

const INLINE_RE = /(`[^`\n]+`|\[[^\]\n]+\]\([^\s)]+\)|\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\n]+\*)/g;
const HEADING_RE = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
const FENCE_RE = /^\s*```\s*([^\s`]*)/;
const HR_RE = /^\s{0,3}((\*\s*){3,}|(-\s*){3,}|(_\s*){3,})$/;

function renderInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  INLINE_RE.lastIndex = 0;
  while ((match = INLINE_RE.exec(text)) !== null) {
    if (match.index > cursor) nodes.push(text.slice(cursor, match.index));
    const token = match[0];
    const key = `inline-${match.index}`;
    if (token.startsWith("`")) {
      nodes.push(<code className="rounded bg-muted px-1 font-mono text-[0.9em]" key={key}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith("[")) {
      const parts = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      const label = parts?.[1] ?? token;
      const href = parts?.[2] ?? "";
      let safeHref: string | null = null;
      if (href.startsWith("#")) safeHref = href;
      else {
        try {
          const url = new URL(href);
          if (url.protocol === "https:" || url.protocol === "http:") safeHref = url.toString();
        } catch {
          safeHref = null;
        }
      }
      nodes.push(safeHref ? (
        <a key={key} href={safeHref} target={safeHref.startsWith("#") ? undefined : "_blank"} rel="noreferrer" className="text-primary underline underline-offset-2">{label}</a>
      ) : (
        <span key={key}>{label} <code className="rounded bg-muted px-1 font-mono text-[0.9em]">{href}</code></span>
      ));
    } else if (token.startsWith("**") || token.startsWith("__")) {
      nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else {
      nodes.push(<em key={key}>{token.slice(1, -1)}</em>);
    }
    cursor = match.index + token.length;
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}

function renderHeading(level: number, id: string, text: string): JSX.Element {
  const children = renderInline(text);
  if (level === 1) return <h1 id={id} className="mx-0 mb-2 mt-4 px-4 text-2xl font-semibold">{children}</h1>;
  if (level === 2) return <h2 id={id} className="mx-0 mb-2 mt-4 px-4 text-xl font-semibold">{children}</h2>;
  if (level === 3) return <h3 id={id} className="mx-0 mb-1 mt-3 px-4 text-lg font-semibold">{children}</h3>;
  if (level === 4) return <h4 id={id} className="mx-0 mb-1 mt-3 px-4 text-base font-semibold">{children}</h4>;
  if (level === 5) return <h5 id={id} className="mx-0 mb-1 mt-3 px-4 text-sm font-semibold">{children}</h5>;
  return <h6 id={id} className="mx-0 mb-1 mt-3 px-4 text-sm font-semibold">{children}</h6>;
}

function tableCells(line: string): string[] {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return [];
  return trimmed.replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
}

function tableSeparator(line: string): boolean {
  const cells = tableCells(line);
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

function startsBlock(lines: string[], index: number): boolean {
  const line = lines[index] ?? "";
  return (
    HEADING_RE.test(line) ||
    FENCE_RE.test(line) ||
    HR_RE.test(line) ||
    /^\s*(?:[-+*]|\d+[.)])\s+/.test(line) ||
    /^\s*>/.test(line) ||
    /^ {4}\S/.test(line) ||
    (line.includes("|") && index + 1 < lines.length && tableSeparator(lines[index + 1] ?? ""))
  );
}

/** Dependency-free renderer for the console's CommonMark-style documents.
 * All text passes through React; links are restricted to HTTP(S) and anchors. */
function renderDocBody(text: string): JSX.Element[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out: JSX.Element[] = [];
  let index = 0;
  let key = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (!line.trim()) {
      index += 1;
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      out.push(<div key={`block-${key}`}>{renderHeading(heading[1].length, `docs-heading-${key}`, heading[2])}</div>);
      key += 1;
      index += 1;
      continue;
    }

    const fence = FENCE_RE.exec(line);
    if (fence) {
      const language = fence[1] || undefined;
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !/^\s*```\s*$/.test(lines[index] ?? "")) {
        code.push(lines[index] ?? "");
        index += 1;
      }
      if (index < lines.length) index += 1;
      out.push(<div className="my-3 px-4" key={`block-${key++}`}><CodeBlock code={code.join("\n")} language={language} /></div>);
      continue;
    }

    if (line.includes("|") && index + 1 < lines.length && tableSeparator(lines[index + 1] ?? "")) {
      const headers = tableCells(line);
      const rows: string[][] = [];
      index += 2;
      while (index < lines.length && (lines[index] ?? "").includes("|") && (lines[index] ?? "").trim()) {
        rows.push(tableCells(lines[index] ?? ""));
        index += 1;
      }
      out.push(
        <div className="mx-4 my-3 max-w-[calc(100%-2rem)] overflow-x-auto rounded-md border border-border" role="region" aria-label="Document table" tabIndex={0} key={`block-${key++}`}>
          <table className="w-full border-collapse text-sm">
            <caption className="sr-only">Table from the selected documentation topic</caption>
            <thead><tr>{headers.map((cell, cellIndex) => <th scope="col" className="border-b border-border bg-muted/50 px-3 py-2 text-left" key={cellIndex}>{renderInline(cell)}</th>)}</tr></thead>
            <tbody>{rows.map((row, rowIndex) => (
              <tr key={rowIndex}>{headers.map((_, cellIndex) => cellIndex === 0 ? (
                <th scope="row" className="border-b border-border px-3 py-2 text-left font-medium" key={cellIndex}>{renderInline(row[cellIndex] ?? "")}</th>
              ) : (
                <td className="border-b border-border px-3 py-2 align-top" key={cellIndex}>{renderInline(row[cellIndex] ?? "")}</td>
              ))}</tr>
            ))}</tbody>
          </table>
        </div>,
      );
      continue;
    }

    const listMatch = /^\s*([-+*]|\d+[.)])\s+(.+)$/.exec(line);
    if (listMatch) {
      const ordered = /^\d/.test(listMatch[1]);
      const items: string[] = [];
      while (index < lines.length) {
        const item = /^\s*([-+*]|\d+[.)])\s+(.+)$/.exec(lines[index] ?? "");
        if (!item || /^\d/.test(item[1]) !== ordered) break;
        items.push(item[2]);
        index += 1;
      }
      out.push(ordered ? (
        <ol className="my-2 list-decimal px-12" key={`block-${key++}`}>{items.map((item, itemIndex) => <li key={itemIndex}>{renderInline(item)}</li>)}</ol>
      ) : (
        <ul className="my-2 list-disc px-12" key={`block-${key++}`}>{items.map((item, itemIndex) => <li key={itemIndex}>{renderInline(item)}</li>)}</ul>
      ));
      continue;
    }

    if (/^\s*>/.test(line)) {
      const quote: string[] = [];
      while (index < lines.length && /^\s*>/.test(lines[index] ?? "")) {
        quote.push((lines[index] ?? "").replace(/^\s*>\s?/, ""));
        index += 1;
      }
      out.push(<blockquote className="mx-4 my-3 border-l-2 border-primary pl-3 text-muted-foreground" key={`block-${key++}`}><p>{renderInline(quote.join(" "))}</p></blockquote>);
      continue;
    }

    if (HR_RE.test(line)) {
      out.push(<hr className="mx-4 my-4 border-border" key={`block-${key++}`} />);
      index += 1;
      continue;
    }

    if (/^ {4}\S/.test(line)) {
      const code: string[] = [];
      while (index < lines.length && (/^ {4}/.test(lines[index] ?? "") || !(lines[index] ?? "").trim())) {
        code.push((lines[index] ?? "").slice(4));
        index += 1;
      }
      out.push(<div className="my-3 px-4" key={`block-${key++}`}><CodeBlock code={code.join("\n")} /></div>);
      continue;
    }

    const paragraph = [line.trim()];
    index += 1;
    while (index < lines.length && (lines[index] ?? "").trim() && !startsBlock(lines, index)) {
      paragraph.push((lines[index] ?? "").trim());
      index += 1;
    }
    out.push(<p className="mx-0 my-2 px-4 leading-relaxed" key={`block-${key++}`}>{renderInline(paragraph.join(" "))}</p>);
  }
  return out;
}

/* --------------------------------- page ---------------------------------- */

export default function DocsPage(props: WindowChromeProps): JSX.Element {
  const {
    windowId,
    title,
    isFocused,
    isFullscreen,
    onFocus,
    onBack,
    onMinimize,
    onToggleFullscreen,
  } = props;

  const topics = useDocTopics();
  const [selected, setSelected] = useState<string | null>(null);

  // Auto-select the first topic once the list resolves so the right pane
  // is never blank when a topic is available. Only fires on the initial
  // load; a manual click always wins after that.
  useEffect(() => {
    if (selected === null && topics.data && topics.data.length > 0) {
      setSelected(topics.data[0].slug);
    }
  }, [topics.data, selected]);

  const body = useDocTopic(selected);

  const rail = (
    <Card className={cn(panelBox, "w-56 shrink-0")}>
      <CardHeader className={panelTitle}>
        <span className={dot} aria-hidden="true" />
        <CardTitle className="text-foreground">topics</CardTitle>
      </CardHeader>
      <CardContent className={cn(scroll, "px-0")}>
        {topics.isLoading ? (
          <div className="flex items-center justify-center gap-2 p-5 font-mono text-sm text-muted-foreground" aria-busy="true"><Spinner /><span>loading topics</span></div>
        ) : topics.isError ? (
          <Alert variant="destructive" className="m-3"><AlertTitle>{errMessage(topics.error)}</AlertTitle></Alert>
        ) : !topics.data || topics.data.length === 0 ? (
          <Empty className={emptyNote}><EmptyHeader><EmptyTitle>no docs available</EmptyTitle></EmptyHeader></Empty>
        ) : (
          topics.data.map((t) => {
            const active = t.slug === selected;
            return (
              <Button
                key={t.slug}
                type="button"
                variant={active ? "secondary" : "ghost"}
                aria-pressed={active}
                className="h-auto w-full justify-start rounded-none border-b border-border px-3 py-[7px] text-left font-mono text-sm tracking-[0.04em]"
                onClick={() => setSelected(t.slug)}
              >
                {t.title}
              </Button>
            );
          })
        )}
      </CardContent>
    </Card>
  );

  const bodyPane = (
    <Card className={cn(panelBox, "min-w-0 flex-1")}>
      <CardHeader className={panelTitle}>
        <span className={dot} aria-hidden="true" />
        <CardTitle className="text-foreground">{body.data?.title ?? (selected ?? "document")}</CardTitle>
        <span className="flex-1" />
        {selected ? <span className="normal-case tracking-[0.04em] text-muted-foreground">{selected}</span> : null}
      </CardHeader>
      <CardContent className={cn(scroll, "px-0")}>
        {!selected ? (
          <Empty className={emptyNote}><EmptyHeader><EmptyTitle>select a topic</EmptyTitle></EmptyHeader></Empty>
        ) : body.isLoading ? (
          <div className="flex items-center justify-center gap-2 p-5 font-mono text-sm text-muted-foreground" aria-busy="true"><Spinner /><span>loading document</span></div>
        ) : body.isError ? (
          <Alert variant="destructive" className="m-3"><AlertTitle>{errMessage(body.error)}</AlertTitle></Alert>
        ) : body.data ? (
          <div className={docBody}>{renderDocBody(body.data.body)}</div>
        ) : (
          <Empty className={emptyNote}><EmptyHeader><EmptyTitle>no content</EmptyTitle></EmptyHeader></Empty>
        )}
      </CardContent>
    </Card>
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
    >
      <header className="flex shrink-0 items-center gap-2.5 border-b border-border bg-card px-3.5 py-2 text-sm uppercase tracking-[0.12em] text-muted-foreground">
        <span className="size-2.5 rounded-sm bg-primary shadow-[0_0_7px_var(--primary)]" aria-hidden="true" />
        <span className="font-[var(--font-display)] tracking-[0.16em] text-foreground">docs</span>
        <span className="normal-case tracking-[0.04em] text-muted-foreground">platform reference &mdash; read-only</span>
      </header>
      <main className="flex min-h-0 flex-1 gap-2.5 bg-background p-3 text-foreground">
        {rail}
        {bodyPane}
      </main>
    </ConsoleWindow>
  );
}
