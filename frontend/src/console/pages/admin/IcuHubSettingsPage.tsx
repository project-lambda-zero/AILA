/** God-tier configuration and operational visibility for standalone ICUHUB. */
import { useEffect, useState } from "react";
import type { FormEvent, JSX } from "react";

import { useIsGodTierAdmin } from "../../../api/admin";
import {
  useCreateIcuHubConnection,
  useIcuHubConnections,
  useIcuHubMcpTools,
  useIcuHubProbe,
  useIcuHubSettings,
  useUpdateIcuHubSettings,
} from "../../../api/icuhub";
import type {
  IcuHubConnection,
  IcuHubConnectionCreate,
  IcuHubScmConnectionKind,
  IcuHubSettings,
  IcuHubSettingsUpdate,
} from "../../../api/icuhub";
import type { ModulePageProps } from "../../contract";
import { css } from "../../css";
import { toast } from "../../toast";
import { StatusBadge } from "../badges";
import { Panel, QueryState } from "../../ui";
import StructuredValue from "../StructuredValue";
import { ActionButton, AdminWindow, FAINT, Field, KvGrid, Table, actionRow, controlStyle, fmtTime } from "./kit";

interface Draft {
  enabled: boolean;
  mcp_enabled: boolean;
  mcp_allow_writes: boolean;
  base_url: string;
  request_timeout_seconds: number;
  verify_tls: boolean;
  ca_bundle: string;
}

const toDraft = (s: IcuHubSettings): Draft => ({
  enabled: s.enabled,
  mcp_enabled: s.mcp_enabled,
  mcp_allow_writes: s.mcp_allow_writes,
  base_url: s.base_url,
  request_timeout_seconds: s.request_timeout_seconds,
  verify_tls: s.verify_tls,
  ca_bundle: s.ca_bundle ?? "",
});

const SCM_KIND_LABEL: Record<IcuHubScmConnectionKind, string> = {
  generic_git: "generic Git (HTTPS)",
  github: "GitHub.com / Enterprise Cloud",
  github_enterprise_server: "GitHub Enterprise Server",
  gitlab: "GitLab.com",
  gitlab_self_managed: "GitLab Self-Managed",
};

const SCM_DEFAULT_BASE_URL: Record<IcuHubScmConnectionKind, string> = {
  generic_git: "",
  github: "https://api.github.com",
  github_enterprise_server: "",
  gitlab: "https://gitlab.com/api/v4",
  gitlab_self_managed: "",
};

interface ConnectionDraft {
  kind: IcuHubScmConnectionKind;
  slug: string;
  display_name: string;
  base_url: string;
  token: string;
  username: string;
  default_ref: string;
  archive_max_bytes: string;
}

const emptyConnectionDraft = (kind: IcuHubScmConnectionKind = "github"): ConnectionDraft => ({
  kind,
  slug: "",
  display_name: "",
  base_url: SCM_DEFAULT_BASE_URL[kind],
  token: "",
  username: "",
  default_ref: "",
  archive_max_bytes: "",
});

function Check({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled?: boolean; onChange: (value: boolean) => void }): JSX.Element {
  return (
    <label style={css("display:flex;align-items:center;gap:8px;min-height:max(32px,var(--control-h));color:var(--text-primary);font-family:var(--font-sans);font-size:0.875rem;cursor:pointer;")}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} style={css("width:24px;height:24px;margin:0;accent-color:var(--accent);")} />
      {label.charAt(0).toUpperCase() + label.slice(1)}
    </label>
  );
}

function ProbeBadge({ value }: { value: string }): JSX.Element {
  return <StatusBadge value={value} tone={value === "ready" ? "ok" : value === "error" ? "err" : value === "disabled" ? "muted" : "warn"} />;
}

