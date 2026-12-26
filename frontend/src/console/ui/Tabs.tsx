import { useEffect, useRef, useState } from "react";
import type { JSX, KeyboardEvent, ReactNode } from "react";

export interface TabItem {
  id: string;
  label: string;
  count?: number;
  disabled?: boolean;
}

export interface TabsProps {
  idPrefix: string;
  items: TabItem[];
  activeId: string;
  onChange: (id: string) => void;
  ariaLabel: string;
  activation?: "automatic" | "manual";
  children: ReactNode | ((id: string) => ReactNode);
  /** Function children stay mounted in their hidden panels when true. */
  keepMounted?: boolean;
}

function tabId(idPrefix: string, id: string): string {
  return `${idPrefix}-tab-${id}`;
}

function panelId(idPrefix: string, id: string): string {
  return `${idPrefix}-panel-${id}`;
}

/** Peer panels with APG tab semantics. Manual activation is the safe default
 * for panels whose children can trigger remote or expensive work. */
export function Tabs({
  idPrefix,
  items,
  activeId,
  onChange,
  ariaLabel,
  activation = "manual",
  children,
  keepMounted = false,
}: TabsProps): JSX.Element {
  const enabledItems = items.filter((item) => !item.disabled);
  const selectedId = enabledItems.some((item) => item.id === activeId)
    ? activeId
    : enabledItems[0]?.id;
  const [focusedId, setFocusedId] = useState(selectedId);
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());

  const focusId = enabledItems.some((item) => item.id === focusedId)
    ? focusedId
    : selectedId;

  useEffect(() => {
    setFocusedId(selectedId);
  }, [selectedId]);

  useEffect(() => {
    if (!focusId) return;
    tabRefs.current.get(focusId)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [focusId]);

  function moveFocus(currentId: string, destination: "next" | "previous" | "first" | "last"): void {
    if (enabledItems.length === 0) return;
    const currentIndex = Math.max(0, enabledItems.findIndex((item) => item.id === currentId));
    const nextIndex =
      destination === "first"
        ? 0
        : destination === "last"
          ? enabledItems.length - 1
          : destination === "next"
            ? (currentIndex + 1) % enabledItems.length
            : (currentIndex - 1 + enabledItems.length) % enabledItems.length;
    const next = enabledItems[nextIndex];
    setFocusedId(next.id);
    if (activation === "automatic") onChange(next.id);
    tabRefs.current.get(next.id)?.focus();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, item: TabItem): void {
    switch (event.key) {
      case "ArrowRight":
        event.preventDefault();
        moveFocus(item.id, "next");
        break;
      case "ArrowLeft":
        event.preventDefault();
        moveFocus(item.id, "previous");
        break;
      case "Home":
        event.preventDefault();
        moveFocus(item.id, "first");
        break;
      case "End":
        event.preventDefault();
        moveFocus(item.id, "last");
        break;
      case "Enter":
      case " ":
        if (activation === "manual") {
          event.preventDefault();
          setFocusedId(item.id);
          onChange(item.id);
        }
        break;
    }
  }

  const selected = enabledItems.find((item) => item.id === selectedId);

  return (
    <div className="ui-tabs">
      <div className="ui-tabs__list" role="tablist" aria-label={ariaLabel} aria-orientation="horizontal">
        {items.map((item) => {
          const isSelected = item.id === selectedId;
          const countLabel = item.count === undefined
            ? undefined
            : `${item.label}, ${item.count} ${item.count === 1 ? "item" : "items"}`;
          return (
            <button
              key={item.id}
              ref={(node) => {
                if (node) tabRefs.current.set(item.id, node);
                else tabRefs.current.delete(item.id);
              }}
              id={tabId(idPrefix, item.id)}
              className="ui-tabs__tab"
              type="button"
              role="tab"
              aria-selected={isSelected}
              aria-controls={panelId(idPrefix, item.id)}
              aria-label={countLabel}
              disabled={item.disabled}
              tabIndex={item.id === focusId ? 0 : -1}
              onClick={() => {
                setFocusedId(item.id);
                onChange(item.id);
              }}
              onFocus={() => setFocusedId(item.id)}
              onKeyDown={(event) => handleKeyDown(event, item)}
            >
              <span>{item.label}</span>
              {item.count !== undefined ? (
                <span className="ui-tabs__count" aria-hidden="true">{item.count}</span>
              ) : null}
            </button>
          );
        })}
      </div>
      {items.map((item) => {
        const isSelected = item.id === selected?.id;
        const panelChildren = typeof children === "function"
          ? isSelected || keepMounted
            ? children(item.id)
            : null
          : isSelected
            ? children
            : null;
        return (
          <div
            key={item.id}
            id={panelId(idPrefix, item.id)}
            className="ui-tabs__panel"
            role="tabpanel"
            aria-labelledby={tabId(idPrefix, item.id)}
            tabIndex={isSelected ? 0 : undefined}
            hidden={!isSelected}
          >
            {panelChildren}
          </div>
        );
      })}
    </div>
  );
}

export default Tabs;
