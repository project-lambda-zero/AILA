import { create } from "zustand";

import {
  clearTeamScope,
  configureApi,
  renewAccessToken,
  sessionGet,
  sessionRequest,
  syncTeamScopeIdentity,
} from "./client";
import { apiErrDetail } from "./parse";
import { clearToasts } from "../console/toast";
import type { LoginResponse, OidcAuthorizeResponse, OidcProvider, User } from "./types";

/** Console path the identity provider redirects back to after OIDC sign-in. */
export const OIDC_CALLBACK_PATH = "/auth/callback";

/** Decode the JWT payload for profile fields. External input -> narrow, no casts. */
function decodeToken(token: string): User {
  const part = token.split(".")[1];
  if (!part) return {};
  let json: unknown;
  try {
    json = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/")));
  } catch {
    return {};
  }
  if (!json || typeof json !== "object") return {};
  const out: User = {};
  if ("sub" in json && typeof json.sub === "string") out.id = json.sub;
  if ("user_id" in json && typeof json.user_id === "string") out.id = json.user_id;
  if ("username" in json && typeof json.username === "string") out.username = json.username;
  if ("role" in json && typeof json.role === "string") out.role = json.role;
  if ("team_id" in json && (typeof json.team_id === "string" || json.team_id === null)) {
    out.team_id = json.team_id;
  }
  return out;
}

export type AuthReason = "manual" | "expired" | "peer" | "logout_unconfirmed" | null;

interface AuthState {
  /** Access token, in memory only; a reload restores it through the refresh cookie. */
  token: string | null;
  user: User | null;
  /** "restoring" until the startup refresh settles. */
  status: "restoring" | "anon" | "authed";
  error: string | null;
  /** Safe, local explanation for a transition to the signed-out screen. */
  reason: AuthReason;
  logoutStatus: "pending" | "confirmed" | "unconfirmed" | null;
  busy: boolean;
  login: (username: string, password: string) => Promise<void>;
  logout: () => void;
  retryServerLogout: () => Promise<void>;
}

const SIGNED_OUT: Pick<AuthState, "token" | "user" | "status" | "error" | "reason" | "logoutStatus"> = {
  token: null,
  user: null,
  status: "anon",
  error: null,
  reason: null,
  logoutStatus: null,
};
const AUTH_SIGNOUT_STORAGE_KEY = "aila.auth.signout";
export const AUTH_LOGOUT_UNCONFIRMED_STORAGE_KEY = "aila.auth.logout-unconfirmed";
const WORKSTREAM_STORAGE_PREFIX = "aila.workstreams.v2:";
const LOGOUT_UNCONFIRMED_MESSAGE = "This tab is locked, but server sign-out could not be confirmed. Retry server sign-out or close the browser and review active sessions.";

function removeExplicitLogoutMarker(): void {
  try {
    window.localStorage.removeItem(AUTH_LOGOUT_UNCONFIRMED_STORAGE_KEY);
  } catch {
    // Storage-restricted browsers still keep credentials in memory only.
  }
}

