// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  IcuHubAccountError,
  captureIcuHubIdentity,
} from "../api/icuhub";
import type {
  IcuHubAuthenticationRequired,
  IcuHubConsentRequired,
  IcuHubIdentity,
  IcuHubLoginForm,
} from "../api/icuhub";
import { configureApi } from "../api/client";
import IcuHubAccountFlow, { consumeIcuHubEmailCapability } from "./IcuHubAccountFlow";
import type { IcuHubEmailCapability } from "./IcuHubAccountFlow";

const api = vi.hoisted(() => ({
  getAuthorization: vi.fn(),
  loginForm: vi.fn(),
  signIn: vi.fn(),
  signUp: vi.fn(),
  resend: vi.fn(),
  recover: vi.fn(),
  verify: vi.fn(),
  confirmRecovery: vi.fn(),
  submitConsent: vi.fn(),
}));

vi.mock("../api/icuhub", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getIcuHubAuthorization: api.getAuthorization,
  fetchIcuHubLoginForm: api.loginForm,
  signInIcuHub: api.signIn,
  signUpIcuHub: api.signUp,
  resendIcuHubVerification: api.resend,
  requestIcuHubRecovery: api.recover,
  verifyIcuHubEmail: api.verify,
  confirmIcuHubRecovery: api.confirmRecovery,
  submitIcuHubConsent: api.submitConsent,
}));

const requestId = "6c826780-3f0d-4420-b3cf-46f275f62b15";
const authorizationUrl = "https://icuhub.example.test/oauth/authorize?response_type=code&state=opaque-state";
const callbackUrl = `${window.location.origin}/me/integrations/icuhub/callback?code=opaque-code&state=opaque-state`;

const authenticationRequired: IcuHubAuthenticationRequired = {
  status: "authentication_required",
  requestId,
  expiresAt: "2026-12-15T12:00:00Z",
  capabilities: {
    localAuth: true,
    signup: true,
    recovery: true,
    emailDelivery: true,
    enterpriseSsoUrl: null,
  },
};

const loginForm: IcuHubLoginForm = {
  status: "form",
  requestId,
  formCsrf: "form-csrf-capability",
  capabilities: authenticationRequired.capabilities,
};

const consentRequired: IcuHubConsentRequired = {
  status: "consent_required",
  requestId,
  clientName: "AILA",
  userName: "Local Person",
  scopes: ["offline_access", "connections:read", "connections:manage", "operations:execute"],
  authorizationMode: "full",
  connections: [
    {
      connectionId: "connection-1",
      kind: "jira",
      slug: "production",
      displayName: "Jira production",
      status: "active",
    },
    {
      connectionId: "connection-2",
      kind: "gitlab",
      slug: "development",
      displayName: "GitLab development",
      status: "active",
    },
  ],
  consentToken: "consent-capability",
  csrfToken: "consent-csrf-capability",
  expiresAt: "2026-12-15T12:00:00Z",
};

let identity: IcuHubIdentity;

function renderFlow(capability: IcuHubEmailCapability | null = null) {
  const onNavigate = vi.fn();
  const onClose = vi.fn();
  const view = render(
    <IcuHubAccountFlow
      authorizationUrl={authorizationUrl}
      identity={identity}
      capability={capability}
      onClose={onClose}
      onNavigate={onNavigate}
    />,
  );
  return { onNavigate, onClose, ...view };
}

async function renderSignin() {
  const flow = renderFlow();
  expect(await screen.findByRole("heading", { name: "Sign in to authorize the connection" })).toBeTruthy();
  return flow;
}

