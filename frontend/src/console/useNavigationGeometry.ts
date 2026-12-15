import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from "react";

import "./navigationGeometry.css";

export const NAVIGATION_WIDTH_DEFAULT = 320;
export const NAVIGATION_WIDTH_MIN = 240;
export const NAVIGATION_WIDTH_MAX = 480;
export const NAVIGATION_WIDTH_KEYBOARD_STEP = 16;

const STORAGE_PREFIX = "aila.navigation.geometry.v1";

interface NavigationPreferences {
  width: number;
  minimized: boolean;
}

export interface UseNavigationGeometryOptions {
  /** Stable authenticated user identity. No preference is read or written without it. */
  userId: string | null | undefined;
  /** The shell's existing compact breakpoint state. Compact drawers remain ephemeral modals. */
  compact: boolean;
  /** Storage adapter for non-browser hosts and focused tests; defaults to localStorage. */
  storage?: Pick<Storage, "getItem" | "setItem"> | null;
}

export type NavigationRailStyle = CSSProperties & {
  "--navigation-drawer-width": string;
};

export interface NavigationResizeHandleProps {
  role: "separator";
  tabIndex: number;
  "aria-label": string;
  "aria-orientation": "vertical";
  "aria-valuemin": number;
  "aria-valuemax": number;
  "aria-valuenow": number;
  "aria-valuetext": string;
  className: string;
  onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
  onLostPointerCapture: (event: ReactPointerEvent<HTMLElement>) => void;
}

export interface NavigationGeometry {
  /** Current visibility in either desktop or compact presentation. */
  minimized: boolean;
  isOpen: boolean;
  /** True only for the existing compact modal presentation. */
  isModal: boolean;
  resizing: boolean;
  width: number;
  openDrawer: () => void;
  closeDrawer: () => void;
  toggleDrawer: () => void;
  /** Includes the existing shell-rail/is-open classes required by current rail styles. */
  railClassName: string;
  railStyle: NavigationRailStyle;
  /** Spread onto a visible desktop separator element. */
  resizeHandleProps: NavigationResizeHandleProps;
}

interface PointerResize {
  pointerId: number;
  startX: number;
  startWidth: number;
  handle: HTMLElement;
}

function clampWidth(width: number): number {
  return Math.min(NAVIGATION_WIDTH_MAX, Math.max(NAVIGATION_WIDTH_MIN, Math.round(width)));
}

function storageKey(userId: string | null | undefined): string | null {
  return userId ? `${STORAGE_PREFIX}.${encodeURIComponent(userId)}` : null;
}

function browserStorage(): Pick<Storage, "getItem" | "setItem"> | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function readPreferences(
  key: string | null,
  storage: Pick<Storage, "getItem" | "setItem"> | null,
): NavigationPreferences {
  const defaults: NavigationPreferences = { width: NAVIGATION_WIDTH_DEFAULT, minimized: true };
  if (!key || !storage) return defaults;

  try {
    const serialized = storage.getItem(key);
    if (!serialized) return defaults;
    const value: unknown = JSON.parse(serialized);
    if (!value || typeof value !== "object") return defaults;

    const storedWidth = "width" in value && typeof value.width === "number" && Number.isFinite(value.width)
      ? value.width
      : defaults.width;
    const minimized = "minimized" in value && typeof value.minimized === "boolean"
      ? value.minimized
      : defaults.minimized;
    return { width: clampWidth(storedWidth), minimized };
  } catch {
    return defaults;
  }
}

/**
 * Owns only navigation presentation geometry. Desktop minimized/width choices
 * persist per user; compact open state deliberately does not persist so the
 * existing modal drawer still starts closed and never inherits desktop state.
 */
