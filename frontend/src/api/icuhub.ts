import {
  API_BASE,
  apiFetch,
  assertApiSessionCurrent,
  currentApiSession,
  isApiSessionCurrent,
} from "./client";
import type { ApiSessionIdentity } from "./client";

export type JsonSchema = {
  $defs?: Record<string, JsonSchema>;
  $ref?: string;
  type?: string | string[];
  title?: string;
  description?: string;
  examples?: unknown[];
  default?: unknown;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean | JsonSchema;
  items?: JsonSchema;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  allOf?: JsonSchema[];
  enum?: unknown[];
  const?: unknown;
  writeOnly?: boolean;
  "x-required-when"?: { field: string; equals: unknown };
  format?: string;
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  minItems?: number;
  maxItems?: number;
};

export type ManagementScope = "connections:read" | "connections:manage" | "operations:execute";
export type LinkStatus =
  | "not_configured"
  | "unlinked"
  | "active"
  | "reauthorization_required"
  | "revoked"
  | "unavailable";

export interface IcuHubConnection {
  id: string;
  kind: string;
  slug: string;
  displayName: string;
  status: string;
  allowedOperations: string[] | null;
  manifestVersion: string | null;
  healthStatus: string | null;
  lastHealthAt: string | null;
  enrollmentStatus: string | null;
  configuredSecrets: string[];
  lastSyncedAt: string | null;
}

export interface IcuHubCredential {
  id: string;
  name: string;
  fieldName: string;
  connectionId: string;
  connectionName: string;
  connectionKind: string;
  createdAt: string;
  rotatedAt: string | null;
}

export interface IcuHubAccount {
  configured: boolean;
  serviceUrl: string | null;
  status: LinkStatus;
  accountLabel: string | null;
  scopes: string[];
  grantId: string | null;
  grantGeneration: number | null;
  linkedAt: string | null;
  lastVerifiedAt: string | null;
  revokedAt: string | null;
  statusReason: string | null;
  connections: IcuHubConnection[];
}

export interface ConnectorSummary {
  kind: string;
  displayName: string | null;
  description: string | null;
  capabilities: string[];
  operations: Record<string, string>;
  actions: Record<string, string>;
}

export interface ManifestOperation {
  name: string;
  classification: string;
  inputSchema: JsonSchema;
  outputSchema?: JsonSchema;
}

export interface ConnectorManifest {
  formatVersion: number;
  kind: string;
  version: string;
  displayName: string | null;
  description: string | null;
  configSchema: JsonSchema;
  auth: string[];
  scopes: Array<{ name: string; probe: string; requiredBy: string[] }>;
  operations: ManifestOperation[];
  actions: ManifestOperation[];
  enrollment: { oauth: { supported: boolean; scopes: string[] }; secretFields?: string[] } | null;
}

interface BrowserToken {
  accessToken: string;
  expiresAt: string;
  expiresIn: number;
  serviceUrl: string;
  scope: string;
}

export type IcuHubAuthorizationMode = "bootstrap" | "full";

export interface IcuHubAccountCapabilities {
  localAuth: boolean;
  signup: boolean;
  recovery: boolean;
  emailDelivery: boolean;
  enterpriseSsoUrl: string | null;
}

export interface IcuHubAuthenticationRequired {
  status: "authentication_required";
  requestId: string;
  expiresAt: string;
  capabilities: IcuHubAccountCapabilities;
}

export interface IcuHubConsentConnection {
  connectionId: string;
  kind: string;
  slug: string;
  displayName: string;
  status: string;
}

export interface IcuHubConsentRequired {
  status: "consent_required";
  requestId: string;
  clientName: string;
  userName: string;
  scopes: string[];
  authorizationMode: IcuHubAuthorizationMode;
  connections: IcuHubConsentConnection[];
  consentToken: string;
  csrfToken: string | null;
  expiresAt: string;
}

export type IcuHubAuthorizationResponse = IcuHubAuthenticationRequired | IcuHubConsentRequired;

export interface IcuHubLoginForm {
  status: "form";
  requestId: string;
  formCsrf: string;
  capabilities: IcuHubAccountCapabilities;
}

export interface IcuHubAccountStatus {
  status: "authenticated" | "account_created" | "verification_required" | "recovery_sent" | "verified" | "recovered";
  requestId: string;
}

export interface IcuHubConsentResult {
  status: "approved" | "denied";
  redirectUri: string;
}

