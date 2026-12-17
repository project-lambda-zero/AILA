import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import {
  IcuHubDirectError,
  captureIcuHubIdentity,
  checkConnectionHealth,
  createConnection,
  deleteConnection,
  fetchIcuHubAccount,
  getPublicConnectorManifest,
  isIcuHubIdentityCurrent,
  listConnections,
  listCredentials,
  listPublicConnectors,
  resyncIcuHubAccount,
  revokeIcuHubAccount,
  rotateConnectionSecret,
  setConnectionPaused,
  startIcuHubLink,
  startVendorOauth,
} from "../api/icuhub";
import type {
  ConnectorManifest,
  IcuHubAccount,
  IcuHubConnection,
  IcuHubRequestOptions,
} from "../api/icuhub";
import { currentApiSession } from "../api/client";
import IcuHubSchemaForm, { initialConfig, isSecretFieldRequired, secretFieldLabel, secretFieldNames, validateConfig } from "./IcuHubSchemaForm";
import type { SecretInputMap } from "./IcuHubSchemaForm";
import IcuHubAccountFlow, { consumeIcuHubEmailCapability } from "./IcuHubAccountFlow";
import type { IcuHubEmailCapability } from "./IcuHubAccountFlow";

export function icuHubKeys(
  userId: string,
  teamId: string | null = null,
  authGeneration = currentApiSession().generation,
) {
  const root = ["icuhub", userId, teamId ?? "", authGeneration] as const;
  return {
    root,
    account: [...root, "account"] as const,
    connectors: [...root, "connectors"] as const,
    manifestRoot: [...root, "manifest"] as const,
    manifest: (kind: string) => [...root, "manifest", kind] as const,
    connections: [...root, "connections"] as const,
    credentials: [...root, "credentials"] as const,
  };
}

type Operation =
  | { kind: "idle" }
  | { kind: "linking" | "revoking" | "resyncing" | "creating" | "awaiting_oauth" }
  | { kind: "validating" | "rotating" | "pausing" | "resuming" | "deleting"; connectionId: string };

function operationMessage(error: unknown): string {
  if (error instanceof IcuHubDirectError) return error.message;
  return "The ICUHUB operation failed. No success was confirmed.";
}

function allowedByDefault(manifest: ConnectorManifest): string[] {
  return manifest.operations.filter((item) => item.classification === "read").map((item) => item.name);
}

