/**
 * Canonical AILA palettes and synchronous runtime theme switching.
 *
 * The display name is persisted for compatibility with the original console.
 * data-theme selects the AILA palette; the Carbon class supplies only a
 * light/dark fallback for tokens that the product palette does not override.
 */

export type Theme = readonly [
  name: string,
  sub: string,
  mode: "light" | "dark",
  gradient: string,
];

export const THEMES: readonly Theme[] = [
  ["Midnight Cloud 8", "istanbul at dusk. cream on charcoal.", "dark", "linear-gradient(135deg,#0d0d0d,#2a1a20)"],
  ["Frutiger Aero", "bliss sky + wet glass. 2006 is back.", "light", "linear-gradient(135deg,#bfe6ff,#e9f7e0)"],
  ["Synthwave", "1984 neon grid. chromatic horizon.", "dark", "linear-gradient(160deg,#1a0a2a 30%,#ff5f87)"],
  ["Vaporwave", "win95 pastel mall.", "dark", "linear-gradient(135deg,#2a1a40,#a0d8d0)"],
  ["PlayStation 1", "console-gray chassis. rgby logo.", "light", "linear-gradient(135deg,#cfcfcf,#9aa0b0)"],
  ["PlayStation 2", "black + cyan. rising boot cubes.", "dark", "linear-gradient(160deg,#050510,#1a6cff)"],
  ["Cyberpunk 2077", "ncpo yellow / cyan / red.", "dark", "linear-gradient(135deg,#0a0a0a,#f5e000)"],
  ["The Matrix", "phosphor green rain on black.", "dark", "linear-gradient(160deg,#000,#00d000)"],
  ["Truman Show", "pastel dome. hidden-camera vignette.", "light", "linear-gradient(135deg,#cfe0d8,#eef0e0)"],
  ["Half-Life 1", "hev orange. black mesa hazard bay.", "dark", "linear-gradient(135deg,#0d0d0d,#ff8a00)"],
  ["Y2K Fever", "holographic chrome. imac blueberry.", "light", "linear-gradient(135deg,#e8d0ff,#bfe6ff)"],
  ["Vendetta", "blood-red on black. remember.", "dark", "linear-gradient(160deg,#0a0000,#c00018)"],
];

export const THEME_NAMES: readonly string[] = THEMES.map((theme) => theme[0]);

const DEFAULT_THEME = THEMES[0];
const STORAGE_KEY = "aila-theme";
const MODE_STORAGE_KEY = "aila-mode";
const CARBON_THEME_CLASSES = ["cds--white", "cds--g10", "cds--g90", "cds--g100"];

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

  root.classList.remove(...CARBON_THEME_CLASSES);
  root.classList.add(mode === "light" ? "cds--white" : "cds--g100");
  root.classList.toggle("dark", mode === "dark");
  root.dataset.theme = slugifyTheme(themeName);
  root.dataset.mode = mode;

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
