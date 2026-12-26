/** Content and formatting helpers for knowledge entries. Structured JSON is
 * rendered as fields first, with exact JSON available only on request. */

import type { JSX } from "react";

import CodeBlock from "../CodeBlock";
import StructuredValue from "../StructuredValue";

function Prose({ text }: { text: string }): JSX.Element {
  return <div className="whitespace-pre-wrap break-words font-sans text-sm leading-relaxed text-foreground">{text}</div>;
}

export function ContentBody({ text }: { text: string }): JSX.Element {
  if (text === "") return <span className="text-muted-foreground">None</span>;

  const trimmed = text.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed !== null && typeof parsed === "object") return <StructuredValue value={parsed} />;
    } catch {
      // JSON-shaped prose remains readable prose when it is not valid JSON.
    }
  }

  const fence = /```([^\n`]*)\n([\s\S]*?)```/g;
  const blocks: JSX.Element[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = fence.exec(text)) !== null) {
    const before = text.slice(cursor, match.index).trim();
    if (before) blocks.push(<Prose key={`prose-${cursor}`} text={before} />);
    blocks.push(
      <CodeBlock
        key={`code-${match.index}`}
        code={match[2].replace(/\n$/, "")}
        language={match[1].trim() || undefined}
      />,
    );
    cursor = match.index + match[0].length;
  }
  if (blocks.length > 0) {
    const remaining = text.slice(cursor).trim();
    if (remaining) blocks.push(<Prose key={`prose-${cursor}`} text={remaining} />);
    return <div className="flex min-w-0 flex-col gap-2">{blocks}</div>;
  }
  if (text.length > 4000 || /[\r\n]/.test(text)) {
    return <pre className="m-0 max-h-[280px] overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-muted/30 p-2.5 font-mono text-[13px] leading-normal text-foreground">{text}</pre>;
  }
  return <Prose text={text} />;
}

export function fmtScore(score: number): string {
  if (!Number.isFinite(score)) return "Unavailable";
  return score.toFixed(3);
}

export function fmtInt(n: number): string {
  if (!Number.isFinite(n)) return "Unavailable";
  return n.toLocaleString();
}

export function ellipsize(text: string, max = 140): string {
  const single = text.replace(/\s+/g, " ").trim();
  return single.length <= max ? single : `${single.slice(0, max - 1)}…`;
}