export default function IcuHubConnectors({ userId, teamId = null }: { userId: string; teamId?: string | null }) {
  const queryClient = useQueryClient();
  const authGeneration = currentApiSession().generation;
  const identityKey = `${userId}\u0000${teamId ?? ""}\u0000${authGeneration}`;
  const activeIdentityKey = useRef(identityKey);
  activeIdentityKey.current = identityKey;
  const identity = useMemo(
    () => captureIcuHubIdentity(userId, teamId, () => activeIdentityKey.current === identityKey),
    [userId, teamId, authGeneration, identityKey],
  );
  const keys = useMemo(() => icuHubKeys(userId, teamId, authGeneration), [userId, teamId, authGeneration]);
  const operationControllers = useRef<Set<AbortController>>(new Set());
  const [selectedKind, setSelectedKind] = useState("");
  const [selectedConnectionId, setSelectedConnectionId] = useState("");
  const [slug, setSlug] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [config, setConfig] = useState<Record<string, unknown>>({});
  const [secretSelections, setSecretSelections] = useState<Record<string, string>>({});
  const [allowedOperations, setAllowedOperations] = useState<string[]>([]);
  const [operation, setOperation] = useState<Operation>({ kind: "idle" });
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [health, setHealth] = useState<Record<string, { status: string; vendorVersion: string | null }>>({});
  const [confirmDelete, setConfirmDelete] = useState("");
  const secretInputs = useRef<SecretInputMap>(new Map());
  const secretNameInputs = useRef<SecretInputMap>(new Map());
  const rotationInputs = useRef<SecretInputMap>(new Map());
  const accountFlowCounter = useRef(0);
  const emailCapability = useRef<IcuHubEmailCapability | null>(null);
  const emailCapabilityRead = useRef(false);
  const [accountFlow, setAccountFlow] = useState<{
    id: number;
    authorizationUrl: string;
    capability: IcuHubEmailCapability | null;
  } | null>(null);
  const [flowIdentityKey, setFlowIdentityKey] = useState(identityKey);
  if (flowIdentityKey !== identityKey) {
    setFlowIdentityKey(identityKey);
    setAccountFlow(null);
  }

  const accountQuery = useQuery({
    queryKey: keys.account,
    queryFn: ({ signal }) => fetchIcuHubAccount({ identity, signal }),
    enabled: Boolean(userId),
    retry: false,
  });
  const account = accountQuery.data;
  const active = account?.status === "active";
  const serviceUrl = account?.serviceUrl ?? null;
  const connectorsQuery = useQuery({
    queryKey: [...keys.connectors, serviceUrl],
    queryFn: ({ signal }) => {
      if (!serviceUrl) throw new Error("ICUHUB service URL is unavailable");
      return listPublicConnectors(serviceUrl, { signal });
    },
    enabled: Boolean(serviceUrl),
    retry: false,
  });
  const connectionsQuery = useQuery({
    queryKey: keys.connections,
    queryFn: ({ signal }) => listConnections({ identity, signal }),
    enabled: active,
    retry: false,
  });
  const credentialsQuery = useQuery({
    queryKey: keys.credentials,
    queryFn: ({ signal }) => listCredentials({ identity, signal }),
    enabled: active,
    retry: false,
  });
  const manifestQuery = useQuery({
    queryKey: [...keys.manifest(selectedKind), serviceUrl],
    queryFn: ({ signal }) => {
      if (!serviceUrl) throw new Error("ICUHUB service URL is unavailable");
      return getPublicConnectorManifest(selectedKind, serviceUrl, { signal });
    },
    enabled: Boolean(serviceUrl && selectedKind),
    retry: false,
  });
  const manifest = manifestQuery.data;

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const marker = params.get("icuhub");
    if (marker === "linked") setNotice("ICUHUB account link returned; account status is being refreshed.");
    if (marker === "link_failed") setError("ICUHUB account linking failed or was cancelled.");
    const vendorMarker = params.get("icuhub_oauth");
    if (vendorMarker === "authorized") {
      setNotice("Vendor authorization returned; verify the refreshed connection status before use.");
      void queryClient.invalidateQueries({ queryKey: keys.connections });
    }
    if (vendorMarker === "failed" || vendorMarker === "cancelled") {
      setError("Vendor authorization was not completed.");
    }
    if (marker === "linked" || marker === "link_failed") {
      params.delete("icuhub");
    }
    if (["authorized", "failed", "cancelled"].includes(vendorMarker ?? "")) {
      params.delete("icuhub_oauth");
    }
    if (["linked", "link_failed"].includes(marker ?? "") || ["authorized", "failed", "cancelled"].includes(vendorMarker ?? "")) {
      const query = params.toString();
      window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
    }
  }, []);

  useEffect(() => {
    if (!manifest) return;
    setError("");
    clearSecrets();
    setSecretSelections({});
    try {
      setConfig(initialConfig(manifest.configSchema));
      setAllowedOperations(allowedByDefault(manifest));
    } catch {
      setConfig({});
      setAllowedOperations([]);
    }
  }, [manifest]);

  useEffect(() => {
    setSelectedKind("");
    setSelectedConnectionId("");
    setSlug("");
    setDisplayName("");
    setConfig({});
    setSecretSelections({});
    setAllowedOperations([]);
    setOperation({ kind: "idle" });
    setError("");
    setNotice("");
    setHealth({});
    setConfirmDelete("");
    clearSecrets();
    return () => {
      for (const controller of operationControllers.current) controller.abort();
      operationControllers.current.clear();
      clearSecrets();
      secretInputs.current.clear();
      secretNameInputs.current.clear();
      rotationInputs.current.clear();
      void queryClient.cancelQueries({ queryKey: keys.root });
      queryClient.removeQueries({ queryKey: keys.root });
    };
  }, [queryClient, identityKey]);

  useEffect(() => {
    if (!account) return;
    if (!emailCapabilityRead.current) {
      emailCapabilityRead.current = true;
      emailCapability.current = consumeIcuHubEmailCapability();
    }
    const capability = emailCapability.current;
    if (!capability) return;
    if (!capability.token || !capability.requestId) {
      setError("The ICUHUB email link is incomplete. Request a new email and try again.");
      return;
    }
    if (!account.serviceUrl) {
      setError("The ICUHUB service URL is unavailable. Contact a platform administrator before using this email link.");
      return;
    }
    if (!isIcuHubIdentityCurrent(identity)) return;
    accountFlowCounter.current += 1;
    setError("");
    setNotice("");
    setAccountFlow({
      id: accountFlowCounter.current,
      authorizationUrl: `${account.serviceUrl}/oauth/authorize`,
      capability,
    });
    emailCapability.current = null;
  }, [identityKey, account]);

  function clearSecrets() {
    for (const input of secretInputs.current.values()) if (input) input.value = "";
    for (const input of secretNameInputs.current.values()) if (input) input.value = "";
    for (const input of rotationInputs.current.values()) if (input) input.value = "";
  }

  function changeSecretSelection(field: string, credentialId: string) {
    const valueInput = secretInputs.current.get(field);
    if (valueInput) valueInput.value = "";
    const nameInput = secretNameInputs.current.get(field);
    if (nameInput) nameInput.value = "";
    setSecretSelections((current) => ({ ...current, [field]: credentialId }));
  }

  function operationOptions(): { options: IcuHubRequestOptions; release: () => void } {
    const controller = new AbortController();
    operationControllers.current.add(controller);
    return {
      options: { identity, signal: controller.signal },
      release: () => {
        operationControllers.current.delete(controller);
      },
    };
  }

  async function directFailure(cause: unknown, options: IcuHubRequestOptions) {
    if (!isIcuHubIdentityCurrent(identity)) return;
    setError(operationMessage(cause));
    if (!(cause instanceof IcuHubDirectError) || !["token_expired", "grant_revoked", "grant_disabled"].includes(cause.code)) {
      return;
    }
    try {
      const synced = await resyncIcuHubAccount(options);
      if (!isIcuHubIdentityCurrent(identity)) return;
      queryClient.setQueryData<IcuHubAccount>(keys.account, synced);
      clearSecrets();
      if (synced.status !== "active") {
        setConfig({});
        setSelectedConnectionId("");
        setConfirmDelete("");
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: keys.connectors }),
        queryClient.invalidateQueries({ queryKey: keys.connections }),
        queryClient.invalidateQueries({ queryKey: keys.credentials }),
        queryClient.invalidateQueries({ queryKey: keys.manifestRoot }),
      ]);
    } catch (resyncCause) {
      if (isIcuHubIdentityCurrent(identity)) {
        setError(`${operationMessage(cause)} Account resynchronization failed: ${operationMessage(resyncCause)}`);
      }
    }
  }

  async function accountAction(
    kind: "linking" | "revoking" | "resyncing",
    authorizationMode: "bootstrap" | "full" = "bootstrap",
  ) {
    const { options, release } = operationOptions();
    setOperation({ kind });
    setError("");
    setNotice("");
    try {
      if (kind === "linking") {
        const started = await startIcuHubLink(authorizationMode, options);
        if (!options.signal?.aborted && isIcuHubIdentityCurrent(identity)) {
          accountFlowCounter.current += 1;
          setAccountFlow({
            id: accountFlowCounter.current,
            authorizationUrl: started.authorizationUrl,
            capability: null,
          });
        }
        return;
      }
      if (kind === "resyncing") {
        const synced = await resyncIcuHubAccount(options);
        if (!isIcuHubIdentityCurrent(identity)) return;
        queryClient.setQueryData<IcuHubAccount>(keys.account, synced);
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: keys.connectors }),
          queryClient.invalidateQueries({ queryKey: keys.connections }),
          queryClient.invalidateQueries({ queryKey: keys.credentials }),
          queryClient.invalidateQueries({ queryKey: keys.manifestRoot }),
        ]);
        setNotice("ICUHUB account and connection metadata resynchronized.");
      } else {
        await revokeIcuHubAccount(options);
        if (!isIcuHubIdentityCurrent(identity)) return;
        clearSecrets();
        await queryClient.invalidateQueries({ queryKey: keys.root });
        setSelectedConnectionId("");
        setNotice("ICUHUB grant revoked.");
      }
    } catch (cause) {
      if (isIcuHubIdentityCurrent(identity)) setError(operationMessage(cause));
    } finally {
      release();
      if (isIcuHubIdentityCurrent(identity)) setOperation({ kind: "idle" });
    }
  }

  async function submitConnection(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!active || !manifest || schemaSupport.error || operation.kind !== "idle") return;
    const configErrors = validateConfig(manifest.configSchema, config);
    if (configErrors.length) {
      setError(configErrors.join(" "));
      return;
    }
    const secrets: Record<string, string> = {};
    const secretNames: Record<string, string> = {};
    const credentialIds: Record<string, string> = {};
    const secretErrors: string[] = [];
    for (const name of secretFieldNames(manifest.configSchema)) {
      const label = secretFieldLabel(manifest.configSchema, name);
      const credentialId = secretSelections[name] ?? "";
      if (credentialId) {
        credentialIds[name] = credentialId;
        continue;
      }
      const value = secretInputs.current.get(name)?.value ?? "";
      const secretName = secretNameInputs.current.get(name)?.value.trim() ?? "";
      if (!value) {
        if (isSecretFieldRequired(manifest.configSchema, name, config)) {
          secretErrors.push(`${label}: choose a saved credential or enter a new secret.`);
        } else if (secretName) {
          secretErrors.push(`${label}: enter a secret value for the new secret.`);
        }
        continue;
      }
      if (!secretName) {
        secretErrors.push(`${label}: enter a name for the new secret.`);
        continue;
      }
      secrets[name] = value;
      secretNames[name] = secretName;
    }
    if (secretErrors.length) {
      setError(secretErrors.join(" "));
      return;
    }
    const { options, release } = operationOptions();
    clearSecrets();
    setOperation({ kind: "creating" });
    setError("");
    setNotice("Creating personal connection…");
    let created: IcuHubConnection | null = null;
    let stage: "creating" | "validating" | "authorizing" = "creating";
    try {
      const newConnection = await createConnection({
        kind: manifest.kind,
        slug,
        displayName,
        config,
        secrets,
        credentialIds,
        secretNames,
        allowedOperations,
      }, options);
      created = newConnection;
      if (!isIcuHubIdentityCurrent(identity)) return;
      setSelectedConnectionId(newConnection.id);
      stage = "validating";
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: keys.connections }),
        queryClient.invalidateQueries({ queryKey: keys.credentials }),
      ]);
      setNotice(`Connection ${newConnection.displayName} created. Validating connectivity…`);
      const report = await checkConnectionHealth(newConnection.id, options);
      if (!isIcuHubIdentityCurrent(identity)) return;
      setHealth((current) => ({ ...current, [newConnection.id]: report }));
      if (!["healthy", "ok", "ready", "up", "passed", "success", "succeeded"].includes(report.status.toLowerCase())) {
        setNotice("");
        setError(`Connection ${newConnection.displayName} was created, but connectivity validation returned ${report.status}. Review or delete the connection before authorizing it.`);
        return;
      }
      setNotice(`Connection ${newConnection.displayName} created and connectivity validated (${report.status}). Select the exact connections to authorize in the ICUHUB authorization panel.`);
      setSlug("");
      setDisplayName("");
      setConfig(initialConfig(manifest.configSchema));
      stage = "authorizing";
      const started = await startIcuHubLink("full", options);
      if (!options.signal?.aborted && isIcuHubIdentityCurrent(identity)) {
        accountFlowCounter.current += 1;
        setAccountFlow({
          id: accountFlowCounter.current,
          authorizationUrl: started.authorizationUrl,
          capability: null,
        });
      }
    } catch (cause) {
      if (isIcuHubIdentityCurrent(identity)) setNotice("");
      if (!created) {
        await directFailure(cause, options);
      } else if (isIcuHubIdentityCurrent(identity)) {
        setError(stage === "validating"
          ? `Connection ${created.displayName} was created, but connectivity could not be validated. ${operationMessage(cause)}`
          : `Connection ${created.displayName} was created and validated, but authorization could not be started. ${operationMessage(cause)}`);
      }
    } finally {
      release();
      if (isIcuHubIdentityCurrent(identity)) {
        clearSecrets();
        setOperation({ kind: "idle" });
      }
    }
  }

  async function rotate(connectionId: string, field: string) {
    const input = rotationInputs.current.get(field);
    const value = input?.value ?? "";
    if (!value || operation.kind !== "idle") return;
    const { options, release } = operationOptions();
    if (input) input.value = "";
    setOperation({ kind: "rotating", connectionId });
    setError("");
    setNotice("");
    try {
      await rotateConnectionSecret(connectionId, field, value, options);
      if (!isIcuHubIdentityCurrent(identity)) return;
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: keys.connections }),
        queryClient.invalidateQueries({ queryKey: keys.credentials }),
      ]);
      setNotice("Credential rotated. The value was not retained.");
    } catch (cause) {
      await directFailure(cause, options);
    } finally {
      release();
      if (isIcuHubIdentityCurrent(identity)) {
        if (input) input.value = "";
        setOperation({ kind: "idle" });
      }
    }
  }

  async function connectionAction(
    kind: "validating" | "pausing" | "resuming" | "deleting",
    connection: IcuHubConnection,
  ) {
    if (operation.kind !== "idle") return;
    const { options, release } = operationOptions();
    setOperation({ kind, connectionId: connection.id });
    setError("");
    setNotice("");
    try {
      if (kind === "validating") {
        const report = await checkConnectionHealth(connection.id, options);
        if (!isIcuHubIdentityCurrent(identity)) return;
        setHealth((current) => ({ ...current, [connection.id]: report }));
        setNotice(`Connection health: ${report.status}.`);
      } else if (kind === "deleting") {
        await deleteConnection(connection.id, options);
        if (!isIcuHubIdentityCurrent(identity)) return;
        setConfirmDelete("");
        setSelectedConnectionId("");
        setNotice("Connection deleted.");
      } else {
        await setConnectionPaused(connection.id, kind === "pausing", options);
        if (!isIcuHubIdentityCurrent(identity)) return;
        setNotice(kind === "pausing" ? "Connection paused." : "Connection resumed.");
      }
      await queryClient.invalidateQueries({ queryKey: keys.connections });
    } catch (cause) {
      await directFailure(cause, options);
    } finally {
      release();
      if (isIcuHubIdentityCurrent(identity)) setOperation({ kind: "idle" });
    }
  }

  async function launchOauth(connectionId: string) {
    if (operation.kind !== "idle") return;
    const { options, release } = operationOptions();
    setOperation({ kind: "awaiting_oauth" });
    setError("");
    try {
      const url = await startVendorOauth(connectionId, options);
      if (isIcuHubIdentityCurrent(identity)) window.location.assign(url);
    } catch (cause) {
      await directFailure(cause, options);
    } finally {
      release();
      if (isIcuHubIdentityCurrent(identity)) setOperation({ kind: "idle" });
    }
  }

  const busy = operation.kind !== "idle" || accountFlow !== null;
  const selectedConnection = connectionsQuery.data?.find((item) => item.id === selectedConnectionId);
  const schemaSupport = useMemo(() => {
    if (!manifest) return { secretFields: [] as string[], error: "" };
    try {
      initialConfig(manifest.configSchema);
      return { secretFields: secretFieldNames(manifest.configSchema), error: "" };
    } catch (cause) {
      return {
        secretFields: [] as string[],
        error: cause instanceof Error ? cause.message : "unsupported-schema",
      };
    }
  }, [manifest]);
  const manifestSecretFields = schemaSupport.secretFields;
  const configErrors = useMemo(() => {
    if (!manifest || schemaSupport.error) return [] as string[];
    return validateConfig(manifest.configSchema, config);
  }, [manifest, schemaSupport.error, config]);

  return (
    <section className="icuhub-connectors" aria-label="ICUHUB connectors">
      <div className="icuhub-account-header">
        <div>
          <strong>Personal connections</strong>
          <p>Credentials are sent directly from this browser to ICUHUB. AILA stores only account-link and nonsecret connection metadata.</p>
        </div>
        {account ? <span className={`icuhub-status icuhub-status--${account.status}`}>{account.status.replaceAll("_", " ")}</span> : null}
      </div>

      {accountQuery.isLoading ? <p role="status">Loading personal ICUHUB settings…</p> : null}
      {accountQuery.isError ? <p role="alert">ICUHUB account status is unavailable.</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      {notice ? <p role="status">{notice}</p> : null}

      {accountFlow ? (
        <IcuHubAccountFlow
          key={`${identityKey}:${accountFlow.id}`}
          authorizationUrl={accountFlow.authorizationUrl}
          identity={identity}
          capability={accountFlow.capability}
          onClose={() => setAccountFlow(null)}
          onNavigate={(url) => {
            if (isIcuHubIdentityCurrent(identity)) window.location.assign(url);
          }}
        />
      ) : null}

      {account?.status === "not_configured" ? (
        <p>ICUHUB is not configured for this AILA deployment. Contact a platform administrator.</p>
      ) : null}
      {account && ["unlinked", "revoked"].includes(account.status) ? (
        <button type="button" disabled={busy} onClick={() => void accountAction("linking", "bootstrap")}>
          {operation.kind === "linking" ? "Preparing authorization…" : "Connect ICUHUB account"}
        </button>
      ) : null}
      {account?.status === "reauthorization_required" ? (
        <button type="button" disabled={busy} onClick={() => void accountAction("linking", "full")}>
          {operation.kind === "linking" ? "Preparing authorization…" : "Reauthorize ICUHUB account"}
        </button>
      ) : null}
      {account?.status === "unavailable" ? (
        <button type="button" onClick={() => void accountQuery.refetch()}>Retry account status</button>
      ) : null}

      {account ? (
        <div className="icuhub-account-metadata">
          {account.accountLabel ? <span>Account: {account.accountLabel}</span> : null}
          {account.lastVerifiedAt ? <span>Last verified: {account.lastVerifiedAt}</span> : null}
          {account.statusReason ? <span>Reason: {account.statusReason}</span> : null}
        </div>
      ) : null}

      {active ? (
        <>
          <div className="icuhub-account-actions">
            <button type="button" disabled={busy} onClick={() => void accountAction("linking", "full")}>
              {operation.kind === "linking" ? "Preparing authorization…" : "Reauthorize connections"}
            </button>
            <button type="button" disabled={busy} onClick={() => void accountAction("resyncing")}>
              {operation.kind === "resyncing" ? "Resyncing…" : "Resync metadata"}
            </button>
            <button type="button" className="danger" disabled={busy} onClick={() => void accountAction("revoking")}>
              {operation.kind === "revoking" ? "Revoking…" : "Revoke ICUHUB grant"}
            </button>
          </div>

          <section aria-label="Existing connections">
            <h3>Your connections</h3>
            {connectionsQuery.isLoading ? <p role="status">Loading connections…</p> : null}
            {connectionsQuery.isError ? <p role="alert">Connections could not be loaded.</p> : null}
            {connectionsQuery.data?.length === 0 ? <p>No personal connections are selected by this grant.</p> : null}
            {connectionsQuery.data?.map((connection) => {
              const connectionBusy = busy && "connectionId" in operation && operation.connectionId === connection.id;
              const healthReport = health[connection.id];
              return (
                <article className="icuhub-connection" key={connection.id}>
                  <div>
                    <strong>{connection.displayName}</strong>
                    <span>{connection.kind} · {connection.slug}</span>
                    <span>
                      status: {connection.status}
                      {connection.healthStatus || healthReport ? ` · health: ${healthReport?.status ?? connection.healthStatus}` : ""}
                      {connection.enrollmentStatus ? ` · enrollment: ${connection.enrollmentStatus}` : ""}
                    </span>
                  </div>
                  <button type="button" disabled={busy} onClick={() => {
                    setSelectedConnectionId(connection.id);
                    setSelectedKind(connection.kind);
                    setConfirmDelete("");
                  }}>Manage</button>
                  {selectedConnection?.id === connection.id && manifest?.kind === connection.kind ? (
                    <div className="icuhub-connection-management">
                      <button type="button" disabled={busy} onClick={() => void connectionAction("validating", connection)}>
                        {connectionBusy && operation.kind === "validating" ? "Checking…" : "Check health"}
                      </button>
                      {connection.status === "paused" ? (
                        <button type="button" disabled={busy} onClick={() => void connectionAction("resuming", connection)}>Resume</button>
                      ) : (
                        <button type="button" disabled={busy || connection.status === "disabled"} onClick={() => void connectionAction("pausing", connection)}>Pause</button>
                      )}
                      {manifest.enrollment?.oauth.supported ? (
                        <button type="button" disabled={busy} onClick={() => void launchOauth(connection.id)}>
                          {operation.kind === "awaiting_oauth" ? "Opening vendor authorization…" : "Authorize with vendor"}
                        </button>
                      ) : null}
                      {confirmDelete === connection.id ? (
                        <>
                          <span>Delete this connection and its stored credentials?</span>
                          <button type="button" className="danger" disabled={busy} onClick={() => void connectionAction("deleting", connection)}>Confirm delete</button>
                          <button type="button" disabled={busy} onClick={() => setConfirmDelete("")}>Cancel</button>
                        </>
                      ) : (
                        <button type="button" className="danger" disabled={busy} onClick={() => setConfirmDelete(connection.id)}>Delete</button>
                      )}
                      {manifestSecretFields.length ? (
                        <fieldset>
                          <legend>Rotate credentials</legend>
                          {manifestSecretFields.map((field) => (
                            <div className="icuhub-rotate-row" key={field}>
                              <label htmlFor={`rotate-${connection.id}-${field}`}>New {secretFieldLabel(manifest.configSchema, field)} value</label>
                              <input
                                id={`rotate-${connection.id}-${field}`}
                                type="password"
                                autoComplete="new-password"
                                ref={(element) => {
                                  rotationInputs.current.set(field, element);
                                }}
                              />
                              <button type="button" disabled={busy} onClick={() => void rotate(connection.id, field)}>Rotate {secretFieldLabel(manifest.configSchema, field)}</button>
                            </div>
                          ))}
                        </fieldset>
                      ) : null}
                    </div>
                  ) : null}
                </article>
              );
            })}
          </section>
        </>
      ) : null}

      <section aria-label="ICUHUB connector catalog">
        <h3>Connector catalog</h3>
        <p>Browse connector capabilities and configuration schemas without linking an ICUHUB account.</p>
        {account && !serviceUrl ? <p>The connector catalog is unavailable because the ICUHUB service URL is not configured.</p> : null}
        {connectorsQuery.isLoading ? <p role="status">Loading connector catalog…</p> : null}
        {connectorsQuery.isError ? <p role="alert">The connector catalog could not be loaded.</p> : null}
        {connectorsQuery.data?.length === 0 ? <p>No connectors are registered.</p> : null}
        {connectorsQuery.data?.length ? (
          <div className="icuhub-catalog">
            {connectorsQuery.data.map((connector) => {
              const operations = Object.keys(connector.operations);
              const actions = Object.keys(connector.actions);
              return (
                <article className="icuhub-connection" key={connector.kind}>
                  <div>
                    <strong>{connector.kind}</strong>
                    {connector.capabilities.length ? <span>Capabilities: {connector.capabilities.join(", ")}</span> : null}
                    {operations.length ? <span>Operations: {operations.join(", ")}</span> : null}
                    {actions.length ? <span>Actions: {actions.join(", ")}</span> : null}
                  </div>
                  <button
                    type="button"
                    aria-pressed={selectedKind === connector.kind}
                    disabled={busy || selectedKind === connector.kind}
                    onClick={() => {
                      setSelectedKind(connector.kind);
                      setSelectedConnectionId("");
                      setConfig({});
                      setSecretSelections({});
                      clearSecrets();
                    }}
                  >
                    Select {connector.kind}
                  </button>
                </article>
              );
            })}
          </div>
        ) : null}
        {selectedKind && manifestQuery.isLoading ? <p role="status">Loading full manifest…</p> : null}
        {manifestQuery.isError ? <p role="alert">The connector manifest could not be loaded.</p> : null}
        {manifest ? (
          <div className="icuhub-manifest-metadata">
            {manifest.displayName ? <strong>{manifest.displayName}</strong> : null}
            {manifest.description ? <p>{manifest.description}</p> : null}
            <span>Version {manifest.version}</span>
            <span>Authentication: {manifest.auth.join(", ")}</span>
            {manifest.scopes.length ? (
              <details>
                <summary>Required vendor scopes and probes</summary>
                <ul>{manifest.scopes.map((scope) => <li key={scope.name}><strong>{scope.name}</strong>: {scope.probe}</li>)}</ul>
              </details>
            ) : null}
          </div>
        ) : null}
        {manifest && !active ? (
          <p>Connect or reauthorize your ICUHUB account to create or manage personal connections. This manifest remains read-only.</p>
        ) : null}
        {manifest ? (
          <form onSubmit={(event) => void submitConnection(event)}>
            <fieldset disabled={!active || busy}>
              <legend>Personal connection details</legend>
              <div className="icuhub-field">
                <label htmlFor="icuhub-connection-slug">Slug</label>
                <input id="icuhub-connection-slug" required minLength={1} maxLength={64} value={slug} onChange={(event) => setSlug(event.target.value)} />
              </div>
              <div className="icuhub-field">
                <label htmlFor="icuhub-connection-name">Display name</label>
                <input id="icuhub-connection-name" required minLength={1} maxLength={200} value={displayName} onChange={(event) => setDisplayName(event.target.value)} />
              </div>
              {active && credentialsQuery.isLoading ? <p role="status">Loading saved secrets…</p> : null}
              {active && credentialsQuery.isError ? (
                <div role="alert">
                  <p>Saved secrets could not be loaded. You can still create new secrets.</p>
                  <button type="button" onClick={() => void credentialsQuery.refetch()}>Retry saved secrets</button>
                </div>
              ) : null}
              {active && credentialsQuery.isSuccess && credentialsQuery.data.length === 0 ? (
                <p>No saved secrets are available. You can create new secrets below.</p>
              ) : null}
              <IcuHubSchemaForm
                root={manifest.configSchema}
                value={config}
                onChange={setConfig}
                secretInputs={secretInputs}
                secretNameInputs={secretNameInputs}
                credentials={credentialsQuery.data ?? []}
                secretSelections={secretSelections}
                onSecretSelectionChange={changeSecretSelection}
              />
              <fieldset>
                <legend>Allowed operations</legend>
                <p>Read operations are selected by default. Writes and destructive actions require explicit opt-in.</p>
                {[...manifest.operations, ...manifest.actions].map((item) => (
                  <label key={item.name}>
                    <input
                      type="checkbox"
                      checked={allowedOperations.includes(item.name)}
                      onChange={(event) => setAllowedOperations((current) => event.target.checked
                        ? [...current, item.name]
                        : current.filter((name) => name !== item.name))}
                    />
                    {item.name} ({item.classification})
                  </label>
                ))}
              </fieldset>
              <button type="submit" disabled={!active || busy || Boolean(schemaSupport.error) || configErrors.length > 0 || !slug || !displayName}>
                {operation.kind === "creating" ? "Creating…" : "Create personal connection"}
              </button>
            </fieldset>
          </form>
        ) : null}
      </section>
    </section>
  );
}
