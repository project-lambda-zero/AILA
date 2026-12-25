/**
 * SandboxPage -- Dedicated platform isolation & sandbox terminal window.
 *
 * Backed by the platform Systems Registry (`ManagedSystemRecord`) and
 * remote isolation backends (`nsjail` + `firecracker` over SSH). The tab
 * bodies live under ./sandbox/.
 */

import { useState } from "react";
import type { JSX } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

import {
  useBootstrapSandboxTooling,
  useSandboxProbe,
  useSandboxStatus,
  useSetSandboxTarget,
  useUpdateSandboxConfig,
} from "../../api/sandbox";
import { useSystems } from "../../api/systems";
import type { ModulePageProps } from "../contract";
import { ConsoleWindow } from "../window";
import { apiErrMessage } from "./sandbox/helpers";
import { InteractiveSandboxTerminal } from "./sandbox/InteractiveSandboxTerminal";
import { SandboxHistoryTab } from "./sandbox/SandboxHistoryTab";
import { SandboxSettingsTab } from "./sandbox/SandboxSettingsTab";

function SandboxRequestError({ title, error, onRetry, retrying, retryLabel = "Retry" }: {
  title: string;
  error: unknown;
  onRetry: () => void;
  retrying: boolean;
  retryLabel?: string;
}): JSX.Element {
  return (
    <div className="flex flex-col items-start gap-2 p-3">
      <Alert variant="destructive">
        <AlertTitle>{title}</AlertTitle>
        <AlertDescription>{apiErrMessage(error)}</AlertDescription>
      </Alert>
      <Button variant="outline" size="sm" disabled={retrying} onClick={onRetry}>
        {retrying ? "Retrying…" : retryLabel}
      </Button>
    </div>
  );
}

