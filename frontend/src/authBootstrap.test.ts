import { beforeEach, describe, expect, it, vi } from "vitest";

import { AUTH_LOGOUT_UNCONFIRMED_STORAGE_KEY, useAuth } from "./api/auth";
import {
  sanitizeOidcCallbackSearch,
  startAuthentication,
  UNCONFIRMED_SERVER_SIGNOUT_MESSAGE,
} from "./authBootstrap";

function authenticationTasks() {
  return {
    completeOidcSignIn: vi.fn(async () => {}),
    restoreSession: vi.fn(async () => null),
  };
}

describe("authentication bootstrap", () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState(null, "", "/");
    useAuth.setState({
      token: null,
      user: null,
      status: "restoring",
      reason: null,
      logoutStatus: null,
      error: null,
      busy: false,
    });
  });

  it("drops provider diagnostics and unknown error codes from OIDC callbacks", () => {
    const sanitized = sanitizeOidcCallbackSearch(
      "?error=crafted&error_description=%3Cb%3Einternal%20details%3C%2Fb%3E&state=safe-state",
    );

    const params = new URLSearchParams(sanitized);

    expect(params.get("error")).toBe("invalid_request");
    expect(params.get("error_description")).toBeNull();
    expect(params.get("state")).toBe("safe-state");
    expect(sanitized).not.toContain("internal");
  });

  it("preserves a known OIDC error while removing its raw description", () => {
    const params = new URLSearchParams(sanitizeOidcCallbackSearch(
      "?error=access_denied&error_description=User%20cancelled",
    ));

    expect(params.get("error")).toBe("access_denied");
    expect(params.get("error_description")).toBeNull();
  });

  it("sanitizes the callback before completing OIDC sign-in", () => {
    const tasks = authenticationTasks();
    window.history.replaceState(null, "", "/auth/callback?error=crafted&error_description=secret");

    startAuthentication(tasks);

    expect(tasks.completeOidcSignIn).toHaveBeenCalledExactlyOnceWith("?error=invalid_request");
    expect(tasks.restoreSession).not.toHaveBeenCalled();
  });

  it("does not restore a refresh session after unconfirmed explicit logout", () => {
    const tasks = authenticationTasks();
    localStorage.setItem(AUTH_LOGOUT_UNCONFIRMED_STORAGE_KEY, "1");

    startAuthentication(tasks);

    expect(tasks.restoreSession).not.toHaveBeenCalled();
    expect(useAuth.getState()).toMatchObject({
      token: null,
      user: null,
      status: "anon",
      reason: "logout_unconfirmed",
      logoutStatus: "unconfirmed",
      error: UNCONFIRMED_SERVER_SIGNOUT_MESSAGE,
      busy: false,
    });
  });

  it("restores normally when no unconfirmed logout marker exists", () => {
    const tasks = authenticationTasks();

    startAuthentication(tasks);

    expect(tasks.restoreSession).toHaveBeenCalledOnce();
  });
});
