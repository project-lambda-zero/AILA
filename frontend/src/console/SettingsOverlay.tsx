import { useId, useRef, useState } from "react";

import { useAuth } from "../api/auth";
import { THEMES, applyTheme, loadTheme } from "../theme";
import type { SettingsOverlayProps } from "./contract";
import { useModalFocus } from "./window/useModalFocus";

export default function SettingsOverlay(props: SettingsOverlayProps) {
  const { user, onClose, onOpenPage } = props;
  const logout = useAuth((state) => state.logout);
  const [theme, setTheme] = useState<string>(() => loadTheme());
  const id = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useModalFocus<HTMLDivElement>(true, onClose, { initialFocus: closeRef });

  const username = user?.username ?? "admin";
  const role = user?.role ?? "Admin";
  const userId = user?.id ?? "Unavailable";
  const isGodTier = user?.role === "admin" && !user?.team_id;

  return (
    <div
      className="settings-overlay"
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={`${id}-title`}
      tabIndex={-1}
    >
      <div className="settings-dialog">
        <header className="settings-header">
          <h1 id={`${id}-title`}>Settings</h1>
          <button ref={closeRef} className="dialog-close" type="button" onClick={onClose}>Close settings</button>
        </header>
        <div className="settings-sections">
          <section className="settings-section" aria-labelledby={`${id}-profile`}>
            <h2 id={`${id}-profile`}>Profile</h2>
            <div className="settings-section-body">
              <dl className="settings-profile">
                <div className="settings-profile-row">
                  <dt>Username</dt>
                  <dd>{username}</dd>
                </div>
                <div className="settings-profile-row">
                  <dt>Role</dt>
                  <dd><span className="settings-role">{role}</span></dd>
                </div>
                <div className="settings-profile-row">
                  <dt>User ID</dt>
                  <dd className="technical-value">{userId}</dd>
                </div>
              </dl>
              <p className="settings-help">Contact your administrator to change your role or username.</p>
            </div>
          </section>

          <section className="settings-section" aria-labelledby={`${id}-sessions`}>
            <h2 id={`${id}-sessions`}>Sessions</h2>
            <div className="settings-section-body settings-actions">
              <button
                className="settings-link-button"
                type="button"
                onClick={() => {
                  onClose();
                  onOpenPage?.("admin", "sessions", "admin · sessions");
                }}
              >
                Manage active sessions
              </button>
              <button className="settings-link-button" type="button" onClick={() => logout()}>
                Sign out
              </button>
            </div>
          </section>

          {isGodTier ? (
            <section className="settings-section" aria-labelledby={`${id}-administration`}>
              <h2 id={`${id}-administration`}>Administration</h2>
              <div className="settings-section-body">
                <button
                  className="settings-link-button"
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenPage?.("admin", "onboarding", "onboarding");
                  }}
                >
                  Open onboarding
                </button>
                <p className="settings-help">Review and toggle opt-in platform capabilities and their prerequisites.</p>
              </div>
            </section>
          ) : null}

          <section className="settings-section" aria-labelledby={`${id}-appearance`}>
            <h2 id={`${id}-appearance`}>Appearance</h2>
            <div className="settings-section-body">
              <div className="settings-theme-grid" role="group" aria-label="Color theme">
                {THEMES.map(([name, description, mode, gradient], index) => {
                  const selected = theme === name;
                  const descriptionId = `${id}-theme-${index}-description`;
                  const modeId = `${id}-theme-${index}-mode`;
                  return (
                    <button
                      key={name}
                      className="settings-theme-card"
                      type="button"
                      aria-label={`${name} theme${selected ? ", active" : ""}`}
                      aria-describedby={`${descriptionId} ${modeId}`}
                      aria-pressed={selected}
                      onClick={() => {
                        setTheme(name);
                        applyTheme(name);
                      }}
                    >
                      <span className="settings-theme-swatch" style={{ background: gradient }} aria-hidden="true">
                        <span>AILA</span>
                      </span>
                      <span className="settings-theme-copy">
                        <span className="settings-theme-name">
                          <span>{name}</span>
                          {selected ? <span className="settings-theme-active">✓ Active</span> : null}
                        </span>
                        <span className="settings-theme-description" id={descriptionId}>{description}</span>
                        <span className="settings-theme-mode" id={modeId}>Natural mode: {mode}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
