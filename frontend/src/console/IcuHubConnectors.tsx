import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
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
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";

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
import { resetIcuHubSourceIntake } from "../api/sourceIntake";
import IcuHubSchemaForm, { initialConfig, isSecretFieldRequired, secretFieldLabel, secretFieldNames, validateConfig, validateConfigIssues } from "./IcuHubSchemaForm";
import type { ConfigIssue, SecretInputMap } from "./IcuHubSchemaForm";
import IcuHubAccountFlow, { consumeIcuHubEmailCapability } from "./IcuHubAccountFlow";
import type { IcuHubEmailCapability } from "./IcuHubAccountFlow";
import { WizardShell } from "./wizards/WizardShell";
import type { WizardFieldIssue, WizardStepDef } from "./wizards/WizardShell";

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

interface ConnectorDraft {
  step: number;
  furthestStep: number;
  slug: string;
  displayName: string;
  config: Record<string, unknown>;
  secretSelections: Record<string, string>;
  secretValuePresence: Record<string, boolean>;
  secretNamePresence: Record<string, boolean>;
  allowedOperations: string[];
}

function emptyDraft(): ConnectorDraft {
  return {
    step: 0,
    furthestStep: 0,
    slug: "",
    displayName: "",
    config: {},
    secretSelections: {},
    secretValuePresence: {},
    secretNamePresence: {},
    allowedOperations: [],
  };
}

