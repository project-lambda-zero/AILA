/**
 * Chat transcript renderer for the admin LLM interaction log.
 *
 * The row-preview one-liners were retired with req 52: the DataPage list no
 * longer surfaces raw prompt/response snippets (they leaked opaque JSON
 * fragments). Full stored bodies are now fetched on demand by the floating
 * LlmLogViewer via /admin/llm-log/{id}/content, which delegates the actual
 * body render to `LlmChatTranscript` below.
 *
 * The transcript component picks the chat-bubble shape when the value parses
 * as a role/content array, and falls back to a mono block otherwise -- a
 * structured-output response still gets an honest indented view rather than
 * a fabricated turn split.
 */
import { useMemo } from "react";
import type { JSX } from "react";

import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

import { StructuredData } from "../StructuredData";

export interface ChatMessage {
  role: string;
  content: string;
  structured?: unknown;
}

/** Roles rendered with a stronger label colour; anything else falls back to
 * the neutral bubble styling. Static string-keyed table. */
const KNOWN_ROLES: Record<string, true> = {
  system: true,
  user: true,
  assistant: true,
  tool: true,
  function: true,
  developer: true,
};

/** Parse a value into a chat-messages array when it looks like one. Accepts
 * either a parsed array or a JSON string. Returns null when the value is not
 * recognisably a chat transcript so callers fall back to plain-text rendering
 * instead of forcing a wrong shape. */
export function parseChatMessages(value: unknown): ChatMessage[] | null {
  const parsed = typeof value === "string" ? tryJson(value) : value;
  if (!Array.isArray(parsed) || parsed.length === 0) return null;

  const messages: ChatMessage[] = [];
  for (const raw of parsed) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    if (!("role" in raw) || typeof raw.role !== "string") return null;
    const role = raw.role;
    const content: unknown = "content" in raw ? raw.content : "";

    let text: string;
    if (typeof content === "string") {
      text = content;
    } else if (Array.isArray(content)) {
      // OpenAI multi-part content list -- keep the text parts only, drop
      // image/audio parts (they carry no readable body here).
      const parts: string[] = [];
      for (const p of content) {
        if (p && typeof p === "object" && "text" in p && typeof p.text === "string") {
          parts.push(p.text);
        }
      }
      text = parts.join(" ");
    } else if (content === null || content === undefined) {
      text = "";
    } else {
      messages.push({ role, content: "", structured: content });
      continue;
    }
    messages.push({ role, content: text });
  }
  return messages;
}

function tryJson(text: string): unknown {
  const head = text.trimStart();
  if (!head) return null;
  const first = head.charAt(0);
  if (first !== "{" && first !== "[" && first !== '"') return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const BUBBLE_LABEL_CLASS: Record<string, string> = {
  user: "border-primary/40 text-primary",
  assistant: "border-[var(--status-ok)] text-[var(--status-ok)]",
  system: "border-border text-muted-foreground",
};

/** Full transcript view: role-labeled bubbles (system / user / assistant /
 * tool). Falls back to a mono block when the value isn't a chat array so
 * callers get an honest render for structured-output responses instead of a
 * fabricated transcript. Reusable in any detail panel that surfaces an LLM
 * prompt or response. */
export function LlmChatTranscript({ value }: { value: unknown }): JSX.Element {
  const parsed = useMemo(() => (typeof value === "string" ? tryJson(value) : value), [value]);
  const messages = useMemo(() => parseChatMessages(parsed), [parsed]);
  if (messages) {
    return (
      <div className="flex min-w-0 flex-col gap-1.5">
        {messages.map((m, i) => {
          const role = m.role.toLowerCase();
          return (
            <div
              key={i}
              className={cn(
                "flex min-w-0 flex-col gap-1 rounded-md border bg-muted/30 px-2 py-1.5",
                KNOWN_ROLES[role] ? "border-border" : "border-border/60",
              )}
            >
              <Badge
                variant="outline"
                className={cn("font-mono text-xs font-normal uppercase tracking-widest", BUBBLE_LABEL_CLASS[role] ?? "border-border/60 text-muted-foreground")}
              >
                {m.role}
              </Badge>
              {"structured" in m ? (
                <StructuredData label={`${m.role} content`} value={m.structured} />
              ) : (
                <div className="whitespace-pre-wrap break-words font-mono text-[13px] leading-relaxed text-foreground">{m.content === "" ? "—" : m.content}</div>
              )}
            </div>
          );
        })}
      </div>
    );
  }
  if (value === null || value === undefined) return <span className="text-muted-foreground">—</span>;
  if (parsed !== null && typeof parsed === "object") return <StructuredData label="LLM content" value={parsed} />;
  const display = typeof value === "string" ? value : String(value);
  if (display.trim() === "") return <span className="text-muted-foreground">—</span>;
  return (
    <pre className="m-0 max-h-full overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-muted/30 px-2 py-1.5 font-mono text-[13px] leading-snug text-foreground">
      {display}
    </pre>
  );
}

export default LlmChatTranscript;