beforeEach(() => {
  for (const mock of Object.values(api)) mock.mockReset();
  configureApi({ getToken: () => "aila-session", renewSession: async () => null });
  identity = captureIcuHubIdentity("user-1", null);
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/");
  api.getAuthorization.mockImplementation(async (_url: string, _options: unknown, continuation?: string) => (
    continuation ? consentRequired : authenticationRequired
  ));
  api.loginForm.mockResolvedValue(loginForm);
  api.signIn.mockResolvedValue({ status: "authenticated", requestId });
  api.signUp.mockResolvedValue({ status: "verification_required", requestId });
  api.resend.mockResolvedValue({ status: "verification_required", requestId });
  api.recover.mockResolvedValue({ status: "recovery_sent", requestId });
  api.verify.mockResolvedValue({ status: "authenticated", requestId });
  api.confirmRecovery.mockResolvedValue({ status: "recovered", requestId });
  api.submitConsent.mockResolvedValue({ status: "approved", redirectUri: callbackUrl });
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("AILA-rendered ICUHUB account flow", () => {
  it("signs in locally and continues to consent without external navigation", async () => {
    const { onNavigate } = await renderSignin();
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "person@example.test" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "account-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe("");
    expect(await screen.findByRole("heading", { name: "Authorize ICUHUB connections" })).toBeTruthy();
    expect(api.signIn).toHaveBeenCalledWith(authorizationUrl, {
      requestId,
      email: "person@example.test",
      password: "account-password",
      formCsrf: "form-csrf-capability",
    }, expect.objectContaining({ identity }));
    expect(api.getAuthorization).toHaveBeenLastCalledWith(
      authorizationUrl,
      expect.objectContaining({ identity }),
      requestId,
    );
    expect(onNavigate).not.toHaveBeenCalled();
    expect(screen.queryByText("form-csrf-capability")).toBeNull();
    expect(screen.queryByText("consent-capability")).toBeNull();
    expect(screen.queryByText("consent-csrf-capability")).toBeNull();
  });

  it("creates an account and resends verification inside AILA", async () => {
    const { onNavigate } = await renderSignin();
    fireEvent.click(screen.getByRole("button", { name: "Create an ICUHUB account" }));
    expect(screen.getByText("Password policy: use 15–512 characters.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "person@example.test" } });
    fireEvent.change(screen.getByLabelText("Display name"), { target: { value: "Local Person" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "signup-password-15" } });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));

    expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe("");
    expect(await screen.findByRole("heading", { name: "Check your email" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("verification steps");
    expect(api.signUp).toHaveBeenCalledWith(authorizationUrl, {
      requestId,
      email: "person@example.test",
      displayName: "Local Person",
      password: "signup-password-15",
      formCsrf: "form-csrf-capability",
    }, expect.anything());

    fireEvent.click(screen.getByRole("button", { name: "Resend verification email" }));
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "person@example.test" } });
    fireEvent.click(screen.getByRole("button", { name: "Send verification email" }));
    await waitFor(() => expect(api.resend).toHaveBeenCalledOnce());
    expect(await screen.findByRole("status")).toHaveProperty("textContent", "If the request is permitted, an email with verification steps has been sent.");
    expect(onNavigate).not.toHaveBeenCalled();
    expect(document.documentElement.innerHTML).not.toContain("signup-password-15");
    expect(document.documentElement.innerHTML).not.toContain("form-csrf-capability");
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it("creates a usable account without claiming email delivery when SMTP is absent", async () => {
    api.loginForm.mockResolvedValue({
      ...loginForm,
      capabilities: { ...loginForm.capabilities, emailDelivery: false, recovery: false },
    });
    api.signUp.mockResolvedValue({ status: "account_created", requestId });
    await renderSignin();
    expect(screen.queryByRole("button", { name: "Resend verification email" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Create an ICUHUB account" }));
    expect(screen.getByText("Password policy: use 15–512 characters.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "person@example.test" } });
    fireEvent.change(screen.getByLabelText("Display name"), { target: { value: "Local Person" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "signup-password-15" } });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));

    expect(await screen.findByRole("status")).toHaveProperty("textContent", "Account created. Sign in to continue.");
    expect(screen.getByRole("heading", { name: "Sign in to authorize the connection" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Resend verification email" })).toBeNull();
    expect(screen.queryByText(/verification steps has been sent/)).toBeNull();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
  });

  it("requests recovery and renders password reset from the cleared fragment capability", async () => {
    const { onNavigate } = await renderSignin();
    fireEvent.click(screen.getByRole("button", { name: "Recover password" }));
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "person@example.test" } });
    fireEvent.click(screen.getByRole("button", { name: "Send recovery email" }));
    expect(await screen.findByRole("status")).toHaveProperty("textContent", "If the request is permitted, an email with recovery steps has been sent.");
    expect(api.recover).toHaveBeenCalledWith(authorizationUrl, {
      requestId,
      email: "person@example.test",
      formCsrf: "form-csrf-capability",
    }, expect.anything());
    cleanup();

    window.history.replaceState(
      null,
      "",
      `/?settings=icuhub&icuhub_auth=recover#token=recovery-capability&request_id=${requestId}`,
    );
    const capability = consumeIcuHubEmailCapability();
    expect(capability).toEqual({ kind: "recover", token: "recovery-capability", requestId });
    expect(window.location.search).toBe("");
    expect(window.location.hash).toBe("");
    renderFlow(capability);
    expect(screen.getByText("Password policy: use 15–512 characters.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "replacement-password-15" } });
    fireEvent.change(screen.getByLabelText("Confirm new password"), { target: { value: "replacement-password-15" } });
    fireEvent.click(screen.getByRole("button", { name: "Set new password" }));

    expect((screen.getByLabelText("New password") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("Confirm new password") as HTMLInputElement).value).toBe("");
    expect(await screen.findByRole("heading", { name: "Sign in to authorize the connection" })).toBeTruthy();
    expect(screen.getByText("Password updated. Sign in to continue.")).toBeTruthy();
    expect(api.confirmRecovery).toHaveBeenCalledWith(authorizationUrl, {
      requestId,
      token: "recovery-capability",
      password: "replacement-password-15",
    }, expect.anything());
    expect(onNavigate).not.toHaveBeenCalled();
    expect(document.documentElement.innerHTML).not.toContain("replacement-password-15");
    expect(document.documentElement.innerHTML).not.toContain("recovery-capability");
  });

  it("verifies email, approves only selected connections, and navigates only to the AILA callback", async () => {
    window.history.replaceState(
      null,
      "",
      `/?settings=icuhub&icuhub_auth=verify#token=email-capability&request_id=${requestId}`,
    );
    const capability = consumeIcuHubEmailCapability();
    const { onNavigate } = renderFlow(capability);
    expect(window.location.search).toBe("");
    expect(window.location.hash).toBe("");

    fireEvent.click(await screen.findByRole("button", { name: "Verify email" }));
    expect(await screen.findByRole("heading", { name: "Authorize ICUHUB connections" })).toBeTruthy();
    expect(screen.getByText("Requested permissions")).toBeTruthy();
    expect(screen.getByText("Keep this authorization active while you are away.")).toBeTruthy();
    expect(screen.getByText("View the personal connections you select below.")).toBeTruthy();
    expect(screen.getByText("Run operations through the personal connections you select below.")).toBeTruthy();
    expect(screen.getByText("15 Dec 2026, 12:00:00 UTC")).toBeTruthy();
    expect(screen.getByText("Advanced authorization details")).toBeTruthy();
    expect(api.verify).toHaveBeenCalledWith(authorizationUrl, {
      requestId,
      token: "email-capability",
    }, expect.anything());
    expect(onNavigate).not.toHaveBeenCalled();

    const approve = screen.getByRole("button", { name: "Approve authorization" }) as HTMLButtonElement;
    expect(approve.disabled).toBe(false);
    expect(screen.getByRole("checkbox", { name: /Jira production/ }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("checkbox", { name: /GitLab development/ }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("checkbox", { name: /Jira production/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /GitLab development/ }));
    expect(approve.disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: /GitLab development/ }));
    expect(approve.disabled).toBe(false);
    fireEvent.click(approve);
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith(callbackUrl));
    expect(onNavigate).toHaveBeenCalledOnce();
    expect(api.submitConsent).toHaveBeenCalledWith(authorizationUrl, {
      requestId,
      consentToken: "consent-capability",
      csrfToken: "consent-csrf-capability",
      decision: "approve",
      connectionIds: ["connection-2"],
    }, expect.anything());
    expect(document.documentElement.innerHTML).not.toContain("email-capability");
    expect(document.documentElement.innerHTML).not.toContain("consent-capability");
    expect(document.documentElement.innerHTML).not.toContain("consent-csrf-capability");
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it("preserves a null consent CSRF token when denying authorization", async () => {
    api.getAuthorization.mockResolvedValue({ ...consentRequired, csrfToken: null });
    api.submitConsent.mockResolvedValue({ status: "denied", redirectUri: callbackUrl });
    const { onNavigate } = renderFlow();
    expect(await screen.findByRole("heading", { name: "Authorize ICUHUB connections" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Deny authorization" }));

    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith(callbackUrl));
    expect(api.submitConsent).toHaveBeenCalledWith(authorizationUrl, expect.objectContaining({
      csrfToken: null,
      decision: "deny",
      connectionIds: [],
    }), expect.anything());
  });

  it("preselects every active full connection and submits exactly that initial grant", async () => {
    api.getAuthorization.mockResolvedValue(consentRequired);
    const { onNavigate } = renderFlow();
    expect(await screen.findByRole("heading", { name: "Authorize ICUHUB connections" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Approve authorization" }));

    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith(callbackUrl));
    expect(api.submitConsent).toHaveBeenCalledWith(authorizationUrl, expect.objectContaining({
      decision: "approve",
      connectionIds: ["connection-1", "connection-2"],
    }), expect.anything());
  });

  it("approves an empty full grant so a first connection can be created", async () => {
    api.getAuthorization.mockResolvedValue({ ...consentRequired, connections: [] });
    const { onNavigate } = renderFlow();

    expect(await screen.findByRole("heading", { name: "Authorize ICUHUB connections" })).toBeTruthy();
    expect(screen.getByText(/grants no existing connection access and enables first-connection creation/)).toBeTruthy();
    const approve = screen.getByRole("button", { name: "Approve authorization" }) as HTMLButtonElement;
    expect(approve.disabled).toBe(false);
    fireEvent.click(approve);

    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith(callbackUrl));
    expect(api.submitConsent).toHaveBeenCalledWith(authorizationUrl, expect.objectContaining({
      decision: "approve",
      connectionIds: [],
    }), expect.anything());
  });

  it("shows bootstrap connections informationally and always approves with no connection IDs", async () => {
    api.getAuthorization.mockResolvedValue({
      ...consentRequired,
      authorizationMode: "bootstrap" as const,
    });
    const { onNavigate } = renderFlow();
    expect(await screen.findByRole("heading", { name: "Authorize ICUHUB connections" })).toBeTruthy();
    expect(screen.getByText("Jira production · active")).toBeTruthy();
    expect(screen.getByText("GitLab development · active")).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByText(/authorize connections later through full authorization/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Approve authorization" }));
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith(callbackUrl));
    expect(api.submitConsent).toHaveBeenCalledOnce();
    expect(api.submitConsent).toHaveBeenCalledWith(authorizationUrl, expect.objectContaining({
      decision: "approve",
      connectionIds: [],
    }), expect.anything());
    expect(onNavigate).toHaveBeenCalledWith(callbackUrl);
  });

  it("rejects a non-AILA consent callback without navigating", async () => {
    api.getAuthorization.mockResolvedValue(consentRequired);
    api.submitConsent.mockResolvedValue({
      status: "approved",
      redirectUri: "https://attacker.example.test/me/integrations/icuhub/callback?code=stolen",
    });
    const { onNavigate } = renderFlow();
    expect(await screen.findByRole("heading", { name: "Authorize ICUHUB connections" })).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: /Jira production/ }));
    fireEvent.click(screen.getByRole("button", { name: "Approve authorization" }));

    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "ICUHUB returned an invalid AILA callback. The authorization result was not accepted.",
    );
    expect(onNavigate).not.toHaveBeenCalled();
    expect(screen.queryByText(/Returning to AILA/)).toBeNull();
  });

  it("keeps wrong sign-in responses safe and does not navigate", async () => {
    api.signIn.mockRejectedValue(new IcuHubAccountError("credentials", 401));
    const { onNavigate } = await renderSignin();
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "person@example.test" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "wrong-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Invalid email or password.");
    expect(screen.getByRole("heading", { name: "Sign in to authorize the connection" })).toBeTruthy();
    expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe("");
    expect(onNavigate).not.toHaveBeenCalled();
    expect(document.documentElement.innerHTML).not.toContain("wrong-password");
  });

  it("navigates to enterprise SSO only after explicit selection", async () => {
    api.loginForm.mockResolvedValue({
      ...loginForm,
      capabilities: {
        ...loginForm.capabilities,
        enterpriseSsoUrl: "https://icuhub.example.test/auth/oidc/start?request_id=opaque-request",
      },
    });
    const { onNavigate } = await renderSignin();
    expect(onNavigate).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create an ICUHUB account" })).toBeTruthy();
    expect(screen.getByLabelText("Email")).toBeTruthy();
    expect(screen.getByLabelText("Password")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Continue with enterprise single sign-on" }));
    expect(onNavigate).toHaveBeenCalledWith(
      "https://icuhub.example.test/auth/oidc/start?request_id=opaque-request",
    );
    expect(onNavigate).toHaveBeenCalledOnce();
  });
});
