import { useId, type JSX, type KeyboardEvent } from "react";

import { Dialog } from "../../ui/Dialog";
import { QueryState } from "../../ui/QueryState";
import { SHORTCUTS, VIEWS, VIEW_INDEX, type LayoutPanes, type XRayView } from "./layout";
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

// Command palette (/ or Ctrl-K). The input owns focus and exposes the
// combobox/listbox/active-descendant relationship; every pointer command is
// also reachable with arrows, Home/End and Enter.
export function CommandPalette({ commands, shell }: { commands: readonly PalCmd[]; shell: XRayShell }): JSX.Element {
  const { palQuery, setPalQuery, palSel, setPalSel, setPalette } = shell;
  const idPrefix = useId();
  const inputId = `${idPrefix}-input`;
  const listId = `${idPrefix}-listbox`;
  const palQ = palQuery.trim().toLowerCase();
  const palFiltered = (palQ ? commands.filter((c) => c.label.toLowerCase().includes(palQ)) : commands).slice(0, 40);
  const palIdx = palFiltered.length ? Math.min(Math.max(palSel, 0), palFiltered.length - 1) : -1;
  const close = (): void => {
    setPalette(false);
    setPalQuery("");
  };
  const runPal = (c: PalCmd): void => {
    close();
    c.run();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === "Enter") {
      e.preventDefault();
      const command = palFiltered[palIdx];
      if (command) runPal(command);
    } else if (e.key === "ArrowDown" && palFiltered.length) {
      e.preventDefault();
      setPalSel(Math.min(palIdx + 1, palFiltered.length - 1));
    } else if (e.key === "ArrowUp" && palFiltered.length) {
      e.preventDefault();
      setPalSel(Math.max(palIdx - 1, 0));
    } else if (e.key === "Home" && palFiltered.length) {
      e.preventDefault();
      setPalSel(0);
    } else if (e.key === "End" && palFiltered.length) {
      e.preventDefault();
      setPalSel(palFiltered.length - 1);
    }
  };
  return (
    <Dialog title="X-Ray commands" onClose={close} wide className="xray-palette-dialog">
      <div className="xray-palette">
        <label className="xray-palette-label" htmlFor={inputId}>Search layouts, panes, and actions</label>
        <input
          data-dialog-initial-focus
          id={inputId}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={palIdx >= 0 ? `${idPrefix}-option-${palIdx}` : undefined}
          aria-haspopup="listbox"
          value={palQuery}
          onChange={(event) => { setPalQuery(event.target.value); setPalSel(0); }}
          onKeyDown={onKeyDown}
          placeholder="For example, records or export"
          className="xray-palette-input"
        />
        <div id={listId} role="listbox" aria-label="Matching commands" className="xray-palette-list">
          {palFiltered.map((command, index) => (
            <button
              id={`${idPrefix}-option-${index}`}
              key={`${command.group}-${command.label}`}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={index === palIdx}
              className="xray-palette-option"
              onClick={() => runPal(command)}
              onMouseEnter={() => setPalSel(index)}
            >
              <span className="xray-palette-group">{command.group.charAt(0).toUpperCase() + command.group.slice(1)}</span>
              <span className="xray-palette-command">{command.label.charAt(0).toUpperCase() + command.label.slice(1)}</span>
              {command.hint ? <kbd className="xray-palette-hint">{command.hint}</kbd> : null}
            </button>
          ))}
        </div>
        {palFiltered.length === 0 ? (
          <QueryState empty emptyTitle="No matching commands" emptyText="Try a layout, pane, or action name." />
        ) : null}
      </div>
    </Dialog>
  );
}

// Keymap help (? toggles). The canonical dialog supplies modal focus,
// Escape/Close and focus restoration to the invoking surface.
export function KeymapHelp({ onClose }: { onClose: () => void }): JSX.Element {
  return (
    <Dialog title="X-Ray keyboard shortcuts" onClose={onClose} className="xray-keymap-dialog">
      <dl className="xray-keymap">
        {SHORTCUTS.map(([keys, action]) => (
          <div key={keys} className="xray-keymap-row">
            <dt><kbd>{keys}</kbd></dt>
            <dd>{action.charAt(0).toUpperCase() + action.slice(1)}</dd>
          </div>
        ))}
      </dl>
    </Dialog>
  );
}
