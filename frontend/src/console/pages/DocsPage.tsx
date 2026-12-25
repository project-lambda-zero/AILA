/**
 * DocsPage -- read-only console window over the platform docs corpus.
 *
 *   GET /docs/topics             -- left rail (topics that exist on disk)
 *   GET /docs/topics/{slug}      -- right pane raw markdown body
 *
 * Markdown is rendered with the console's existing GFM renderer. Links to
 * other catalog topics stay inside this window; external links open safely
 * in a separate tab.
 *
 * Follows the SandboxPage window-chrome convention: self-wraps in
 * <ConsoleWindow>, spreads ModulePageProps for the shell-provided
 * focus / minimize / close controls, header row with dot + display
 * title, two-pane body (topic rail | selected topic body).
 */

import { isValidElement, useCallback, useEffect, useMemo, useState } from "react";
import type { ComponentProps, JSX, ReactNode } from "react";
import { TextMessagePartProvider } from "@assistant-ui/react";

import { MarkdownText } from "@/components/assistant-ui/elements/markdown-text";
import { ApiError } from "../../api/client";
import type { DocTopic } from "../../api/docs";
import { useDocTopic, useDocTopics } from "../../api/docs";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
const docBody = "px-4 py-3 text-sm";

/* ------------------------------- helpers --------------------------------- */

function errMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message || `HTTP ${err.status}`;
  if (err instanceof Error) return err.message;
  return String(err);
}

function nodeText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return nodeText(node.props.children);
  return "";
}

function headingId(children: ReactNode): string {
  return nodeText(children).trim().toLowerCase().replace(/[^a-z0-9\s-]/g, "").replace(/[\s-]+/g, "-");
}

function docHeading(Tag: "h1" | "h2" | "h3" | "h4" | "h5" | "h6", classes: string) {
  return function DocHeading({ children, className, id, ...props }: ComponentProps<"h1">): JSX.Element {
    return <Tag id={id ?? headingId(children)} className={cn(classes, className)} {...props}>{children}</Tag>;
  };
}

function linkedTopic(href: string, topics: DocTopic[]): { slug: string; hash: string } | null {
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href)) return null;
  const match = /^(.*\.md)(#[^\s]+)?$/i.exec(href);
  if (!match) return null;
  const filename = match[1].split("/").pop()?.toLowerCase() ?? "";
  const stem = filename.slice(0, -3).replace(/_/g, "-");
  const slug = stem === "quickstart" ? "quick-start" : stem;
  return topics.some((topic) => topic.slug === slug) ? { slug, hash: match[2] ?? "" } : null;
}

type MarkdownComponents = NonNullable<ComponentProps<typeof MarkdownText>["components"]>;

function DocMarkdown(props: {
  text: string;
  topics: DocTopic[];
  onOpenTopic: (slug: string, hash: string) => void;
}): JSX.Element {
  const { text, topics, onOpenTopic } = props;
  const components = useMemo<MarkdownComponents>(() => ({
    h1: docHeading("h1", "aui-md-h1 mb-2 mt-5 scroll-m-20 text-xl font-semibold first:mt-0"),
    h2: docHeading("h2", "aui-md-h2 mb-2 mt-5 scroll-m-20 text-lg font-semibold first:mt-0"),
    h3: docHeading("h3", "aui-md-h3 mb-1.5 mt-4 scroll-m-20 text-base font-semibold first:mt-0"),
    h4: docHeading("h4", "aui-md-h4 mb-1 mt-3.5 scroll-m-20 text-base font-medium first:mt-0"),
    h5: docHeading("h5", "aui-md-h5 mb-1 mt-3 scroll-m-20 text-sm font-semibold first:mt-0"),
    h6: docHeading("h6", "aui-md-h6 mb-1 mt-3 scroll-m-20 text-sm font-medium first:mt-0"),
    a: ({ href = "", children, className, ...anchorProps }) => {
      const target = linkedTopic(href, topics);
      const classes = cn("aui-md-a text-primary underline underline-offset-2 hover:text-primary/80", className);
      if (target) {
        return (
          <a
            href={href}
            className={classes}
            onClick={(event) => {
              event.preventDefault();
              onOpenTopic(target.slug, target.hash);
            }}
            {...anchorProps}
          >
            {children}
          </a>
        );
      }
      if (/^https?:\/\//i.test(href)) {
        return <a href={href} target="_blank" rel="noreferrer" className={classes} {...anchorProps}>{children}</a>;
      }
      if (/\.md(?:#|$)/i.test(href)) {
        return <span className={className} title="This linked document is not included in the console catalog">{children}</span>;
      }
      return <a href={href} className={classes} {...anchorProps}>{children}</a>;
    },
  }), [onOpenTopic, topics]);

  return (
    <TextMessagePartProvider text={text}>
      <MarkdownText components={components} />
    </TextMessagePartProvider>
  );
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
  const [pendingAnchor, setPendingAnchor] = useState("");
  const openTopic = useCallback((slug: string, hash: string): void => {
    setPendingAnchor(hash);
    setSelected(slug);
  }, []);

  useEffect(() => {
    if (!pendingAnchor || body.data?.slug !== selected) return;
    let id = pendingAnchor.slice(1);
    try {
      id = decodeURIComponent(id);
    } catch {
      // Keep the literal fragment when it is not valid URI encoding.
    }
    const target = document.getElementById(id);
    target?.scrollIntoView?.({ block: "start" });
    setPendingAnchor("");
  }, [body.data?.slug, pendingAnchor, selected]);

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
          <Alert variant="destructive" className="m-3">
            <AlertTitle>Documentation could not be loaded</AlertTitle>
            <AlertDescription>{errMessage(topics.error)}</AlertDescription>
            <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => void topics.refetch()}>
              Retry
            </Button>
          </Alert>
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
          <div className={docBody}>
            <DocMarkdown text={body.data.body} topics={topics.data ?? []} onOpenTopic={openTopic} />
          </div>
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
