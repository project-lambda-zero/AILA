import { lazy, Suspense, useId, useRef, useState } from "react";
import { Button, Select, SelectItem } from "@carbon/react";
import { Close } from "@carbon/icons-react";

import { useAuth } from "../api/auth";
import { currentApiSession } from "../api/client";
import { THEMES, applyTheme, loadTheme } from "../theme";
import type { SettingsOverlayProps } from "./contract";
import { useDialogFocus } from "./useDialogFocus";

/** User settings with Carbon controls and the existing dialog architecture. */

const IcuHubConnectors = lazy(() => import("./IcuHubConnectors"));

export default function SettingsOverlay(props: SettingsOverlayProps) {
  const { user, onClose, onOpenPage, invokerRef } = props;
  const logout = useAuth((s) => s.logout);
  useAuth((s) => s.token);
  const authGeneration = currentApiSession().generation;
  const [theme, setTheme] = useState<string>(() => loadTheme());
  const id = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useDialogFocus<HTMLDivElement>({
    active: true,
    onEscape: onClose,
    initialFocusRef: closeRef,
    invokerRef,
  });

  const username = user?.username ?? "Not recorded";
  const role = user?.role ?? "Not recorded";
  const isGodTier = user?.role === "admin" && !user?.team_id;

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label="User settings"
      tabIndex={-1}
      className="settings-overlay"
    >
      <Button
        ref={closeRef}
        type="button"
        kind="ghost"
        renderIcon={Close}
        aria-label="Close settings"
        title="Close settings"
        onClick={onClose}
        className="settings-overlay__close"
        style={{ position: "fixed" }}
      >
        Close settings
      </Button>
      <div className="settings-overlay__content">
        <header className="settings-overlay__header">
          <h1>Settings</h1>
          <p>Account, connections, and console preferences.</p>
        </header>

        <section className="settings-section" aria-labelledby={`${id}-profile`}>
          <h2 id={`${id}-profile`} className="settings-section__title">Profile</h2>
          <div className="settings-section__body">
            <dl className="settings-profile">
              <div className="settings-row">
                <dt>Username</dt>
                <dd>{username}</dd>
              </div>
              <div className="settings-row">
                <dt>Role</dt>
                <dd><span className="settings-role">{role}</span></dd>
              </div>
            </dl>
            <p className="settings-note">
              Contact your administrator to change your role or username.
            </p>
          </div>
        </section>

        <section className="settings-section" aria-labelledby={`${id}-sessions`}>
          <h2 id={`${id}-sessions`} className="settings-section__title">Sessions</h2>
          <div className="settings-section__body settings-actions">
            <Button
              type="button"
              kind="secondary"
              onClick={() => {
                onClose();
                onOpenPage?.("admin", "sessions", "admin · sessions");
              }}
            >
              manage active sessions →
            </Button>
            <Button type="button" kind="danger" onClick={() => logout()}>
              sign out →
            </Button>
          </div>
        </section>

        <section className="settings-section" aria-labelledby={`${id}-connectors`}>
          <h2 id={`${id}-connectors`} className="settings-section__title">Connectors</h2>
          <div className="settings-section__body settings-section__body--connectors">
            {user?.id ? (
              <Suspense fallback={<p role="status" className="settings-note">loading personal connectors…</p>}>
                <IcuHubConnectors
                  key={`${user.id}:${user.team_id ?? ""}:${authGeneration}`}
                  userId={user.id}
                  teamId={user.team_id ?? null}
                />
              </Suspense>
            ) : (
              <p className="settings-note">
                Personal connector settings require a signed-in user.
              </p>
            )}
          </div>
        </section>

        {isGodTier ? (
          <section className="settings-section" aria-labelledby={`${id}-administration`}>
            <h2 id={`${id}-administration`} className="settings-section__title">Administration</h2>
            <div className="settings-section__body">
              <Button
                type="button"
                kind="secondary"
                onClick={() => {
                  onClose();
                  onOpenPage?.("admin", "onboarding", "onboarding");
                }}
              >
                open platform onboarding wizard →
              </Button>
              <p className="settings-note">
                Review and toggle opt-in platform capabilities and their prerequisites.
              </p>
            </div>
          </section>
        ) : null}

        <section className="settings-section" aria-labelledby={`${id}-appearance`}>
          <h2 id={`${id}-appearance`} className="settings-section__title">Appearance</h2>
          <div className="settings-section__body settings-form-row">
            <Select
              id={`${id}-theme`}
              labelText="Color theme"
              value={theme}
              onChange={(event) => {
                const nextTheme = event.target.value;
                setTheme(nextTheme);
                applyTheme(nextTheme);
              }}
            >
              {THEMES.map(([themeName]) => (
                <SelectItem key={themeName} value={themeName} text={themeName} />
              ))}
            </Select>
          </div>
        </section>
      </div>
    </div>
  );
}
