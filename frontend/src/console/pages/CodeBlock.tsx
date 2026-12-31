import Editor, { loader } from "@monaco-editor/react";
import { Component, useState, type JSX, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { monaco } from "./monacoRuntime";
import { CopyButton } from "./PromptViewer";

// Self-host Monaco: use the bundled instance instead of the default CDN loader
// so the editor works with no network access. Read-only rendering + Monarch
// syntax highlighting run on the main thread, so a no-op worker is enough (the
// language worker is never exercised here).
loader.config({ monaco });
if (typeof window !== "undefined" && !("MonacoEnvironment" in window)) {
  Object.assign(window, {
    MonacoEnvironment: {
      getWorker(): Worker {
        return new Worker(URL.createObjectURL(new Blob(["self.onmessage=function(){};"], { type: "text/javascript" })));
      },
    },
  });
}

const preClass = "m-0 max-h-[360px] overflow-auto bg-muted/30 px-2.5 py-2 font-mono text-[13px] leading-relaxed text-foreground";

function PlainCode({ code, wrap }: { code: string; wrap: boolean }): JSX.Element {
  return (
    <pre
      className={cn(preClass, "focus-visible:outline-2 focus-visible:outline-ring", wrap ? "whitespace-pre-wrap break-words" : "whitespace-pre")}
      tabIndex={0}
      role="region"
      aria-label="Plain text code. Scroll to read all content."
    ><code>{code}</code></pre>
  );
}

// If Monaco fails to initialise, fall back to a plain <pre> so the code stays
// readable.
class CodeFallback extends Component<{ code: string; wrap: boolean; children: ReactNode }, { failed: boolean }> {
  state: { failed: boolean } = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  render(): ReactNode {
    if (this.state.failed) {
      return (
        <div>
          <p role="alert" className="m-0 px-2.5 py-2 text-sm text-muted-foreground">The interactive code viewer is unavailable. Showing plain text instead.</p>
          <PlainCode code={this.props.code} wrap={this.props.wrap} />
        </div>
      );
    }
    return this.props.children;
  }
}

// Provider language names -> Monaco language ids.
const LANG: Record<string, string> = {
  java: "java",
  python: "python",
  py: "python",
  c: "c",
  cpp: "cpp",
  "c++": "cpp",
  javascript: "javascript",
  js: "javascript",
  typescript: "typescript",
  ts: "typescript",
  go: "go",
  rust: "rust",
  kotlin: "kotlin",
  shell: "shell",
  bash: "shell",
};

// Read-only Monaco viewer for decompiled pseudocode and PoC scripts.
export default function CodeBlock({ code, language }: { code: string; language?: string }): JSX.Element {
  const [wrap, setWrap] = useState(false);
  const lang = LANG[(language ?? "").toLowerCase()] ?? "plaintext";
  const lines = code.split("\n").length;
  const height = Math.min(360, Math.max(96, lines * 21 + 20));
  return (
    <section aria-label={language ? `${language} code` : "Code"} className="min-w-0 overflow-hidden bg-muted/30">
      <header className="flex flex-wrap items-center gap-2 border-b border-border px-2.5 py-1.5">
        <span className="flex-1 text-xs text-muted-foreground">{language || "Plain text"}</span>
        <Button type="button" variant="ghost" size="sm" aria-pressed={wrap} onClick={() => setWrap((current) => !current)}>
          Wrap lines
        </Button>
        <CopyButton text={code} label="Copy code" />
      </header>
      <CodeFallback code={code} wrap={wrap}>
        <Editor
          height={height}
          language={lang}
          value={code}
          theme="vs-dark"
          loading={
            <div>
              <p role="status" className="m-0 px-2.5 py-2 text-sm text-muted-foreground">Loading code viewer…</p>
              <PlainCode code={code} wrap={wrap} />
            </div>
          }
          options={{
            readOnly: true,
            domReadOnly: true,
            accessibilitySupport: "on",
            minimap: { enabled: false },
            fontSize: 13,
            lineHeight: 21,
            fontFamily: "var(--font-mono)",
            lineNumbers: "on",
            scrollBeyondLastLine: false,
            renderLineHighlight: "none",
            folding: false,
            wordWrap: wrap ? "on" : "off",
            automaticLayout: true,
            guides: { indentation: false },
            scrollbar: { vertical: "auto", horizontal: "auto" },
          }}
        />
      </CodeFallback>
    </section>
  );
}
