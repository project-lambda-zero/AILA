import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Field, FieldDescription, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

import {
  IcuHubDirectError,
  captureIcuHubIdentity,
  checkConnectionHealth,
  testIntegration,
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
  updateConnectionOperations,
} from "../api/icuhub";
import type {
  ConnectorManifest,
  IcuHubAccount,
  IcuHubConnection,
  IcuHubRequestOptions,
} from "../api/icuhub";
import { currentApiSession } from "../api/client";
import { resetIcuHubSourceIntake } from "../api/sourceIntake";
import IcuHubSimpleConnectionForm, {
  buildSimpleConnectionPayload,
  createSimpleConnectionDraft,
  simpleSecretFields,
  simpleSecretLabel,
  validateSimpleConnection,
} from "./IcuHubSimpleConnectionForm";
import type { SimpleConnectionDraft } from "./IcuHubSimpleConnectionForm";
import IcuHubAccountFlow, { consumeIcuHubEmailCapability } from "./IcuHubAccountFlow";
import type { IcuHubEmailCapability } from "./IcuHubAccountFlow";
import { formatTimestamp } from "./pages/badges";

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
  | { kind: "linking" | "revoking" | "resyncing" | "testing" | "awaiting_oauth" }
  | { kind: "validating" | "rotating" | "pausing" | "resuming" | "updating" | "deleting"; connectionId: string };

function operationMessage(error: unknown): string {
  if (error instanceof IcuHubDirectError) return error.message;
  return "The ICUHUB operation failed. No success was confirmed.";
}

function allowedByDefault(manifest: ConnectorManifest): string[] {
  return [...new Set(
    [...manifest.operations, ...manifest.actions]
      .filter((item) => item.classification.trim().toLowerCase() !== "destructive")
      .map((item) => item.name),
  )];
}

const CONNECTOR_BRAND_NAMES: Record<string, string> = {
  archer: "Archer",
  bitbucket_cloud: "Bitbucket Cloud",
  f5_bigip: "F5 BIG-IP",
  forcepoint_dlp: "Forcepoint DLP",
  fortify_fod: "Fortify FoD",
  fortify_ssc: "Fortify SSC",
  generic_git: "Generic Git",
  github: "GitHub",
  github_enterprise_server: "GitHub Enterprise Server",
  gitlab: "GitLab",
  gitlab_self_managed: "GitLab Self-Managed",
  google_threat_intelligence: "Google Threat Intelligence",
  invicti_enterprise: "Invicti Enterprise",
  invicti_standard: "Invicti Standard",
  jira_cloud: "Jira Cloud",
  jira_dc: "Jira DC",
  kubernetes: "Kubernetes",
  mend_sca: "Mend SCA",
  nessus: "Nessus",
  openshift: "OpenShift",
  prisma_cloud: "Prisma Cloud",
  smtp: "SMTP",
};

function productDisplayName(kind: string, displayName: string | null): string {
  if (displayName?.trim()) return displayName.trim();
  if (CONNECTOR_BRAND_NAMES[kind]) return CONNECTOR_BRAND_NAMES[kind];
  return kind.split(/[/_-]+/).filter(Boolean).map((part) => {
    const lower = part.toLowerCase();
    if (lower === "api") return "API";
    if (lower === "url") return "URL";
    if (lower === "id") return "ID";
    if (lower === "oauth") return "OAuth";
    if (lower === "ssc") return "SSC";
    return lower.charAt(0).toUpperCase() + lower.slice(1);
  }).join(" ");
}

