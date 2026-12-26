/**
 * Theme registry + runtime theme switching.
 *
 * The canonical theme list lives here so the Settings UI and the load-time
 * applier never drift. Each theme name maps to a slug that selects a
 * `[data-theme="<slug>"]` block in styles/globals.css; that block overrides the
 * base design-system tokens, so switching the slug on <html> restyles the whole
 * app. The default (`:root`) equals the first theme, Midnight Cloud 8.
 */

export type Theme = readonly [name: string, sub: string, mode: string, gradient: string];

export const THEMES: readonly Theme[] = [
  ["Midnight Cloud 8", "istanbul at dusk. cream on charcoal.", "dark", "var(--theme-preview-midnight-cloud-8)"],
  ["Frutiger Aero", "bliss sky + wet glass. 2006 is back.", "light", "var(--theme-preview-frutiger-aero)"],
  ["Synthwave", "1984 neon grid. chromatic horizon.", "dark", "var(--theme-preview-synthwave)"],
  ["Vaporwave", "win95 pastel mall.", "dark", "var(--theme-preview-vaporwave)"],
  ["PlayStation 1", "console-gray chassis. rgby logo.", "light", "var(--theme-preview-playstation-1)"],
  ["PlayStation 2", "black + cyan. rising boot cubes.", "dark", "var(--theme-preview-playstation-2)"],
  ["Cyberpunk 2077", "ncpo yellow / cyan / red.", "dark", "var(--theme-preview-cyberpunk-2077)"],
  ["The Matrix", "phosphor green rain on black.", "dark", "var(--theme-preview-the-matrix)"],
  ["Truman Show", "pastel dome. hidden-camera vignette.", "light", "var(--theme-preview-truman-show)"],
  ["Half-Life 1", "hev orange. black mesa hazard bay.", "dark", "var(--theme-preview-half-life-1)"],
  ["Y2K Fever", "holographic chrome. imac blueberry.", "light", "var(--theme-preview-y2k-fever)"],
  ["Vendetta", "blood-red on black. remember.", "dark", "var(--theme-preview-vendetta)"],
];

export const THEME_NAMES: readonly string[] = THEMES.map((t) => t[0]);

const DEFAULT_THEME_NAME = THEMES[0][0];
const STORAGE_KEY = "aila-theme";

/**
 * Theme name -> data-theme slug. "PlayStation 1" -> "playstation-1",
 * "Cyberpunk 2077" -> "cyberpunk-2077". Non-alphanumeric runs collapse to a
 * single hyphen; leading/trailing hyphens are trimmed. globals.css authors the
 * exact same slugs.
 */
export function slugifyTheme(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Apply a theme immediately: set the slug on <html> (so the matching
 * `[data-theme]` token block wins the cascade) and persist the name.
 */
export function applyTheme(name: string): void {
  document.documentElement.dataset.theme = slugifyTheme(name);
  localStorage.setItem(STORAGE_KEY, name);
}

/**
 * Resolve the persisted theme (falling back to the default when absent or
 * unknown), apply it, and return the resolved name. Call once at startup.
 */
export function loadTheme(): string {
  const stored = localStorage.getItem(STORAGE_KEY);
  const name = stored && THEME_NAMES.includes(stored) ? stored : DEFAULT_THEME_NAME;
  applyTheme(name);
  return name;
}
