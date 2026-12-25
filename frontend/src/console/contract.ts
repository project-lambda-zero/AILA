/** Prop contracts shared between App.tsx and the console panels. */

import type { RefObject } from "react";

import type { User } from "../api/types";

export interface BoundInvestigation {
  id: string;
  title: string;
}

export interface LeftRailProps {
  moduleId: string;
  /** Registry identity of the visible, non-minimized page window. */
  activeRegistryKey: string | null;
  onSelectModule: (id: string) => void;
  bound: BoundInvestigation | null;
  onBind: (inv: BoundInvestigation | null) => void;
  pagesOpen: boolean;
  onTogglePages: () => void;
  adminOpen: boolean;
  onToggleAdmin: () => void;
  onOpenIntake: (opts?: { moduleId?: string; targetId?: string }) => void;
  onOpenSettings: () => void;
  onOpenPage: (moduleId: string, pageId: string, label: string) => void;
}

/** Window chrome the shell supplies to every page: identity, focus, and the
 * close / minimize / fullscreen controls a page forwards to `<ConsoleWindow>`. */
export interface WindowChromeProps {
  /** Host-assigned window id; a page spreads it into its `<ConsoleWindow id>`
   * so the shell can track z-order, focus, and the minimize dock. */
  windowId: string;
  /** Window title the shell computed for this page; passed to `<ConsoleWindow
   * title>` (used by the dock chip + aria labelling). */
  title: string;
  /** True when this is the focused (z-top) window; gates the primitive's
   * keyboard shortcuts so only one window responds. */
  isFocused?: boolean;
  /** Raise this window in z-order + pass it keyboard focus (wired to
   * `<ConsoleWindow onFocus>`). */
  onFocus?: () => void;
  /** Close the window (back to the console). */
  onBack: () => void;
  /** Collapse the window to the dock, revealing the console behind it. */
  onMinimize: () => void;
  /** True when the window covers the whole viewport. */
  isFullscreen?: boolean;
  /** Toggle between the contained window and full-viewport. */
  onToggleFullscreen?: () => void;
}

/** In-window sub-routing: the current section string and the setter that
 * rewrites it without changing window identity. */
export interface SectionRouteProps {
  section: string | null;
  onNavigate: (section: string) => void;
}

/** The selected entity a window is bound to (an investigation, project, or
 * catalog row id), threaded from the opener. */
export interface EntityBindingProps {
  investigationId?: string | null;
}

/** Handoff to another registered window. */
export interface PageOpenerProps {
  /** Open another registered window (registry key `${moduleKey}:${section}`),
   * optionally bound to a selected entity id. Used by DataPage to hand a
   * targets row off to the upload wizard or a project row to its detail. */
  onOpenPage?: (moduleKey: string, section: string, label: string, investigationId?: string | null) => void;
  /** Open the signed-in user's settings, optionally at a named section. */
  onOpenSettings?: (section?: UserSettingsSection) => void;
  /** Open the module's intake wizard (readiness-checked creation), e.g. for a page's "+ new". */
  onOpenIntake?: (opts?: { moduleId?: string; targetId?: string }) => void;
}

/** Everything the shell supplies to a registered page window (Vulnerability,
 * VR X-Ray, ...), opened from the left-rail PAGES section or an investigation
 * row. The host builds one of these per window; each page declares only the
 * focused parts above that it reads. */
export type ModulePageProps = WindowChromeProps & SectionRouteProps & EntityBindingProps & PageOpenerProps;

export interface ChatConsoleProps {
  mode: "basic" | "advanced";
  moduleId: string;
  investigationId: string | null;
  investigationTitle: string | null;
  onToggleMode: () => void;
  onOpenIntake: (opts?: { moduleId?: string; targetId?: string }) => void;
  /** Open a wizard by its registry id (see console/wizards). Chat's picker
   * uses `wizardsForModule` to enumerate; confirmed generic operations pass
   * their trusted `binding.wizard_id` through the same entry point. */
  onOpenWizard: (wizardId: string, opts?: { targetId?: string }) => void;
  onOpenXray?: () => void;
  /** True while a minimized page dock occupies the bottom of the center column.
   * The composer reserves space for it so it stays clickable. */
  dockOpen?: boolean;
}

export interface IntakeWizardProps {
  moduleId: string;
  onBind: (inv: BoundInvestigation) => void;
  /** Open another console page, e.g. Admin · Systems from analyzer intake. */
  onOpenPage?: (moduleId: string, pageId: string, title: string) => void;
  /** Optional -- when set the wizard renders a "+ upload new target" button
   * in its target picker; clicking it hands off to the shell (which should
   * close the wizard and open the UploadForm window for this module). */
  onRequestUpload?: () => void;
  /** Optional -- when a targetId is supplied and matches a loaded target
   *  for the wizard's module, the picker preselects that target. Best-effort;
   *  a miss silently falls back to the normal empty picker. */
  prefill?: { targetId?: string };
}

export type UserSettingsSection = "profile" | "sessions" | "connectors" | "appearance";

export interface SettingsOverlayProps {
  user: User | null;
  onClose: () => void;
  onOpenPage?: (moduleId: string, pageId: string, title?: string) => void;
  initialSection?: UserSettingsSection;
  invokerRef?: RefObject<HTMLElement | null>;
}
