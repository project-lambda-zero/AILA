/**
 * SandboxPage -- Dedicated platform isolation & sandbox terminal window.
 *
 * Backed by the platform Systems Registry (`ManagedSystemRecord`) and
 * remote isolation backends (`nsjail` + `firecracker` over SSH). The tab
 * bodies live under ./sandbox/.
 */

import { useState } from "react";
import type { JSX } from "react";

import {
  useBootstrapSandboxTooling,
  useSandboxProbe,
  useSandboxStatus,
  useSetSandboxTarget,
  useUpdateSandboxConfig,
} from "../../api/sandbox";
import { useSystems } from "../../api/systems";
import type { ModulePageProps } from "../contract";
import { Tabs } from "../ui";
import { ConsoleWindow } from "../window";
import { apiErrMessage } from "./sandbox/helpers";
import { InteractiveSandboxTerminal } from "./sandbox/InteractiveSandboxTerminal";
import { SandboxHistoryTab } from "./sandbox/SandboxHistoryTab";
import { SandboxSettingsTab } from "./sandbox/SandboxSettingsTab";

import "./sandbox/sandbox.css";

type SandboxTab = "terminal" | "history" | "settings";
const SANDBOX_TABS: { id: SandboxTab; label: string }[] = [
  { id: "terminal", label: "Terminal" },
  { id: "history", label: "Recent runs" },
  { id: "settings", label: "Settings and policy" },
];

export default function SandboxPage(props: ModulePageProps): JSX.Element {
  const { windowId, title, isFocused, onFocus, onBack, onMinimize, isFullscreen, onToggleFullscreen } = props;

  const activeTab: SandboxTab = SANDBOX_TABS.some((tab) => tab.id === props.section)
    ? (props.section as SandboxTab)
    : "terminal";
  const [bootstrapOutput, setBootstrapOutput] = useState<string | null>(null);
  const [targetError, setTargetError] = useState<string | null>(null);

  const statusQ = useSandboxStatus();
  const probe = useSandboxProbe();
  const systemsQ = useSystems(1, 200);
  const setTarget = useSetSandboxTarget();
  const updateConfig = useUpdateSandboxConfig();
  const bootstrapTool = useBootstrapSandboxTooling();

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
    setTargetError(null);
    try {
      await updateConfig.mutateAsync({
        key: "sandbox_backend",
        body: { value: newBackend, value_type: "str" },
      });
      await probe.mutateAsync();
      await statusQ.refetch();
    } catch (error) {
      setTargetError(`Failed to change backend: ${apiErrMessage(error)}`);
    }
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
      <div className="sandbox-topbar">
        <label className="sandbox-field">
          <span>Fleet host</span>
          <select
            className="sandbox-select"
            value={activeSys ? String(activeSys.id) : ""}
            onChange={(event) => void handleSelectSystem(event.target.value)}
            disabled={setTarget.isPending || systemsQ.isLoading}
          >
            <option value="" disabled>
              {systemsQ.isLoading ? "Loading fleet systems…" : "Select a registered fleet system"}
            </option>
            {systemsList.map((system) => (
              <option key={system.id} value={String(system.id)}>
                {system.name} ({system.host}:{system.port}{system.role ? ` · ${system.role}` : ""})
              </option>
            ))}
          </select>
        </label>

        <label className="sandbox-field">
          <span>Backend</span>
          <select
            className="sandbox-select"
            value={status?.backend || "nsjail"}
            onChange={(event) => void handleBackendChange(event.target.value)}
            disabled={updateConfig.isPending}
          >
            <option value="nsjail">nsjail</option>
            <option value="firecracker">firecracker</option>
          </select>
        </label>

        <div className="sandbox-control-group" role="group" aria-label="Sandbox status and actions">
          {setTarget.isPending || probe.isPending ? (
            <span className="sandbox-status" role="status">Probing…</span>
          ) : probe.isError ? (
            <span className="sandbox-status sandbox-status--warn">Probe failed</span>
          ) : probeData ? (
            probeData.ok ? (
              <span className="sandbox-status sandbox-status--ok">Ready: {probeData.installed_path ? `${status?.backend || "nsjail"} installed` : "host reachable"}</span>
            ) : probeData.tool_missing ? (
              <span className="sandbox-status sandbox-status--warn">{status?.backend || "nsjail"} missing</span>
            ) : (
              <span className="sandbox-status sandbox-status--warn">Host unreachable</span>
            )
          ) : status?.provisioned ? (
            <span className="sandbox-status sandbox-status--ok">Ready</span>
          ) : (
            <span className="sandbox-status">Not probed</span>
          )}

          {isMissingTool ? (
            <button
              type="button"
              className="sandbox-button sandbox-button--primary"
              onClick={handleInstallTooling}
              disabled={bootstrapTool.isPending}
            >
              {bootstrapTool.isPending ? "Installing on host…" : `Install ${targetTool} on host`}
            </button>
          ) : null}

          <button
            type="button"
            className="sandbox-button"
            onClick={() => void probe.mutate()}
            disabled={probe.isPending || setTarget.isPending}
          >
            Probe
          </button>
        </div>
        {systemsQ.isError ? (
          <div className="sandbox-control-group" role="alert">
            <span className="sandbox-error">Fleet systems could not be loaded.</span>
            <button type="button" className="sandbox-button" onClick={() => void systemsQ.refetch()}>Retry</button>
          </div>
        ) : null}
      </div>

      {targetError ? (
        <div className="sandbox-alert" role="alert">
          <span>{targetError}</span>
          <button type="button" className="sandbox-button" onClick={() => setTargetError(null)}>Dismiss</button>
        </div>
      ) : null}

      {bootstrapOutput ? (
        <section className="sandbox-installer" aria-labelledby="sandbox-installer-title">
          <header>
            <h2 id="sandbox-installer-title">Installer output</h2>
            <button type="button" className="sandbox-button" onClick={() => setBootstrapOutput(null)}>Dismiss</button>
          </header>
          <pre role="region" tabIndex={0} aria-label="Installer output">{bootstrapOutput}</pre>
        </section>
      ) : null}

      <div className="sandbox-tabs">
        <Tabs
          idPrefix={`${windowId}-sandbox`}
          items={SANDBOX_TABS}
          activeId={activeTab}
          onChange={(next) => {
            if (SANDBOX_TABS.some((tab) => tab.id === next)) props.onNavigate(next);
          }}
          ariaLabel="Sandbox sections"
          activation="manual"
        >
          {activeTab === "terminal" ? (
            <InteractiveSandboxTerminal
              status={status}
              onInstallTooling={handleInstallTooling}
              isInstalling={bootstrapTool.isPending}
            />
          ) : activeTab === "history" ? (
            <div className="sandbox-tab-body"><SandboxHistoryTab /></div>
          ) : (
            <div className="sandbox-tab-body"><SandboxSettingsTab /></div>
          )}
        </Tabs>
      </div>
    </ConsoleWindow>
  );
}
