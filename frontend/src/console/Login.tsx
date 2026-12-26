import { type FormEvent, useState } from "react";

import { useAuth } from "../api/auth";

export default function Login() {
  const login = useAuth((s) => s.login);
  const busy = useAuth((s) => s.busy);
  const error = useAuth((s) => s.error);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void login(username, password);
  };

  return (
    <main className="login-screen">
      <div className="login-layout">
        <header className="login-brand">
          <span className="login-brand-mark" aria-hidden="true" />
          <div className="login-identity">
            <h1 className="login-title" id="login-title">AILA</h1>
            <p className="login-subtitle">AI Lab Assistant console</p>
          </div>
        </header>
        <form className="login-form" onSubmit={submit} aria-busy={busy} aria-labelledby="login-title">
          <label className="login-label" htmlFor="login-username">
            Username
            <input
              id="login-username"
              className="login-input"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              autoComplete="username"
            />
          </label>
          <label className="login-label" htmlFor="login-password">
            Password
            <input
              id="login-password"
              className="login-input"
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="current-password"
            />
          </label>
          {error ? <p className="login-error" role="alert">{error}</p> : null}
          <button className="login-submit" type="submit" disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </form>
      </div>
    </main>
  );
}