export function useNavigationGeometry({
  userId,
  compact,
  storage: suppliedStorage,
}: UseNavigationGeometryOptions): NavigationGeometry {
  const storage = suppliedStorage === undefined ? browserStorage() : suppliedStorage;
  const key = storageKey(userId);
  const [preferenceState, setPreferenceState] = useState(() => ({
    key,
    value: readPreferences(key, storage),
  }));

  // Switch identity before exposing or writing another user's preferences.
  // This is React's supported derived-state reset pattern and avoids one frame
  // of stale geometry during an in-place account switch.
  if (preferenceState.key !== key) {
    setPreferenceState({ key, value: readPreferences(key, storage) });
  }
  const preferences = preferenceState.key === key
    ? preferenceState.value
    : readPreferences(key, storage);

  const [compactOpen, setCompactOpen] = useState(false);
  const [resizing, setResizing] = useState(false);
  const pointerResize = useRef<PointerResize | null>(null);

  useEffect(() => {
    setCompactOpen(false);
  }, [compact]);

  useEffect(() => {
    if (!key || !storage || preferenceState.key !== key) return;
    try {
      storage.setItem(key, JSON.stringify(preferenceState.value));
    } catch {
      // Geometry remains usable when storage is unavailable or quota-limited.
    }
  }, [key, preferenceState, storage]);

  const setWidth = useCallback((width: number) => {
    const nextWidth = clampWidth(width);
    setPreferenceState((current) => (
      current.value.width === nextWidth
        ? current
        : { ...current, value: { ...current.value, width: nextWidth } }
    ));
  }, []);

  const setDesktopMinimized = useCallback((minimized: boolean) => {
    setPreferenceState((current) => (
      current.value.minimized === minimized
        ? current
        : { ...current, value: { ...current.value, minimized } }
    ));
  }, []);

  const isOpen = compact ? compactOpen : !preferences.minimized;
  const isModal = compact && compactOpen;

  const endPointerResize = useCallback(() => {
    const active = pointerResize.current;
    pointerResize.current = null;
    if (active && typeof active.handle.hasPointerCapture === "function" && active.handle.hasPointerCapture(active.pointerId)) {
      active.handle.releasePointerCapture(active.pointerId);
    }
    setResizing(false);
  }, []);

  useEffect(() => {
    if (isOpen && !compact) return;
    endPointerResize();
  }, [compact, endPointerResize, isOpen]);

  useEffect(() => () => {
    const active = pointerResize.current;
    if (active && typeof active.handle.hasPointerCapture === "function" && active.handle.hasPointerCapture(active.pointerId)) {
      active.handle.releasePointerCapture(active.pointerId);
    }
    pointerResize.current = null;
  }, []);

  const openDrawer = useCallback(() => {
    if (compact) setCompactOpen(true);
    else setDesktopMinimized(false);
  }, [compact, setDesktopMinimized]);

  const closeDrawer = useCallback(() => {
    if (compact) setCompactOpen(false);
    else setDesktopMinimized(true);
  }, [compact, setDesktopMinimized]);

  const toggleDrawer = useCallback(() => {
    if (compact) setCompactOpen((current) => !current);
    else setDesktopMinimized(!preferences.minimized);
  }, [compact, preferences.minimized, setDesktopMinimized]);

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (compact || !isOpen || event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    const handle = event.currentTarget;
    pointerResize.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: preferences.width,
      handle,
    };
    if (typeof handle.setPointerCapture === "function") handle.setPointerCapture(event.pointerId);
    setResizing(true);
  }, [compact, isOpen, preferences.width]);

  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const active = pointerResize.current;
    if (!active || active.pointerId !== event.pointerId) return;
    event.preventDefault();
    setWidth(active.startWidth + event.clientX - active.startX);
  }, [setWidth]);

  const finishPointerEvent = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (pointerResize.current?.pointerId !== event.pointerId) return;
    event.preventDefault();
    endPointerResize();
  }, [endPointerResize]);

  const onKeyDown = useCallback((event: ReactKeyboardEvent<HTMLElement>) => {
    if (compact || !isOpen || event.altKey || event.ctrlKey || event.metaKey) return;

    let nextWidth: number;
    switch (event.key) {
      case "ArrowLeft":
        nextWidth = preferences.width - NAVIGATION_WIDTH_KEYBOARD_STEP;
        break;
      case "ArrowRight":
        nextWidth = preferences.width + NAVIGATION_WIDTH_KEYBOARD_STEP;
        break;
      case "Home":
        nextWidth = NAVIGATION_WIDTH_MIN;
        break;
      case "End":
        nextWidth = NAVIGATION_WIDTH_MAX;
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    setWidth(nextWidth);
  }, [compact, isOpen, preferences.width, setWidth]);

  const railClassName = [
    "shell-rail",
    "navigation-drawer",
    isOpen ? "is-open navigation-drawer--open" : null,
    isModal ? "navigation-drawer--modal" : null,
    resizing ? "navigation-drawer--resizing" : null,
  ].filter(Boolean).join(" ");

  const railStyle = useMemo<NavigationRailStyle>(() => ({
    "--navigation-drawer-width": `${preferences.width}px`,
  }), [preferences.width]);

  const resizeHandleProps = useMemo<NavigationResizeHandleProps>(() => ({
    role: "separator",
    tabIndex: isOpen && !compact ? 0 : -1,
    "aria-label": "Resize navigation",
    "aria-orientation": "vertical",
    "aria-valuemin": NAVIGATION_WIDTH_MIN,
    "aria-valuemax": NAVIGATION_WIDTH_MAX,
    "aria-valuenow": preferences.width,
    "aria-valuetext": `${preferences.width} pixels`,
    className: "navigation-resize-handle",
    onKeyDown,
    onPointerDown,
    onPointerMove,
    onPointerUp: finishPointerEvent,
    onPointerCancel: finishPointerEvent,
    onLostPointerCapture: finishPointerEvent,
  }), [compact, finishPointerEvent, isOpen, onKeyDown, onPointerDown, onPointerMove, preferences.width]);

  return {
    minimized: !isOpen,
    isOpen,
    isModal,
    resizing,
    width: preferences.width,
    openDrawer,
    closeDrawer,
    toggleDrawer,
    railClassName,
    railStyle,
    resizeHandleProps,
  };
}
