import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
    window.history.state,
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
  authorizedConnectionIds?: readonly string[];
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
  authorizedConnectionIds = [],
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
  const [resetError, setResetError] = useState("");
  const mounted = useRef(false);
  const busyRef = useRef(false);
  const pending = useRef<AbortController | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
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
    const authorized = new Set(authorizedConnectionIds);
    setSelectedConnectionIds(consent.authorizationMode === "full"
      ? consent.connections
        .filter((connection) => authorized.has(connection.connectionId))
        .map((connection) => connection.connectionId)
      : []);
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

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, [view.name]);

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
      if (result.status === "account_created") {
        updateView({ ...form, name: "signin", notice: "Account created. Sign in to continue." }, operation);
      } else {
        updateView({ ...form, name: "verificationRequired", notice: "" }, operation);
      }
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
    if (password !== confirmation) {
      setResetError("The new passwords do not match. Correct either password and submit again.");
      passwordInput.current?.focus();
      return;
    }
    setResetError("");
    clearPasswords(event.currentTarget);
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
      <div className="flex flex-wrap items-center gap-2">
        {current !== "signin" ? (
          <Button type="button" variant="link" className="px-0" disabled={busy} onClick={() => switchForm(form, "signin")}>Back to sign in</Button>
        ) : null}
        {form.capabilities.signup && current === "signin" ? (
          <Button type="button" variant="link" className="px-0" disabled={busy} onClick={() => switchForm(form, "signup")}>Create an ICUHUB account</Button>
        ) : null}
        {form.capabilities.emailDelivery && ["signin", "verificationRequired"].includes(current) ? (
          <Button type="button" variant="link" className="px-0" disabled={busy} onClick={() => switchForm(form, "resend")}>Resend verification email</Button>
        ) : null}
        {form.capabilities.recovery && current === "signin" ? (
          <Button type="button" variant="link" className="px-0" disabled={busy} onClick={() => switchForm(form, "recover")}>Recover password</Button>
        ) : null}
        {form.capabilities.enterpriseSsoUrl && current === "signin" ? (
          <Button
            type="button"
            variant="link"
            className="px-0"
            disabled={busy}
            onClick={() => {
              const url = form.capabilities.enterpriseSsoUrl;
              if (url) onNavigate(url);
            }}
          >
            Continue with enterprise single sign-on
          </Button>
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
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        showCloseButton={false}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl"
      >
        <section className="grid gap-4" aria-label="ICUHUB account authorization">
          <DialogHeader>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <DialogTitle ref={headingRef} tabIndex={-1}>{heading}</DialogTitle>
              <Button type="button" variant="ghost" size="sm" onClick={onClose} aria-label="Close ICUHUB authorization">Close</Button>
            </div>
          </DialogHeader>
          {error ? <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert> : null}
          {view.name === "loading" ? (
            <>
              <Alert role="status" aria-live="polite"><AlertDescription>Loading ICUHUB account authorization…</AlertDescription></Alert>
              {error && !capability ? (
                <Button type="button" variant="outline" className="w-fit" disabled={busy} onClick={() => void perform(initialize)}>Try again</Button>
              ) : null}
            </>
          ) : null}

          {view.name === "signin" ? (
            <>
              {view.notice ? <Alert role="status" aria-live="polite"><AlertDescription>{view.notice}</AlertDescription></Alert> : null}
              {view.capabilities.localAuth ? (
                <form onSubmit={(event) => submitSignin(event, view)}>
                  <FieldGroup>
                    <Field>
                      <FieldLabel htmlFor="icuhub-signin-email">Email</FieldLabel>
                      <Input id="icuhub-signin-email" name="email" type="email" autoComplete="username" required />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="icuhub-signin-password">Password</FieldLabel>
                      <Input
                        ref={passwordInput}
                        id="icuhub-signin-password"
                        name="password"
                        type="password"
                        autoComplete="current-password"
                        maxLength={512}
                        required
                      />
                    </Field>
                    <Button type="submit" className="w-fit" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</Button>
                  </FieldGroup>
                </form>
              ) : (
                <p className="text-sm text-muted-foreground">Local ICUHUB sign-in is disabled for this deployment.</p>
              )}
              {formLinks(view, "signin")}
            </>
          ) : null}

          {view.name === "signup" ? (
            <>
              <form onSubmit={(event) => submitSignup(event, view)}>
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor="icuhub-signup-email">Email</FieldLabel>
                    <Input id="icuhub-signup-email" name="email" type="email" autoComplete="email" required />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="icuhub-signup-name">Display name</FieldLabel>
                    <Input id="icuhub-signup-name" name="display_name" type="text" autoComplete="name" required />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="icuhub-signup-password">Password</FieldLabel>
                    <Input
                      ref={passwordInput}
                      id="icuhub-signup-password"
                      name="password"
                      type="password"
                      autoComplete="new-password"
                      minLength={15}
                      maxLength={512}
                      required
                    />
                  </Field>
                  <Button type="submit" className="w-fit" disabled={busy}>{busy ? "Creating account…" : "Create account"}</Button>
                </FieldGroup>
              </form>
              {formLinks(view, "signup")}
            </>
          ) : null}

          {view.name === "resend" || view.name === "recover" ? (
            <>
              <form onSubmit={(event) => submitEmailRequest(event, view, view.name === "resend" ? "resend" : "recover")}>
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor={`icuhub-${view.name}-email`}>Email</FieldLabel>
                    <Input id={`icuhub-${view.name}-email`} name="email" type="email" autoComplete="email" required />
                  </Field>
                  <Button type="submit" className="w-fit" disabled={busy}>
                    {view.name === "resend" ? "Send verification email" : "Send recovery email"}
                  </Button>
                </FieldGroup>
              </form>
              {formLinks(view, view.name)}
            </>
          ) : null}

          {view.name === "verificationRequired" ? (
            <>
              <Alert role="status" aria-live="polite"><AlertDescription>If the request is permitted, an email with verification steps has been sent.</AlertDescription></Alert>
              {formLinks(view, "verificationRequired")}
            </>
          ) : null}

          {view.name === "recoverySent" ? (
            <>
              <Alert role="status" aria-live="polite"><AlertDescription>If the request is permitted, an email with recovery steps has been sent.</AlertDescription></Alert>
              {formLinks(view, "recoverySent")}
            </>
          ) : null}

          {view.name === "verify" ? (
            <>
              <p className="text-sm text-muted-foreground">Use the emailed capability once to verify this ICUHUB account.</p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" disabled={busy} onClick={() => submitVerification(view)}>
                  {busy ? "Verifying…" : "Verify email"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void perform((operation) => loadForm("signin", view.requestId, operation))}
                >
                  Back to sign in
                </Button>
              </div>
            </>
          ) : null}

          {view.name === "reset" ? (
            <>
              <form onSubmit={(event) => submitReset(event, view)}>
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor="icuhub-reset-password">New password</FieldLabel>
                    <Input
                      ref={passwordInput}
                      id="icuhub-reset-password"
                      name="password"
                      type="password"
                      autoComplete="new-password"
                      minLength={15}
                      maxLength={512}
                      required
                      aria-invalid={Boolean(resetError)}
                      aria-describedby={resetError ? "icuhub-reset-match-error" : undefined}
                      onChange={() => { if (resetError) setResetError(""); }}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="icuhub-reset-confirmation">Confirm new password</FieldLabel>
                    <Input
                      ref={confirmationInput}
                      id="icuhub-reset-confirmation"
                      name="password_confirmation"
                      type="password"
                      autoComplete="new-password"
                      minLength={15}
                      maxLength={512}
                      required
                      aria-invalid={Boolean(resetError)}
                      aria-describedby={resetError ? "icuhub-reset-match-error" : undefined}
                      onChange={() => { if (resetError) setResetError(""); }}
                    />
                    {resetError ? (
                      <FieldDescription id="icuhub-reset-match-error" className="text-destructive">
                        {resetError}
                      </FieldDescription>
                    ) : null}
                  </Field>
                  <Button type="submit" className="w-fit" disabled={busy}>{busy ? "Updating password…" : "Set new password"}</Button>
                </FieldGroup>
              </form>
              <Button
                type="button"
                variant="link"
                className="w-fit px-0"
                disabled={busy}
                onClick={() => void perform((operation) => loadForm("signin", view.requestId, operation))}
              >
                Back to sign in
              </Button>
            </>
          ) : null}

          {view.name === "consent" ? (
            <>
              <dl className="grid gap-2 text-sm text-muted-foreground sm:grid-cols-3">
                <div><dt className="font-medium text-foreground">Application</dt><dd>{view.consent.clientName}</dd></div>
                <div><dt className="font-medium text-foreground">Account</dt><dd>{view.consent.userName}</dd></div>
                <div><dt className="font-medium text-foreground">Expires</dt><dd>{view.consent.expiresAt}</dd></div>
              </dl>
              <div className="grid gap-2">
                <strong>Requested scopes</strong>
                <ul className="ml-5 list-disc space-y-1 text-sm">
                  {view.consent.scopes.map((scope) => {
                    const executesOperations = scope === "operations:execute" || scope === "actions:execute";
                    return (
                      <li key={scope} className={executesOperations ? "font-medium text-foreground" : undefined}>
                        <code>{scope}</code>
                        {executesOperations ? <span> — permits executing connector operations</span> : null}
                      </li>
                    );
                  })}
                </ul>
              </div>
              <FieldSet className="rounded-lg border border-border p-3">
                <FieldLegend>{view.consent.authorizationMode === "bootstrap" ? "Existing personal connections" : "Connections available to AILA"}</FieldLegend>
                <FieldDescription>
                  {view.consent.authorizationMode === "bootstrap"
                    ? "Existing connections are informational during bootstrap. Approve now and authorize connections later through full authorization."
                    : "Select the exact personal connections this grant may use. Only connections in the current grant are preselected; new connections require explicit selection."}
                </FieldDescription>
                {view.consent.authorizationMode === "full" && view.consent.connections.length > 0 ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="w-fit"
                    disabled={busy || selectedConnectionIds.length === view.consent.connections.length}
                    onClick={() => setSelectedConnectionIds(view.consent.connections.map((connection) => connection.connectionId))}
                  >
                    Select all connections
                  </Button>
                ) : null}
                {view.consent.connections.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    {view.consent.authorizationMode === "bootstrap"
                      ? "No personal connection exists yet. Approve bootstrap, create a connection, and authorize it later through full authorization."
                      : "No personal connections exist yet. Approving grants no existing connection access and enables first-connection creation. Authorize the new connection explicitly after creating it."}
                  </p>
                ) : view.consent.authorizationMode === "bootstrap" ? (
                  <ul className="grid gap-2 text-sm">
                    {view.consent.connections.map((connection) => (
                      <li key={connection.connectionId}>
                        <span>{connection.displayName} ({connection.kind} / {connection.slug}) · {connection.status}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <ul className="grid gap-2">
                    {view.consent.connections.map((connection) => {
                      const checkboxId = `icuhub-consent-${connection.connectionId}`;
                      const currentlyAuthorized = authorizedConnectionIds.includes(connection.connectionId);
                      return (
                        <li key={connection.connectionId}>
                          <Field orientation="horizontal">
                            <Checkbox
                              id={checkboxId}
                              checked={selectedConnectionIds.includes(connection.connectionId)}
                              disabled={busy}
                              onCheckedChange={(checked) => setSelectedConnectionIds((current) => checked
                                ? [...current, connection.connectionId]
                                : current.filter((id) => id !== connection.connectionId))}
                            />
                            <FieldLabel htmlFor={checkboxId}>
                              {connection.displayName} ({connection.kind} / {connection.slug}) · {connection.status}
                              <span className={currentlyAuthorized ? "text-muted-foreground" : "font-medium text-foreground"}>
                                {currentlyAuthorized ? " · Currently authorized" : " · Not in current grant"}
                              </span>
                            </FieldLabel>
                          </Field>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </FieldSet>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  disabled={busy || (
                    view.consent.authorizationMode === "full"
                    && view.consent.connections.length > 0
                    && selectedConnectionIds.length === 0
                  )}
                  onClick={() => decide(view, "approve")}
                >
                  {busy ? "Submitting authorization…" : "Approve authorization"}
                </Button>
                <Button type="button" variant="destructive" disabled={busy} onClick={() => decide(view, "deny")}>
                  Deny authorization
                </Button>
              </div>
            </>
          ) : null}

          {view.name === "complete" ? (
            <Alert role="status" aria-live="polite">
              <AlertDescription>
                {view.decision === "approved" ? "Authorization approved." : "Authorization denied."} Returning to AILA…
              </AlertDescription>
            </Alert>
          ) : null}
        </section>
      </DialogContent>
    </Dialog>
  );
}
