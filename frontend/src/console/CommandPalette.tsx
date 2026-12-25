/** Global Ctrl/Cmd+K command palette (#212): jump to any nav page (module
 * pages + every admin settings entry) or open the global search window.
 * Registered in the bubble phase so capture-phase handlers that already ran
 * (the X-Ray palettes, which preventDefault Ctrl+K) keep ownership of the
 * shortcut inside their windows; this palette only fires on unhandled events. */
import { useEffect, useMemo, useRef, useState } from "react";
import type { JSX } from "react";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "@/components/ui/command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import "./CommandPalette.css";
import { useIsGodTierAdmin } from "../api/admin";
import { ADMIN_CATS, GOD_TIER_ADMIN_ITEMS, MODULES } from "./nav";
import { useInertDialogPortal } from "./useDialogFocus";

interface CommandAction {
  key: string;
  label: string;
  hint: string;
  run: () => void;
}

function isEditableTarget(tgt: EventTarget | null): boolean {
  return (
    tgt instanceof HTMLInputElement ||
    tgt instanceof HTMLTextAreaElement ||
    tgt instanceof HTMLSelectElement ||
    (tgt instanceof HTMLElement && (tgt.isContentEditable || tgt.getAttribute("role") === "combobox"))
  );
}

export default function CommandPalette({ onNavigate, openRequest = 0 }: { onNavigate: (moduleKey: string, section: string, label: string) => void; openRequest?: number }): JSX.Element {
  const [open, setOpen] = useState(false);
  const openRef = useRef(open);
  openRef.current = open;
  const [query, setQuery] = useState("");
  const [selectedKey, setSelectedKey] = useState("");
  const isGodTierAdmin = useIsGodTierAdmin();
  const inputRef = useRef<HTMLInputElement>(null);
  const invokerRef = useRef<HTMLElement>(null);
  const dialogRef = useInertDialogPortal<HTMLDivElement>(invokerRef);

  useEffect(() => {
    if (openRequest > 0) {
      if (!openRef.current) {
        invokerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      }
      setQuery("");
      setSelectedKey("");
      setOpen(true);
    }
  }, [openRequest]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && (e.key === "k" || e.key === "K")) {
        if (e.defaultPrevented || isEditableTarget(e.target)) return;
        e.preventDefault();
        setOpen((current) => {
          if (!current) {
            invokerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
            setQuery("");
            setSelectedKey("");
          }
          return !current;
        });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const commands = useMemo<CommandAction[]>(() => {
    const out: CommandAction[] = [
      {
        key: "search",
        label: "open global search",
        hint: "admin",
        run: () => onNavigate("admin", "global-search", "global search"),
      },
    ];
    for (const m of MODULES) {
      for (const p of m.pages) {
        if (p.href) continue;
        out.push({ key: `${m.id}:${p.id}`, label: p.label, hint: m.label, run: () => onNavigate(m.id, p.id, p.label) });
      }
    }
    for (const g of ADMIN_CATS) {
      for (const item of g.items) {
        if (!isGodTierAdmin && GOD_TIER_ADMIN_ITEMS.includes(item)) continue;
        out.push({ key: `admin:${item}`, label: item, hint: `admin · ${g.cat}`, run: () => onNavigate("admin", item.replace(/\s+/g, "-"), item) });
      }
    }
    return out;
  }, [onNavigate, isGodTierAdmin]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q === "") return commands;
    return commands.filter((c) => c.label.toLowerCase().includes(q) || c.hint.toLowerCase().includes(q));
  }, [commands, query]);

  const activeKey = filtered.some((command) => command.key === selectedKey)
    ? selectedKey
    : (filtered[0]?.key ?? "");

  const pick = (command: CommandAction): void => {
    setOpen(false);
    command.run();
  };

  const updateQuery = (nextQuery: string): void => {
    setQuery(nextQuery);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        ref={dialogRef}
        showCloseButton={false}
        initialFocus={inputRef}
        finalFocus={false}
        aria-modal="true"
        className="command-palette__dialog top-[12vh] bottom-auto w-[min(560px,90vw)] max-w-none translate-y-0 gap-0 overflow-hidden rounded-xl border-border bg-card p-0 font-mono text-card-foreground sm:max-w-none"
      >
        <DialogHeader className="sr-only">
          <DialogTitle>command palette</DialogTitle>
          <DialogDescription>Jump to a page or action.</DialogDescription>
        </DialogHeader>
        <Command
          label="filter commands"
          shouldFilter={false}
          vimBindings={false}
          value={activeKey}
          onValueChange={setSelectedKey}
          className="rounded-none bg-card p-0 font-mono"
        >
          <div className="relative border-b border-border">
            <CommandInput
              ref={inputRef}
              value={query}
              onValueChange={updateQuery}
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.preventDefault();
                event.stopPropagation();
                setOpen(false);
              }}
              placeholder="page or action"
              autoComplete="off"
              className="command-palette__input h-9 pr-9 font-mono"
            />
            {query ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Clear command filter"
                title="Clear command filter"
                className="command-palette__clear absolute top-1.5 right-1.5"
                onClick={() => {
                  updateQuery("");
                  inputRef.current?.focus({ preventScroll: true });
                }}
              >
                <X aria-hidden="true" />
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="command-palette__close absolute top-1 right-1.5"
              onClick={() => setOpen(false)}
            >
              Close
            </Button>
          </div>
          <CommandList label="commands" className="max-h-80">
            <CommandEmpty className="px-3 py-2.5 font-mono text-[13px] text-muted-foreground">
              no matching page
            </CommandEmpty>
            {filtered.map((command) => (
              <CommandItem
                key={command.key}
                value={command.key}
                onSelect={() => pick(command)}
                onMouseEnter={() => setSelectedKey(command.key)}
                className="command-palette__result min-h-8 cursor-pointer items-start font-mono"
              >
                <span className="min-w-0 flex-1 text-left">
                  <span className="block break-words">{command.label}</span>
                  <CommandShortcut className="mt-0.5 block max-w-full font-mono whitespace-normal">
                    {command.hint}
                  </CommandShortcut>
                </span>
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
