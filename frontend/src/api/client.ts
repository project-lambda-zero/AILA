/**
 * Thin fetch wrapper for the AILA backend.
 *
 * The dev frontend (:3000) talks to the backend (:8000) cross-origin; there is
 * no vite proxy, and the backend enables CORS for the app origin. Auth is a
 * Bearer access token held in memory by the auth store; `configureApi` injects
 * the token getter and the session renewer without creating an import cycle
 * with the store. The refresh token lives in an HttpOnly cookie that only the
 * session calls (login, refresh, logout) send.
 */

export const API_BASE = `${window.location.protocol}//${window.location.hostname}:8000`;

/** Non-HttpOnly cookie the auth routes mint; mirrored into CSRF_HEADER on
 * cookie-authenticated calls (double-submit check in the API). */
const CSRF_COOKIE = "aila_csrf";
const CSRF_HEADER = "X-CSRF-Token";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    /** True only after the transport has bounded and sanitized response text. */
    public readonly trusted = false,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

let tokenGetter: () => string | null = () => null;
let sessionRenewer: () => Promise<string | null> = async () => null;
let sessionExpirationHandler: () => void = () => {};
let teamScopeTransitionHandler: () => void = () => {};
let renewal: Promise<string | null> | null = null;
let observedToken: string | null | undefined;
let sessionGeneration = 0;

/** Opaque-to-consumers snapshot of the current browser auth session. The token
 * is retained only so a later checkpoint can detect a change; it is never used
 * as a cache key or persisted by the ICUHUB transport. */
export interface ApiSessionIdentity {
  readonly token: string | null;
  readonly generation: number;
  readonly teamId: string | null;
  readonly teamScopeGeneration: number;
}

export class ApiSessionChangedError extends Error {
  constructor() {
    super("The signed-in identity or team scope changed. The operation was cancelled.");
    this.name = "ApiSessionChangedError";
  }
}

/** Observe every token transition as a new generation. In particular, a
 * logout/login between two asynchronous checkpoints cannot inherit an older
 * operation, even when the raw token was refreshed by another request. Team
 * scope has its own generation so a token refresh never hides a scope switch. */
export function currentApiSession(): ApiSessionIdentity {
  const token = tokenGetter();
  if (observedToken === undefined || token !== observedToken) {
    observedToken = token;
    sessionGeneration += 1;
  }
  return {
    token,
    generation: sessionGeneration,
    teamId: getTeamScope(),
    teamScopeGeneration: getTeamScopeSnapshot().generation,
  };
}

export function isApiSessionCurrent(identity: ApiSessionIdentity): boolean {
  const current = currentApiSession();
  return current.generation === identity.generation
    && current.token === identity.token
    && current.teamScopeGeneration === identity.teamScopeGeneration;
}

export function assertApiSessionCurrent(identity: ApiSessionIdentity): void {
  if (!isApiSessionCurrent(identity)) throw new ApiSessionChangedError();
}

export interface AuthorizedRequestInit extends RequestInit {
  /** When supplied, the request cannot cross into another auth generation and
   * is never retried with a different token after a 401. */
  authSession?: ApiSessionIdentity;
}

export function configureApi(opts: {
  getToken: () => string | null;
  /** Exchange the refresh cookie for a new access token and store it; resolves
   * null (after signing out) when the session cannot be renewed. */
  renewSession: () => Promise<string | null>;
  /** Lock the local console and notify peer tabs after a terminal 401. */
  onSessionExpired?: () => void;
  /** Purge scope-sensitive transient and retained UI after an effective team change. */
  onTeamScopeTransition?: () => void;
}): void {
  tokenGetter = opts.getToken;
  sessionRenewer = opts.renewSession;
  sessionExpirationHandler = opts.onSessionExpired ?? (() => {});
  teamScopeTransitionHandler = opts.onTeamScopeTransition ?? (() => {});
  observedToken = tokenGetter();
  sessionGeneration += 1;
}

/** Renew the access token through the refresh cookie. Concurrent callers share
 * one in-flight renewal, so a burst of 401s costs a single refresh call. */
export function renewAccessToken(): Promise<string | null> {
  if (renewal === null) {
    renewal = sessionRenewer().finally(() => {
      renewal = null;
    });
  }

  return renewal;
}

