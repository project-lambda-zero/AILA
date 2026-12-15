/** Global Ctrl/Cmd+K command palette (#212): jump to any nav page (module
 * pages + every admin settings entry) or open the global search window.
 * Registered in the bubble phase so capture-phase handlers that already ran
 * (the X-Ray palettes, which preventDefault Ctrl+K) keep ownership of the
 * shortcut inside their windows; this palette only fires on unhandled events. */
import { Search } from "@carbon/react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { JSX } from "react";

import "./CommandPalette.css";
import { useIsGodTierAdmin } from "../api/admin";
import { ADMIN_CATS, GOD_TIER_ADMIN_ITEMS, MODULES } from "./nav";
import { useDialogFocus } from "./useDialogFocus";

interface Command {
  key: string;
  label: string;
  hint: string;
  run: () => void;
}

function commandOptionId(key: string): string {
  return `command-palette-option-${encodeURIComponent(key)}`;
}

function isEditableTarget(tgt: EventTarget | null): boolean {
  return (
    tgt instanceof HTMLInputElement ||
    tgt instanceof HTMLTextAreaElement ||
    tgt instanceof HTMLSelectElement ||
    (tgt instanceof HTMLElement && tgt.isContentEditable)
  );
}

export default function CommandPalette({ onNavigate, openRequest = 0 }: { onNavigate: (moduleKey: string, section: string, label: string) => void; openRequest?: number }): JSX.Element | null {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [sel, setSel] = useState(0);
  const isGodTierAdmin = useIsGodTierAdmin();
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useDialogFocus<HTMLDivElement>({
    active: open,
    onEscape: () => setOpen(false),
    initialFocusRef: inputRef,
  });

  useEffect(() => {
    if (openRequest > 0) {
      setQuery("");
      setSel(0);
      setOpen(true);
    }
  }, [openRequest]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && (e.key === "k" || e.key === "K")) {
        if (e.defaultPrevented || isEditableTarget(e.target)) return;
        e.preventDefault();
        setOpen((o) => {
          if (!o) {
            setQuery("");
            setSel(0);
          }
          return !o;
        });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const commands = useMemo<Command[]>(() => {
    const out: Command[] = [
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

  const activeIndex = filtered.length ? Math.min(sel, filtered.length - 1) : 0;

  if (!open) return null;

  const pick = (c: Command): void => {
    setOpen(false);
    c.run();
  };

  return (
    <div className="command-palette" onClick={() => setOpen(false)}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="command palette"
        tabIndex={-1}
        className="command-palette__dialog"
        onClick={(e) => e.stopPropagation()}
      >
        <Search
          id="command-palette-filter"
          ref={inputRef}
          role="combobox"
          labelText="filter commands"
          aria-autocomplete="list"
          aria-expanded="true"
          aria-controls="command-palette-list"
          aria-activedescendant={filtered.length ? commandOptionId(filtered[activeIndex].key) : undefined}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setSel(0);
          }}
          onClear={() => {
            setQuery("");
            setSel(0);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              setOpen(false);
            } else if (event.key === "ArrowDown") {
              event.preventDefault();
              setSel((current) => Math.min(filtered.length - 1, current + 1));
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              setSel((current) => Math.max(0, current - 1));
            } else if (event.key === "Enter") {
              event.preventDefault();
              const command = filtered[activeIndex];
              if (command) pick(command);
            }
          }}
          placeholder="jump to a page or action"
          autoComplete="off"
          closeButtonLabelText="Clear command filter"
          className="command-palette__search"
          size="lg"
        />
        <div id="command-palette-list" role="listbox" aria-label="commands" className="command-palette__results">
          {filtered.length === 0 ? (
            <div className="command-palette__empty">no matching page</div>
          ) : (
            filtered.map((c, i) => (
              <button
                id={commandOptionId(c.key)}
                key={c.key}
                type="button"
                role="option"
                aria-selected={i === activeIndex}
                onMouseEnter={() => setSel(i)}
                onClick={() => pick(c)}
                className={i === activeIndex ? "command-palette__result is-selected" : "command-palette__result"}
              >
                <span className="command-palette__result-label">{c.label}</span>
                <span className="command-palette__result-hint">{c.hint}</span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
