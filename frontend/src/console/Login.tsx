import { Button, Form, InlineNotification, TextInput } from "@carbon/react";
import { useQuery } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";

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
    <div className="login-screen">
      <Form className="login-card" onSubmit={submit} aria-labelledby="login-title" aria-busy={busy}>
        <div className="login-brand">
          <span className="login-brand-mark" aria-hidden="true" />
          <span id="login-title">AILA</span>
        </div>
        <div className="login-subtitle">ai lab assistant -- console</div>
        <TextInput
          id="login-username"
          name="username"
          labelText="username"
          value={username}
          onChange={(event) => setUsername(event.target.value)}
          autoComplete="username"
        />
        <TextInput
          id="login-password"
          name="password"
          type="password"
          labelText="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          autoComplete="current-password"
        />
        {error ? (
          <>
            <span id="login-error-title" className="cds--visually-hidden">Sign-in error</span>
            <InlineNotification
              className="login-error"
              aria-labelledby="login-error-title"
              kind="error"
              role="alert"
              title="Sign-in error"
              subtitle={error}
              statusIconDescription="Sign-in error"
              hideCloseButton
              lowContrast
            />
          </>
        ) : null}
        <Button type="submit" className="login-submit" disabled={busy}>
          {busy ? "signing in..." : "sign in"}
        </Button>
        {providers.length > 0 ? (
          <div className="login-providers">
            <div className="login-divider">or</div>
            {providers.map((provider) => (
              <Button
                key={provider.id}
                type="button"
                kind="ghost"
                className="login-provider"
                disabled={busy}
                onClick={() => void startOidcSignIn(provider.id)}
              >
                sign in with {provider.name}
              </Button>
            ))}
          </div>
        ) : null}
      </Form>
    </div>
  );
}
