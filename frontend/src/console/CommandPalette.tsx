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
import { useIsAdmin, useIsGodTierAdmin } from "../api/admin";
import { ADMIN_CATS, MODULES, canAccessAdminItem } from "./nav";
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
  const isAdmin = useIsAdmin();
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
    const out: CommandAction[] = [];
    if (isAdmin) out.push({
      key: "search",
      label: "open global search",
      hint: "admin",
      run: () => onNavigate("admin", "global-search", "global search"),
    });
    for (const module of MODULES) {
      for (const page of module.pages) {
        if (page.href) continue;
        out.push({ key: `${module.id}:${page.id}`, label: page.label, hint: module.label, run: () => onNavigate(module.id, page.id, page.label) });
      }
    }
    for (const g of ADMIN_CATS) {
      for (const item of g.items) {
        if (!canAccessAdminItem(item, { isAdmin, isPlatformAdmin: isGodTierAdmin })) continue;
        out.push({ key: `admin:${item}`, label: item, hint: `admin · ${g.cat}`, run: () => onNavigate("admin", item.replace(/\s+/g, "-"), item) });
      }
    }
    return out;
  }, [onNavigate, isGodTierAdmin, isAdmin]);

  const filtered = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    if (!normalized) return commands;
    return commands.filter((command) => command.label.toLowerCase().includes(normalized) || command.hint.toLowerCase().includes(normalized));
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
              placeholder="jump to a page or action"
              autoComplete="off"
              className="h-9 pr-9 font-mono"
            />
            {query ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Clear command filter"
                title="Clear command filter"
                className="absolute top-1.5 right-1.5"
                onClick={() => {
                  updateQuery("");
                  inputRef.current?.focus({ preventScroll: true });
                }}
              >
                <X aria-hidden="true" />
              </Button>
            ) : null}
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
                className="command-palette__result min-h-8 cursor-pointer font-mono"
              >
                <span className="min-w-0 flex-1 truncate text-left">{command.label}</span>
                <CommandShortcut className="max-w-[45%] shrink-0 truncate font-mono">
                  {command.hint}
                </CommandShortcut>
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
