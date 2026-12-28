import { useEffect, useRef, type JSX, type KeyboardEvent } from "react";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "@/components/ui/command";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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

// Command palette (/ or Ctrl-K; Esc / click-away closes). Every command is a
// real action -- nothing here is a demo no-op.
export function CommandPalette({ commands, shell }: { commands: readonly PalCmd[]; shell: XRayShell }): JSX.Element {
  const { palQuery, setPalQuery, palSel, setPalSel, setPalette } = shell;
  const inputRef = useRef<HTMLInputElement>(null);
  const commandRef = useRef<HTMLDivElement>(null);
  const invokerRef = useRef<HTMLElement | null>(
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  const helpRef = useRef(shell.help);
  helpRef.current = shell.help;
  useEffect(() => () => {
    if (!helpRef.current) invokerRef.current?.focus({ preventScroll: true });
  }, []);
  const palQ = palQuery.trim().toLowerCase();
  const palFiltered = (palQ ? commands.filter((c) => c.label.toLowerCase().includes(palQ)) : commands).slice(0, 40);
  const palIdx = palFiltered.length ? Math.min(Math.max(palSel, 0), palFiltered.length - 1) : 0;
  const closePalette = (): void => {
    setPalette(false);
    setPalQuery("");
  };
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
      const selected = commandRef.current?.querySelector<HTMLElement>("[data-slot='command-item'][data-selected='true']") ?? null;
      if (!input) return;
      const last = selected ?? input;
      const current = document.activeElement;
      e.stopPropagation();
      if (current !== input && current !== last) {
        e.preventDefault();
        (e.shiftKey ? last : input).focus({ preventScroll: true });
      } else if (e.shiftKey && current === input) {
        e.preventDefault();
        last.focus({ preventScroll: true });
      } else if (!e.shiftKey && current === last) {
        e.preventDefault();
        input.focus({ preventScroll: true });
      }
      return;
    }
    if (e.key === "Enter" && e.target === inputRef.current) {
      e.preventDefault();
      e.stopPropagation();
      const command = palFiltered[palIdx];
      if (command) runPal(command);
      return;
    }
    if ((e.key === "Home" || e.key === "End") && palFiltered.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      const next = e.key === "Home" ? 0 : palFiltered.length - 1;
      setPalSel(next);
      if (e.target !== inputRef.current) {
        commandRef.current?.querySelectorAll<HTMLElement>("[data-slot='command-item']")[next]?.focus({ preventScroll: true });
      }
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    e.stopPropagation();
    if (palFiltered.length === 0) return;
    const delta = e.key === "ArrowDown" ? 1 : -1;
    const next = (palIdx + delta + palFiltered.length) % palFiltered.length;
    setPalSel(next);
    if (e.target !== inputRef.current) {
      commandRef.current?.querySelectorAll<HTMLElement>("[data-slot='command-item']")[next]?.focus({ preventScroll: true });
    }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) closePalette(); }}>
      <DialogContent
        aria-modal="true"
        finalFocus={false}
        aria-label="X-Ray command palette"
        showCloseButton={false}
        className="top-[28%] flex max-h-[70vh] w-full translate-y-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl"
      >
        <DialogHeader className="sr-only">
          <DialogTitle>X-Ray command palette</DialogTitle>
          <DialogDescription>Search layouts, panes, and investigation actions.</DialogDescription>
        </DialogHeader>
        <Command
          ref={commandRef}
          label="command palette query"
          shouldFilter={false}
          value={palFiltered.length ? String(palIdx) : ""}
          onValueChange={(next) => setPalSel(Number(next) || 0)}
          onKeyDownCapture={onPaletteKeyDown}
          className="rounded-none bg-popover"
        >
          <CommandInput
            ref={inputRef}
            autoFocus
            aria-label="command palette query"
            value={palQuery}
            onValueChange={(value) => { setPalQuery(value); setPalSel(0); }}
            placeholder={"layout, pane, action…"}
          />
          <CommandList aria-label="X-Ray commands" className="max-h-[50vh] border-t border-border">
            <CommandEmpty>no command matches.</CommandEmpty>
            <CommandGroup heading="commands">
              {palFiltered.map((c, i) => (
                <CommandItem
                  key={`${c.group}-${c.label}`}
                  value={String(i)}
                  tabIndex={i === palIdx ? 0 : -1}
                  keywords={[c.group, c.label]}
                  onSelect={() => runPal(c)}
                  onMouseEnter={() => setPalSel(i)}
                  className="grid grid-cols-[72px_1fr_auto] gap-2 font-mono text-xs"
                >
                  <span className="uppercase text-muted-foreground">{c.group}</span>
                  <span>{c.label}</span>
                  {c.hint ? <CommandShortcut aria-label={`shortcut ${c.hint}`}>{c.hint}</CommandShortcut> : <span />}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}

// Keymap help (? toggles, Esc / click-away closes).
export function KeymapHelp({ onClose, suspended = false }: { onClose: () => void; suspended?: boolean }): JSX.Element {
  const closeRef = useRef<HTMLButtonElement>(null);
  const invokerRef = useRef<HTMLElement | null>(
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  useEffect(() => {
    if (!suspended) closeRef.current?.focus({ preventScroll: true });
  }, [suspended]);
  useEffect(() => () => {
    invokerRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }} modal={!suspended}>
      <DialogContent aria-modal="true" finalFocus={false} showCloseButton={false} className="sm:max-w-lg">
        <DialogHeader className="flex-row items-center gap-2">
          <span aria-hidden="true" className="size-2 flex-none bg-primary" />
          <DialogTitle className="font-mono uppercase">keymap</DialogTitle>
          <span className="flex-1" />
          <DialogClose render={<Button ref={closeRef} variant="ghost" size="icon-sm" aria-label="close keymap" />}>
            <X aria-hidden="true" />
          </DialogClose>
        </DialogHeader>
        <DialogDescription className="sr-only">Keyboard shortcuts for the X-Ray investigation workspace.</DialogDescription>
        <div className="divide-y divide-border rounded-md border border-border">
          {SHORTCUTS.map(([k, v]) => (
            <div key={k} className="grid grid-cols-[140px_1fr] gap-4 px-3 py-2 text-sm">
              <kbd className="font-mono text-xs text-primary">{k}</kbd>
              <span>{v}</span>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
