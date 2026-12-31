/**
 * Canonical AILA palettes and synchronous runtime theme switching.
 *
 * The display name is persisted for compatibility with the original console.
 * data-theme selects the AILA palette; the dark class and data-mode expose the
 * active mode to shadcn and native controls.
 */

export type Theme = readonly [
  name: string,
  sub: string,
  mode: "light" | "dark",
  gradient: string,
];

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

export const THEME_NAMES: readonly string[] = THEMES.map((theme) => theme[0]);

const DEFAULT_THEME = THEMES[0];
const STORAGE_KEY = "aila-theme";
const MODE_STORAGE_KEY = "aila-mode";

export function slugifyTheme(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Apply and persist an AILA theme, defaulting unknown values to Midnight Cloud 8. */
export function applyTheme(name: string): void {
  const theme = THEMES.find(([themeName]) => themeName === name) ?? DEFAULT_THEME;
  const [themeName, , mode] = theme;
  const root = document.documentElement;

  root.classList.toggle("dark", mode === "dark");
  root.dataset.theme = slugifyTheme(themeName);
  root.dataset.mode = mode;
  root.dataset.agThemeMode = mode;

  try {
    localStorage.setItem(STORAGE_KEY, themeName);
    localStorage.setItem(MODE_STORAGE_KEY, mode);
  } catch {
    // Disabled storage must not prevent the current page from being themed.
  }
}

/** Restore an original display name, safely falling back to Midnight Cloud 8. */
export function loadTheme(): string {
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(STORAGE_KEY);
  } catch {
    // The default still applies when storage is unavailable.
  }

  const theme = THEMES.find(([name]) => name === stored) ?? DEFAULT_THEME;
  const [themeName] = theme;
  applyTheme(themeName);
  return themeName;
}