const ACCOUNT_ERROR_MESSAGES: Record<string, string> = {
  invalid: "The request could not be completed. Check the submitted information and try again.",
  invalid_request: "The request could not be completed. Check the submitted information and try again.",
  invalid_callback: "ICUHUB returned an invalid AILA callback. The authorization result was not accepted.",
  credentials: "Invalid email or password.",
  access_denied: "The authorization request was not approved.",
  throttled: "Too many attempts. Wait before trying again.",
  temporarily_unavailable: "The requested action is temporarily unavailable.",
  unavailable: "The requested action is temporarily unavailable.",
  disabled: "The requested action is disabled.",
  verification: "Email verification could not be completed. Request a new verification email.",
  recovery: "Password recovery could not be completed. Request a new recovery link.",
  session: "Your browser session is invalid or expired. Sign in again.",
  request_rejected: "The ICUHUB account request was rejected. No change was confirmed.",
};

export class IcuHubAccountError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status: number) {
    super(ACCOUNT_ERROR_MESSAGES[code] ?? ACCOUNT_ERROR_MESSAGES.request_rejected);
    this.name = "IcuHubAccountError";
    this.code = code;
    this.status = status;
  }
}

export class IcuHubDirectError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status: number) {
    super(safeIcuHubMessage(code));
    this.name = "IcuHubDirectError";
    this.code = code;
    this.status = status;
  }
}

const SAFE_MESSAGES: Record<string, string> = {
  token_expired: "The ICUHUB authorization expired. Reauthorize the account.",
  grant_revoked: "The ICUHUB grant was revoked. Reauthorize the account.",
  grant_disabled: "The ICUHUB grant is disabled. Reauthorize the account.",
  insufficient_scope: "The personal grant does not allow this operation.",
  connection_disabled: "This connection is disabled.",
  policy_denied: "ICUHUB policy denied this operation.",
  approval_required: "ICUHUB requires approval; nothing was completed.",
  rate_limited: "ICUHUB is rate limiting requests. Try again later.",
  unavailable: "ICUHUB is unavailable. Try again later.",
};

export function safeIcuHubMessage(code: string): string {
  return SAFE_MESSAGES[code] ?? "ICUHUB rejected the request. No change was confirmed.";
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("ICUHUB returned an invalid response");
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, field: string): string {
  if (typeof value !== "string" || !value) throw new Error(`Invalid ICUHUB ${field}`);
  return value;
}

function optionalText(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error("ICUHUB returned an invalid string list");
  }
  return [...value] as string[];
}

function schema(value: unknown): JsonSchema {
  const parsed = record(value);
  if (parsed.$defs !== undefined) record(parsed.$defs);
  if (parsed.properties !== undefined) record(parsed.properties);
  if (parsed.required !== undefined) stringList(parsed.required);
  if (parsed.writeOnly !== undefined && typeof parsed.writeOnly !== "boolean") {
    throw new Error("Invalid writeOnly schema declaration");
  }
  return parsed as JsonSchema;
}

function parseConnection(value: unknown): IcuHubConnection {
  const item = record(value);
  const allowed = item.allowed_operations;
  return {
    id: text(item.id, "connection id"),
    kind: text(item.kind, "connection kind"),
    slug: text(item.slug, "connection slug"),
    displayName: text(item.display_name, "connection name"),
    status: text(item.status, "connection status"),
    allowedOperations: allowed === null || allowed === undefined ? null : stringList(allowed),
    manifestVersion: optionalText(item.manifest_version),
    healthStatus: optionalText(item.health_status),
    lastHealthAt: optionalText(item.last_health_at),
    enrollmentStatus: optionalText(item.enrollment_status),
    configuredSecrets: item.configured_secrets === undefined ? [] : stringList(item.configured_secrets),
    lastSyncedAt: optionalText(item.last_synced_at),
  };
}

function parseCredential(value: unknown): IcuHubCredential {
  const item = record(value);
  return {
    id: text(item.id, "credential id"),
    name: text(item.name, "credential name"),
    fieldName: text(item.field_name, "credential field name"),
    connectionId: text(item.connection_id, "credential connection id"),
    connectionName: text(item.connection_name, "credential connection name"),
    connectionKind: text(item.connection_kind, "credential connection kind"),
    createdAt: text(item.created_at, "credential creation time"),
    rotatedAt: optionalText(item.rotated_at),
  };
}

