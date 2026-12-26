/** The sandbox interactive terminal: quick-exec chips, scrollback with
 * stdout/stderr/meta entries, shell-history navigation, and the command
 * input bar. Commands run through the host's shell so PATH lookup, pipes,
 * and redirections execute naturally. */

import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, JSX, KeyboardEvent } from "react";

import { useSandboxExec } from "../../../api/sandbox";
import type { SandboxResult, SandboxStatus } from "../../../api/sandbox";
import { apiErrMessage, fmtDuration } from "./helpers";

interface TerminalEntry {
  id: string;
  kind: "system" | "input" | "stdout" | "stderr" | "meta";
  text: string;
  exitCode?: number | null;
  durationS?: number;
  showInstallButton?: boolean;
}

export function InteractiveSandboxTerminal({
  status,
  onRunSuccess,
  onInstallTooling,
  isInstalling,
}: {
  status: SandboxStatus | undefined;
  onRunSuccess?: () => void;
  onInstallTooling?: () => void;
  isInstalling?: boolean;
}): JSX.Element {
  const terminalScrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const [commandInput, setCommandInput] = useState<string>("");
  const [historyStack, setHistoryStack] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState<number>(-1);
  const [networkEgress, setNetworkEgress] = useState<boolean>(false);
  const [timeoutS] = useState<number>(30);
  const [entries, setEntries] = useState<TerminalEntry[]>([]);
  const [wrapOutput, setWrapOutput] = useState(true);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "error">("idle");

  const execMut = useSandboxExec();

  useEffect(() => {
    if (terminalScrollRef.current) {
      terminalScrollRef.current.scrollTop = terminalScrollRef.current.scrollHeight;
    }
  }, [entries]);

  const runCommand = async (cmd: string) => {
    const trimmed = cmd.trim();
    if (!trimmed) return;

    setCopyStatus("idle");
    const inputId = `cmd-${Date.now()}`;
    setEntries((prev) => [
      ...prev,
      { id: inputId, kind: "input", text: trimmed },
    ]);

    setHistoryStack((prev) => [...prev, trimmed]);
    setHistoryIndex(-1);

    // Interactive sandbox terminal commands run through the host's shell
    // so PATH lookup, pipes, redirections, and multi-word commands execute naturally.
    const argv = ["/bin/sh", "-c", trimmed];

    try {
      const res: SandboxResult = await execMut.mutateAsync({
        argv,
        timeout_s: timeoutS,
        network: networkEgress,
      });

      setEntries((prev) => {
        const next = [...prev];
        if (res.stdout) {
          next.push({
            id: `out-${Date.now()}`,
            kind: "stdout",
            text: res.stdout,
          });
        }
        if (res.stderr) {
          next.push({
            id: `err-${Date.now()}`,
            kind: "stderr",
            text: res.stderr,
          });
        }
        next.push({
          id: `meta-${Date.now()}`,
          kind: "meta",
          text: `[exit ${res.exit_code ?? "\u2014"} \u00b7 duration: ${fmtDuration(res.duration_s)}${res.timed_out ? " \u00b7 TIMED OUT" : ""}${res.oom ? " \u00b7 OOM" : ""}]`,
          exitCode: res.exit_code,
          durationS: res.duration_s,
        });
        return next;
      });

      if (onRunSuccess) onRunSuccess();
    } catch (err) {
      const errMsg = apiErrMessage(err);
      const isMissingTool =
        errMsg.toLowerCase().includes("missing required binary") ||
        errMsg.toLowerCase().includes("not installed");

      setEntries((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          kind: "stderr",
          text: `[EXEC ERROR] ${errMsg}`,
          showInstallButton: isMissingTool,
        },
      ]);
    } finally {
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  };

  const handleFormSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!commandInput.trim() || execMut.isPending) return;
    const cmd = commandInput;
    setCommandInput("");
    await runCommand(cmd);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (historyStack.length === 0) return;
      const nextIdx = historyIndex === -1 ? historyStack.length - 1 : Math.max(0, historyIndex - 1);
      setHistoryIndex(nextIdx);
      setCommandInput(historyStack[nextIdx] || "");
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (historyIndex === -1) return;
      const nextIdx = historyIndex + 1;
      if (nextIdx >= historyStack.length) {
        setHistoryIndex(-1);
        setCommandInput("");
      } else {
        setHistoryIndex(nextIdx);
        setCommandInput(historyStack[nextIdx] || "");
      }
    }
  };

  const handleClear = () => {
    setEntries([]);
    setCopyStatus("idle");
  };

  const transcript = useMemo(
    () => entries.map((entry) => entry.kind === "input" ? `$ ${entry.text}` : entry.text).join("\n"),
    [entries],
  );
  const copyTranscript = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(transcript);
      setCopyStatus("copied");
    } catch {
      setCopyStatus("error");
    }
  };

  const targetTool = status?.backend === "firecracker" ? "firecracker" : "nsjail";

  return (
    <div className="sandbox-terminal">
      <div className="sandbox-terminal__toolbar">
        <div className="sandbox-control-group" role="group" aria-label="Quick commands">
          <span className="sandbox-note">Quick exec</span>
          <button type="button" className="sandbox-button" onClick={() => void runCommand("uname -a")} disabled={execMut.isPending}>uname -a</button>
          <button type="button" className="sandbox-button" onClick={() => void runCommand("id && whoami")} disabled={execMut.isPending}>id &amp; whoami</button>
          <button type="button" className="sandbox-button" onClick={() => void runCommand("nsjail --help")} disabled={execMut.isPending}>nsjail --help</button>
          <button type="button" className="sandbox-button" onClick={() => void runCommand("gcc --version || clang --version")} disabled={execMut.isPending}>Compiler check</button>
          <button type="button" className="sandbox-button" onClick={() => void runCommand("cat /etc/os-release")} disabled={execMut.isPending}>os-release</button>
        </div>

        <div className="sandbox-log-actions">
          <label className="sandbox-checkbox">
            <input type="checkbox" checked={networkEgress} onChange={(event) => setNetworkEgress(event.target.checked)} />
            Enable network egress
          </label>
          <button type="button" className="sandbox-button" aria-pressed={wrapOutput} onClick={() => setWrapOutput((current) => !current)}>Wrap output</button>
          <button type="button" className="sandbox-button" onClick={() => void copyTranscript()} disabled={!transcript}>Copy output</button>
          <button type="button" className="sandbox-button" onClick={handleClear}>Clear</button>
          {copyStatus !== "idle" ? (
            <span className={copyStatus === "copied" ? "sandbox-copy-status" : "sandbox-error"} role="status">{copyStatus === "copied" ? "Output copied." : "Copy failed. Select the output and copy it manually."}</span>
          ) : null}
        </div>
      </div>

      <div
        ref={terminalScrollRef}
        className={`sandbox-terminal-output${wrapOutput ? "" : " is-nowrap"}`}
        role="log"
        aria-live="off"
        aria-label="Sandbox terminal output"
        aria-busy={execMut.isPending}
        tabIndex={0}
      >
        <div className="sandbox-terminal-banner">
          <strong>AILA platform sandbox isolation terminal</strong>
          <dl className="sandbox-terminal-metadata">
            <div><dt>Backend</dt><dd><code>{status?.backend || "none"}</code></dd></div>
            <div><dt>Target</dt><dd><code>{status?.ssh_host || "not selected"}</code></dd></div>
            <div><dt>Status</dt><dd>{status?.provisioned ? "Ready" : "Not provisioned"}</dd></div>
          </dl>
          {!status?.provisioned && status?.ssh_host ? (
            <button
              type="button"
              className="sandbox-button sandbox-button--primary"
              onClick={() => void onInstallTooling?.()}
              disabled={isInstalling}
            >
              {isInstalling ? "Installing tooling over SSH…" : `Install ${targetTool} on host`}
            </button>
          ) : null}
        </div>

        {entries.map((entry) => {
          if (entry.kind === "system") return <div key={entry.id}>{entry.text}</div>;
          if (entry.kind === "input") {
            return (
              <div key={entry.id} className="sandbox-terminal-input">
                <span aria-hidden="true">$</span>
                <span>{entry.text}</span>
              </div>
            );
          }
          if (entry.kind === "stdout") return <pre key={entry.id} className="sandbox-terminal-stdout">{entry.text}</pre>;
          if (entry.kind === "stderr") {
            return (
              <div key={entry.id}>
                <pre className="sandbox-terminal-stderr">{entry.text}</pre>
                {entry.showInstallButton ? (
                  <div className="sandbox-actions">
                    <button
                      type="button"
                      className="sandbox-button sandbox-button--primary"
                      onClick={() => void onInstallTooling?.()}
                      disabled={isInstalling}
                    >
                      {isInstalling ? "Installing tooling over SSH…" : `Install ${targetTool} on ${status?.ssh_host || "host"}`}
                    </button>
                  </div>
                ) : null}
              </div>
            );
          }
          const metaClass = entry.exitCode === 0
            ? "sandbox-terminal-meta sandbox-terminal-meta--ok"
            : entry.exitCode !== undefined
              ? "sandbox-terminal-meta sandbox-terminal-meta--error"
              : "sandbox-terminal-meta";
          return <div key={entry.id} className={metaClass}>{entry.text}</div>;
        })}
      </div>

      <form onSubmit={handleFormSubmit} className="sandbox-command-form">
        <label className="sandbox-field">
          <span>Command</span>
          <input
            ref={inputRef}
            className="sandbox-input sandbox-command-input"
            type="text"
            value={commandInput}
            onChange={(event) => setCommandInput(event.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={status?.provisioned ? "For example: gcc -O2 poc.c -o poc && ./poc" : "Select a fleet host or install the sandbox tooling first."}
            disabled={execMut.isPending}
            autoFocus
          />
        </label>
        <button
          type="submit"
          className="sandbox-button sandbox-button--primary"
          disabled={execMut.isPending || !commandInput.trim() || !status?.provisioned}
        >
          {execMut.isPending ? "Executing…" : "Run command"}
        </button>
      </form>
    </div>
  );
}
