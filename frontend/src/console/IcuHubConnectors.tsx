import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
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
import { Field, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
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
import { ApiError, currentApiSession } from "../api/client";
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
  if (error instanceof ApiError && error.status === 409) {
    return "ICUHUB reauthorization is required. Reauthorize the exact personal connections to continue.";
  }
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

function productDisplayName(kind: string, displayName: string | null): string {
  if (displayName?.trim()) return displayName.trim();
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
  const [drafts, setDrafts] = useState<Record<string, SimpleConnectionDraft>>({});
  const [operation, setOperation] = useState<Operation>({ kind: "idle" });
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [health, setHealth] = useState<Record<string, { status: string; vendorVersion: string | null }>>({});
  const [confirmDelete, setConfirmDelete] = useState("");
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const rotationInputs = useRef<Map<string, HTMLInputElement | null>>(new Map());
  const manageButtons = useRef<Map<string, HTMLButtonElement | null>>(new Map());
  const deleteInvoker = useRef<HTMLButtonElement | null>(null);
  const deleteFocusConnectionId = useRef("");
  const postDeleteFocus = useRef<string | null>(null);
  const restoreDeleteConfirmFocus = useRef(false);
  const deleteCancel = useRef<HTMLButtonElement>(null);
  const deleteConfirm = useRef<HTMLButtonElement>(null);
  const revokeButton = useRef<HTMLButtonElement>(null);
  const revokeCancel = useRef<HTMLButtonElement>(null);
  const revokeConfirm = useRef<HTMLButtonElement>(null);
  const postRevokeFocus = useRef(false);
  const restoreRevokeConfirmFocus = useRef(false);
  const connectAccountButton = useRef<HTMLButtonElement>(null);
  const accountStatusHeading = useRef<HTMLDivElement>(null);
  const connectionsHeading = useRef<HTMLHeadingElement>(null);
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
  const connectionIssues = useMemo(() => {
    if (!manifest || !draft || simpleSetup.error) return [];
    return validateSimpleConnection(manifest, draft);
  }, [manifest, draft, simpleSetup.error]);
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
      window.history.replaceState(
        window.history.state,
        "",
        `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`,
      );
    }
  }, []);

  useEffect(() => {
    if (!manifest) return;
    setError("");
    clearSecrets();
    setDrafts((current) => {
      const next = { ...current };
      if (simpleSetup.draft) next[manifest.kind] = simpleSetup.draft;
      else delete next[manifest.kind];
      return next;
    });
  }, [manifest, simpleSetup]);

  useEffect(() => {
    setSelectedKind("");
    setSelectedConnectionId("");
    setDrafts({});
    setOperation({ kind: "idle" });
    setError("");
    setNotice("");
    setHealth({});
    setConfirmDelete("");
    setConfirmRevoke(false);
    deleteInvoker.current = null;
    deleteFocusConnectionId.current = "";
    postDeleteFocus.current = null;
    restoreDeleteConfirmFocus.current = false;
    postRevokeFocus.current = false;
    restoreRevokeConfirmFocus.current = false;
    manageButtons.current.clear();
    clearSecrets();
    return () => {
      for (const controller of operationControllers.current) controller.abort();
      operationControllers.current.clear();
      clearSecrets();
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

  useEffect(() => {
    if (operation.kind !== "idle") return;
    if (!confirmRevoke) {
      restoreRevokeConfirmFocus.current = false;
    } else if (restoreRevokeConfirmFocus.current) {
      restoreRevokeConfirmFocus.current = false;
      revokeConfirm.current?.focus();
    }
    if (postRevokeFocus.current && !confirmRevoke) {
      const target = connectAccountButton.current ?? accountStatusHeading.current;
      if (target) {
        postRevokeFocus.current = false;
        target.focus();
      }
    }
    if (!confirmDelete) {
      restoreDeleteConfirmFocus.current = false;
    } else if (restoreDeleteConfirmFocus.current) {
      restoreDeleteConfirmFocus.current = false;
      deleteConfirm.current?.focus();
    }
    if (postDeleteFocus.current !== null && !confirmDelete) {
      const connectionId = postDeleteFocus.current;
      const target = connectionId ? manageButtons.current.get(connectionId) : connectionsHeading.current;
      if (target) {
        postDeleteFocus.current = null;
        target.focus();
      }
    }
  }, [operation, confirmRevoke, confirmDelete, account?.status, connectionsQuery.data]);

  function clearSecrets() {
    for (const input of rotationInputs.current.values()) if (input) input.value = "";
  }

  function clearDraftSecrets(): void {
    setDrafts((current) => Object.fromEntries(
      Object.entries(current).map(([kind, value]) => [kind, { ...value, secrets: {} }]),
    ));
  }

  function selectProduct(kind: string): void {
    setSelectedKind(kind);
    setSelectedConnectionId("");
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
    const localGrantRecovery = cause instanceof ApiError && cause.status === 409;
    if (!localGrantRecovery && (
      !(cause instanceof IcuHubDirectError)
      || !["token_expired", "grant_revoked", "grant_disabled"].includes(cause.code)
    )) {
      return;
    }
    try {
      const synced = localGrantRecovery
        ? await fetchIcuHubAccount(options)
        : await resyncIcuHubAccount(options);
      if (!isIcuHubIdentityCurrent(identity)) return;
      queryClient.setQueryData<IcuHubAccount>(keys.account, synced);
      clearSecrets();
      if (synced.status !== "active") {
        setDrafts({});
        setSelectedKind("");
        setSelectedConnectionId("");
        setConfirmDelete("");
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: keys.connectors }),
        queryClient.invalidateQueries({ queryKey: keys.connections }),
        queryClient.invalidateQueries({ queryKey: keys.manifestRoot }),
        resetIcuHubSourceIntake(queryClient),
      ]);
    } catch (recoveryCause) {
      if (isIcuHubIdentityCurrent(identity)) {
        setError(`${operationMessage(cause)} Account recovery failed: ${operationMessage(recoveryCause)}`);
      }
    }
  }

  async function accountAction(
    kind: "linking" | "revoking" | "resyncing",
    authorizationMode: "bootstrap" | "full" = "full",
  ): Promise<boolean> {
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
          return true;
        }
        return false;
      }
      if (kind === "resyncing") {
        const synced = await resyncIcuHubAccount(options);
        if (!isIcuHubIdentityCurrent(identity)) return false;
        queryClient.setQueryData<IcuHubAccount>(keys.account, synced);
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: keys.connectors }),
          queryClient.invalidateQueries({ queryKey: keys.connections }),
          queryClient.invalidateQueries({ queryKey: keys.credentials }),
          queryClient.invalidateQueries({ queryKey: keys.manifestRoot }),
          resetIcuHubSourceIntake(queryClient),
        ]);
        setNotice("ICUHUB account and connection metadata resynchronized.");
        return true;
      }
      await revokeIcuHubAccount(options);
      if (!isIcuHubIdentityCurrent(identity)) return false;
      clearSecrets();
      await queryClient.invalidateQueries({ queryKey: keys.root });
      await resetIcuHubSourceIntake(queryClient);
      setSelectedConnectionId("");
      setNotice("ICUHUB grant revoked.");
      return true;
    } catch (cause) {
      if (isIcuHubIdentityCurrent(identity)) setError(operationMessage(cause));
      return false;
    } finally {
      release();
      if (isIcuHubIdentityCurrent(identity)) setOperation({ kind: "idle" });
    }
  }

  async function submitConnection(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (!active || !manifest || !draft || simpleSetup.error || operation.kind !== "idle") return;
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
        resetIcuHubSourceIntake(queryClient),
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
    kind: "validating" | "pausing" | "resuming" | "updating" | "deleting",
    connection: IcuHubConnection,
  ) {
    const currentManifest = manifest;
    if (operation.kind !== "idle" || (kind === "updating" && currentManifest?.kind !== connection.kind)) return;
    if (kind === "deleting") {
      const current = connectionsQuery.data ?? [];
      const index = current.findIndex((item) => item.id === connection.id);
      const successor = index >= 0 ? current[index + 1] ?? current[index - 1] : undefined;
      deleteFocusConnectionId.current = successor?.id ?? "";
    }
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
        postDeleteFocus.current = deleteFocusConnectionId.current;
        setConfirmDelete("");
        setSelectedConnectionId("");
        setNotice("Connection deleted.");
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
      if (kind === "deleting") {
        await queryClient.invalidateQueries({ queryKey: keys.credentials });
        deleteInvoker.current = null;
      }
    } catch (cause) {
      await directFailure(cause, options);
      if (kind === "deleting" && isIcuHubIdentityCurrent(identity)) {
        restoreDeleteConfirmFocus.current = true;
      }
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
  const deleteTarget = connectionsQuery.data?.find((item) => item.id === confirmDelete) ?? null;
  const revoking = operation.kind === "revoking";
  const deleting = operation.kind === "deleting";


  return (
    <section className="flex flex-col gap-6" aria-label="ICUHUB connectors">
      <Card size="sm">
        <CardHeader>
          <CardTitle ref={accountStatusHeading} role="heading" aria-level={2} tabIndex={-1}>Personal connections</CardTitle>
          <CardDescription>Credentials are sent directly from this browser to ICUHUB. AILA stores only account-link and nonsecret connection metadata.</CardDescription>
          {account ? <CardAction><Badge variant="outline">{account.status.replaceAll("_", " ")}</Badge></CardAction> : null}
        </CardHeader>
        {account ? (
          <CardContent className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
            {account.accountLabel ? <span>Account: {account.accountLabel}</span> : null}
            {account.lastVerifiedAt ? <span>Last verified: {account.lastVerifiedAt}</span> : null}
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
          authorizedConnectionIds={account?.connections.map((connection) => connection.id) ?? []}
          onClose={() => setAccountFlow(null)}
          onNavigate={(url) => {
            if (isIcuHubIdentityCurrent(identity)) window.location.assign(url);
          }}
        />
      ) : null}

      <AlertDialog
        open={confirmRevoke}
        onOpenChange={(open, eventDetails) => {
          if (open) return;
          if (revoking) {
            eventDetails.cancel();
            return;
          }
          setConfirmRevoke(false);
          window.requestAnimationFrame(() => revokeButton.current?.focus());
        }}
      >
        {confirmRevoke ? (
          <AlertDialogContent
            initialFocus={revokeCancel}
            finalFocus={false}
            aria-modal="true"
            aria-busy={revoking}
            onKeyDown={(event) => {
              if (event.key === "Escape" && revoking) {
                event.preventDefault();
                event.stopPropagation();
              }
            }}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>Revoke the personal ICUHUB grant for {account?.accountLabel ?? "this account"}?</AlertDialogTitle>
              <AlertDialogDescription>
                Every dependent connector operation stops until you complete full reauthorization and explicitly select connections again. This cannot be undone from AILA.
              </AlertDialogDescription>
            </AlertDialogHeader>
            {error ? <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert> : null}
            <AlertDialogFooter>
              <AlertDialogCancel ref={revokeCancel} disabled={revoking}>Keep ICUHUB grant</AlertDialogCancel>
              <AlertDialogAction
                ref={revokeConfirm}
                variant="destructive"
                disabled={revoking}
                onClick={() => {
                  void accountAction("revoking").then((succeeded) => {
                    if (!succeeded) {
                      restoreRevokeConfirmFocus.current = true;
                      return;
                    }
                    postRevokeFocus.current = true;
                    setConfirmRevoke(false);
                  });
                }}
              >
                {revoking ? "Revoking…" : "Revoke grant"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        ) : null}
      </AlertDialog>

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open, eventDetails) => {
          if (open) return;
          if (deleting) {
            eventDetails.cancel();
            return;
          }
          setConfirmDelete("");
          window.requestAnimationFrame(() => deleteInvoker.current?.focus());
        }}
      >
        {deleteTarget ? (
          <AlertDialogContent
            initialFocus={deleteCancel}
            finalFocus={false}
            aria-modal="true"
            aria-busy={deleting}
            onKeyDown={(event) => {
              if (event.key === "Escape" && deleting) {
                event.preventDefault();
                event.stopPropagation();
              }
            }}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>Delete {deleteTarget.displayName}?</AlertDialogTitle>
              <AlertDialogDescription>
                This permanently deletes the {deleteTarget.displayName} connection and its stored credentials. Dependent operations will no longer be available.
              </AlertDialogDescription>
            </AlertDialogHeader>
            {error ? <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert> : null}
            <AlertDialogFooter>
              <AlertDialogCancel ref={deleteCancel} disabled={deleting}>Keep connection</AlertDialogCancel>
              <AlertDialogAction
                ref={deleteConfirm}
                variant="destructive"
                disabled={deleting}
                onClick={() => void connectionAction("deleting", deleteTarget)}
              >
                {deleting ? "Deleting…" : "Delete connection"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        ) : null}
      </AlertDialog>

      {account?.status === "not_configured" ? (
        <Alert role="note"><AlertDescription>ICUHUB is not configured for this AILA deployment. Contact a platform administrator.</AlertDescription></Alert>
      ) : null}
      {account && ["unlinked", "revoked"].includes(account.status) ? (
        <Button ref={connectAccountButton} type="button" className="w-fit" disabled={busy} onClick={() => void accountAction("linking")}>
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
            <Button ref={revokeButton} type="button" variant="destructive" disabled={busy} onClick={() => {
              setError("");
              setConfirmRevoke(true);
            }}>
              {revoking ? "Revoking…" : "Revoke ICUHUB grant"}
            </Button>
          </div>

          <section className="grid gap-4" aria-label="Existing connections">
            <h3 ref={connectionsHeading} className="text-base font-medium" tabIndex={-1}>Your connections</h3>
            {connectionsQuery.isLoading ? <Alert role="status" aria-live="polite"><AlertDescription>Loading connections…</AlertDescription></Alert> : null}
            {connectionsQuery.isError ? <Alert variant="destructive"><AlertDescription>Connections could not be loaded.</AlertDescription></Alert> : null}
            {connectionsQuery.data?.length === 0 ? <p className="text-sm text-muted-foreground">No personal connections are selected by this grant.</p> : null}
            {connectionsQuery.data?.map((connection) => {
              const connectionBusy = busy && "connectionId" in operation && operation.connectionId === connection.id;
              const healthReport = health[connection.id];
              return (
                <Card size="sm" key={connection.id}>
                  <CardHeader>
                    <CardTitle>{connection.displayName}</CardTitle>
                    <CardAction>
                      <Button
                        ref={(element) => { manageButtons.current.set(connection.id, element); }}
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() => {
                          selectProduct(connection.kind);
                          setSelectedConnectionId(connection.id);
                          setConfirmDelete("");
                        }}
                      >Manage</Button>
                    </CardAction>
                  </CardHeader>
                  <CardContent className="grid min-w-0 gap-4">
                    <div className="flex min-w-0 flex-wrap gap-2">
                      <Badge variant="outline">status: {connection.status}</Badge>
                      {connection.healthStatus || healthReport ? <Badge variant="outline">health: {healthReport?.status ?? connection.healthStatus}</Badge> : null}
                      {connection.enrollmentStatus ? <Badge variant="outline">enrollment: {connection.enrollmentStatus}</Badge> : null}
                    </div>
                    {selectedConnection?.id === connection.id && manifest?.kind === connection.kind ? (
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
                          <Button
                            type="button"
                            variant="destructive"
                            size="sm"
                            disabled={busy}
                            onClick={(event) => {
                              deleteInvoker.current = event.currentTarget;
                              setError("");
                              setConfirmDelete(connection.id);
                            }}
                          >Delete</Button>
                        </div>
                        {manifestSecretFields.length ? (
                          <FieldSet className="min-w-0 rounded-lg border border-border p-3">
                            <FieldLegend>Rotate credentials</FieldLegend>
                            {manifestSecretFields.map((field) => (
                              <Field className="min-w-0" key={field}>
                                <FieldLabel htmlFor={`rotate-${connection.id}-${field}`}>New {simpleSecretLabel(manifest, field)} value</FieldLabel>
                                <div className="flex min-w-0 flex-col gap-2 sm:flex-row">
                                  <Input
                                    id={`rotate-${connection.id}-${field}`}
                                    className="min-w-0 max-w-full flex-1"
                                    type="password"
                                    autoComplete="new-password"
                                    ref={(element) => {
                                      rotationInputs.current.set(field, element);
                                    }}
                                  />
                                  <Button
                                    type="button"
                                    variant="outline"
                                    className="h-auto min-h-8 w-full max-w-full whitespace-normal break-words text-center sm:w-auto"
                                    disabled={busy}
                                    onClick={() => void rotate(connection.id, field)}
                                  >Rotate {simpleSecretLabel(manifest, field)}</Button>
                                </div>
                              </Field>
                            ))}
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
          <div className="grid gap-4 md:grid-cols-2">
            {connectorsQuery.data.map((connector) => {
              const productName = productDisplayName(connector.kind, connector.displayName);
              return (
                <Card size="sm" key={connector.kind}>
                  <CardHeader>
                    <CardTitle>{productName}</CardTitle>
                    {connector.description ? <CardDescription>{connector.description}</CardDescription> : null}
                    <CardAction>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        aria-pressed={selectedKind === connector.kind}
                        disabled={busy || selectedKind === connector.kind}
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
        ) : null}
        {selectedKind && manifestQuery.isLoading ? <Alert role="status" aria-live="polite"><AlertDescription>Loading connector setup…</AlertDescription></Alert> : null}
        {manifestQuery.isError ? <Alert variant="destructive"><AlertDescription>Connector setup could not be loaded.</AlertDescription></Alert> : null}
        {manifest && !active ? (
          <Alert role="note"><AlertDescription>Connect or reauthorize your ICUHUB account to create or manage personal connections. You can review the required connection settings first.</AlertDescription></Alert>
        ) : null}
        {manifest ? (
          <form aria-label={`Create ${productDisplayName(manifest.kind, manifest.displayName)} connection`} onSubmit={(event) => void submitConnection(event)}>
            <Card size="sm">
              <CardHeader>
                <CardTitle>Create {productDisplayName(manifest.kind, manifest.displayName)} connection</CardTitle>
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
                  />
                ) : null}
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" disabled={!active || busy || !draft || Boolean(simpleSetup.error) || connectionIssues.length > 0}>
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
