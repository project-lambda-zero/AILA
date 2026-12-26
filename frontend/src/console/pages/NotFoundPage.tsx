import { useId } from "react";
import type { JSX } from "react";

import { Button } from "@/components/ui/button";
import type { WindowChromeProps } from "../contract";
import { ConsoleWindow } from "../window";

export default function NotFoundPage(props: WindowChromeProps): JSX.Element {
  const {
    windowId,
    title,
    isFocused,
    isFullscreen,
    onFocus,
    onBack,
    onMinimize,
    onToggleFullscreen,
  } = props;
  const headingId = useId();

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
      <main
        aria-labelledby={headingId}
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 p-6 text-center"
      >
        <div className="max-w-md space-y-2">
          <p className="font-mono text-xs uppercase tracking-[0.14em] text-muted-foreground">404</p>
          <h1 id={headingId} className="text-xl font-semibold text-foreground">Page Not Found</h1>
          <p className="text-sm text-muted-foreground">
            The requested page or investigation could not be found. Check the link or return to the console.
          </p>
        </div>
        <Button type="button" variant="outline" onClick={onBack}>Return to console</Button>
      </main>
    </ConsoleWindow>
  );
}
