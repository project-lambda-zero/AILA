/** Global Ctrl/Cmd+K navigation with an ARIA combobox and contained dialog focus. */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { JSX } from "react";

import { ADMIN_CATS, MODULES } from "./nav";
import { isEditableTarget, useModalFocus } from "./window/useModalFocus";

interface Command {
  key: string;
  label: string;
  hint: string;
  run: () => void;
}

export default function CommandPalette({ onNavigate, onOpen }: {
  onNavigate: (moduleKey: string, section: string, label: string) => void;
  onOpen?: () => void;
}): JSX.Element | null {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const id = useId();
  const listId = `${id}-commands`;
  const dialogRef = useModalFocus<HTMLDivElement>(open, () => setOpen(false), { initialFocus: inputRef });

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || (event.key !== "k" && event.key !== "K")) return;
      if (event.defaultPrevented || isEditableTarget(event.target)) return;
      event.preventDefault();
      onOpen?.();
      setOpen((current) => {
        if (!current) {
          setQuery("");
          setSelected(0);
        }
        return !current;
      });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onOpen]);

  const commands = useMemo<Command[]>(() => {
    const out: Command[] = [
      { key: "search", label: "Open global search", hint: "Admin", run: () => onNavigate("admin", "global-search", "global search") },
    ];
    for (const module of MODULES) {
      for (const page of module.pages) {
        if (page.href) continue;
        out.push({ key: `${module.id}:${page.id}`, label: page.label, hint: module.label, run: () => onNavigate(module.id, page.id, page.label) });
      }
    }
    for (const group of ADMIN_CATS) {
      for (const item of group.items) {
        out.push({ key: `admin:${item}`, label: item, hint: `Admin · ${group.cat}`, run: () => onNavigate("admin", item.replace(/\s+/g, "-"), item) });
      }
    }
    return out;
  }, [onNavigate]);

  const filtered = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    if (!normalized) return commands;
    return commands.filter((command) => command.label.toLowerCase().includes(normalized) || command.hint.toLowerCase().includes(normalized));
  }, [commands, query]);

  const activeIndex = filtered.length > 0 ? Math.min(selected, filtered.length - 1) : -1;
  const activeOptionId = activeIndex >= 0 ? `${id}-option-${activeIndex}` : undefined;

  useEffect(() => {
    if (!open || !activeOptionId) return;
    document.getElementById(activeOptionId)?.scrollIntoView({ block: "nearest" });
  }, [activeOptionId, open]);

  if (!open) return null;

  const pick = (command: Command): void => {
    setOpen(false);
    command.run();
  };

  return (
    <div
      className="command-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) setOpen(false);
      }}
    >
      <div className="command-dialog" ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} tabIndex={-1}>
        <div className="command-header">
          <h2 id={`${id}-title`}>Command palette</h2>
          <button className="dialog-close" type="button" onClick={() => setOpen(false)}>Close</button>
        </div>
        <div className="command-field">
          <label htmlFor={`${id}-input`}>Search pages and actions</label>
          <input
            id={`${id}-input`}
            ref={inputRef}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={activeOptionId}
            className="command-input"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setSelected(0);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setSelected((current) => Math.min(filtered.length - 1, current + 1));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setSelected((current) => Math.max(0, current - 1));
              } else if (event.key === "Enter" && activeIndex >= 0) {
                event.preventDefault();
                pick(filtered[activeIndex]);
              }
            }}
            placeholder="Type a page name or area"
          />
        </div>
        <div className="command-list" id={listId} role="listbox" aria-label="Matching commands">
          {filtered.map((command, index) => (
            <button
              id={`${id}-option-${index}`}
              key={command.key}
              className="command-option"
              type="button"
              role="option"
              aria-selected={index === activeIndex}
              tabIndex={-1}
              onMouseEnter={() => setSelected(index)}
              onClick={() => pick(command)}
            >
              <span className="command-option-label">{command.label}</span>
              <span className="command-option-hint">{command.hint}</span>
            </button>
          ))}
        </div>
        {filtered.length === 0 ? <p className="command-empty" role="status">No matching page or action.</p> : null}
      </div>
    </div>
  );
}
