/**
 * SystemsRegistryPage -- platform-owned admin/systems page (req 11 of
 * system-registry-platform.md). Re-homes the SSH host registry off the
 * vulnerability module so a single page owns creation, edit, deletion,
 * tagging, and the live connectivity probe. Mirrors DocsPage's shape:
 * self-wraps ConsoleWindow with a display-font header and a body that
 * renders SystemsPanel's rich registry surface.
 */
import type { JSX } from "react";

import type { EntityBindingProps, SectionRouteProps, WindowChromeProps } from "../contract";
import { ConsoleWindow } from "../window";

import SystemsSection from "./systems/SystemsPanel";

export default function SystemsRegistryPage(props: WindowChromeProps & Pick<SectionRouteProps, "section"> & EntityBindingProps): JSX.Element {
  const {
    section,
    investigationId,
    windowId,
    title,
    isFocused,
    isFullscreen,
    onFocus,
    onBack,
    onMinimize,
    onToggleFullscreen,
  } = props;

  return (
    <ConsoleWindow
      id={windowId}
      kind="page"
      title={title}
      isFullscreen={isFullscreen}
      isFocused={isFocused}
      onFocus={onFocus}
      onClose={onBack}
      onMinimize={onMinimize}
      onToggleFullscreen={onToggleFullscreen}
    >
      <header className="systems-registry-header">
        <span className="systems-registry-header__marker" aria-hidden="true" />
        <span className="systems-registry-header__title">systems registry</span>
        <span className="systems-registry-header__subtitle">platform-owned SSH host registry</span>
      </header>
      <main className="systems-registry-main">
        <SystemsSection initialVocabOpen={section === "systems:tags"} initialSelectedId={investigationId} />
      </main>
    </ConsoleWindow>
  );
}
