import { useRef, useState } from "react";
import { useAuth } from "../api/auth";
import { THEMES, applyTheme, loadTheme } from "../theme";
import type { SettingsOverlayProps } from "./contract";
import { css } from "./css";
import { useDialogFocus } from "./useDialogFocus";

/**
 * User settings overlay. Ported from AILA Console.dc.html (raw lines 118-160
 * for JSX). All inline styles copied through the css() helper. The theme list
 * and switching live in ../theme; selecting a card applies + persists the theme.
 */

export default function SettingsOverlay(props: SettingsOverlayProps) {
  const { user, onClose, onOpenPage, invokerRef } = props;
  const logout = useAuth((s) => s.logout);
  const [theme, setTheme] = useState<string>(() => loadTheme());
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useDialogFocus<HTMLDivElement>({
    active: true,
    onEscape: onClose,
    initialFocusRef: closeRef,
    invokerRef,
  });

  const username = user?.username ?? "Not recorded";
  const role = user?.role ?? "Not recorded";
  const userId = user?.id ?? "Not recorded";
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
      <button
        ref={closeRef}
        type="button"
        onClick={onClose}
        aria-label="Close settings"
        title="Close settings"
        style={css(
          `position:absolute;top:10px;right:14px;z-index:2;box-sizing:border-box;min-width:var(--control-h);min-height:var(--control-h);display:flex;align-items:center;justify-content:center;background:var(--surface-chrome);border:1px solid var(--border-soft);color:var(--text-muted);font-family:var(--font-mono);font-size:13px;cursor:pointer;border-radius:var(--radius-sm);`,
        )}
      >
        ✕
      </button>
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
          <div style={css(`display:flex;align-items:center;padding:8px 0;`)}>
            <span style={css(`font-size:12px;color:var(--text-muted);`)}>User ID</span>
            <span style={css(`flex:1;`)}></span>
            <span style={css(`font-size:12px;color:var(--text-faint);`)}>{userId}</span>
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
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenPage?.("admin", "sessions", "admin · sessions");
              }}
              style={css(
                `box-sizing:border-box;min-height:var(--control-h);display:inline-flex;align-items:center;font-family:var(--font-mono);font-size:13px;color:var(--accent);background:transparent;border:0;padding:0;cursor:pointer;text-align:left;`,
              )}
            >
              manage active sessions →
            </button>
            <button
              type="button"
              onClick={() => logout()}
              style={css(
                `box-sizing:border-box;min-height:var(--control-h);display:inline-flex;align-items:center;font-family:var(--font-mono);font-size:13px;color:var(--accent);background:transparent;border:0;padding:0;cursor:pointer;`,
              )}
            >
              sign out →
            </button>
          </div>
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
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenPage?.("admin", "onboarding", "onboarding");
                }}
                style={css(
                  `box-sizing:border-box;min-height:var(--control-h);display:inline-flex;align-items:center;font-family:var(--font-mono);font-size:13px;color:var(--accent);background:transparent;border:0;padding:0;cursor:pointer;text-align:left;`,
                )}
              >
                open platform onboarding wizard →
              </button>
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
          <div
            style={css(
              `margin-top:12px;display:grid;grid-template-columns:repeat(3,1fr);gap:10px;`,
            )}
          >
            {THEMES.map((t) => {
              const [name, sub, mode, gradient] = t;
              const selected = theme === name;
              const cardStyle = selected
                ? `border:1px solid var(--accent);background:var(--surface-sunk);border-radius:var(--radius-sm);overflow:hidden;cursor:pointer;box-sizing:border-box;min-height:var(--control-h);width:100%;padding:0;color:inherit;font:inherit;text-align:left;box-shadow:0 0 0 1px color-mix(in srgb,var(--accent) 33%,transparent);`
                : `border:1px solid var(--border-soft);background:var(--surface-sunk);border-radius:var(--radius-sm);overflow:hidden;cursor:pointer;box-sizing:border-box;min-height:var(--control-h);width:100%;padding:0;color:inherit;font:inherit;text-align:left;`;
              const swatch = `height:60px;display:flex;align-items:flex-start;padding:8px 9px;background:${gradient};`;
              const tagStyle = selected
                ? `font-size:12px;letter-spacing:0.06em;text-transform:uppercase;color:var(--status-ok);`
                : `font-size:12px;letter-spacing:0.06em;text-transform:uppercase;color:transparent;`;
              return (
                <button
                  key={name}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => {
                    setTheme(name);
                    applyTheme(name);
                  }}
                  style={css(cardStyle)}
                >
                  <div style={css(swatch)}>
                    <span
                      style={css(
                        `font-family:var(--font-mono);font-size:12px;letter-spacing:0.1em;color:var(--text-on-accent);text-shadow:0 1px 3px rgba(0,0,0,0.6);`,
                      )}
                    >
                      AILA
                    </span>
                  </div>
                  <div style={css(`padding:8px 9px;`)}>
                    <div style={css(`display:flex;align-items:center;gap:6px;`)}>
                      <span style={css(`font-size:13px;color:var(--text-primary);`)}>{name}</span>
                      <span style={css(`flex:1;`)}></span>
                      <span style={css(tagStyle)}>{selected ? "✓ active" : ""}</span>
                    </div>
                    <div
                      style={css(
                        `margin-top:3px;font-size:12px;color:var(--text-faint);line-height:1.35;`,
                      )}
                    >
                      {sub}
                    </div>
                    <div
                      style={css(
                        `margin-top:5px;font-size:12px;letter-spacing:0.1em;text-transform:uppercase;color:var(--text-faint);`,
                      )}
                    >
                      natural mode · {mode}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
