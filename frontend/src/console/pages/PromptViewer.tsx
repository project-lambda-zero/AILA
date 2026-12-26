import { useEffect, useState } from "react";
import type { JSX, ReactNode } from "react";

import { useQuery } from "@tanstack/react-query";

import { apiFetch } from "../../api/client";
import { QueryState } from "../ui";

export interface PromptDetailPayload {
  key: string;
  version: string;
  body: string;
  content_hash: string;
  author: string;
  notes: string;
  aliases: string[];
  created_at: string;
}

export function usePromptBody(key: string | null) {
  return useQuery({
    queryKey: ["admin-prompt-body", key ?? ""],
    queryFn: () => apiFetch<PromptDetailPayload>(`/admin/prompts/body?key=${encodeURIComponent(key ?? "")}`),
    enabled: Boolean(key && key.trim()),
    staleTime: 30_000,
    retry: false,
  });
}

interface MetadataItem {
  label: string;
  value: ReactNode;
}

function Metadata({ items }: { items: MetadataItem[] }): JSX.Element {
  return (
    <dl className="ui-metadata">
      {items.map((item) => (
        <div className="ui-metadata__item" key={item.label}>
          <dt>{item.label}</dt>
          <dd>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function CopyButton({ text, label = "Copy prompt" }: { text: string; label?: string }): JSX.Element {
  const [status, setStatus] = useState<"idle" | "copied" | "error">("idle");

  useEffect(() => {
    if (status === "idle") return;
    const timeout = window.setTimeout(() => setStatus("idle"), 2500);
    return () => window.clearTimeout(timeout);
  }, [status]);

  async function copy(): Promise<void> {
    try {
      if (!navigator.clipboard) throw new Error("Clipboard access is unavailable");
      await navigator.clipboard.writeText(text);
      setStatus("copied");
    } catch {
      setStatus("error");
    }
  }

  return (
    <>
      <button className="ui-button" type="button" onClick={() => void copy()}>
        {status === "copied" ? "Copied" : status === "error" ? "Copy failed" : label}
      </button>
      <span className="ui-sr-only" role="status">
        {status === "copied" ? "Copied to clipboard." : status === "error" ? "Could not copy to the clipboard." : ""}
      </span>
    </>
  );
}

function PromptDocument({ text, label }: { text: string; label: string }): JSX.Element {
  return (
    <section className="ui-prompt-document" aria-label={label}>
      <div className="ui-prompt-document__content">{text}</div>
    </section>
  );
}

/** Floating viewer opened from the Specialist Agents table. */
export function AgentPromptViewer({
  row,
  close: _close,
}: {
  row: Record<string, unknown>;
  close: () => void;
}): JSX.Element {
  const promptKey = String(row["prompt_key"] || "");
  const agentName = String(row["name"] || "agent");
  const modelRole = String(row["model_role"] || "default");
  const strategyFamily = String(row["strategy_family"] || "default");
  const description = String(row["description"] || "");
  const { data, isLoading, isError, error, refetch } = usePromptBody(promptKey);
  const promptText = data?.body || description || "";
  const retry = promptKey ? () => { void refetch(); } : undefined;

  return (
    <div className="ui-prompt-viewer">
      <div className="ui-prompt-toolbar">
        <Metadata items={[
          { label: "Agent", value: agentName },
          { label: "Model role", value: modelRole },
          { label: "Strategy", value: strategyFamily },
          { label: "Key", value: promptKey || "Custom" },
          ...(data?.version ? [{ label: "Version", value: data.version }] : []),
          ...(data?.aliases?.length ? [{ label: "Aliases", value: data.aliases.join(", ") }] : []),
        ]} />
        {promptText ? <CopyButton text={promptText} /> : null}
      </div>

      {isLoading && promptText ? <p className="ui-inline-status" role="status">Loading stored prompt…</p> : null}
      {isLoading && !promptText ? (
        <QueryState loading />
      ) : isError ? (
        <>
          <QueryState error={error} onRetry={retry} />
          {promptText ? (
            <PromptDocument
              text={promptText}
              label={data?.body ? "Stored prompt body" : "Fallback agent instructions"}
            />
          ) : null}
        </>
      ) : (
        <QueryState
          empty={!promptText}
          emptyTitle="No prompt registered"
          emptyText="This agent has no stored prompt body or fallback instructions."
        >
          <PromptDocument text={promptText} label="Prompt body" />
        </QueryState>
      )}
    </div>
  );
}

/** Floating viewer opened from the Prompts table. */
export function PromptFullViewer({
  row,
  close: _close,
}: {
  row: Record<string, unknown>;
  close: () => void;
}): JSX.Element {
  const key = String(row["key"] || "");
  const body = String(row["body"] || row["body_snippet"] || "");
  const version = String(row["version"] || "");
  const prodVersion = row["production_version"] ? String(row["production_version"]) : null;
  const author = String(row["author"] || "system");
  const { data, isLoading, isError, error, refetch } = usePromptBody(key);
  const fullText = data?.body || body;

  return (
    <div className="ui-prompt-viewer">
      <div className="ui-prompt-toolbar">
        <Metadata items={[
          { label: "Key", value: key },
          ...(version ? [{ label: "Version", value: version }] : []),
          ...(prodVersion ? [{ label: "Production", value: prodVersion }] : []),
          { label: "Author", value: author },
          { label: "Characters", value: fullText.length.toLocaleString() },
        ]} />
        {fullText ? <CopyButton text={fullText} /> : null}
      </div>
      {isLoading && fullText ? <p className="ui-inline-status" role="status">Loading stored prompt…</p> : null}
      {isLoading && !fullText ? (
        <QueryState loading />
      ) : isError ? (
        <>
          <QueryState error={error} onRetry={() => { void refetch(); }} />
          {fullText ? <PromptDocument text={fullText} label="Available prompt text" /> : null}
        </>
      ) : (
        <QueryState
          empty={!fullText}
          emptyTitle="No prompt text"
          emptyText="This prompt version does not contain a body."
        >
          <PromptDocument text={fullText} label="Prompt body" />
        </QueryState>
      )}
    </div>
  );
}

/** Detail renderer for prompt text in DataPage detail grids. */
export function PromptBodyDetail({ body }: { body: string }): JSX.Element {
  if (!body) {
    return <QueryState empty emptyTitle="No prompt text" emptyText="This prompt version does not contain a body." />;
  }
  return (
    <div className="ui-prompt-detail">
      <div className="ui-prompt-detail__actions"><CopyButton text={body} /></div>
      <PromptDocument text={body} label="Prompt body" />
    </div>
  );
}
