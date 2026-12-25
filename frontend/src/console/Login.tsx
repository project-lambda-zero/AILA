import { useQuery } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldSeparator,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { listOidcProviders, startOidcSignIn, useAuth } from "../api/auth";

export default function Login() {
  const login = useAuth((s) => s.login);
  const busy = useAuth((s) => s.busy);
  const error = useAuth((s) => s.error);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [validationErrors, setValidationErrors] = useState<{ username?: string; password?: string }>({});
  const providersQuery = useQuery({
    queryKey: ["oidc-providers"],
    queryFn: listOidcProviders,
    retry: false,
  });
  const providers = providersQuery.data ?? [];

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const nextErrors = {
      ...(!username.trim() ? { username: "Username is required." } : {}),
      ...(!password.trim() ? { password: "Password is required." } : {}),
    };
    setValidationErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    void login(username, password);
  };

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
              <Field>
                <FieldLabel htmlFor="login-username">username</FieldLabel>
                <Input
                  id="login-username"
                  name="username"
                  value={username}
                  onChange={(event) => {
                    setUsername(event.target.value);
                    setValidationErrors((current) => ({ ...current, username: undefined }));
                  }}
                  autoComplete="username"
                  required
                  aria-invalid={Boolean(validationErrors.username)}
                  aria-describedby={validationErrors.username ? "login-username-error" : undefined}
                />
                {validationErrors.username ? <FieldDescription id="login-username-error" role="alert" className="text-destructive">{validationErrors.username}</FieldDescription> : null}
              </Field>
              <Field>
                <FieldLabel htmlFor="login-password">password</FieldLabel>
                <Input
                  id="login-password"
                  name="password"
                  type="password"
                  value={password}
                  onChange={(event) => {
                    setPassword(event.target.value);
                    setValidationErrors((current) => ({ ...current, password: undefined }));
                  }}
                  autoComplete="current-password"
                  required
                  aria-invalid={Boolean(validationErrors.password)}
                  aria-describedby={validationErrors.password ? "login-password-error" : undefined}
                />
                {validationErrors.password ? <FieldDescription id="login-password-error" role="alert" className="text-destructive">{validationErrors.password}</FieldDescription> : null}
              </Field>
              {error ? (
                <Alert variant="destructive" aria-label="Sign-in error">
                  <AlertTitle>Sign-in error</AlertTitle>
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              ) : null}
              <Button type="submit" className="w-full" disabled={busy}>
                {busy ? "signing in..." : "sign in"}
              </Button>
              <p className="text-sm text-muted-foreground">Need an account or a password reset? Contact your AILA administrator. Accounts are created by administrators.</p>
              {providersQuery.isError ? (
                <Alert variant="destructive" aria-label="Single sign-on provider error">
                  <AlertTitle>Single sign-on is unavailable</AlertTitle>
                  <AlertDescription>Providers could not be loaded. Password sign-in is still available.</AlertDescription>
                  <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => void providersQuery.refetch()}>
                    Retry loading providers
                  </Button>
                </Alert>
              ) : null}
              {providersQuery.isPending ? <p role="status" className="text-sm text-muted-foreground">Loading single sign-on providers…</p> : null}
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
