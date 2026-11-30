/**
 * Theme registry and runtime switching. Theme names map to slugs consumed by
 * globals.css; Sentinel Ops is the operational default and all other themes
 * remain explicit opt-in choices.
 */

export type Theme = readonly [name: string, sub: string, mode: string, gradient: string];

export const THEMES: readonly Theme[] = [
  ["Sentinel Ops", "quiet security operations. cyan on navy.", "dark", "linear-gradient(135deg,#070d16,#0593c6)"],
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

export const THEME_NAMES: readonly string[] = THEMES.map((t) => t[0]);

const DEFAULT_THEME_NAME = THEMES[0][0];
const LEGACY_DEFAULT_SLUG = "midnight-cloud-8";
const STORAGE_KEY = "aila-theme";
const MODE_STORAGE_KEY = "aila-mode";
const MIGRATION_STORAGE_KEY = "aila-theme-migration";
const SENTINEL_MIGRATION = "sentinel-ops";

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

/** Apply the palette, color-scheme metadata, and canonical persisted values. */
export function applyTheme(name: string): void {
  const theme = THEMES.find(([candidate]) => candidate === name);
  const mode = theme?.[2] ?? "dark";
  document.documentElement.dataset.theme = slugifyTheme(name);
  document.documentElement.dataset.mode = mode;
  document.documentElement.classList.toggle("dark", mode === "dark");
  localStorage.setItem(STORAGE_KEY, name);
  localStorage.setItem(MODE_STORAGE_KEY, mode);
  localStorage.setItem(MIGRATION_STORAGE_KEY, SENTINEL_MIGRATION);
}

/**
 * Resolve the persisted theme and migrate the former default once. Recording
 * the migration lets an operator explicitly select Midnight Cloud 8 later.
 */
export function loadTheme(): string {
  const stored = localStorage.getItem(STORAGE_KEY);
  const storedSlug = stored ? slugifyTheme(stored) : null;
  const migrationDone = localStorage.getItem(MIGRATION_STORAGE_KEY) === SENTINEL_MIGRATION;
  const name = !migrationDone && storedSlug === LEGACY_DEFAULT_SLUG
    ? DEFAULT_THEME_NAME
    : THEMES.find(([candidate]) => candidate === stored || slugifyTheme(candidate) === storedSlug)?.[0]
      ?? DEFAULT_THEME_NAME;
  applyTheme(name);
  return name;
}
