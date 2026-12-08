import { lazy, Suspense, useId, useRef, useState } from "react";
import { Button, Select, SelectItem } from "@carbon/react";
import { Close } from "@carbon/icons-react";

import { useAuth } from "../api/auth";
import { currentApiSession } from "../api/client";
import { THEMES, applyTheme, loadTheme } from "../theme";
import type { SettingsOverlayProps } from "./contract";
import { css } from "./css";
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
      style={css(
        `position:fixed;inset:0;z-index:50;overflow:auto;background:var(--surface-page);display:block;`,
      )}
    >
      <Button
        ref={closeRef}
        type="button"
        kind="ghost"
        renderIcon={Close}
        aria-label="Close settings"
        title="Close settings"
        onClick={onClose}
        style={css(`position:absolute;top:10px;right:14px;z-index:2;`)}
      >
        Close settings
      </Button>
      <div
        style={css(
          `max-width:760px;margin:0 auto;padding:22px 20px;display:flex;flex-direction:column;gap:15px;`,
        )}
      >
        {/* Profile ---------------------------------------------------------- */}
        <div
          style={css(
            `display:flex;align-items:center;gap:8px;color:var(--accent);font-size:13px;`,
          )}
        >
          <span>◔</span>
          <span style={css(`font-weight:700;`)}>Profile</span>
        </div>
        <div
          style={css(
            `border:1px solid var(--border);background:var(--surface-card);border-radius:var(--radius-md);padding:14px 16px;`,
          )}
        >
          <div
            style={css(
              `display:flex;align-items:center;padding:8px 0;border-bottom:1px solid var(--border-faint);`,
            )}
          >
            <span style={css(`font-size:12px;color:var(--text-muted);`)}>Username</span>
            <span style={css(`flex:1;`)}></span>
            <span style={css(`font-size:13px;color:var(--text-primary);`)}>{username}</span>
          </div>
          <div
            style={css(
              `display:flex;align-items:center;padding:8px 0;border-bottom:1px solid var(--border-faint);`,
            )}
          >
            <span style={css(`font-size:12px;color:var(--text-muted);`)}>Role</span>
            <span style={css(`flex:1;`)}></span>
            <span
              style={css(
                `font-size:13px;letter-spacing:0.08em;text-transform:uppercase;color:var(--accent-interactive);border:1px solid color-mix(in srgb,var(--accent) 40%,transparent);background:color-mix(in srgb,var(--accent) 14%,transparent);padding:2px 8px;border-radius:var(--radius-pill);`,
              )}
            >
              {role}
            </span>
          </div>
          <div style={css(`margin-top:8px;font-size:12px;color:var(--text-faint);`)}>
            Contact your administrator to change your role or username.
          </div>
        </div>

        {/* Sessions --------------------------------------------------------- */}
        <div
          style={css(
            `display:flex;align-items:center;gap:8px;color:var(--accent);font-size:13px;`,
          )}
        >
          <span>▭</span>
          <span style={css(`font-weight:700;`)}>Sessions</span>
        </div>
        <div
          style={css(
            `border:1px solid var(--border);background:var(--surface-card);border-radius:var(--radius-md);padding:14px 16px;`,
          )}
        >
          <div style={css(`margin-top:0;display:flex;align-items:center;gap:16px;`)}>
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
        </div>

        {/* Personal connectors ------------------------------------------------ */}
        <div
          style={css(
            `display:flex;align-items:center;gap:8px;color:var(--accent);font-size:13px;`,
          )}
        >
          <span>⇄</span>
          <span style={css(`font-weight:700;`)}>Connectors</span>
        </div>
        <div
          style={css(
            `border:1px solid var(--border);background:var(--surface-card);border-radius:var(--radius-md);padding:14px 16px;`,
          )}
        >
          {user?.id ? (
            <Suspense fallback={<div role="status">loading personal connectors…</div>}>
              <IcuHubConnectors
                key={`${user.id}:${user.team_id ?? ""}:${authGeneration}`}
                userId={user.id}
                teamId={user.team_id ?? null}
              />
            </Suspense>
          ) : (
            <div style={css(`font-size:12px;color:var(--text-faint);`)}>
              Personal connector settings require a signed-in user.
            </div>
          )}
        </div>

        {/* Administration (god-tier admins only) ----------------------------- */}
        {isGodTier ? (
          <>
            <div style={css(`display:flex;align-items:center;gap:8px;color:var(--accent);font-size:13px;`)}>
              <span>⚙</span>
              <span style={css(`font-weight:700;`)}>Administration</span>
            </div>
            <div
              style={css(
                `border:1px solid var(--border);background:var(--surface-card);border-radius:var(--radius-md);padding:14px 16px;`,
              )}
            >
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
              <div style={css(`margin-top:6px;font-size:12px;color:var(--text-faint);`)}>
                Review and toggle opt-in platform capabilities and their prerequisites.
              </div>
            </div>
          </>
        ) : null}

        {/* Appearance ------------------------------------------------------- */}
        <div
          style={css(
            `display:flex;align-items:center;gap:8px;color:var(--accent);font-size:13px;`,
          )}
        >
          <span>◈</span>
          <span style={css(`font-weight:700;`)}>Appearance</span>
        </div>
        <div
          style={css(
            `border:1px solid var(--border);background:var(--surface-card);border-radius:var(--radius-md);padding:14px 16px;`,
          )}
        >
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
      </div>
    </div>
  );
}