export const TEAM_SCOPE_CHANGED_EVENT = "aila:team-scope-changed";
export const TEAM_SCOPE_STORAGE_KEY = "aila.team-scope";
const TEAM_SCOPE_HEADER = "X-AILA-Team-ID";

export interface TeamScopeUserIdentity {
  id?: string;
  role?: string;
  team_id?: string | null;
}

export interface TeamScopeSnapshot {
  readonly userId: string | null;
  readonly teamId: string | null;
  /** False until the user has an explicit default or stored selection. */
  readonly hasSelection: boolean;
  readonly generation: number;
}

interface StoredTeamScope {
  user_id: string;
  role: string | null;
  home_team_id: string | null;
  team_id: string | null;
}

interface NormalizedTeamScopeUser {
  userId: string;
  role: string | null;
  homeTeamId: string | null;
}

let teamScopeUser: NormalizedTeamScopeUser | null = null;
let teamScopeSnapshot: TeamScopeSnapshot = {
  userId: null,
  teamId: null,
  hasSelection: false,
  generation: 0,
};

function sameTeamScopeUser(a: NormalizedTeamScopeUser | null, b: NormalizedTeamScopeUser | null): boolean {
  return a === b || (
    a !== null && b !== null
    && a.userId === b.userId && a.role === b.role && a.homeTeamId === b.homeTeamId
  );
}

function publishTeamScope(teamId: string | null, hasSelection: boolean): void {
  const userId = teamScopeUser?.userId ?? null;
  if (
    teamScopeSnapshot.userId !== userId
    || teamScopeSnapshot.teamId !== teamId
    || teamScopeSnapshot.hasSelection !== hasSelection
  ) {
    teamScopeTransitionHandler();
  }
  teamScopeSnapshot = {
    userId,
    teamId,
    hasSelection,
    generation: teamScopeSnapshot.generation + 1,
  };
  window.dispatchEvent(new CustomEvent(TEAM_SCOPE_CHANGED_EVENT, { detail: teamScopeSnapshot }));
}

function readStoredTeamScope(user: NormalizedTeamScopeUser): StoredTeamScope | null {
  const raw = sessionStorage.getItem(TEAM_SCOPE_STORAGE_KEY);
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") throw new Error("invalid team scope");
    const record = parsed as Record<string, unknown>;
    if (
      record.user_id !== user.userId
      || record.role !== user.role
      || record.home_team_id !== user.homeTeamId
      || (record.team_id !== null && typeof record.team_id !== "string")
    ) {
      throw new Error("stale team scope");
    }
    return {
      user_id: user.userId,
      role: user.role,
      home_team_id: user.homeTeamId,
      team_id: record.team_id,
    };
  } catch {
    sessionStorage.removeItem(TEAM_SCOPE_STORAGE_KEY);
    return null;
  }
}

/** Bind persisted scope to the canonical user, role, and home team. Account or
 * privilege transitions invalidate the previous selection and all its work. */
export function syncTeamScopeIdentity(user: TeamScopeUserIdentity | null): void {
  const next = user?.id
    ? { userId: user.id, role: user.role ?? null, homeTeamId: user.team_id ?? null }
    : null;
  if (sameTeamScopeUser(teamScopeUser, next)) return;
  teamScopeUser = next;
  const stored = next ? readStoredTeamScope(next) : null;
  if (!next) sessionStorage.removeItem(TEAM_SCOPE_STORAGE_KEY);
  publishTeamScope(stored?.team_id ?? null, stored !== null);
}

/** Clear an explicit login/logout selection even when the same user signs in. */
export function clearTeamScope(): void {
  sessionStorage.removeItem(TEAM_SCOPE_STORAGE_KEY);
  publishTeamScope(null, false);
}

export function setTeamScope(teamId: string | null): void {
  const user = teamScopeUser;
  if (!user) {
    clearTeamScope();
    return;
  }
  const stored: StoredTeamScope = {
    user_id: user.userId,
    role: user.role,
    home_team_id: user.homeTeamId,
    team_id: teamId,
  };
  sessionStorage.setItem(TEAM_SCOPE_STORAGE_KEY, JSON.stringify(stored));
  publishTeamScope(teamId, true);
}

export function getTeamScope(): string | null {
  return teamScopeSnapshot.hasSelection ? teamScopeSnapshot.teamId : null;
}

export function getTeamScopeSnapshot(): TeamScopeSnapshot {
  return teamScopeSnapshot;
}

