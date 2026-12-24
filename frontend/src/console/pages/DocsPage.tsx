/**
 * DocsPage -- read-only console window over the platform docs corpus.
 *
 *   GET /docs/topics             -- left rail (topics that exist on disk)
 *   GET /docs/topics/{slug}      -- right pane raw markdown body
 *
 * v1 renders the raw markdown text inside a mono <pre>. No markdown
 * renderer is currently in the workspace (react-markdown / marked /
 * markdown-it / remark are all absent from frontend/package.json) and
 * the slice ships with no new dependencies. A future renderer can be
 * dropped in without touching the fetch layer.
 *
 * Follows the SandboxPage window-chrome convention: self-wraps in
 * <ConsoleWindow>, spreads ModulePageProps for the shell-provided
 * focus / minimize / close controls, header row with dot + display
 * title, two-pane body (topic rail | selected topic body).
 */

import { useEffect, useState } from "react";
import type { JSX } from "react";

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

/* ------------------------------- styles ---------------------------------- */

const panelBox = "min-h-0 gap-0 overflow-hidden rounded-md bg-card/85 py-0";
const panelTitle = "flex flex-row items-center gap-2.5 border-b border-border bg-muted/30 px-3 py-2 font-mono text-xs uppercase tracking-[0.14em] text-muted-foreground";
const dot = "size-2 shrink-0 rounded-sm bg-primary shadow-[0_0_6px_var(--primary)]";
const scroll = "min-h-0 flex-1 overflow-auto";
const emptyNote = "min-h-32 flex-1 border-0 p-5 font-mono text-sm tracking-[0.04em]";
const monoBlock = "m-0 whitespace-pre-wrap break-words px-4 py-0 font-mono text-sm leading-relaxed text-foreground";
const docBody = "py-3";
const HEADING_CLASSES = [
  "",
  "mx-0 mb-1 mt-4 px-4 font-[var(--font-display)] text-[17px] font-semibold tracking-[0.02em] text-foreground",
  "mx-0 mb-1 mt-4 px-4 font-[var(--font-display)] text-[15px] font-semibold tracking-[0.02em] text-foreground",
  "mx-0 mb-1 mt-3 px-4 font-[var(--font-display)] text-[13.5px] font-semibold tracking-[0.02em] text-foreground",
  "mx-0 mb-1 mt-3 px-4 font-[var(--font-display)] text-[12.5px] font-semibold tracking-[0.02em] text-foreground",
  "mx-0 mb-1 mt-3 px-4 font-[var(--font-display)] text-xs font-semibold tracking-[0.02em] text-foreground",
  "mx-0 mb-1 mt-3 px-4 font-[var(--font-display)] text-sm font-semibold tracking-[0.02em] text-foreground",
] as const;

/* ------------------------------- helpers --------------------------------- */

function errMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message || `HTTP ${err.status}`;
  if (err instanceof Error) return err.message;
  return String(err);
}

const HEADING_RE = /^(#{1,6})\s+(.*)$/;

// No markdown renderer ships in the workspace (docs-page.md req 29: no new dep
// for v1), so the body renders as a monospace pre-block with a heading pass:
// ATX `#`-prefixed lines lift into the display face; every other line stays
// verbatim so code blocks and indentation survive.
function renderDocBody(text: string): JSX.Element[] {
  const out: JSX.Element[] = [];
  let buf: string[] = [];
  let key = 0;
  const flush = (): void => {
    if (buf.length === 0) return;
    out.push(
      <pre key={`t${key++}`} className={monoBlock}>
        {buf.join("\n")}
      </pre>,
    );
    buf = [];
  };
  for (const line of text.split("\n")) {
    const m = HEADING_RE.exec(line);
    if (m) {
      flush();
      out.push(
        <div key={`h${key++}`} className={HEADING_CLASSES[m[1].length]}>
          {m[2]}
        </div>,
      );
    } else {
      buf.push(line);
    }
  }
  flush();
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
