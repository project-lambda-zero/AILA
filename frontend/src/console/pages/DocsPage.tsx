/**
 * DocsPage -- read-only console window over the platform docs corpus.
 *
 *   GET /docs/topics             -- left rail (topics that exist on disk)
 *   GET /docs/topics/{slug}      -- selected topic body
 *
 * The dependency-free document renderer presents headings, prose, lists,
 * tables, links, quotes, and code with narrative typography. Exact code stays
 * in the canonical CodeBlock; raw markdown is never the default view.
 *
 * Follows the SandboxPage window-chrome convention: self-wraps in
 * <ConsoleWindow>, uses the shell-provided focus / minimize / close controls,
 * and keeps document navigation beside a readable prose surface.
 */

import { useEffect, useMemo, useState } from "react";
import type { JSX, ReactNode } from "react";

import { useDocTopic, useDocTopics } from "../../api/docs";
import type { WindowChromeProps } from "../contract";
import { Panel, QueryState } from "../ui";
import { ConsoleWindow } from "../window";
import CodeBlock from "./CodeBlock";

import "./DocsPage.css";

/* ------------------------------- helpers --------------------------------- */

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
      nodes.push(<code className="docs-inline-code" key={key}>{token.slice(1, -1)}</code>);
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
        <a key={key} href={safeHref} target={safeHref.startsWith("#") ? undefined : "_blank"} rel="noreferrer">{label}</a>
      ) : (
        <span key={key}>{label} <code className="docs-inline-code">{href}</code></span>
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
  if (level === 1) return <h1 id={id}>{children}</h1>;
  if (level === 2) return <h2 id={id}>{children}</h2>;
  if (level === 3) return <h3 id={id}>{children}</h3>;
  if (level === 4) return <h4 id={id}>{children}</h4>;
  if (level === 5) return <h5 id={id}>{children}</h5>;
  return <h6 id={id}>{children}</h6>;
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
 * It supports the corpus's headings, prose, links, lists, quotes, tables, and
 * fenced/indented code while rendering all text through React (never HTML
 * injection). Unsupported markup remains visible text rather than being
 * silently discarded. */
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
      out.push(<div className="docs-code" key={`block-${key++}`}><CodeBlock code={code.join("\n")} language={language} /></div>);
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
        <div className="docs-table-region" role="region" aria-label="Document table" tabIndex={0} key={`block-${key++}`}>
          <table>
            <caption className="ui-sr-only">Table from the selected documentation topic</caption>
            <thead><tr>{headers.map((cell, cellIndex) => <th scope="col" key={cellIndex}>{renderInline(cell)}</th>)}</tr></thead>
            <tbody>{rows.map((row, rowIndex) => (
              <tr key={rowIndex}>{headers.map((_, cellIndex) => cellIndex === 0 ? (
                <th scope="row" key={cellIndex}>{renderInline(row[cellIndex] ?? "")}</th>
              ) : (
                <td key={cellIndex}>{renderInline(row[cellIndex] ?? "")}</td>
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
        <ol key={`block-${key++}`}>{items.map((item, itemIndex) => <li key={itemIndex}>{renderInline(item)}</li>)}</ol>
      ) : (
        <ul key={`block-${key++}`}>{items.map((item, itemIndex) => <li key={itemIndex}>{renderInline(item)}</li>)}</ul>
      ));
      continue;
    }

    if (/^\s*>/.test(line)) {
      const quote: string[] = [];
      while (index < lines.length && /^\s*>/.test(lines[index] ?? "")) {
        quote.push((lines[index] ?? "").replace(/^\s*>\s?/, ""));
        index += 1;
      }
      out.push(<blockquote key={`block-${key++}`}><p>{renderInline(quote.join(" "))}</p></blockquote>);
      continue;
    }

    if (HR_RE.test(line)) {
      out.push(<hr key={`block-${key++}`} />);
      index += 1;
      continue;
    }

    if (/^ {4}\S/.test(line)) {
      const code: string[] = [];
      while (index < lines.length && (/^ {4}/.test(lines[index] ?? "") || !(lines[index] ?? "").trim())) {
        code.push((lines[index] ?? "").slice(4));
        index += 1;
      }
      out.push(<div className="docs-code" key={`block-${key++}`}><CodeBlock code={code.join("\n")} /></div>);
      continue;
    }

    const paragraph = [line.trim()];
    index += 1;
    while (index < lines.length && (lines[index] ?? "").trim() && !startsBlock(lines, index)) {
      paragraph.push((lines[index] ?? "").trim());
      index += 1;
    }
    out.push(<p key={`block-${key++}`}>{renderInline(paragraph.join(" "))}</p>);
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
  const renderedBody = useMemo(() => renderDocBody(body.data?.body ?? ""), [body.data?.body]);

  const rail = (
    <Panel className="docs-nav-panel" title="Topics" padding="none">
      <QueryState
        loading={topics.isLoading}
        error={topics.isError ? topics.error : null}
        empty={!topics.isLoading && !topics.isError && (!topics.data || topics.data.length === 0)}
        emptyTitle="No documentation available"
        emptyText="No documentation topics were returned by the platform."
        onRetry={() => void topics.refetch()}
      >
        <nav className="docs-topic-nav" aria-label="Documentation topics">
          <ul>
            {(topics.data ?? []).map((topic) => {
              const active = topic.slug === selected;
              return (
                <li key={topic.slug}>
                  <button
                    type="button"
                    className="docs-topic-button"
                    aria-current={active ? "page" : undefined}
                    onClick={() => setSelected(topic.slug)}
                  >
                    {topic.title}
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>
      </QueryState>
    </Panel>
  );

  const bodyPane = (
    <Panel
      className="docs-document-panel"
      title={body.data?.title ?? "Document"}
      eyebrow={selected ? <code>{selected}</code> : undefined}
      padding="none"
    >
      {!selected ? (
        <QueryState empty emptyTitle="Select a topic" emptyText="Choose a documentation topic to read it here." />
      ) : (
        <QueryState
          loading={body.isLoading}
          error={body.isError ? body.error : null}
          empty={!body.isLoading && !body.isError && (!body.data || !body.data.body.trim())}
          emptyTitle="This document is empty"
          emptyText="The selected topic has no content."
          onRetry={() => void body.refetch()}
        >
          {body.data ? (
            <div key={body.data.slug}>
              <article className="docs-prose">{renderedBody}</article>
              <details className="docs-source">
                <summary>Raw Markdown</summary>
                <CodeBlock code={body.data.body} language="markdown" />
              </details>
            </div>
          ) : null}
        </QueryState>
      )}
    </Panel>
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
      <header className="docs-page-header">
        <h1 data-page-heading>Platform documentation</h1>
        <p>Read-only reference for console and platform operation</p>
      </header>
      <div className="docs-container">
        <main className="docs-layout">
          {rail}
          {bodyPane}
        </main>
      </div>
    </ConsoleWindow>
  );
}