export function subscribeTeamScope(listener: () => void): () => void {
  window.addEventListener(TEAM_SCOPE_CHANGED_EVENT, listener);
  return () => window.removeEventListener(TEAM_SCOPE_CHANGED_EVENT, listener);
}

export function isTeamScopeGenerationCurrent(generation: number): boolean {
  return teamScopeSnapshot.generation === generation;
}

/** Fetch `path` (relative to API_BASE) with the Bearer token. An unguarded 401
 * renews the token once and retries the request with it; when another request
 * already renewed the token, the retry uses that token without a second
 * refresh. A guarded request instead fails rather than crossing its captured
 * auth generation. If renewal fails or the retried request is still 401, the
 * configured expiration handler locks every tab and the 401 response is returned. */
export async function authorizedFetch(path: string, init: AuthorizedRequestInit = {}): Promise<Response> {
  const { authSession, ...requestInit } = init;
  if (authSession) assertApiSessionCurrent(authSession);
  const scope = getTeamScopeSnapshot();
  const requestScopeGeneration = authSession?.teamScopeGeneration ?? scope.generation;
  const requestTeamId = authSession?.teamId ?? (scope.hasSelection ? scope.teamId : null);
  const assertScopeCurrent = (): void => {
    if (!isTeamScopeGenerationCurrent(requestScopeGeneration)) throw new ApiSessionChangedError();
  };

  const send = (token: string | null): Promise<Response> => {
    assertScopeCurrent();
    const headers = new Headers(requestInit.headers);

    if (token) headers.set("Authorization", `Bearer ${token}`);
    if (requestTeamId) headers.set(TEAM_SCOPE_HEADER, requestTeamId);
    else headers.delete(TEAM_SCOPE_HEADER);

    return fetch(API_BASE + path, { ...requestInit, headers });
  };
  const sent = authSession?.token ?? tokenGetter();
  const res = await send(sent);
  assertScopeCurrent();
  if (authSession) assertApiSessionCurrent(authSession);

  if (res.status !== 401) return res;
  if (authSession) {
    sessionExpirationHandler();
    return res;
  }

  const current = tokenGetter();
  const token = current !== null && current !== sent ? current : await renewAccessToken();
  if (token === null) {
    sessionExpirationHandler();
    return res;
  }
  assertScopeCurrent();

  const retry = await send(token);
  assertScopeCurrent();
  if (retry.status === 401) sessionExpirationHandler();
  return retry;
}

function readCookie(name: string): string | null {
  for (const pair of document.cookie.split("; ")) {
    const eq = pair.indexOf("=");

    if (eq > 0 && pair.slice(0, eq) === name) return decodeURIComponent(pair.slice(eq + 1));
  }

  return null;
}

const MAX_ERROR_BODY_BYTES = 16 * 1024;

async function readErrorBody(res: Response): Promise<{ text: string; oversized: boolean }> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_ERROR_BODY_BYTES) {
    await res.body?.cancel().catch(() => {});
    return { text: "", oversized: true };
  }
  if (!res.body) {
    const text = await res.text().catch(() => "");
    return text.length > MAX_ERROR_BODY_BYTES
      ? { text: "", oversized: true }
      : { text, oversized: false };
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > MAX_ERROR_BODY_BYTES) {
        await reader.cancel().catch(() => {});
        return { text: "", oversized: true };
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
    return { text, oversized: false };
  } catch {
    return { text: "", oversized: false };
  } finally {
    reader.releaseLock();
  }
}

function safeErrorMessage(status: number, body: string, oversized: boolean, requestId: string | null): string {
  const suffix = requestId && /^[\w.-]{1,128}$/.test(requestId) ? ` Request ID: ${requestId}.` : "";
  if (oversized) return `The request failed (HTTP ${status}).${suffix}`;
  if (status >= 400 && status < 500 && body) {
    try {
      const parsed: unknown = JSON.parse(body);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>;
        const envelope = record.data && typeof record.data === "object" && !Array.isArray(record.data)
          ? record.data as Record<string, unknown>
          : null;
        const detail = record.detail ?? envelope?.detail;
        if (typeof detail === "string" && detail.trim()) return detail.trim().slice(0, 1000);
        if (Array.isArray(detail) && detail.every((item) => item && typeof item === "object")) {
          return JSON.stringify({ detail });
        }
      }
    } catch {
      // Non-JSON and malformed bodies are not trusted UI copy.
    }
  }
  return status >= 500
    ? `The service could not complete the request (HTTP ${status}).${suffix}`
    : `The request was rejected (HTTP ${status}).${suffix}`;
}

