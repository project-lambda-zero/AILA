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
      <form className="login-card" onSubmit={submit} aria-labelledby="login-title">
        <div className="login-brand">
          <span className="login-brand-mark" aria-hidden="true" />
          <span id="login-title">AILA</span>
        </div>
        <div className="login-subtitle">ai lab assistant -- console</div>
        <label className="login-field">
          username
          <input
            name="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
          />
        </label>
        <label className="login-field">
          password
          <input
            name="password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
          />
        </label>
        {error ? <div className="login-error" role="alert">{error}</div> : null}
        <button type="submit" className="button-primary login-submit" disabled={busy}>
          {busy ? "signing in..." : "sign in"}
        </button>
        {providers.length > 0 ? (
          <div className="login-providers">
            <div className="login-divider">or</div>
            {providers.map((provider) => (
              <button
                key={provider.id}
                type="button"
                className="button-ghost login-provider"
                disabled={busy}
                onClick={() => void startOidcSignIn(provider.id)}
              >
                sign in with {provider.name}
              </button>
            ))}
          </div>
        ) : null}
      </form>
    </div>
  );
}