export default function IcuHubSettingsPage(props: ModulePageProps): JSX.Element {
  const godTier = useIsGodTierAdmin();
  const settings = useIcuHubSettings();
  const update = useUpdateIcuHubSettings();
  const probe = useIcuHubProbe();
  const createConnection = useCreateIcuHubConnection();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [credential, setCredential] = useState("");
  const [clearCredential, setClearCredential] = useState(false);
  const [connectionDraft, setConnectionDraft] = useState<ConnectionDraft>(() => emptyConnectionDraft());
  const [createdConnection, setCreatedConnection] = useState<IcuHubConnection | null>(null);

  const current = settings.data ?? null;
  const operational = godTier && Boolean(current?.enabled && current.credential_configured);
  const mcpOperational = operational && Boolean(current?.mcp_enabled);
  const connections = useIcuHubConnections(operational);
  const tools = useIcuHubMcpTools(mcpOperational);

  useEffect(() => {
    if (settings.data) setDraft(toDraft(settings.data));
  }, [settings.data]);

  if (!godTier) {
    return (
      <AdminWindow page={props}>
        <div style={css(FAINT + "font-size:0.875rem;")}>ICUHUB is restricted to god-tier admins (admin with no team).</div>
      </AdminWindow>
    );
  }

  const env = (key: string): boolean => current?.configuration_sources[key] === "environment";
  const save = (event?: FormEvent): void => {
    event?.preventDefault();
    if (!draft) return;
    const baseUrl = draft.base_url.trim().replace(/\/+$/, "");
    if (!/^https?:\/\/[^/]+(?:\/[^?#]*)?$/.test(baseUrl)) {
      toast.error("ICUHUB base URL must be an absolute http(s) service root");
      return;
    }
    const body: IcuHubSettingsUpdate = {
      ...draft,
      base_url: baseUrl,
      ca_bundle: draft.ca_bundle.trim() || null,
    };
    if (clearCredential) body.credential = null;
    else if (credential) body.credential = credential;
    update.mutate(body, {
      onSuccess: (saved) => {
        setDraft(toDraft(saved));
        setCredential("");
        setClearCredential(false);
        probe.reset();
        toast.success("ICUHUB settings saved; run probe to verify live access");
      },
      onError: (error) => toast.fail("save ICUHUB settings", error),
    });
  };

  const runProbe = (): void => {
    probe.mutate(undefined, {
      onSuccess: (result) => {
        if (result.rest.status === "ready" && result.mcp.status === "ready") toast.success("ICUHUB REST and MCP probes passed");
        else if (result.rest.status === "error" || result.mcp.status === "error") toast.error("ICUHUB probe reported an error; inspect the health details");
        else toast.info("ICUHUB probe completed with integration disabled or not configured");
        if (operational) void connections.refetch();
        if (mcpOperational) void tools.refetch();
      },
      onError: (error) => toast.fail("probe ICUHUB", error),
    });
  };

  const createScmConnection = (event?: FormEvent): void => {
    event?.preventDefault();
    const slug = connectionDraft.slug.trim();
    const displayName = connectionDraft.display_name.trim();
    const baseUrl = connectionDraft.base_url.trim().replace(/\/+$/, "");
    const token = connectionDraft.token.trim();
    if (!slug || slug.length > 64 || !displayName || displayName.length > 200) {
      toast.error("Connection slug (1-64 chars) and display name (1-200 chars) are required");
      return;
    }
    let parsed: URL;
    try {
      parsed = new URL(baseUrl);
    } catch {
      toast.error("Enter an absolute API or HTTPS clone URL");
      return;
    }
    if (!["https:", "http:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
      toast.error("Connection URL must be an absolute http(s) URL without userinfo, query, or fragment");
      return;
    }
    if (connectionDraft.kind === "generic_git" && parsed.protocol !== "https:") {
      toast.error("Generic Git connections require an HTTPS clone URL");
      return;
    }
    if (connectionDraft.kind !== "generic_git" && !token) {
      toast.error("An access token is required for GitHub and GitLab connections");
      return;
    }
    const archiveMax = connectionDraft.archive_max_bytes.trim();
    if (archiveMax && (!/^\d+$/.test(archiveMax) || Number(archiveMax) < 1 || !Number.isSafeInteger(Number(archiveMax)))) {
      toast.error("Archive maximum bytes must be a positive whole number");
      return;
    }

    const common = { slug, display_name: displayName };
    let body: IcuHubConnectionCreate;
    if (connectionDraft.kind === "github" || connectionDraft.kind === "github_enterprise_server") {
      body = {
        ...common,
        kind: connectionDraft.kind,
        config: { base_url: baseUrl },
        secrets: { personal_access_token: token },
      };
    } else if (connectionDraft.kind === "gitlab" || connectionDraft.kind === "gitlab_self_managed") {
      body = {
        ...common,
        kind: connectionDraft.kind,
        config: { base_url: baseUrl },
        secrets: { access_token: token },
      };
    } else {
      const config: Extract<IcuHubConnectionCreate, { kind: "generic_git" }>["config"] = { base_url: baseUrl };
      const username = connectionDraft.username.trim();
      const defaultRef = connectionDraft.default_ref.trim();
      if (username) config.username = username;
      if (defaultRef) config.default_ref = defaultRef;
      if (archiveMax) config.archive_max_bytes = Number(archiveMax);
      body = {
        ...common,
        kind: "generic_git",
        config,
        secrets: token ? { access_token: token } : {},
      };
    }

    createConnection.mutate(body, {
      onSuccess: (created) => {
        setCreatedConnection(created);
        setConnectionDraft(emptyConnectionDraft(connectionDraft.kind));
        toast.success(`ICUHUB connection ${created.slug} created; probing ICUHUB service health`);
        runProbe();
      },
      onError: (error) => toast.fail("create ICUHUB SCM connection", error),
    });
  };

  return (
    <AdminWindow page={props}>
      <Panel
        title="ICUHUB standalone service"
        actions={<span style={css(FAINT + "font-size:0.875rem;")}>browser → AILA → ICUHUB</span>}
      >
        <QueryState loading={settings.isLoading} error={settings.error} empty={!draft} emptyTitle="Settings unavailable" emptyText="ICUHUB settings could not be loaded." onRetry={() => void settings.refetch()} />
        {draft && current ? (
          <form onSubmit={save} style={css("display:flex;flex-direction:column;gap:12px;")}>
            <div style={css("display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));gap:8px 16px;")}>
              <Check label="REST integration enabled" checked={draft.enabled} disabled={env("icuhub_enabled") || update.isPending} onChange={(enabled) => setDraft({ ...draft, enabled })} />
              <Check label="native MCP enabled" checked={draft.mcp_enabled} disabled={env("icuhub_mcp_enabled") || update.isPending} onChange={(mcp_enabled) => setDraft({ ...draft, mcp_enabled })} />
              <Check label="allow governed MCP writes" checked={draft.mcp_allow_writes} disabled={env("icuhub_mcp_allow_writes") || update.isPending} onChange={(mcp_allow_writes) => setDraft({ ...draft, mcp_allow_writes })} />
            </div>
            {draft.mcp_allow_writes ? <div style={css("color:var(--status-warn);font-size:0.875rem;")}>Write tools can create or change vendor-side objects. ICUHUB policy, approvals, and idempotency still govern every action.</div> : null}
            <div style={css("display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr));gap:12px;")}>
              <Field label={`service root URL${env("icuhub_base_url") ? " (environment controlled)" : ""}`}>
                <input type="url" value={draft.base_url} disabled={env("icuhub_base_url") || update.isPending} onChange={(e) => setDraft({ ...draft, base_url: e.target.value })} placeholder="http://127.0.0.1:8080" style={{ ...controlStyle, width: "100%" }} />
              </Field>
              <Field label={`request timeout (seconds)${env("icuhub_timeout_seconds") ? " (env)" : ""}`}>
                <input type="number" min={1} max={600} step={1} value={draft.request_timeout_seconds} disabled={env("icuhub_timeout_seconds") || update.isPending} onChange={(e) => setDraft({ ...draft, request_timeout_seconds: Number(e.target.value) })} style={{ ...controlStyle, width: "100%" }} />
              </Field>
            </div>
            <div style={css(FAINT + "font-size:0.875rem;")}>Use the service root only. AILA derives /v1, /mcp, /healthz, /readyz, and /openapi.json.</div>
            <div style={css("display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr));gap:12px;align-items:end;")}>
              <Field label={`custom CA bundle path${env("icuhub_ca_bundle") ? " (environment controlled)" : ""}`}>
                <input type="text" value={draft.ca_bundle} disabled={env("icuhub_ca_bundle") || update.isPending} onChange={(e) => setDraft({ ...draft, ca_bundle: e.target.value })} placeholder="optional /path/to/ca-bundle.pem" style={{ ...controlStyle, width: "100%" }} />
              </Field>
              <Check label="verify TLS certificates" checked={draft.verify_tls} disabled={env("icuhub_verify_tls") || update.isPending} onChange={(verify_tls) => setDraft({ ...draft, verify_tls })} />
            </div>
            <div style={actionRow}>
              <ActionButton label="Save settings" pendingLabel="Saving…" pending={update.isPending} tone="accent" onClick={() => save()} />
              <ActionButton label="Test connection" pendingLabel="Probing…" pending={probe.isPending} disabled={update.isPending || !current} tone="ok" onClick={runProbe} />
              <ActionButton label="Refresh" disabled={settings.isFetching || update.isPending} onClick={() => {
                void settings.refetch();
                if (operational) void connections.refetch();
                if (mcpOperational) void tools.refetch();
              }} />
            </div>
            <QueryState loading={false} error={update.error} empty={false} emptyText="" />
          </form>
        ) : null}
      </Panel>

      <Panel title="Write-only bearer credential" actions={current ? <StatusBadge value={current.credential_configured ? "configured" : "not configured"} tone={current.credential_configured ? "ok" : "warn"} /> : null}>
        <KvGrid rows={[["storage", "encrypted AILA SecretStore"], ["source", current?.credential_source ?? "—"], ["read-back", "disabled; replacement only"]]} />
        <div style={css("display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr));gap:12px;align-items:end;")}>
          <Field label="replace ICUHUB API key or OIDC bearer">
            <input type="password" autoComplete="new-password" value={credential} disabled={clearCredential || update.isPending} onChange={(e) => setCredential(e.target.value)} placeholder="leave blank to preserve current credential" style={{ ...controlStyle, width: "100%" }} />
          </Field>
          <Check label="clear stored credential on save" checked={clearCredential} disabled={!current?.credential_configured || update.isPending} onChange={(value) => { setClearCredential(value); if (value) setCredential(""); }} />
        </div>
        <div style={css(FAINT + "font-size:0.875rem;")}>The credential is global to the configured ICUHUB tenant/service account. AILA user JWTs are never forwarded.</div>
      </Panel>

      <Panel title="Live REST and MCP health" actions={probe.data ? <span style={css(FAINT + "font-size:0.875rem;")}>{fmtTime(probe.data.checked_at)}</span> : null}>
        <QueryState loading={probe.isPending} error={probe.error} empty={!probe.data} emptyTitle="No probe results" emptyText="Run Test connection to see authenticated REST and native MCP discovery results." onRetry={runProbe} />
        {probe.data ? (
          <div style={css("display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr));gap:12px;")}>
            <div style={css("display:flex;flex-direction:column;gap:8px;")}>
              <ProbeBadge value={probe.data.rest.status} />
              <KvGrid rows={[
                ["HTTP", probe.data.rest.http_status ?? "—"],
                ["connectors", probe.data.rest.connector_count ?? "—"],
                ["connections", probe.data.rest.connection_count ?? "—"],
                ["detail", probe.data.rest.detail ?? "authenticated health, readiness, and catalog reads passed"],
              ]} />
            </div>
            <div style={css("display:flex;flex-direction:column;gap:8px;")}>
              <ProbeBadge value={probe.data.mcp.status} />
              <KvGrid rows={[
                ["discovered tools", probe.data.mcp.tool_count ?? "—"],
                ["detail", probe.data.mcp.detail ?? "authenticated initialize and tools/list passed"],
              ]} />
            </div>
          </div>
        ) : null}
      </Panel>

      <Panel title="Create SCM connection" actions={<span style={css(FAINT + "font-size:0.875rem;")}>secrets are write-only</span>}>
        {!operational ? (
          <div style={css(FAINT + "font-size:0.875rem;")}>Enable REST and configure the ICUHUB credential before creating a connection.</div>
        ) : (
          <form onSubmit={createScmConnection} style={css("display:flex;flex-direction:column;gap:12px;")}>
            <div style={css("display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr));gap:12px;")}>
              <Field label="connector kind">
                <select
                  value={connectionDraft.kind}
                  disabled={createConnection.isPending}
                  // SAFETY: option values are generated only from SCM_KIND_LABEL keys below.
                  onChange={(e) => setConnectionDraft(emptyConnectionDraft(e.target.value as IcuHubScmConnectionKind))}
                  style={{ ...controlStyle, width: "100%" }}
                >
                  {/* SAFETY: SCM_KIND_LABEL is a complete Record over IcuHubScmConnectionKind. */}
                  {(Object.keys(SCM_KIND_LABEL) as IcuHubScmConnectionKind[]).map((kind) => (
                    <option key={kind} value={kind}>{SCM_KIND_LABEL[kind]}</option>
                  ))}
                </select>
              </Field>
              <Field label="slug">
                <input value={connectionDraft.slug} maxLength={64} required disabled={createConnection.isPending} onChange={(e) => setConnectionDraft({ ...connectionDraft, slug: e.target.value })} placeholder="team-source" style={{ ...controlStyle, width: "100%" }} />
              </Field>
              <Field label="display name">
                <input value={connectionDraft.display_name} maxLength={200} required disabled={createConnection.isPending} onChange={(e) => setConnectionDraft({ ...connectionDraft, display_name: e.target.value })} placeholder="Team source repositories" style={{ ...controlStyle, width: "100%" }} />
              </Field>
              <Field label={connectionDraft.kind === "generic_git" ? "fixed HTTPS clone URL" : "vendor API base URL"}>
                <input
                  type="url"
                  value={connectionDraft.base_url}
                  required
                  disabled={createConnection.isPending}
                  onChange={(e) => setConnectionDraft({ ...connectionDraft, base_url: e.target.value })}
                  placeholder={connectionDraft.kind === "generic_git" ? "https://git.example.com/group/project.git" : connectionDraft.kind === "github_enterprise_server" ? "https://ghes.example.com/api/v3" : connectionDraft.kind === "gitlab_self_managed" ? "https://gitlab.example.com/api/v4" : SCM_DEFAULT_BASE_URL[connectionDraft.kind]}
                  style={{ ...controlStyle, width: "100%" }}
                />
              </Field>
              {connectionDraft.kind === "generic_git" ? (
                <>
                  <Field label="username (optional)">
                    <input value={connectionDraft.username} autoComplete="off" disabled={createConnection.isPending} onChange={(e) => setConnectionDraft({ ...connectionDraft, username: e.target.value })} placeholder="clone username" style={{ ...controlStyle, width: "100%" }} />
                  </Field>
                  <Field label="default ref (optional)">
                    <input value={connectionDraft.default_ref} disabled={createConnection.isPending} onChange={(e) => setConnectionDraft({ ...connectionDraft, default_ref: e.target.value })} placeholder="branch, tag, or commit" style={{ ...controlStyle, width: "100%" }} />
                  </Field>
                </>
              ) : null}
              <Field label={connectionDraft.kind === "generic_git" ? "access token (optional)" : connectionDraft.kind.startsWith("github") ? "personal access token" : "access token"}>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={connectionDraft.token}
                  required={connectionDraft.kind !== "generic_git"}
                  disabled={createConnection.isPending}
                  onChange={(e) => setConnectionDraft({ ...connectionDraft, token: e.target.value })}
                  placeholder="submitted once; never read back"
                  style={{ ...controlStyle, width: "100%" }}
                />
              </Field>
              {connectionDraft.kind === "generic_git" ? (
                <Field label="archive maximum bytes (optional)">
                  <input type="number" min={1} step={1} value={connectionDraft.archive_max_bytes} disabled={createConnection.isPending} onChange={(e) => setConnectionDraft({ ...connectionDraft, archive_max_bytes: e.target.value })} placeholder="ICUHUB default" style={{ ...controlStyle, width: "100%" }} />
                </Field>
              ) : null}
            </div>
            <div style={css(FAINT + "font-size:0.875rem;")}>AILA forwards this create request to ICUHUB. The token is stored by ICUHUB's credential broker and is never included in connection reads. GitHub and GitLab targets use owner/repository or group/project at target creation; generic Git uses the fixed clone URL above.</div>
            <div style={actionRow}>
              <ActionButton label="Create connection" pendingLabel="Creating…" pending={createConnection.isPending} tone="accent" onClick={() => createScmConnection()} />
            </div>
            <QueryState loading={false} error={createConnection.error} empty={false} emptyText="" />
          </form>
        )}
        {createdConnection ? (
          <div style={css("border:1px solid var(--accent);padding:10px;display:flex;flex-direction:column;gap:8px;")}>
            <StatusBadge value="created" tone="ok" />
            <KvGrid rows={[
              ["connection", createdConnection.display_name],
              ["id", createdConnection.id],
              ["kind", createdConnection.kind],
              ["slug", createdConnection.slug],
              ["status", createdConnection.status],
            ]} />
            <div style={css(FAINT + "font-size:0.875rem;")}>The connection row is created and the list is refreshed. The health probe verifies AILA-to-ICUHUB access; repository authentication is verified when an archive is materialized.</div>
          </div>
        ) : null}
      </Panel>

      <Panel title={`ICUHUB connections (${connections.data?.length ?? 0})`}>
        {!operational ? <div style={css(FAINT + "font-size:0.875rem;")}>Enable REST and configure a credential to load tenant connections.</div> : null}
        <QueryState loading={connections.isLoading} error={connections.error} empty={operational && !connections.data?.length} emptyTitle="No active connections" emptyText="No active connections are visible to this ICUHUB service account." onRetry={() => void connections.refetch()} />
        {operational && connections.data && connections.data.length > 0 ? (
          <Table
            caption="ICUHUB connections"
            rows={connections.data}
            rowKey={(row) => row.id}
            columns={[
              { label: "Connection", cell: (row) => <span>{row.display_name}<br /><span style={css(FAINT)}>{row.slug}</span></span> },
              { label: "Kind", cell: (row) => row.kind },
              { label: "Status", cell: (row) => <StatusBadge value={row.status} /> },
              { label: "Operation policy", cell: (row) => row.allowed_operations == null ? "connector default" : `${row.allowed_operations.length} allowed` },
            ]}
          />
        ) : null}
      </Panel>

      <Panel title={`Discovered MCP tools (${tools.data?.length ?? 0})`}>
        {!mcpOperational ? <div style={css(FAINT + "font-size:0.875rem;")}>Enable native MCP and configure a credential to discover tenant/policy-filtered tools.</div> : null}
        <QueryState loading={tools.isLoading} error={tools.error} empty={mcpOperational && !tools.data?.length} emptyTitle="Empty tool catalog" emptyText="ICUHUB returned an empty tool catalog; no connection failure was reported." onRetry={() => void tools.refetch()} />
        {mcpOperational && tools.data && tools.data.length > 0 ? (
          <Table
            caption="Discovered ICUHUB MCP tools"
            rows={tools.data}
            rowKey={(row) => row.name}
            columns={[
              { label: "Tool", cell: (row) => <span style={css("color:var(--accent);")}>{row.name}</span> },
              { label: "Description", cell: (row) => row.description || "—" },
              { label: "Authority", cell: (row) => row.annotations.readOnlyHint === true ? <StatusBadge value="read-only" tone="ok" /> : <StatusBadge value="governed action" tone="warn" /> },
              { label: "Annotations", cell: (row) => Object.entries(row.annotations).map(([key, value]) => `${key}=${String(value)}`).join(", ") || "—" },
              { label: "Input schema", cell: (row) => <StructuredValue value={row.input_schema} /> },
            ]}
          />
        ) : null}
      </Panel>
    </AdminWindow>
  );
}