function productDisplayName(kind: string, displayName: string | null): string {
  if (displayName?.trim()) return displayName;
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

const CREATION_STEPS: WizardStepDef[] = [
  { id: "identity", title: "Name the connection", purpose: "Give this personal connection a unique slug and a recognizable name." },
  { id: "configuration", title: "Configure the product", purpose: "Enter product-specific settings and choose how credentials are supplied." },
  { id: "permissions", title: "Choose operations", purpose: "Review the connection and explicitly choose the operations it may perform." },
];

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
  const [drafts, setDrafts] = useState<Record<string, ConnectorDraft>>({});
  const draft = drafts[selectedKind] ?? emptyDraft();
  const creationStep = draft.step;
  const slug = draft.slug;
  const displayName = draft.displayName;
  const config = draft.config;
  const secretSelections = draft.secretSelections;
  const allowedOperations = draft.allowedOperations;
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

  function updateDraft(update: (current: ConnectorDraft) => ConnectorDraft): void {
    if (!selectedKind) return;
    setDrafts((current) => ({
      ...current,
      [selectedKind]: update(current[selectedKind] ?? emptyDraft()),
    }));
  }

  function setAllowedOperations(update: string[] | ((current: string[]) => string[])): void {
    updateDraft((current) => ({
      ...current,
      allowedOperations: typeof update === "function" ? update(current.allowedOperations) : update,
    }));
  }

  function setCreationStep(update: number | ((current: number) => number)): void {
    updateDraft((current) => {
      const step = Math.max(0, Math.min(CREATION_STEPS.length - 1, typeof update === "function" ? update(current.step) : update));
      return { ...current, step, furthestStep: Math.max(current.furthestStep, step) };
    });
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
    clearSecrets();
    let initial: Record<string, unknown> = {};
    let operations: string[] = [];
    try {
      initial = initialConfig(manifest.configSchema);
      operations = allowedByDefault(manifest);
    } catch {
      // The schema support message is rendered by the creation step.
    }
    setDrafts((current) => ({
      ...current,
      [manifest.kind]: { ...emptyDraft(), config: initial, allowedOperations: operations },
    }));
  }, [manifest]);

  useEffect(() => {
    if (manifest) document.getElementById("icuhub-creation-step")?.focus();
  }, [manifest, creationStep, selectedKind]);

  useEffect(() => {
    setSelectedKind("");
    setSelectedConnectionId("");
    setDrafts({});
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
    const key = `${selectedKind}\u0000${field}`;
    const valueInput = secretInputs.current.get(key);
    if (valueInput) valueInput.value = "";
    const nameInput = secretNameInputs.current.get(key);
    if (nameInput) nameInput.value = "";
    updateDraft((current) => ({
      ...current,
      secretSelections: { ...current.secretSelections, [field]: credentialId },
      secretValuePresence: { ...current.secretValuePresence, [field]: false },
      secretNamePresence: { ...current.secretNamePresence, [field]: false },
    }));
  }

  function selectProduct(kind: string): void {
    setSelectedKind(kind);
    setSelectedConnectionId("");
    setDrafts((current) => ({ ...current, [kind]: emptyDraft() }));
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
    if (!(cause instanceof IcuHubDirectError) || !["token_expired", "grant_revoked", "grant_disabled"].includes(cause.code)) {
      return;
    }
    try {
      const synced = await resyncIcuHubAccount(options);
      if (!isIcuHubIdentityCurrent(identity)) return;
      queryClient.setQueryData<IcuHubAccount>(keys.account, synced);
      clearSecrets();
      if (synced.status !== "active") {
        updateDraft((current) => ({ ...current, config: {} }));
        setSelectedConnectionId("");
        setConfirmDelete("");
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: keys.connectors }),
        queryClient.invalidateQueries({ queryKey: keys.connections }),
        queryClient.invalidateQueries({ queryKey: keys.credentials }),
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
        setNotice("ICUHUB grant revoked.");
      }
    } catch (cause) {
      if (isIcuHubIdentityCurrent(identity)) setError(operationMessage(cause));
    } finally {
      release();
      if (isIcuHubIdentityCurrent(identity)) setOperation({ kind: "idle" });
    }
  }

  async function submitConnection(event?: React.FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (creationStep < CREATION_STEPS.length - 1) {
      if (creationStepIssues.length === 0) setCreationStep((current) => current + 1);
      return;
    }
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
      const key = `${manifest.kind}\u0000${name}`;
      const value = secretInputs.current.get(key)?.value ?? "";
      const secretName = secretNameInputs.current.get(key)?.value.trim() ?? "";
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
        resetIcuHubSourceIntake(queryClient),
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
      updateDraft((current) => ({
        ...emptyDraft(),
        config: initialConfig(manifest.configSchema),
        allowedOperations: current.allowedOperations,
      }));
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
  const configIssues = useMemo<ConfigIssue[]>(() => {
    if (!manifest || schemaSupport.error) return [];
    return validateConfigIssues(manifest.configSchema, config);
  }, [manifest, schemaSupport.error, config]);
  const secretIssues = useMemo<WizardFieldIssue[]>(() => {
    if (!manifest || schemaSupport.error) return [];
    const issues: WizardFieldIssue[] = [];
    for (const name of manifestSecretFields) {
      if (secretSelections[name]) continue;
      const label = secretFieldLabel(manifest.configSchema, name);
      const hasValue = draft.secretValuePresence[name] === true;
      const hasName = draft.secretNamePresence[name] === true;
      if (!hasValue && isSecretFieldRequired(manifest.configSchema, name, config)) {
        issues.push({ label, reason: "choose a saved credential or enter a new secret." });
      } else if (!hasValue && hasName) {
        issues.push({ label, reason: "enter a secret value for the new secret." });
      } else if (hasValue && !hasName) {
        issues.push({ label, reason: "enter a name for the new secret." });
      }
    }
    return issues;
  }, [manifest, schemaSupport.error, manifestSecretFields, secretSelections, draft.secretValuePresence, draft.secretNamePresence, config]);
  const identityIssues: WizardFieldIssue[] = [];
  if (!slug.trim()) identityIssues.push({ label: "Slug", reason: "is required." });
  else if (slug.length > 64) identityIssues.push({ label: "Slug", reason: "must be no more than 64 characters." });
  if (!displayName.trim()) identityIssues.push({ label: "Display name", reason: "is required." });
  else if (displayName.length > 200) identityIssues.push({ label: "Display name", reason: "must be no more than 200 characters." });
  const accountIssues: WizardFieldIssue[] = active ? [] : [{
    label: "ICUHUB account",
    reason: "connect or reauthorize the account before creating a connection.",
  }];
  const supportIssues: WizardFieldIssue[] = schemaSupport.error ? [{
    label: productDisplayName(manifest?.kind ?? selectedKind, manifest?.displayName ?? null),
    reason: "has configuration this form cannot display.",
  }] : [];
  const configurationIssues: WizardFieldIssue[] = [
    ...supportIssues,
    ...configIssues.map((issue) => ({ label: issue.label, reason: issue.reason })),
    ...secretIssues,
  ];
  const creationStepIssues: WizardFieldIssue[] = !active && creationStep < CREATION_STEPS.length - 1
    ? []
    : creationStep === 0
      ? [...accountIssues, ...identityIssues]
      : creationStep === 1
        ? [...accountIssues, ...configurationIssues]
        : [...accountIssues, ...identityIssues, ...configurationIssues];

  return (
    <section className="flex flex-col gap-6" aria-label="ICUHUB connectors">
      <Card size="sm">
        <CardHeader>
          <CardTitle>Personal connections</CardTitle>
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
        <Button type="button" className="w-fit" disabled={busy} onClick={() => void accountAction("linking", "bootstrap")}>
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
            <Button type="button" variant="destructive" disabled={busy} onClick={() => void accountAction("revoking")}>
              {operation.kind === "revoking" ? "Revoking…" : "Revoke ICUHUB grant"}
            </Button>
          </div>

          <section className="grid gap-4" aria-label="Existing connections">
            <h3 className="text-base font-medium">Your connections</h3>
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
                    <CardDescription>{connection.kind} · {connection.slug}</CardDescription>
                    <CardAction>
                      <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => {
                        selectProduct(connection.kind);
                        setSelectedConnectionId(connection.id);
                        setConfirmDelete("");
                      }}>Manage</Button>
                    </CardAction>
                  </CardHeader>
                  <CardContent className="grid gap-4">
                    <div className="flex flex-wrap gap-2">
                      <Badge variant="outline">status: {connection.status}</Badge>
                      {connection.healthStatus || healthReport ? <Badge variant="outline">health: {healthReport?.status ?? connection.healthStatus}</Badge> : null}
                      {connection.enrollmentStatus ? <Badge variant="outline">enrollment: {connection.enrollmentStatus}</Badge> : null}
                    </div>
                    {selectedConnection?.id === connection.id && manifest?.kind === connection.kind ? (
                      <div className="grid gap-4 rounded-lg border border-border p-3">
                        <div className="flex flex-wrap gap-2">
                          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void connectionAction("validating", connection)}>
                            {connectionBusy && operation.kind === "validating" ? "Checking…" : "Check health"}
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
                          <FieldSet className="rounded-lg border border-border p-3">
                            <FieldLegend>Rotate credentials</FieldLegend>
                            {manifestSecretFields.map((field) => (
                              <Field key={field}>
                                <FieldLabel htmlFor={`rotate-${connection.id}-${field}`}>New {secretFieldLabel(manifest.configSchema, field)} value</FieldLabel>
                                <div className="flex flex-col gap-2 sm:flex-row">
                                  <Input
                                    id={`rotate-${connection.id}-${field}`}
                                    type="password"
                                    autoComplete="new-password"
                                    ref={(element) => {
                                      rotationInputs.current.set(field, element);
                                    }}
                                  />
                                  <Button type="button" variant="outline" disabled={busy} onClick={() => void rotate(connection.id, field)}>Rotate {secretFieldLabel(manifest.configSchema, field)}</Button>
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
        </>
      ) : null}

      <section className="grid gap-4" aria-label="ICUHUB connector catalog">
        <div className="grid gap-1">
          <h3 className="text-base font-medium">Connector catalog</h3>
          <p className="text-sm text-muted-foreground">Browse connector capabilities and configuration schemas without linking an ICUHUB account.</p>
        </div>
        {account && !serviceUrl ? <Alert role="note"><AlertDescription>The connector catalog is unavailable because the ICUHUB service URL is not configured.</AlertDescription></Alert> : null}
        {connectorsQuery.isLoading ? <Alert role="status" aria-live="polite"><AlertDescription>Loading connector catalog…</AlertDescription></Alert> : null}
        {connectorsQuery.isError ? <Alert variant="destructive"><AlertDescription>The connector catalog could not be loaded.</AlertDescription></Alert> : null}
        {connectorsQuery.data?.length === 0 ? <p className="text-sm text-muted-foreground">No connectors are registered.</p> : null}
        {connectorsQuery.data?.length ? (
          <div className="grid gap-4 md:grid-cols-2">
            {connectorsQuery.data.map((connector) => {
              const operations = Object.keys(connector.operations);
              const actions = Object.keys(connector.actions);
              const productName = productDisplayName(connector.kind, connector.displayName);
              return (
                <Card size="sm" key={connector.kind}>
                  <CardHeader>
                    <CardTitle>{productName}</CardTitle>
                    {connector.description ? <CardDescription>{connector.description}</CardDescription> : null}
                    {connector.capabilities.length ? <CardDescription>Capabilities: {connector.capabilities.join(", ")}</CardDescription> : null}
                    {operations.length ? <CardDescription>Operations: {operations.join(", ")}</CardDescription> : null}
                    {actions.length ? <CardDescription>Actions: {actions.join(", ")}</CardDescription> : null}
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
        {selectedKind && manifestQuery.isLoading ? <Alert role="status" aria-live="polite"><AlertDescription>Loading full manifest…</AlertDescription></Alert> : null}
        {manifestQuery.isError ? <Alert variant="destructive"><AlertDescription>The connector manifest could not be loaded.</AlertDescription></Alert> : null}
        {manifest ? (
          <Card size="sm">
            <CardHeader>
              <CardTitle>{productDisplayName(manifest.kind, manifest.displayName)}</CardTitle>
              {manifest.description ? <CardDescription>{manifest.description}</CardDescription> : null}
            </CardHeader>
            <CardContent className="grid gap-3">
              <div className="flex flex-wrap gap-2">
                <Badge variant="outline">Version {manifest.version}</Badge>
                <Badge variant="outline">Authentication: {manifest.auth.join(", ")}</Badge>
              </div>
              {manifest.scopes.length ? (
                <Accordion>
                  <AccordionItem value="vendor-scopes">
                    <AccordionTrigger>Required vendor scopes and probes</AccordionTrigger>
                    <AccordionContent>
                      <ul className="ml-5 list-disc space-y-1">
                        {manifest.scopes.map((scope) => <li key={scope.name}><strong>{scope.name}</strong>: {scope.probe}</li>)}
                      </ul>
                    </AccordionContent>
                  </AccordionItem>
                </Accordion>
              ) : null}
            </CardContent>
          </Card>
        ) : null}
        {manifest && !active ? (
          <Alert role="note"><AlertDescription>Connect or reauthorize your ICUHUB account to create or manage personal connections. This manifest remains read-only.</AlertDescription></Alert>
        ) : null}
        {manifest ? (
          <form aria-label={`Create ${productDisplayName(manifest.kind, manifest.displayName)} connection`} onSubmit={(event) => void submitConnection(event)}>
            <WizardShell
              heading={`Create ${productDisplayName(manifest.kind, manifest.displayName)} connection`}
              steps={CREATION_STEPS}
              current={creationStep}
              issues={creationStepIssues}
              busy={busy}
              nextLabel="Next"
              backLabel="Back"
              cancelLabel="Cancel"
              finishLabel="Create personal connection"
              onBack={() => setCreationStep((current) => current - 1)}
              onNext={() => setCreationStep((current) => current + 1)}
              onCancel={cancelCreation}
              onFinish={() => void submitConnection()}
            >
              <div
                id="icuhub-creation-step"
                key={manifest.kind}
                role="group"
                aria-label={CREATION_STEPS[creationStep]?.title}
                tabIndex={-1}
                className="outline-none"
              >
                <FieldSet disabled={!active || busy} className="gap-4">
                  <FieldLegend className="sr-only">{CREATION_STEPS[creationStep]?.title}</FieldLegend>
                  {creationStep === 0 ? (
                    <FieldGroup>
                      <Field>
                        <FieldLabel htmlFor="icuhub-connection-slug">Slug<span aria-hidden="true" className="ml-1 font-normal text-destructive">(required)</span></FieldLabel>
                        <Input
                          id="icuhub-connection-slug"
                          aria-label="Slug"
                          required
                          minLength={1}
                          maxLength={64}
                          value={slug}
                          aria-invalid={identityIssues.some((issue) => issue.label === "Slug")}
                          aria-describedby={identityIssues.some((issue) => issue.label === "Slug") ? "icuhub-connection-slug-error" : undefined}
                          onChange={(event) => updateDraft((current) => ({ ...current, slug: event.target.value }))}
                        />
                        {identityIssues.filter((issue) => issue.label === "Slug").map((issue) => (
                          <FieldDescription id="icuhub-connection-slug-error" className="text-destructive" key={issue.reason}>Slug: {issue.reason}</FieldDescription>
                        ))}
                      </Field>
                      <Field>
                        <FieldLabel htmlFor="icuhub-connection-name">Display name<span aria-hidden="true" className="ml-1 font-normal text-destructive">(required)</span></FieldLabel>
                        <Input
                          id="icuhub-connection-name"
                          aria-label="Display name"
                          required
                          minLength={1}
                          maxLength={200}
                          value={displayName}
                          aria-invalid={identityIssues.some((issue) => issue.label === "Display name")}
                          aria-describedby={identityIssues.some((issue) => issue.label === "Display name") ? "icuhub-connection-name-error" : undefined}
                          onChange={(event) => updateDraft((current) => ({ ...current, displayName: event.target.value }))}
                        />
                        {identityIssues.filter((issue) => issue.label === "Display name").map((issue) => (
                          <FieldDescription id="icuhub-connection-name-error" className="text-destructive" key={issue.reason}>Display name: {issue.reason}</FieldDescription>
                        ))}
                      </Field>
                    </FieldGroup>
                  ) : null}

                  {draft.furthestStep >= 1 ? (
                    <div hidden={creationStep !== 1}>
                      <FieldSet disabled={!active || busy || creationStep !== 1}>
                        <FieldGroup>
                      {active && credentialsQuery.isLoading ? <Alert role="status" aria-live="polite"><AlertDescription>Loading saved secrets…</AlertDescription></Alert> : null}
                      {active && credentialsQuery.isError ? (
                        <Alert variant="destructive">
                          <AlertDescription>
                            <p>Saved secrets could not be loaded. You can still create new secrets.</p>
                            <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => void credentialsQuery.refetch()}>Retry saved secrets</Button>
                          </AlertDescription>
                        </Alert>
                      ) : null}
                      {active && credentialsQuery.isSuccess && credentialsQuery.data.length === 0 ? (
                        <p className="text-sm text-muted-foreground">No saved secrets are available. You can create new secrets below.</p>
                      ) : null}
                      <IcuHubSchemaForm
                        key={manifest.kind}
                        root={manifest.configSchema}
                        value={config}
                        onChange={(value) => updateDraft((current) => ({ ...current, config: value }))}
                        secretInputs={secretInputs}
                        secretNameInputs={secretNameInputs}
                        secretKeyPrefix={`${manifest.kind}\u0000`}
                        secretValuePresence={draft.secretValuePresence}
                        secretNamePresence={draft.secretNamePresence}
                        onSecretValuePresenceChange={(field, present) => updateDraft((current) => ({
                          ...current,
                          secretValuePresence: { ...current.secretValuePresence, [field]: present },
                        }))}
                        onSecretNamePresenceChange={(field, present) => updateDraft((current) => ({
                          ...current,
                          secretNamePresence: { ...current.secretNamePresence, [field]: present },
                        }))}
                        credentials={credentialsQuery.data ?? []}
                        secretSelections={secretSelections}
                        onSecretSelectionChange={changeSecretSelection}
                        disabled={!active || busy || creationStep !== 1}
                      />
                        </FieldGroup>
                      </FieldSet>
                    </div>
                  ) : null}

                  {creationStep === 2 ? (
                    <FieldGroup>
                      <div className="rounded-lg border border-border p-3 text-sm">
                        <p><strong>Product:</strong> {productDisplayName(manifest.kind, manifest.displayName)}</p>
                        <p><strong>Connection:</strong> {displayName} ({slug})</p>
                        <p className="mt-1 text-muted-foreground">Secret values remain write-only and are not shown in this review.</p>
                      </div>
                      <FieldSet className="rounded-lg border border-border p-3">
                        <FieldLegend>Allowed operations</FieldLegend>
                        <FieldDescription>Read operations are selected by default. Writes and destructive actions require explicit opt-in.</FieldDescription>
                        {[...manifest.operations, ...manifest.actions].map((item) => {
                          const checkboxId = `icuhub-operation-${item.name}`;
                          return (
                            <Field orientation="horizontal" className="min-h-6" key={item.name}>
                              <Checkbox
                                id={checkboxId}
                                className="size-6 min-h-6 min-w-6"
                                disabled={!active || busy}
                                checked={allowedOperations.includes(item.name)}
                                onCheckedChange={(checked) => setAllowedOperations((current) => checked
                                  ? [...current, item.name]
                                  : current.filter((name) => name !== item.name))}
                              />
                              <FieldLabel htmlFor={checkboxId} className="min-h-6 py-1">{item.name} ({item.classification})</FieldLabel>
                            </Field>
                          );
                        })}
                      </FieldSet>
                    </FieldGroup>
                  ) : null}
                </FieldSet>
              </div>
            </WizardShell>
          </form>
        ) : null}
      </section>
    </section>
  );
}