function parseAccount(value: unknown): IcuHubAccount {
  const item = record(value);
  const status = text(item.status, "account status");
  const states: LinkStatus[] = [
    "not_configured", "unlinked", "active", "reauthorization_required", "revoked", "unavailable",
  ];
  if (!states.includes(status as LinkStatus)) throw new Error("Invalid ICUHUB account state");
  return {
    configured: item.configured === true,
    serviceUrl: optionalText(item.service_url),
    status: status as LinkStatus,
    accountLabel: optionalText(item.account_label),
    scopes: item.scopes === undefined ? [] : stringList(item.scopes),
    grantId: optionalText(item.grant_id),
    grantGeneration: typeof item.grant_generation === "number" ? item.grant_generation : null,
    linkedAt: optionalText(item.linked_at),
    lastVerifiedAt: optionalText(item.last_verified_at),
    revokedAt: optionalText(item.revoked_at),
    statusReason: optionalText(item.status_reason),
    connections: Array.isArray(item.connections) ? item.connections.map(parseConnection) : [],
  };
}

export interface IcuHubIdentity {
  readonly userId: string;
  readonly teamId: string | null;
  readonly session: ApiSessionIdentity;
  /** Component-local guard for prop-only team changes that do not replace the
   * access token. Standalone transport users can omit this callback. */
  readonly isActive?: () => boolean;
}

export interface IcuHubRequestOptions {
  identity?: IcuHubIdentity;
  signal?: AbortSignal;
}

export interface IcuHubPublicRequestOptions {
  signal?: AbortSignal;
}

export function captureIcuHubIdentity(
  userId: string,
  teamId: string | null,
  isActive?: () => boolean,
): IcuHubIdentity {
  return { userId, teamId, session: currentApiSession(), isActive };
}

export function isIcuHubIdentityCurrent(identity: IcuHubIdentity): boolean {
  return isApiSessionCurrent(identity.session) && (identity.isActive?.() ?? true);
}

function assertRequestIdentity(identity?: IcuHubIdentity, session?: ApiSessionIdentity): void {
  if (identity) {
    if (!isIcuHubIdentityCurrent(identity)) throw new Error("The ICUHUB identity changed. The operation was cancelled.");
  } else if (session) {
    assertApiSessionCurrent(session);
  }
}

function backendOptions(options: IcuHubRequestOptions, session: ApiSessionIdentity) {
  return { signal: options.signal, authSession: options.identity?.session ?? session };
}

async function backendJson(
  path: string,
  options: IcuHubRequestOptions,
  init: RequestInit = {},
): Promise<unknown> {
  const session = options.identity?.session ?? currentApiSession();
  assertRequestIdentity(options.identity, session);
  const value = await apiFetch<unknown>(path, { ...init, ...backendOptions(options, session) });
  assertRequestIdentity(options.identity, session);
  return value;
}

export function fetchIcuHubAccount(options: IcuHubRequestOptions = {}): Promise<IcuHubAccount> {
  return backendJson("/me/integrations/icuhub", options).then(parseAccount);
}

export async function startIcuHubLink(
  authorizationMode: "bootstrap" | "full" = "full",
  options: IcuHubRequestOptions = {},
): Promise<{ authorizationUrl: string; expiresAt: string }> {
  const value = record(await backendJson("/me/integrations/icuhub/link", options, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ authorization_mode: authorizationMode }),
  }));
  return {
    authorizationUrl: text(value.authorization_url, "authorization URL"),
    expiresAt: text(value.expires_at, "authorization expiry"),
  };
}

export function resyncIcuHubAccount(options: IcuHubRequestOptions = {}): Promise<IcuHubAccount> {
  return backendJson("/me/integrations/icuhub/resync", options, { method: "POST" }).then(parseAccount);
}

export async function revokeIcuHubAccount(options: IcuHubRequestOptions = {}): Promise<void> {
  await backendJson("/me/integrations/icuhub/link", options, { method: "DELETE" });
}

async function browserToken(
  scope: ManagementScope,
  options: IcuHubRequestOptions,
  session: ApiSessionIdentity,
): Promise<BrowserToken> {
  assertRequestIdentity(options.identity, session);
  const value = record(await apiFetch<unknown>("/me/integrations/icuhub/browser-token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ scope }),
    ...backendOptions(options, session),
  }));
  assertRequestIdentity(options.identity, session);
  const expiresIn = value.expires_in;
  if (typeof expiresIn !== "number" || expiresIn < 1 || expiresIn > 300) {
    throw new Error("Invalid ICUHUB browser-token expiry");
  }
  const tokenScope = text(value.scope, "token scope");
  if (tokenScope.split(/\s+/).includes(scope) === false) {
    throw new Error("ICUHUB browser token omitted the required scope");
  }
  return {
    accessToken: text(value.access_token, "access token"),
    expiresAt: text(value.expires_at, "token expiry"),
    expiresIn,
    serviceUrl: text(value.service_url, "service URL"),
    scope: tokenScope,
  };
}

