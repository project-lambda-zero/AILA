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

interface AuthState {
  /** Access token, in memory only; a reload restores it through the refresh cookie. */
  token: string | null;
  user: User | null;
  /** "restoring" until the startup refresh settles. */
  status: "restoring" | "anon" | "authed";
  error: string | null;
  busy: boolean;
  login: (username: string, password: string) => Promise<void>;
  logout: () => void;
}

const SIGNED_OUT: Pick<AuthState, "token" | "user" | "status" | "error"> = { token: null, user: null, status: "anon", error: null };
const AUTH_SIGNOUT_STORAGE_KEY = "aila.auth.signout";

export const useAuth = create<AuthState>((set) => ({
  token: null,
  user: null,
  status: "restoring",
  error: null,
  busy: false,
  login: async (username, password) => {
    clearTeamScope();
    set({ busy: true, error: null });
    try {
      const res = await sessionRequest<LoginResponse>("/auth/login", { username, password });
      const user = res.user ?? { username, ...decodeToken(res.access_token) };
      syncTeamScopeIdentity(user);
      set({
        token: res.access_token,
        user,
        status: "authed",
        busy: false,
      });
    } catch (e) {
      set({ error: apiErrDetail(e) || "Sign-in failed.", busy: false });
    }
  },
  logout: () => {
    const token = useAuth.getState().token;
    lockSession(true);
    // Revoke the current access-token jti and refresh token server-side. The
    // local console and its peer tabs are already locked if the request fails.
    sessionRequest("/auth/logout", undefined, token ?? undefined).catch(() => {});
  },
}));

useAuth.subscribe((state, previous) => {
  if (
    state.user?.id === previous.user?.id
    && state.user?.role === previous.user?.role
    && (state.user?.team_id ?? null) === (previous.user?.team_id ?? null)
  ) return;
  syncTeamScopeIdentity(state.user);
});

function lockSession(notifyPeers: boolean): void {
  const current = useAuth.getState();
  const shouldNotify = notifyPeers && (current.status === "authed" || current.token !== null);
  syncTeamScopeIdentity(null);
  useAuth.setState({ ...SIGNED_OUT, busy: false });
  if (!shouldNotify) return;

  try {
    // Never persist a token: this value is only a cross-tab invalidation signal.
    // Removing first guarantees a storage event even for two sign-outs in one ms.
    window.localStorage.removeItem(AUTH_SIGNOUT_STORAGE_KEY);
    window.localStorage.setItem(AUTH_SIGNOUT_STORAGE_KEY, new Date().toISOString());
  } catch {
    // A storage-restricted browser still locks this tab; other tabs fail closed
    // independently when their revoked access or refresh token is rejected.
  }
}

/** Exchange the refresh cookie for a new access token. Any failure locks every
 * console tab and resolves null. */
async function renewSession(): Promise<string | null> {
  try {
    const res = await sessionRequest<LoginResponse>("/auth/refresh/user");
    // Prefer the current database user in the response. Token claims are the
    // fallback when no user object is returned, including an explicit null home team.
    const previous = useAuth.getState().user;
    const user: User = res.user
      ? {
          ...res.user,
          username: res.user.username ?? (previous?.id === res.user.id ? previous?.username : undefined),
        }
      : { ...previous, ...decodeToken(res.access_token) };

    syncTeamScopeIdentity(user);
    useAuth.setState({ token: res.access_token, user, status: "authed", error: null });

    return res.access_token;
  } catch {
    lockSession(true);

    return null;
  }
}

configureApi({
  getToken: () => useAuth.getState().token,
  renewSession,
  onSessionExpired: () => lockSession(true),
});

window.addEventListener("storage", (event) => {
  if (event.key === AUTH_SIGNOUT_STORAGE_KEY && event.newValue !== null) {
    lockSession(false);
  }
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
  clearTeamScope();
  useAuth.setState({ busy: true, error: null });
  const params = new URLSearchParams({
    provider_id: providerId,
    redirect_uri: window.location.origin + OIDC_CALLBACK_PATH,
  });

  try {
    const res = await sessionGet<OidcAuthorizeResponse>(`/auth/oidc/authorize?${params.toString()}`);
    window.location.assign(res.authorization_url);
  } catch (e) {
    const detail = apiErrDetail(e);
    useAuth.setState({
      error: `Single sign-on could not be started. Try again or use your username and password.${detail ? ` ${detail}` : ""}`,
      busy: false,
    });
  }
}

/** Finish OIDC sign-in on the callback page. The address bar is reset to the
 * bare console path first, so the one-time code and state never stay in history. */
export async function completeOidcSignIn(search: string): Promise<void> {
  window.history.replaceState(null, "", "/");
  const params = new URLSearchParams(search);
  const idpError = params.get("error");
  const code = params.get("code");
  const state = params.get("state");

  if (idpError || !code || !state) {
    const cancelled = idpError === "access_denied";
    const detail = params.get("error_description");
    const reason = cancelled
      ? "Single sign-on was cancelled. No account was signed in. Try again or use your username and password."
      : idpError
        ? `Single sign-on failed${detail ? `: ${detail}` : ` (${idpError})`}. Try again or use your username and password.`
        : "Single sign-on could not be completed. Try again or use your username and password.";
    syncTeamScopeIdentity(null);
    useAuth.setState({ ...SIGNED_OUT, error: reason, busy: false });

    return;
  }

  clearTeamScope();
  useAuth.setState({ busy: true, error: null });
  const query = new URLSearchParams({
    code,
    state,
    redirect_uri: window.location.origin + OIDC_CALLBACK_PATH,
  });

  try {
    const res = await sessionGet<LoginResponse>(`/auth/oidc/callback?${query.toString()}`);
    const user = res.user ?? decodeToken(res.access_token);
    syncTeamScopeIdentity(user);
    useAuth.setState({
      token: res.access_token,
      user,
      status: "authed",
      error: null,
      busy: false,
    });
  } catch (e) {
    syncTeamScopeIdentity(null);
    const detail = apiErrDetail(e);
    useAuth.setState({
      ...SIGNED_OUT,
      error: `Single sign-on failed. Try again or use your username and password.${detail ? ` ${detail}` : ""}`,
      busy: false,
    });
  }
}