export async function responseApiError(res: Response): Promise<ApiError> {
  const { text, oversized } = await readErrorBody(res);
  const requestId = res.headers.get("x-request-id") ?? res.headers.get("x-correlation-id");
  return new ApiError(res.status, safeErrorMessage(res.status, text, oversized, requestId), true);
}

/** Parse a backend JSON response: throws `ApiError` on non-2xx, malformed
 * JSON, or a non-empty non-JSON success body. Empty success bodies return
 * undefined. Explicit text/blob downloads use authorizedFetch directly. */
async function readBody(res: Response, path: string): Promise<unknown> {
  if (!res.ok) throw await responseApiError(res);

  // A 204 (or any empty success body) has nothing to parse; the backend
  // still labels some empty 204s as application/json.
  const body = await res.text();
  if (res.status === 204 || body === "") {
    return undefined;
  }
  const contentType = res.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    throw new ApiError(
      res.status,
      `Expected JSON response from ${path} but received ${contentType || "no Content-Type"}.`,
    );
  }
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new ApiError(res.status, `Invalid JSON response from ${path}.`);
  }
}

function unwrap<T>(json: unknown): T {
  if (json && typeof json === "object" && "data" in json) {
    // SAFETY: T is the caller's declared response type; the payload is untrusted
    // JSON and callers narrow it at the boundary (api/parse.ts) before use.
    return json.data as T;
  }
  // SAFETY: same contract as the envelope branch above; T is the caller's declared type.
  return json as T;
}

/**
 * Fetch JSON from the backend through {@link authorizedFetch}. Throws
 * `ApiError` on non-2xx; a 401 that survives token renewal throws a
 * session-expired error.
 */
async function requestJson(path: string, opts: AuthorizedRequestInit): Promise<unknown> {
  const headers = new Headers(opts.headers);
  // Only stamp JSON on serialized bodies. A FormData body must keep the
  // browser-generated multipart boundary, so leave its Content-Type unset.
  if (opts.body && !(opts.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const res = await authorizedFetch(path, { ...opts, headers });

  if (res.status === 401) {
    throw new ApiError(401, "Session expired -- sign in again.", true);
  }

  return readBody(res, path);
}

/** POST to an auth session route (login, refresh, logout). Sends the refresh
 * and CSRF cookies plus the CSRF header and never renews on 401: the caller
 * owns the failure. Logout also supplies its current Bearer access token so
 * the server can revoke its jti; login and refresh never send one. Unwraps the
 * data envelope. */
export async function sessionRequest<T>(path: string, body?: unknown, accessToken?: string): Promise<T> {
  const headers = new Headers();
  const csrf = readCookie(CSRF_COOKIE);

  if (csrf) headers.set(CSRF_HEADER, csrf);
  if (accessToken) headers.set("Authorization", `Bearer ${accessToken}`);

  if (body !== undefined) headers.set("Content-Type", "application/json");

  const res = await fetch(API_BASE + path, {
    method: "POST",
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "include",
  });

  return unwrap<T>(await readBody(res, path));
}

/** GET an unauthenticated session route (OIDC authorize and callback). Sends
 * cookies so the httponly OIDC state cookie round-trips, never a Bearer token,
 * and never renews on 401: the caller owns the failure. Unwraps the envelope. */
export async function sessionGet<T>(path: string): Promise<T> {
  const res = await fetch(API_BASE + path, { method: "GET", credentials: "include" });

  return unwrap<T>(await readBody(res, path));
}

export async function apiFetch<T>(path: string, opts: AuthorizedRequestInit = {}): Promise<T> {
  return unwrap<T>(await requestJson(path, opts));
}

/** Like {@link apiFetch} but returns the FULL response envelope without
 * unwrapping `.data`. Use when the caller needs sibling metadata that
 * apiFetch would drop -- e.g. a `PaginatedMeta` {total, offset, limit} that
 * lives next to `data`, not inside it (DataEnvelope[list] endpoints). */
export async function apiFetchEnvelope<T>(path: string, opts: AuthorizedRequestInit = {}): Promise<T> {
  // SAFETY: T is the caller's declared envelope type; callers narrow the untrusted payload at the boundary.
  return (await requestJson(path, opts)) as T;
}
