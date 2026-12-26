import Editor, { loader } from "@monaco-editor/react";
import * as monaco from "monaco-editor";
import { Component, useState } from "react";
import type { JSX, ReactNode } from "react";

import { CopyButton } from "./PromptViewer";

// Self-host Monaco so read-only code never depends on a CDN.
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

function PlainCode({ code, wrap }: { code: string; wrap: boolean }): JSX.Element {
  return <pre className="ui-code__fallback" data-wrap={wrap}><code>{code}</code></pre>;
}

class CodeFallback extends Component<
  { code: string; wrap: boolean; children: ReactNode },
  { failed: boolean }
> {
  state: { failed: boolean } = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  render(): ReactNode {
    if (this.state.failed) {
      return (
        <div>
          <p className="ui-code__notice" role="alert">
            The interactive code viewer is unavailable. Showing plain text instead.
          </p>
          <PlainCode code={this.props.code} wrap={this.props.wrap} />
        </div>
      );
    }
    return this.props.children;
  }
}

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

/** Read-only viewer for actual source, scripts, commands, and logs. */
export default function CodeBlock({ code, language }: { code: string; language?: string }): JSX.Element {
  const [wrap, setWrap] = useState(false);
  const lang = LANG[(language ?? "").toLowerCase()] ?? "plaintext";
  const lines = code.split("\n").length;
  const height = Math.min(360, Math.max(96, lines * 21 + 20));

  return (
    <section className="ui-code" aria-label={language ? `${language} code` : "Code"}>
      <header className="ui-code__header">
        <span className="ui-code__language">{language || "Plain text"}</span>
        <div className="ui-code__actions">
          <button
            className="ui-button ui-button--quiet"
            type="button"
            aria-pressed={wrap}
            onClick={() => setWrap((current) => !current)}
          >
            Wrap lines
          </button>
          <CopyButton text={code} label="Copy code" />
        </div>
      </header>
      <div className="ui-code__editor" style={{ height: `min(${height}px, 55vh)` }}>
        <CodeFallback code={code} wrap={wrap}>
          <Editor
            height="100%"
            language={lang}
            value={code}
            theme="vs-dark"
            loading={
              <div>
                <p className="ui-code__notice" role="status">Loading code viewer…</p>
                <PlainCode code={code} wrap={wrap} />
              </div>
            }
            options={{
              readOnly: true,
              domReadOnly: true,
              accessibilitySupport: "on",
              minimap: { enabled: false },
              fontSize: 14,
              lineHeight: 21,
              fontFamily: "'Spline Sans Mono', ui-monospace, monospace",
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
      </div>
    </section>
  );
}