function directUrl(serviceUrl: string, path: string): URL {
  const base = new URL(serviceUrl);
  if (!["https:", "http:"].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
    throw new Error("Invalid ICUHUB service URL");
  }
  const target = new URL(base.href.replace(/\/$/, "") + path);
  if (target.origin !== base.origin) throw new Error("ICUHUB origin mismatch");
  return target;
}

async function boundedText(response: Response, limit: number): Promise<string> {
  if (!response.body) return response.text();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let output = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new IcuHubDirectError("response_too_large", 502);
    }
    output += decoder.decode(value, { stream: true });
  }
  return output + decoder.decode();
}

function errorCode(body: string): string {
  try {
    const value = record(JSON.parse(body));
    const raw = [value.code, value.error, value.type].find((item) => typeof item === "string");
    if (typeof raw === "string") {
      const code = raw.split("/").pop()?.toLowerCase().replaceAll("-", "_") ?? "";
      if (/^[a-z][a-z0-9_.-]{0,63}$/.test(code)) return code;
    }
  } catch {
    // Error details are untrusted and intentionally not surfaced.
  }
  return "request_rejected";
}

function boolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") throw new Error(`Invalid ICUHUB ${field}`);
  return value;
}

function safeAccountUrl(value: string): URL {
  const url = new URL(value);
  if (
    (!["https:", "http:"].includes(url.protocol))
    || (url.protocol === "http:" && !isLoopback(url.hostname))
    || url.username
    || url.password
  ) {
    throw new Error("Unsafe ICUHUB account URL");
  }
  return url;
}

function accountAuthorizationUrl(authorizationUrl: string): URL {
  const url = safeAccountUrl(authorizationUrl);
  if (url.hash || !url.pathname.endsWith("/oauth/authorize")) {
    throw new Error("Invalid ICUHUB authorization URL");
  }
  return url;
}

export function validateIcuHubCallback(redirectUri: string): string {
  const callback = safeAccountUrl(redirectUri);
  const allowedOrigins = new Set([window.location.origin, new URL(API_BASE).origin]);
  if (
    !allowedOrigins.has(callback.origin)
    || callback.pathname !== "/me/integrations/icuhub/callback"
    || callback.hash
  ) {
    throw new IcuHubAccountError("invalid_callback", 502);
  }
  return redirectUri;
}

function accountEndpoint(authorizationUrl: string, path: string, requestId?: string): URL {
  const base = accountAuthorizationUrl(authorizationUrl);
  const prefix = base.pathname.slice(0, -"/oauth/authorize".length);
  const url = new URL(`${base.origin}${prefix}${path}`);
  if (requestId !== undefined) url.search = new URLSearchParams({ request_id: requestId }).toString();
  return url;
}

async function accountJson(
  url: URL,
  options: IcuHubRequestOptions,
  method: "GET" | "POST" = "GET",
  body?: unknown,
): Promise<unknown> {
  const session = options.identity?.session ?? currentApiSession();
  const checkpoint = () => {
    if (options.signal?.aborted) throw new DOMException("The operation was aborted.", "AbortError");
    assertRequestIdentity(options.identity, session);
  };
  checkpoint();
  const response = await fetch(url, {
    method,
    headers: {
      Accept: "application/json",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "include",
    cache: "no-store",
    redirect: "error",
    referrerPolicy: "no-referrer",
    mode: "cors",
    signal: options.signal,
  });
  checkpoint();
  let raw: string;
  try {
    raw = await boundedText(response, 256 * 1024);
  } catch (cause) {
    if (cause instanceof IcuHubDirectError) throw new IcuHubAccountError("unavailable", 502);
    throw cause;
  }
  checkpoint();
  if (response.status !== 200) throw new IcuHubAccountError(errorCode(raw), response.status);
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new Error("ICUHUB returned an invalid account response");
  }
}

function parseCapabilities(value: unknown): IcuHubAccountCapabilities {
  const item = record(value);
  const enterprise = item.enterprise_sso_url;
  return {
    localAuth: boolean(item.local_auth, "local authentication capability"),
    signup: boolean(item.signup, "signup capability"),
    recovery: boolean(item.recovery, "recovery capability"),
    emailDelivery: boolean(item.email_delivery, "email delivery capability"),
    enterpriseSsoUrl: enterprise === null
      ? null
      : safeAccountUrl(text(enterprise, "enterprise single sign-on URL")).href,
  };
}