export default function SandboxPage(props: ModulePageProps): JSX.Element {
  const { windowId, title, isFocused, onFocus, onBack, onMinimize, isFullscreen, onToggleFullscreen, onOpenPage } = props;

  const [activeTab, setActiveTab] = useState<"terminal" | "history" | "settings">("terminal");
  const [bootstrapOutput, setBootstrapOutput] = useState<string | null>(null);
  const [targetError, setTargetError] = useState<string | null>(null);

  const statusQ = useSandboxStatus();
  const probe = useSandboxProbe();
  const systemsQ = useSystems(1, 200);
  const setTarget = useSetSandboxTarget();
  const updateConfig = useUpdateSandboxConfig();
  const bootstrapTool = useBootstrapSandboxTooling();
  const refetchStatus = statusQ.refetch;

  const status = statusQ.data;
  const probeData = probe.data;
  const systemsList = systemsQ.data?.items ?? [];

  const activeSys = systemsList.find(
    (s) => s.host === status?.ssh_host || s.name === status?.ssh_host,
  );

  const handleSelectSystem = async (sysId: string) => {
    if (!sysId) return;
    setTargetError(null);

    const found = systemsList.find((s) => String(s.id) === sysId);
    if (found) {
      const targetBackend = (status?.backend === "none" || !status?.backend) ? "nsjail" : status.backend;
      try {
        await setTarget.mutateAsync({
          system_id: String(found.id),
          system_name: found.name || "",
          host: found.host,
          username: found.username || "root",
          port: found.port || 22,
          backend: targetBackend,
        });
        await statusQ.refetch();
      } catch (err) {
        setTargetError(`Failed to bind host: ${apiErrMessage(err)}`);
      }
    }
  };

  const handleBackendChange = async (newBackend: string) => {
    if (!status) return;
    await updateConfig.mutateAsync({
      key: "sandbox_backend",
      body: { value: newBackend, value_type: "str" },
    });
    await probe.mutateAsync();
    await statusQ.refetch();
  };

  const targetTool = status?.backend === "firecracker" ? "firecracker" : "nsjail";

  const handleInstallTooling = async () => {
    setBootstrapOutput(null);
    try {
      const res = await bootstrapTool.mutateAsync({ tool: targetTool });
      setBootstrapOutput(res.output || res.detail);
      await probe.mutateAsync();
      await statusQ.refetch();
    } catch (err) {
      setBootstrapOutput(`Install failed: ${apiErrMessage(err)}`);
    }
  };

  const isMissingTool = probeData?.tool_missing || (!status?.provisioned && Boolean(status?.ssh_host));

  return (
    <ConsoleWindow
      id={windowId}
      kind="page"
      title={title}
      isFullscreen={isFullscreen}
      isFocused={isFocused}
      onFocus={onFocus}
      onClose={onBack}
      onMinimize={onMinimize}
      onToggleFullscreen={onToggleFullscreen}
    >
      <Tabs
        value={activeTab}
        onValueChange={(value) => setActiveTab(value as "terminal" | "history" | "settings")}
        className="min-h-0 flex-1 gap-0"
      >
        <div className="flex flex-none flex-wrap items-center justify-between gap-3 border-b border-border bg-muted/50 px-3.5 py-2">
          <div className="flex flex-wrap items-center gap-2">
            <Label htmlFor="sandbox-fleet-host" className="text-xs uppercase tracking-[0.08em]">fleet host:</Label>
            <Select
              value={activeSys ? String(activeSys.id) : null}
              onValueChange={(value) => { if (value) void handleSelectSystem(value); }}
              disabled={setTarget.isPending || systemsQ.isPending || systemsQ.isError || !status}
            >
              <SelectTrigger id="sandbox-fleet-host" className="min-w-56" aria-label="Fleet host">
                <SelectValue placeholder={
                  systemsQ.isPending
                    ? "Loading fleet systems..."
                    : systemsQ.isError
                      ? "Fleet systems unavailable"
                      : statusQ.isError
                        ? "Fleet selection unavailable"
                        : systemsList.length === 0
                          ? "No fleet host available"
                          : "Select registered fleet system"
                } />
              </SelectTrigger>
              <SelectContent>
                {systemsList.map((system) => (
                  <SelectItem key={system.id} value={String(system.id)}>
                    {system.name} ({system.host}:{system.port}{system.role ? ` · ${system.role}` : ""})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Label htmlFor="sandbox-backend" className="text-xs uppercase tracking-[0.08em]">backend:</Label>
            <Select
              value={status?.backend === "nsjail" || status?.backend === "firecracker" ? status.backend : null}
              onValueChange={(value) => { if (value) void handleBackendChange(value); }}
              disabled={!status || statusQ.isError || updateConfig.isPending}
            >
              <SelectTrigger id="sandbox-backend" aria-label="Sandbox backend">
                <SelectValue placeholder={statusQ.isPending ? "Loading backend..." : status ? "No supported backend configured" : "Backend unavailable"} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="nsjail">nsjail</SelectItem>
                <SelectItem value="firecracker">firecracker</SelectItem>
              </SelectContent>
            </Select>

            {setTarget.isPending || probe.isPending ? (
              <Badge variant="outline">probing…</Badge>
            ) : probeData ? (
              probeData.ok ? (
                <Badge variant="secondary">{probeData.installed_path ? `${status?.backend || "nsjail"} ready` : "reachable"}</Badge>
              ) : probeData.tool_missing ? (
                <Badge variant="destructive">{status?.backend || "nsjail"} missing</Badge>
              ) : (
                <Badge variant="destructive">unreachable</Badge>
              )
            ) : status?.provisioned ? (
              <Badge variant="secondary">ready</Badge>
            ) : (
              <Badge variant="outline">unprobed</Badge>
            )}

            {isMissingTool ? (
              <Button size="sm" onClick={handleInstallTooling} disabled={bootstrapTool.isPending}>
                {bootstrapTool.isPending ? "installing on host…" : `install ${targetTool} on host`}
              </Button>
            ) : null}

            <Button
              variant="outline"
              size="sm"
              onClick={() => void probe.mutate()}
              disabled={!status || probe.isPending || setTarget.isPending}
            >
              probe
            </Button>
          </div>

          <TabsList aria-label="Sandbox views">
            <TabsTrigger value="terminal">&gt;_ Terminal</TabsTrigger>
            <TabsTrigger value="history">Recent Runs</TabsTrigger>
            <TabsTrigger value="settings">Settings &amp; Policy</TabsTrigger>
          </TabsList>
        </div>

      {/* Target Binding Error Banner */}
      {targetError ? (
        <Alert variant="destructive" className="flex-none rounded-none border-x-0 border-t-0">
          <AlertDescription className="flex items-center justify-between gap-2">
            <span>{targetError}</span>
            <Button variant="ghost" size="sm" onClick={() => setTargetError(null)}>dismiss</Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {/* Bootstrap Installer Log Output Banner */}
      {bootstrapOutput ? (
        <section className="flex flex-none flex-col gap-1 border-b border-border bg-muted/50 px-3.5 py-2" aria-label="Installer output">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-primary">Installer Output:</span>
            <Button variant="ghost" size="sm" onClick={() => setBootstrapOutput(null)}>dismiss</Button>
          </div>
          <pre className="m-0 max-h-[140px] overflow-auto whitespace-pre-wrap rounded-md border border-border bg-background p-2 font-mono text-[13px] text-foreground">
            {bootstrapOutput}
          </pre>
        </section>
      ) : null}

      {/* Main Surface Body */}
      {statusQ.isError || systemsQ.isError ? (
        <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto">
          {statusQ.isError ? (
            <SandboxRequestError
              title="Could not load sandbox status"
              error={statusQ.error}
              retrying={statusQ.isFetching}
              retryLabel="Retry status query"
              onRetry={() => void statusQ.refetch()}
            />
          ) : null}
          {systemsQ.isError ? (
            <SandboxRequestError
              title="Could not load fleet systems"
              error={systemsQ.error}
              retrying={systemsQ.isFetching}
              retryLabel="Retry fleet systems query"
              onRetry={() => void systemsQ.refetch()}
            />
          ) : null}
        </div>
      ) : statusQ.isPending || systemsQ.isPending ? (
        <div className="flex items-center gap-2 p-4 text-muted-foreground" role="status">
          <Spinner aria-hidden="true" /> <span>Loading sandbox configuration…</span>
        </div>
      ) : !status ? (
        <div className="flex flex-col items-start gap-2 p-3">
          <Empty><EmptyHeader><EmptyTitle>No sandbox status returned.</EmptyTitle></EmptyHeader></Empty>
          <Button variant="outline" size="sm" onClick={() => void refetchStatus()}>Retry status query</Button>
        </div>
      ) : (
        <>
          {systemsQ.isSuccess && systemsList.length === 0 ? (
            <Alert className="flex-none rounded-none border-x-0 border-t-0" role="status">
              <AlertTitle>No registered fleet systems.</AlertTitle>
              <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                <span>Register a system before binding a sandbox target.</span>
                {onOpenPage ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => onOpenPage("admin", "systems", "admin · systems")}
                  >
                    Register system
                  </Button>
                ) : null}
              </AlertDescription>
            </Alert>
          ) : null}
          {probe.isError ? (
            <SandboxRequestError
              title="Sandbox probe failed"
              error={probe.error}
              retrying={probe.isPending}
              retryLabel="Retry probe"
              onRetry={() => probe.mutate()}
            />
          ) : null}
          <TabsContent value="terminal" className="flex min-h-0 flex-1 flex-col">
            <InteractiveSandboxTerminal
              status={status}
              onInstallTooling={handleInstallTooling}
              isInstalling={bootstrapTool.isPending}
            />
          </TabsContent>
          <TabsContent value="history" className="flex min-h-0 flex-1 flex-col">
            <SandboxHistoryTab />
          </TabsContent>
          <TabsContent value="settings" className="flex min-h-0 flex-1 flex-col">
            <SandboxSettingsTab />
          </TabsContent>
        </>
      )}
      </Tabs>
    </ConsoleWindow>
  );
}