function hasExplicitLogoutMarker(): boolean {
  try {
    return window.localStorage.getItem(AUTH_LOGOUT_UNCONFIRMED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

/** Remove sensitive durable UI state as part of every session termination. */
function purgeSessionLocalData(): void {
  clearToasts();
  try {
    const keys: string[] = [];
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (key?.startsWith(WORKSTREAM_STORAGE_PREFIX)) keys.push(key);
    }
    for (const key of keys) window.localStorage.removeItem(key);
  } catch {
    // A storage-restricted browser still locks credentials and transient state.
  }
}

function publishSignout(reason: "manual" | "logout_unconfirmed"): void {
  try {
    window.localStorage.removeItem(AUTH_SIGNOUT_STORAGE_KEY);
    window.localStorage.setItem(AUTH_SIGNOUT_STORAGE_KEY, JSON.stringify({ at: new Date().toISOString(), reason }));
  } catch {
    // Other tabs fail closed when their revoked tokens are rejected.
  }
}

function markLogoutUnconfirmed(): void {
  try {
    window.localStorage.setItem(AUTH_LOGOUT_UNCONFIRMED_STORAGE_KEY, "1");
  } catch {
    // The in-memory warning remains visible in this tab.
  }
  useAuth.setState({ reason: "logout_unconfirmed", logoutStatus: "unconfirmed", error: LOGOUT_UNCONFIRMED_MESSAGE, busy: false });
  publishSignout("logout_unconfirmed");
}

function completeServerLogout(): void {
  removeExplicitLogoutMarker();
  useAuth.setState({ reason: "manual", logoutStatus: "confirmed", error: null, busy: false });
}

function beginReplacementAuthentication(): boolean {
  const preserveUnconfirmedLogout = useAuth.getState().reason === "logout_unconfirmed" || hasExplicitLogoutMarker();
  useAuth.setState({
    busy: true,
    error: null,
    reason: preserveUnconfirmedLogout ? "logout_unconfirmed" : null,
    logoutStatus: preserveUnconfirmedLogout ? "unconfirmed" : null,
  });
  return preserveUnconfirmedLogout;
}

function failReplacementAuthentication(preserveUnconfirmedLogout: boolean, message: string): void {
  if (preserveUnconfirmedLogout) {
    markLogoutUnconfirmed();
    return;
  }
  useAuth.setState({ ...SIGNED_OUT, error: message, busy: false });
}

export const useAuth = create<AuthState>((set) => ({
  token: null,
  user: null,
  status: "restoring",
  error: null,
  reason: null,
  logoutStatus: null,
  busy: false,
  login: async (username, password) => {
    const preserveUnconfirmedLogout = beginReplacementAuthentication();
    clearTeamScope();
    clearToasts();
    try {
      const res = await sessionRequest<LoginResponse>("/auth/login", { username, password });
      const user = res.user ?? { username, ...decodeToken(res.access_token) };
      removeExplicitLogoutMarker();
      syncTeamScopeIdentity(user);
      set({
        token: res.access_token,
        user,
        status: "authed",
        error: null,
        reason: null,
        logoutStatus: null,
        busy: false,
      });
    } catch (e) {
      failReplacementAuthentication(preserveUnconfirmedLogout, apiErrDetail(e) || "Sign-in failed.");
    }
  },
  logout: () => {
    const token = useAuth.getState().token;
    lockSession(true, "manual");
    // Revoke the current access-token jti and refresh token server-side. Local
    // credentials remain locked regardless of the outcome.
    void sessionRequest("/auth/logout", undefined, token ?? undefined)
      .then(() => completeServerLogout())
      .catch(() => markLogoutUnconfirmed());
  },
  retryServerLogout: async () => {
    set({ busy: true, logoutStatus: "pending", error: null });
    try {
      await sessionRequest("/auth/logout");
      completeServerLogout();
    } catch {
      markLogoutUnconfirmed();
    }
  },
}));

useAuth.subscribe((state, previous) => {
  if (state.user?.id !== previous.user?.id) clearToasts();
  if (
    state.user?.id === previous.user?.id
    && state.user?.role === previous.user?.role
    && (state.user?.team_id ?? null) === (previous.user?.team_id ?? null)
  ) return;
  syncTeamScopeIdentity(state.user);
});

function lockSession(notifyPeers: boolean, reason: Exclude<AuthReason, null> = "expired"): void {
  const current = useAuth.getState();
  const shouldNotify = notifyPeers && (current.status === "authed" || current.token !== null);
  purgeSessionLocalData();
  syncTeamScopeIdentity(null);
  const error = reason === "logout_unconfirmed" ? LOGOUT_UNCONFIRMED_MESSAGE : null;
  const logoutStatus = reason === "manual"
    ? "pending"
    : reason === "logout_unconfirmed" ? "unconfirmed" : null;
  useAuth.setState({ ...SIGNED_OUT, busy: logoutStatus === "pending", reason, error, logoutStatus });
  if (!shouldNotify) return;

  publishSignout(reason === "logout_unconfirmed" ? "logout_unconfirmed" : "manual");
}

/** Exchange the refresh cookie for a new access token. Any failure locks every
 * console tab and resolves null. */
async function renewSession(): Promise<string | null> {
  if (hasExplicitLogoutMarker()) {
    useAuth.setState({
      ...SIGNED_OUT,
      busy: false,
      reason: "logout_unconfirmed",
      logoutStatus: "unconfirmed",
      error: LOGOUT_UNCONFIRMED_MESSAGE,
    });
    return null;
  }
  try {
    const res = await sessionRequest<LoginResponse>("/auth/refresh/user");
    const previous = useAuth.getState().user;
    const user: User = res.user
      ? {
          ...res.user,
          username: res.user.username ?? (previous?.id === res.user.id ? previous?.username : undefined),
        }
      : { ...previous, ...decodeToken(res.access_token) };

    syncTeamScopeIdentity(user);
    useAuth.setState({ token: res.access_token, user, status: "authed", error: null, reason: null, logoutStatus: null });

    return res.access_token;
  } catch {
    lockSession(true, "expired");
    return null;
  }
}

configureApi({
  getToken: () => useAuth.getState().token,
  renewSession,
  onSessionExpired: () => lockSession(true, "expired"),
  onTeamScopeTransition: clearToasts,
});

window.addEventListener("storage", (event) => {
  if (event.key !== AUTH_SIGNOUT_STORAGE_KEY || event.newValue === null) return;
  let reason: Exclude<AuthReason, null> = "peer";
  try {
    const parsed: unknown = JSON.parse(event.newValue);
    if (parsed && typeof parsed === "object" && "reason" in parsed && parsed.reason === "logout_unconfirmed") {
      reason = "logout_unconfirmed";
    }
  } catch {
    // Legacy timestamp signals remain valid peer sign-out notifications.
  }
  lockSession(false, reason);
});

/** Restore the session after a page load from the refresh cookie. */
export function restoreSession(): Promise<string | null> {
  return renewAccessToken();
}

/** Enabled OIDC providers offered on the login page. Public; no session needed. */
export function listOidcProviders(): Promise<OidcProvider[]> {
  return sessionGet<OidcProvider[]>("/auth/oidc/providers/public");
}

/** Start OIDC sign-in. The backend sets the state cookie and returns the
 * identity provider's authorization URL, which the browser then follows. */
export async function startOidcSignIn(providerId: string): Promise<void> {
  const preserveUnconfirmedLogout = beginReplacementAuthentication();
  clearTeamScope();
  clearToasts();
  const params = new URLSearchParams({
    provider_id: providerId,
    redirect_uri: window.location.origin + OIDC_CALLBACK_PATH,
  });

  try {
    const res = await sessionGet<OidcAuthorizeResponse>(`/auth/oidc/authorize?${params.toString()}`);
    window.location.assign(res.authorization_url);
  } catch (e) {
    failReplacementAuthentication(preserveUnconfirmedLogout, apiErrDetail(e) || "OIDC sign-in failed.");
  }
}

function oidcProviderError(code: string | null): string {
  switch (code) {
    case "access_denied":
      return "Sign-in was cancelled at the identity provider. You can try again.";
    case "login_required":
    case "interaction_required":
    case "consent_required":
      return "The identity provider requires another sign-in. Please try again.";
    case "temporarily_unavailable":
      return "The identity provider is temporarily unavailable. Please try again later.";
    default:
      return code
        ? "Single sign-in could not be completed. Please try again or contact your administrator."
        : "OIDC sign-in did not complete. Please try again.";
  }
}

/** Finish OIDC sign-in on the callback page. The address bar is reset to the
 * bare console path first, so the one-time code and state never stay in history. */
export async function completeOidcSignIn(search: string): Promise<void> {
  window.history.replaceState(window.history.state, "", "/");
  const params = new URLSearchParams(search);
  const idpError = params.get("error");
  const code = params.get("code");
  const state = params.get("state");

  if (idpError || !code || !state) {
    // error_description is provider-controlled diagnostic text, never trusted
    // AILA UI copy. Known protocol codes receive concise local recovery text.
    syncTeamScopeIdentity(null);
    failReplacementAuthentication(
      useAuth.getState().reason === "logout_unconfirmed" || hasExplicitLogoutMarker(),
      oidcProviderError(idpError),
    );
    return;
  }

  const preserveUnconfirmedLogout = beginReplacementAuthentication();
  clearTeamScope();
  clearToasts();
  const query = new URLSearchParams({
    code,
    state,
    redirect_uri: window.location.origin + OIDC_CALLBACK_PATH,
  });

  try {
    const res = await sessionGet<LoginResponse>(`/auth/oidc/callback?${query.toString()}`);
    const user = res.user ?? decodeToken(res.access_token);
    removeExplicitLogoutMarker();
    syncTeamScopeIdentity(user);
    useAuth.setState({
      token: res.access_token,
      user,
      status: "authed",
      error: null,
      reason: null,
      logoutStatus: null,
      busy: false,
    });
  } catch (e) {
    syncTeamScopeIdentity(null);
    failReplacementAuthentication(preserveUnconfirmedLogout, apiErrDetail(e) || "OIDC sign-in failed.");
  }
}