function parseAuthorizationResponse(value: unknown): IcuHubAuthorizationResponse {
  const item = record(value);
  const status = text(item.status, "authorization status");
  const requestId = text(item.request_id, "authorization request id");
  if (status === "authentication_required") {
    return {
      status,
      requestId,
      expiresAt: text(item.expires_at, "authorization expiry"),
      capabilities: parseCapabilities(item.capabilities),
    };
  }
  if (status !== "consent_required") throw new Error("Invalid ICUHUB authorization response");
  const authorizationMode = text(item.authorization_mode, "authorization mode");
  if (authorizationMode !== "bootstrap" && authorizationMode !== "full") {
    throw new Error("Invalid ICUHUB authorization mode");
  }
  if (!Array.isArray(item.connections)) throw new Error("Invalid ICUHUB consent connections");
  return {
    status,
    requestId,
    clientName: text(item.client_name, "client name"),
    userName: text(item.user_name, "user name"),
    scopes: stringList(item.scopes),
    authorizationMode,
    connections: item.connections.map((entry) => {
      const connection = record(entry);
      return {
        connectionId: text(connection.connection_id, "consent connection id"),
        kind: text(connection.kind, "consent connection kind"),
        slug: text(connection.slug, "consent connection slug"),
        displayName: text(connection.display_name, "consent connection name"),
        status: text(connection.status, "consent connection status"),
      };
    }),
    consentToken: text(item.consent_token, "consent token"),
    csrfToken: item.csrf_token === null ? null : text(item.csrf_token, "consent CSRF token"),
    expiresAt: text(item.expires_at, "authorization expiry"),
  };
}

export async function getIcuHubAuthorization(
  authorizationUrl: string,
  options: IcuHubRequestOptions = {},
  requestId?: string,
): Promise<IcuHubAuthorizationResponse> {
  const url = requestId === undefined
    ? accountAuthorizationUrl(authorizationUrl)
    : accountEndpoint(authorizationUrl, "/oauth/authorize", requestId);
  return parseAuthorizationResponse(await accountJson(url, options));
}

export async function fetchIcuHubLoginForm(
  authorizationUrl: string,
  requestId: string,
  options: IcuHubRequestOptions = {},
): Promise<IcuHubLoginForm> {
  const item = record(await accountJson(
    accountEndpoint(authorizationUrl, "/auth/login", requestId),
    options,
  ));
  if (item.status !== "form") throw new Error("Invalid ICUHUB login form response");
  return {
    status: "form",
    requestId: text(item.request_id, "authorization request id"),
    formCsrf: text(item.form_csrf, "form CSRF token"),
    capabilities: parseCapabilities(item.capabilities),
  };
}

function parseAccountStatus(
  value: unknown,
  allowed: IcuHubAccountStatus["status"][],
): IcuHubAccountStatus {
  const item = record(value);
  const status = text(item.status, "account status") as IcuHubAccountStatus["status"];
  if (!allowed.includes(status)) throw new Error("Invalid ICUHUB account response");
  return { status, requestId: text(item.request_id, "authorization request id") };
}

export async function signInIcuHub(
  authorizationUrl: string,
  input: { requestId: string; email: string; password: string; formCsrf: string },
  options: IcuHubRequestOptions = {},
): Promise<IcuHubAccountStatus> {
  const value = await accountJson(accountEndpoint(authorizationUrl, "/auth/login"), options, "POST", {
    request_id: input.requestId,
    email: input.email,
    password: input.password,
    form_csrf: input.formCsrf,
  });
  return parseAccountStatus(value, ["authenticated"]);
}

export async function signUpIcuHub(
  authorizationUrl: string,
  input: {
    requestId: string;
    email: string;
    displayName: string;
    password: string;
    formCsrf: string;
  },
  options: IcuHubRequestOptions = {},
): Promise<IcuHubAccountStatus> {
  const value = await accountJson(accountEndpoint(authorizationUrl, "/auth/signup"), options, "POST", {
    request_id: input.requestId,
    email: input.email,
    display_name: input.displayName,
    password: input.password,
    form_csrf: input.formCsrf,
  });
  return parseAccountStatus(value, ["account_created", "verification_required"]);
}

export async function resendIcuHubVerification(
  authorizationUrl: string,
  input: { requestId: string; email: string; formCsrf: string },
  options: IcuHubRequestOptions = {},
): Promise<IcuHubAccountStatus> {
  const value = await accountJson(accountEndpoint(authorizationUrl, "/auth/resend"), options, "POST", {
    request_id: input.requestId,
    email: input.email,
    form_csrf: input.formCsrf,
  });
  return parseAccountStatus(value, ["verification_required"]);
}

