/** The sandbox interactive terminal: quick-exec chips, scrollback with
 * stdout/stderr/meta entries, shell-history navigation, and the command
 * input bar. Commands run through the host's shell so PATH lookup, pipes,
 * and redirections execute naturally. */

import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, JSX, KeyboardEvent } from "react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
      if (!navigator.clipboard) throw new Error("Clipboard access is unavailable");
      await navigator.clipboard.writeText(transcript);
      setCopyStatus("copied");
    } catch {
      setCopyStatus("error");
    }
  };

  const targetTool = status?.backend === "firecracker" ? "firecracker" : "nsjail";

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      <div className="flex flex-none flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/50 px-3 py-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs uppercase tracking-[0.06em] text-muted-foreground">quick exec:</span>
          <Button variant="outline" size="sm" onClick={() => void runCommand("uname -a")} disabled={execMut.isPending}>uname -a</Button>
          <Button variant="outline" size="sm" onClick={() => void runCommand("id && whoami")} disabled={execMut.isPending}>id &amp; whoami</Button>
          <Button variant="outline" size="sm" onClick={() => void runCommand("nsjail --help")} disabled={execMut.isPending}>nsjail --help</Button>
          <Button variant="outline" size="sm" onClick={() => void runCommand("gcc --version || clang --version")} disabled={execMut.isPending}>compiler check</Button>
          <Button variant="outline" size="sm" onClick={() => void runCommand("cat /etc/os-release")} disabled={execMut.isPending}>os-release</Button>
        </div>

        <div className="flex items-center gap-2.5">
          <Label className="cursor-pointer text-[13px] text-muted-foreground">
            <Checkbox
              aria-label="enable network egress"
              checked={networkEgress}
              onCheckedChange={(checked) => setNetworkEgress(checked)}
            />
            enable network egress
          </Label>
          <Button type="button" variant="outline" size="sm" aria-pressed={wrapOutput} onClick={() => setWrapOutput((current) => !current)}>Wrap output</Button>
          <Button type="button" variant="outline" size="sm" onClick={() => void copyTranscript()} disabled={!transcript}>Copy output</Button>
          <Button variant="outline" size="sm" onClick={handleClear}>clear</Button>
          {copyStatus !== "idle" ? (
            <span className={copyStatus === "copied" ? "text-xs text-muted-foreground" : "text-xs text-destructive"} role="status">
              {copyStatus === "copied" ? "Output copied." : "Copy failed. Select the output and copy it manually."}
            </span>
          ) : null}
        </div>
      </div>

      {/* Main Terminal Output View */}
      <div
        ref={terminalScrollRef}
        className={`min-h-0 flex-1 overflow-auto p-3 font-mono text-[13px] leading-[1.45] text-foreground${wrapOutput ? "" : " [&_pre]:whitespace-pre [&_pre]:break-normal"}`}
        role="log"
        aria-label="Sandbox terminal output"
        aria-live="off"
        aria-busy={execMut.isPending}
        tabIndex={0}
      >
        <div className="pb-0.5 font-bold text-primary">AILA Platform Sandbox Isolation Terminal</div>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2 text-xs text-muted-foreground">
          <div>
            Backend: <span className="font-semibold text-foreground">{status?.backend || "none"}</span>
            {" · "}
            Target: <span className="font-semibold text-primary">{status?.ssh_host || "not selected"}</span>
            {" · "}
            Status: <span className={status?.provisioned ? "font-semibold text-primary" : "font-semibold text-destructive"}>
              {status?.provisioned ? "READY" : "NOT PROVISIONED"}
            </span>
          </div>

          {!status?.provisioned && status?.ssh_host ? (
            <Button size="sm" onClick={() => void onInstallTooling?.()} disabled={isInstalling}>
              {isInstalling ? "installing tooling over ssh..." : `install ${targetTool} on host`}
            </Button>
          ) : null}
        </div>

        {entries.map((entry) => {
          if (entry.kind === "system") {
            return (
              <div key={entry.id} className="pb-0.5 font-bold text-primary">
                {entry.text}
              </div>
            );
          }
          if (entry.kind === "input") {
            return (
              <div key={entry.id} className="flex gap-1.5 break-all pb-0.5 pt-1.5 font-semibold text-foreground">
                <span className="font-bold text-primary">$</span>
                <span>{entry.text}</span>
              </div>
            );
          }
          if (entry.kind === "stdout") {
            return (
              <pre
                key={entry.id}
                className="m-0 whitespace-pre-wrap break-words p-0 font-inherit text-foreground"
              >
                {entry.text}
              </pre>
            );
          }
          if (entry.kind === "stderr") {
            return (
              <div key={entry.id} className="flex flex-col gap-1.5">
                <pre
                  className="m-0 whitespace-pre-wrap break-words p-0 font-inherit text-destructive"
                >
                  {entry.text}
                </pre>
                {entry.showInstallButton ? (
                  <div className="py-1">
                    <Button size="sm" onClick={() => void onInstallTooling?.()} disabled={isInstalling}>
                      {isInstalling ? "installing tooling over ssh..." : `Install ${targetTool} on ${status?.ssh_host || "host"}`}
                    </Button>
                  </div>
                ) : null}
              </div>
            );
          }
          return (
            <div
              key={entry.id}
              className={`py-0.5 text-[13px] ${entry.exitCode === 0 ? "text-primary" : entry.exitCode !== undefined ? "text-destructive" : "text-muted-foreground"}`}
            >
              {entry.text}
            </div>
          );
        })}
      </div>

      {/* Terminal Input Bar */}
      <form
        onSubmit={handleFormSubmit}
        className="flex flex-none items-center gap-2 border-t border-border bg-muted/50 p-2 px-3"
      >
        <Label htmlFor="sandbox-terminal-command" className="font-mono text-[13px] font-bold text-primary">$</Label>
        <Input
          id="sandbox-terminal-command"
          ref={inputRef}
          value={commandInput}
          onChange={(event) => setCommandInput(event.target.value)}
          onKeyDown={handleKeyDown}
          aria-label="Sandbox command"
          placeholder={
            status?.provisioned
              ? "Type command to execute inside sandbox (e.g. gcc -O2 poc.c -o poc && ./poc)..."
              : "Sandbox not provisioned — select a fleet host or click install above."
          }
          className="flex-1 font-mono"
          disabled={execMut.isPending}
          autoFocus
        />
        <Button
          type="submit"
          disabled={execMut.isPending || !commandInput.trim() || !status?.provisioned}
        >
          {execMut.isPending ? "executing…" : "run ⏎"}
        </Button>
      </form>
    </div>
  );
}
