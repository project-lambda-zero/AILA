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
  ) {
    super(message);
    this.name = "ApiError";
  }
}

let tokenGetter: () => string | null = () => null;
let sessionRenewer: () => Promise<string | null> = async () => null;
let sessionExpirationHandler: () => void = () => {};
let renewal: Promise<string | null> | null = null;
let observedToken: string | null | undefined;
let sessionGeneration = 0;

/** Opaque-to-consumers snapshot of the current browser auth session. The token
 * is retained only so a later checkpoint can detect a change; it is never used
 * as a cache key or persisted by the ICUHUB transport. */
export interface ApiSessionIdentity {
  readonly token: string | null;
  readonly generation: number;
}

export class ApiSessionChangedError extends Error {
  constructor() {
    super("The signed-in identity changed. The ICUHUB operation was cancelled.");
    this.name = "ApiSessionChangedError";
  }
}

/** Observe every token transition as a new generation. In particular, a
 * logout/login between two asynchronous checkpoints cannot inherit an older
 * operation, even when the raw token was refreshed by another request. */
export function currentApiSession(): ApiSessionIdentity {
  const token = tokenGetter();
  if (observedToken === undefined || token !== observedToken) {
    observedToken = token;
    sessionGeneration += 1;
  }
  return { token, generation: sessionGeneration };
}

export function isApiSessionCurrent(identity: ApiSessionIdentity): boolean {
  const current = currentApiSession();
  return current.generation === identity.generation && current.token === identity.token;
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
}): void {
  tokenGetter = opts.getToken;
  sessionRenewer = opts.renewSession;
  sessionExpirationHandler = opts.onSessionExpired ?? (() => {});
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

const PENTEST_TEAM_SCOPE_KEY = "aila.pentest-team-scope";
const TEAM_SCOPE_HEADER = "X-AILA-Team-ID";

export function getPentestTeamScope(): string | null {
  return sessionStorage.getItem(PENTEST_TEAM_SCOPE_KEY);
}

export function setPentestTeamScope(teamId: string | null): void {
  if (teamId) sessionStorage.setItem(PENTEST_TEAM_SCOPE_KEY, teamId);
  else sessionStorage.removeItem(PENTEST_TEAM_SCOPE_KEY);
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

  const send = (token: string | null): Promise<Response> => {
    const headers = new Headers(requestInit.headers);

    if (token) headers.set("Authorization", `Bearer ${token}`);
    const teamScope = path.startsWith("/pentest/") ? getPentestTeamScope() : null;
    if (teamScope && !headers.has(TEAM_SCOPE_HEADER)) headers.set(TEAM_SCOPE_HEADER, teamScope);

    return fetch(API_BASE + path, { ...requestInit, headers });
  };
  const sent = authSession?.token ?? tokenGetter();
  const res = await send(sent);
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

  const retry = await send(token);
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

/** Parse a backend response: throws `ApiError` on non-2xx, returns undefined
 * for an empty body, the parsed JSON for a JSON body, and text otherwise. */
async function readBody(res: Response): Promise<unknown> {
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new ApiError(res.status, detail || res.statusText);
  }

  // A 204 (or any empty success body) has nothing to parse; the backend
  // still labels some empty 204s as application/json.
  const body = await res.text();
  if (res.status === 204 || body === "") {
    return undefined;
  }
  const contentType = res.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    return body;
  }
  return JSON.parse(body);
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
    throw new ApiError(401, "Session expired -- sign in again.");
  }

  return readBody(res);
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

  return unwrap<T>(await readBody(res));
}

/** GET an unauthenticated session route (OIDC authorize and callback). Sends
 * cookies so the httponly OIDC state cookie round-trips, never a Bearer token,
 * and never renews on 401: the caller owns the failure. Unwraps the envelope. */
export async function sessionGet<T>(path: string): Promise<T> {
  const res = await fetch(API_BASE + path, { method: "GET", credentials: "include" });

  return unwrap<T>(await readBody(res));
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
