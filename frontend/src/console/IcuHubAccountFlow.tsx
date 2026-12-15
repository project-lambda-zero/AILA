import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";

import {
  IcuHubAccountError,
  confirmIcuHubRecovery,
  fetchIcuHubLoginForm,
  getIcuHubAuthorization,
  isIcuHubIdentityCurrent,
  requestIcuHubRecovery,
  resendIcuHubVerification,
  signInIcuHub,
  signUpIcuHub,
  submitIcuHubConsent,
  validateIcuHubCallback,
  verifyIcuHubEmail,
} from "../api/icuhub";
import type {
  IcuHubAccountCapabilities,
  IcuHubAccountStatus,
  IcuHubConsentRequired,
  IcuHubIdentity,
} from "../api/icuhub";
import "./IcuHubAccountFlow.css";

export interface IcuHubEmailCapability {
  kind: "verify" | "recover";
  token: string;
  requestId: string;
}

/** Consume the one-time email capability before any account request is made. */
export function consumeIcuHubEmailCapability(): IcuHubEmailCapability | null {
  const params = new URLSearchParams(window.location.search);
  const kind = params.get("icuhub_auth");
  if (kind !== "verify" && kind !== "recover") return null;
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  const capability: IcuHubEmailCapability = {
    kind,
    token: fragment.get("token") ?? "",
    requestId: fragment.get("request_id") ?? "",
  };
  params.delete("settings");
  params.delete("icuhub_auth");
  fragment.delete("token");
  fragment.delete("request_id");
  const query = params.toString();
  const remainingFragment = fragment.toString();
  window.history.replaceState(
    null,
    "",
    `${window.location.pathname}${query ? `?${query}` : ""}${remainingFragment ? `#${remainingFragment}` : ""}`,
  );
  return capability;
}

type FormViewName = "signin" | "signup" | "resend" | "recover" | "verificationRequired" | "recoverySent";

type FormView = {
  name: FormViewName;
  requestId: string;
  formCsrf: string;
  capabilities: IcuHubAccountCapabilities;
  notice: string;
};

type View =
  | { name: "loading" }
  | FormView
  | { name: "verify"; requestId: string; token: string }
  | { name: "reset"; requestId: string; token: string }
  | { name: "consent"; consent: IcuHubConsentRequired }
  | { name: "complete"; decision: "approved" | "denied" };

interface FlowOperation {
  signal: AbortSignal;
  isCurrent: () => boolean;
}

export interface IcuHubAccountFlowProps {
  authorizationUrl: string;
  identity: IcuHubIdentity;
  capability?: IcuHubEmailCapability | null;
  onClose: () => void;
  onNavigate: (url: string) => void;
}

function flowError(cause: unknown): string {
  if (cause instanceof IcuHubAccountError) return cause.message;
  return "The ICUHUB account authorization failed. No success was confirmed.";
}

function formValue(data: FormData, name: string): string {
  const value = data.get(name);
  return typeof value === "string" ? value : "";
}

