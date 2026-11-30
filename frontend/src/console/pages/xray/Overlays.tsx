import { useRef, type ChangeEvent, type JSX, type KeyboardEvent, type MouseEvent as ReactMouseEvent } from "react";

import { useDialogFocus } from "../../useDialogFocus";
import { SHORTCUTS, VIEWS, VIEW_INDEX, type LayoutPanes, type XRayView } from "./layout";
import { emptyNote } from "./theme";
import type { XRayShell } from "./useXRayShell";

export interface PalCmd {
  group: string;
  label: string;
  hint?: string;
  run: () => void;
}

// Layout switches, pane focus, zoom and keymap: the palette commands every
// X-Ray page shares ahead of its own run controls.
export function shellCommands(view: XRayView, panes: LayoutPanes, shell: XRayShell, onNavigate: (section: string) => void): PalCmd[] {
  const cmds: PalCmd[] = [];
  for (const [id, label] of VIEWS) {
    cmds.push({ group: "layout", label: `layout \u00b7 ${label}`, hint: String(VIEW_INDEX[id]), run: () => onNavigate(id) });
  }
  for (const pane of panes[view]) {
    cmds.push({ group: "focus", label: `focus \u00b7 ${pane}`, hint: "\u21b5", run: () => { shell.setFocus(pane); shell.setZoom(null); } });
  }
  cmds.push({ group: "view", label: "zoom focused pane", hint: "f", run: () => shell.setZoom((z) => (z ? null : shell.focus)) });
  cmds.push({ group: "view", label: "keymap", hint: "?", run: () => shell.setHelp(true) });
  return cmds;
}

// Command palette (/ or Ctrl-K; Esc / click-away closes). Every command is a
// real action -- nothing here is a demo no-op.
export function CommandPalette({ commands, shell }: { commands: readonly PalCmd[]; shell: XRayShell }): JSX.Element {
  const { palQuery, setPalQuery, palSel, setPalSel, setPalette } = shell;
  const inputRef = useRef<HTMLInputElement>(null);
  const palQ = palQuery.trim().toLowerCase();
  const palFiltered = (palQ ? commands.filter((c) => c.label.toLowerCase().includes(palQ)) : commands).slice(0, 40);
  const palIdx = palFiltered.length ? Math.min(palSel, palFiltered.length - 1) : 0;
  const optionId = (index: number): string => `xray-palette-option-${index}`;
  const closePalette = (): void => {
    setPalette(false);
    setPalQuery("");
  };
  const dialogRef = useDialogFocus<HTMLDivElement>({ active: true, onEscape: closePalette, initialFocusRef: inputRef });
  const runPal = (c: PalCmd): void => {
    closePalette();
    c.run();
  };
  const onPaletteKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closePalette();
      return;
    }
    if (e.key === "Tab") {
      const input = inputRef.current;
      const selected = dialogRef.current?.querySelector<HTMLElement>(".xray-palette-option[aria-selected='true']") ?? null;
      if (!input) return;
      const first = input;
      const last = selected ?? input;
      const current = document.activeElement;
      e.stopPropagation();
      if (current !== first && current !== last) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus({ preventScroll: true });
      } else if (e.shiftKey && current === first) {
        e.preventDefault();
        last.focus({ preventScroll: true });
      } else if (!e.shiftKey && current === last) {
        e.preventDefault();
        first.focus({ preventScroll: true });
      }
      return;
    }
    if (e.key === "Enter" && e.target instanceof HTMLInputElement) {
      e.preventDefault();
      const command = palFiltered[palIdx];
      if (command) runPal(command);
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    e.stopPropagation();
    if (palFiltered.length === 0) return;
    const delta = e.key === "ArrowDown" ? 1 : -1;
    const next = (palIdx + delta + palFiltered.length) % palFiltered.length;
    setPalSel(next);
    if (!(e.target instanceof HTMLInputElement)) {
      document.getElementById(optionId(next))?.focus({ preventScroll: true });
    }
  };

  return (
    <div className="xray-overlay xray-overlay--palette" onClick={closePalette}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="X-Ray command palette"
        tabIndex={-1}
        className="xray-dialog xray-palette-dialog"
        onClick={(e: ReactMouseEvent) => e.stopPropagation()}
        onKeyDown={onPaletteKeyDown}
      >
        <div className="xray-palette-head">
          <span aria-hidden="true" className="xray-palette-prompt">:</span>
          <input
            ref={inputRef}
            role="combobox"
            aria-label="command palette query"
            aria-autocomplete="list"
            aria-controls="xray-palette-list"
            aria-expanded="true"
            aria-activedescendant={palFiltered.length ? optionId(palIdx) : undefined}
            value={palQuery}
            onChange={(e: ChangeEvent<HTMLInputElement>) => { setPalQuery(e.target.value); setPalSel(0); }}
            placeholder={"layout, pane, action\u2026"}
            className="xray-palette-input"
          />
          <span aria-hidden="true" className="xray-cell-meta">esc</span>
        </div>
        <div id="xray-palette-list" role="listbox" aria-label="X-Ray commands" className="xray-palette-list">
          {palFiltered.length === 0 ? (
            <div style={emptyNote}>no command matches.</div>
          ) : (
            palFiltered.map((c, i) => (
              <button
                id={optionId(i)}
                key={`${c.group}-${c.label}`}
                type="button"
                role="option"
                aria-selected={i === palIdx}
                tabIndex={i === palIdx ? 0 : -1}
                className="xray-palette-option"
                onClick={() => runPal(c)}
                onKeyDown={(e: KeyboardEvent<HTMLButtonElement>) => {
                  if (e.key !== "Enter") return;
                  e.preventDefault();
                  runPal(c);
                }}
                onMouseEnter={() => setPalSel(i)}
              >
                <span className="xray-palette-group">{c.group}</span>
                <span className="xray-palette-label">{c.label}</span>
                {c.hint ? <span aria-label={`shortcut ${c.hint}`} className="xray-palette-hint">{c.hint}</span> : null}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

// Keymap help (? toggles, Esc / click-away closes).
export function KeymapHelp({ onClose }: { onClose: () => void }): JSX.Element {
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useDialogFocus<HTMLDivElement>({ active: true, onEscape: onClose, initialFocusRef: closeRef });
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    onClose();
  };

  return (
    <div className="xray-overlay xray-overlay--keymap" onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="xray-keymap-title"
        tabIndex={-1}
        className="xray-dialog xray-keymap-dialog"
        onClick={(e: ReactMouseEvent) => e.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <div className="xray-keymap-head">
          <span aria-hidden="true" style={{ width: 8, height: 8, background: "var(--accent-interactive)", flex: "0 0 auto" }} />
          <span id="xray-keymap-title">keymap</span>
          <span style={{ flex: 1 }} />
          <button ref={closeRef} type="button" aria-label="close keymap" onClick={onClose} className="xray-close-button">{"\u2715"}</button>
        </div>
        <div className="xray-keymap-list">
          {SHORTCUTS.map(([k, v]) => (
            <div key={k} className="xray-keymap-row">
              <span className="xray-keymap-key">{k}</span>
              <span>{v}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