export async function requestIcuHubRecovery(
  authorizationUrl: string,
  input: { requestId: string; email: string; formCsrf: string },
  options: IcuHubRequestOptions = {},
): Promise<IcuHubAccountStatus> {
  const value = await accountJson(accountEndpoint(authorizationUrl, "/auth/recover"), options, "POST", {
    request_id: input.requestId,
    email: input.email,
    form_csrf: input.formCsrf,
  });
  return parseAccountStatus(value, ["recovery_sent"]);
}

export async function verifyIcuHubEmail(
  authorizationUrl: string,
  input: { requestId: string; token: string },
  options: IcuHubRequestOptions = {},
): Promise<IcuHubAccountStatus> {
  const value = await accountJson(accountEndpoint(authorizationUrl, "/auth/verify"), options, "POST", {
    request_id: input.requestId,
    token: input.token,
  });
  return parseAccountStatus(value, ["authenticated", "verified"]);
}

export async function confirmIcuHubRecovery(
  authorizationUrl: string,
  input: { requestId: string; token: string; password: string },
  options: IcuHubRequestOptions = {},
): Promise<IcuHubAccountStatus> {
  const value = await accountJson(accountEndpoint(authorizationUrl, "/auth/recover/confirm"), options, "POST", {
    request_id: input.requestId,
    token: input.token,
    password: input.password,
  });
  return parseAccountStatus(value, ["authenticated", "recovered"]);
}

export async function submitIcuHubConsent(
  authorizationUrl: string,
  input: {
    requestId: string;
    consentToken: string;
    csrfToken: string | null;
    decision: "approve" | "deny";
    connectionIds: string[];
  },
  options: IcuHubRequestOptions = {},
): Promise<IcuHubConsentResult> {
  const value = record(await accountJson(
    accountEndpoint(authorizationUrl, "/oauth/authorize"),
    options,
    "POST",
    {
      request_id: input.requestId,
      consent_token: input.consentToken,
      ...(input.csrfToken === null ? {} : { csrf_token: input.csrfToken }),
      consent: input.decision,
      connection_id: input.connectionIds,
    },
  ));
  const status = text(value.status, "consent decision");
  if (status !== "approved" && status !== "denied") throw new Error("Invalid ICUHUB consent response");
  const redirectUri = text(value.redirect_uri, "AILA callback URL");
  return { status, redirectUri: validateIcuHubCallback(redirectUri) };
}

interface DirectRequest {
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  path: string;
  scope: ManagementScope;
  body?: unknown;
}

