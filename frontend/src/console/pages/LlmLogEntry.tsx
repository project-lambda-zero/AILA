/** Role-labelled transcript and structured response rendering for the LLM log. */
import type { JSX } from "react";

import { StructuredValue } from "./StructuredValue";

export interface ChatMessage {
  role: string;
  content: unknown;
}

/** Parse only a real role/content array. Other response shapes remain intact
 * for structured or prose rendering instead of receiving a fabricated split. */
export function parseChatMessages(value: unknown): ChatMessage[] | null {
  const parsed = typeof value === "string" ? tryJson(value) : value;
  if (!Array.isArray(parsed) || parsed.length === 0) return null;

  const messages: ChatMessage[] = [];
  for (const raw of parsed) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    if (!("role" in raw) || typeof raw.role !== "string") return null;
    messages.push({ role: raw.role, content: "content" in raw ? raw.content : "" });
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

function MessageContent({ value }: { value: unknown }): JSX.Element {
  if (typeof value === "string") {
    const parsed = tryJson(value);
    if (parsed !== null && typeof parsed === "object") return <StructuredValue value={parsed} />;
    if (!value) return <StructuredValue value={value} />;
    return <div className="ui-transcript__prose">{value}</div>;
  }

  if (Array.isArray(value) && value.length > 0) {
    const textParts = value.map((part) => {
      if (!part || typeof part !== "object" || !("text" in part) || typeof part.text !== "string") return null;
      return part.text;
    });
    if (textParts.every((part): part is string => part !== null)) {
      return <div className="ui-transcript__prose">{textParts.join("\n\n")}</div>;
    }
  }

  return <StructuredValue value={value} />;
}

/** Full transcript view. Structured non-chat responses use labelled fields and
 * tables; plain and multiline model output remains readable prose. */
export function LlmChatTranscript({ value }: { value: unknown }): JSX.Element {
  const messages = parseChatMessages(value);
  if (messages) {
    return (
      <ol className="ui-transcript">
        {messages.map((message, index) => {
          const role = message.role.toLowerCase();
          const label = message.role ? message.role.charAt(0).toUpperCase() + message.role.slice(1) : "Unknown";
          return (
            <li key={index}>
              <article className="ui-transcript__message" data-role={role} aria-label={`${label} message`}>
                <h3>{label}</h3>
                <MessageContent value={message.content} />
              </article>
            </li>
          );
        })}
      </ol>
    );
  }

  if (typeof value === "string") {
    const parsed = tryJson(value);
    if (parsed !== null && typeof parsed === "object") return <StructuredValue value={parsed} />;
    if (!value) return <StructuredValue value={value} />;
    return <div className="ui-transcript__prose">{value}</div>;
  }
  return <StructuredValue value={value} />;
}

export default LlmChatTranscript;