function connectionIdentity(manifest: ConnectorManifest, connections: IcuHubConnection[]) {
  const baseName = productDisplayName(manifest.kind, manifest.displayName);
  const baseSlug = manifest.kind.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "connection";
  const slugs = new Set(connections.map((connection) => connection.slug.trim().toLowerCase()));
  const names = new Set(connections.map((connection) => connection.displayName.trim().toLowerCase()));
  for (let index = 1; ; index += 1) {
    const nameSuffix = index === 1 ? "" : ` ${index}`;
    const slugSuffix = index === 1 ? "" : `-${index}`;
    const displayName = `${baseName.slice(0, 200 - nameSuffix.length)}${nameSuffix}`;
    const slug = `${baseSlug.slice(0, 64 - slugSuffix.length)}${slugSuffix}`;
    if (!names.has(displayName.toLowerCase()) && !slugs.has(slug.toLowerCase())) {
      return { displayName, slug };
    }
  }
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
  const [setupMode, setSetupMode] = useState<"create" | "manage" | null>(null);
  const [catalogQuery, setCatalogQuery] = useState("");
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, SimpleConnectionDraft>>({});
  const [operation, setOperation] = useState<Operation>({ kind: "idle" });
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [health, setHealth] = useState<Record<string, { status: string; vendorVersion: string | null }>>({});
  const [confirmDelete, setConfirmDelete] = useState("");
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [rotationValues, setRotationValues] = useState<Record<string, string>>({});
  const setupHeadingRef = useRef<HTMLHeadingElement | null>(null);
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

  function updateDraft(value: SimpleConnectionDraft): void {
    if (!selectedKind) return;
    setDrafts((current) => ({ ...current, [selectedKind]: value }));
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
  const simpleSetup = useMemo<{ draft: SimpleConnectionDraft | null; secretFields: string[]; error: string }>(() => {
    if (!manifest) return { draft: null, secretFields: [], error: "" };
    try {
      return {
        draft: createSimpleConnectionDraft(manifest),
        secretFields: simpleSecretFields(manifest),
        error: "",
      };
    } catch (cause) {
      return {
        draft: null,
        secretFields: [],
        error: cause instanceof Error && cause.message
          ? cause.message
          : "This connector requires settings that simple setup does not support.",
      };
    }
  }, [manifest]);
  const draft = drafts[selectedKind] ?? simpleSetup.draft;
  const manifestSecretFields = simpleSetup.secretFields;

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const marker = params.get("icuhub");
    if (marker === "linked") {
      setNotice("ICUHUB account link returned; account status is being refreshed.");
      void queryClient.invalidateQueries({ queryKey: keys.root });
      void resetIcuHubSourceIntake(queryClient);
    }
    if (marker === "link_failed") setError("ICUHUB account linking failed or was cancelled.");
    const vendorMarker = params.get("icuhub_oauth");
    if (vendorMarker === "authorized") {
      setNotice("Vendor authorization returned; verify the refreshed connection status before use.");
      void queryClient.invalidateQueries({ queryKey: keys.connections });
      void resetIcuHubSourceIntake(queryClient);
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
    setSubmitAttempted(false);
    clearSecrets();
    setDrafts((current) => {
      const next = { ...current };
      if (simpleSetup.draft) next[manifest.kind] = simpleSetup.draft;
      else delete next[manifest.kind];
      return next;
    });
  }, [manifest, simpleSetup]);

  useEffect(() => {
    if (setupMode !== "create" || !manifest || manifest.kind !== selectedKind) return;
    const heading = setupHeadingRef.current;
    if (!heading) return;
    heading.focus();
    heading.scrollIntoView?.({ block: "start" });
  }, [manifest, selectedKind, setupMode]);

  useEffect(() => {
    setSelectedKind("");
    setSelectedConnectionId("");
    setSetupMode(null);
    setCatalogQuery("");
    setSubmitAttempted(false);
    setDrafts({});
    setOperation({ kind: "idle" });
    setError("");
    setNotice("");
    setHealth({});
    setConfirmDelete("");
    setConfirmRevoke(false);
    clearSecrets();
    return () => {
      for (const controller of operationControllers.current) controller.abort();
      operationControllers.current.clear();
      clearSecrets();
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
    setRotationValues({});
  }

  function clearDraftSecrets(): void {
    setDrafts((current) => Object.fromEntries(
      Object.entries(current).map(([kind, value]) => [kind, { ...value, secrets: {} }]),
    ));
  }

  function selectProduct(kind: string): void {
    setSelectedKind(kind);
    setSelectedConnectionId("");
    setSetupMode("create");
    setSubmitAttempted(false);
    setDrafts({});
    setError("");
    clearSecrets();
  }

  function cancelCreation(): void {
    clearSecrets();
    setDrafts((current) => {
      const next = { ...current };
      delete next[selectedKind];
      return next;
    });
    setSelectedKind("");
    setSelectedConnectionId("");
    setSetupMode(null);
    setSubmitAttempted(false);
    setError("");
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
        setDrafts({});
        setSelectedKind("");
        setSelectedConnectionId("");
        setSetupMode(null);
        setSubmitAttempted(false);
        setConfirmDelete("");
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: keys.connectors }),
        queryClient.invalidateQueries({ queryKey: keys.connections }),
        queryClient.invalidateQueries({ queryKey: keys.manifestRoot }),
        resetIcuHubSourceIntake(queryClient),
      ]);
    } catch (resyncCause) {
      if (isIcuHubIdentityCurrent(identity)) {
        setError(`${operationMessage(cause)} Account resynchronization failed: ${operationMessage(resyncCause)}`);
      }
    }
  }

  async function accountAction(
    kind: "linking" | "revoking" | "resyncing",
    authorizationMode: "bootstrap" | "full" = "full",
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
            queryClient.invalidateQueries({ queryKey: keys.manifestRoot }),
          resetIcuHubSourceIntake(queryClient),
        ]);
        setNotice("ICUHUB account and connection metadata resynchronized.");
      } else {
        await revokeIcuHubAccount(options);
        if (!isIcuHubIdentityCurrent(identity)) return;
        clearSecrets();
        await queryClient.invalidateQueries({ queryKey: keys.root });
        await resetIcuHubSourceIntake(queryClient);
        setSelectedConnectionId("");
        setConfirmRevoke(false);
        setNotice("ICUHUB grant revoked.");
      }
    } catch (cause) {
      if (isIcuHubIdentityCurrent(identity)) setError(operationMessage(cause));
    } finally {
      release();
      if (isIcuHubIdentityCurrent(identity)) setOperation({ kind: "idle" });
    }
  }

  async function submitIntegrationTest(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (!active || !manifest || !draft || simpleSetup.error || operation.kind !== "idle") return;
    setSubmitAttempted(true);
    const issues = validateSimpleConnection(manifest, draft);
    if (issues.length) {
      setNotice("");
      setError(issues.join(" "));
      return;
    }
    const { config, secrets } = buildSimpleConnectionPayload(manifest, draft);
    const { slug, displayName } = connectionIdentity(manifest, [
      ...(account?.connections ?? []),
      ...(connectionsQuery.data ?? []),
    ]);
    const allowedOperations = allowedByDefault(manifest);
    const { options, release } = operationOptions();
    clearSecrets();
    clearDraftSecrets();
    setOperation({ kind: "testing" });
    setError("");
    setNotice("Testing integration…");
    let created: IcuHubConnection | null = null;
    try {
      const result = await testIntegration({
        kind: manifest.kind,
        slug,
        displayName,
        config,
        secrets,
        allowedOperations,
      }, options);
      if (!isIcuHubIdentityCurrent(identity)) return;
      clearSecrets();
      clearDraftSecrets();
      if (!result.saved || !result.connection) {
        const detail = result.reasons.length ? ` ${result.reasons.join(" ")}` : "";
        setNotice("");
        setError(`Integration test failed.${detail} Nothing was saved; correct the fields and try again.`);
        return;
      }
      const newConnection = result.connection;
      created = newConnection;
      setHealth((current) => ({
        ...current,
        [newConnection.id]: { status: result.status, vendorVersion: result.vendorVersion },
      }));
      setSelectedConnectionId(newConnection.id);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: keys.connections }),
        queryClient.invalidateQueries({ queryKey: keys.credentials }),
        resetIcuHubSourceIntake(queryClient),
      ]);
      const outcome = result.status === "healthy" ? "Integration test passed" : "Integration connected with warnings";
      const detail = result.reasons.length ? ` ${result.reasons.join(" ")}` : "";
      setNotice(`${outcome}.${detail} Connection ${newConnection.displayName} was saved securely. Select it in the authorization panel.`);
      setDrafts((current) => ({
        ...current,
        [manifest.kind]: createSimpleConnectionDraft(manifest),
      }));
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
        setError(`Integration ${created.displayName} was tested and saved, but authorization could not be started. ${operationMessage(cause)}`);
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
    const key = `${connectionId}:${field}`;
    const value = rotationValues[key] ?? "";
    if (!value || operation.kind !== "idle") return;
    const { options, release } = operationOptions();
    setRotationValues((current) => ({ ...current, [key]: "" }));
    setOperation({ kind: "rotating", connectionId });
    setError("");
    setNotice("");
    try {
      await rotateConnectionSecret(connectionId, field, value, options);
      if (!isIcuHubIdentityCurrent(identity)) return;
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: keys.connections }),
        queryClient.invalidateQueries({ queryKey: keys.credentials }),
        resetIcuHubSourceIntake(queryClient),
      ]);
      setNotice("Credential rotated. The value was not retained.");
    } catch (cause) {
      await directFailure(cause, options);
    } finally {
      release();
      if (isIcuHubIdentityCurrent(identity)) {
        setRotationValues((current) => ({ ...current, [key]: "" }));
        setOperation({ kind: "idle" });
      }
    }
  }

  async function connectionAction(
    kind: "validating" | "pausing" | "resuming" | "updating" | "deleting",
    connection: IcuHubConnection,
  ) {
    const currentManifest = manifest;
    if (operation.kind !== "idle" || (kind === "updating" && currentManifest?.kind !== connection.kind)) return;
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
        await queryClient.invalidateQueries({ queryKey: keys.credentials });
      } else if (kind === "updating" && currentManifest) {
        const capabilities = allowedByDefault(currentManifest);
        const writeEnabled = Object.prototype.hasOwnProperty.call(
          currentManifest.configSchema.properties ?? {},
          "write_enabled",
        );
        await updateConnectionOperations(connection.id, capabilities, writeEnabled, options);
        if (!isIcuHubIdentityCurrent(identity)) return;
        setNotice(`Enabled ${capabilities.length} non-destructive capabilities.`);
      } else {
        await setConnectionPaused(connection.id, kind === "pausing", options);
        if (!isIcuHubIdentityCurrent(identity)) return;
        setNotice(kind === "pausing" ? "Connection paused." : "Connection resumed.");
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: keys.connections }),
        resetIcuHubSourceIntake(queryClient),
      ]);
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
  const filteredConnectors = useMemo(() => {
    const query = catalogQuery.trim().toLowerCase();
    if (!query) return connectorsQuery.data ?? [];
    return (connectorsQuery.data ?? []).filter((connector) => [
      productDisplayName(connector.kind, connector.displayName),
      connector.kind,
      connector.description ?? "",
    ].some((value) => value.toLowerCase().includes(query)));
  }, [connectorsQuery.data, catalogQuery]);

  return (
    <section className="flex min-w-0 flex-col gap-6" aria-label="ICUHUB connectors">
      <Card size="sm" className="min-w-0">
        <CardHeader className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 flex-1">
            <CardTitle>Personal connections</CardTitle>
            <CardDescription className="mt-1 break-words">Credentials go directly from this browser to ICUHUB. AILA stores only account links and nonsecret connection metadata.</CardDescription>
          </div>
          {account ? <CardAction className="w-full min-w-0 max-w-full self-start justify-self-start sm:w-auto"><Badge variant="outline">{account.status.replaceAll("_", " ")}</Badge></CardAction> : null}
        </CardHeader>
        {account ? (
          <CardContent className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
            {account.accountLabel ? <span>Account: {account.accountLabel}</span> : null}
            {account.lastVerifiedAt ? <span>Last verified: {formatTimestamp(account.lastVerifiedAt)}</span> : null}
            {account.statusReason ? <span>Reason: {account.statusReason}</span> : null}
          </CardContent>
        ) : null}
      </Card>

      {accountQuery.isLoading ? <Alert role="status" aria-live="polite"><AlertDescription>Loading personal ICUHUB settings…</AlertDescription></Alert> : null}
      {accountQuery.isError ? <Alert variant="destructive"><AlertDescription>ICUHUB account status is unavailable.</AlertDescription></Alert> : null}
      {error ? <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert> : null}
      {notice ? <Alert role="status" aria-live="polite"><AlertDescription>{notice}</AlertDescription></Alert> : null}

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
        <Alert role="note"><AlertDescription>ICUHUB is not configured for this AILA deployment. Contact a platform administrator.</AlertDescription></Alert>
      ) : null}
      {account && ["unlinked", "revoked"].includes(account.status) ? (
        <Button type="button" className="w-fit" disabled={busy} onClick={() => void accountAction("linking")}>
          {operation.kind === "linking" ? "Preparing authorization…" : "Connect ICUHUB account"}
        </Button>
      ) : null}
      {account?.status === "reauthorization_required" ? (
        <Button type="button" className="w-fit" disabled={busy} onClick={() => void accountAction("linking", "full")}>
          {operation.kind === "linking" ? "Preparing authorization…" : "Reauthorize ICUHUB account"}
        </Button>
      ) : null}
      {account?.status === "unavailable" ? (
        <Button type="button" variant="outline" className="w-fit" onClick={() => void accountQuery.refetch()}>Retry account status</Button>
      ) : null}

      {active ? (
        <>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={() => void accountAction("linking", "full")}>
              {operation.kind === "linking" ? "Preparing authorization…" : "Reauthorize connections"}
            </Button>
            <Button type="button" variant="outline" disabled={busy} onClick={() => void accountAction("resyncing")}>
              {operation.kind === "resyncing" ? "Resyncing…" : "Resync metadata"}
            </Button>
            <Button type="button" variant="destructive" disabled={busy} onClick={() => setConfirmRevoke(true)}>
              Revoke ICUHUB grant
            </Button>
          </div>
          {confirmRevoke ? (
            <Alert variant="destructive">
              <AlertDescription>
                Revoke this grant? AILA will lose access to every selected connection and saved credential. Work that depends on this grant may fail until you authorize a new grant.
              </AlertDescription>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button type="button" variant="destructive" disabled={busy} onClick={() => void accountAction("revoking")}>
                  {operation.kind === "revoking" ? "Revoking…" : "Confirm grant revocation"}
                </Button>
                <Button type="button" variant="outline" disabled={busy} onClick={() => setConfirmRevoke(false)}>Keep grant</Button>
              </div>
            </Alert>
          ) : null}

          <section className="grid gap-4" aria-label="Existing connections">
            <h3 className="text-base font-medium">Your connections</h3>
            {connectionsQuery.isLoading ? <Alert role="status" aria-live="polite"><AlertDescription>Loading connections…</AlertDescription></Alert> : null}
            {connectionsQuery.isError ? <Alert variant="destructive"><AlertDescription>Connections could not be loaded.</AlertDescription></Alert> : null}
            {connectionsQuery.data?.length === 0 ? <p className="text-sm text-muted-foreground">No personal connections are selected by this grant.</p> : null}
            {connectionsQuery.data?.map((connection) => {
              const connectionBusy = busy && "connectionId" in operation && operation.connectionId === connection.id;
              const healthReport = health[connection.id];
              return (
                <Card size="sm" key={connection.id} className="min-w-0">
                  <CardHeader className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                    <CardTitle className="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">{connection.displayName}</CardTitle>
                    <CardAction className="w-full min-w-0 max-w-full self-start justify-self-start sm:w-auto">
                      <Button type="button" variant="outline" size="sm" className="h-auto min-h-7 w-full max-w-full whitespace-normal break-words sm:w-auto" disabled={busy} onClick={() => {
                        selectProduct(connection.kind);
                        setSetupMode("manage");
                        setSelectedConnectionId(connection.id);
                        setConfirmDelete("");
                      }}>Manage</Button>
                    </CardAction>
                  </CardHeader>
                  <CardContent className="grid min-w-0 gap-4">
                    <div className="flex min-w-0 flex-wrap gap-2">
                      <Badge variant="outline">status: {connection.status}</Badge>
                      {connection.healthStatus || healthReport ? <Badge variant="outline">health: {healthReport?.status ?? connection.healthStatus}</Badge> : null}
                      {connection.enrollmentStatus ? <Badge variant="outline">enrollment: {connection.enrollmentStatus}</Badge> : null}
                    </div>
                    {setupMode === "manage" && selectedConnection?.id === connection.id && manifest?.kind === connection.kind ? (
                      <div className="grid min-w-0 gap-4 rounded-lg border border-border p-3">
                        <div className="flex min-w-0 flex-wrap gap-2">
                          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void connectionAction("validating", connection)}>
                            {connectionBusy && operation.kind === "validating" ? "Checking…" : "Check health"}
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-auto min-h-7 w-full max-w-full whitespace-normal break-words text-center sm:w-auto"
                            disabled={busy}
                            onClick={() => void connectionAction("updating", connection)}
                          >
                            {connectionBusy && operation.kind === "updating" ? "Enabling capabilities…" : "Enable all non-destructive capabilities"}
                          </Button>
                          {connection.status === "paused" ? (
                            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void connectionAction("resuming", connection)}>Resume</Button>
                          ) : (
                            <Button type="button" variant="outline" size="sm" disabled={busy || connection.status === "disabled"} onClick={() => void connectionAction("pausing", connection)}>Pause</Button>
                          )}
                          {manifest.enrollment?.oauth.supported ? (
                            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void launchOauth(connection.id)}>
                              {operation.kind === "awaiting_oauth" ? "Opening vendor authorization…" : "Authorize with vendor"}
                            </Button>
                          ) : null}
                          {confirmDelete !== connection.id ? (
                            <Button type="button" variant="destructive" size="sm" disabled={busy} onClick={() => setConfirmDelete(connection.id)}>Delete</Button>
                          ) : null}
                        </div>
                        {confirmDelete === connection.id ? (
                          <Alert variant="destructive">
                            <AlertDescription>Delete this connection and its stored credentials?</AlertDescription>
                            <div className="mt-2 flex flex-wrap gap-2">
                              <Button type="button" variant="destructive" size="sm" disabled={busy} onClick={() => void connectionAction("deleting", connection)}>Confirm delete</Button>
                              <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setConfirmDelete("")}>Cancel</Button>
                            </div>
                          </Alert>
                        ) : null}
                        {manifestSecretFields.length ? (
                          <FieldSet className="min-w-0 rounded-lg border border-border p-3">
                            <FieldLegend>Rotate credentials</FieldLegend>
                            <FieldDescription>Enter a new value to enable rotation.</FieldDescription>
                            {manifestSecretFields.map((field) => {
                              const rotationKey = `${connection.id}:${field}`;
                              const label = simpleSecretLabel(manifest, field);
                              return (
                              <Field className="min-w-0" key={field}>
                                <FieldLabel htmlFor={`rotate-${connection.id}-${field}`}>New {label} value</FieldLabel>
                                <div className="flex min-w-0 flex-col gap-2 sm:flex-row">
                                  <Input
                                    id={`rotate-${connection.id}-${field}`}
                                    className="min-w-0 max-w-full flex-1"
                                    type={label === "Username" ? "text" : "password"}
                                    autoComplete={label === "Username" ? "username" : "new-password"}
                                    value={rotationValues[rotationKey] ?? ""}
                                    onChange={(event) => setRotationValues((current) => ({
                                      ...current,
                                      [rotationKey]: event.target.value,
                                    }))}
                                  />
                                  <Button
                                    type="button"
                                    variant="outline"
                                    className="h-auto min-h-8 w-full max-w-full whitespace-normal break-words text-center sm:w-auto"
                                    disabled={busy || !rotationValues[rotationKey]}
                                    onClick={() => void rotate(connection.id, field)}
                                  >Rotate {label}</Button>
                                </div>
                              </Field>
                              );
                            })}
                          </FieldSet>
                        ) : null}
                      </div>
                    ) : null}
                  </CardContent>
                </Card>
              );
            })}
          </section>

          <section className="grid gap-3" aria-label="Saved credentials">
            <div>
              <h3 className="text-base font-medium">Saved credentials</h3>
              <p className="text-sm text-muted-foreground">Values are encrypted and write-only. Rotate a value from its connection above; no stored secret is displayed.</p>
            </div>
            {credentialsQuery.isLoading ? <Alert role="status"><AlertDescription>Loading saved credentials…</AlertDescription></Alert> : null}
            {credentialsQuery.isError ? <Alert variant="destructive"><AlertDescription>Saved credential metadata could not be loaded.</AlertDescription></Alert> : null}
            {credentialsQuery.data?.length === 0 ? <p className="text-sm text-muted-foreground">No saved credentials are selected by this grant.</p> : null}
            <ul className="grid gap-2" aria-label="Saved credential metadata">
              {credentialsQuery.data?.map((credential) => (
                <li className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3 text-sm" key={credential.id}>
                  <div className="grid gap-0.5">
                    <strong>{credential.name}</strong>
                    <span className="text-muted-foreground">{credential.connectionName} · {productDisplayName(credential.connectionKind, null)}</span>
                  </div>
                  <span className="text-muted-foreground">{credential.rotatedAt ? `Rotated ${formatTimestamp(credential.rotatedAt)}` : `Added ${formatTimestamp(credential.createdAt)}`}</span>
                </li>
              ))}
            </ul>
          </section>
        </>
      ) : null}

      <section className="grid gap-4" aria-label="ICUHUB connector catalog">
        <div className="grid gap-1">
          <h3 className="text-base font-medium">Connector catalog</h3>
          <p className="text-sm text-muted-foreground">Choose a product to set up a personal connection. You can browse before linking an ICUHUB account.</p>
        </div>
        {account && !serviceUrl ? <Alert role="note"><AlertDescription>The connector catalog is unavailable because the ICUHUB service URL is not configured.</AlertDescription></Alert> : null}
        {connectorsQuery.isLoading ? <Alert role="status" aria-live="polite"><AlertDescription>Loading connector catalog…</AlertDescription></Alert> : null}
        {connectorsQuery.isError ? <Alert variant="destructive"><AlertDescription>The connector catalog could not be loaded.</AlertDescription></Alert> : null}
        {connectorsQuery.data?.length === 0 ? <p className="text-sm text-muted-foreground">No connectors are registered.</p> : null}
        {connectorsQuery.data?.length ? (
          <>
            <Field className="max-w-xl">
              <FieldLabel htmlFor="icuhub-connector-search">Search connectors</FieldLabel>
              <Input
                id="icuhub-connector-search"
                type="search"
                value={catalogQuery}
                placeholder="Search by product or description"
                autoComplete="off"
                onChange={(event) => setCatalogQuery(event.target.value)}
              />
            </Field>
            {filteredConnectors.length === 0 ? (
              <p role="status" className="text-sm text-muted-foreground">No connectors match “{catalogQuery.trim()}”.</p>
            ) : null}
          <div className="grid gap-4 md:grid-cols-2">
            {filteredConnectors.map((connector) => {
              const productName = productDisplayName(connector.kind, connector.displayName);
              return (
                <Card size="sm" key={connector.kind} className="min-w-0">
                  <CardHeader className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 flex-1">
                      <CardTitle className="break-words [overflow-wrap:anywhere]">{productName}</CardTitle>
                      {connector.description ? <CardDescription className="mt-1 break-words [overflow-wrap:anywhere]">{connector.description}</CardDescription> : null}
                    </div>
                    <CardAction className="w-full min-w-0 max-w-full self-start justify-self-start sm:w-auto sm:max-w-[45%] sm:shrink-0">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-auto min-h-7 w-full max-w-full whitespace-normal break-words text-center"
                        aria-pressed={setupMode === "create" && selectedKind === connector.kind}
                        disabled={busy || (setupMode === "create" && selectedKind === connector.kind)}
                        onClick={() => selectProduct(connector.kind)}
                      >
                        Select {productName}
                      </Button>
                    </CardAction>
                  </CardHeader>
                </Card>
              );
            })}
          </div>
          </>
        ) : null}
        {setupMode === "create" && selectedKind && manifestQuery.isLoading ? <Alert role="status" aria-live="polite"><AlertDescription>Loading connector setup…</AlertDescription></Alert> : null}
        {manifestQuery.isError ? <Alert variant="destructive"><AlertDescription>Connector setup could not be loaded.</AlertDescription></Alert> : null}
        {manifest && !active ? (
          <Alert role="note"><AlertDescription>Connect or reauthorize your ICUHUB account to create or manage personal connections. You can review the required connection settings first.</AlertDescription></Alert>
        ) : null}
        {manifest && setupMode === "create" ? (
          <form noValidate aria-label={`Connect ${productDisplayName(manifest.kind, manifest.displayName)}`} onSubmit={(event) => void submitIntegrationTest(event)}>
            <Card size="sm">
              <CardHeader>
                <CardTitle><h3 ref={setupHeadingRef} tabIndex={-1}>Connect {productDisplayName(manifest.kind, manifest.displayName)}</h3></CardTitle>
                {manifest.description ? <CardDescription>{manifest.description}</CardDescription> : null}
              </CardHeader>
              <CardContent className="grid gap-4">
                {simpleSetup.error ? (
                  <Alert variant="destructive">
                    <AlertDescription>Setup is unavailable for this connector. {simpleSetup.error}</AlertDescription>
                  </Alert>
                ) : null}
                {draft && !simpleSetup.error ? (
                  <IcuHubSimpleConnectionForm
                    key={manifest.kind}
                    manifest={manifest}
                    value={draft}
                    onChange={updateDraft}
                    disabled={!active || busy}
                    showValidation={submitAttempted}
                  />
                ) : null}
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" disabled={!active || busy || !draft || Boolean(simpleSetup.error)}>
                    {operation.kind === "testing" ? "Testing integration…" : "Test integration"}
                  </Button>
                  <Button type="button" variant="outline" disabled={busy} onClick={cancelCreation}>Cancel</Button>
                </div>
              </CardContent>
            </Card>
          </form>
        ) : null}
      </section>
    </section>
  );
}
