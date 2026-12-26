/** Content and formatting helpers for knowledge entries. Structured JSON is
 * rendered as fields first, with exact JSON available only on request. */

import type { JSX } from "react";

import CodeBlock from "../CodeBlock";
import StructuredValue from "../StructuredValue";

function Prose({ text }: { text: string }): JSX.Element {
  return <div className="knowledge-prose">{text}</div>;
}

export function ContentBody({ text }: { text: string }): JSX.Element {
  if (text === "") return <span className="knowledge-muted">None</span>;

  const trimmed = text.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed !== null && typeof parsed === "object") {
        return (
          <div className="knowledge-structured-content">
            <StructuredValue value={parsed} />
            <details className="knowledge-raw-json">
              <summary>Raw JSON</summary>
              <CodeBlock code={trimmed} language="json" />
            </details>
          </div>
        );
      }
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
      <div className="knowledge-code" key={`code-${match.index}`}>
        <CodeBlock code={match[2].replace(/\n$/, "")} language={match[1].trim() || undefined} />
      </div>,
    );
    cursor = match.index + match[0].length;
  }
  if (blocks.length > 0) {
    const remaining = text.slice(cursor).trim();
    if (remaining) blocks.push(<Prose key={`prose-${cursor}`} text={remaining} />);
    return <div className="knowledge-content-blocks">{blocks}</div>;
  }
  return <Prose text={text} />;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) {
    try {
      const parsed: unknown = JSON.parse(error.message);
      if (typeof parsed === "string") return parsed;
      if (parsed && typeof parsed === "object") {
        const detail = "detail" in parsed ? parsed.detail : null;
        const message = "message" in parsed ? parsed.message : null;
        if (typeof detail === "string") return detail;
        if (typeof message === "string") return message;
        return "The note could not be stored. Your input is preserved; try again.";
      }
    } catch {
      // Plain-text errors are already readable.
    }
    return error.message;
  }
  return "The note could not be stored. Your input is preserved; try again.";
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
  return single.length <= max ? single : `${single.slice(0, max - 1)}\u2026`;
}
