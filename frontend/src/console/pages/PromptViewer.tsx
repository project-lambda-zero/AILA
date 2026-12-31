import type { JSX, ReactNode } from "react";
import { useEffect, useId, useRef, useState } from "react";

import { useQuery } from "@tanstack/react-query";
import { Check, Copy } from "lucide-react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";

import { apiFetch } from "../../api/client";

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

const bodyBoxClass = "m-0 min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-muted/30 px-3.5 py-3 font-mono text-[13px] leading-relaxed text-foreground";

function Chip({ label, value }: { label: string; value: ReactNode }): JSX.Element {
  return (
    <Badge variant="outline" className="h-auto gap-1.5 rounded-md bg-card px-2 py-1 font-mono font-normal">
      <span className="text-xs uppercase tracking-wider text-muted-foreground">{label}</span>
      <span className="font-medium text-card-foreground">{value}</span>
    </Badge>
  );
}

function PromptEmpty({ children }: { children: string }): JSX.Element {
  return (
    <Empty className="min-h-40 flex-1 border border-dashed border-border">
      <EmptyHeader><EmptyTitle className="font-mono text-sm font-normal">{children}</EmptyTitle></EmptyHeader>
    </Empty>
  );
}

export function CopyButton({ text, label = "copy prompt" }: { text: string; label?: string }): JSX.Element {
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const errorId = useId();
  const resetTimer = useRef<number | null>(null);
  useEffect(() => () => {
    if (resetTimer.current !== null) window.clearTimeout(resetTimer.current);
  }, []);
  const handleCopy = async () => {
    setCopyFailed(false);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (resetTimer.current !== null) window.clearTimeout(resetTimer.current);
      resetTimer.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
      setCopyFailed(true);
    }
  };
  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-2">
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => void handleCopy()}
        className="font-mono text-xs uppercase"
        aria-label={copied ? "✓ copied" : label}
        aria-describedby={copyFailed ? errorId : undefined}
      >
        {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        {copied ? "copied" : label}
      </Button>
      {copyFailed ? (
        <span id={errorId} role="alert" className="text-xs text-destructive">
          Copy failed. Select the text and copy it manually.
        </span>
      ) : null}
    </span>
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

  const { data, isLoading, isError, error } = usePromptBody(promptKey);

  const promptText = data?.body || description || "";

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 p-4 font-mono text-foreground">
      <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/30 px-3 py-2 text-[13px]">
        <Chip label="agent" value={agentName} />
        <Chip label="model role" value={modelRole} />
        <Chip label="strategy" value={strategyFamily} />
        <Chip label="key" value={promptKey || "custom"} />
        {data?.version ? <Chip label="version" value={data.version} /> : null}
        {data?.aliases && data.aliases.length > 0 ? <Chip label="alias" value={data.aliases.join(", ")} /> : null}
        <span className="flex-1" />
        {promptText ? <CopyButton text={promptText} /> : null}
      </div>

      {isLoading ? (
        <div role="status" className="flex flex-col gap-2 rounded-md border border-border p-4 text-[13px] text-muted-foreground">
          <Skeleton className="h-4 w-1/3" />
          <Skeleton className="h-24 w-full" />
          <span>loading prompt body from store...</span>
        </div>
      ) : isError ? (
        <div className="flex flex-col gap-2">
          <Alert variant="destructive">
            <AlertDescription className="font-mono text-[13px] text-destructive">
              {error instanceof Error ? error.message : "prompt body not found in version store"}
            </AlertDescription>
          </Alert>
          {description ? (
            <div className="flex min-h-0 flex-1 flex-col gap-1">
              <span className="text-xs uppercase tracking-wider text-muted-foreground">fallback agent instruction description:</span>
              <pre className={bodyBoxClass}>{description}</pre>
            </div>
          ) : null}
        </div>
      ) : promptText ? (
        <pre className={bodyBoxClass}>{promptText}</pre>
      ) : (
        <PromptEmpty>no prompt body registered</PromptEmpty>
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

  const { data } = usePromptBody(key);
  const fullText = data?.body || body;

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 p-4 font-mono text-foreground">
      <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/30 px-3 py-2 text-[13px]">
        <Chip label="key" value={key} />
        {version ? <Chip label="version" value={version} /> : null}
        {prodVersion ? <Chip label="production" value={prodVersion} /> : null}
        <Chip label="author" value={author} />
        <Chip label="chars" value={fullText.length} />
        <span className="flex-1" />
        {fullText ? <CopyButton text={fullText} /> : null}
      </div>

      {fullText ? <pre className={bodyBoxClass}>{fullText}</pre> : <PromptEmpty>no prompt text</PromptEmpty>}
    </div>
  );
}

/** Detail renderer for prompt text in DataPage detail grids. */
export function PromptBodyDetail({ body }: { body: string }): JSX.Element {
  return (
    <div className="flex w-full min-w-0 flex-col gap-1.5">
      <div className="flex justify-end"><CopyButton text={body} /></div>
      <pre className="m-0 max-h-[360px] overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-muted/30 px-3 py-2 font-mono text-[13px] leading-relaxed text-foreground">
        {body}
      </pre>
    </div>
  );
}