export default function IcuHubAccountFlow({
  authorizationUrl,
  identity,
  capability = null,
  onClose,
  onNavigate,
}: IcuHubAccountFlowProps) {
  const [view, setView] = useState<View>(() => {
    if (capability?.kind === "verify") {
      return { name: "verify", requestId: capability.requestId, token: capability.token };
    }
    if (capability?.kind === "recover") {
      return { name: "reset", requestId: capability.requestId, token: capability.token };
    }
    return { name: "loading" };
  });
  const [selectedConnectionIds, setSelectedConnectionIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const mounted = useRef(false);
  const busyRef = useRef(false);
  const pending = useRef<AbortController | null>(null);
  const passwordInput = useRef<HTMLInputElement>(null);
  const confirmationInput = useRef<HTMLInputElement>(null);

  function clearPasswords(form?: HTMLFormElement | null) {
    if (form) {
      for (const input of form.querySelectorAll<HTMLInputElement>('input[type="password"]')) input.value = "";
    }
    if (passwordInput.current) passwordInput.current.value = "";
    if (confirmationInput.current) confirmationInput.current.value = "";
  }

  async function perform(action: (operation: FlowOperation) => Promise<void>): Promise<void> {
    if (busyRef.current || !mounted.current || !isIcuHubIdentityCurrent(identity)) return;
    const controller = new AbortController();
    pending.current = controller;
    busyRef.current = true;
    setBusy(true);
    setError("");
    const operation: FlowOperation = {
      signal: controller.signal,
      isCurrent: () => (
        mounted.current
        && pending.current === controller
        && !controller.signal.aborted
        && isIcuHubIdentityCurrent(identity)
      ),
    };
    try {
      await action(operation);
    } catch (cause) {
      if (operation.isCurrent()) setError(flowError(cause));
    } finally {
      clearPasswords();
      if (pending.current === controller) {
        pending.current = null;
        busyRef.current = false;
        if (mounted.current) setBusy(false);
      }
    }
  }

  function updateView(next: View, operation?: FlowOperation): void {
    if (operation ? operation.isCurrent() : mounted.current && isIcuHubIdentityCurrent(identity)) setView(next);
  }

  function showConsent(consent: IcuHubConsentRequired, operation: FlowOperation): void {
    if (!operation.isCurrent()) return;
    setSelectedConnectionIds([]);
    setView({ name: "consent", consent });
  }

  async function loadConsent(requestId: string, operation: FlowOperation): Promise<void> {
    const response = await getIcuHubAuthorization(
      authorizationUrl,
      { identity, signal: operation.signal },
      requestId,
    );
    if (!operation.isCurrent()) return;
    if (response.requestId !== requestId) throw new Error("ICUHUB authorization request mismatch");
    if (response.status === "consent_required") {
      showConsent(response, operation);
    } else {
      await loadForm("signin", requestId, operation, "Sign in to continue.");
    }
  }

  async function loadForm(
    name: FormViewName,
    requestId: string,
    operation: FlowOperation,
    notice = "",
  ): Promise<void> {
    const form = await fetchIcuHubLoginForm(authorizationUrl, requestId, {
      identity,
      signal: operation.signal,
    });
    if (!operation.isCurrent()) return;
    if (form.requestId !== requestId) throw new Error("ICUHUB login form request mismatch");
    const permittedName = (["signup", "resend"].includes(name) && !form.capabilities.signup)
      || (name === "recover" && !form.capabilities.recovery)
      ? "signin"
      : name;
    updateView({
      name: permittedName,
      requestId,
      formCsrf: form.formCsrf,
      capabilities: form.capabilities,
      notice,
    }, operation);
  }

  async function initialize(operation: FlowOperation): Promise<void> {
    const response = await getIcuHubAuthorization(authorizationUrl, { identity, signal: operation.signal });
    if (!operation.isCurrent()) return;
    if (response.status === "consent_required") {
      showConsent(response, operation);
    } else {
      await loadForm("signin", response.requestId, operation);
    }
  }

  useEffect(() => {
    mounted.current = true;
    busyRef.current = false;
    pending.current = null;
    setBusy(false);
    if (!capability) void perform(initialize);
    return () => {
      mounted.current = false;
      pending.current?.abort();
      pending.current = null;
      busyRef.current = false;
      clearPasswords();
    };
  }, []);

  function switchForm(form: FormView, name: FormViewName): void {
    clearPasswords();
    setError("");
    setView({ ...form, name, notice: "" });
  }

  function submitSignin(event: FormEvent<HTMLFormElement>, form: FormView): void {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const email = formValue(data, "email");
    const password = formValue(data, "password");
    clearPasswords(event.currentTarget);
    void perform(async (operation) => {
      const result = await signInIcuHub(authorizationUrl, {
        requestId: form.requestId,
        email,
        password,
        formCsrf: form.formCsrf,
      }, { identity, signal: operation.signal });
      if (!operation.isCurrent()) return;
      if (result.requestId !== form.requestId) throw new Error("ICUHUB sign-in request mismatch");
      await loadConsent(result.requestId, operation);
    });
  }

  function submitSignup(event: FormEvent<HTMLFormElement>, form: FormView): void {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const email = formValue(data, "email");
    const displayName = formValue(data, "display_name");
    const password = formValue(data, "password");
    clearPasswords(event.currentTarget);
    void perform(async (operation) => {
      const result = await signUpIcuHub(authorizationUrl, {
        requestId: form.requestId,
        email,
        displayName,
        password,
        formCsrf: form.formCsrf,
      }, { identity, signal: operation.signal });
      if (!operation.isCurrent()) return;
      if (result.requestId !== form.requestId) throw new Error("ICUHUB signup request mismatch");
      updateView({ ...form, name: "verificationRequired", notice: "" }, operation);
    });
  }

  function submitEmailRequest(
    event: FormEvent<HTMLFormElement>,
    form: FormView,
    kind: "resend" | "recover",
  ): void {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const email = formValue(data, "email");
    void perform(async (operation) => {
      const request = kind === "resend" ? resendIcuHubVerification : requestIcuHubRecovery;
      const result = await request(authorizationUrl, {
        requestId: form.requestId,
        email,
        formCsrf: form.formCsrf,
      }, { identity, signal: operation.signal });
      if (!operation.isCurrent()) return;
      if (result.requestId !== form.requestId) throw new Error("ICUHUB email request mismatch");
      updateView({
        ...form,
        name: kind === "resend" ? "verificationRequired" : "recoverySent",
        notice: "",
      }, operation);
    });
  }

  function continueAfterEmailCapability(
    result: IcuHubAccountStatus,
    operation: FlowOperation,
  ): Promise<void> {
    if (result.status === "authenticated") return loadConsent(result.requestId, operation);
    return loadForm(
      "signin",
      result.requestId,
      operation,
      result.status === "verified"
        ? "Email verified. Sign in to continue."
        : "Password updated. Sign in to continue.",
    );
  }

  function submitVerification(current: Extract<View, { name: "verify" }>): void {
    void perform(async (operation) => {
      const result = await verifyIcuHubEmail(authorizationUrl, {
        requestId: current.requestId,
        token: current.token,
      }, { identity, signal: operation.signal });
      if (!operation.isCurrent()) return;
      if (result.requestId !== current.requestId) throw new Error("ICUHUB verification request mismatch");
      await continueAfterEmailCapability(result, operation);
    });
  }

  function submitReset(event: FormEvent<HTMLFormElement>, current: Extract<View, { name: "reset" }>): void {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const password = formValue(data, "password");
    const confirmation = formValue(data, "password_confirmation");
    clearPasswords(event.currentTarget);
    if (password !== confirmation) {
      setError("The new passwords do not match.");
      return;
    }
    void perform(async (operation) => {
      const result = await confirmIcuHubRecovery(authorizationUrl, {
        requestId: current.requestId,
        token: current.token,
        password,
      }, { identity, signal: operation.signal });
      if (!operation.isCurrent()) return;
      if (result.requestId !== current.requestId) throw new Error("ICUHUB recovery request mismatch");
      await continueAfterEmailCapability(result, operation);
    });
  }

  function decide(current: Extract<View, { name: "consent" }>, decision: "approve" | "deny"): void {
    const consent = current.consent;
    const connectionIds = decision === "approve" && consent.authorizationMode === "full"
      ? [...selectedConnectionIds]
      : [];
    void perform(async (operation) => {
      const result = await submitIcuHubConsent(authorizationUrl, {
        requestId: consent.requestId,
        consentToken: consent.consentToken,
        csrfToken: consent.csrfToken,
        decision,
        connectionIds,
      }, { identity, signal: operation.signal });
      if (!operation.isCurrent()) return;
      const redirectUri = validateIcuHubCallback(result.redirectUri);
      updateView({ name: "complete", decision: result.status }, operation);
      onNavigate(redirectUri);
    });
  }

  function formLinks(form: FormView, current: FormViewName) {
    return (
      <div className="icuhub-account-flow__links">
        {current !== "signin" ? (
          <button type="button" disabled={busy} onClick={() => switchForm(form, "signin")}>Back to sign in</button>
        ) : null}
        {form.capabilities.signup && current === "signin" ? (
          <button type="button" disabled={busy} onClick={() => switchForm(form, "signup")}>Create an ICUHUB account</button>
        ) : null}
        {form.capabilities.signup && ["signin", "verificationRequired"].includes(current) ? (
          <button type="button" disabled={busy} onClick={() => switchForm(form, "resend")}>Resend verification email</button>
        ) : null}
        {form.capabilities.recovery && current === "signin" ? (
          <button type="button" disabled={busy} onClick={() => switchForm(form, "recover")}>Recover password</button>
        ) : null}
        {form.capabilities.enterpriseSsoUrl && current === "signin" ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              const url = form.capabilities.enterpriseSsoUrl;
              if (url) onNavigate(url);
            }}
          >
            Continue with enterprise single sign-on
          </button>
        ) : null}
      </div>
    );
  }

  const heading = view.name === "signin"
    ? "Sign in to authorize the connection"
    : view.name === "signup"
      ? "Create your ICUHUB account"
      : view.name === "resend"
        ? "Resend verification email"
        : view.name === "recover"
          ? "Request a password recovery link"
          : view.name === "verificationRequired"
            ? "Check your email"
            : view.name === "recoverySent"
              ? "Check your email"
              : view.name === "verify"
                ? "Verify your email"
                : view.name === "reset"
                  ? "Choose a new password"
                  : view.name === "consent"
                    ? "Authorize ICUHUB connections"
                    : "ICUHUB account authorization";

  return (
    <section className="icuhub-account-flow" aria-label="ICUHUB account authorization">
      <div className="icuhub-account-flow__header">
        <h3>{heading}</h3>
        <button type="button" onClick={onClose} aria-label="Close ICUHUB authorization">Close</button>
      </div>
      {error ? <p role="alert">{error}</p> : null}
      {view.name === "loading" ? (
        <>
          <p role="status">Loading ICUHUB account authorization…</p>
          {error && !capability ? (
            <button type="button" disabled={busy} onClick={() => void perform(initialize)}>Try again</button>
          ) : null}
        </>
      ) : null}

      {view.name === "signin" ? (
        <>
          {view.notice ? <p role="status">{view.notice}</p> : null}
          {view.capabilities.localAuth ? (
            <form className="icuhub-account-flow__form" onSubmit={(event) => submitSignin(event, view)}>
              <div className="icuhub-field">
                <label htmlFor="icuhub-signin-email">Email</label>
                <input id="icuhub-signin-email" name="email" type="email" autoComplete="username" required />
              </div>
              <div className="icuhub-field">
                <label htmlFor="icuhub-signin-password">Password</label>
                <input
                  ref={passwordInput}
                  id="icuhub-signin-password"
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  maxLength={512}
                  required
                />
              </div>
              <button type="submit" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
            </form>
          ) : (
            <p>Local ICUHUB sign-in is disabled for this deployment.</p>
          )}
          {formLinks(view, "signin")}
        </>
      ) : null}

      {view.name === "signup" ? (
        <>
          <form className="icuhub-account-flow__form" onSubmit={(event) => submitSignup(event, view)}>
            <div className="icuhub-field">
              <label htmlFor="icuhub-signup-email">Email</label>
              <input id="icuhub-signup-email" name="email" type="email" autoComplete="email" required />
            </div>
            <div className="icuhub-field">
              <label htmlFor="icuhub-signup-name">Display name</label>
              <input id="icuhub-signup-name" name="display_name" type="text" autoComplete="name" required />
            </div>
            <div className="icuhub-field">
              <label htmlFor="icuhub-signup-password">Password</label>
              <input
                ref={passwordInput}
                id="icuhub-signup-password"
                name="password"
                type="password"
                autoComplete="new-password"
                minLength={15}
                maxLength={512}
                required
              />
            </div>
            <button type="submit" disabled={busy}>{busy ? "Creating account…" : "Create account"}</button>
          </form>
          {formLinks(view, "signup")}
        </>
      ) : null}

      {view.name === "resend" || view.name === "recover" ? (
        <>
          <form
            className="icuhub-account-flow__form"
            onSubmit={(event) => submitEmailRequest(event, view, view.name === "resend" ? "resend" : "recover")}
          >
            <div className="icuhub-field">
              <label htmlFor={`icuhub-${view.name}-email`}>Email</label>
              <input id={`icuhub-${view.name}-email`} name="email" type="email" autoComplete="email" required />
            </div>
            <button type="submit" disabled={busy}>
              {view.name === "resend" ? "Send verification email" : "Send recovery email"}
            </button>
          </form>
          {formLinks(view, view.name)}
        </>
      ) : null}

      {view.name === "verificationRequired" ? (
        <>
          <p role="status">If the request is permitted, an email with verification steps has been sent.</p>
          {formLinks(view, "verificationRequired")}
        </>
      ) : null}

      {view.name === "recoverySent" ? (
        <>
          <p role="status">If the request is permitted, an email with recovery steps has been sent.</p>
          {formLinks(view, "recoverySent")}
        </>
      ) : null}

      {view.name === "verify" ? (
        <>
          <p>Use the emailed capability once to verify this ICUHUB account.</p>
          <div className="icuhub-account-flow__actions">
            <button type="button" disabled={busy} onClick={() => submitVerification(view)}>
              {busy ? "Verifying…" : "Verify email"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void perform((operation) => loadForm("signin", view.requestId, operation))}
            >
              Back to sign in
            </button>
          </div>
        </>
      ) : null}

      {view.name === "reset" ? (
        <>
          <form className="icuhub-account-flow__form" onSubmit={(event) => submitReset(event, view)}>
            <div className="icuhub-field">
              <label htmlFor="icuhub-reset-password">New password</label>
              <input
                ref={passwordInput}
                id="icuhub-reset-password"
                name="password"
                type="password"
                autoComplete="new-password"
                minLength={15}
                maxLength={512}
                required
              />
            </div>
            <div className="icuhub-field">
              <label htmlFor="icuhub-reset-confirmation">Confirm new password</label>
              <input
                ref={confirmationInput}
                id="icuhub-reset-confirmation"
                name="password_confirmation"
                type="password"
                autoComplete="new-password"
                minLength={15}
                maxLength={512}
                required
              />
            </div>
            <button type="submit" disabled={busy}>{busy ? "Updating password…" : "Set new password"}</button>
          </form>
          <button
            type="button"
            disabled={busy}
            onClick={() => void perform((operation) => loadForm("signin", view.requestId, operation))}
          >
            Back to sign in
          </button>
        </>
      ) : null}

      {view.name === "consent" ? (
        <>
          <div className="icuhub-account-flow__consent-metadata">
            <span>Application: {view.consent.clientName}</span>
            <span>Account: {view.consent.userName}</span>
            <span>Expires: {view.consent.expiresAt}</span>
          </div>
          <div>
            <strong>Requested scopes</strong>
            <ul className="icuhub-account-flow__scopes">
              {view.consent.scopes.map((scope) => <li key={scope}>{scope}</li>)}
            </ul>
          </div>
          <fieldset>
            <legend>{view.consent.authorizationMode === "bootstrap" ? "Existing personal connections" : "Connections available to AILA"}</legend>
            <p>
              {view.consent.authorizationMode === "bootstrap"
                ? "Existing connections are informational during bootstrap. Approve now and authorize connections later through full authorization."
                : "Select the exact personal connections this grant may use. Connections created later are not included."}
            </p>
            {view.consent.connections.length === 0 ? (
              <p>
                {view.consent.authorizationMode === "bootstrap"
                  ? "No personal connection exists yet. Approve bootstrap, create a connection, and authorize it later through full authorization."
                  : "No active personal connections are available. Create one before approving."}
              </p>
            ) : view.consent.authorizationMode === "bootstrap" ? (
              <ul className="icuhub-account-flow__connections">
                {view.consent.connections.map((connection) => (
                  <li key={connection.connectionId}>
                    <span>{connection.displayName} ({connection.kind} / {connection.slug}) · {connection.status}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <ul className="icuhub-account-flow__connections">
                {view.consent.connections.map((connection) => (
                  <li key={connection.connectionId}>
                    <label>
                      <input
                        type="checkbox"
                        checked={selectedConnectionIds.includes(connection.connectionId)}
                        disabled={busy}
                        onChange={(event) => setSelectedConnectionIds((current) => event.target.checked
                          ? [...current, connection.connectionId]
                          : current.filter((id) => id !== connection.connectionId))}
                      />
                      <span>{connection.displayName} ({connection.kind} / {connection.slug}) · {connection.status}</span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </fieldset>
          <div className="icuhub-account-flow__actions">
            <button
              type="button"
              disabled={busy || (view.consent.authorizationMode === "full" && selectedConnectionIds.length === 0)}
              onClick={() => decide(view, "approve")}
            >
              {busy ? "Submitting authorization…" : "Approve authorization"}
            </button>
            <button type="button" className="danger" disabled={busy} onClick={() => decide(view, "deny")}>
              Deny authorization
            </button>
          </div>
        </>
      ) : null}

      {view.name === "complete" ? (
        <p role="status">
          {view.decision === "approved" ? "Authorization approved." : "Authorization denied."} Returning to AILA…
        </p>
      ) : null}
    </section>
  );
}
