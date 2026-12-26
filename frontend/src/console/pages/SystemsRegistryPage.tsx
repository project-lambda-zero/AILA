/**
 * SystemsRegistryPage -- platform-owned admin/systems page (req 11 of
 * system-registry-platform.md). Re-homes the SSH host registry off the
 * vulnerability module so a single page owns creation, edit, deletion,
 * tagging, and the live connectivity probe. ConsoleWindow owns the chrome;
 * SystemsSection owns the canonical registry panel, asynchronous states,
 * responsive detail view, and tag-vocabulary route.
 */
import type { JSX } from "react";

import type { SectionRouteProps, WindowChromeProps } from "../contract";
import { ConsoleWindow } from "../window";

import SystemsSection from "./systems/SystemsPanel";

export default function SystemsRegistryPage(props: WindowChromeProps & Pick<SectionRouteProps, "section">): JSX.Element {
  const {
    section,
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
      <main className="systems-page-main">
        <SystemsSection initialVocabOpen={section === "systems:tags"} />
      </main>
    </ConsoleWindow>
  );
}
