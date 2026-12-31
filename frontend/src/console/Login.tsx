import { useQuery } from "@tanstack/react-query";
import { type FormEvent, useRef, useState } from "react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldSeparator,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { listOidcProviders, startOidcSignIn, useAuth, type AuthReason } from "../api/auth";

const REASON_TEXT: Record<Exclude<AuthReason, null>, string> = {
  manual: "You signed out.",
  expired: "Your session expired. Sign in again.",
  peer: "You were signed out in another tab. Sign in again to continue here.",
  logout_unconfirmed: "This tab is locked, but server sign-out could not be confirmed.",
};

export default function Login() {
  const login = useAuth((s) => s.login);
  const busy = useAuth((s) => s.busy);
  const error = useAuth((s) => s.error);
  const reason = useAuth((s) => s.reason);
  const retryServerLogout = useAuth((s) => s.retryServerLogout);
  const logoutStatus = useAuth((s) => s.logoutStatus);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<{ username?: string; password?: string }>({});
  const usernameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const providersQuery = useQuery({
    queryKey: ["oidc-providers"],
    queryFn: listOidcProviders,
    retry: false,
  });
  const providers = providersQuery.data ?? [];

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const nextErrors = {
      username: username.trim() ? undefined : "Enter your username.",
      password: password.trim() ? undefined : "Enter your password.",
    };
    setFieldErrors(nextErrors);
    if (nextErrors.username) {
      usernameRef.current?.focus();
      return;
    }
    if (nextErrors.password) {
      passwordRef.current?.focus();
      return;
    }
    void login(username, password);
  };

  const sessionMessage = logoutStatus === "pending"
    ? "Server sign-out is being confirmed…"
    : reason && reason !== "logout_unconfirmed" ? REASON_TEXT[reason] : null;

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4 text-foreground">
      <Card className="w-full max-w-sm">
        <form onSubmit={submit} aria-labelledby="login-title" aria-busy={busy} noValidate>
          <CardHeader>
            <div className="flex items-center gap-2">
              <span className="size-3 rounded-xs bg-primary" aria-hidden="true" />
              <CardTitle id="login-title" className="tracking-[0.2em]">AILA</CardTitle>
            </div>
            <CardDescription>ai lab assistant -- console</CardDescription>
          </CardHeader>
          <CardContent>
            <FieldGroup>
              {sessionMessage ? (
                <Alert aria-label="Session status">
                  <AlertTitle>Session status</AlertTitle>
                  <AlertDescription>{sessionMessage}</AlertDescription>
                </Alert>
              ) : null}
              <Field>
                <FieldLabel htmlFor="login-username">username</FieldLabel>
                <Input
                  ref={usernameRef}
                  id="login-username"
                  name="username"
                  value={username}
                  onChange={(event) => {
                    setUsername(event.target.value);
                    if (fieldErrors.username) setFieldErrors((current) => ({ ...current, username: undefined }));
                  }}
                  autoComplete="username"
                  required
                  aria-required="true"
                  aria-invalid={fieldErrors.username ? true : undefined}
                  aria-describedby={fieldErrors.username ? "login-username-error" : undefined}
                />
                {fieldErrors.username ? (
                  <p id="login-username-error" role="alert" className="text-sm text-destructive">{fieldErrors.username}</p>
                ) : null}
              </Field>
              <Field>
                <FieldLabel htmlFor="login-password">password</FieldLabel>
                <Input
                  ref={passwordRef}
                  id="login-password"
                  name="password"
                  type="password"
                  value={password}
                  onChange={(event) => {
                    setPassword(event.target.value);
                    if (fieldErrors.password) setFieldErrors((current) => ({ ...current, password: undefined }));
                  }}
                  autoComplete="current-password"
                  required
                  aria-required="true"
                  aria-invalid={fieldErrors.password ? true : undefined}
                  aria-describedby={fieldErrors.password ? "login-password-error" : undefined}
                />
                {fieldErrors.password ? (
                  <p id="login-password-error" role="alert" className="text-sm text-destructive">{fieldErrors.password}</p>
                ) : null}
              </Field>
              {error ? (
                <Alert variant="destructive" aria-label={reason === "logout_unconfirmed" ? "Server sign-out unconfirmed" : "Sign-in error"}>
                  <AlertTitle>{reason === "logout_unconfirmed" ? "Server sign-out unconfirmed" : "Sign-in error"}</AlertTitle>
                  <AlertDescription>{error}</AlertDescription>
                  {reason === "logout_unconfirmed" ? (
                    <AlertAction>
                      <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void retryServerLogout()}>
                        {busy ? "Retrying…" : "Retry server sign-out"}
                      </Button>
                    </AlertAction>
                  ) : null}
                </Alert>
              ) : null}
              <Button type="submit" className="w-full" disabled={busy}>
                {busy ? "signing in..." : "sign in"}
              </Button>
              {providersQuery.isPending ? (
                <p role="status" className="text-sm text-muted-foreground">Loading single sign-on options…</p>
              ) : null}
              {providersQuery.isError ? (
                <Alert variant="destructive" aria-label="Single sign-on unavailable">
                  <AlertTitle>Single sign-on unavailable</AlertTitle>
                  <AlertDescription>Single sign-on options could not be loaded. Password sign-in remains available.</AlertDescription>
                  <AlertAction>
                    <Button type="button" variant="outline" size="sm" disabled={providersQuery.isFetching} onClick={() => void providersQuery.refetch()}>
                      {providersQuery.isFetching ? "Retrying…" : "Retry providers"}
                    </Button>
                  </AlertAction>
                </Alert>
              ) : null}
              {providers.length > 0 ? (
                <>
                  <FieldSeparator>or</FieldSeparator>
                  {providers.map((provider) => (
                    <Button
                      key={provider.id}
                      type="button"
                      variant="ghost"
                      className="w-full"
                      disabled={busy}
                      onClick={() => void startOidcSignIn(provider.id)}
                    >
                      sign in with {provider.name}
                    </Button>
                  ))}
                </>
              ) : null}
            </FieldGroup>
          </CardContent>
        </form>
      </Card>
    </div>
  );
}