async function directResponse(
  request: DirectRequest,
  options: IcuHubRequestOptions = {},
): Promise<Response> {
  const session = options.identity?.session ?? currentApiSession();
  const checkpoint = () => {
    if (options.signal?.aborted) throw new DOMException("The operation was aborted.", "AbortError");
    assertRequestIdentity(options.identity, session);
  };
  checkpoint();
  // A fresh single-use token is requested for every ICUHUB-origin call. It is
  // never stored in React, TanStack Query, cookies, or browser storage.
  const token = await browserToken(request.scope, options, session);
  checkpoint();
  const url = directUrl(token.serviceUrl, request.path);
  checkpoint();
  const response = await fetch(url, {
    method: request.method,
    headers: {
      Authorization: `Bearer ${token.accessToken}`,
      Accept: "application/json",
      ...(request.body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: request.body === undefined ? undefined : JSON.stringify(request.body),
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    referrerPolicy: "no-referrer",
    mode: "cors",
    signal: options.signal,
  });
  if (response.status === 202) {
    const code = errorCode(await boundedText(response, 65536));
    throw new IcuHubDirectError(code === "approval_required" ? code : "request_rejected", response.status);
  }
  if (!response.ok) {
    throw new IcuHubDirectError(errorCode(await boundedText(response, 65536)), response.status);
  }
  return response;
}

async function directJson(request: DirectRequest, options: IcuHubRequestOptions = {}): Promise<unknown> {
  const response = await directResponse(request, options);
  const body = await boundedText(response, 8 * 1024 * 1024);
  return body ? JSON.parse(body) : null;
}

async function publicJson(
  serviceUrl: string,
  path: string,
  options: IcuHubPublicRequestOptions = {},
): Promise<unknown> {
  const checkpoint = () => {
    if (options.signal?.aborted) throw new DOMException("The operation was aborted.", "AbortError");
  };
  checkpoint();
  const response = await fetch(directUrl(serviceUrl, path), {
    method: "GET",
    headers: { Accept: "application/json" },
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    referrerPolicy: "no-referrer",
    mode: "cors",
    signal: options.signal,
  });
  checkpoint();
  if (response.status !== 200) {
    throw new IcuHubDirectError(errorCode(await boundedText(response, 65536)), response.status);
  }
  const body = await boundedText(response, 8 * 1024 * 1024);
  checkpoint();
  return body ? JSON.parse(body) : null;
}

function parseConnectorCatalog(value: unknown): ConnectorSummary[] {
  if (!Array.isArray(value)) throw new Error("Invalid ICUHUB connector catalog");
  return value.map((entry) => {
    const item = record(entry);
    const operations = record(item.operations);
    const actions = record(item.actions);
    if (Object.values(operations).some((classification) => typeof classification !== "string")) {
      throw new Error("Invalid ICUHUB connector operations");
    }
    if (Object.values(actions).some((classification) => typeof classification !== "string")) {
      throw new Error("Invalid ICUHUB connector actions");
    }
    return {
      kind: text(item.kind, "connector kind"),
      displayName: optionalText(item.display_name),
      description: optionalText(item.description),
      capabilities: item.capabilities === undefined ? [] : stringList(item.capabilities),
      operations: operations as Record<string, string>,
      actions: actions as Record<string, string>,
    };
  });
}

export async function listPublicConnectors(
  serviceUrl: string,
  options: IcuHubPublicRequestOptions = {},
): Promise<ConnectorSummary[]> {
  return parseConnectorCatalog(await publicJson(serviceUrl, "/v1/connectors", options));
}

function parseManifestOperation(value: unknown): ManifestOperation {
  const item = record(value);
  return {
    name: text(item.name, "operation name"),
    classification: text(item.classification, "operation classification"),
    inputSchema: schema(item.input_schema),
    outputSchema: item.output_schema === undefined ? undefined : schema(item.output_schema),
  };
}

function parseConnectorManifest(kind: string, value: unknown): ConnectorManifest {
  const item = record(value);
  if (text(item.kind, "manifest kind") !== kind) throw new Error("ICUHUB manifest kind mismatch");
  const enrollment = item.enrollment === null || item.enrollment === undefined
    ? null
    : record(item.enrollment);
  const oauth = enrollment?.oauth === undefined ? undefined : record(enrollment.oauth);
  const secretFields = enrollment?.secret_fields === undefined ? [] : stringList(enrollment.secret_fields);
  return {
    formatVersion: typeof item.format_version === "number" ? item.format_version : 1,
    kind,
    version: text(item.version, "manifest version"),
    displayName: optionalText(item.display_name),
    description: optionalText(item.description),
    configSchema: schema(item.config_schema),
    auth: stringList(item.auth),
    scopes: Array.isArray(item.scopes) ? item.scopes.map((entry) => {
      const scope = record(entry);
      return {
        name: text(scope.name, "scope name"),
        probe: text(scope.probe, "scope probe"),
        requiredBy: scope.required_by === undefined ? [] : stringList(scope.required_by),
      };
    }) : [],
    operations: Array.isArray(item.operations) ? item.operations.map(parseManifestOperation) : [],
    actions: Array.isArray(item.actions) ? item.actions.map(parseManifestOperation) : [],
    enrollment: enrollment && (oauth?.supported === true || secretFields.length > 0)
      ? {
        oauth: { supported: oauth?.supported === true, scopes: oauth?.scopes === undefined ? [] : stringList(oauth.scopes) },
        secretFields,
      }
      : null,
  };
}

export async function getPublicConnectorManifest(
  kind: string,
  serviceUrl: string,
  options: IcuHubPublicRequestOptions = {},
): Promise<ConnectorManifest> {
  const value = await publicJson(
    serviceUrl,
    `/v1/connectors/${encodeURIComponent(kind)}/manifest`,
    options,
  );
  return parseConnectorManifest(kind, value);
}

export async function listConnections(options: IcuHubRequestOptions = {}): Promise<IcuHubConnection[]> {
  const value = await directJson({ method: "GET", path: "/v1/connections", scope: "connections:read" }, options);
  if (!Array.isArray(value)) throw new Error("Invalid ICUHUB connection list");
  return value.map(parseConnection);
}

export async function listCredentials(options: IcuHubRequestOptions = {}): Promise<IcuHubCredential[]> {
  const value = await directJson({ method: "GET", path: "/v1/credentials", scope: "connections:read" }, options);
  if (!Array.isArray(value)) throw new Error("Invalid ICUHUB credential catalog");
  return value.map(parseCredential);
}

export interface IcuHubIntegrationTestResult {
  status: "healthy" | "degraded" | "failing" | "not_evaluated";
  saved: boolean;
  connection: IcuHubConnection | null;
  vendorVersion: string | null;
  reasons: string[];
}

export async function testIntegration(input: {
  kind: string;
  slug: string;
  displayName: string;
  config: Record<string, unknown>;
  secrets: Record<string, string>;
  allowedOperations: string[];
}, options: IcuHubRequestOptions = {}): Promise<IcuHubIntegrationTestResult> {
  const value = record(await directJson({
    method: "POST",
    path: "/v1/connections/test",
    scope: "connections:manage",
    body: {
      kind: input.kind,
      slug: input.slug,
      display_name: input.displayName,
      config: input.config,
      secrets: input.secrets,
      egress_class: "vendor_tenant",
      allowed_operations: input.allowedOperations,
    },
  }, options));
  const status = text(value.status, "integration test status");
  if (status !== "healthy" && status !== "degraded" && status !== "failing" && status !== "not_evaluated") {
    throw new Error("Invalid ICUHUB integration test status");
  }
  const health = record(value.health);
  if (text(health.status, "health status") !== status) throw new Error("Inconsistent ICUHUB integration test health");
  const capabilities = record(health.capabilities);
  const reasons = [...new Set(Object.values(capabilities).map((entry) => {
    const capability = record(entry);
    return optionalText(capability.reason);
  }).filter((reason): reason is string => Boolean(reason)))].slice(0, 8);
  const connection = value.connection === null ? null : parseConnection(value.connection);
  const saved = boolean(value.saved, "integration test saved state");
  if (saved !== (connection !== null)) throw new Error("Invalid ICUHUB integration test result");
  return {
    status,
    saved,
    connection,
    vendorVersion: optionalText(health.vendor_version),
    reasons,
  };
}

export async function rotateConnectionSecret(
  connectionId: string,
  field: string,
  value: string,
  options: IcuHubRequestOptions = {},
): Promise<void> {
  await directResponse({
    method: "PUT",
    path: `/v1/connections/${encodeURIComponent(connectionId)}/secrets/${encodeURIComponent(field)}`,
    scope: "connections:manage",
    body: { value },
  }, options);
}

export async function checkConnectionHealth(
  connectionId: string,
  options: IcuHubRequestOptions = {},
): Promise<{ status: string; vendorVersion: string | null }> {
  const value = record(await directJson({
    method: "POST",
    path: `/v1/connections/${encodeURIComponent(connectionId)}/health`,
    scope: "connections:manage",
  }, options));
  return { status: text(value.status, "health status"), vendorVersion: optionalText(value.vendor_version) };
}

export async function setConnectionPaused(
  connectionId: string,
  paused: boolean,
  options: IcuHubRequestOptions = {},
): Promise<IcuHubConnection> {
  const value = await directJson({
    method: "PATCH",
    path: `/v1/connections/${encodeURIComponent(connectionId)}`,
    scope: "connections:manage",
    body: { status: paused ? "paused" : "active" },
  }, options);
  return parseConnection(value);
}

export async function updateConnectionOperations(
  connectionId: string,
  allowedOperations: string[],
  writeEnabled = false,
  options: IcuHubRequestOptions = {},
): Promise<IcuHubConnection> {
  const value = await directJson({
    method: "PATCH",
    path: `/v1/connections/${encodeURIComponent(connectionId)}`,
    scope: "connections:manage",
    body: {
      allowed_operations: allowedOperations,
      ...(writeEnabled ? { write_enabled: true } : {}),
    },
  }, options);
  return parseConnection(value);
}

export async function deleteConnection(
  connectionId: string,
  options: IcuHubRequestOptions = {},
): Promise<void> {
  await directResponse({
    method: "DELETE",
    path: `/v1/connections/${encodeURIComponent(connectionId)}`,
    scope: "connections:manage",
  }, options);
}

function isLoopback(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host === "::1" || host === "[::1]") return true;
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  return ipv4 !== null && Number(ipv4[1]) === 127 && ipv4.slice(1).every((part) => Number(part) <= 255);
}

export async function startVendorOauth(
  connectionId: string,
  options: IcuHubRequestOptions = {},
): Promise<string> {
  const value = record(await directJson({
    method: "POST",
    path: `/v1/connections/${encodeURIComponent(connectionId)}/oauth/authorize`,
    scope: "connections:manage",
    body: {},
  }, options));
  const url = new URL(text(value.authorization_url, "vendor authorization URL"));
  if (
    url.username
    || url.password
    || (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback(url.hostname)))
  ) {
    throw new Error("Unsafe vendor authorization URL");
  }
  return url.href;
}
