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
  const providersQuery = useQuery({
    queryKey: ["oidc-providers"],
    queryFn: listOidcProviders,
    retry: false,
  });
  const providers = providersQuery.data ?? [];

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password.trim()) return;
    void login(username, password);
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4 text-foreground">
      <Card className="w-full max-w-sm">
        <form onSubmit={submit} aria-labelledby="login-title" aria-busy={busy}>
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
                  onChange={(event) => setUsername(event.target.value)}
                  autoComplete="username"
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="login-password">password</FieldLabel>
                <Input
                  id="login-password"
                  name="password"
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  autoComplete="current-password"
                />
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
