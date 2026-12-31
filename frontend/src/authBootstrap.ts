import {
  AUTH_LOGOUT_UNCONFIRMED_STORAGE_KEY,
  OIDC_CALLBACK_PATH,
  completeOidcSignIn,
  restoreSession,
  useAuth,
} from "./api/auth";

const defaultAuthenticationTasks = { completeOidcSignIn, restoreSession };

interface AuthenticationTasks {
  completeOidcSignIn: (search: string) => Promise<void>;
  restoreSession: () => Promise<string | null>;
}

const KNOWN_OIDC_ERRORS = {
  access_denied: true,
  login_required: true,
  interaction_required: true,
  consent_required: true,
  invalid_request: true,
  unauthorized_client: true,
  unsupported_response_type: true,
  invalid_scope: true,
  server_error: true,
  temporarily_unavailable: true,
};

export const UNCONFIRMED_SERVER_SIGNOUT_MESSAGE =
  "This tab is locked, but server sign-out could not be confirmed. Retry server sign-out or close the browser.";

/** Keep provider diagnostics and untrusted callback codes out of trusted UI. */
export function sanitizeOidcCallbackSearch(search: string): string {
  const params = new URLSearchParams(search);
  params.delete("error_description");

  const error = params.get("error");

  if (error && !Object.hasOwn(KNOWN_OIDC_ERRORS, error)) params.set("error", "invalid_request");

  const serialized = params.toString();

  return serialized ? `?${serialized}` : "";
}

function hasUnconfirmedServerSignout(): boolean {
  try {
    return localStorage.getItem(AUTH_LOGOUT_UNCONFIRMED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

/** Complete authentication startup without silently restoring after a failed
 * explicit server-side sign-out. The marker contains no credential material. */
export function startAuthentication(tasks: AuthenticationTasks = defaultAuthenticationTasks): void {
  if (window.location.pathname === OIDC_CALLBACK_PATH) {
    void tasks.completeOidcSignIn(sanitizeOidcCallbackSearch(window.location.search));

    return;
  }

  if (hasUnconfirmedServerSignout()) {
    useAuth.setState({
      token: null,
      user: null,
      status: "anon",
      reason: "logout_unconfirmed",
      logoutStatus: "unconfirmed",
      error: UNCONFIRMED_SERVER_SIGNOUT_MESSAGE,
      busy: false,
    });

    return;
  }

  void tasks.restoreSession();
}
